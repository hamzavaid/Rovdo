import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { DocumentRevision } from '@rovdo/shared';
import { runDocumentRender } from './document-render-client';

// The fixture process holds an IPC job and deliberately ignores graceful cancellation.
// The client must terminate it and clean only its own per-job temporary directory.
it.each(['timeout', 'cancel', 'unavailable'] as const)(
  'cleans the isolated process after %s',
  async (mode) => {
    const root = await mkdtemp(join(tmpdir(), 'rovdo-render-client-test-'));
    try {
      const jobs = join(root, 'jobs');
      await mkdir(jobs);
      const worker = join(root, 'fixture.cjs');
      if (mode !== 'unavailable')
        await writeFile(
          worker,
          [
            "const fs = require('node:fs');",
            "fs.writeFileSync(require('node:path').join(process.env.TMP, 'marker'), 'synthetic');",
            "process.on('message', () => {});",
            "process.on('SIGTERM', () => {});",
            'setInterval(() => {}, 1000);',
          ].join('\n'),
        );
      const controller = new AbortController();
      const work = runDocumentRender({} as DocumentRevision, controller.signal, {
        workerPath: worker,
        temporaryRoot: jobs,
        timeoutMs: mode === 'timeout' ? 100 : 5000,
      });
      const cancel = mode === 'cancel' ? setTimeout(() => controller.abort(), 100) : undefined;
      try {
        await expect(work).rejects.toThrow(
          mode === 'timeout'
            ? 'DOCUMENT_RENDER_TIMEOUT'
            : mode === 'cancel'
              ? 'DOCUMENT_RENDER_CANCELED'
              : 'DOCUMENT_ENGINE_UNAVAILABLE',
        );
      } finally {
        clearTimeout(cancel);
      }
      expect(await readdir(jobs)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  10000,
);
