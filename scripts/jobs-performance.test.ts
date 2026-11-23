/** Opt-in, offline service benchmark: npm test -- scripts/jobs-performance.test.ts. */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, cpus } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { expect, it, vi } from 'vitest';
import { CareerStore } from '@rovdo/storage';
import { DiscoveryEngine } from '@rovdo/job-discovery';
import { installStarterDirectory, STARTER_DIRECTORY } from '@rovdo/job-sources';
import { createCareerService } from '../apps/desktop/src/main/career-service';
import { sampleCandidate, sampleJob } from '../tests/fixtures/ranking-v2';

it.skipIf(!process.env.ROVDO_JOBS_BENCHMARK)(
  'measures Jobs refreshes with 9,907 collected boards and 240 cached jobs',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rovdo-jobs-perf-'));
    const path = join(dir, 'fixture.sqlite');
    const store = new CareerStore(path);
    const engine = new DiscoveryEngine(store);
    const service = createCareerService(store, engine, async () => {});
    try {
      store.saveProfile(sampleCandidate());
      store.saveCollectionScope({ version: 1, countries: ['US'], origin: 'user' });
      store.setting('automatic-company-discovery', 'false');
      await installStarterDirectory(STARTER_DIRECTORY, store);
      const source = store.globalSource('fixture', 'Fixture', 'https://careers.example');
      const state = store.sources()[0]!.state;
      store.batch(
        source,
        Array.from({ length: 240 }, (_, i) => ({
          ...sampleJob(),
          id: `perf-${i}`,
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
      // Bulk fixture setup avoids benchmarking the setup operation itself.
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
      const times: Record<string, number[]> = {};
      for (const name of ['sources', 'directory', 'rankingJobChoices'] as const) {
        const original = store[name].bind(store);
        vi.spyOn(store, name).mockImplementation((...args: unknown[]) => {
          const start = performance.now();
          try {
            return Reflect.apply(original, store, args);
          } finally {
            (times[name] ??= []).push(performance.now() - start);
          }
        });
      }
      const search = {
        query: '',
        company: '',
        workMode: 'all',
        savedOnly: false,
        includeExcluded: false,
        pageSize: 10,
      };
      const sender = { url: 'rovdo://app/index.html', isMainFrame: true, ownsWindow: true };
      const samples = [];
      for (const summary of [true, false]) {
        for (let i = 0; i < 6; i++) {
          const start = performance.now();
          const result = await service.command({ op: 'view', search, summary }, sender);
          const ms = performance.now() - start;
          expect(result.ok).toBe(true);
          if (!result.ok) throw new Error(result.code);
          expect(result.view.totalJobs).toBe(240);
          expect(result.view.matches).toHaveLength(summary ? 0 : 10);
          if (i) samples.push({ summary, ms, bytes: JSON.stringify(result).length });
        }
      }
      mkdirSync('artifacts/jobs-performance', { recursive: true });
      writeFileSync(
        `artifacts/jobs-performance/${process.env.ROVDO_JOBS_BENCHMARK}.json`,
        JSON.stringify(
          {
            node: process.version,
            cpu: cpus()[0]?.model,
            sources: 9907,
            jobs: 240,
            warmups: 1,
            samples,
            times,
          },
          null,
          2,
        ),
      );
    } finally {
      vi.restoreAllMocks();
      await service.shutdown();
      await engine.shutdown();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120_000,
);
