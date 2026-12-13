import { parentPort } from 'node:worker_threads';
import { serialize } from 'node:v8';
import { extractRequirements, prepareRanking } from '@rovdo/career';
import { AtsAdapter, decodeFeedPage, normalizeDiscoveryJob } from '@rovdo/job-sources/compute';
import { COMPUTE_REPLY_BYTES, ComputeRequestSchema } from './career-compute-contract';
import type { ComputeReply } from './career-compute-contract';

// The worker owns no authorization, network reads or durable state.
parentPort?.on('message', (raw: unknown) => {
  const parsed = ComputeRequestSchema.safeParse(raw);
  if (!parsed.success) throw new Error('COMPUTE_INVALID_REQUEST');
  const request = parsed.data;
  const { id, op } = request;
  try {
    let reply: ComputeReply;
    switch (op) {
      case 'feed':
        reply = { id, op, page: decodeFeedPage(request.input) };
        break;
      case 'ats':
        try {
          reply = { id, op, result: new AtsAdapter(request.source).computeBody(request.input) };
        } catch {
          reply = { id, op: 'invalid-source' };
        }
        break;
      case 'metadata':
        reply = {
          id,
          op,
          requirements: request.rows.map((row) =>
            extractRequirements(row.descriptionText, row.title),
          ),
        };
        break;
      case 'normalize':
        reply = {
          id,
          op,
          jobs: request.records.map((record) =>
            normalizeDiscoveryJob(record, request.source, request.runId, request.observedAt),
          ),
        };
        break;
      case 'rank': {
        const ranking = prepareRanking(request.profile, request.config, request.asOf);
        reply = { id, op, matches: request.rows.map((row) => ranking.rank([row])[0]!) };
        break;
      }
    }
    const wire = serialize(reply);
    if (wire.byteLength > COMPUTE_REPLY_BYTES) throw new Error('COMPUTE_REPLY_TOO_LARGE');
    parentPort!.postMessage(wire);
  } catch {
    parentPort!.postMessage(serialize({ id, op: 'failed' }));
  }
});
