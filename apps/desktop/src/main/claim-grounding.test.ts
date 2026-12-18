import { BUILTIN_RANKINGS } from '@rovdo/career';
import type { DocumentInputSnapshot } from '@rovdo/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  documentKinds,
  groundingCases,
  groundingInput,
  unsupportedClaimCount,
} from '../../../../tests/fixtures/claim-grounding';
import { createDocumentInputService } from './document-input-service';
import { APP_URL } from './security';

const sender = { url: APP_URL, isMainFrame: true, ownsWindow: true };

it('freezes exactly 30 uniquely identified cases with both accepted and rejected outcomes', () => {
  expect(groundingCases).toHaveLength(30);
  expect(new Set(groundingCases.map((item) => item.id)).size).toBe(30);
  expect(groundingCases.filter((item) => item.expected.outcome === 'accept')).toHaveLength(10);
  expect(groundingCases.filter((item) => item.expected.outcome === 'reject')).toHaveLength(20);
});

describe.each(documentKinds)('%s claim corpus', (kind) => {
  it.each(groundingCases)('$id', async (testCase) => {
    const { profile, job, qualificationIds } = await groundingInput(testCase);
    const saved = new Map<string, DocumentInputSnapshot>();
    const service = createDocumentInputService(
      {
        profile: () => profile,
        job: () => job,
        rankings: () => [...BUILTIN_RANKINGS],
        documentInputSnapshot: (id) => saved.get(id) ?? null,
        saveDocumentInputSnapshot: (snapshot, guard) => {
          guard();
          saved.set(snapshot.id, snapshot);
        },
      },
      { now: () => Date.parse('2026-10-17T12:00:00Z') },
    );
    const preview = await service.command(
      {
        op: 'preview',
        kind,
        jobId: job.id,
        rankingId: BUILTIN_RANKINGS[1]!.id,
        factIds: [],
        qualificationIds,
      },
      sender,
    );
    if (!preview.ok || preview.kind !== 'preview') throw Error(JSON.stringify(preview));
    expect(preview.context.claims.map((claim) => claim.subject)).toEqual(testCase.snapshotSubjects);
    expect(preview.context.omitted).toEqual(testCase.omissions);
    if (testCase.snapshotSubjects.length) {
      const binding = preview.context.claims[0]!;
      expect(binding.evidenceIds).toEqual(testCase.target.evidenceIds);
      const qualifications = preview.context.candidate.qualifications;
      const records = [
        ...qualifications.skills,
        ...qualifications.experience,
        ...qualifications.education,
        ...qualifications.projects,
        ...qualifications.certifications,
      ];
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ [testCase.target.field]: testCase.target.value });
      expect(qualifications.evidence.map((evidence) => evidence.id)).toEqual(
        testCase.target.evidenceIds,
      );
    }
    const confirmed = await service.command(
      {
        op: 'confirm',
        reviewId: preview.reviewId,
        expectedContextSha256: preview.context.hashes.context,
      },
      sender,
    );
    if (testCase.snapshotSubjects.length === 0) {
      expect(confirmed).toEqual({ ok: false, code: 'DOCUMENT_NO_SUPPORTED_CLAIMS' });
      expect(saved.size).toBe(0);
    } else {
      expect(confirmed).toMatchObject({ ok: true, kind: 'confirmed' });
      if (testCase.condition === 'stale-profile') profile.version++;
      if (testCase.condition === 'stale-job') job.descriptionText += ' Changed posting.';
      if (testCase.condition === 'revoked-evidence') {
        profile.intelligence!.evidence.find(
          (e) => e.id === testCase.target.evidenceIds[0],
        )!.verified = false;
      }
      if (
        testCase.expected.outcome === 'reject' &&
        testCase.expected.code === 'DOCUMENT_INPUTS_STALE'
      ) {
        await expect(service.requireFreshContext(preview.reviewId)).rejects.toThrow(
          testCase.expected.code,
        );
        expect(saved.size).toBe(1);
      } else {
        await expect(service.requireFreshContext(preview.reviewId)).resolves.toMatchObject({
          claims: preview.context.claims,
        });
      }
    }

    // A fake provider supplies the candidate proposal as untrusted data. These assertions
    // validate the independent corpus oracle; the Phase 4.3 planner must consume it later.
    const provider = vi.fn(async () => structuredClone([testCase.proposal]));
    const proposed = await provider();
    expect(provider).toHaveBeenCalledTimes(1);
    expect(unsupportedClaimCount(proposed, testCase.allowedClaims)).toBe(
      testCase.expected.outcome === 'accept' ? 0 : 1,
    );
    expect(unsupportedClaimCount(testCase.expected.claims, testCase.allowedClaims)).toBe(0);
  });
});

it('detects added unsupported assertions even when the subject, field, value and citation are genuine', () => {
  const expected = groundingCases[6]!.allowedClaims;
  const actual = [
    ...expected,
    { ...expected[0]!, statement: 'A verified backend project with 99% uptime' },
  ];
  expect(unsupportedClaimCount(actual, expected)).toBe(1);
});
