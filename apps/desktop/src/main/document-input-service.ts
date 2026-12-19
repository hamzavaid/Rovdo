import { createHash, randomUUID } from 'node:crypto';
import {
  buildApprovedApplicationContext,
  CANDIDATE_POLICY_VERSION,
  REQUIREMENTS_PARSER_VERSION,
  SCORING_POLICY_VERSION,
  TAXONOMY_VERSION,
} from '@rovdo/career';
import {
  canonicalJson,
  DocumentInputCommandSchema,
  DocumentInputResultSchema,
  EVIDENCE_POLICY_VERSION,
  validateApprovedApplicationContext,
} from '@rovdo/shared';
import type {
  ApprovedApplicationContext,
  DocumentInputCommand,
  DocumentInputResult,
  DocumentInputSnapshot,
  DocumentKind,
  Job,
} from '@rovdo/shared';
import type { CareerStore } from '@rovdo/storage';
import { isTrustedFrame } from './security';

type Template = ApprovedApplicationContext['template'];
type PreviewRequest = Extract<DocumentInputCommand, { op: 'preview' }>;
type InputIdentity = Pick<PreviewRequest, 'jobId' | 'rankingId' | 'kind'>;
type ErrorCode = Extract<DocumentInputResult, { ok: false }>['code'];
type Sender = { url: string; isMainFrame: boolean; ownsWindow: boolean };
type InputStore = Pick<
  CareerStore,
  'profile' | 'job' | 'rankings' | 'documentInputSnapshot' | 'saveDocumentInputSnapshot'
>;
type Review = {
  id: string;
  request: PreviewRequest;
  context: ApprovedApplicationContext;
  sourceSha256: string;
  expiresAt: number;
};

const reviewLifetimeMs = 10 * 60 * 1000;
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');

// Phase 4.1 binds the bundled template manifests. Rendering can introduce new template versions.
const templateSections = {
  resume: ['identity', 'experience', 'education', 'skills', 'projects', 'certifications'],
  'cover-letter': ['salutation', 'opening', 'qualifications', 'closing'],
} as const;

function bundledTemplate(kind: DocumentKind): Template {
  const manifest = { id: `bundled:${kind}`, version: '1', sections: templateSections[kind] };
  return { id: manifest.id, version: manifest.version, contentSha256: digest(manifest) };
}

class InputFailure extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}

function jobContent(job: Job) {
  // A successful poll can update observation metadata without changing the reviewed posting.
  const { discovery, ...posting } = job;
  const content: Partial<Job> = posting;
  delete content.firstSeenAt;
  delete content.lastSeenAt;
  delete content.rawSha256;
  delete content.provenance;
  const attribution: Partial<NonNullable<Job['discovery']>> = { ...discovery };
  delete attribution.checkedAt;
  delete attribution.runId;
  return { ...content, ...(discovery && { discovery: attribution }) };
}

