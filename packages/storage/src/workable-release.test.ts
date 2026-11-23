import { expect, it } from 'vitest';
import {
  STARTER_DIRECTORY,
  SUPPLIED_STARTER_DIRECTORY,
  feedFromUrl,
  installStarterDirectory,
} from '@rovdo/job-sources';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CareerStore } from './career';

it('ships a dated reviewed Workable cohort alongside every previous employer', () => {
  const cohort = STARTER_DIRECTORY.employers.filter((e) =>
    e.boards.some((b) => b.adapter === 'workable'),
  );
  expect(STARTER_DIRECTORY.releasedAt).toBe('2026-11-22T00:00:00.000Z');
  expect(cohort.length).toBeGreaterThanOrEqual(15);
  expect(cohort.length).toBeLessThanOrEqual(30);
  expect(STARTER_DIRECTORY.employers).toHaveLength(9940 + cohort.length);
  for (const employer of cohort) {
    expect(employer.categories.length).toBeGreaterThan(0);
    expect(employer.referenceSets).toEqual([{ id: 'broader', edition: '2026-11' }]);
    expect(employer.provenance.some((p) => p.url.includes('help.workable.com/'))).toBe(true);
    for (const board of employer.boards) expect(feedFromUrl(board.url)?.ats).toBe('workable');
  }
});

it('installs the current cohort without resetting names, opt-outs or board verification', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rovdo-workable-release-'));
  const file = join(directory, 'career.sqlite');
  let store = new CareerStore(file);
  store.global.rememberCompany(
    { ats: 'workable', tenant: 'huggingface', region: 'global' },
    'My employer label',
    'https://apply.workable.com/huggingface',
    1,
  );
  store.global.setBoardEnabled('workable:huggingface:global', false);
  try {
    await installStarterDirectory(SUPPLIED_STARTER_DIRECTORY, store);
    expect(store.starterDirectoryPage({}).total).toBe(9940);
    await installStarterDirectory(STARTER_DIRECTORY, store);
    expect(store.global.board('workable:huggingface:global')).toMatchObject({
      company: 'My employer label',
      enabled: false,
      lastSuccess: null,
    });
    expect(store.global.companyPage({ provider: 'workable' }).total).toBeGreaterThanOrEqual(15);
    const count = store.starterDirectoryPage({}).total;
    store.close();
    store = new CareerStore(file);
    await installStarterDirectory(STARTER_DIRECTORY, store);
    await installStarterDirectory(SUPPLIED_STARTER_DIRECTORY, store);
    expect(store.starterDirectoryPage({}).total).toBe(count);
    expect(count).toBe(9957);
    expect(store.global.companyPage({}).total).toBe(9924);
    expect(store.global.board('workable:huggingface:global')?.enabled).toBe(false);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30000);
