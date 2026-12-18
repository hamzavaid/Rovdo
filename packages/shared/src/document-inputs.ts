import { z } from 'zod';
import { ApprovedApplicationContextSchema } from './application-context';
import { JobSchema } from './career';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const selection = (max: number) =>
  z
    .array(z.string().min(1).max(250))
    .max(max)
    .refine((ids) => ids.length === new Set(ids).size);

export const DocumentKindSchema = z.enum(['resume', 'cover-letter']);
export type DocumentKind = z.infer<typeof DocumentKindSchema>;

export const DocumentInputCommandSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('preview'),
    jobId: JobSchema.shape.id,
    rankingId: ApprovedApplicationContextSchema.shape.ranking.shape.id,
    kind: DocumentKindSchema,
    factIds: selection(500),
    qualificationIds: selection(1000),
  }),
  z.strictObject({
    op: z.literal('confirm'),
    reviewId: z.uuid(),
    expectedContextSha256: digest,
  }),
]);
export type DocumentInputCommand = z.infer<typeof DocumentInputCommandSchema>;

export const DocumentInputResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('preview'),
    reviewId: z.uuid(),
    expiresAt: z.iso.datetime(),
    context: ApprovedApplicationContextSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('confirmed'),
    snapshotId: z.uuid(),
    contextSha256: digest,
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum([
      'IPC_FORBIDDEN',
      'VALIDATION_ERROR',
      'BUSY',
      'DOCUMENT_INPUTS_UNAVAILABLE',
      'DOCUMENT_SELECTION_UNKNOWN',
      'DOCUMENT_NO_SUPPORTED_CLAIMS',
      'DOCUMENT_REVIEW_REQUIRED',
      'DOCUMENT_INPUTS_STALE',
      'INTERNAL_ERROR',
    ]),
  }),
]);
export type DocumentInputResult = z.infer<typeof DocumentInputResultSchema>;

/** Durable main-owned record created by confirmation, distinct from a standalone context. */
export const DocumentInputSnapshotSchema = z.strictObject({
  id: z.uuid(),
  kind: DocumentKindSchema,
  selectedJobId: JobSchema.shape.id,
  reviewedContextSha256: digest,
  sourceSha256: digest,
  context: ApprovedApplicationContextSchema,
});
export type DocumentInputSnapshot = z.infer<typeof DocumentInputSnapshotSchema>;

export const DOCUMENT_INPUT_CHANNEL = 'documents:input';
export interface DocumentInputApi {
  documentInputs(command: DocumentInputCommand): Promise<DocumentInputResult>;
}
