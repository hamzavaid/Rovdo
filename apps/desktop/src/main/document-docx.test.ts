import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { decodeDocumentDocx, encodeDocumentDocx, paginateDocument } from './document-docx';
import { zipEntries } from '@rovdo/profile-import';

const fonts = {
  regular: readFileSync('apps/desktop/assets/document-fonts/NotoSans-Regular.ttf'),
  bold: readFileSync('apps/desktop/assets/document-fonts/NotoSans-Bold.ttf'),
  license: readFileSync('apps/desktop/assets/document-fonts/OFL.txt'),
};

it('writes and decodes a bounded DOCX with exactly the planned content and explicit pages', () => {
  const text = 'Résumé & <literal> — Ωμέγα Привет';
  const layout = paginateDocument('resume', [
    { style: 'heading', lines: ['Experience'] },
    { style: 'body', lines: Array.from({ length: 75 }, () => text) },
  ]);
  expect(layout.pages.length).toBeGreaterThan(1);
  const docx = encodeDocumentDocx(layout, fonts);
  expect(docx.subarray(0, 4).toString('hex')).toBe('504b0304');
  expect(zipEntries(docx).get('word/document.xml')!.toString()).toContain(
    'Résumé &amp; &lt;literal&gt;',
  );
  expect(decodeDocumentDocx(docx, 'resume', fonts)).toEqual(layout);
  const tampered = Buffer.from(docx);
  tampered[tampered.indexOf(Buffer.from('Résumé'))] = 0x58;
  expect(() => decodeDocumentDocx(tampered, 'resume', fonts)).toThrow();
  expect(() => decodeDocumentDocx(Buffer.from('not a docx'), 'resume', fonts)).toThrow();
});

it('rejects an over-limit document rather than creating partial pages', () => {
  expect(() =>
    paginateDocument('cover-letter', [
      { style: 'body', lines: Array.from({ length: 3000 }, () => 'fixture') },
    ]),
  ).toThrow('DOCUMENT_PAGE_LIMIT');
});
