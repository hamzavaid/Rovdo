import { z } from 'zod';
import { ApprovedApplicationContextSchema } from './application-context';

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const bytes = (limit: number) =>
  z.strictObject({ sha256, bytes: z.number().int().positive().max(limit) });
export const DocumentPreviewSchema = z.strictObject({
  page: z.number().int().min(1).max(20),
  width: z.literal(612),
  height: z.literal(792),
  sha256,
  bytes: z
    .number()
    .int()
    .positive()
    .max(1024 * 1024),
  textSha256: sha256,
  ink: z
    .strictObject({
      x: z.number().int().min(0).max(611),
      y: z.number().int().min(0).max(791),
      width: z.number().int().positive().max(612),
      height: z.number().int().positive().max(792),
    })
    .refine((ink) => ink.x + ink.width <= 612 && ink.y + ink.height <= 792),
});
export const DocumentArtifactManifestSchema = z
  .strictObject({
    version: z.literal('document-artifacts-v1'),
    revisionId: z.uuid(),
    revisionSha256: sha256,
    contentSha256: sha256,
    template: ApprovedApplicationContextSchema.shape.template,
    renderer: z.strictObject({
      version: z.string().min(1).max(80),
      chromium: z.string().min(1).max(80),
      pdfjs: z.string().min(1).max(80),
    }),
    layoutSha256: sha256,
    docx: bytes(4 * 1024 * 1024),
    pdf: bytes(8 * 1024 * 1024),
    pages: z.array(DocumentPreviewSchema).min(1).max(20),
    renderedAt: z.iso.datetime(),
    manifestSha256: sha256,
  })
  .superRefine((manifest, ctx) => {
    if (
      manifest.pages.some((page, index) => page.page !== index + 1) ||
      manifest.pages.reduce((sum, page) => sum + page.bytes, 0) > 10 * 1024 * 1024
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid preview sequence or aggregate size' });
  });
export type DocumentArtifactManifest = z.infer<typeof DocumentArtifactManifestSchema>;
// Privileged bytes are stored together; only manifest and one bounded PNG cross preload.
export type DocumentArtifactSet = {
  manifest: DocumentArtifactManifest;
  docx: Uint8Array;
  pdf: Uint8Array;
  previews: Uint8Array[];
};
export const DocumentApprovalSchema = z.strictObject({
  id: z.uuid(),
  revisionId: z.uuid(),
  revisionSha256: sha256,
  manifestSha256: sha256,
  docxSha256: sha256,
  pdfSha256: sha256,
  approvedAt: z.iso.datetime(),
});
export type DocumentApproval = z.infer<typeof DocumentApprovalSchema>;
export const DocumentExportFormatSchema = z.enum(['docx', 'pdf']);
export const DocumentRenderCommandSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('status') }),
  z.strictObject({
    op: z.literal('history'),
    jobId: ApprovedApplicationContextSchema.shape.job.shape.id,
  }),
  z.strictObject({ op: z.literal('context'), revisionId: z.uuid() }),
  z.strictObject({ op: z.literal('render'), revisionId: z.uuid() }),
  z.strictObject({ op: z.literal('get'), revisionId: z.uuid() }),
  z.strictObject({
    op: z.literal('preview'),
    revisionId: z.uuid(),
    page: z.number().int().min(1).max(20),
  }),
  z.strictObject({ op: z.literal('approve'), revisionId: z.uuid(), manifestSha256: sha256 }),
  z.strictObject({ op: z.literal('approval'), revisionId: z.uuid() }),
  z.strictObject({
    op: z.literal('export'),
    revisionId: z.uuid(),
    approvalId: z.uuid(),
    format: DocumentExportFormatSchema,
  }),
  z.strictObject({ op: z.literal('cancel') }),
]);
export type DocumentRenderCommand = z.infer<typeof DocumentRenderCommandSchema>;
export const DocumentRenderErrorSchema = z.enum([
  'IPC_FORBIDDEN',
  'VALIDATION_ERROR',
  'BUSY',
  'DOCUMENT_INPUTS_STALE',
  'DOCUMENT_REVIEW_REQUIRED',
  'DOCUMENT_REVISION_NOT_FOUND',
  'DOCUMENT_ARTIFACT_NOT_FOUND',
  'DOCUMENT_ARTIFACT_CORRUPT',
  'DOCUMENT_RENDER_DISABLED',
  'DOCUMENT_EXPORT_DISABLED',
  'DOCUMENT_EXPORT_FAILED',
  'DOCUMENT_EXPORT_AUDIT_PENDING',
  'DOCUMENT_RENDER_CANCELED',
  'DOCUMENT_RENDER_TIMEOUT',
  'DOCUMENT_ENGINE_UNAVAILABLE',
  'DOCUMENT_TEMPLATE_UNAVAILABLE',
  'DOCUMENT_LAYOUT_FAILED',
  'DOCUMENT_FONT_UNSUPPORTED',
  'DOCUMENT_OUTPUT_LIMIT',
  'DOCUMENT_PAGE_LIMIT',
  'DOCUMENT_CLEANUP_FAILED',
  'DOCUMENT_RENDER_FAILED',
  'INTERNAL_ERROR',
]);
export const DocumentRenderResultSchema = z.union([
  z.strictObject({ ok: z.literal(false), code: DocumentRenderErrorSchema }),
  z.strictObject({ ok: z.literal(true), kind: z.literal('status'), enabled: z.boolean() }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('history'),
    revisions: z
      .array(
        z.strictObject({
          id: z.uuid(),
          kind: z.enum(['resume', 'cover-letter']),
          createdAt: z.iso.datetime(),
        }),
      )
      .max(500),
  }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('context'),
    context: ApprovedApplicationContextSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('artifact'),
    manifest: DocumentArtifactManifestSchema,
    stale: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('preview'),
    revisionId: z.uuid(),
    pdfSha256: sha256,
    preview: DocumentPreviewSchema,
    pngBase64: z
      .string()
      .min(1)
      .max(Math.ceil((1024 * 1024) / 3) * 4),
  }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('approval'),
    approval: DocumentApprovalSchema.nullable(),
    stale: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    kind: z.literal('exported'),
    format: DocumentExportFormatSchema,
    sha256,
  }),
  z.strictObject({ ok: z.literal(true), kind: z.literal('canceled') }),
]);
export type DocumentRenderResult = z.infer<typeof DocumentRenderResultSchema>;
export const DOCUMENT_RENDER_CHANNEL = 'documents:render';
export interface DocumentRenderApi {
  documentRender(command: DocumentRenderCommand): Promise<DocumentRenderResult>;
}
