import { BUILTIN_RANKINGS } from '@rovdo/career';
import { sha256Text } from '@rovdo/shared';
import type { DocumentInputSnapshot } from '@rovdo/shared';
import { expect, it, vi } from 'vitest';
import { sampleCandidate, sampleJob } from '../../../../tests/fixtures/ranking-v2';
import { createDocumentInputService } from './document-input-service';
import { APP_URL } from './security';

const sender = { url: APP_URL, isMainFrame: true, ownsWindow: true };
const selection = {
  op: 'preview',
  jobId: 'original-job-id',
  rankingId: BUILTIN_RANKINGS[1]!.id,
  kind: 'resume',
  factIds: ['unverified'],
  qualificationIds: ['skills:typescript'],
} as const;

async function fixture() {
  const profile = sampleCandidate();
  const evidence = profile.intelligence!.evidence[0]!;
  evidence.sha256 = await sha256Text(evidence.excerpt);
  profile.facts = [
    {
      id: 'unverified',
      field: 'skill',
      value: 'Unverified skill',
      verified: false,
      source: { kind: 'user', reference: 'Fixture', capturedAt: '2026-10-17T00:00:00.000Z' },
    },
  ];
  const state = {
    profile,
    job: sampleJob(),
    rankings: structuredClone([...BUILTIN_RANKINGS]),
    now: Date.parse('2026-10-17T12:00:00.000Z'),
    template: { id: 'fixture-template', version: '1', contentSha256: 'a'.repeat(64) },
  };
  const saved = new Map<string, DocumentInputSnapshot>();
  const store = {
    profile: () => state.profile,
    job: () => state.job,
    rankings: () => state.rankings,
    documentInputSnapshot: (id: string) => saved.get(id) ?? null,
    saveDocumentInputSnapshot: vi.fn((snapshot: DocumentInputSnapshot, guard: () => void) => {
      guard();
      saved.set(snapshot.id, snapshot);
    }),
  };
  const service = createDocumentInputService(store, {
    now: () => state.now,
    templateFor: () => state.template,
  });
  async function preview() {
    const result = await service.command(selection, sender);
    if (!result.ok || result.kind !== 'preview') throw Error(JSON.stringify(result));
    return {
      ...result,
      command: {
        op: 'confirm',
        reviewId: result.reviewId,
        expectedContextSha256: result.context.hashes.context,
      },
    };
  }
  return { service, state, store, saved, preview };
}

it('resolves stored inputs, shows omissions and commits a single exact confirmation', async () => {
  const { service, state, store, saved, preview } = await fixture();
  const { context, command } = await preview();
  expect(context.job.id).toBe(state.job.id);
  expect(context.claims.map((item) => item.subject)).toEqual(['skills:typescript']);
  expect(context.omitted).toEqual([{ id: 'fact:unverified', reason: 'unverified' }]);
  expect(store.saveDocumentInputSnapshot).not.toHaveBeenCalled();
  await expect(service.requireFreshContext(command.reviewId)).rejects.toThrow(
    'DOCUMENT_REVIEW_REQUIRED',
  );

  state.now += 1_000;
  state.job.lastSeenAt += 1_000;
  state.job.provenance.push({
    sourceId: '00000000-0000-4000-8000-000000000001',
    sourceKey: state.job.sourceJobId,
    url: state.job.canonicalUrl,
    collectedAt: state.now,
    rawSha256: 'c'.repeat(64),
    fields: {},
  });
  const [confirmed, competing] = await Promise.all([
    service.command(command, sender),
    service.command(command, sender),
  ]);
  expect(confirmed).toMatchObject({ ok: true, kind: 'confirmed', snapshotId: command.reviewId });
  expect(competing).toEqual({ ok: false, code: 'BUSY' });
  expect(store.saveDocumentInputSnapshot).toHaveBeenCalledTimes(1);
  expect(await service.command(command, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_REVIEW_REQUIRED',
  });
  const persisted = saved.get(command.reviewId)!;
  expect(persisted.reviewedContextSha256).toBe(context.hashes.context);
  expect(persisted.context.approval.approvedAt).toBe('2026-10-17T12:00:01.000Z');
  expect(persisted.context.candidate).toEqual(context.candidate);
  expect(await service.requireFreshContext(persisted.id)).toEqual(persisted.context);
});

