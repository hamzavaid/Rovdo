import { join } from 'node:path';
import { validateDocumentRevision } from '@rovdo/career';
import {
  DocumentRenderCommandSchema,
  DocumentRenderErrorSchema,
  DocumentRenderResultSchema,
} from '@rovdo/shared';
import type { DocumentRenderCommand, DocumentRenderResult } from '@rovdo/shared';
import type { CareerStore } from '@rovdo/storage';
import type { createDocumentInputService } from './document-input-service';
import { prepareDocumentArtifacts, validateDocumentArtifacts } from './document-artifacts';
import { runDocumentRender } from './document-render-client';
import { isTrustedFrame } from './security';

type Store = Pick<
  CareerStore,
  'documentInputSnapshot' | 'documentRevision' | 'documentArtifact' | 'saveDocumentArtifact'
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
      const current = await revision(command.revisionId);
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
      let stale = false;
      try {
        await inputs.requireFreshContext(current.snapshotId);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'DOCUMENT_INPUTS_STALE') throw error;
        stale = true;
      }
      checkFrame(expectedFrame, signal);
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
      if (parsed.data.op !== 'render')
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
