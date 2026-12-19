import { fork } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { DOCUMENT_RENDER_LIMITS } from '@rovdo/career';
import type { DocumentRevision } from '@rovdo/shared';
import type { RenderedDocument } from './document-render-engine';

/** The complete result remains private until the process has exited and its
 * scoped browser profile/temp directory has been removed. */
export async function runDocumentRender(
  revision: DocumentRevision,
  signal: AbortSignal,
  options: { workerPath?: string; timeoutMs?: number; temporaryRoot?: string } = {},
): Promise<RenderedDocument> {
  if (signal.aborted) throw new Error('DOCUMENT_RENDER_CANCELED');
  const root = await realpath(options.temporaryRoot ?? tmpdir());
  const temporary = await mkdtemp(join(root, 'rovdo-render-'));
  // Only remove the uniquely created immediate child of the chosen temp root.
  if (dirname(temporary) !== root || !basename(temporary).startsWith('rovdo-render-'))
    throw new Error('DOCUMENT_CLEANUP_FAILED');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        /^(PATH|SYSTEMROOT|WINDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|DISPLAY|XAUTHORITY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_CACHE_HOME|PLAYWRIGHT_BROWSERS_PATH)$/i.test(
          entry[0],
        ) && entry[1] !== undefined,
    ),
  );
  try {
    if (signal.aborted) throw new Error('DOCUMENT_RENDER_CANCELED');
    return await new Promise<RenderedDocument>((resolve, reject) => {
      const child = fork(options.workerPath ?? join(__dirname, 'document-render-worker.cjs'), [], {
        env: {
          ...env,
          TMP: temporary,
          TEMP: temporary,
          TMPDIR: temporary,
          ELECTRON_RUN_AS_NODE: '1',
        },
        execArgv: ['--max-old-space-size=256'],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        serialization: 'advanced',
        windowsHide: true,
      });
      let reply: { ok?: boolean; result?: RenderedDocument; code?: string } | undefined;
      let failure: string | undefined;
      let force: ReturnType<typeof setTimeout> | undefined;
      function stop(code: string) {
        if (failure) return;
        failure = code;
        if (child.connected) child.send({ op: 'cancel' }, () => {});
        force = setTimeout(() => child.kill('SIGKILL'), 2000);
      }
      const abort = () => stop('DOCUMENT_RENDER_CANCELED');
      const timer = setTimeout(
        () => stop('DOCUMENT_RENDER_TIMEOUT'),
        options.timeoutMs ?? DOCUMENT_RENDER_LIMITS.timeoutMs,
      );
      signal.addEventListener('abort', abort, { once: true });
      child.once('message', (message) => {
        reply = message as typeof reply;
      });
      child.once('error', () => stop('DOCUMENT_ENGINE_UNAVAILABLE'));
      child.once('close', (code) => {
        clearTimeout(timer);
        clearTimeout(force);
        signal.removeEventListener('abort', abort);
        if (failure) reject(new Error(failure));
        else if (code === 0 && reply?.ok && reply.result) resolve(reply.result);
        else reject(new Error(reply?.code ?? 'DOCUMENT_ENGINE_UNAVAILABLE'));
      });
      if (signal.aborted) abort();
      else
        child.send({ op: 'render', revision }, (error) => {
          if (error) stop('DOCUMENT_ENGINE_UNAVAILABLE');
        });
    });
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      () => {
        throw new Error('DOCUMENT_CLEANUP_FAILED');
      },
    );
  }
}
