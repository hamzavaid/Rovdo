import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test } from '@playwright/test';
import { BUILTIN_RANKINGS } from '@rovdo/career';
import { validateApprovedApplicationContext } from '@rovdo/shared';
import { AtsAdapter } from '../../packages/job-sources/src/index';
import { CareerStore } from '../../packages/storage/src/career';
import { sampleCandidate } from '../fixtures/ranking-v2';

test('approves document inputs over the desktop bridge and retains the snapshot after restart', async () => {
  const dir = test.info().outputPath('document-input-data');
  await mkdir(dir, { recursive: true });
  const dbPath = resolve(dir, 'rovdo.sqlite');
  const store = new CareerStore(dbPath);
  const source = {
    id: '00000000-0000-4000-8000-000000000001',
    ats: 'greenhouse' as const,
    tenant: 'fixture',
    company: 'Fixture Company',
    enabled: false,
    region: 'global' as const,
    intervalMs: 86400000,
    termsReviewedAt: '2026-10-16T00:00:00.000Z',
    timezone: 'UTC',
    priority: 0,
    missingGracePolls: 3,
  };
  const profile = sampleCandidate();
  profile.facts = [
    {
      id: 'skill',
      field: 'skill',
      value: 'TypeScript',
      verified: true,
      source: { kind: 'user', reference: 'Fixture', capturedAt: source.termsReviewedAt },
    },
  ];
  store.saveProfile(profile);
  store.saveSource(source);
  const jobs = new AtsAdapter(source).normalize({
    jobs: [
      {
        id: 1,
        title: 'TypeScript Engineer',
        content: 'Required skill: TypeScript.',
        location: { name: 'Remote' },
        absolute_url: 'https://boards.greenhouse.io/fixture/jobs/1',
      },
    ],
  });
  store.batch(source, jobs, store.source(source.id)!.state, 'fixture-poll', true, Date.now());
  store.close();

  // Construct the pre-Phase 4 schema in this isolated fixture while preserving seeded career data.
  const db = new DatabaseSync(dbPath);
  db.exec('DROP TABLE document_input_snapshot; DELETE FROM career_schema WHERE version = 10');
  db.close();

  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const launch = () =>
    electron.launch({ args: [resolve('apps/desktop'), `--rovdo-data-dir=${dir}`], env });
  const desktop = await launch();
  const request = {
    op: 'preview' as const,
    jobId: jobs[0]!.id,
    rankingId: BUILTIN_RANKINGS[1]!.id,
    kind: 'cover-letter' as const,
    factIds: ['skill'],
    qualificationIds: [],
  };
  let confirmation;
  let confirmed;
  try {
    const page = await desktop.firstWindow();
    await page.waitForLoadState('load');
    await expect(page.getByText('Desktop connected', { exact: true })).toBeVisible();
    const preview = await page.evaluate((input) => window.rovdo!.documentInputs(input), request);
    if (!preview.ok || preview.kind !== 'preview') throw Error(JSON.stringify(preview));
    expect(preview.context.candidate.facts.map((fact) => fact.value)).toEqual(['TypeScript']);
    expect(preview.context.template.id).toBe('bundled:cover-letter');
    confirmation = {
      op: 'confirm' as const,
      reviewId: preview.reviewId,
      expectedContextSha256: preview.context.hashes.context,
    };
    confirmed = await page.evaluate((input) => window.rovdo!.documentInputs(input), confirmation);
    if (!confirmed.ok || confirmed.kind !== 'confirmed') throw Error(JSON.stringify(confirmed));
  } finally {
    await desktop.close();
  }

  const restarted = await launch();
  try {
    const page = await restarted.firstWindow();
    await page.waitForLoadState('load');
    await expect(page.getByText('Desktop connected', { exact: true })).toBeVisible();
    expect(
      await page.evaluate((input) => window.rovdo!.documentInputs(input), confirmation),
    ).toEqual({
      ok: false,
      code: 'DOCUMENT_REVIEW_REQUIRED',
    });
  } finally {
    await restarted.close();
  }
  const reopened = new CareerStore(dbPath);
  try {
    const snapshot = reopened.documentInputSnapshot(confirmed.snapshotId);
    expect(snapshot?.reviewedContextSha256).toBe(confirmation.expectedContextSha256);
    const context = await validateApprovedApplicationContext(snapshot?.context);
    expect(context.hashes.context).toBe(confirmed.contextSha256);
    expect(reopened.profile()).toEqual(profile);
    expect(reopened.job(request.jobId).id).toBe(request.jobId);
  } finally {
    reopened.close();
  }
});
