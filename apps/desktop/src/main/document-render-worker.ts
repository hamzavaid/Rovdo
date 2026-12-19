/** One local rendering job in a separate process, with a private temporary directory. */
import { join } from 'node:path';
import { DocumentRenderErrorSchema } from '@rovdo/shared';
import { renderDocument } from './document-render-engine';

const controller = new AbortController();
let started = false;
process.on('disconnect', () => controller.abort());
process.on('message', (message: { op?: unknown; revision?: unknown }) => {
  if (message?.op === 'cancel') {
    controller.abort();
    return;
  }
  if (started || message?.op !== 'render') return;
  started = true;
  void renderDocument(message.revision, join(__dirname, 'document-engine'), controller.signal)
    .then((result) => ({ ok: true, result }))
    .catch((error: unknown) => {
      const parsed = DocumentRenderErrorSchema.safeParse(
        error instanceof Error ? error.message : '',
      );
      return { ok: false, code: parsed.success ? parsed.data : 'DOCUMENT_RENDER_FAILED' };
    })
    .then((reply) => {
      if (process.connected && process.send) process.send(reply, () => process.exit(0));
      else process.exit(0);
    });
});
