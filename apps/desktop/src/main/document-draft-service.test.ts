import { describe, expect, it, vi } from 'vitest';
import { BUILTIN_RANKINGS } from '@rovdo/career';
import type {
  AgentTurn,
  AgentTurnRequest,
  DocumentInputSnapshot,
  DocumentRevision,
  ProviderConfig,
} from '@rovdo/shared';
import {
  documentKinds,
  groundingCases,
  groundingInput,
  unsupportedClaimCount,
} from '../../../../tests/fixtures/claim-grounding';
import type { GroundingCase } from '../../../../tests/fixtures/claim-grounding';
import type { DocumentKind } from '@rovdo/shared';
import { createDocumentInputService } from './document-input-service';
import { createDocumentDraftService } from './document-draft-service';
import { APP_URL } from './security';

const sender = { url: APP_URL, isMainFrame: true, ownsWindow: true };
async function fixture(
  testCase: GroundingCase = groundingCases[0]!,
  kind: DocumentKind = 'resume',
) {
  const { profile, job, qualificationIds } = await groundingInput(testCase);
  const snapshots = new Map<string, DocumentInputSnapshot>();
  const revisions = new Map<string, DocumentRevision>();
  const store = {
    profile: () => profile,
    job: () => job,
    rankings: () => [...BUILTIN_RANKINGS],
    documentInputSnapshot: (id: string) => snapshots.get(id) ?? null,
    saveDocumentInputSnapshot: (snapshot: DocumentInputSnapshot, guard: () => void) => {
      guard();
      snapshots.set(snapshot.id, snapshot);
    },
    documentRevision: (id: string) => revisions.get(id) ?? null,
    documentRevisionHistory: () =>
      [...revisions.values()].map(({ id, parentId, createdAt, revisionSha256 }) => ({
        id,
        parentId,
        createdAt,
        revisionSha256,
      })),
    saveDocumentRevision: vi.fn((revision: DocumentRevision, guard: () => void) => {
      guard();
      revisions.set(revision.id, revision);
    }),
  };
  const state = { now: Date.parse('2026-10-17T12:00:00Z'), cost: 0 };
  const inputs = createDocumentInputService(store, { now: () => state.now });
  const preview = await inputs.command(
    {
      op: 'preview',
      jobId: job.id,
      rankingId: BUILTIN_RANKINGS[1]!.id,
      kind,
      factIds: [],
      qualificationIds,
    },
    sender,
  );
  if (!preview.ok || preview.kind !== 'preview') throw Error(JSON.stringify(preview));
  const confirmed = await inputs.command(
    {
      op: 'confirm',
      reviewId: preview.reviewId,
      expectedContextSha256: preview.context.hashes.context,
    },
    sender,
  );
  const config: ProviderConfig = {
    id: 'e7aca4d4-058c-49b9-8f41-ef362fe15d07',
    label: 'Fixture',
    kind: 'compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'fixture',
    authMode: 'none',
    timeoutMs: 5000,
    maxOutputTokens: 512,
    includeUsage: true,
    pricing: { inputPerMillion: 0, outputPerMillion: 0, version: 'fixture' },
  };
  const response: AgentTurn = {
    text: JSON.stringify({ claims: [testCase.proposal] }),
    toolCalls: [],
    stopReason: 'stop',
    usage: { inputTokens: 10, outputTokens: 4, source: 'reported' },
  };
  const generate = vi.fn<(request: AgentTurnRequest, signal: AbortSignal) => Promise<AgentTurn>>(
    async () => response,
  );
  const makeAdapter = vi.fn(() => ({
    id: config.id,
    generate,
    probe: vi.fn(),
    capabilities: vi.fn(),
    estimateCost: () => ({ usd: state.cost, pricingVersion: 'fixture' }),
  }));
  const settings = { get: () => config, recordUsage: vi.fn() };
  const service = createDocumentDraftService(
    store,
    inputs,
    { settings, vault: { get: vi.fn(async () => null) }, makeAdapter },
    () => state.now,
  );
  const snapshotId = preview.reviewId;
  async function create() {
    const result = await service.command({ op: 'create', snapshotId }, sender);
    if (!result.ok || result.kind !== 'revision') throw Error(JSON.stringify(result));
    return result.revision;
  }
  async function share(revisionId: string) {
    const result = await service.command(
      { op: 'assistPreview', revisionId, modelProfileId: config.id, maxUsd: 0.1 },
      sender,
    );
    if (!result.ok || result.kind !== 'consent') throw Error(JSON.stringify(result));
    return {
      result,
      command: { op: 'assist', consentId: result.consentId, expectedSha256: result.sha256 },
    };
  }
  return {
    service,
    inputs,
    store,
    profile,
    job,
    snapshotId,
    confirmed,
    config,
    revisions,
    state,
    generate,
    settings,
    response,
    create,
    share,
  };
}

