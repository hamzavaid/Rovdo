import { join, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { writeFile, unlink } from 'node:fs/promises';
import { renameSync } from 'node:fs';
import { validateDocumentRevision } from '@rovdo/career';
import {
  DocumentRenderCommandSchema,
  DocumentRenderErrorSchema,
  DocumentRenderResultSchema,
} from '@rovdo/shared';
import type { DocumentApproval, DocumentRenderCommand, DocumentRenderResult } from '@rovdo/shared';
import type { CareerStore } from '@rovdo/storage';
import type { createDocumentInputService } from './document-input-service';
import { prepareDocumentArtifacts, validateDocumentArtifacts } from './document-artifacts';
import { runDocumentRender } from './document-render-client';
import { isTrustedFrame } from './security';

type Store = Pick<
  CareerStore,
  | 'documentInputSnapshot'
  | 'documentRevision'
  | 'documentArtifact'
  | 'saveDocumentArtifact'
  | 'documentJobHistory'
  | 'documentApproval'
  | 'saveDocumentApproval'
  | 'recordDocumentExport'
  | 'finishDocumentExport'
>;
type Inputs = Pick<
  ReturnType<typeof createDocumentInputService>,
  'requireFreshContext' | 'assertFreshContext'
>;
type Sender = { url: string; isMainFrame: boolean; ownsWindow: boolean };

export function createDocumentRenderService(
  store: Store,
  inputs: Inputs,
  {
    render = runDocumentRender,
    assetDir = join(__dirname, 'document-engine'),
    now = Date.now,
    enabled = true,
    reviewEnabled = true,
    saveDialog = (async () => null) as (format: 'docx' | 'pdf') => Promise<string | null>,
  } = {},
) {
  let frame = 0;
  let active: { controller: AbortController; work: Promise<DocumentRenderResult> } | undefined;
  function checkFrame(expected: number, signal?: AbortSignal) {
    if (frame !== expected || signal?.aborted) throw new Error('DOCUMENT_RENDER_CANCELED');
  }
  async function revision(id: string) {
    const value = store.documentRevision(id);
    if (!value || value.id !== id) throw new Error('DOCUMENT_REVISION_NOT_FOUND');
    const snapshot = store.documentInputSnapshot(value.snapshotId);
    if (!snapshot || value.plan.kind !== snapshot.kind) throw new Error('DOCUMENT_REVIEW_REQUIRED');
    await validateDocumentRevision(value, snapshot.context);
    return value;
  }
  async function run(
    command: Exclude<DocumentRenderCommand, { op: 'cancel' }>,
    expectedFrame: number,
    signal?: AbortSignal,
  ): Promise<DocumentRenderResult> {
    try {
      if (command.op === 'status')
        return { ok: true, kind: 'status', enabled: enabled && reviewEnabled };
      if (command.op === 'history')
        return { ok: true, kind: 'history', revisions: store.documentJobHistory(command.jobId) };
      const current = await revision(command.revisionId);
      if (command.op === 'context') {
        checkFrame(expectedFrame, signal);
        return {
          ok: true,
          kind: 'context',
          context: store.documentInputSnapshot(current.snapshotId)!.context,
        };
      }
      if (command.op === 'render') {
        if (!enabled) throw new Error('DOCUMENT_RENDER_DISABLED');
        const context = await inputs.requireFreshContext(current.snapshotId);
        const existing = store.documentArtifact(current.id);
        if (existing) {
          await validateDocumentArtifacts(existing, current);
          checkFrame(expectedFrame, signal);
          inputs.assertFreshContext(current.snapshotId, context.hashes.context);
          return { ok: true, kind: 'artifact', manifest: existing.manifest, stale: false };
        }
        const produced = await render(current, signal!);
        checkFrame(expectedFrame, signal);
        const set = await prepareDocumentArtifacts(current, produced, assetDir, now());
        // A complete set becomes visible only by one SQLite transaction.
        store.saveDocumentArtifact(set, () => {
          checkFrame(expectedFrame, signal);
          inputs.assertFreshContext(current.snapshotId, context.hashes.context);
        });
        return { ok: true, kind: 'artifact', manifest: set.manifest, stale: false };
      }
      const stored = store.documentArtifact(current.id);
      if (!stored) throw new Error('DOCUMENT_ARTIFACT_NOT_FOUND');
      await validateDocumentArtifacts(stored, current);
      const manifest = stored.manifest;
      const approval = () => {
        const value = store.documentApproval(current.id);
        if (
          value &&
          (value.revisionId !== current.id ||
            value.revisionSha256 !== current.revisionSha256 ||
            value.manifestSha256 !== manifest.manifestSha256 ||
            value.docxSha256 !== manifest.docx.sha256 ||
            value.pdfSha256 !== manifest.pdf.sha256)
        )
          throw new Error('DOCUMENT_REVIEW_REQUIRED');
        return value;
      };
      if (command.op === 'approve' || command.op === 'export') {
        if (!reviewEnabled || !enabled) throw new Error('DOCUMENT_EXPORT_DISABLED');
        const context = await inputs.requireFreshContext(current.snapshotId);
        const guard = () => {
          checkFrame(expectedFrame, signal);
          const latestRevision = store.documentRevision(current.id);
          if (!latestRevision || latestRevision.revisionSha256 !== current.revisionSha256)
            throw new Error('DOCUMENT_REVIEW_REQUIRED');
          inputs.assertFreshContext(current.snapshotId, context.hashes.context);
        };
        guard();
        if (command.op === 'approve') {
          if (command.manifestSha256 !== manifest.manifestSha256)
            throw new Error('DOCUMENT_REVIEW_REQUIRED');
          const value: DocumentApproval = {
            id: randomUUID(),
            revisionId: current.id,
            revisionSha256: current.revisionSha256,
            manifestSha256: manifest.manifestSha256,
            docxSha256: manifest.docx.sha256,
            pdfSha256: manifest.pdf.sha256,
            approvedAt: new Date(now()).toISOString(),
          };
          const approved = approval() ?? store.saveDocumentApproval(value, guard);
          return { ok: true, kind: 'approval', approval: approved, stale: false };
        }
        const approved = approval();
        if (!approved || approved.id !== command.approvalId)
          throw new Error('DOCUMENT_REVIEW_REQUIRED');
        const path = await saveDialog(command.format);
        guard();
        if (!path) return { ok: true, kind: 'canceled' };
        const temp = join(dirname(path), '.rovdo-' + randomUUID() + '.tmp');
        try {
          // Revalidate the stored artifacts after the dialog and before publication.
          const latest = store.documentArtifact(current.id);
          if (!latest || latest.manifest.manifestSha256 !== manifest.manifestSha256)
            throw new Error('DOCUMENT_ARTIFACT_CORRUPT');
          await validateDocumentArtifacts(latest, current);
          if (approval()?.id !== approved.id) throw new Error('DOCUMENT_REVIEW_REQUIRED');
          guard();
          await writeFile(temp, latest[command.format], {
            flag: 'wx',
            mode: 0o600,
            flush: true,
          }).catch(() => {
            throw new Error('DOCUMENT_EXPORT_FAILED');
          });
          guard();
          if (approval()?.id !== approved.id) throw new Error('DOCUMENT_REVIEW_REQUIRED');
          const final = store.documentArtifact(current.id);
          if (
            !final ||
            final.manifest.manifestSha256 !== manifest.manifestSha256 ||
            createHash('sha256').update(final.docx).digest('hex') !== manifest.docx.sha256 ||
            createHash('sha256').update(final.pdf).digest('hex') !== manifest.pdf.sha256
          )
            throw new Error('DOCUMENT_ARTIFACT_CORRUPT');
          // Journal intent first; a process interruption between rename and completion
          // leaves a pending event instead of losing the export audit entirely.
          const eventId = store.recordDocumentExport(
            approved,
            command.format,
            new Date(now()).toISOString(),
          );
          try {
            guard();
            // Same-directory rename preserves the previous destination if writing fails.
            renameSync(temp, path);
          } catch (error) {
            store.finishDocumentExport(eventId, 'failed');
            if (error instanceof Error && error.message.startsWith('DOCUMENT_')) throw error;
            throw new Error('DOCUMENT_EXPORT_FAILED', { cause: error });
          }
          try {
            store.finishDocumentExport(eventId, 'saved');
          } catch {
            throw new Error('DOCUMENT_EXPORT_AUDIT_PENDING');
          }
        } finally {
          await unlink(temp).catch(() => undefined);
        }
        return {
          ok: true,
          kind: 'exported',
          format: command.format,
          sha256: manifest[command.format].sha256,
        };
      }
      let stale = false;
      try {
        await inputs.requireFreshContext(current.snapshotId);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'DOCUMENT_INPUTS_STALE') throw error;
        stale = true;
      }
      checkFrame(expectedFrame, signal);
      if (command.op === 'approval')
        return { ok: true, kind: 'approval', approval: approval(), stale };
      if (command.op === 'get')
        return { ok: true, kind: 'artifact', manifest: stored.manifest, stale };
      const preview = stored.manifest.pages[command.page - 1];
      if (!preview) throw new Error('DOCUMENT_ARTIFACT_NOT_FOUND');
      return {
        ok: true,
        kind: 'preview',
        revisionId: current.id,
        pdfSha256: stored.manifest.pdf.sha256,
        preview,
        pngBase64: Buffer.from(stored.previews[command.page - 1]!).toString('base64'),
      };
    } catch (error) {
      const parsed = DocumentRenderErrorSchema.safeParse(
        error instanceof Error ? error.message : '',
      );
      return {
        ok: false,
        code: signal?.aborted
          ? 'DOCUMENT_RENDER_CANCELED'
          : parsed.success
            ? parsed.data
            : 'INTERNAL_ERROR',
      };
    }
  }
  function invalidate() {
    frame++;
    active?.controller.abort();
  }
  return {
    invalidate,
    async shutdown() {
      invalidate();
      await active?.work;
    },
    async command(input: unknown, sender: Sender): Promise<DocumentRenderResult> {
      if (!sender.ownsWindow || !isTrustedFrame(sender.url, sender.isMainFrame))
        return { ok: false, code: 'IPC_FORBIDDEN' };
      const parsed = DocumentRenderCommandSchema.safeParse(input);
      if (!parsed.success) return { ok: false, code: 'VALIDATION_ERROR' };
      if (parsed.data.op === 'cancel') {
        invalidate();
        return { ok: true, kind: 'canceled' };
      }
      if (
        parsed.data.op !== 'render' &&
        parsed.data.op !== 'approve' &&
        parsed.data.op !== 'export'
      )
        return DocumentRenderResultSchema.parse(await run(parsed.data, frame));
      if (active) return { ok: false, code: 'BUSY' };
      const controller = new AbortController();
      const work = run(parsed.data, frame, controller.signal);
      active = { controller, work };
      try {
        return DocumentRenderResultSchema.parse(await work);
      } finally {
        active = undefined;
      }
    },
  };
}
