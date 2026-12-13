import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { sampleJob } from '../../../tests/fixtures/ranking-v2';
import { CareerStore } from './career';

it('persists distinct outcomes across replays and restarts, independently of rank caches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rovdo-progress-'));
  const path = join(dir, 'fixture.sqlite');
  let store = new CareerStore(path);
  try {
    const run = {
      id: randomUUID(),
      status: 'running' as const,
      createdAt: 1,
      updatedAt: 1,
      profileVersion: null,
      queries: [],
      options: { sourceIds: ['remotive' as const], overrides: {} },
      reason: null,
    };
    store.global.saveRun(run);
    const source = store.globalSource('progress', 'Fixture', 'https://example.com');
    const posting = (id: string, url: string) => ({
      ...sampleJob(),
      id,
      canonicalUrl: url,
      provenance: [
        {
          sourceId: source.id,
          sourceKey: id,
          url,
          collectedAt: 1,
          rawSha256: 'a'.repeat(64),
          fields: {},
        },
      ],
    });
    const old = posting('existing-job', 'https://example.com/existing');
    const fresh = posting('new-job', 'https://example.com/new');
    store.batch(source, [old], store.source(source.id)!.state, 'seed', false, 1);
    const update = { ...old, contentSha256: 'b'.repeat(64), descriptionText: 'Updated posting' };
    store.ingestDiscovered(run.id, source, [update, fresh], 'page');
    store.global.checkComplete(run.id, 'page');
    store.global.employerChecked(run.id, 'a', true);
    store.global.employerChecked(run.id, 'b', false);
    store.global.checkComplete(run.id, 'b');
    const failed = {
      id: 'archive',
      runId: run.id,
      sourceId: 'common-crawl',
      kind: 'provider' as const,
      payload: {},
      status: 'running' as const,
      nextAt: 0,
      attempts: 0,
      error: null,
      priority: 0,
    };
    store.global.enqueue(failed);
    store.global.saveTask({ ...failed, status: 'pending', nextAt: 9000, error: 'REQUEST_TIMEOUT' });
    const original = store.global.progress(run);
    expect(original).toMatchObject({
      employersChecked: 2,
      employersAdded: 1,
      unchangedChecks: 1,
      jobsAdded: 1,
      jobsUpdated: 1,
      waiting: [{ sourceId: 'common-crawl', reason: 'request-timeout', retryAt: 9000 }],
    });
    store.close();
    store = new CareerStore(path);
    store.ingestDiscovered(run.id, source, [update, fresh], 'page');
    store.global.checkComplete(run.id, 'page');
    store.global.checkComplete(run.id, 'b');
    expect(store.global.progress(run)).toEqual(original);
    store.global.saveTask({ ...failed, status: 'done' });
    expect(store.global.progress(run)?.waiting).toEqual([]);
    expect(store.global.progress(run)!.sequence).toBeGreaterThan(original!.sequence);
    expect(store.cacheStats.misses).toBe(0);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
