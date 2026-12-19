import {
  CollectionScopeSchema,
  StoredCollectionScopeSchema,
  migrateDiscoveryOptions,
} from '@rovdo/shared';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { DiscoveryStore } from './discovery';
/**
 * SQLite career persistence: profile history, jobs, sources, imports, ranking revisions and search caches.
 * Additive migrations and transactions preserve historical data; cache keys bind scoring inputs and policy versions.
 */
import { DatabaseSync } from 'node:sqlite';
import { channel } from 'node:diagnostics_channel';
import { createHash, randomUUID } from 'node:crypto';
import {
  AiReviewSchema,
  CandidateProfileSchema,
  DocumentInputSnapshotSchema,
  DocumentRevisionSchema,
  DocumentArtifactManifestSchema,
  DocumentApprovalSchema,
  JobMatchSchema,
  JobSchema,
  SourceConfigSchema,
  SourceStateSchema,
  StarterEmployerSchema,
  StarterDirectoryQuerySchema,
} from '@rovdo/shared';
import type {
  AiReview,
  CandidateProfile,
  DocumentInputSnapshot,
  DocumentRevision,
  DocumentArtifactSet,
  DocumentApproval,
  Job,
  JobMatch,
  ProfileFact,
  SourceConfig,
  SourceState,
  SourceView,
  StarterEmployer,
} from '@rovdo/shared';
import { RankingProfileSchema } from '@rovdo/shared';
import type { RankingProfile } from '@rovdo/shared';
import {
  SCORING_POLICY_VERSION,
  CANDIDATE_POLICY_VERSION,
  TAXONOMY_VERSION,
  REQUIREMENTS_PARSER_VERSION,
  BUILTIN_RANKINGS,
  extractRequirements,
  mandatoryGraduationWindow,
  stable,
  intelligenceOf,
  rankWithProfile,
  prepareRanking,
  roleOf,
  expandSearch,
} from '@rovdo/career';
import { EmployerSchema, JobSearchSchema, JobMarkerSchema, SavedSearchSchema } from '@rovdo/shared';
import type { Employer, JobSearch, JobMarker, SavedSearch } from '@rovdo/shared';
import { ImportPreviewSchema } from '@rovdo/shared';
import type { ImportPreview } from '@rovdo/shared';

const sqliteTiming = channel('rovdo.career.sqlite');
function timedSqlite<T>(operation: 'transaction' | 'ranked-page' | 'metadata', work: () => T): T {
  if (!sqliteTiming.hasSubscribers) return work();
  const start = performance.now();
  try {
    return work();
  } finally {
    sqliteTiming.publish({ operation, ms: performance.now() - start });
  }
}
const initialState = (): SourceState => ({
  status: 'NEVER_POLLED',
  cursor: null,
  pollId: null,
  etag: null,
  lastModified: null,
  lastPollAt: null,
  lastSuccessAt: null,
  nextPollAt: 0,
  failures: 0,
  responseStatus: null,
  returned: 0,
  parsed: 0,
  rejected: 0,
  duplicates: 0,
  accepted: 0,
  requests: 0,
  durationMs: 0,
  error: null,
  parserVersion: 'ats-v1',
});
const normalized = (v: string) =>
  v
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const signature = (j: Job) =>
  createHash('sha256')
    .update(
      [j.company, j.title, j.location, (j.postedAt ?? '').slice(0, 4)].map(normalized).join('|'),
    )
    .digest('hex');
