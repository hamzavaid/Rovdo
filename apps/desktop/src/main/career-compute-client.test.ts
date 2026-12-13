import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { CareerComputeClient } from './career-compute-client';

it('bounds queued work and restarts after malformed or crashed worker replies', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rovdo-compute-'));
  const path = join(dir, 'fixture.cjs');
  const client = new CareerComputeClient(path);
  try {
    await writeFile(
      path,
      `
      const { parentPort } = require('node:worker_threads');
      const { serialize } = require('node:v8');
      parentPort.on('message', ({ id, op, input }) => {
        if (input.payload.crash) process.exit(1);
        if (input.payload.corrupt) return parentPort.postMessage(serialize({ id: id + 1, op }));
        setTimeout(() => parentPort.postMessage(serialize({
          id, op, page: { records: [], next: null, rejected: 0, rawPageHash: 'a'.repeat(64) },
        })), 25);
      });
    `,
    );
    const input = {
      op: 'feed' as const,
      input: { sourceId: 'remotive', observedAt: 1, body: new Uint8Array(), payload: {} },
    };
    const signal = new AbortController().signal;
    const run = (payload: Record<string, boolean>) =>
      client.run({ ...input, input: { ...input.input, payload } }, signal);
    await expect(run({ corrupt: true })).rejects.toThrow('COMPUTE_RETRY');
    await expect(run({ crash: true })).rejects.toThrow('COMPUTE_RETRY');

    const controller = new AbortController();
    const active = client.run(input, controller.signal);
    const waiting = Array.from({ length: 5 }, () => run({}));
    await expect(run({})).rejects.toThrow('COMPUTE_BUSY');
    controller.abort();
    await expect(active).rejects.toThrow('CANCELED');
    for (const reply of await Promise.all(waiting)) expect(reply.op).toBe('feed');
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
});
