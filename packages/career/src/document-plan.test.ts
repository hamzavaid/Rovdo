import { describe, expect, it } from 'vitest';
import { buildApprovedApplicationContext } from './application-context';
import { buildDocumentPlan, validateDocumentPlan } from './document-plan';
import { BUILTIN_RANKINGS } from './scorer-v2';
import {
  documentKinds,
  groundingCases,
  groundingInput,
  unsupportedClaimCount,
} from '../../../tests/fixtures/claim-grounding';

describe.each(documentKinds)('%s deterministic planner', (kind) => {
  it.each(
    groundingCases.filter(
      (item) =>
        item.expected.outcome !== 'reject' || item.expected.code !== 'DOCUMENT_INPUTS_STALE',
    ),
  )('$id', async (testCase) => {
    const input = await groundingInput(testCase);
    const context = await buildApprovedApplicationContext({
      ...input,
      ranking: BUILTIN_RANKINGS[1]!,
      template: { id: 'bundled:' + kind, version: '1', contentSha256: 'a'.repeat(64) },
      approval: {
        approvedAt: '2026-10-17T12:00:00Z',
        factIds: [],
        qualificationIds: input.qualificationIds,
      },
    });
    const selection = { claims: [testCase.proposal] };
    if (testCase.expected.outcome === 'reject') {
      await expect(buildDocumentPlan(context, kind, selection)).rejects.toThrow(
        testCase.expected.code,
      );
      return;
    }
    const plan = await buildDocumentPlan(context, kind, selection);
    const claims = plan.sections.flatMap((section) => section.claims);
    expect(claims).toEqual(testCase.expected.claims);
    expect(unsupportedClaimCount(claims, testCase.allowedClaims)).toBe(0);
    expect(await buildDocumentPlan(context, kind, selection)).toEqual(plan);
    expect(await validateDocumentPlan(plan, context)).toEqual(plan);
    const modified = structuredClone(plan);
    modified.sections.find((section) => section.claims.length)!.claims[0]!.statement += ' invented';
    await expect(validateDocumentPlan(modified, context)).rejects.toThrow();
  });
});
