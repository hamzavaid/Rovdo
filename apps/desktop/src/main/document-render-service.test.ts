import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  buildApprovedApplicationContext,
  buildDocumentPlan,
  BUILTIN_RANKINGS,
  bundledDocumentTemplate,
  DOCUMENT_RENDER_VERSION,
  DOCUMENT_PDFJS_VERSION,
} from '@rovdo/career';
import { contentHash, sha256Text } from '@rovdo/shared';
import type {
  DocumentApproval,
  DocumentArtifactSet,
  DocumentInputSnapshot,
  DocumentRevision,
} from '@rovdo/shared';
import { sampleCandidate, sampleJob } from '../../../../tests/fixtures/ranking-v2';
import { pdfFixture } from '../../../../tests/fixtures/profile-files';
import { documentParagraphs, encodeDocumentDocx, paginateDocument } from './document-docx';
import { createDocumentRenderService } from './document-render-service';
import type { RenderedDocument } from './document-render-engine';
import { APP_URL } from './security';

const assetDir = 'apps/desktop/assets/document-fonts';
const fonts = {
  regular: readFileSync(assetDir + '/NotoSans-Regular.ttf'),
  bold: readFileSync(assetDir + '/NotoSans-Bold.ttf'),
  license: readFileSync(assetDir + '/OFL.txt'),
};
const sender = { url: APP_URL, isMainFrame: true, ownsWindow: true };
const sha = (buffer: Uint8Array) => createHash('sha256').update(buffer).digest('hex');

