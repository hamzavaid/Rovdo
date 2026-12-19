import { z } from 'zod';
import { ApprovedApplicationContextSchema } from './application-context';
import { DocumentKindSchema } from './document-inputs';
import { UsageSchema } from './byok';

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const DocumentSectionSchema = z.enum([
  'identity',
  'experience',
  'education',
  'skills',
  'projects',
  'certifications',
  'salutation',
  'opening',
  'qualifications',
  'closing',
]);
export type DocumentSection = z.infer<typeof DocumentSectionSchema>;

// Selection includes the entire field assertion. A valid subject ID alone cannot
// authorize a model-supplied value, wording or different evidence.
export const DocumentClaimSchema = z.strictObject({
  subject: z.string().min(1).max(250),
  field: z.string().min(1).max(40),
  value: z.string().min(1).max(4000),
  statement: z.string().min(1).max(4200),
  evidenceIds: z.array(z.string().min(1).max(250)).min(1).max(50),
});
export type DocumentClaim = z.infer<typeof DocumentClaimSchema>;
export const DocumentSelectionSchema = z.strictObject({
  claims: z.array(DocumentClaimSchema).min(1).max(500),
  sectionOrder: z.array(DocumentSectionSchema).min(1).max(10).optional(),
});
export type DocumentSelection = z.infer<typeof DocumentSelectionSchema>;
export const DocumentPlanSchema = z.strictObject({
  version: z.literal('document-plan-v1'),
  kind: DocumentKindSchema,
  contextSha256: sha256,
  template: ApprovedApplicationContextSchema.shape.template,
  sections: z
    .array(
      z.strictObject({
        id: DocumentSectionSchema,
        title: z.string().max(80),
        text: z.array(z.string().max(200)).max(3),
        claims: z.array(DocumentClaimSchema).max(500),
      }),
    )
    .min(1)
    .max(10),
  omitted: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(250),
        reason: z.enum([
          'unverified',
          'unsupported',
          'conflicting',
          'sensitive',
          'missing-excerpt',
          'no-renderable-fields',
        ]),
      }),
    )
    .max(1500),
  contentSha256: sha256,
});
export type DocumentPlan = z.infer<typeof DocumentPlanSchema>;
export const DocumentAssistanceManifestSchema = z.strictObject({
  profileId: z.uuid(),
  provider: z.enum(['openai', 'anthropic', 'compatible']),
  model: z.string().max(200),
  configurationSha256: sha256,
  consentSha256: sha256,
  usage: UsageSchema,
  estimatedUsd: z.number().finite().nonnegative(),
  pricingVersion: z.string().max(80),
});
export type DocumentAssistanceManifest = z.infer<typeof DocumentAssistanceManifestSchema>;
export const DocumentRevisionSchema = z
  .strictObject({
    id: z.uuid(),
    snapshotId: z.uuid(),
    parentId: z.uuid().nullable(),
    parentSha256: sha256.nullable(),
    createdAt: z.iso.datetime(),
    plan: DocumentPlanSchema,
    source: z.enum(['deterministic', 'manual', 'model']),
    assistance: DocumentAssistanceManifestSchema.optional(),
    revisionSha256: sha256,
  })
  .superRefine((revision, ctx) => {
    if (
      (revision.parentId === null) !== (revision.parentSha256 === null) ||
      (revision.source === 'deterministic') !== (revision.parentId === null) ||
      (revision.source === 'model') !== (revision.assistance !== undefined)
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid revision lineage' });
  });
export type DocumentRevision = z.infer<typeof DocumentRevisionSchema>;

export const DocumentDraftCommandSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('create'),
    snapshotId: z.uuid(),
    selection: DocumentSelectionSchema.optional(),
  }),
  z.strictObject({ op: z.literal('catalog'), snapshotId: z.uuid() }),
  z.strictObject({
    op: z.literal('edit'),
    revisionId: z.uuid(),
    selection: DocumentSelectionSchema,
  }),
  z.strictObject({ op: z.literal('get'), revisionId: z.uuid() }),
  z.strictObject({ op: z.literal('list'), snapshotId: z.uuid() }),
  z.strictObject({
    op: z.literal('assistPreview'),
    revisionId: z.uuid(),
    modelProfileId: z.uuid(),
    maxUsd: z.number().finite().positive().max(1),
  }),
  z.strictObject({ op: z.literal('assist'), consentId: z.uuid(), expectedSha256: sha256 }),
  z.strictObject({ op: z.literal('cancel') }),
]);
export type DocumentDraftCommand = z.infer<typeof DocumentDraftCommandSchema>;
export const DocumentDraftErrorSchema = z.enum([
  'IPC_FORBIDDEN',
  'VALIDATION_ERROR',
  'BUSY',
  'DOCUMENT_REVIEW_REQUIRED',
  'DOCUMENT_INPUTS_STALE',
  'DOCUMENT_REVISION_NOT_FOUND',
  'UNSUPPORTED_CLAIM',
  'DOCUMENT_PLAN_LIMIT',
  'DOCUMENT_CONSENT_REQUIRED',
  'DOCUMENT_CONSENT_STALE',
  'DOCUMENT_ASSISTANCE_DISABLED',
  'DOCUMENT_DRAFTS_DISABLED',
  'MODEL_RESPONSE_INVALID',
  'MODEL_BUDGET',
  'PRICING_REQUIRED',
  'KEY_REQUIRED',
  'CANCELED',
  'INTERNAL_ERROR',
]);
export const DocumentDraftResultSchema = z.union([
  z.strictObject({ ok: z.literal(false), code: DocumentDraftErrorSchema }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('revision'),
    revision: DocumentRevisionSchema,
    stale: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('catalog'),
    claims: z
      .array(z.strictObject({ section: DocumentSectionSchema, claim: DocumentClaimSchema }))
      .max(5000),
    omitted: DocumentPlanSchema.shape.omitted,
    sectionOrder: z.array(DocumentSectionSchema).max(10),
  }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('list'),
    revisions: z
      .array(
        z.strictObject({
          id: z.uuid(),
          parentId: z.uuid().nullable(),
          createdAt: z.iso.datetime(),
          revisionSha256: sha256,
        }),
      )
      .max(500),
  }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('consent'),
    consentId: z.uuid(),
    sha256,
    expiresAt: z.iso.datetime(),
    destination: z.string().max(2048),
    proxy: z.string().max(2048).nullable(),
    model: z.string().max(200),
    message: z.string().max(64000),
    maxUsd: z.number().finite().positive().max(1),
    upperBoundUsd: z.number().finite().nonnegative(),
    maxOutputTokens: z.number().int().positive(),
  }),
  z.strictObject({ ok: z.literal(true), kind: z.literal('canceled') }),
]);
export type DocumentDraftResult = z.infer<typeof DocumentDraftResultSchema>;
export const DOCUMENT_DRAFT_CHANNEL = 'documents:draft';
export interface DocumentDraftApi {
  documentDrafts(command: DocumentDraftCommand): Promise<DocumentDraftResult>;
}
