import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import {
  buildApprovedApplicationContext,
  buildDocumentPlan,
  BUILTIN_RANKINGS,
  validateDocumentRevision,
} from '@rovdo/career';
import { contentHash, sha256Text } from '@rovdo/shared';
import type { DocumentArtifactSet, DocumentInputSnapshot, DocumentRevision } from '@rovdo/shared';
import { sampleCandidate, sampleJob } from '../../../tests/fixtures/ranking-v2';
import { pdfFixture, zipFixture } from '../../../tests/fixtures/profile-files';
import { CareerStore } from './career';

const digest = (data: Uint8Array) => ({
  bytes: data.byteLength,
  sha256: createHash('sha256').update(data).digest('hex'),
});
it('migrates retained v11 revisions and atomically rolls back interrupted artifact publication', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rovdo-document-storage-'));
  const path = join(dir, 'career.sqlite');
  let store: CareerStore | undefined;
  try {
    const profile = sampleCandidate();
    for (const evidence of profile.intelligence!.evidence)
      evidence.sha256 = await sha256Text(evidence.excerpt);
    const context = await buildApprovedApplicationContext({
      profile,
      job: sampleJob(),
      ranking: BUILTIN_RANKINGS[1]!,
      template: { id: 'bundled:resume', version: '1', contentSha256: 'a'.repeat(64) },
      approval: {
        approvedAt: '2026-10-17T12:00:00Z',
        factIds: [],
        qualificationIds: ['skills:typescript'],
      },
    });
    const snapshot: DocumentInputSnapshot = {
      id: randomUUID(),
      kind: 'resume',
      selectedJobId: context.job.id,
      reviewedContextSha256: context.hashes.context,
      sourceSha256: 'b'.repeat(64),
      context,
    };
    const root = {
      id: randomUUID(),
      snapshotId: snapshot.id,
      parentId: null,
      parentSha256: null,
      createdAt: context.approval.approvedAt,
      plan: await buildDocumentPlan(context, 'resume'),
      source: 'deterministic' as const,
    };
    const first: DocumentRevision = { ...root, revisionSha256: await contentHash(root) };
    const child = {
      ...root,
      id: randomUUID(),
      parentId: first.id,
      parentSha256: first.revisionSha256,
      source: 'manual' as const,
    };
    const second: DocumentRevision = { ...child, revisionSha256: await contentHash(child) };
    store = new CareerStore(path);
    store.saveDocumentInputSnapshot(snapshot, () => {});
    store.saveDocumentRevision(first, () => {});
    store.saveDocumentRevision(second, () => {});
    store.close();
    store = undefined;
    // Only the synthetic fixture is downgraded; retain the actual v11 revision rows.
    const db = new DatabaseSync(path);
    db.exec(
      'DROP TABLE document_export_event; DROP TABLE document_approval; DROP TABLE document_artifact_preview; DROP TABLE document_artifact; DELETE FROM career_schema WHERE version>=12',
    );
    db.close();
    store = new CareerStore(path);
    expect(store.documentInputSnapshot(snapshot.id)).toEqual(snapshot);
    expect(await validateDocumentRevision(store.documentRevision(first.id), context)).toEqual(
      first,
    );
    expect(store.documentRevision(second.id)).toEqual(second);
    const docx = zipFixture({ 'word/document.xml': '<w:document><w:p>fixture</w:p></w:document>' });
    const pdf = pdfFixture(['fixture']);
    const png = readFileSync(
      'tests/fixtures/document-render-baselines/document-render.spec.ts/win32/cover-letter-1.png',
    );
    async function artifact(revision: DocumentRevision): Promise<DocumentArtifactSet> {
      const body = {
        version: 'document-artifacts-v1' as const,
        revisionId: revision.id,
        revisionSha256: revision.revisionSha256,
        contentSha256: revision.plan.contentSha256,
        template: revision.plan.template,
        renderer: { version: 'fixture', chromium: 'fixture', pdfjs: 'fixture' },
        layoutSha256: 'a'.repeat(64),
        docx: digest(docx),
        pdf: digest(pdf),
        renderedAt: root.createdAt,
        pages: [1, 2].map((page) => ({
          page,
          width: 612 as const,
          height: 792 as const,
          ...digest(png),
          textSha256: 'b'.repeat(64),
          ink: { x: 60, y: 60, width: 400, height: 100 },
        })),
      };
      return {
        docx,
        pdf,
        previews: [png, png],
        manifest: { ...body, manifestSha256: await contentHash(body) },
      };
    }
    const previous = await artifact(first);
    const pending = await artifact(second);
    store.saveDocumentArtifact(previous, () => {});
    const trigger = new DatabaseSync(path);
    trigger.exec(
      "CREATE TRIGGER fail_preview BEFORE INSERT ON document_artifact_preview WHEN NEW.page=2 BEGIN SELECT RAISE(ABORT, 'fixture'); END",
    );
    trigger.close();
    expect(() => store!.saveDocumentArtifact(pending, () => {})).toThrow();
    expect(store.documentArtifact(second.id)).toBeNull();
    expect(store.documentArtifact(first.id)?.manifest).toEqual(previous.manifest);
    const retry = new DatabaseSync(path);
    expect(
      retry
        .prepare('SELECT COUNT(*) AS n FROM document_artifact_preview WHERE revision_id=?')
        .get(second.id)!.n,
    ).toBe(0);
    retry.exec('DROP TRIGGER fail_preview');
    retry.close();
    store.saveDocumentArtifact(pending, () => {});
    const approval = {
      id: randomUUID(),
      revisionId: first.id,
      revisionSha256: first.revisionSha256,
      manifestSha256: previous.manifest.manifestSha256,
      docxSha256: previous.manifest.docx.sha256,
      pdfSha256: previous.manifest.pdf.sha256,
      approvedAt: root.createdAt,
    };
    expect(store.saveDocumentApproval(approval, () => {})).toEqual(approval);
    expect(store.documentApproval(second.id)).toBeNull();
    expect(() =>
      store!.saveDocumentApproval({ ...approval, docxSha256: '0'.repeat(64) }, () => {}),
    ).toThrow('DOCUMENT_REVIEW_REQUIRED');
    const exportId = store.recordDocumentExport(approval, 'pdf', root.createdAt);
    store.finishDocumentExport(exportId, 'saved');
    const pendingExportId = store.recordDocumentExport(approval, 'docx', root.createdAt);
    store.close();
    store = undefined;
    store = new CareerStore(path);
    expect(store.documentApproval(first.id)).toEqual(approval);
    const audit = new DatabaseSync(path);
    try {
      expect(
        audit.prepare('SELECT status FROM document_export_event WHERE id=?').get(exportId)?.status,
      ).toBe('saved');
      expect(
        audit.prepare('SELECT status FROM document_export_event WHERE id=?').get(pendingExportId)
          ?.status,
      ).toBe('pending');
    } finally {
      audit.close();
    }
    expect(store.documentJobHistory(snapshot.selectedJobId).map((r) => r.id)).toEqual([
      second.id,
      first.id,
    ]);
    for (const set of [previous, pending]) {
      const persisted = store.documentArtifact(set.manifest.revisionId)!;
      expect(persisted.manifest).toEqual(set.manifest);
      expect(digest(persisted.docx)).toEqual(set.manifest.docx);
      expect(digest(persisted.pdf)).toEqual(set.manifest.pdf);
      expect(persisted.previews.map(digest)).toEqual(set.previews.map(digest));
    }
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 10000);