async function fixture() {
  const profile = sampleCandidate();
  for (const evidence of profile.intelligence!.evidence)
    evidence.sha256 = await sha256Text(evidence.excerpt);
  const template = bundledDocumentTemplate('resume');
  const context = await buildApprovedApplicationContext({
    profile,
    job: sampleJob(),
    ranking: BUILTIN_RANKINGS[1]!,
    template: {
      id: template.id,
      version: template.version,
      contentSha256: await contentHash(template),
    },
    approval: {
      factIds: [],
      qualificationIds: ['skills:typescript'],
      approvedAt: '2026-10-17T12:00:00Z',
    },
  });
  const snapshot: DocumentInputSnapshot = {
    id: randomUUID(),
    kind: 'resume',
    selectedJobId: context.job.id,
    context,
    reviewedContextSha256: context.hashes.context,
    sourceSha256: '0'.repeat(64),
  };
  const plan = await buildDocumentPlan(context, 'resume');
  const root = {
    id: randomUUID(),
    snapshotId: snapshot.id,
    parentId: null,
    parentSha256: null,
    createdAt: context.approval.approvedAt,
    plan,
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
  const revisions = new Map([
    [first.id, first],
    [second.id, second],
  ]);
  const artifacts = new Map<string, DocumentArtifactSet>();
  const state = { fresh: true };
  const approvals = new Map<string, DocumentApproval>();
  const store = {
    documentJobHistory: () => [],
    documentApproval: (id: string) => approvals.get(id) ?? null,
    saveDocumentApproval: (approval: DocumentApproval, guard: () => void) => {
      guard();
      approvals.set(approval.revisionId, approval);
      return approval;
    },
    recordDocumentExport: vi.fn(() => randomUUID()),
    finishDocumentExport: vi.fn(),
    documentInputSnapshot: (id: string) => (id === snapshot.id ? snapshot : null),
    documentRevision: (id: string) => revisions.get(id) ?? null,
    documentArtifact: (id: string) => artifacts.get(id) ?? null,
    saveDocumentArtifact: vi.fn((set: DocumentArtifactSet, guard: () => void) => {
      guard();
      artifacts.set(set.manifest.revisionId, set);
    }),
  };
  function assertFreshContext() {
    if (!state.fresh) throw new Error('DOCUMENT_INPUTS_STALE');
  }
  const inputs = {
    assertFreshContext,
    requireFreshContext: async () => {
      assertFreshContext();
      return context;
    },
  };
  // Process-boundary stub only: actual content/raster equivalence is exercised by
  // the compiled browser/PDF.js E2E. These bytes test integrity and publication.
  const layout = paginateDocument(
    'resume',
    documentParagraphs(plan).map((p) => ({ style: p.style, lines: [p.text] })),
  );
  const docx = encodeDocumentDocx(layout, fonts);
  const pdf = pdfFixture(['Skills', 'TypeScript']);
  const png = readFileSync(
    'tests/fixtures/document-render-baselines/document-render.spec.ts/win32/cover-letter-1.png',
  );
  const output: RenderedDocument = {
    docx,
    pdf,
    docxSha256: sha(docx),
    pdfSha256: sha(pdf),
    layoutSha256: await contentHash(layout),
    renderer: {
      version: DOCUMENT_RENDER_VERSION,
      chromium: 'fixture',
      pdfjs: DOCUMENT_PDFJS_VERSION,
    },
    pages: [
      {
        png,
        pngSha256: sha(png),
        pdfSha256: sha(pdf),
        width: 612,
        height: 792,
        ink: { x: 60, y: 60, width: 400, height: 100 },
        textSha256: await contentHash(['Skills', 'TypeScript']),
      },
    ],
  };
  const render = vi.fn<
    (revision: DocumentRevision, signal: AbortSignal) => Promise<RenderedDocument>
  >(async () => output);
  const service = createDocumentRenderService(store, inputs, { render, assetDir });
  async function publish(id: string) {
    const result = await service.command({ op: 'render', revisionId: id }, sender);
    if (!result.ok || result.kind !== 'artifact') throw Error(JSON.stringify(result));
    return result;
  }
  return { store, inputs, artifacts, first, second, output, render, service, publish, state };
}

it('publishes a complete immutable artifact set once and refuses tampered historical bytes', async () => {
  const f = await fixture();
  expect(
    await f.service.command(
      { op: 'render', revisionId: f.first.id },
      { ...sender, isMainFrame: false },
    ),
  ).toEqual({ ok: false, code: 'IPC_FORBIDDEN' });
  const published = await f.publish(f.first.id);
  expect(await f.publish(f.first.id)).toEqual(published);
  expect(f.render).toHaveBeenCalledTimes(1);
  expect(f.store.saveDocumentArtifact).toHaveBeenCalledTimes(1);
  expect(
    await f.service.command({ op: 'preview', revisionId: f.first.id, page: 1 }, sender),
  ).toMatchObject({
    ok: true,
    kind: 'preview',
    pdfSha256: published.manifest.pdf.sha256,
  });
  const set = f.artifacts.get(f.first.id)!;
  set.pdf[20] = set.pdf[20]! ^ 1;
  expect(await f.service.command({ op: 'get', revisionId: f.first.id }, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_ARTIFACT_CORRUPT',
  });
});

it.each([
  'DOCUMENT_ENGINE_UNAVAILABLE',
  'DOCUMENT_RENDER_TIMEOUT',
  'DOCUMENT_PAGE_LIMIT',
  'DOCUMENT_OUTPUT_LIMIT',
  'DOCUMENT_LAYOUT_FAILED',
  'DOCUMENT_CLEANUP_FAILED',
  'corrupt',
  'cancel',
  'stale',
  'commit',
] as const)('keeps the earlier complete revision viewable after %s', async (mode) => {
  const f = await fixture();
  const previous = await f.publish(f.first.id);
  f.render.mockImplementationOnce(async () => {
    expect(await f.service.command({ op: 'get', revisionId: f.first.id }, sender)).toEqual(
      previous,
    );
    expect(await f.service.command({ op: 'render', revisionId: f.second.id }, sender)).toEqual({
      ok: false,
      code: 'BUSY',
    });
    if (mode === 'corrupt') {
      const changed = Buffer.from(f.output.pdf);
      changed[20] = changed[20]! ^ 1;
      return { ...f.output, pdf: changed };
    }
    if (mode === 'cancel') {
      await f.service.command({ op: 'cancel' }, sender);
      return f.output;
    }
    if (mode === 'stale') {
      f.state.fresh = false;
      return f.output;
    }
    if (mode === 'commit') return f.output;
    throw new Error(mode);
  });
  if (mode === 'commit')
    f.store.saveDocumentArtifact.mockImplementationOnce(() => {
      throw new Error('fixture write failure');
    });
  const code =
    mode === 'corrupt'
      ? 'DOCUMENT_ARTIFACT_CORRUPT'
      : mode === 'commit'
        ? 'INTERNAL_ERROR'
        : mode === 'cancel'
          ? 'DOCUMENT_RENDER_CANCELED'
          : mode === 'stale'
            ? 'DOCUMENT_INPUTS_STALE'
            : mode;
  expect(await f.service.command({ op: 'render', revisionId: f.second.id }, sender)).toEqual({
    ok: false,
    code,
  });
  expect(f.artifacts.size).toBe(1);
  expect(f.artifacts.get(f.first.id)?.manifest).toEqual(previous.manifest);
  expect(await f.service.command({ op: 'get', revisionId: f.first.id }, sender)).toEqual({
    ...previous,
    stale: !f.state.fresh,
  });
});

it('blocks oversized or mismatched worker results and supports read-only rollback', async () => {
  const f = await fixture();
  const previous = await f.publish(f.first.id);
  f.render.mockResolvedValueOnce({
    ...f.output,
    pages: Array.from({ length: 21 }, () => f.output.pages[0]!),
  });
  expect(await f.service.command({ op: 'render', revisionId: f.second.id }, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_ARTIFACT_CORRUPT',
  });
  f.render.mockResolvedValueOnce({
    ...f.output,
    pages: [{ ...f.output.pages[0]!, pdfSha256: '0'.repeat(64) }],
  });
  expect(await f.service.command({ op: 'render', revisionId: f.second.id }, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_ARTIFACT_CORRUPT',
  });
  const readOnly = createDocumentRenderService(f.store, f.inputs, {
    enabled: false,
    assetDir,
    render: f.render,
  });
  expect(await readOnly.command({ op: 'render', revisionId: f.second.id }, sender)).toEqual({
    ok: false,
    code: 'DOCUMENT_RENDER_DISABLED',
  });
  expect(await readOnly.command({ op: 'get', revisionId: f.first.id }, sender)).toEqual(previous);
  expect(f.artifacts.size).toBe(1);
});

it('requires explicit approval of the exact rendered manifest before export', async () => {
  const f = await fixture();
  const published = await f.publish(f.first.id);
  expect(
    await f.service.command(
      { op: 'approve', revisionId: f.first.id, manifestSha256: '0'.repeat(64) },
      sender,
    ),
  ).toEqual({ ok: false, code: 'DOCUMENT_REVIEW_REQUIRED' });
  expect(
    await f.service.command(
      { op: 'approve', revisionId: f.first.id, manifestSha256: published.manifest.manifestSha256 },
      sender,
    ),
  ).toMatchObject({ ok: true, kind: 'approval' });
});

it('exports only approved bytes, handles cancellation and rechecks freshness after the dialog', async () => {
  const f = await fixture();
  const artifact = await f.publish(f.first.id);
  const dir = mkdtempSync(join(tmpdir(), 'rovdo-export-'));
  const target = join(dir, 'application.pdf');
  writeFileSync(target, 'previous');
  try {
    const saveDialog = vi.fn(async (): Promise<string | null> => target);
    const service = createDocumentRenderService(f.store, f.inputs, { assetDir, saveDialog });
    const approve = await service.command(
      { op: 'approve', revisionId: f.first.id, manifestSha256: artifact.manifest.manifestSha256 },
      sender,
    );
    if (!approve.ok || approve.kind !== 'approval' || !approve.approval)
      throw Error('approval failed');
    const command = {
      op: 'export',
      revisionId: f.first.id,
      approvalId: approve.approval.id,
      format: 'pdf',
    };
    expect(await service.command({ ...command, approvalId: randomUUID() }, sender)).toEqual({
      ok: false,
      code: 'DOCUMENT_REVIEW_REQUIRED',
    });
    expect(saveDialog).not.toHaveBeenCalled();
    saveDialog.mockResolvedValueOnce(null);
    expect(await service.command(command, sender)).toEqual({ ok: true, kind: 'canceled' });
    saveDialog.mockImplementationOnce(async () => {
      expect(await service.command(command, sender)).toEqual({ ok: false, code: 'BUSY' });
      f.state.fresh = false;
      return target;
    });
    expect(await service.command(command, sender)).toEqual({
      ok: false,
      code: 'DOCUMENT_INPUTS_STALE',
    });
    expect(readFileSync(target, 'utf8')).toBe('previous');
    f.state.fresh = true;
    expect(await service.command(command, sender)).toMatchObject({
      ok: true,
      kind: 'exported',
      sha256: artifact.manifest.pdf.sha256,
    });
    expect(sha(readFileSync(target))).toBe(artifact.manifest.pdf.sha256);
    expect(f.store.recordDocumentExport).toHaveBeenCalledTimes(1);
    expect(f.store.finishDocumentExport).toHaveBeenCalledWith(expect.any(String), 'saved');
    await f.publish(f.second.id);
    expect(await service.command({ ...command, revisionId: f.second.id }, sender)).toEqual({
      ok: false,
      code: 'DOCUMENT_REVIEW_REQUIRED',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
