import type { DocumentKind } from '@rovdo/shared';

/** All geometry is in typographic points (1 pt = 1/72 inch). DOCX uses twips. */
export const DOCUMENT_FONTS = {
  family: 'Noto Sans',
  regular: 'b85c38ecea8a7cfb39c24e395a4007474fa5a4fc864f6ee33309eb4948d232d5',
  bold: 'c976e4b1b99edc88775377fcc21692ca4bfa46b6d6ca6522bfda505b28ff9d6a',
  license: 'OFL-1.1',
  licenseSha256: '0dab92d0544f7b233403f14b84a663bdbfa746982eda629e7f4f9ffe1b036feb',
} as const;
export const DOCUMENT_RENDER_VERSION = 'generated-docx-chromium-v1';
export const DOCUMENT_PDFJS_VERSION = '6.5.438';
export const DOCUMENT_RENDER_LIMITS = {
  pages: 20,
  docxBytes: 4 * 1024 * 1024,
  pdfBytes: 8 * 1024 * 1024,
  previewBytes: 1024 * 1024,
  previewTotalBytes: 10 * 1024 * 1024,
  timeoutMs: 45000,
} as const;
export type DocumentLineStyle = 'heading' | 'body' | 'identity';

export function bundledDocumentTemplate(kind: DocumentKind) {
  const resume = kind === 'resume';
  return {
    id: 'bundled:' + kind,
    version: '2',
    sections: resume
      ? ['identity', 'experience', 'education', 'skills', 'projects', 'certifications']
      : ['salutation', 'opening', 'qualifications', 'closing'],
    layoutVersion: DOCUMENT_RENDER_VERSION,
    previewVersion: DOCUMENT_PDFJS_VERSION,
    font: DOCUMENT_FONTS,
    width: 612,
    height: 792,
    margin: resume ? 48 : 60,
    styles: {
      heading: { size: 12, line: 18, gap: 9, bold: true, color: '22354B' },
      body: {
        size: resume ? 10 : 11,
        line: resume ? 15 : 17,
        gap: resume ? 2 : 5,
        bold: false,
        color: '17212B',
      },
      identity: { size: 11, line: 17, gap: 2, bold: false, color: '17212B' },
    },
    // Use a small width/height reserve to avoid rounding-related clipping in DOCX readers.
    widthReserve: 8,
    heightReserve: 6,
  };
}
