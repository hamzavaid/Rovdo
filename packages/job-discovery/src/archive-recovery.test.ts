import { it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CareerStore } from '@rovdo/storage';
import { CompanyDiscoveryScheduler } from './company-scheduler';
import { GlobalDiscoveryEngine } from './global-engine';

it('bounds unavailable archive retries, keeps independent feeds running and reports partial completion', async () => {
  const store = new CareerStore(':memory:');
  store.saveCollectionScope({ version: 1, countries: ['US', 'CA', 'GB', 'DE'], origin: 'user' });
  const engine = new GlobalDiscoveryEngine(store, {
    lane: 'companies',
    sleep: async () => {},
    transport: async (url) => {
      if (url.includes('remotive.com'))
        return { status: 200, headers: {}, body: Buffer.from('{"jobs":[]}') };
      if (url.includes('web.archive.org'))
        throw new DOMException('request timed out', 'TimeoutError');
      return { status: 504, headers: {}, body: Buffer.from('Gateway timeout') };
    },
  });
  try {
    vi.useFakeTimers({ toFake: ['Date'] });
    const id = engine.start({
      sourceIds: ['wayback', 'common-crawl', 'remotive', 'lever'],
      overrides: {},
    });
    // Final host has no further scope; verify its terminal retries remain bounded.
    const archive = store.global.ready(id, Date.now(), 10).find((t) => t.sourceId === 'wayback')!;
    store.global.saveTask({ ...archive, payload: { target: 7 } });
    await engine.tick();
    await engine.tick();
    expect(store.global.coverage(id).find((s) => s.sourceId === 'wayback')?.error).toBe(
      'REQUEST_TIMEOUT',
    );
    expect(store.global.coverage(id).find((s) => s.sourceId === 'remotive')?.status).toBe('ready');
    vi.setSystemTime(Date.now() + 61000);
    await engine.tick();
    expect(store.global.run(id).status).toBe('completed');
    expect(store.global.coverage(id).find((s) => s.sourceId === 'common-crawl')).toMatchObject({
      status: 'blocked',
      requests: 2,
      error: 'HTTP_504',
    });
    expect(engine.view().coverage.find((s) => s.sourceId === 'lever')).toMatchObject({
      status: 'no-employers-discovered',
    });
  } finally {
    vi.useRealTimers();
    await engine.shutdown();
    store.close();
  }
});

it('keeps a deferred archive cursor and honors Retry-After across automatic restart', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'rovdo-archive-retry-'));
  const path = join(folder, 'career.sqlite');
  let store = new CareerStore(path);
  store.saveCollectionScope({ version: 1, countries: ['US'], origin: 'user' });
  vi.useFakeTimers({ toFake: ['Date'] });
  const started = Date.now();
  const retryAt = started + 7200000;
  const transport = vi.fn(async () => ({
    status: 503,
    headers: { 'retry-after': '7200' },
    body: Buffer.from('Unavailable'),
  }));
  let scheduler = new CompanyDiscoveryScheduler(store, { transport });
  try {
    const id = scheduler.engine.start({ sourceIds: ['wayback'], overrides: {} });
    const original = store.global.ready(id, started).find((task) => task.sourceId === 'wayback')!;
    await scheduler.tick();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(store.global.run(id).status).toBe('running');
    expect(store.global.coverage(id).find(({ sourceId }) => sourceId === 'wayback')).toMatchObject({
      status: 'partial',
      error: 'ARCHIVE_HOST_UNAVAILABLE',
    });
    expect(store.global.ready(id, retryAt - 1)).toEqual([]);
    expect(
      scheduler.engine.view().coverage.find(({ sourceId }) => sourceId === 'wayback'),
    ).toMatchObject({ nextRefreshAt: retryAt });
    expect(store.global.ready(id, retryAt).find(({ id }) => id === original.id)).toMatchObject({
      payload: original.payload,
      attempts: 1,
      nextAt: retryAt,
    });

    await scheduler.shutdown();
    store.close();
    store = new CareerStore(path);
    scheduler = new CompanyDiscoveryScheduler(store, { transport });
    vi.setSystemTime(retryAt - 1);
    await scheduler.tick();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(store.global.run(id).status).toBe('running');
    expect(
      scheduler.engine.view().coverage.find(({ sourceId }) => sourceId === 'wayback'),
    ).toMatchObject({ nextRefreshAt: retryAt });
    vi.setSystemTime(retryAt);
    await scheduler.tick();
    expect(transport).toHaveBeenCalledTimes(2);
  } finally {
    await scheduler.shutdown();
    store.close();
    vi.useRealTimers();
    rmSync(folder, { recursive: true, force: true });
  }
});