it('rejects untrusted frames, injected fields, unknown claims and mismatched review digests', async () => {
  const { service, saved, preview } = await fixture();
  for (const frame of [
    { ...sender, ownsWindow: false },
    { ...sender, isMainFrame: false },
    { ...sender, url: 'https://example.com/' },
  ]) {
    expect(await service.command(selection, frame)).toEqual({ ok: false, code: 'IPC_FORBIDDEN' });
  }
  expect(await service.command({ ...selection, profile: sampleCandidate() }, sender)).toEqual({
    ok: false,
    code: 'VALIDATION_ERROR',
  });
  expect(
    await service.command({ ...selection, qualificationIds: ['skills:unknown'] }, sender),
  ).toEqual({ ok: false, code: 'DOCUMENT_SELECTION_UNKNOWN' });
  const { command } = await preview();
  expect(
    await service.command({ ...command, expectedContextSha256: '0'.repeat(64) }, sender),
  ).toEqual({
    ok: false,
    code: 'DOCUMENT_REVIEW_REQUIRED',
  });
  expect(await service.command({ ...command, factIds: [] }, sender)).toEqual({
    ok: false,
    code: 'VALIDATION_ERROR',
  });
  expect(saved.size).toBe(0);
});

it.each([
  'profile revision',
  'evidence',
  'job content',
  'alias resolution',
  'ranking revision',
  'ranking deletion',
  'template',
] as const)('rejects confirmation after a change in %s', async (change) => {
  const { service, state, saved, preview } = await fixture();
  const { command } = await preview();
  switch (change) {
    case 'profile revision':
      state.profile.version++;
      break;
    case 'evidence':
      state.profile.intelligence!.evidence[0]!.verified = false;
      break;
    case 'job content':
      state.job.descriptionText = 'Changed posting';
      break;
    case 'alias resolution':
      state.job.id = 'replacement-job';
      break;
    case 'ranking revision':
      state.rankings[1]!.revision++;
      break;
    case 'ranking deletion':
      state.rankings.splice(1, 1);
      break;
    case 'template':
      state.template.contentSha256 = 'b'.repeat(64);
      break;
  }
  expect(await service.command(command, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_INPUTS_STALE',
  });
  expect(saved.size).toBe(0);
});

it('requires fresh review on expiry or frame invalidation and blocks all-omitted selections', async () => {
  const { service, state, saved, preview } = await fixture();
  const expired = await preview();
  state.now += 10 * 60 * 1_000;
  expect(await service.command(expired.command, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_REVIEW_REQUIRED',
  });
  const reloaded = await preview();
  const confirm = service.command(reloaded.command, sender);
  service.invalidateReviews();
  expect(await confirm).toEqual({ ok: false, code: 'DOCUMENT_REVIEW_REQUIRED' });

  const omitted = await service.command({ ...selection, qualificationIds: [] }, sender);
  if (!omitted.ok || omitted.kind !== 'preview') throw Error(JSON.stringify(omitted));
  expect(omitted.context.claims).toEqual([]);
  expect(
    await service.command(
      {
        op: 'confirm',
        reviewId: omitted.reviewId,
        expectedContextSha256: omitted.context.hashes.context,
      },
      sender,
    ),
  ).toEqual({ ok: false, code: 'DOCUMENT_NO_SUPPORTED_CLAIMS' });
  expect(saved.size).toBe(0);
});

it('checks under the write lock and rejects stale or corrupt records at later consumption', async () => {
  const { service, state, store, saved, preview } = await fixture();
  const first = await preview();
  store.saveDocumentInputSnapshot.mockImplementationOnce((_snapshot, guard) => {
    state.profile.version++;
    guard();
  });
  expect(await service.command(first.command, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_INPUTS_STALE',
  });
  expect(saved.size).toBe(0);

  const { command } = await preview();
  store.saveDocumentInputSnapshot.mockImplementationOnce(() => {
    throw Error('Simulated storage failure');
  });
  expect(await service.command(command, sender)).toEqual({ ok: false, code: 'INTERNAL_ERROR' });
  expect(saved.size).toBe(0);
  expect(await service.command(command, sender)).toMatchObject({ ok: true, kind: 'confirmed' });
  const record = saved.get(command.reviewId)!;
  state.profile.version++;
  await expect(service.requireFreshContext(record.id)).rejects.toThrow('DOCUMENT_INPUTS_STALE');
  record.context.hashes.context = '0'.repeat(64);
  await expect(service.requireFreshContext(record.id)).rejects.toThrow('CONTEXT_HASH_MISMATCH');
});
