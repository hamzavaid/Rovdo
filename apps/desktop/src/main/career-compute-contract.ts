import { z } from 'zod';
import {
  CandidateProfileSchema,
  JobMatchSchema,
  JobSchema,
  RankingProfileSchema,
  RequirementSetSchema,
  SourceConfigSchema,
} from '@rovdo/shared';
import {
  AtsComputeInputSchema,
  AtsComputeResultSchema,
  DiscoveryRecordSchema,
  FeedInputSchema,
  FeedPageSchema,
} from '@rovdo/job-sources/compute';

export const COMPUTE_BATCH = 8;
export const COMPUTE_REPLY_BYTES = 32 * 1024 * 1024;
const id = z.number().int().positive();
const rows = z
  .array(z.strictObject({ job: JobSchema, bm25Raw: z.number() }))
  .min(1)
  .max(COMPUTE_BATCH);
export const ComputeRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ id, op: z.literal('feed'), input: FeedInputSchema }),
  z.strictObject({
    id,
    op: z.literal('ats'),
    source: SourceConfigSchema,
    input: AtsComputeInputSchema,
  }),
  z.strictObject({
    id,
    op: z.literal('metadata'),
    rows: z
      .array(
        z.strictObject({
          title: JobSchema.shape.title,
          descriptionText: JobSchema.shape.descriptionText,
        }),
      )
      .max(COMPUTE_BATCH),
  }),
  z.strictObject({
    id,
    op: z.literal('normalize'),
    records: z.array(DiscoveryRecordSchema).max(COMPUTE_BATCH),
    source: z.strictObject({ id: z.string().max(500), tenant: z.string().max(500) }),
    runId: z.string().max(500),
    observedAt: z.number().int().nonnegative(),
  }),
  z.strictObject({
    id,
    op: z.literal('rank'),
    rows,
    profile: CandidateProfileSchema,
    config: RankingProfileSchema,
    asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }),
]);
export const ComputeReplySchema = z.discriminatedUnion('op', [
  z.strictObject({ id, op: z.literal('feed'), page: FeedPageSchema }),
  z.strictObject({ id, op: z.literal('ats'), result: AtsComputeResultSchema }),
  z.strictObject({ id, op: z.literal('invalid-source') }),
  z.strictObject({
    id,
    op: z.literal('metadata'),
    requirements: z.array(RequirementSetSchema).max(COMPUTE_BATCH),
  }),
  z.strictObject({
    id,
    op: z.literal('normalize'),
    jobs: z.array(JobSchema.nullable()).max(COMPUTE_BATCH),
  }),
  z.strictObject({
    id,
    op: z.literal('rank'),
    matches: z.array(JobMatchSchema).max(COMPUTE_BATCH),
  }),
  z.strictObject({ id, op: z.literal('failed') }),
]);
type WithoutId<T> = T extends { id: number } ? Omit<T, 'id'> : never;
export type ComputeInput = WithoutId<z.input<typeof ComputeRequestSchema>>;
export type ComputeReply = z.infer<typeof ComputeReplySchema>;