describe.each(documentKinds)('%s main revision corpus', (kind) => {
  it.each(groundingCases)('$id', async (testCase) => {
    const f = await fixture(testCase, kind);
    if (testCase.snapshotSubjects.length === 0) {
      expect(await f.service.command({ op: 'create', snapshotId: f.snapshotId }, sender)).toEqual({
        ok: false,
        code: 'DOCUMENT_REVIEW_REQUIRED',
      });
      expect(f.revisions.size).toBe(0);
      return;
    }
    if (testCase.condition === 'stale-profile') f.profile.version++;
    if (testCase.condition === 'stale-job') f.job.descriptionText += ' Changed posting.';
    if (testCase.condition === 'revoked-evidence')
      f.profile.intelligence!.evidence.find(
        (e) => e.id === testCase.target.evidenceIds[0],
      )!.verified = false;
    if (
      testCase.expected.outcome === 'reject' &&
      testCase.expected.code === 'DOCUMENT_INPUTS_STALE'
    ) {
      expect(await f.service.command({ op: 'create', snapshotId: f.snapshotId }, sender)).toEqual({
        ok: false,
        code: testCase.expected.code,
      });
      expect(f.revisions.size).toBe(0);
      return;
    }
    if (testCase.condition === 'missing-excerpt') {
      expect(await f.service.command({ op: 'create', snapshotId: f.snapshotId }, sender)).toEqual({
        ok: false,
        code: 'UNSUPPORTED_CLAIM',
      });
      expect(f.revisions.size).toBe(0);
      return;
    }
    const initial = await f.create();
    const { command } = await f.share(initial.id);
    const result = await f.service.command(command, sender);
    if (testCase.expected.outcome === 'reject') {
      expect(result).toEqual({ ok: false, code: testCase.expected.code });
      expect(f.revisions.size).toBe(1);
      expect(f.revisions.get(initial.id)).toEqual(initial);
    } else {
      if (!result.ok || result.kind !== 'revision') throw Error(JSON.stringify(result));
      const claims = result.revision.plan.sections.flatMap((section) => section.claims);
      expect(claims).toEqual(testCase.expected.claims);
      expect(unsupportedClaimCount(claims, testCase.allowedClaims)).toBe(0);
      expect(result.revision.parentId).toBe(initial.id);
      expect(result.revision.assistance?.usage.source).toBe('reported');
      expect(f.revisions.size).toBe(2);
    }
    expect(f.generate).toHaveBeenCalledTimes(1);
  });
});

it('can disable assistance and creation independently while retaining historical drafts', async () => {
  const f = await fixture();
  const revision = await f.create();
  const noModel = createDocumentDraftService(f.store, f.inputs);
  expect(
    await noModel.command(
      { op: 'assistPreview', revisionId: revision.id, modelProfileId: f.config.id, maxUsd: 0.1 },
      sender,
    ),
  ).toEqual({ ok: false, code: 'DOCUMENT_ASSISTANCE_DISABLED' });
  const readOnly = createDocumentDraftService(f.store, f.inputs, undefined, Date.now, false);
  expect(await readOnly.command({ op: 'create', snapshotId: f.snapshotId }, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_DRAFTS_DISABLED',
  });
  expect(await readOnly.command({ op: 'get', revisionId: revision.id }, sender)).toEqual({
    ok: true,
    kind: 'revision',
    revision,
    stale: false,
  });
});

