import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { CareerStore } from '@rovdo/storage';
import { BUILTIN_RANKINGS } from '@rovdo/career';
import { extractFileText } from '@rovdo/profile-import';
import { createDocumentInputService } from '../../apps/desktop/src/main/document-input-service';
import { createDocumentDraftService } from '../../apps/desktop/src/main/document-draft-service';
import { createDocumentRenderService } from '../../apps/desktop/src/main/document-render-service';
import { renderDocument } from '../../apps/desktop/src/main/document-render-engine';
import { APP_URL } from '../../apps/desktop/src/main/security';
import {
  documentKinds,
  groundingCases,
  groundingInput,
  unsupportedClaimCount,
} from '../fixtures/claim-grounding';

const sender = { url: APP_URL, isMainFrame: true, ownsWindow: true };
const assetDir = resolve('apps/desktop/dist/main/document-engine');
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

for (const kind of documentKinds) {
  for (const fixture of groundingCases) {
    test(`${kind} release claim corpus — ${fixture.id}`, async () => {
      const { profile, job, qualificationIds } = await groundingInput(fixture);
      const store = new CareerStore(':memory:');
      try {
        const input = createDocumentInputService({
          profile: () => profile,
          job: () => job,
          rankings: () => [...BUILTIN_RANKINGS],
          documentInputSnapshot: (id) => store.documentInputSnapshot(id),
          saveDocumentInputSnapshot: (snapshot, guard) =>
            store.saveDocumentInputSnapshot(snapshot, guard),
        });
        const preview = await input.command(
          {
            op: 'preview',
            kind,
            jobId: job.id,
            rankingId: BUILTIN_RANKINGS[1]!.id,
            factIds: [],
            qualificationIds,
          },
          sender,
        );
        if (!preview.ok || preview.kind !== 'preview') throw Error(JSON.stringify(preview));
        const confirmed = await input.command(
          {
            op: 'confirm',
            reviewId: preview.reviewId,
            expectedContextSha256: preview.context.hashes.context,
          },
          sender,
        );
        if (!fixture.snapshotSubjects.length) {
          expect(confirmed).toEqual({ ok: false, code: 'DOCUMENT_NO_SUPPORTED_CLAIMS' });
          expect(store.documentJobHistory(job.id)).toEqual([]);
          return;
        }
        if (!confirmed.ok || confirmed.kind !== 'confirmed') throw Error(JSON.stringify(confirmed));
        if (fixture.condition === 'stale-profile') profile.version++;
        if (fixture.condition === 'stale-job') job.descriptionText += ' Changed posting.';
        if (fixture.condition === 'revoked-evidence')
          profile.intelligence!.evidence.find(
            (e) => e.id === fixture.target.evidenceIds[0],
          )!.verified = false;
        const drafts = createDocumentDraftService(store, input);
        const drafted = await drafts.command(
          {
            op: 'create',
            snapshotId: confirmed.snapshotId,
            selection: { claims: [fixture.proposal] },
          },
          sender,
        );
        if (fixture.expected.outcome === 'reject') {
          expect(drafted).toEqual({ ok: false, code: fixture.expected.code });
          expect(store.documentJobHistory(job.id)).toEqual([]);
          return;
        }
        if (!drafted.ok || drafted.kind !== 'revision') throw Error(JSON.stringify(drafted));
        const { revision } = drafted;
        expect(revision.plan.sections.flatMap((s) => s.claims)).toEqual(fixture.expected.claims);
        expect(
          unsupportedClaimCount(
            revision.plan.sections.flatMap((s) => s.claims),
            fixture.allowedClaims,
          ),
        ).toBe(0);
        const render = createDocumentRenderService(store, input, {
          assetDir,
          render: (value, signal) => renderDocument(value, assetDir, signal),
          saveDialog: async (format) => test.info().outputPath('approved.' + format),
        });
        const rendered = await render.command({ op: 'render', revisionId: revision.id }, sender);
        if (!rendered.ok || rendered.kind !== 'artifact') throw Error(JSON.stringify(rendered));
        const approved = await render.command(
          {
            op: 'approve',
            revisionId: revision.id,
            manifestSha256: rendered.manifest.manifestSha256,
          },
          sender,
        );
        if (!approved.ok || approved.kind !== 'approval' || !approved.approval)
          throw Error(JSON.stringify(approved));
        for (const format of ['docx', 'pdf'] as const) {
          const exported = await render.command(
            { op: 'export', revisionId: revision.id, approvalId: approved.approval.id, format },
            sender,
          );
          expect(exported).toEqual({
            ok: true,
            kind: 'exported',
            format,
            sha256: rendered.manifest[format].sha256,
          });
          const bytes = await readFile(test.info().outputPath('approved.' + format));
          expect(digest(bytes)).toBe(rendered.manifest[format].sha256);
          if (format === 'docx') {
            const expected = revision.plan.sections
              .flatMap((section) => [
                section.title,
                ...section.text,
                ...section.claims.map((c) => c.statement),
              ])
              .join(' ');
            const normalize = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim();
            expect(normalize(await extractFileText('docx', bytes))).toBe(normalize(expected));
          }
        }
      } finally {
        store.close();
      }
    });
  }
}