export function createDocumentInputService(
  store: InputStore,
  {
    now = Date.now,
    templateFor = bundledTemplate,
  }: { now?: () => number; templateFor?: (kind: DocumentKind) => Template } = {},
) {
  let review: Review | undefined;
  let busy = false;
  let frameRevision = 0;

  function resolve(input: InputIdentity) {
    const profile = store.profile();
    const ranking = store.rankings().find((item) => item.id === input.rankingId);
    if (!profile || !ranking) throw new InputFailure('DOCUMENT_INPUTS_UNAVAILABLE');
    let job: Job;
    try {
      job = store.job(input.jobId);
    } catch (error) {
      if (error instanceof Error && error.message === 'JOB_NOT_FOUND')
        throw new InputFailure('DOCUMENT_INPUTS_UNAVAILABLE');
      throw error;
    }
    const template = templateFor(input.kind);
    const sourceSha256 = digest({
      profile,
      job: jobContent(job),
      ranking,
      template,
      policies: [
        CANDIDATE_POLICY_VERSION,
        EVIDENCE_POLICY_VERSION,
        SCORING_POLICY_VERSION,
        TAXONOMY_VERSION,
        REQUIREMENTS_PARSER_VERSION,
      ],
    });
    return { profile, job, ranking, template, sourceSha256 };
  }

  function requireCurrent(input: InputIdentity, expected: string, frame: number) {
    if (frame !== frameRevision) throw new InputFailure('DOCUMENT_REVIEW_REQUIRED');
    try {
      const current = resolve(input);
      if (current.sourceSha256 === expected) return current;
    } catch (error) {
      if (!(error instanceof InputFailure) || error.code !== 'DOCUMENT_INPUTS_UNAVAILABLE')
        throw error;
    }
    throw new InputFailure('DOCUMENT_INPUTS_STALE');
  }

  function requireReviewedDay(at: number, context: ApprovedApplicationContext) {
    if (new Date(at).toISOString().slice(0, 10) !== context.approval.approvedAt.slice(0, 10))
      throw new InputFailure('DOCUMENT_INPUTS_STALE');
  }

  async function preview(request: PreviewRequest, frame: number) {
    review = undefined;
    const inputs = resolve(request);
    const startedAt = now();
    const context = await buildApprovedApplicationContext({
      ...inputs,
      approval: {
        approvedAt: new Date(startedAt).toISOString(),
        factIds: request.factIds,
        qualificationIds: request.qualificationIds,
      },
    });
    requireCurrent(request, inputs.sourceSha256, frame);
    const result = DocumentInputResultSchema.parse({
      ok: true,
      kind: 'preview',
      reviewId: randomUUID(),
      expiresAt: new Date(startedAt + reviewLifetimeMs).toISOString(),
      context,
    });
    if (!result.ok || result.kind !== 'preview') throw new InputFailure('INTERNAL_ERROR');
    review = {
      id: result.reviewId,
      request,
      context,
      sourceSha256: inputs.sourceSha256,
      expiresAt: startedAt + reviewLifetimeMs,
    };
    return result;
  }

  async function confirm(command: Extract<DocumentInputCommand, { op: 'confirm' }>, frame: number) {
    const pending = review;
    const approvedAt = now();
    if (
      !pending ||
      pending.expiresAt <= approvedAt ||
      pending.id !== command.reviewId ||
      pending.context.hashes.context !== command.expectedContextSha256
    )
      throw new InputFailure('DOCUMENT_REVIEW_REQUIRED');
    if (!pending.context.claims.length) throw new InputFailure('DOCUMENT_NO_SUPPORTED_CLAIMS');

    requireReviewedDay(approvedAt, pending.context);
    const inputs = requireCurrent(pending.request, pending.sourceSha256, frame);
    const context = await buildApprovedApplicationContext({
      ...inputs,
      job: pending.context.job,
      approval: { ...pending.context.approval, approvedAt: new Date(approvedAt).toISOString() },
    });
    const snapshot: DocumentInputSnapshot = {
      id: pending.id,
      kind: pending.request.kind,
      selectedJobId: pending.request.jobId,
      reviewedContextSha256: pending.context.hashes.context,
      sourceSha256: pending.sourceSha256,
      context,
    };
    const result = DocumentInputResultSchema.parse({
      ok: true,
      kind: 'confirmed',
      snapshotId: snapshot.id,
      contextSha256: context.hashes.context,
    });
    if (frame !== frameRevision) throw new InputFailure('DOCUMENT_REVIEW_REQUIRED');
    store.saveDocumentInputSnapshot(snapshot, () => {
      if (now() >= pending.expiresAt) throw new InputFailure('DOCUMENT_REVIEW_REQUIRED');
      requireReviewedDay(now(), pending.context);
      requireCurrent(pending.request, pending.sourceSha256, frame);
    });
    review = undefined;
    return result;
  }

  return {
    invalidateReviews() {
      frameRevision++;
      review = undefined;
    },
    async command(input: unknown, sender: Sender): Promise<DocumentInputResult> {
      if (!sender.ownsWindow || !isTrustedFrame(sender.url, sender.isMainFrame))
        return { ok: false, code: 'IPC_FORBIDDEN' };
      const parsed = DocumentInputCommandSchema.safeParse(input);
      if (!parsed.success) return { ok: false, code: 'VALIDATION_ERROR' };
      if (busy) return { ok: false, code: 'BUSY' };
      busy = true;
      const frame = frameRevision;
      try {
        return await (parsed.data.op === 'preview'
          ? preview(parsed.data, frame)
          : confirm(parsed.data, frame));
      } catch (error) {
        if (error instanceof InputFailure) {
          if (error.code === 'DOCUMENT_INPUTS_STALE') review = undefined;
          return { ok: false, code: error.code };
        }
        if (
          error instanceof Error &&
          (error.message === 'UNKNOWN_APPROVED_FACT' ||
            error.message === 'UNKNOWN_APPROVED_QUALIFICATION')
        )
          return { ok: false, code: 'DOCUMENT_SELECTION_UNKNOWN' };
        return { ok: false, code: 'INTERNAL_ERROR' };
      } finally {
        busy = false;
      }
    },
    /** Later main-process callers must consume a persisted authorization and recheck current inputs. */
    async requireFreshContext(snapshotId: string): Promise<ApprovedApplicationContext> {
      const snapshot = store.documentInputSnapshot(snapshotId);
      if (!snapshot || snapshot.id !== snapshotId)
        throw new InputFailure('DOCUMENT_REVIEW_REQUIRED');
      const frame = frameRevision;
      const context = await validateApprovedApplicationContext(snapshot.context);
      requireCurrent(
        { jobId: snapshot.selectedJobId, rankingId: context.ranking.id, kind: snapshot.kind },
        snapshot.sourceSha256,
        frame,
      );
      return context;
    },
    /** Called under the revision/artifact write transaction after async validation. */
    assertFreshContext(snapshotId: string, contextSha256: string): void {
      const snapshot = store.documentInputSnapshot(snapshotId);
      if (
        !snapshot ||
        snapshot.id !== snapshotId ||
        snapshot.context.hashes.context !== contextSha256
      )
        throw new InputFailure('DOCUMENT_INPUTS_STALE');
      requireCurrent(
        {
          jobId: snapshot.selectedJobId,
          rankingId: snapshot.context.ranking.id,
          kind: snapshot.kind,
        },
        snapshot.sourceSha256,
        frameRevision,
      );
    },
  };
}
