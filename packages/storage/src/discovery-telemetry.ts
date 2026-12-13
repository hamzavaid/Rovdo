/** Bounded, durable operational metadata. Never stores response bodies or query strings. */
import type { DatabaseSync } from 'node:sqlite';
import { DiscoveryProgressSchema, PipelineEventSchema, RequestRecordSchema } from '@rovdo/shared';
import type { DiscoveryRun, PipelineEvent } from '@rovdo/shared';
import type { z } from 'zod';
export class DiscoveryTelemetry {
  constructor(private readonly telemetryDb: DatabaseSync) {}
  private outcome(
    runId: string,
    kind: 'employer-checked' | 'employer-added' | 'job-added' | 'job-updated' | 'unchanged',
    identity: string,
  ): void {
    this.telemetryDb
      .prepare('INSERT OR IGNORE INTO discovery_outcome VALUES(?,?,?)')
      .run(runId, kind, identity);
  }
  jobOutcome(runId: string, jobId: string, added: boolean, checkId?: string): void {
    const db = this.telemetryDb;
    if (checkId)
      db.prepare('INSERT OR IGNORE INTO discovery_changed_check VALUES(?,?)').run(runId, checkId);
    if (
      !added &&
      db
        .prepare(
          "SELECT 1 FROM discovery_outcome WHERE run_id=? AND kind='job-added' AND identity=?",
        )
        .get(runId, jobId)
    )
      return;
    this.outcome(runId, added ? 'job-added' : 'job-updated', jobId);
  }
  employerChecked(runId: string, boardId: string, added: boolean): void {
    this.outcome(runId, 'employer-checked', boardId);
    if (added) this.outcome(runId, 'employer-added', boardId);
  }
  checkComplete(runId: string, checkId: string): void {
    if (
      !this.telemetryDb
        .prepare('SELECT 1 FROM discovery_changed_check WHERE run_id=? AND check_id=?')
        .get(runId, checkId)
    )
      this.outcome(runId, 'unchanged', checkId);
  }
  progress(run: DiscoveryRun | null) {
    const db = this.telemetryDb;
    const row = run && db.prepare('SELECT * FROM discovery_progress WHERE run_id=?').get(run.id);
    if (run && !row) return undefined;
    const waiting =
      !run || run.status === 'canceled'
        ? []
        : run.status === 'paused'
          ? run.options.sourceIds.map((sourceId) => ({ sourceId, reason: 'paused', retryAt: null }))
          : db
              .prepare(
                `
        SELECT json_extract(json,'$.sourceId') sourceId,
          CASE json_extract(json,'$.error')
            WHEN 'HTTP_429' THEN 'rate-limited'
            WHEN 'ORIGIN_COOLDOWN' THEN 'rate-limited'
            WHEN 'DAILY_BUDGET' THEN 'budget-exhausted'
            WHEN 'REQUEST_TIMEOUT' THEN 'request-timeout'
            WHEN 'DNS_LOOKUP_FAILED' THEN 'offline'
            WHEN 'CONNECTION_FAILED' THEN 'offline'
            ELSE 'retry-scheduled'
          END reason,
          MIN(CASE WHEN status='pending' THEN next_at END) retryAt
        FROM discovery_task
        WHERE run_id=? AND status IN ('pending','blocked') AND json_extract(json,'$.error') IS NOT NULL
        GROUP BY sourceId,reason
        HAVING retryAt IS NOT NULL OR reason IN ('request-timeout','offline','rate-limited')
        ORDER BY sourceId,reason LIMIT 100
      `,
              )
              .all(run.id);
    return DiscoveryProgressSchema.parse({
      sequence: row?.sequence ?? 0,
      at: row?.at ?? 0,
      employersChecked: row?.checked ?? 0,
      employersAdded: row?.added ?? 0,
      jobsAdded: row?.jobs_added ?? 0,
      jobsUpdated: row?.jobs_updated ?? 0,
      unchangedChecks: row?.unchanged ?? 0,
      lastActivityAt: row?.activity ?? null,
      waiting,
    });
  }
  sourceSuccess(sourceId: string, observedAt: number, nextRefresh: number) {
    this.telemetryDb
      .prepare(
        'INSERT INTO discovery_source_health VALUES(?,?,?) ON CONFLICT(source_id) DO UPDATE SET observed_at=MAX(observed_at,excluded.observed_at),next_refresh=excluded.next_refresh',
      )
      .run(sourceId, observedAt, nextRefresh);
  }
  sourceTiming(sourceId: string) {
    const saved = this.telemetryDb
      .prepare('SELECT observed_at,next_refresh FROM discovery_source_health WHERE source_id=?')
      .get(sourceId);
    if (saved)
      return {
        lastSuccessAt: Number(saved.observed_at),
        nextRefreshAt: Number(saved.next_refresh),
      };
    if (
      !['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable', 'jsonld'].includes(sourceId)
    )
      return { lastSuccessAt: null, nextRefreshAt: null };
    const board = this.telemetryDb
      .prepare(
        "SELECT MAX(json_extract(json,'$.lastSuccess')) observed_at,MIN(json_extract(json,'$.nextRefresh')) next_refresh FROM company_board_state WHERE json_extract(json,'$.ats')=? AND json_extract(json,'$.enabled')=1",
      )
      .get(sourceId);
    return {
      lastSuccessAt: board?.observed_at ? Number(board.observed_at) : null,
      nextRefreshAt: board?.next_refresh ? Number(board.next_refresh) : null,
    };
  }
  count(runId: string, key: 'archiveRecords' | 'cacheHits', amount = 1) {
    this.telemetryDb
      .prepare(
        'INSERT INTO discovery_counter VALUES(?,?,?) ON CONFLICT(run_id,key) DO UPDATE SET value=value+excluded.value',
      )
      .run(runId, key, amount);
  }
  boardEvent(
    runId: string,
    identity: string,
    event: 'identified' | 'attempted' | 'verified' | 'failed' | 'checked',
  ) {
    this.telemetryDb
      .prepare('INSERT OR IGNORE INTO board_run_event VALUES(?,?,?)')
      .run(runId, identity, event);
  }
  metrics(runId: string) {
    const db = this.telemetryDb;
    const count = (sql: string, ...args: (string | number)[]) =>
      Number(db.prepare(sql).get(...args)!.n);
    const counters = Object.fromEntries(
      db
        .prepare('SELECT key,value FROM discovery_counter WHERE run_id=?')
        .all(runId)
        .map((r) => [String(r.key), Number(r.value)]),
    );
    const event = (type: string) =>
      count('SELECT COUNT(*) n FROM board_run_event WHERE run_id=? AND event=?', runId, type);
    const progress = db
      .prepare('SELECT jobs_added,jobs_updated FROM discovery_progress WHERE run_id=?')
      .get(runId);
    const requests = count('SELECT COUNT(*) n FROM discovery_request WHERE run_id=?', runId);
    return {
      ...counters,
      requests,
      validationYield: requests ? event('verified') / requests : 0,
      archiveRecords: counters.archiveRecords ?? 0,
      cacheHits: counters.cacheHits ?? 0,
      candidateUrls: count('SELECT COUNT(*) n FROM discovery_listing WHERE run_id=?', runId),
      uniqueTenants: count(
        'SELECT COUNT(DISTINCT identity) n FROM board_run_event WHERE run_id=?',
        runId,
      ),
      validationAttempts: event('attempted'),
      validationsSucceeded: event('verified'),
      validationsFailed: event('failed'),
      boardsChecked: event('checked'),
      knownBoards: count('SELECT COUNT(*) n FROM company_inventory WHERE validated_at IS NOT NULL'),
      sourcePostings: count(
        "SELECT COALESCE(SUM(json_extract(json,'$.records')),0) n FROM discovery_coverage WHERE run_id=? AND source_id NOT IN ('wayback','common-crawl')",
        runId,
      ),
      ...(progress
        ? { newJobs: Number(progress.jobs_added), updatedJobs: Number(progress.jobs_updated) }
        : {}),
      unresolved: count(
        "SELECT COUNT(*) n FROM discovery_listing WHERE run_id=? AND status<>'resolved'",
        runId,
      ),
      errors: count(
        "SELECT COUNT(*) n FROM discovery_coverage WHERE run_id=? AND json_extract(json,'$.error') IS NOT NULL",
        runId,
      ),
    };
  }
  event(
    runId: string,
    stage: PipelineEvent['stage'],
    status: PipelineEvent['status'],
    count = 0,
    reason: string | null = null,
  ) {
    const db = this.telemetryDb;
    const last = db
      .prepare(
        "SELECT json FROM pipeline_event WHERE run_id=? AND json_extract(json,'$.stage')=? ORDER BY sequence DESC LIMIT 1",
      )
      .get(runId, stage);
    if (last) {
      const old = JSON.parse(String(last.json));
      if (old.status === status && old.count === count && old.reason === reason) return;
    }
    const event = PipelineEventSchema.parse({
      sequence: 0,
      runId,
      stage,
      status,
      count,
      reason,
      at: Date.now(),
    });
    const inserted = db
      .prepare('INSERT INTO pipeline_event(run_id,json) VALUES(?,?)')
      .run(runId, JSON.stringify(event));
    if (Number(inserted.lastInsertRowid) % 100 === 0)
      db.exec(
        'DELETE FROM pipeline_event WHERE sequence < (SELECT MAX(sequence)-5000 FROM pipeline_event)',
      );
  }
  events(runId: string) {
    return this.telemetryDb
      .prepare(
        'SELECT sequence,json FROM pipeline_event WHERE run_id=? ORDER BY sequence DESC LIMIT 40',
      )
      .all(runId)
      .reverse()
      .map((r) =>
        PipelineEventSchema.parse({ ...JSON.parse(String(r.json)), sequence: Number(r.sequence) }),
      );
  }
  request(record: Omit<z.infer<typeof RequestRecordSchema>, 'sequence'>) {
    const target = new URL(record.target);
    target.search = '';
    target.hash = '';
    const safe = RequestRecordSchema.parse({
      ...record,
      target: target.origin + target.pathname,
      sequence: 0,
    });
    const db = this.telemetryDb;
    const row = db
      .prepare('INSERT INTO discovery_request(run_id,source_id,json) VALUES(?,?,?)')
      .run(safe.runId, safe.sourceId, JSON.stringify(safe));
    if (Number(row.lastInsertRowid) % 100 === 0)
      db.exec(
        'DELETE FROM discovery_request WHERE sequence < (SELECT MAX(sequence)-5000 FROM discovery_request)',
      );
  }
  requests(lane: 'jobs' | 'companies', sourceId?: string, offset = 0) {
    const where =
      "FROM discovery_request q JOIN discovery_run r ON r.id=q.run_id WHERE COALESCE(json_extract(r.json,'$.lane'),'jobs')=?" +
      (sourceId ? ' AND q.source_id=?' : '');
    const params = sourceId ? [lane, sourceId] : [lane];
    const total = Number(this.telemetryDb.prepare(`SELECT COUNT(*) n ${where}`).get(...params)!.n);
    const rows = this.telemetryDb
      .prepare(`SELECT q.sequence,q.json ${where} ORDER BY q.sequence DESC LIMIT 25 OFFSET ?`)
      .all(...params, offset)
      .map((r) =>
        RequestRecordSchema.parse({ ...JSON.parse(String(r.json)), sequence: Number(r.sequence) }),
      );
    return { rows, total };
  }
}
