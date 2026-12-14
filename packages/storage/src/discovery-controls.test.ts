import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { CareerStore } from './career';
import { GlobalDiscoveryEngine } from '@rovdo/job-discovery';
it('shows newly verified boards for the latest company run even when the inventory is filtered', () => {
  const store = new CareerStore(':memory:');
  try {
    const run = {
      id: randomUUID(),
      lane: 'companies' as const,
      status: 'running' as const,
      createdAt: 1,
      updatedAt: 1,
      profileVersion: null,
      queries: [],
      options: { sourceIds: ['wayback' as const], overrides: {} },
      reason: null,
    };
    store.global.saveRun(run);
    for (const [tenant, at] of [
      ['older', 2],
      ['newest', 3],
      ['repeat', 4],
      ['third', 5],
      ['fourth', 6],
    ] as const) {
      const feed = { ats: 'lever', tenant, region: 'global' };
      store.global.rememberCompany(feed, tenant, `https://jobs.lever.co/${tenant}`, 1);
      if (tenant === 'repeat') store.global.validateCompany(feed, 2);
      store.global.validateCompany(feed, at, { progress: { runId: run.id, completeCheck: true } });
    }
    const page = store.global.companyPage({ query: 'no matching employer' });
    expect(page.rows).toEqual([]);
    expect(page.newlyVerified).toEqual([
      { identity: 'lever:fourth:global', company: 'fourth', tenant: 'fourth' },
      { identity: 'lever:third:global', company: 'third', tenant: 'third' },
      { identity: 'lever:newest:global', company: 'newest', tenant: 'newest' },
      { identity: 'lever:older:global', company: 'older', tenant: 'older' },
    ]);
    expect(
      store.global.companyPage({ status: 'newly-verified' }).rows.map((row) => row.tenant),
    ).toEqual(['fourth', 'third', 'newest', 'older']);
    expect(store.global.companyPage({ status: 'verified', query: 'repeat' }).total).toBe(1);
    store.global.saveRun({ ...run, status: 'completed' });
    store.global.saveRun({ ...run, id: randomUUID(), createdAt: 5, updatedAt: 5 });
    expect(store.global.companyPage().newlyVerified).toEqual([]);
  } finally {
    store.close();
  }
});
it('pages company inventory, persists opt-outs and does not mutate collected jobs', async () => {
  const store = new CareerStore(':memory:');
  store.saveCollectionScope({ version: 1, countries: ['US'], origin: 'user' });
  try {
    for (let n = 0; n < 12; n++) {
      const feed = { ats: 'lever', tenant: `fixture${n}`, region: 'global' };
      store.global.rememberCompany(feed, `Company ${n}`, `https://jobs.lever.co/fixture${n}`, 1);
      store.global.validateCompany(feed, 2);
    }
    expect(store.global.companyPage({}).rows).toHaveLength(10);
    expect(store.global.companyPage({ offset: 10 }).rows).toHaveLength(2);
    store.global.configureBoard('lever:fixture0:global', 'retire');
    expect(store.global.companyPage({ status: 'disabled' }).total).toBe(1);
    expect(store.global.companyPage({}).verified).toBe(12);
    store.global.configureBoard('lever:fixture1:global', 'interval', 86400000);
    expect(store.global.board('lever:fixture1:global')?.intervalMs).toBe(86400000);
    expect(store.jobCount()).toBe(0);
    store.global.reserveCompanyRequest('wayback', Date.now());
    store.global.recordFinderBoard('wayback', 'lever:fixture1:global');
    store.global.recordFinderBoard('wayback', 'lever:fixture1:global');
    expect(store.global.finderYield('wayback')).toEqual({ requests: 1, verified: 1, yield: 1 });
  } finally {
    store.close();
  }
});
it('shows only running company tasks that hold a current board lease', () => {
  const store = new CareerStore(':memory:');
  try {
    const run = {
      id: randomUUID(),
      lane: 'companies' as const,
      status: 'running' as const,
      createdAt: 1,
      updatedAt: 1,
      profileVersion: null,
      queries: [],
      options: { sourceIds: ['lever' as const], overrides: {} },
      reason: null,
    };
    store.global.saveRun(run);
    const feed = { ats: 'lever', tenant: 'fixture', region: 'global' };
    const task = {
      id: 'check-fixture',
      runId: run.id,
      sourceId: 'lever',
      kind: 'ats' as const,
      payload: {},
      status: 'running' as const,
      nextAt: 0,
      attempts: 1,
      error: null,
      priority: 0,
    };
    store.global.rememberCompany(feed, 'Checking Fixture', 'https://jobs.lever.co/fixture', 1);
    store.global.enqueue(task);
    const read = () => store.global.checkingBoards(run.id);
    expect(read()).toEqual([]);
    expect(store.global.claimBoard('lever:fixture:global', task.id, Date.now())).toBe(true);
    expect(read()).toEqual([
      { identity: 'lever:fixture:global', company: 'Checking Fixture', tenant: 'fixture' },
    ]);
    store.global.saveTask({ ...task, status: 'done' });
    expect(read()).toEqual([]);
  } finally {
    store.close();
  }
});
it('records real stage events and redacted request history by lane', async () => {
  const store = new CareerStore(':memory:');
  store.saveCollectionScope({ version: 1, countries: ['US'], origin: 'user' });
  const engine = new GlobalDiscoveryEngine(store, {
    sleep: async () => {},
    transport: async () => ({ status: 200, headers: {}, body: Buffer.from('{"jobs":[]}') }),
  });
  try {
    const id = engine.start({ sourceIds: ['remotive'], overrides: {} });
    await engine.tick();
    expect(store.global.events(id).map((e) => e.stage)).toContain('acquire');
    expect(store.global.requests('jobs').total).toBeGreaterThan(0);
    expect(store.global.requests('companies').total).toBe(0);
    store.global.request({
      runId: id,
      sourceId: 'fixture',
      at: 1,
      target: 'https://example.com/jobs?secret=private',
      status: 200,
      durationMs: 1,
      bytes: 5,
      error: null,
      cached: false,
    });
    expect(store.global.requests('jobs').rows[0]!.target).toBe('https://example.com/jobs');
  } finally {
    await engine.shutdown();
    store.close();
  }
});
