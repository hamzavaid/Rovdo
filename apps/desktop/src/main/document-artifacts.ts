import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DOCUMENT_PDFJS_VERSION,
  DOCUMENT_RENDER_LIMITS,
  DOCUMENT_RENDER_VERSION,
} from '@rovdo/career';
import { canonicalJson, contentHash, DocumentArtifactManifestSchema } from '@rovdo/shared';
import type { DocumentArtifactSet, DocumentRevision } from '@rovdo/shared';
import { decodeDocumentDocx, documentParagraphs, normalizedDocumentText } from './document-docx';
import type { RenderedDocument } from './document-render-engine';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const metadata = (bytes: Uint8Array) => ({ sha256: sha256(bytes), bytes: bytes.byteLength });
function corrupt(): never {
  throw new Error('DOCUMENT_ARTIFACT_CORRUPT');
}
function pngDimensions(bytes: Uint8Array, width: number, height: number) {
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return (
    png.length >= 33 &&
    png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    png.toString('ascii', 12, 16) === 'IHDR' &&
    png.readUInt32BE(16) === width &&
    png.readUInt32BE(20) === height &&
    png.subarray(-8, -4).toString('ascii') === 'IEND'
  );
}
function verifyBytes(set: DocumentArtifactSet) {
  const { manifest, docx, pdf, previews } = set;
  if (
    !(docx instanceof Uint8Array) ||
    !(pdf instanceof Uint8Array) ||
    !Array.isArray(previews) ||
    previews.length !== manifest.pages.length ||
    docx.byteLength !== manifest.docx.bytes ||
    pdf.byteLength !== manifest.pdf.bytes ||
    sha256(docx) !== manifest.docx.sha256 ||
    sha256(pdf) !== manifest.pdf.sha256
  )
    corrupt();
  const pdfBuffer = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
  if (
    Buffer.from(docx.subarray(0, 4)).toString('hex') !== '504b0304' ||
    !pdfBuffer.subarray(0, 8).toString('ascii').startsWith('%PDF-') ||
    !pdfBuffer.subarray(-64).toString('ascii').trimEnd().endsWith('%%EOF')
  )
    corrupt();
  for (const [index, preview] of previews.entries()) {
    const page = manifest.pages[index]!;
    if (
      !(preview instanceof Uint8Array) ||
      preview.byteLength !== page.bytes ||
      sha256(preview) !== page.sha256 ||
      !pngDimensions(preview, page.width, page.height)
    )
      corrupt();
  }
}
export async function validateDocumentArtifacts(
  set: DocumentArtifactSet,
  revision: DocumentRevision,
) {
  const parsed = DocumentArtifactManifestSchema.safeParse(set.manifest);
  if (!parsed.success) corrupt();
  const manifest = parsed.data;
  const { manifestSha256, ...body } = manifest;
  if (
    manifest.revisionId !== revision.id ||
    manifest.revisionSha256 !== revision.revisionSha256 ||
    manifest.contentSha256 !== revision.plan.contentSha256 ||
    canonicalJson(manifest.template) !== canonicalJson(revision.plan.template) ||
    (await contentHash(body)) !== manifestSha256
  )
    corrupt();
  verifyBytes(set);
  return set;
}
export async function prepareDocumentArtifacts(
  revision: DocumentRevision,
  rendered: RenderedDocument,
  assetDir: string,
  now: number,
): Promise<DocumentArtifactSet> {
  if (
    !(rendered?.docx instanceof Uint8Array) ||
    !(rendered.pdf instanceof Uint8Array) ||
    !Array.isArray(rendered.pages) ||
    !rendered.pages.length ||
    rendered.pages.length > DOCUMENT_RENDER_LIMITS.pages ||
    rendered.docx.byteLength > DOCUMENT_RENDER_LIMITS.docxBytes ||
    rendered.pdf.byteLength > DOCUMENT_RENDER_LIMITS.pdfBytes ||
    rendered.pages.some(
      (page) =>
        !(page.png instanceof Uint8Array) ||
        page.png.byteLength > DOCUMENT_RENDER_LIMITS.previewBytes,
    ) ||
    rendered.pages.reduce((sum, page) => sum + page.png.byteLength, 0) >
      DOCUMENT_RENDER_LIMITS.previewTotalBytes ||
    rendered.renderer?.version !== DOCUMENT_RENDER_VERSION ||
    rendered.renderer.pdfjs !== DOCUMENT_PDFJS_VERSION ||
    sha256(rendered.docx) !== rendered.docxSha256 ||
    sha256(rendered.pdf) !== rendered.pdfSha256 ||
    rendered.pages.some(
      (page) => page.pdfSha256 !== rendered.pdfSha256 || page.pngSha256 !== sha256(page.png),
    )
  )
    corrupt();
  // Validate the exact generated DOCX in main before publication, independently
  // matching all field/fixed text and the explicit layout returned by the worker.
  const fonts = {
    regular: await readFile(join(assetDir, 'NotoSans-Regular.ttf')),
    bold: await readFile(join(assetDir, 'NotoSans-Bold.ttf')),
    license: await readFile(join(assetDir, 'OFL.txt')),
  };
  let layout;
  try {
    layout = decodeDocumentDocx(Buffer.from(rendered.docx), revision.plan.kind, fonts);
  } catch {
    corrupt();
  }
  const expected = normalizedDocumentText(
    documentParagraphs(revision.plan)
      .map((paragraph) => paragraph.text)
      .join(' '),
  );
  const actual = normalizedDocumentText(
    layout.pages.flatMap((page) => page.map((line) => line.text)).join(' '),
  );
  if (
    expected !== actual ||
    layout.pages.length !== rendered.pages.length ||
    (await contentHash(layout)) !== rendered.layoutSha256
  )
    corrupt();
  for (const [index, page] of rendered.pages.entries()) {
    if (
      page.textSha256 !==
      (await contentHash(layout.pages[index]!.map((line) => normalizedDocumentText(line.text))))
    )
      corrupt();
  }
  const body = {
    version: 'document-artifacts-v1' as const,
    revisionId: revision.id,
    revisionSha256: revision.revisionSha256,
    contentSha256: revision.plan.contentSha256,
    template: revision.plan.template,
    renderer: rendered.renderer,
    layoutSha256: rendered.layoutSha256,
    docx: metadata(rendered.docx),
    pdf: metadata(rendered.pdf),
    pages: rendered.pages.map(({ png, width, height, ink, textSha256 }, index) => ({
      width,
      height,
      ink,
      textSha256,
      page: index + 1,
      ...metadata(png),
    })),
    renderedAt: new Date(now).toISOString(),
  };
  const parsed = DocumentArtifactManifestSchema.safeParse({
    ...body,
    manifestSha256: await contentHash(body),
  });
  if (!parsed.success) corrupt();
  const manifest = parsed.data;
  return validateDocumentArtifacts(
    {
      manifest,
      docx: rendered.docx,
      pdf: rendered.pdf,
      previews: rendered.pages.map((page) => page.png),
    },
    revision,
  );
}