export class CareerStore {
  private readonly db: DatabaseSync;
  private searchRevision = 0;
  private preparedSearch: string | null = null;
  private preparedPending = 0;
  readonly global: DiscoveryStore;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS career_schema (version INTEGER PRIMARY KEY);',
    );
    // Apply pending additive versions in batches to avoid a durable disk flush for each version.
    // Refuse newer schemas to protect user data.
    this.transaction(() => {
      const version = Number(
        this.db.prepare('SELECT COALESCE(MAX(version),0) AS n FROM career_schema').get()!.n,
      );
      if (version > 13) throw new Error('DATABASE_TOO_NEW');
      if (!version) {
        this.db.exec(`
        CREATE TABLE candidate_profile (version INTEGER PRIMARY KEY, json TEXT NOT NULL);
        CREATE TABLE job_source (id TEXT PRIMARY KEY, config TEXT NOT NULL, state TEXT NOT NULL);
        CREATE TABLE career_job (id TEXT PRIMARY KEY, canonical TEXT NOT NULL UNIQUE, company TEXT NOT NULL, requisition TEXT, signature TEXT NOT NULL, json TEXT NOT NULL);
        CREATE INDEX job_requisition ON career_job(company,requisition);
        CREATE INDEX job_signature ON career_job(signature);
        CREATE VIRTUAL TABLE job_fts USING fts5(title,keywords,description,tokenize='unicode61');
        CREATE TABLE job_source_snapshot (source_id TEXT NOT NULL REFERENCES job_source(id), source_key TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES career_job(id), poll_id TEXT NOT NULL, missing INTEGER NOT NULL DEFAULT 0, raw_hash TEXT NOT NULL, PRIMARY KEY(source_id,source_key));
        CREATE TABLE job_match (job_id TEXT NOT NULL REFERENCES career_job(id), profile_version INTEGER NOT NULL, scorer_version TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(job_id,profile_version,scorer_version));
        CREATE TABLE saved_opportunity (job_id TEXT PRIMARY KEY REFERENCES career_job(id), saved_at INTEGER NOT NULL);
        CREATE TABLE source_origin_quota (origin TEXT PRIMARY KEY, next_at INTEGER NOT NULL);
        CREATE TABLE job_search_run (id TEXT PRIMARY KEY, source_id TEXT NOT NULL, metrics TEXT NOT NULL);
        CREATE TABLE job_ai_review (cache_key TEXT PRIMARY KEY, json TEXT NOT NULL);
        INSERT INTO career_schema VALUES(1);`);
      }
      if (version < 2) {
        this.db.exec(`
        CREATE TABLE ranking_profile (id TEXT NOT NULL, revision INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY(id,revision));
        CREATE TABLE ranking_profile_deleted (id TEXT PRIMARY KEY);
        CREATE TABLE career_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE ranking_snapshot (cache_key TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES career_job(id), json TEXT NOT NULL);
        CREATE TABLE job_requirements_v2 (job_id TEXT NOT NULL REFERENCES career_job(id), content_hash TEXT NOT NULL, parser_version TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(job_id,content_hash,parser_version));
        INSERT INTO career_schema VALUES(2);`);
      }
      if (version < 3) {
        this.db.exec(
          'CREATE TABLE profile_import (id TEXT PRIMARY KEY, json TEXT NOT NULL); INSERT INTO career_schema VALUES(3);',
        );
      }
      if (version < 4) {
        this.db.exec(`CREATE TABLE employer_directory(id TEXT PRIMARY KEY,json TEXT NOT NULL);
        CREATE TABLE employer_alias(alias TEXT PRIMARY KEY,company_id TEXT NOT NULL);
        CREATE TABLE source_record(source_id TEXT NOT NULL,source_key TEXT NOT NULL,job_id TEXT NOT NULL REFERENCES career_job(id),json TEXT NOT NULL,PRIMARY KEY(source_id,source_key));
        CREATE TABLE source_quarantine(source_id TEXT NOT NULL,hash TEXT NOT NULL,code TEXT NOT NULL,observed_at INTEGER NOT NULL,PRIMARY KEY(source_id,hash));
        CREATE TABLE saved_search(id TEXT PRIMARY KEY,json TEXT NOT NULL);
        CREATE TABLE job_marker(job_id TEXT PRIMARY KEY REFERENCES career_job(id),json TEXT NOT NULL);
        CREATE TABLE rank_cache(cache_key TEXT PRIMARY KEY,job_id TEXT NOT NULL REFERENCES career_job(id),score REAL NOT NULL,excluded INTEGER NOT NULL,confidence REAL NOT NULL,json TEXT NOT NULL);
        CREATE INDEX rank_cache_order ON rank_cache(score DESC,confidence DESC,job_id);
        CREATE TABLE job_search_metadata(job_id TEXT PRIMARY KEY REFERENCES career_job(id),company_id TEXT NOT NULL,role TEXT NOT NULL,season TEXT NOT NULL,level TEXT NOT NULL,location TEXT NOT NULL,mode TEXT NOT NULL,salary REAL,currency TEXT,posted INTEGER,grad_min INTEGER,grad_max INTEGER);
        CREATE INDEX job_filter ON job_search_metadata(role,level,mode,posted);
        INSERT INTO career_schema VALUES(4);`);
        for (const job of this.jobs()) this.indexMetadata(job);
      }
      if (version < 5) {
        this.db.exec(
          'CREATE TABLE source_origin_block(origin TEXT PRIMARY KEY,until_at INTEGER NOT NULL); INSERT INTO career_schema VALUES(5);',
        );
      }
      if (version < 6)
        this.db
          .exec(`CREATE TABLE job_identity_alias(alias TEXT PRIMARY KEY,job_id TEXT NOT NULL REFERENCES career_job(id));
      CREATE TABLE job_identity_history(id TEXT PRIMARY KEY,job_id TEXT NOT NULL REFERENCES career_job(id),json TEXT NOT NULL);
      DELETE FROM rank_cache; INSERT INTO career_schema VALUES(6);`);
    });
    this.global = new DiscoveryStore(this.db);
    this.transaction(() => {
      const version = Number(
        this.db.prepare('SELECT COALESCE(MAX(version),0) AS n FROM career_schema').get()!.n,
      );
      if (version > 13) throw new Error('DATABASE_TOO_NEW');
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS starter_directory_release(release TEXT PRIMARY KEY, hash TEXT NOT NULL, after_id TEXT NOT NULL, complete INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS starter_employer(id TEXT PRIMARY KEY, release TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS starter_employer_history(release TEXT NOT NULL,id TEXT NOT NULL,json TEXT NOT NULL,PRIMARY KEY(release,id));
    `);
      if (version < 7) this.db.exec('INSERT INTO career_schema VALUES(7)');
      if (version < 8) this.db.exec('INSERT INTO career_schema VALUES(8)');
      if (version < 9) this.db.exec('INSERT INTO career_schema VALUES(9)');
      if (version < 10) {
        // Historical snapshots survive source deletion and job identity merges.
        this.db.exec(`
          CREATE TABLE document_input_snapshot (id TEXT PRIMARY KEY, json TEXT NOT NULL);
          INSERT INTO career_schema VALUES(10);
        `);
      }
      if (version < 11) {
        this.db.exec(`
          CREATE TABLE document_revision (
            id TEXT PRIMARY KEY,
            snapshot_id TEXT NOT NULL REFERENCES document_input_snapshot(id),
            parent_id TEXT REFERENCES document_revision(id),
            json TEXT NOT NULL
          );
          CREATE INDEX document_revision_snapshot ON document_revision(snapshot_id);
          INSERT INTO career_schema VALUES(11);
        `);
      }
      if (version < 12) {
        this.db.exec(`
          CREATE TABLE document_artifact (
            revision_id TEXT PRIMARY KEY REFERENCES document_revision(id),
            manifest TEXT NOT NULL,
            docx BLOB NOT NULL,
            pdf BLOB NOT NULL
          );
          CREATE TABLE document_artifact_preview (
            revision_id TEXT NOT NULL REFERENCES document_artifact(revision_id),
            page INTEGER NOT NULL,
            png BLOB NOT NULL,
            PRIMARY KEY(revision_id,page)
          );
          INSERT INTO career_schema VALUES(12);
        `);
      }
      if (version < 13) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS document_approval (
            revision_id TEXT PRIMARY KEY REFERENCES document_artifact(revision_id),
            json TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS document_export_event (
            id TEXT PRIMARY KEY,
            revision_id TEXT NOT NULL REFERENCES document_approval(revision_id),
            format TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            created_at TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('pending','saved','failed'))
          );
          INSERT INTO career_schema VALUES(13);
        `);
      }
      this.db.exec(`CREATE INDEX IF NOT EXISTS saved_discovery_sources ON job_source(id)
      WHERE json_extract(config,'$.enabled')=1
      AND coalesce(json_extract(config,'$.collection'),'saved')='saved'
      AND json_extract(state,'$.lastSuccessAt') IS NOT NULL`);
      this.db.exec(`CREATE INDEX IF NOT EXISTS job_source_collection ON job_source(
      coalesce(json_extract(config,'$.collection'),'saved'),id);
      CREATE INDEX IF NOT EXISTS job_source_board ON job_source(
      json_extract(config,'$.ats'),json_extract(config,'$.tenant'),json_extract(config,'$.region'))`);
    });
    // An interrupted page keeps its cursor and completed rows; no disappearance
    // decision is made until a complete authoritative snapshot succeeds.
    for (const source of this.sources())
      if (source.state.status === 'POLLING')
        this.setState(source.config.id, { ...source.state, status: 'INTERRUPTED', nextPollAt: 0 });
  }
  private transaction<T>(work: () => T): T {
    return timedSqlite('transaction', () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const value = work();
        this.db.exec('COMMIT');
        return value;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    });
  }
  profile(): CandidateProfile | null {
    const row = this.db
      .prepare('SELECT json FROM candidate_profile ORDER BY version DESC LIMIT 1')
      .get();
    return row ? CandidateProfileSchema.parse(JSON.parse(String(row.json))) : null;
  }
  documentInputSnapshot(id: string): DocumentInputSnapshot | null {
    const row = this.db.prepare('SELECT json FROM document_input_snapshot WHERE id=?').get(id);
    return row ? DocumentInputSnapshotSchema.parse(JSON.parse(String(row.json))) : null;
  }
  saveDocumentInputSnapshot(input: DocumentInputSnapshot, assertCurrent: () => void): void {
    const snapshot = DocumentInputSnapshotSchema.parse(input);
    this.transaction(() => {
      // Check the career inputs under the same write lock as the approval commit.
      assertCurrent();
      this.db
        .prepare('INSERT INTO document_input_snapshot VALUES(?,?)')
        .run(snapshot.id, JSON.stringify(snapshot));
    });
  }
  documentRevision(id: string): DocumentRevision | null {
    const row = this.db.prepare('SELECT json FROM document_revision WHERE id=?').get(id);
    return row ? DocumentRevisionSchema.parse(JSON.parse(String(row.json))) : null;
  }
  documentRevisionHistory(snapshotId: string) {
    return this.db
      .prepare(
        'SELECT json FROM document_revision WHERE snapshot_id=? ORDER BY rowid DESC LIMIT 500',
      )
      .all(snapshotId)
      .map((row) => {
        const { id, parentId, createdAt, revisionSha256 } = DocumentRevisionSchema.parse(
          JSON.parse(String(row.json)),
        );
        return { id, parentId, createdAt, revisionSha256 };
      });
  }
  saveDocumentRevision(input: DocumentRevision, assertCurrent: () => void): void {
    const revision = DocumentRevisionSchema.parse(input);
    this.transaction(() => {
      assertCurrent();
      const snapshot = this.documentInputSnapshot(revision.snapshotId);
      if (
        !snapshot ||
        snapshot.kind !== revision.plan.kind ||
        snapshot.context.hashes.context !== revision.plan.contextSha256
      )
        throw new Error('DOCUMENT_INPUTS_STALE');
      if (revision.parentId) {
        const parent = this.documentRevision(revision.parentId);
        if (
          !parent ||
          parent.snapshotId !== snapshot.id ||
          parent.revisionSha256 !== revision.parentSha256
        )
          throw new Error('DOCUMENT_REVISION_NOT_FOUND');
      }
      this.db
        .prepare('INSERT INTO document_revision VALUES(?,?,?,?)')
        .run(revision.id, revision.snapshotId, revision.parentId, JSON.stringify(revision));
    });
  }
  documentArtifact(revisionId: string): DocumentArtifactSet | null {
    const row = this.db
      .prepare('SELECT manifest,docx,pdf FROM document_artifact WHERE revision_id=?')
      .get(revisionId);
    if (!row) return null;
    let manifest;
    try {
      manifest = DocumentArtifactManifestSchema.parse(JSON.parse(String(row.manifest)));
    } catch {
      throw new Error('DOCUMENT_ARTIFACT_CORRUPT');
    }
    const previews = this.db
      .prepare(
        'SELECT page,png FROM document_artifact_preview WHERE revision_id=? ORDER BY page LIMIT 21',
      )
      .all(revisionId);
    if (
      previews.some((row, index) => row.page !== index + 1 || !(row.png instanceof Uint8Array)) ||
      !(row.docx instanceof Uint8Array) ||
      !(row.pdf instanceof Uint8Array)
    )
      throw new Error('DOCUMENT_ARTIFACT_CORRUPT');
    return {
      manifest,
      docx: row.docx,
      pdf: row.pdf,
      previews: previews.map((row) => row.png as Uint8Array),
    };
  }
  saveDocumentArtifact(set: DocumentArtifactSet, assertCurrent: () => void): void {
    const manifest = DocumentArtifactManifestSchema.parse(set.manifest);
    this.transaction(() => {
      assertCurrent();
      const revision = this.documentRevision(manifest.revisionId);
      if (!revision || revision.revisionSha256 !== manifest.revisionSha256)
        throw new Error('DOCUMENT_REVISION_NOT_FOUND');
      if (
        set.previews.length !== manifest.pages.length ||
        set.docx.byteLength !== manifest.docx.bytes ||
        set.pdf.byteLength !== manifest.pdf.bytes ||
        set.previews.some((bytes, index) => bytes.byteLength !== manifest.pages[index]!.bytes)
      )
        throw new Error('DOCUMENT_ARTIFACT_CORRUPT');
      this.db
        .prepare('INSERT INTO document_artifact VALUES(?,?,?,?)')
        .run(manifest.revisionId, JSON.stringify(manifest), set.docx, set.pdf);
      const insert = this.db.prepare('INSERT INTO document_artifact_preview VALUES(?,?,?)');
      set.previews.forEach((png, index) => insert.run(manifest.revisionId, index + 1, png));
    });
  }
  documentJobHistory(jobId: string) {
    const canonicalId = this.resolveJobId(jobId);
    return this.db
      .prepare(
        `
      SELECT r.json FROM document_revision r JOIN document_input_snapshot s ON s.id=r.snapshot_id
      WHERE json_extract(s.json,'$.selectedJobId')=?
        OR json_extract(s.json,'$.selectedJobId') IN (SELECT alias FROM job_identity_alias WHERE job_id=?)
      ORDER BY r.rowid DESC LIMIT 500
    `,
      )
      .all(canonicalId, canonicalId)
      .map((row) => {
        const revision = DocumentRevisionSchema.parse(JSON.parse(String(row.json)));
        return { id: revision.id, kind: revision.plan.kind, createdAt: revision.createdAt };
      });
  }
  documentApproval(revisionId: string): DocumentApproval | null {
    const row = this.db
      .prepare('SELECT json FROM document_approval WHERE revision_id=?')
      .get(revisionId);
    return row ? DocumentApprovalSchema.parse(JSON.parse(String(row.json))) : null;
  }
  saveDocumentApproval(input: DocumentApproval, assertCurrent: () => void): DocumentApproval {
    const approval = DocumentApprovalSchema.parse(input);
    return this.transaction(() => {
      assertCurrent();
      const revision = this.documentRevision(approval.revisionId);
      const artifact = this.documentArtifact(approval.revisionId);
      if (
        !revision ||
        !artifact ||
        revision.revisionSha256 !== approval.revisionSha256 ||
        artifact.manifest.manifestSha256 !== approval.manifestSha256 ||
        artifact.manifest.docx.sha256 !== approval.docxSha256 ||
        artifact.manifest.pdf.sha256 !== approval.pdfSha256
      )
        throw new Error('DOCUMENT_REVIEW_REQUIRED');
      const previous = this.documentApproval(approval.revisionId);
      if (previous) {
        if (
          previous.revisionSha256 !== approval.revisionSha256 ||
          previous.manifestSha256 !== approval.manifestSha256 ||
          previous.docxSha256 !== approval.docxSha256 ||
          previous.pdfSha256 !== approval.pdfSha256
        )
          throw new Error('DOCUMENT_REVIEW_REQUIRED');
        return previous;
      }
      this.db
        .prepare('INSERT INTO document_approval VALUES(?,?)')
        .run(approval.revisionId, JSON.stringify(approval));
      return approval;
    });
  }
  recordDocumentExport(
    approval: DocumentApproval,
    format: 'docx' | 'pdf',
    createdAt: string,
  ): string {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO document_export_event VALUES(?,?,?,?,?,'pending')")
      .run(
        id,
        approval.revisionId,
        format,
        format === 'docx' ? approval.docxSha256 : approval.pdfSha256,
        createdAt,
      );
    return id;
  }
  finishDocumentExport(id: string, status: 'saved' | 'failed'): void {
    this.db
      .prepare("UPDATE document_export_event SET status=? WHERE id=? AND status='pending'")
      .run(status, id);
  }
  // Return the latest live revision of each custom ranking alongside unchanged built-in presets.
  rankings(): RankingProfile[] {
    const custom = this.db
      .prepare(
        'SELECT p.json FROM ranking_profile p WHERE p.revision=(SELECT MAX(q.revision) FROM ranking_profile q WHERE q.id=p.id) AND NOT EXISTS(SELECT 1 FROM ranking_profile_deleted d WHERE d.id=p.id) ORDER BY p.id',
      )
      .all()
      .map((r) => RankingProfileSchema.parse(JSON.parse(String(r.json))));
    return [...BUILTIN_RANKINGS, ...custom];
  }
  cloneRanking(id: string, name: string): RankingProfile {
    const base = this.rankings().find((p) => p.id === id);
    if (!base) throw new Error('RANKING_NOT_FOUND');
    const clone = RankingProfileSchema.parse({ ...base, id: randomUUID(), name, revision: 1 });
    this.db
      .prepare('INSERT INTO ranking_profile VALUES(?,?,?)')
      .run(clone.id, clone.revision, JSON.stringify(clone));
    return clone;
  }
  saveRanking(input: unknown): void {
    const parsed = RankingProfileSchema.parse(input);
    if (parsed.id.startsWith('builtin:')) throw new Error('BUILTIN_IMMUTABLE');
    this.transaction(() => {
      const old = this.rankings().find((p) => p.id === parsed.id);
      if (!old || parsed.revision !== old.revision + 1)
        throw new Error('RANKING_REVISION_CONFLICT');
      this.db
        .prepare('INSERT INTO ranking_profile VALUES(?,?,?)')
        .run(parsed.id, parsed.revision, JSON.stringify(parsed));
    });
  }
  deleteRanking(id: string): void {
    if (id.startsWith('builtin:') || !this.rankings().some((p) => p.id === id))
      throw new Error('RANKING_NOT_FOUND');
    this.transaction(() => {
      this.db.prepare('INSERT INTO ranking_profile_deleted VALUES(?)').run(id);
      if (this.defaultRanking() === id) this.setDefaultRanking('builtin:legacy-v1');
    });
  }
  defaultRanking(): string {
    return String(
      this.db.prepare("SELECT value FROM career_setting WHERE key='ranking-default'").get()
        ?.value ?? 'builtin:legacy-v1',
    );
  }
  setDefaultRanking(id: string): void {
    if (!this.rankings().some((p) => p.id === id)) throw new Error('RANKING_NOT_FOUND');
    this.db
      .prepare(
        "INSERT INTO career_setting VALUES('ranking-default',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(id);
  }
  importPreviews(): ImportPreview[] {
    return this.db
      .prepare('SELECT json FROM profile_import ORDER BY rowid DESC LIMIT 20')
      .all()
      .map((r) => ImportPreviewSchema.parse(JSON.parse(String(r.json))));
  }
  importPreview(id: string): ImportPreview {
    const row = this.db.prepare('SELECT json FROM profile_import WHERE id=?').get(id);
    if (!row) throw new Error('IMPORT_NOT_FOUND');
    return ImportPreviewSchema.parse(JSON.parse(String(row.json)));
  }
  saveImport(input: ImportPreview): void {
    const preview = ImportPreviewSchema.parse(input);
    this.db
      .prepare('INSERT INTO profile_import VALUES(?,?) ON CONFLICT DO NOTHING')
      .run(preview.id, JSON.stringify(preview));
  }
  rejectImport(id: string): void {
    const old = this.importPreview(id);
    if (old.status !== 'ready') throw new Error('IMPORT_ALREADY_REVIEWED');
    this.db
      .prepare('UPDATE profile_import SET json=? WHERE id=?')
      .run(JSON.stringify({ ...old, status: 'rejected' }), id);
  }
  commitImport(id: string, input: CandidateProfile): void {
    const profile = CandidateProfileSchema.parse(input);
    this.transaction(() => {
      const preview = this.importPreview(id);
      if (preview.status !== 'ready' || profile.version !== (this.profile()?.version ?? 0) + 1)
        throw new Error('IMPORT_VERSION_CONFLICT');
      this.db
        .prepare('INSERT INTO candidate_profile VALUES(?,?)')
        .run(profile.version, JSON.stringify(profile));
      this.db
        .prepare('UPDATE profile_import SET json=? WHERE id=?')
        .run(JSON.stringify({ ...preview, status: 'accepted' }), id);
    });
  }
  recordRanking(match: JobMatch): void {
    const data = JobMatchSchema.parse(match);
    if (!data.ranking) throw new Error('RANKING_METADATA_REQUIRED');
    const key = createHash('sha256')
      .update(
        JSON.stringify([data.job.id, data.job.contentSha256, data.profileVersion, data.ranking]),
      )
      .digest('hex');
    this.db
      .prepare('INSERT INTO ranking_snapshot VALUES(?,?,?) ON CONFLICT DO NOTHING')
      .run(key, data.job.id, JSON.stringify(data));
    if (data.ranking.method !== 'legacy-v1') {
      const requirements = extractRequirements(data.job.descriptionText, data.job.title);
      this.db
        .prepare('INSERT INTO job_requirements_v2 VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
        .run(
          data.job.id,
          data.job.contentSha256,
          requirements.parserVersion,
          JSON.stringify(requirements),
        );
    }
  }
  saveProfile(input: unknown): void {
    const profile = CandidateProfileSchema.parse(input);
    this.transaction(() => {
      const previous = this.profile();
      if (profile.version !== (previous?.version ?? 0) + 1)
        throw new Error('PROFILE_VERSION_CONFLICT');
      this.db
        .prepare('INSERT INTO candidate_profile VALUES (?,?)')
        .run(profile.version, JSON.stringify(profile));
    });
  }
  proposeFacts(facts: ProfileFact[]): void {
    const previous = this.profile();
    if (!previous) throw new Error('PROFILE_REQUIRED');
    const known = new Set(previous.facts.map((f) => f.id));
    this.saveProfile({
      ...previous,
      version: previous.version + 1,
      facts: [
        ...previous.facts,
        ...facts.filter((f) => !known.has(f.id)).map((f) => ({ ...f, verified: false })),
      ],
    });
  }
  private sourceRemovalKey(config: Pick<SourceConfig, 'ats' | 'region' | 'tenant'>): string {
    return `source-removed:${config.ats}:${config.region}:${config.tenant}`;
  }
  deleteSource(id: string): void {
    this.searchRevision++;
    const source = this.source(id);
    if (!source) throw new Error('SOURCE_NOT_FOUND');
    this.transaction(() => {
      this.setting(this.sourceRemovalKey(source.config), 'true');
      // Drop polling checkpoints, retaining jobs, saved opportunities and source evidence.
      this.db.prepare('DELETE FROM job_source_snapshot WHERE source_id=?').run(id);
      this.db.prepare('DELETE FROM job_source WHERE id=?').run(id);
    });
  }
  saveSource(input: unknown): void {
    this.searchRevision++;
    const config = SourceConfigSchema.parse(input);
    const old = this.source(config.id);
    if (
      this.db
        .prepare(
          `SELECT 1 FROM job_source WHERE json_extract(config,'$.ats')=?
        AND json_extract(config,'$.tenant')=? AND json_extract(config,'$.region')=?
        AND id<>? LIMIT 1`,
        )
        .get(config.ats, config.tenant, config.region, config.id)
    )
      throw new Error('DUPLICATE_SOURCE');
    if (
      old &&
      ['ats', 'tenant', 'region', 'company'].some(
        (key) => old.config[key as keyof SourceConfig] !== config[key as keyof SourceConfig],
      )
    )
      throw new Error('SOURCE_IDENTITY_IMMUTABLE');
    const state = old?.state ?? initialState();
    if (!config.enabled) state.status = 'DISABLED';
    else if (state.status === 'DISABLED') {
      state.status = 'NEVER_POLLED';
      state.nextPollAt = 0;
    }
    this.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO job_source VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config,state=excluded.state',
        )
        .run(config.id, JSON.stringify(config), JSON.stringify(state));
      this.db.prepare('DELETE FROM career_setting WHERE key=?').run(this.sourceRemovalKey(config));
    });
  }
  source(id: string): SourceView | null {
    const row = this.db.prepare('SELECT config,state FROM job_source WHERE id=?').get(id);
    return row
      ? {
          config: SourceConfigSchema.parse(JSON.parse(String(row.config))),
          state: SourceStateSchema.parse(JSON.parse(String(row.state))),
        }
      : null;
  }
  /** Filter before parsing: collected boards must not stall saved-source views or polling. */
  sources(filter: { collection?: 'saved' | 'global'; enabled?: boolean } = {}): SourceView[] {
    const clauses: string[] = [];
    const values: (string | number)[] = [];
    if (filter.collection !== undefined) {
      clauses.push("coalesce(json_extract(config,'$.collection'),'saved')=?");
      values.push(filter.collection);
    }
    if (filter.enabled !== undefined) {
      clauses.push("json_extract(config,'$.enabled')=?");
      values.push(Number(filter.enabled));
    }
    return this.db
      .prepare(
        'SELECT config,state FROM job_source' +
          (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') +
          ' ORDER BY id',
      )
      .all(...values)
      .map((r) => ({
        config: SourceConfigSchema.parse(JSON.parse(String(r.config))),
        state: SourceStateSchema.parse(JSON.parse(String(r.state))),
      }));
  }
  /** Previously successful saved feeds, bounded independently of the global registry size. */
  discoverySourceBatch(after = ''): SourceView[] {
    return this.db
      .prepare(
        `SELECT config,state FROM job_source WHERE id>?
      AND json_extract(config,'$.enabled')=1
      AND coalesce(json_extract(config,'$.collection'),'saved')='saved'
      AND json_extract(state,'$.lastSuccessAt') IS NOT NULL ORDER BY id LIMIT 50`,
      )
      .all(after)
      .map((r) => ({
        config: SourceConfigSchema.parse(JSON.parse(String(r.config))),
        state: SourceStateSchema.parse(JSON.parse(String(r.state))),
      }));
  }
  setState(id: string, input: SourceState): void {
    const state = SourceStateSchema.parse(input);
    this.db.prepare('UPDATE job_source SET state=? WHERE id=?').run(JSON.stringify(state), id);
  }
  originReady(origin: string): number {
    return Number(
      this.db.prepare('SELECT next_at FROM source_origin_quota WHERE origin=?').get(origin)
        ?.next_at ?? 0,
    );
  }
  reserveOrigin(origin: string, now: number): number {
    return this.transaction(() => {
      const at = Math.max(now, this.originReady(origin));
      this.db
        .prepare(
          'INSERT INTO source_origin_quota VALUES(?,?) ON CONFLICT(origin) DO UPDATE SET next_at=excluded.next_at',
        )
        .run(origin, at + 1000);
      return at;
    });
  }
  originBlockedUntil(origin: string): number {
    return Number(
      this.db.prepare('SELECT until_at FROM source_origin_block WHERE origin=?').get(origin)
        ?.until_at ?? 0,
    );
  }
  deferOrigin(origin: string, until: number): void {
    this.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO source_origin_quota VALUES(?,?) ON CONFLICT(origin) DO UPDATE SET next_at=MAX(next_at,excluded.next_at)',
        )
        .run(origin, until);
      this.db
        .prepare(
          'INSERT INTO source_origin_block VALUES(?,?) ON CONFLICT(origin) DO UPDATE SET until_at=MAX(until_at,excluded.until_at)',
        )
        .run(origin, until);
    });
  }
  private readJob(json: string): Job {
    const raw = JSON.parse(json);
    if (!JobSchema.shape.salary.safeParse(raw.salary).success) raw.salary = null;
    // Historical optional metadata can predate stricter ingestion contracts. Project it
    // as unknown without rewriting the original record or fabricating repaired dates.
    for (const key of ['postedAt', 'updatedAt'] as const)
      if (!JobSchema.shape[key].safeParse(raw[key]).success) raw[key] = null;
    if (!JobSchema.shape.validThrough.safeParse(raw.validThrough).success) {
      raw.validThrough = null;
      if (raw.activeStatus !== 'closed') raw.activeStatus = 'unknown';
    }
    return JobSchema.parse(raw);
  }
  private resolveJobId(id: string): string {
    return String(
      this.db.prepare('SELECT job_id FROM job_identity_alias WHERE alias=?').get(id)?.job_id ?? id,
    );
  }
  /** Called only inside the ingestion transaction. Historical snapshots are retained, current caches invalidated. */
  private mergeIdentity(ids: string[]): Job {
    const ordered = [...new Set(ids)].sort();
    const survivor = ordered[0]!;
    for (const loser of ordered.slice(1)) {
      const a = this.job(survivor),
        b = this.job(loser);
      const markers = this.markers().filter((m) => m.jobId === survivor || m.jobId === loser);
      const archive = JSON.stringify({ jobs: [a, b], markers });
      this.db
        .prepare('INSERT OR IGNORE INTO job_identity_history VALUES(?,?,?)')
        .run(createHash('sha256').update(archive).digest('hex'), survivor, archive);
      for (const row of this.db
        .prepare('SELECT json FROM job_match WHERE job_id=?')
        .iterate(loser)) {
        const json = String(row.json);
        this.db
          .prepare('INSERT OR IGNORE INTO job_identity_history VALUES(?,?,?)')
          .run(createHash('sha256').update(json).digest('hex'), survivor, json);
      }
      const feedback = [
        ...new Set(
          markers
            .flatMap((m) => [m.feedback, ...(m.feedbackConflicts ?? [])])
            .filter((v) => v !== 'none'),
        ),
      ].sort();
      this.db.prepare('DELETE FROM job_marker WHERE job_id IN (?,?)').run(survivor, loser);
      if (markers.length)
        this.db.prepare('INSERT INTO job_marker VALUES(?,?)').run(
          survivor,
          JSON.stringify({
            jobId: survivor,
            applied: markers.some((m) => m.applied),
            notes: [...new Set(markers.map((m) => m.notes).filter(Boolean))]
              .join('\n\n')
              .slice(0, 10000),
            applicationStatus:
              markers.find((m) => m.applicationStatus !== 'not-applied')?.applicationStatus ??
              (markers.some((m) => m.applied) ? 'applied' : 'not-applied'),
            seenAt: Math.max(...markers.map((m) => m.seenAt)),
            feedback: feedback.length === 1 ? feedback[0] : 'none',
            ...(feedback.length > 1 ? { feedbackConflicts: feedback } : {}),
          }),
        );
      const saved = this.db
        .prepare('SELECT MIN(saved_at) AS t FROM saved_opportunity WHERE job_id IN (?,?)')
        .get(survivor, loser);
      this.db.prepare('DELETE FROM saved_opportunity WHERE job_id IN (?,?)').run(survivor, loser);
      if (saved?.t !== null && saved?.t !== undefined)
        this.db.prepare('INSERT INTO saved_opportunity VALUES(?,?)').run(survivor, saved.t);
      for (const table of [
        'job_source_snapshot',
        'source_record',
        'ranking_snapshot',
        'job_identity_history',
        'job_identity_alias',
      ])
        this.db.prepare(`UPDATE ${table} SET job_id=? WHERE job_id=?`).run(survivor, loser);
      this.db
        .prepare(
          'INSERT OR IGNORE INTO job_match SELECT ?,profile_version,scorer_version,json FROM job_match WHERE job_id=?',
        )
        .run(survivor, loser);
      this.db
        .prepare(
          'INSERT OR IGNORE INTO job_requirements_v2 SELECT ?,content_hash,parser_version,json FROM job_requirements_v2 WHERE job_id=?',
        )
        .run(survivor, loser);
      this.db
        .prepare(
          'INSERT OR IGNORE INTO discovery_job SELECT run_id,?,source_id FROM discovery_job WHERE job_id=?',
        )
        .run(survivor, loser);
      for (const table of [
        'job_match',
        'job_requirements_v2',
        'discovery_job',
        'job_search_metadata',
      ])
        this.db.prepare(`DELETE FROM ${table} WHERE job_id=?`).run(loser);
      this.db.prepare('DELETE FROM rank_cache WHERE job_id IN (?,?)').run(survivor, loser);
      this.db
        .prepare(
          "UPDATE job_ai_review SET json=json_set(json,'$.jobId',?) WHERE json_extract(json,'$.jobId')=?",
        )
        .run(survivor, loser);
      const rowid = Number(
        this.db.prepare('SELECT rowid FROM career_job WHERE id=?').get(loser)!.rowid,
      );
      this.db.prepare('DELETE FROM job_fts WHERE rowid=?').run(rowid);
      this.db.prepare('DELETE FROM career_job WHERE id=?').run(loser);
      this.db.prepare('INSERT OR REPLACE INTO job_identity_alias VALUES(?,?)').run(loser, survivor);
      const provenance = new Map(
        [...a.provenance, ...b.provenance].map((p) => [p.sourceId + ':' + p.sourceKey, p]),
      );
      this.writeJob({
        ...a,
        firstSeenAt: Math.min(a.firstSeenAt, b.firstSeenAt),
        lastSeenAt: Math.max(a.lastSeenAt, b.lastSeenAt),
        provenance: [...provenance.values()],
      });
    }
    this.preparedSearch = null;
    return this.job(survivor);
  }
  private writeJob(job: Job): void {
    this.searchRevision++;
    JobSchema.parse(job);
    const previous = this.db.prepare('SELECT json FROM career_job WHERE id=?').get(job.id);
    this.db
      .prepare(
        'INSERT INTO career_job VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET canonical=excluded.canonical,company=excluded.company,requisition=excluded.requisition,signature=excluded.signature,json=excluded.json',
      )
      .run(
        job.id,
        job.canonicalUrl,
        normalized(job.company),
        job.requisitionId,
        signature(job),
        JSON.stringify(job),
      );
    this.indexMetadata(job);
    if (previous) {
      const old = this.readJob(String(previous.json));
      if (old.title === job.title && old.descriptionText === job.descriptionText) return;
    }
    const rowid = Number(
      this.db.prepare('SELECT rowid FROM career_job WHERE id=?').get(job.id)!.rowid,
    );
    this.db.prepare('DELETE FROM job_fts WHERE rowid=?').run(rowid);
    this.db
      .prepare('INSERT INTO job_fts(rowid,title,keywords,description) VALUES(?,?,?,?)')
      .run(
        rowid,
        job.title,
        job.descriptionText
          .match(/\b(?:TypeScript|JavaScript|Python|Rust|SQL|Java|React|Go|C\+\+)\b/gi)
          ?.join(' ') ?? '',
        job.descriptionText,
      );
  }
  batch(
    source: SourceConfig,
    jobs: Job[],
    state: SourceState,
    pollId: string,
    complete: boolean,
    now: number,
    canMarkMissing?: (job: Job) => boolean,
    discoveryCheck?: { runId: string; checkId?: string },
  ): void {
    this.transaction(() => {
      for (const raw of jobs) {
        const key = raw.id;
        const membership = this.db
          .prepare('SELECT job_id FROM job_source_snapshot WHERE source_id=? AND source_key=?')
          .get(source.id, key);
        const companyKey = this.companyIdentity(raw.company);
        const identities = this.db
          .prepare(
            'SELECT j.id,j.json FROM career_job j LEFT JOIN job_search_metadata m ON m.job_id=j.id WHERE j.canonical=? OR (m.company_id=? AND j.requisition IS NOT NULL AND j.requisition=?) ORDER BY j.id',
          )
          .all(
            raw.canonicalUrl,
            companyKey,
            raw.discovery && raw.discovery.availability !== 'verified' ? null : raw.requisitionId,
          );
        if (membership) {
          const id = this.resolveJobId(String(membership.job_id));
          if (!identities.some((r) => r.id === id))
            identities.push({ id, json: JSON.stringify(this.job(id)) });
        }
        const old =
          identities.length > 1
            ? this.mergeIdentity(identities.map((r) => String(r.id)))
            : identities.length
              ? this.readJob(String(identities[0]!.json))
              : null;
        const provenance = {
          ...raw.provenance[0]!,
          collectedAt: raw.provenance[0]?.collectedAt ?? now,
        };
        let job: Job = {
          ...raw,
          firstSeenAt: old?.firstSeenAt ?? provenance.collectedAt,
          lastSeenAt: Math.max(old?.lastSeenAt ?? 0, provenance.collectedAt),
          ...(old
            ? {
                contentChangedAt:
                  old.contentSha256 !== raw.contentSha256
                    ? provenance.collectedAt
                    : (old.contentChangedAt ?? old.firstSeenAt),
              }
            : { contentChangedAt: provenance.collectedAt }),
          provenance: old
            ? [
                ...old.provenance.filter(
                  (p) => p.sourceId !== provenance.sourceId || p.sourceKey !== provenance.sourceKey,
                ),
                provenance,
              ]
            : [provenance],
          id: old?.id ?? raw.id,
        };
        if (old && this.companyIdentity(old.company) !== companyKey)
          job = { ...old, duplicateGroup: 'EMPLOYER_CONFLICT', provenance: job.provenance };
        else if (
          old &&
          old.source !== raw.source &&
          (old.discovery?.kind === 'employer' ||
            !old.discovery ||
            raw.discovery?.kind !== 'employer')
        )
          job = { ...old, lastSeenAt: job.lastSeenAt, provenance: job.provenance }; // Preserve actual observation time and first-party fields.
        if (old) state.duplicates++;
        else state.accepted++;
        this.writeJob(job);
        if (discoveryCheck) {
          const { runId, checkId } = discoveryCheck;
          this.global.link(runId, job.id, source.tenant);
          if (!old || old.contentSha256 !== job.contentSha256)
            this.global.jobOutcome(runId, job.id, !old, checkId);
        }
        this.db
          .prepare(
            'INSERT INTO source_record VALUES(?,?,?,?) ON CONFLICT(source_id,source_key) DO UPDATE SET job_id=excluded.job_id,json=excluded.json',
          )
          .run(source.id, key, job.id, JSON.stringify(raw));
        this.db
          .prepare(
            'INSERT INTO job_source_snapshot VALUES(?,?,?,?,0,?) ON CONFLICT(source_id,source_key) DO UPDATE SET job_id=excluded.job_id,poll_id=excluded.poll_id,missing=0,raw_hash=excluded.raw_hash',
          )
          .run(source.id, key, job.id, pollId, raw.rawSha256);
        const group = signature(job);
        const peers = this.db
          .prepare('SELECT 1 FROM career_job WHERE signature=? AND id<>? LIMIT 1')
          .get(group, job.id);
        // Existing siblings already carrying this group need no re-indexing. Rewriting
        // all peers for every incoming row causes quadratic metadata/FTS work.
        const possible = this.db
          .prepare(
            "SELECT json FROM career_job WHERE signature=? AND id<>? AND COALESCE(json_extract(json,'$.duplicateGroup'),'')<>?",
          )
          .all(group, job.id, group);
        for (const r of possible) {
          const other = this.readJob(String(r.json));
          this.writeJob({ ...other, duplicateGroup: group });
        }
        if (peers && job.duplicateGroup !== group) this.writeJob({ ...job, duplicateGroup: group });
      }
      if (complete) {
        if (canMarkMissing) {
          const absent = this.db
            .prepare(
              'SELECT ss.source_key,j.json FROM job_source_snapshot ss JOIN career_job j ON j.id=ss.job_id WHERE ss.source_id=? AND ss.poll_id<>?',
            )
            .all(source.id, pollId);
          for (const row of absent)
            if (canMarkMissing(this.readJob(String(row.json))))
              this.db
                .prepare(
                  'UPDATE job_source_snapshot SET missing=missing+1 WHERE source_id=? AND source_key=?',
                )
                .run(source.id, String(row.source_key));
        } else {
          this.db
            .prepare(
              'UPDATE job_source_snapshot SET missing=missing+1 WHERE source_id=? AND poll_id<>?',
            )
            .run(source.id, pollId);
        }
        const missing = this.db
          .prepare(
            'SELECT DISTINCT job_id FROM job_source_snapshot WHERE source_id=? AND missing>=?',
          )
          .all(source.id, source.missingGracePolls);
        for (const r of missing) {
          if (canMarkMissing && !canMarkMissing(this.job(String(r.job_id)))) continue;
          const active = this.db
            .prepare(
              'SELECT COUNT(*) AS n FROM job_source_snapshot ss JOIN job_source s ON ss.source_id=s.id WHERE ss.job_id=? AND ss.missing<?',
            )
            .get(String(r.job_id), source.missingGracePolls);
          if (Number(active!.n) === 0) {
            const job = this.job(String(r.job_id));
            this.writeJob({ ...job, activeStatus: 'unknown' });
          }
        }
      }
      this.setState(source.id, state);
    });
  }
  /** Commit small pages of rows, but publish the next cursor/missing-job decision only after all rows succeed. */
  async batchAsync(
    source: SourceConfig,
    jobs: Job[],
    state: SourceState,
    pollId: string,
    complete: boolean,
    now: number,
    signal?: AbortSignal,
    allowed: () => boolean = () => true,
    canMarkMissing?: (job: Job) => boolean,
  ): Promise<void> {
    const before = this.source(source.id)?.state ?? initialState();
    for (let offset = 0; offset < jobs.length; offset += 8) {
      await yieldTurn();
      signal?.throwIfAborted();
      if (!allowed()) throw new Error('SOURCE_REVOKED');
      const partial = {
        ...state,
        status: 'POLLING' as const,
        cursor: before.cursor,
        lastSuccessAt: before.lastSuccessAt,
        nextPollAt: before.nextPollAt,
        accepted: state.accepted,
        duplicates: state.duplicates,
      };
      this.batch(source, jobs.slice(offset, offset + 8), partial, pollId, false, now);
      state.accepted = partial.accepted;
      state.duplicates = partial.duplicates;
    }
    signal?.throwIfAborted();
    if (!allowed()) throw new Error('SOURCE_REVOKED');
    this.batch(source, [], state, pollId, complete, now, canMarkMissing);
  }
  async ingestDiscoveredAsync(
    runId: string,
    source: SourceConfig,
    jobs: Job[],
    signal?: AbortSignal,
    allowed: () => boolean = () => true,
    checkId?: string,
  ): Promise<void> {
    // Membership is committed with each chunk so partial results and run counts advance together.
    for (let offset = 0; offset < jobs.length; offset += 8) {
      await yieldTurn();
      signal?.throwIfAborted();
      if (!allowed()) throw new Error('CANCELED');
      this.ingestDiscovered(runId, source, jobs.slice(offset, offset + 8), checkId);
    }
  }
  /** Virtual membership reuses ingestion/provenance without adding a saved employer or poll grant. */
  globalSource(key: string, name: string, url: string): SourceConfig {
    const tenant =
      'discovery-' +
      key.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) +
      '-' +
      createHash('sha256').update(key).digest('hex').slice(0, 32);
    const existing = this.db
      .prepare(
        "SELECT config FROM job_source WHERE json_extract(config,'$.collection')='global' AND json_extract(config,'$.tenant')=? LIMIT 1",
      )
      .get(tenant);
    if (existing) return SourceConfigSchema.parse(JSON.parse(String(existing.config)));
    const source: SourceConfig = {
      id: randomUUID(),
      ats: 'jsonld',
      tenant,
      company: name.slice(0, 200),
      enabled: false,
      collection: 'global',
      region: 'global',
      intervalMs: 86400000,
      termsReviewedAt: new Date().toISOString(),
      timezone: 'UTC',
      priority: 0,
      missingGracePolls: 3,
      pageUrl: url,
    };
    this.saveSource(source);
    return source;
  }
  ingestDiscovered(runId: string, source: SourceConfig, jobs: Job[], checkId?: string): void {
    const state = {
      ...initialState(),
      status: 'OK' as const,
      parsed: jobs.length,
      lastSuccessAt: Date.now(),
    };
    this.batch(source, jobs, state, runId, false, Date.now(), undefined, {
      runId,
      ...(checkId ? { checkId } : {}),
    });
  }
  audit(sourceId: string, state: SourceState): void {
    this.db
      .prepare('INSERT INTO job_search_run VALUES(?,?,?)')
      .run(randomUUID(), sourceId, JSON.stringify(state));
    this.db.exec(
      'DELETE FROM job_search_run WHERE rowid NOT IN (SELECT rowid FROM job_search_run ORDER BY rowid DESC LIMIT 1000)',
    );
  }
  jobCount(): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM career_job').get()!.n);
  }
  jobs(): Job[] {
    return this.db
      .prepare('SELECT json FROM career_job ORDER BY id')
      .all()
      .map((r) => this.readJob(String(r.json)));
  }
  job(id: string): Job {
    id = this.resolveJobId(id);
    const row = this.db.prepare('SELECT json FROM career_job WHERE id=?').get(id);
    if (!row) throw new Error('JOB_NOT_FOUND');
    return this.readJob(String(row.json));
  }
  search(query: string): { job: Job; bm25Raw: number }[] {
    const words = query.match(/[\p{L}\p{N}_+#.-]+/gu)?.slice(0, 30) ?? [];
    const expression = words.map((w) => `"${w.replaceAll('"', '""')}"`).join(' OR ');
    if (!expression) return this.jobs().map((job) => ({ job, bm25Raw: 0 }));
    return this.db
      .prepare(
        'SELECT j.json,bm25(job_fts,4,2,1) AS rank FROM job_fts JOIN career_job j ON j.rowid=job_fts.rowid WHERE job_fts MATCH ? ORDER BY rank,j.id',
      )
      .all(expression)
      .map((r) => ({ job: this.readJob(String(r.json)), bm25Raw: Number(r.rank) }));
  }
  saveMatches(matches: JobMatch[]): void {
    this.transaction(() => {
      for (const m of matches) {
        JobMatchSchema.parse(m);
        this.db
          .prepare(
            'INSERT INTO job_match VALUES(?,?,?,?) ON CONFLICT(job_id,profile_version,scorer_version) DO UPDATE SET json=excluded.json WHERE job_match.json<>excluded.json',
          )
          .run(m.job.id, m.profileVersion, m.scorerVersion, JSON.stringify(m));
      }
    });
  }
  saveJob(id: string, saved: boolean): void {
    id = this.resolveJobId(id);
    this.searchRevision++;
    this.job(id);
    if (saved)
      this.db
        .prepare('INSERT INTO saved_opportunity VALUES(?,?) ON CONFLICT DO NOTHING')
        .run(id, Date.now());
    else this.db.prepare('DELETE FROM saved_opportunity WHERE job_id=?').run(id);
  }
  savedIds(): string[] {
    return this.db
      .prepare('SELECT job_id FROM saved_opportunity ORDER BY job_id')
      .all()
      .map((r) => String(r.job_id));
  }
  review(key: string): AiReview | null {
    const r = this.db.prepare('SELECT json FROM job_ai_review WHERE cache_key=?').get(key);
    return r ? AiReviewSchema.parse(JSON.parse(String(r.json))) : null;
  }
  saveReview(key: string, review: AiReview): void {
    AiReviewSchema.parse(review);
    this.db
      .prepare(
        'INSERT INTO job_ai_review VALUES(?,?) ON CONFLICT(cache_key) DO UPDATE SET json=excluded.json',
      )
      .run(key, JSON.stringify(review));
  }
  reviews(): AiReview[] {
    return this.db
      .prepare('SELECT json FROM job_ai_review ORDER BY rowid DESC LIMIT 100')
      .all()
      .map((r) => AiReviewSchema.parse(JSON.parse(String(r.json))));
  }
  starterDirectoryState(release: string, hash: string) {
    const row = this.db
      .prepare('SELECT * FROM starter_directory_release WHERE release=?')
      .get(release);
    if (row && row.hash !== hash) throw new Error('DIRECTORY_RELEASE_IMMUTABLE');
    return { after: String(row?.after_id ?? ''), complete: row?.complete === 1 };
  }
  installStarterDirectoryBatch(
    release: string,
    hash: string,
    rows: StarterEmployer[],
    complete: boolean,
    boards: { employerId: string; ats: string; tenant: string; region: string; pageUrl: string }[],
  ) {
    if (rows.length > 50) throw new Error('DIRECTORY_BATCH_LIMIT');
    this.transaction(() => {
      const state = this.starterDirectoryState(release, hash);
      if (state.complete) return;
      let after = state.after;
      const recordRelease = this.db.prepare(
        'INSERT OR IGNORE INTO starter_employer_history VALUES(?,?,?)',
      );
      // Older releases remain available for rollback and cannot replace newer metadata.
      const upsertEmployer = this.db.prepare(
        'INSERT INTO starter_employer VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET release=excluded.release,json=excluded.json WHERE excluded.release>starter_employer.release',
      );
      const recordAlias = this.db.prepare('INSERT OR IGNORE INTO employer_alias VALUES(?,?)');
      for (const input of rows) {
        const entry = StarterEmployerSchema.parse(input);
        if (entry.id <= after) throw new Error('DIRECTORY_KEYSET_ORDER');
        const json = JSON.stringify(entry);
        recordRelease.run(release, entry.id, json);
        upsertEmployer.run(entry.id, release, json);
        for (const alias of [entry.name, ...entry.aliases])
          recordAlias.run(normalized(alias), entry.id);
        for (const board of boards.filter((b) => b.employerId === entry.id)) {
          const feed = { ats: board.ats, tenant: board.tenant, region: board.region };
          // Inclusion never validates a live feed or resets its disabled/retired state.
          if (!this.global.board(`${board.ats}:${board.tenant}:${board.region}`.toLowerCase()))
            this.global.rememberCompany(
              feed,
              entry.name,
              board.pageUrl,
              Date.parse(release.slice(2)),
            );
        }
        after = entry.id;
      }
      this.db
        .prepare(
          'INSERT INTO starter_directory_release VALUES(?,?,?,?) ON CONFLICT(release) DO UPDATE SET after_id=excluded.after_id,complete=excluded.complete',
        )
        .run(release, hash, after, Number(complete));
    });
  }
  starterDirectoryPage(input: unknown) {
    const q = StarterDirectoryQuerySchema.parse(input);
    const term = '%' + q.query.replace(/[\\%_]/g, '\\$&') + '%';
    const where = q.query ? " WHERE json_extract(json,'$.name') LIKE ? ESCAPE '\\'" : '';
    const params = q.query ? [term] : [];
    const rows = this.db
      .prepare('SELECT json FROM starter_employer' + where + ' ORDER BY id LIMIT 25 OFFSET ?')
      .all(...params, q.offset ?? 0)
      .map((r) => StarterEmployerSchema.parse(JSON.parse(String(r.json))));
    const total = Number(
      this.db.prepare('SELECT COUNT(*) n FROM starter_employer' + where).get(...params)!.n,
    );
    return { rows, total };
  }
  collectionScope() {
    const raw = this.setting('collection-scope-v1');
    return raw ? StoredCollectionScopeSchema.parse(JSON.parse(raw)) : null;
  }
  saveCollectionScope(input: unknown) {
    const scope = CollectionScopeSchema.parse(input);
    return this.transaction(() => {
      const previous = this.collectionScope();
      const identical =
        previous &&
        [...previous.scope.countries].sort().join(',') === [...scope.countries].sort().join(',');
      const saved = {
        scope,
        revision: identical ? previous.revision : (previous?.revision ?? 0) + 1,
      };
      this.setting('collection-scope-v1', JSON.stringify(saved));
      return saved;
    });
  }
  setting(key: string, value?: string): string | null {
    if (value !== undefined)
      this.db
        .prepare(
          'INSERT INTO career_setting VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
        )
        .run(key, value);
    return (
      (this.db.prepare('SELECT value FROM career_setting WHERE key=?').get(key)?.value as string) ??
      null
    );
  }
  seedDirectory(entries: readonly Employer[]): void {
    this.transaction(() => {
      let changed = false;
      for (const input of entries) {
        const entry = EmployerSchema.parse(input);
        if (
          this.db
            .prepare('INSERT INTO employer_directory VALUES(?,?) ON CONFLICT DO NOTHING')
            .run(entry.id, JSON.stringify(entry)).changes
        )
          changed = true;
        for (const alias of [entry.company, ...entry.aliases])
          this.db
            .prepare('INSERT INTO employer_alias VALUES(?,?) ON CONFLICT DO NOTHING')
            .run(normalized(alias), entry.id);
      }
      if (changed) for (const job of this.jobs()) this.indexMetadata(job);
    });
  }
  directory(): Employer[] {
    return this.db
      .prepare('SELECT json FROM employer_directory ORDER BY id')
      .all()
      .map((r) => EmployerSchema.parse(JSON.parse(String(r.json))));
  }
  reviewDirectory(input: Employer): void {
    const e = EmployerSchema.parse(input);
    this.seedDirectory([e]);
    this.db.prepare('UPDATE employer_directory SET json=? WHERE id=?').run(JSON.stringify(e), e.id);
  }
  companyIdentity(name: string): string {
    return String(
      this.db.prepare('SELECT company_id FROM employer_alias WHERE alias=?').get(normalized(name))
        ?.company_id ?? normalized(name),
    );
  }
  directoryAllowed(config: SourceConfig, now = Date.now()): boolean {
    if (!config.directoryId) return config.ats !== 'jsonld';
    const entry = this.directory().find((e) => e.id === config.directoryId);
    return (
      !!entry &&
      entry.policy === 'approved' &&
      Date.parse(entry.refreshAfter) > now &&
      entry.ats === config.ats &&
      entry.tenant === config.tenant &&
      entry.region === config.region &&
      this.companyIdentity(config.company) === this.companyIdentity(entry.company) &&
      entry.pageUrl === config.pageUrl
    );
  }
  enableDirectory(now = Date.now()): void {
    for (const entry of this.directory()) {
      if (
        this.setting(this.sourceRemovalKey(entry)) === 'true' ||
        entry.policy !== 'approved' ||
        Date.parse(entry.refreshAfter) <= now ||
        this.sources().some(
          (s) =>
            s.config.directoryId === entry.id ||
            (s.config.ats === entry.ats &&
              s.config.tenant === entry.tenant &&
              s.config.region === entry.region),
        )
      )
        continue;
      this.saveSource({
        id: randomUUID(),
        ats: entry.ats,
        tenant: entry.tenant,
        company: entry.company,
        enabled: true,
        region: entry.region,
        intervalMs: 86400000,
        termsReviewedAt: entry.verifiedAt,
        timezone: 'UTC',
        priority: 0,
        missingGracePolls: 3,
        directoryId: entry.id,
        companyId: entry.id,
        ...(entry.pageUrl ? { pageUrl: entry.pageUrl } : {}),
      });
    }
    this.setting('search-all', 'true');
  }
  quarantine(sourceId: string, records: { hash: string; code: string }[], now: number): void {
    for (const r of records)
      this.db
        .prepare(
          'INSERT INTO source_quarantine VALUES(?,?,?,?) ON CONFLICT(source_id,hash) DO UPDATE SET observed_at=excluded.observed_at',
        )
        .run(sourceId, r.hash, r.code, now);
  }
  sourceRecords(jobId: string): Job[] {
    jobId = this.resolveJobId(jobId);
    return this.db
      .prepare('SELECT json FROM source_record WHERE job_id=? ORDER BY source_id,source_key')
      .all(jobId)
      .map((r) => this.readJob(String(r.json)));
  }
  private metadataWork: Promise<void> | null = null;
  /** Rebuild derived filters after parser/taxonomy changes, never rewriting source jobs or user data.
   * Durable keyset checkpoints and short transactions keep upgrades resumable and the UI responsive. */
  refreshSearchMetadata(
    extract?: (
      rows: Pick<Job, 'title' | 'descriptionText'>[],
    ) => Promise<ReturnType<typeof extractRequirements>[]>,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.metadataWork) return this.metadataWork;
    const policy = `${TAXONOMY_VERSION}/${REQUIREMENTS_PARSER_VERSION}/graduation-v2`;
    if (this.setting('search-metadata-policy') === policy) return Promise.resolve();
    const work = (async () => {
      const key = `search-metadata-cursor:${policy}`;
      let cursor = this.setting(key) ?? '';
      while (true) {
        signal?.throwIfAborted();
        const rows = timedSqlite('metadata', () =>
          this.db
            .prepare('SELECT id,json FROM career_job WHERE id>? ORDER BY id LIMIT 8')
            .all(cursor),
        );
        if (!rows.length) break;
        const jobs = rows.map((row) => this.readJob(String(row.json)));
        const missing = jobs.filter(
          (job) => job.details?.requirements.parserVersion !== REQUIREMENTS_PARSER_VERSION,
        );
        const extracted =
          extract && missing.length
            ? await extract(
                missing.map(({ title, descriptionText }) => ({ title, descriptionText })),
              )
            : [];
        if (extract && extracted.length !== missing.length) throw new Error('COMPUTE_RETRY');
        signal?.throwIfAborted();
        this.transaction(() => {
          for (const [index, job] of jobs.entries()) {
            const current = this.db.prepare('SELECT json FROM career_job WHERE id=?').get(job.id);
            // Ingestion indexes any replacement before commit, so old extracted data must be discarded.
            if (current?.json === rows[index]!.json)
              this.indexMetadata(job, extracted[missing.indexOf(job)]);
          }
          cursor = String(rows[rows.length - 1]!.id);
          this.setting(key, cursor);
        });
        await yieldTurn();
      }
      this.setting('search-metadata-policy', policy);
      this.searchRevision++;
    })();
    this.metadataWork = work;
    void work
      .finally(() => {
        this.metadataWork = null;
      })
      .catch(() => {});
    return work;
  }
  private indexMetadata(job: Job, extracted?: ReturnType<typeof extractRequirements>): void {
    const requirements =
      job.details?.requirements.parserVersion === REQUIREMENTS_PARSER_VERSION
        ? job.details.requirements
        : (extracted ?? extractRequirements(job.descriptionText, job.title));
    const window = mandatoryGraduationWindow(requirements.items);
    const min = window?.start ?? null,
      max = window?.end ?? null;
    const valid = window !== null && !window.ambiguous;
    this.db
      .prepare('INSERT OR REPLACE INTO job_search_metadata VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        job.id,
        this.companyIdentity(job.company),
        roleOf(job.title).family !== 'unknown'
          ? roleOf(job.title).family
          : (job.details?.roleFamily ?? 'unknown'),
        job.details?.season ?? 'unknown',
        job.level,
        job.location.toLowerCase(),
        job.workMode,
        job.salary && /year|annual/i.test(job.salary.interval)
          ? (job.salary.max ?? job.salary.min)
          : null,
        job.salary?.currency ?? null,
        job.postedAt && Number.isFinite(Date.parse(job.postedAt)) ? Date.parse(job.postedAt) : null,
        valid ? min : null,
        valid ? max : null,
      );
  }
  private filteredQuery(input: JobSearch) {
    const s = JobSearchSchema.parse(input);
    const params: (string | number)[] = [];
    const where: string[] = [];
    const add = (sql: string, value: string | number) => {
      where.push(sql);
      params.push(value);
    };
    const words = s.query.match(/[\p{L}\p{N}_+#.-]+/gu)?.slice(0, 30) ?? [];
    if (words.length)
      add('job_fts MATCH ?', words.map((w) => `"${w.replaceAll('"', '""')}"`).join(' OR '));
    if (s.company) add("instr(lower(json_extract(j.json,'$.company')),lower(?))>0", s.company);
    if (s.companies?.length) {
      where.push(
        `lower(json_extract(j.json,'$.company')) IN (${s.companies.map(() => '?').join(',')})`,
      );
      params.push(...s.companies.map((c) => c.toLowerCase()));
    }
    if (s.focusTerms?.length) {
      where.push(
        '(' +
          s.focusTerms
            .map(
              () =>
                "instr(lower(json_extract(j.json,'$.title')||' '||json_extract(j.json,'$.descriptionText')),?)>0",
            )
            .join(' OR ') +
          ')',
      );
      params.push(...s.focusTerms);
    }
    if (s.within)
      add(
        "instr(lower(json_extract(j.json,'$.title')||' '||json_extract(j.json,'$.descriptionText')),lower(?))>0",
        s.within,
      );
    if (s.scope === 'saved-companies')
      where.push(
        "EXISTS(SELECT 1 FROM job_source_snapshot ss JOIN job_source src ON src.id=ss.source_id WHERE ss.job_id=j.id AND COALESCE(json_extract(src.config,'$.collection'),'saved')<>'global')",
      );
    if (s.scope === 'company' && s.selectedSourceId)
      add(
        'EXISTS(SELECT 1 FROM job_source_snapshot ss WHERE ss.job_id=j.id AND ss.source_id=?)',
        s.selectedSourceId,
      );
    if (s.employmentType && s.employmentType !== 'all')
      add("json_extract(j.json,'$.details.employmentType')=?", s.employmentType);
    if (s.sourceId) {
      add(
        "(json_extract(j.json,'$.source')=? OR EXISTS(SELECT 1 FROM json_each(j.json,'$.provenance') p WHERE json_extract(p.value,'$.fields.registryId')=?))",
        s.sourceId,
      );
      params.push(s.sourceId);
    }
    if (s.availability && s.availability !== 'all')
      add(
        "COALESCE(json_extract(j.json,'$.discovery.availability'),CASE WHEN json_extract(j.json,'$.activeStatus')='open' THEN 'verified' ELSE 'unverified' END)=?",
        s.availability,
      );
    if (s.workMode !== 'all') add('m.mode=?', s.workMode);
    if (s.roleFamily && s.roleFamily !== 'all') add('m.role=?', s.roleFamily);
    if (s.season && s.season !== 'all') add('m.season=?', s.season);
    if (s.experienceLevel && s.experienceLevel !== 'all') add('m.level=?', s.experienceLevel);
    if (s.location) add('instr(m.location,lower(?))>0', s.location);
    if (s.minimumSalary !== undefined) {
      add('m.salary>=?', s.minimumSalary);
      add('m.currency=?', s.salaryCurrency ?? 'USD');
    }
    if (s.freshnessDays) add('m.posted>=?', Date.now() - s.freshnessDays * 86400000);
    if (s.graduationYear) {
      add('(m.grad_min IS NULL OR m.grad_min<=?)', s.graduationYear);
      add('(m.grad_max IS NULL OR m.grad_max>=?)', s.graduationYear);
    }
    if (s.savedOnly) where.push('EXISTS(SELECT 1 FROM saved_opportunity x WHERE x.job_id=j.id)');
    if (s.hideApplied) where.push("COALESCE(json_extract(t.json,'$.applied'),0)=0");
    if (s.feedback && s.feedback !== 'all') add("json_extract(t.json,'$.feedback')=?", s.feedback);
    if (s.newOnly)
      where.push(
        "COALESCE(json_extract(t.json,'$.seenAt'),0)<json_extract(j.json,'$.firstSeenAt')",
      );
    const from = `career_job j JOIN job_search_metadata m ON m.job_id=j.id LEFT JOIN job_marker t ON t.job_id=j.id ${words.length ? 'JOIN job_fts ON job_fts.rowid=j.rowid' : ''}`;
    const selection = `FROM ${from} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
    const projection = `SELECT j.json,${words.length ? 'bm25(job_fts,4,2,1)' : '0'} AS rank ${selection}`;
    const order = words.length ? 'rank,j.id' : 'j.id';
    return { selection, projection, order, params };
  }
  browseJobPage(search: JobSearch) {
    const q = this.filteredQuery(search);
    const sort = {
      qualification: '',
      newest: 'm.posted DESC,',
      salary: 'm.salary DESC,',
      company: "json_extract(j.json,'$.company') COLLATE NOCASE,",
    }[search.sort ?? 'qualification'];
    const jobs = this.db
      .prepare(`${q.projection} ORDER BY ${sort}${q.order} LIMIT ? OFFSET ?`)
      .all(...q.params, search.pageSize ?? 50, search.offset ?? 0)
      .map((row) => this.readJob(String(row.json)));
    const total = Number(this.db.prepare(`SELECT COUNT(*) n ${q.selection}`).get(...q.params)!.n);
    return { jobs, total, matches: [], pending: 0 };
  }
  searchFiltered(input: JobSearch): { job: Job; bm25Raw: number }[] {
    return [...this.iterateFiltered(input)];
  }
  /** SQLite streams rows; neither retrieval nor cache preparation needs a whole-search job array. */
  *iterateFiltered(input: JobSearch): Generator<{ job: Job; bm25Raw: number }> {
    const q = this.filteredQuery(input);
    for (const row of this.db.prepare(`${q.projection} ORDER BY ${q.order}`).iterate(...q.params))
      yield { job: this.readJob(String(row.json)), bm25Raw: Number(row.rank) };
  }
  /** Serialize the candidate/config once per search instead of once for every indexed job. */
  private rankingBinding(profile: CandidateProfile, config: RankingProfile, asOf: string): string {
    const intel = intelligenceOf(profile);
    const dynamic =
      intel.experience.some((w) => !w.end || w.end >= asOf) ||
      intel.education.some(
        (e) => e.graduation && e.graduation >= asOf.slice(0, e.graduation.length),
      ) ||
      intel.certifications.some((c) => c.expires);
    return createHash('sha256')
      .update(
        stable({
          evidence: intel,
          facts: profile.facts.filter((f) => !['name', 'email', 'phone', 'link'].includes(f.field)),
          preferences: profile.preferences,
          config,
          scorer: SCORING_POLICY_VERSION,
          candidatePolicy: CANDIDATE_POLICY_VERSION,
          taxonomy: TAXONOMY_VERSION,
          parser: REQUIREMENTS_PARSER_VERSION,
          date: dynamic ? asOf : 'static',
        }),
      )
      .digest('hex');
  }
  private cacheKey(
    row: { job: Job; bm25Raw: number },
    profile: CandidateProfile,
    config: RankingProfile,
    asOf: string,
    binding = this.rankingBinding(profile, config, asOf),
  ): string {
    return createHash('sha256')
      .update(
        stable({
          binding,
          job: Object.fromEntries(
            [
              'id',
              'company',
              'level',
              'contentSha256',
              'descriptionText',
              'title',
              'location',
              'workMode',
              'salary',
              'activeStatus',
              'validThrough',
              'duplicateGroup',
            ].map((key) => [key, row.job[key as keyof Job]]),
          ),
          lexical: config.method === 'legacy-v1' ? row.bm25Raw : 0,
          expiryAsOf: row.job.validThrough ? asOf : null,
        }),
      )
      .digest('hex');
  }
  cacheStats = { hits: 0, misses: 0 };
  /** BM25 is corpus-bound: recompute from the approved query instead of trusting a renderer score. */
  reviewRetrieval(jobId: string, query: string): number {
    const words =
      expandSearch(query)
        .match(/[\p{L}\p{N}_+#.-]+/gu)
        ?.slice(0, 30) ?? [];
    if (!words.length) return 0;
    const expression = words.map((w) => `"${w.replaceAll('"', '""')}"`).join(' OR ');
    const row = this.db
      .prepare(
        'SELECT bm25(job_fts,4,2,1) AS rank FROM job_fts JOIN career_job j ON j.rowid=job_fts.rowid WHERE job_fts MATCH ? AND j.id=?',
      )
      .get(expression, this.resolveJobId(jobId));
    return Number(row?.rank ?? 0);
  }
  cachedRanking(
    row: { job: Job; bm25Raw: number },
    profile: CandidateProfile,
    config: RankingProfile,
    asOf: string,
    ranker: typeof rankWithProfile = rankWithProfile,
    preparedKey?: string,
  ): JobMatch {
    const key = preparedKey ?? this.cacheKey(row, profile, config, asOf);
    const cached = this.db.prepare('SELECT json FROM rank_cache WHERE cache_key=?').get(key);
    let match: JobMatch;
    if (cached) {
      this.cacheStats.hits++;
      match = JobMatchSchema.parse(JSON.parse(String(cached.json)));
    } else {
      this.cacheStats.misses++;
      match = ranker([row], profile, config, asOf)[0]!;
      this.db
        .prepare('INSERT INTO rank_cache VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(
          key,
          row.job.id,
          match.score,
          Number(match.excluded),
          match.confidence,
          JSON.stringify(match),
        );
      this.recordRanking(match);
    }
    return {
      ...match,
      job: row.job,
      profileVersion: profile.version,
      bm25Raw: row.bm25Raw,
      ...(match.ranking ? { ranking: { ...match.ranking, asOf } } : {}),
    };
  }
  rankedPage(
    rows: Iterable<{ job: Job; bm25Raw: number }>,
    profile: CandidateProfile,
    config: RankingProfile,
    asOf: string,
    search: JobSearch,
    budget = Number.POSITIVE_INFINITY,
  ): { matches: JobMatch[]; total: number; pending: number } {
    this.preparedSearch = null;
    this.db.exec(
      'CREATE TEMP TABLE IF NOT EXISTS current_search(job_id TEXT PRIMARY KEY,cache_key TEXT,bm25 REAL); DELETE FROM current_search;',
    );
    const insert = this.db.prepare('INSERT INTO current_search VALUES(?,?,?)');
    let scored = 0;
    const binding = this.rankingBinding(profile, config, asOf);
    const prepared = prepareRanking(profile, config, asOf);
    const ranker: typeof rankWithProfile = (rows) => prepared.rank(rows);
    this.transaction(() => {
      for (const row of rows) {
        const key = this.cacheKey(row, profile, config, asOf, binding);
        if (
          !this.db.prepare('SELECT 1 FROM rank_cache WHERE cache_key=?').get(key) &&
          scored < budget
        ) {
          this.cachedRanking(row, profile, config, asOf, ranker, key);
          scored++;
        }
        insert.run(row.job.id, key, row.bm25Raw);
      }
    });
    return this.selectRankedPage(profile, config, asOf, search, binding);
  }
  private rankingWork: Promise<void> = Promise.resolve();
  /** Small transactions yield between batches; scratch-table users serialize without blocking Electron. */
  async rankedPageAsync(
    rows: Iterable<{ job: Job; bm25Raw: number }>,
    profile: CandidateProfile,
    config: RankingProfile,
    asOf: string,
    search: JobSearch,
    budget = Number.POSITIVE_INFINITY,
    reuse = false,
    signal?: AbortSignal,
  ): Promise<{ matches: JobMatch[]; total: number; pending: number }> {
    const previous = this.rankingWork;
    let release!: () => void;
    this.rankingWork = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      if (signal?.aborted) throw new Error('CANCELED');
      await yieldTurn();
      const binding = this.rankingBinding(profile, config, asOf);
      const prepared = budget > 0 ? prepareRanking(profile, config, asOf) : null;
      const ranker: typeof rankWithProfile = (rows) => prepared!.rank(rows);
      const stamp = stable({
        binding,
        search,
        revision: this.searchRevision,
        database: this.db.prepare('PRAGMA data_version').get(),
      });
      if (reuse && this.preparedSearch === stamp) {
        if (this.preparedPending && budget > 0) {
          const pending = this.db
            .prepare(
              'SELECT j.json,s.bm25,s.cache_key FROM current_search s JOIN career_job j ON j.id=s.job_id LEFT JOIN rank_cache r ON r.cache_key=s.cache_key WHERE r.cache_key IS NULL LIMIT ?',
            )
            .iterate(Number.isFinite(budget) ? budget : -1);
          let n = 0;
          try {
            for (const row of pending) {
              if (signal?.aborted) throw new Error('CANCELED');
              this.cachedRanking(
                { job: this.readJob(String(row.json)), bm25Raw: Number(row.bm25) },
                profile,
                config,
                asOf,
                ranker,
                String(row.cache_key),
              );
              if (++n % 8 === 0) await yieldTurn();
            }
          } finally {
            pending.return?.();
          }
        }
        const page = timedSqlite('ranked-page', () =>
          this.selectRankedPage(profile, config, asOf, search, binding),
        );
        this.preparedPending = page.pending;
        return page;
      }
      this.preparedSearch = null;
      this.db.exec(
        'CREATE TEMP TABLE IF NOT EXISTS current_search(job_id TEXT PRIMARY KEY,cache_key TEXT,bm25 REAL); DELETE FROM current_search;',
      );
      const insert = this.db.prepare('INSERT INTO current_search VALUES(?,?,?)');
      const cached = this.db.prepare('SELECT 1 FROM rank_cache WHERE cache_key=?');
      const iterator = rows[Symbol.iterator]();
      let done = false,
        scored = 0;
      try {
        while (!done) {
          if (signal?.aborted) throw new Error('CANCELED');
          const started = performance.now();
          this.transaction(() => {
            for (let n = 0; n < 8; n++) {
              const next = iterator.next();
              if (next.done) {
                done = true;
                break;
              }
              const row = next.value;
              const key = this.cacheKey(row, profile, config, asOf, binding);
              if (scored < budget && !cached.get(key)) {
                this.cachedRanking(row, profile, config, asOf, ranker, key);
                scored++;
              }
              insert.run(row.job.id, key, row.bm25Raw);
              if (performance.now() - started >= 8) break;
            }
          });
          if (!done) await yieldTurn();
        }
      } finally {
        iterator.return?.();
      }
      const page = timedSqlite('ranked-page', () =>
        this.selectRankedPage(profile, config, asOf, search, binding),
      );
      if (reuse) {
        this.preparedSearch = stamp;
        this.preparedPending = page.pending;
      }
      return page;
    } finally {
      release();
    }
  }
  /** Read a bounded slice on entry. A later ranked view rebuilds the complete ordering. */
  previewRankedJobs(
    input: JobSearch,
    profile: CandidateProfile,
    config: RankingProfile,
    asOf: string,
  ) {
    const q = this.filteredQuery(input);
    const size = input.pageSize ?? 50;
    const candidates = this.db
      .prepare(`${q.projection} ORDER BY ${q.order} LIMIT ? OFFSET ?`)
      .all(...q.params, size, input.offset ?? 0);
    const binding = this.rankingBinding(profile, config, asOf);
    const jobs: Job[] = [];
    const matches: JobMatch[] = [];
    const cached = this.db.prepare('SELECT json FROM rank_cache WHERE cache_key=?');
    for (const candidate of candidates) {
      const job = this.readJob(String(candidate.json));
      const bm25Raw = Number(candidate.rank);
      const key = this.cacheKey({ job, bm25Raw }, profile, config, asOf, binding);
      const row = cached.get(key);
      if (!row) {
        if (!input.minimumScore && (!input.eligibility || input.eligibility === 'all'))
          jobs.push(job);
        continue;
      }
      const match = JobMatchSchema.parse(JSON.parse(String(row.json)));
      if ((!input.includeExcluded && match.excluded) || match.score < (input.minimumScore ?? 0))
        continue;
      if (input.eligibility === 'fail' && !match.excluded) continue;
      const unknown = match.checks.some((check) => check.result === 'UNKNOWN');
      if (input.eligibility === 'pass' && (unknown || match.excluded)) continue;
      if (input.eligibility === 'review' && !unknown) continue;
      matches.push({ ...match, job, bm25Raw, profileVersion: profile.version });
    }
    return { matches, total: matches.length, pending: 0, jobs: matches.length ? [] : jobs };
  }
  /** The scratch table belongs to the latest view; each worker batch uses a copied input. */
  async completeRanking(
    profile: CandidateProfile,
    config: RankingProfile,
    asOf: string,
    score: (rows: { job: Job; bm25Raw: number }[]) => Promise<JobMatch[]>,
    isCurrent: () => boolean,
  ): Promise<void> {
    const stamp = this.preparedSearch;
    const binding = this.rankingBinding(profile, config, asOf);
    const select = this.db.prepare(
      'SELECT j.json,s.bm25,s.cache_key FROM current_search s JOIN career_job j ON j.id=s.job_id LEFT JOIN rank_cache r ON r.cache_key=s.cache_key WHERE r.cache_key IS NULL ORDER BY s.job_id LIMIT 8',
    );
    while (stamp && stamp === this.preparedSearch && isCurrent()) {
      const pending = select.all().flatMap((raw) => {
        const row = { job: this.readJob(String(raw.json)), bm25Raw: Number(raw.bm25) };
        const key = this.cacheKey(row, profile, config, asOf, binding);
        return key === raw.cache_key ? [{ row, key }] : [];
      });
      if (!pending.length) return;
      const matches = await score(pending.map(({ row }) => row));
      if (stamp !== this.preparedSearch || !isCurrent()) return;
      if (
        matches.length !== pending.length ||
        matches.some((match, index) => {
          const { row } = pending[index]!;
          return (
            match.job.id !== row.job.id ||
            match.job.contentSha256 !== row.job.contentSha256 ||
            match.profileVersion !== profile.version ||
            match.bm25Raw !== row.bm25Raw ||
            match.ranking?.configId !== config.id ||
            match.ranking.configRevision !== config.revision ||
            match.ranking.asOf !== asOf
          );
        })
      )
        throw new Error('COMPUTE_RETRY');
      this.transaction(() => {
        for (const [index, { row, key }] of pending.entries()) {
          const current = this.db.prepare('SELECT json FROM career_job WHERE id=?').get(row.job.id);
          if (!current) continue;
          const live = { ...row, job: this.readJob(String(current.json)) };
          if (this.cacheKey(live, profile, config, asOf, binding) !== key) continue;
          // Pass the verified result through the existing durable cache/snapshot transaction.
          this.cachedRanking(row, profile, config, asOf, () => [matches[index]!], key);
        }
      });
      await yieldTurn();
    }
  }
  pendingRankedJobs(search: JobSearch): Job[] {
    if (search.minimumScore || (search.eligibility && search.eligibility !== 'all')) return [];
    return this.db
      .prepare(
        'SELECT j.json FROM current_search s JOIN career_job j ON j.id=s.job_id LEFT JOIN rank_cache r ON r.cache_key=s.cache_key WHERE r.cache_key IS NULL ORDER BY s.job_id LIMIT ? OFFSET ?',
      )
      .all(search.pageSize ?? 50, search.offset ?? 0)
      .map((row) => this.readJob(String(row.json)));
  }
  private selectRankedPage(
    profile: CandidateProfile,
    config: RankingProfile,
    asOf: string,
    search: JobSearch,
    binding: string,
  ): { matches: JobMatch[]; total: number; pending: number } {
    const conditions = [search.includeExcluded ? '1' : 'r.excluded=0', 'r.score>=?'];
    const params: (string | number)[] = [search.minimumScore ?? 0];
    if (search.eligibility === 'pass')
      conditions.push(
        "r.excluded=0 AND NOT EXISTS(SELECT 1 FROM json_each(r.json,'$.checks') c WHERE json_extract(c.value,'$.result')='UNKNOWN')",
      );
    if (search.eligibility === 'review')
      conditions.push(
        "EXISTS(SELECT 1 FROM json_each(r.json,'$.checks') c WHERE json_extract(c.value,'$.result')='UNKNOWN')",
      );
    if (search.eligibility === 'fail') conditions.push('r.excluded=1');
    const base = `FROM rank_cache r JOIN current_search s ON s.cache_key=r.cache_key WHERE ${conditions.join(' AND ')}`;
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...params)!.n);
    const page = this.db
      .prepare(
        `SELECT s.job_id,s.bm25,s.cache_key,r.json ${base} ORDER BY r.excluded,${search.sort === 'newest' ? "json_extract(r.json,'$.job.postedAt') DESC," : search.sort === 'salary' ? "COALESCE(json_extract(r.json,'$.job.salary.max'),json_extract(r.json,'$.job.salary.min')) DESC," : search.sort === 'company' ? "json_extract(r.json,'$.job.company')," : ''}r.score DESC,${config.method === 'legacy-v1' ? 's.bm25,' : 'r.confidence DESC,'}s.job_id LIMIT ? OFFSET ?`,
      )
      .all(...params, search.pageSize ?? 50, search.offset ?? 0);

    return {
      total,
      pending: Number(
        this.db
          .prepare(
            'SELECT COUNT(*) n FROM current_search s LEFT JOIN rank_cache r ON r.cache_key=s.cache_key WHERE r.cache_key IS NULL',
          )
          .get()!.n,
      ),
      matches: page.flatMap((r) => {
        const row = { job: this.job(String(r.job_id)), bm25Raw: Number(r.bm25) };
        if (r.cache_key !== this.cacheKey(row, profile, config, asOf, binding)) return [];
        this.cacheStats.hits++;
        const match = JobMatchSchema.parse(JSON.parse(String(r.json)));
        return [
          {
            ...match,
            ...row,
            profileVersion: profile.version,
            ...(match.ranking ? { ranking: { ...match.ranking, asOf } } : {}),
          },
        ];
      }),
    };
  }
  /** Count only definite exclusions; scores still being prepared are not filtered jobs. */
  discoveryFiltered(runId: string, search: JobSearch): number {
    const conditions = [search.includeExcluded ? '1' : 'r.excluded=0', 'r.score>=?'];
    if (search.eligibility === 'pass')
      conditions.push(
        "r.excluded=0 AND NOT EXISTS(SELECT 1 FROM json_each(r.json,'$.checks') c WHERE json_extract(c.value,'$.result')='UNKNOWN')",
      );
    if (search.eligibility === 'review')
      conditions.push(
        "EXISTS(SELECT 1 FROM json_each(r.json,'$.checks') c WHERE json_extract(c.value,'$.result')='UNKNOWN')",
      );
    if (search.eligibility === 'fail') conditions.push('r.excluded=1');
    return Number(
      this.db
        .prepare(
          `SELECT COUNT(DISTINCT d.job_id) n FROM discovery_job d LEFT JOIN current_search s ON s.job_id=d.job_id LEFT JOIN rank_cache r ON r.cache_key=s.cache_key WHERE d.run_id=? AND (s.job_id IS NULL OR (r.cache_key IS NOT NULL AND NOT (${conditions.join(' AND ')})))`,
        )
        .get(runId, search.minimumScore ?? 0)!.n,
    );
  }
  markers(): JobMarker[] {
    return this.db
      .prepare('SELECT json FROM job_marker ORDER BY job_id')
      .all()
      .map((r) => JobMarkerSchema.parse(JSON.parse(String(r.json))));
  }
  markJob(jobId: string, change: Partial<Omit<JobMarker, 'jobId'>>): void {
    jobId = this.resolveJobId(jobId);
    this.searchRevision++;
    this.job(jobId);
    const old = this.markers().find((m) => m.jobId === jobId) ?? {
      jobId,
      feedback: 'none',
      applied: false,
      seenAt: 0,
    };
    const next = JobMarkerSchema.parse({
      ...old,
      ...change,
      ...(change.feedback !== undefined ? { feedbackConflicts: [] } : {}),
    });
    this.db
      .prepare(
        'INSERT INTO job_marker VALUES(?,?) ON CONFLICT(job_id) DO UPDATE SET json=excluded.json',
      )
      .run(jobId, JSON.stringify(next));
  }
  savedSearches(): SavedSearch[] {
    return this.db
      .prepare('SELECT json FROM saved_search ORDER BY id')
      .all()
      .map((r) =>
        SavedSearchSchema.parse(
          (() => {
            const raw = JSON.parse(String(r.json)) as SavedSearch;
            return {
              ...raw,
              search: {
                ...raw.search,
                scope: raw.search.scope ?? 'saved-companies',
                ...(raw.search.discovery
                  ? { discovery: migrateDiscoveryOptions(raw.search.discovery) }
                  : {}),
              },
            };
          })(),
        ),
      );
  }
  rankingJobChoices(query = '', offset = 0) {
    const sql =
      "FROM career_job WHERE instr(lower(json_extract(json,'$.title')||' '||json_extract(json,'$.company')),lower(?))>0";
    return {
      rows: this.db
        .prepare(
          `SELECT id,json_extract(json,'$.company') company,json_extract(json,'$.title') title ${sql} ORDER BY company,title,id LIMIT 50 OFFSET ?`,
        )
        .all(query, offset)
        .map((r) => ({ id: String(r.id), company: String(r.company), title: String(r.title) })),
      total: Number(this.db.prepare(`SELECT COUNT(*) n ${sql}`).get(query)!.n),
    };
  }
  saveSearch(name: string, search: JobSearch): SavedSearch {
    if (
      this.savedSearches().some(
        (s) => s.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase(),
      )
    )
      throw new Error('DUPLICATE_SEARCH_NAME');
    const saved = SavedSearchSchema.parse({
      id: randomUUID(),
      name,
      search: { ...search, offset: 0 },
    });
    this.db.prepare('INSERT INTO saved_search VALUES(?,?)').run(saved.id, JSON.stringify(saved));
    return saved;
  }
  deleteSearch(id: string): void {
    this.db.prepare('DELETE FROM saved_search WHERE id=?').run(id);
  }
  importRanking(json: string): RankingProfile {
    if (json.length > 20000) throw new Error('CONFIG_LIMIT');
    const input = RankingProfileSchema.parse(JSON.parse(json));
    const clone = RankingProfileSchema.parse({ ...input, id: randomUUID(), revision: 1 });
    this.db
      .prepare('INSERT INTO ranking_profile VALUES(?,?,?)')
      .run(clone.id, clone.revision, JSON.stringify(clone));
    return clone;
  }
  resetRanking(id: string, presetId: string): void {
    const old = this.rankings().find((p) => p.id === id);
    const preset = BUILTIN_RANKINGS.find((p) => p.id === presetId);
    if (!old || id.startsWith('builtin:') || !preset) throw new Error('RESET_NOT_ALLOWED');
    this.saveRanking({ ...preset, id, name: old.name, revision: old.revision + 1 });
  }
  close(): void {
    this.db.close();
  }
}
