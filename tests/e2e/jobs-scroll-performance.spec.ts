/** Opt-in offline measurement against compiled Electron bundles; no live collection. */
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test } from '@playwright/test';
import { CareerStore } from '../../packages/storage/src/career';
import { sampleCandidate, sampleJob } from '../fixtures/ranking-v2';

test('measures scrolling and Jobs IPC with a directory-sized collected-source registry', async () => {
  test.skip(!process.env.ROVDO_JOBS_BENCHMARK, 'Opt-in performance measurement');
  test.setTimeout(180_000);
  const dir = test.info().outputPath('jobs-scroll-data');
  await mkdir(dir, { recursive: true });
  const path = resolve(dir, 'rovdo.sqlite');
  const store = new CareerStore(path);
  store.saveProfile(sampleCandidate());
  store.saveCollectionScope({ version: 1, countries: ['US'], origin: 'user' });
  store.setting('automatic-company-discovery', 'false');
  const source = store.globalSource('scroll', 'Fixture', 'https://careers.example');
  const state = store.sources()[0]!.state;
  store.batch(
    source,
    Array.from({ length: 240 }, (_, i) => ({
      ...sampleJob(),
      id: `scroll-${i}`,
      canonicalUrl: `https://careers.example/${i}`,
      provenance: [
        {
          sourceId: source.id,
          sourceKey: String(i),
          url: `https://careers.example/${i}`,
          collectedAt: 1,
          rawSha256: 'a'.repeat(64),
          fields: {},
        },
      ],
    })),
    state,
    'fixture',
    false,
    Date.now(),
  );
  for (const job of store.jobs().slice(0, 30)) store.saveJob(job.id, true);
  store.close();
  const db = new DatabaseSync(path);
  db.exec('BEGIN');
  for (let i = 1; i < 9907; i++) {
    const config = {
      ...source,
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      tenant: `fixture-${i}`,
    };
    db.prepare('INSERT INTO job_source VALUES(?,?,?)').run(
      config.id,
      JSON.stringify(config),
      JSON.stringify(state),
    );
  }
  db.exec('COMMIT');
  db.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const app = await electron.launch({
    args: [resolve('apps/desktop'), `--rovdo-data-dir=${dir}`],
    env,
  });
  try {
    const page = await app.firstWindow();
    await expect(
      page.getByRole('heading', { name: 'Workspace overview', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Jobs', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Find your next job', exact: true }),
    ).toBeVisible();
    const rows = [];
    for (const name of [
      'Find Jobs',
      'Saved Jobs (30)',
      'Ranking Methods',
      'Scope & Collection',
      'Companies',
    ]) {
      await page
        .getByRole('navigation', { name: 'Jobs views' })
        .getByRole('button', { name, exact: true })
        .click();
      // Allow page-specific refresh and initial ranking to settle before the samples.
      await page.waitForTimeout(3000);
      const session = await app.context().newCDPSession(page);
      await session.send('Performance.enable');
      const before = await session.send('Performance.getMetrics');
      const samples = [];
      for (let i = 0; i < 3; i++) {
        await page.mouse.wheel(0, i % 2 ? -500 : 500);
        samples.push(
          await page.evaluate(
            async ({ summary, savedOnly }) => {
              const start = performance.now();
              const r = await window.rovdo!.careerCommand({
                op: 'view',
                summary,
                search: {
                  query: '',
                  company: '',
                  workMode: 'all',
                  savedOnly,
                  includeExcluded: false,
                  pageSize: 10,
                },
              });
              if (!r.ok || r.view.totalJobs !== 240) throw new Error('Unexpected fixture result');
              if (!summary && r.view.matchedCount !== (savedOnly ? 30 : 240))
                throw new Error('Unexpected filtered fixture count');
              if (r.view.matches.length !== (summary ? 0 : 10))
                throw new Error('Unexpected fixture page size');
              if (
                savedOnly &&
                r.view.matches.some((match) => !r.view.savedIds.includes(match.job.id))
              )
                throw new Error('Unsaved job returned on Saved Jobs');
              return performance.now() - start;
            },
            {
              summary: !['Find Jobs', 'Saved Jobs (30)'].includes(name),
              savedOnly: name === 'Saved Jobs (30)',
            },
          ),
        );
      }
      const after = await session.send('Performance.getMetrics');
      rows.push({
        page: name,
        savedOnly: name === 'Saved Jobs (30)',
        ipcMs: samples,
        rendererTaskSeconds:
          after.metrics.find((m) => m.name === 'TaskDuration')!.value -
          before.metrics.find((m) => m.name === 'TaskDuration')!.value,
      });
      await session.detach();
    }
    await mkdir('artifacts/jobs-performance', { recursive: true });
    await writeFile(
      `artifacts/jobs-performance/${process.env.ROVDO_JOBS_BENCHMARK}-electron.json`,
      JSON.stringify(rows, null, 2),
    );
  } finally {
    await app.close();
  }
});
