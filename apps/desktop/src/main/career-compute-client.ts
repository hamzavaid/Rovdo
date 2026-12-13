import { Worker } from 'node:worker_threads';
import { deserialize } from 'node:v8';
import {
  COMPUTE_REPLY_BYTES,
  ComputeReplySchema,
  ComputeRequestSchema,
} from './career-compute-contract';
import type { ComputeInput, ComputeReply } from './career-compute-contract';

type Pending = {
  id: number;
  input: ComputeInput;
  signal: AbortSignal;
  resolve: (reply: ComputeReply) => void;
  reject: (error: Error) => void;
  abort: () => void;
};

// All callers share a bounded queue. Cancellation discards the result and keeps the worker
// occupied until its bounded batch completes. A crashed or timed-out worker is recreated lazily.
export class CareerComputeClient {
  private worker: Worker | undefined;
  private retiring: Promise<void> | undefined;
  private active: Pending | undefined;
  private timer?: ReturnType<typeof setTimeout>;
  private queue: Pending[] = [];
  private nextId = 0;
  private closed = false;

  constructor(private readonly path: string) {}

  run(input: ComputeInput, signal: AbortSignal): Promise<ComputeReply> {
    if (this.closed || signal.aborted) return Promise.reject(new Error('CANCELED'));
    if (this.queue.length >= 5) return Promise.reject(new Error('COMPUTE_BUSY'));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const abort = () => {
        this.queue = this.queue.filter((item) => item.id !== id);
        reject(new Error('CANCELED'));
      };
      this.queue.push({ id, input, signal, resolve, reject, abort });
      signal.addEventListener('abort', abort, { once: true });
      this.pump();
    });
  }

  private pump(): void {
    if (this.active || this.retiring || this.closed) return;
    const task = this.queue.shift();
    if (!task) return;
    this.active = task;
    try {
      const request = ComputeRequestSchema.parse({ ...task.input, id: task.id });
      if (!this.worker) {
        const worker = new Worker(this.path, {
          env: {},
          execArgv: [],
          resourceLimits: { maxOldGenerationSizeMb: 192 },
        });
        this.worker = worker;
        worker.on('message', (wire: unknown) => {
          if (this.worker !== worker) return;
          try {
            if (
              !this.active ||
              !(wire instanceof Uint8Array) ||
              wire.byteLength > COMPUTE_REPLY_BYTES
            )
              throw new Error();
            const reply = ComputeReplySchema.parse(deserialize(wire));
            if (
              reply.id !== this.active.id ||
              (reply.op !== 'failed' &&
                !(reply.op === 'invalid-source' && this.active.input.op === 'ats') &&
                reply.op !== this.active.input.op)
            )
              throw new Error();
            this.finish(reply);
          } catch {
            this.reset(worker);
          }
        });
        worker.on('error', () => this.reset(worker));
        worker.on('exit', () => this.reset(worker));
      }
      const worker = this.worker;
      this.timer = setTimeout(() => this.reset(worker), 20000);
      worker.postMessage(request);
    } catch {
      if (this.worker) this.reset(this.worker);
      else this.finish();
    }
  }

  private finish(reply?: ComputeReply): void {
    clearTimeout(this.timer);
    const active = this.active;
    this.active = undefined;
    if (active) {
      active.signal.removeEventListener('abort', active.abort);
      if (reply && reply.op !== 'failed') active.resolve(reply);
      else active.reject(new Error('COMPUTE_RETRY'));
    }
    this.pump();
  }

  private reset(worker: Worker): void {
    if (this.worker !== worker) return;
    this.worker = undefined;
    this.retiring = worker
      .terminate()
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        this.retiring = undefined;
        this.pump();
      });
    this.finish();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const task of this.queue) {
      task.signal.removeEventListener('abort', task.abort);
      task.reject(new Error('CANCELED'));
    }
    this.queue = [];
    const worker = this.worker;
    this.worker = undefined;
    this.finish();
    await Promise.all([worker?.terminate(), this.retiring]);
  }
}