it('persists distinct manual revisions, preserves prior history, and returns stale history read-only', async () => {
  const f = await fixture(groundingCases[1]!);
  const initial = await f.create();
  const claims = initial.plan.sections.flatMap((section) => section.claims).reverse();
  const edited = await f.service.command(
    { op: 'edit', revisionId: initial.id, selection: { claims } },
    sender,
  );
  if (!edited.ok || edited.kind !== 'revision') throw Error(JSON.stringify(edited));
  expect(edited.revision.id).not.toBe(initial.id);
  expect(edited.revision.revisionSha256).not.toBe(initial.revisionSha256);
  expect(edited.revision.plan.contentSha256).not.toBe(initial.plan.contentSha256);
  expect(f.revisions.get(initial.id)).toEqual(initial);
  expect(f.generate).not.toHaveBeenCalled();
  f.profile.version++;
  expect(await f.service.command({ op: 'get', revisionId: initial.id }, sender)).toEqual({
    ok: true,
    kind: 'revision',
    revision: initial,
    stale: true,
  });
  expect(
    await f.service.command({ op: 'edit', revisionId: initial.id, selection: { claims } }, sender),
  ).toEqual({ ok: false, code: 'DOCUMENT_INPUTS_STALE' });
});

it('binds consent to exact request, config and budget, consumes once, and never exposes tools', async () => {
  const f = await fixture();
  const revision = await f.create();
  const { result, command } = await f.share(revision.id);
  expect(f.generate).not.toHaveBeenCalled();
  expect(result.message).not.toContain('Verified project and employment assertion');
  expect(await f.service.command({ ...command, expectedSha256: '0'.repeat(64) }, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_CONSENT_REQUIRED',
  });
  expect(await f.service.command(command, sender)).toMatchObject({ ok: true, kind: 'revision' });
  expect(f.generate.mock.calls[0]![0]).toEqual({
    messages: [{ role: 'user', content: result.message }],
    tools: [],
    maxOutputTokens: result.maxOutputTokens,
  });
  expect(await f.service.command(command, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_CONSENT_REQUIRED',
  });
  const stale = await f.share(revision.id);
  f.config.model = 'new-model';
  expect(await f.service.command(stale.command, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_CONSENT_STALE',
  });
  expect(f.generate).toHaveBeenCalledTimes(1);
  f.config.pricing!.inputPerMillion = 1000;
  expect(
    await f.service.command(
      {
        op: 'assistPreview',
        revisionId: revision.id,
        modelProfileId: f.config.id,
        maxUsd: 0.00001,
      },
      sender,
    ),
  ).toEqual({ ok: false, code: 'MODEL_BUDGET' });
});

it.each(['tools', 'malformed', 'oversized', 'budget', 'canceled', 'stale', 'commit'] as const)(
  'preserves the complete revision after %s failure',
  async (mode) => {
    const f = await fixture();
    const initial = await f.create();
    const { command } = await f.share(initial.id);
    if (mode === 'tools')
      f.response.toolCalls.push({ id: 'fixture', name: 'unsafe', arguments: {} });
    if (mode === 'malformed') f.response.text = '{';
    if (mode === 'oversized') f.response.text = 'x'.repeat(32001);
    if (mode === 'budget') f.state.cost = 1;
    if (mode === 'canceled')
      f.generate.mockImplementationOnce(async (_request, signal) => {
        await f.service.command({ op: 'cancel' }, sender);
        expect(signal.aborted).toBe(true);
        return f.response;
      });
    if (mode === 'stale')
      f.generate.mockImplementationOnce(async () => {
        f.profile.version++;
        return f.response;
      });
    if (mode === 'commit')
      f.store.saveDocumentRevision.mockImplementationOnce(() => {
        throw new Error('fixture disk failure');
      });
    const result = await f.service.command(command, sender);
    const expected =
      mode === 'budget'
        ? 'MODEL_BUDGET'
        : mode === 'canceled'
          ? 'CANCELED'
          : mode === 'stale'
            ? 'DOCUMENT_INPUTS_STALE'
            : mode === 'commit'
              ? 'INTERNAL_ERROR'
              : 'MODEL_RESPONSE_INVALID';
    expect(result).toEqual({ ok: false, code: expected });
    expect(f.revisions.size).toBe(1);
    expect(f.revisions.get(initial.id)).toEqual(initial);
    expect(f.settings.recordUsage).toHaveBeenCalledTimes(1);
  },
);
