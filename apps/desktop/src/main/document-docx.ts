/** The converter accepts only the exact, generated WordprocessingML subset.
 * No macros, external relationships, arbitrary archives or imported OOXML are supported. */
import { crc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
import { zipEntries } from '@rovdo/profile-import';
import { bundledDocumentTemplate, DOCUMENT_FONTS, DOCUMENT_RENDER_LIMITS } from '@rovdo/career';
import type { DocumentLineStyle } from '@rovdo/career';
import type { DocumentKind, DocumentPlan } from '@rovdo/shared';

export type Fonts = { regular: Buffer; bold: Buffer; license: Buffer };
export type Paragraph = { style: DocumentLineStyle; text: string };
export type WrappedParagraph = { style: DocumentLineStyle; lines: string[] };
export type LayoutLine = { style: DocumentLineStyle; text: string; gap: number };
export type DocumentLayout = { kind: DocumentKind; pages: LayoutLine[][] };
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const styles = { heading: 'Heading', body: 'Body', identity: 'Identity' } as const;
const fontKeys = {
  regular: 'B85C38EC-EA8A-47FB-B9C2-4E395A400747',
  bold: 'C976E4B1-B99E-4C88-B537-7FCC21692CA4',
};
const twips = (points: number) => points * 20;

export const normalizedDocumentText = (text: string) =>
  text.normalize('NFC').replace(/\s+/gu, ' ').trim();
export function documentParagraphs(plan: DocumentPlan): Paragraph[] {
  return plan.sections
    .flatMap((section) => [
      ...(section.title ? [{ style: 'heading' as const, text: section.title }] : []),
      ...section.text.map((text) => ({ style: 'body' as const, text })),
      ...section.claims.map((claim) => ({
        style: section.id === 'identity' ? ('identity' as const) : ('body' as const),
        text: claim.statement,
      })),
    ])
    .map((paragraph) => {
      // Reject invalid XML or hidden direction overrides, rather than changing assertions.
      const invalidControl = [...paragraph.text].some((character) => {
        const code = character.codePointAt(0)!;
        return (code < 32 && ![9, 10, 13].includes(code)) || (code >= 127 && code <= 159);
      });
      if (
        invalidControl ||
        /[\u202a-\u202e\u2066-\u2069\ufffe\uffff]/u.test(paragraph.text) ||
        /[\uD800-\uDFFF]/u.test(paragraph.text)
      )
        throw new Error('DOCUMENT_LAYOUT_FAILED');
      return { ...paragraph, text: normalizedDocumentText(paragraph.text) };
    });
}
export function paginateDocument(
  kind: DocumentKind,
  paragraphs: WrappedParagraph[],
): DocumentLayout {
  const template = bundledDocumentTemplate(kind);
  const usableHeight = template.height - 2 * template.margin - template.heightReserve;
  const pages: LayoutLine[][] = [[]];
  let height = 0;
  for (const [index, paragraph] of paragraphs.entries()) {
    const spec = template.styles[paragraph.style];
    if (!spec || !paragraph.lines.length) throw new Error('DOCUMENT_LAYOUT_FAILED');
    for (const [lineIndex, text] of paragraph.lines.entries()) {
      if (!text.trim()) throw new Error('DOCUMENT_LAYOUT_FAILED');
      let gap = lineIndex === 0 && height > 0 ? spec.gap : 0;
      const next = paragraphs[index + 1];
      const following =
        paragraph.style === 'heading' && lineIndex === paragraph.lines.length - 1 && next
          ? template.styles[next.style].line + template.styles[next.style].gap
          : 0;
      if (height + gap + spec.line + following > usableHeight) {
        pages.push([]);
        height = 0;
        gap = 0;
        if (pages.length > DOCUMENT_RENDER_LIMITS.pages) throw new Error('DOCUMENT_PAGE_LIMIT');
      }
      pages.at(-1)!.push({ style: paragraph.style, text, gap });
      height += gap + spec.line;
    }
  }
  if (!pages[0]!.length) throw new Error('DOCUMENT_LAYOUT_FAILED');
  return { kind, pages };
}
export function escapeDocumentXml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
function unescapeXml(text: string) {
  const entities = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
  return text.replace(
    /&(?:amp|lt|gt|quot|apos);/g,
    (entity) => entities[entity as keyof typeof entities],
  );
}

function zipStore(files: [string, Buffer][]): Buffer {
  const locals: Buffer[] = [],
    directory: Buffer[] = [];
  let offset = 0;
  for (const [name, bytes] of files) {
    const filename = Buffer.from(name);
    const crc = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12); // DOS date: 1980-01-01, reproducible.
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(bytes.length, 20);
    entry.writeUInt32LE(bytes.length, 24);
    entry.writeUInt16LE(filename.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, filename, bytes);
    directory.push(entry, filename);
    offset += local.length + filename.length + bytes.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
function obfuscatedFont(bytes: Buffer, key: string) {
  const result = Buffer.from(bytes);
  const mask = Buffer.from(key.replace(/-/g, ''), 'hex').reverse();
  for (let i = 0; i < 32; i++) result[i] = result[i]! ^ mask[i % 16]!;
  return result;
}
export function assertDocumentFonts(fonts: Fonts) {
  for (const kind of ['regular', 'bold'] as const)
    if (createHash('sha256').update(fonts[kind]).digest('hex') !== DOCUMENT_FONTS[kind])
      throw new Error('DOCUMENT_ENGINE_UNAVAILABLE');
  if (createHash('sha256').update(fonts.license).digest('hex') !== DOCUMENT_FONTS.licenseSha256)
    throw new Error('DOCUMENT_ENGINE_UNAVAILABLE');
}
function relationships(entries: [string, string, string][]) {
  return (
    xml +
    `<Relationships xmlns="${packageRel}">` +
    entries
      .map(
        ([id, type, target]) =>
          `<Relationship Id="${id}" Type="${rel}/${type}" Target="${target}"/>`,
      )
      .join('') +
    '</Relationships>'
  );
}
function documentXml(layout: DocumentLayout) {
  const template = bundledDocumentTemplate(layout.kind);
  const content = layout.pages
    .flatMap((page, pageIndex) =>
      page.map(
        (line, index) =>
          `<w:p><w:pPr><w:pStyle w:val="${styles[line.style]}"/>${pageIndex && index === 0 ? '<w:pageBreakBefore/>' : ''}<w:spacing w:before="${twips(line.gap)}" w:after="0" w:line="${twips(template.styles[line.style].line)}" w:lineRule="exact"/></w:pPr><w:r><w:t xml:space="preserve">${escapeDocumentXml(line.text)}</w:t></w:r></w:p>`,
      ),
    )
    .join('');
  const margin = twips(template.margin);
  return (
    xml +
    `<w:document xmlns:w="${word}"><w:body>${content}<w:sectPr><w:pgSz w:w="${twips(template.width)}" w:h="${twips(template.height)}"/><w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`
  );
}
export function encodeDocumentDocx(layout: DocumentLayout, fonts: Fonts) {
  assertDocumentFonts(fonts);
  const template = bundledDocumentTemplate(layout.kind);
  const styleXml =
    xml +
    `<w:styles xmlns:w="${word}">` +
    (Object.keys(styles) as DocumentLineStyle[])
      .map((style) => {
        const spec = template.styles[style];
        return `<w:style w:type="paragraph" w:styleId="${styles[style]}"><w:name w:val="${styles[style]}"/><w:rPr><w:rFonts w:ascii="Noto Sans" w:hAnsi="Noto Sans" w:eastAsia="Noto Sans" w:cs="Noto Sans"/>${spec.bold ? '<w:b/>' : ''}<w:color w:val="${spec.color}"/><w:sz w:val="${spec.size * 2}"/><w:szCs w:val="${spec.size * 2}"/></w:rPr></w:style>`;
      })
      .join('') +
    '</w:styles>';
  const types =
    xml +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="odttf" ContentType="application/vnd.openxmlformats-officedocument.obfuscatedFont"/><Default Extension="txt" ContentType="text/plain"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/></Types>';
  const fontTable =
    xml +
    `<w:fonts xmlns:w="${word}" xmlns:r="${rel}"><w:font w:name="Noto Sans"><w:embedRegular r:id="rId1" w:fontKey="{${fontKeys.regular}}"/><w:embedBold r:id="rId2" w:fontKey="{${fontKeys.bold}}"/></w:font></w:fonts>`;
  const files: [string, string | Buffer][] = [
    ['[Content_Types].xml', types],
    ['_rels/.rels', relationships([['rId1', 'officeDocument', 'word/document.xml']])],
    ['word/document.xml', documentXml(layout)],
    ['word/styles.xml', styleXml],
    [
      'word/_rels/document.xml.rels',
      relationships([
        ['rId1', 'styles', 'styles.xml'],
        ['rId2', 'fontTable', 'fontTable.xml'],
      ]),
    ],
    ['word/fontTable.xml', fontTable],
    [
      'word/_rels/fontTable.xml.rels',
      relationships([
        ['rId1', 'font', 'fonts/regular.odttf'],
        ['rId2', 'font', 'fonts/bold.odttf'],
      ]),
    ],
    ['word/fonts/regular.odttf', obfuscatedFont(fonts.regular, fontKeys.regular)],
    ['word/fonts/bold.odttf', obfuscatedFont(fonts.bold, fontKeys.bold)],
    ['word/fonts/OFL.txt', fonts.license],
  ];
  const docx = zipStore(files.map(([name, data]) => [name, Buffer.from(data)]));
  if (docx.length > DOCUMENT_RENDER_LIMITS.docxBytes) throw new Error('DOCUMENT_OUTPUT_LIMIT');
  return docx;
}
export function decodeDocumentDocx(
  bytes: Buffer,
  kind: DocumentKind,
  fonts: Fonts,
): DocumentLayout {
  if (bytes.length > DOCUMENT_RENDER_LIMITS.docxBytes) throw new Error('DOCUMENT_OUTPUT_LIMIT');
  const raw = zipEntries(bytes).get('word/document.xml')?.toString('utf8');
  if (!raw) throw new Error('DOCUMENT_LAYOUT_FAILED');
  const template = bundledDocumentTemplate(kind);
  const pattern =
    /<w:p><w:pPr><w:pStyle w:val="(Heading|Body|Identity)"\/>(<w:pageBreakBefore\/>)?<w:spacing w:before="(\d+)" w:after="0" w:line="(\d+)" w:lineRule="exact"\/><\/w:pPr><w:r><w:t xml:space="preserve">([^<]+)<\/w:t><\/w:r><\/w:p>/g;
  const pages: LayoutLine[][] = [[]];
  let height = 0;
  for (const match of raw.matchAll(pattern)) {
    const style = match[1]!.toLowerCase() as DocumentLineStyle;
    const gap = Number(match[3]) / 20;
    const spec = template.styles[style];
    if (match[2]) {
      if (!pages.at(-1)!.length) throw new Error('DOCUMENT_LAYOUT_FAILED');
      pages.push([]);
      height = 0;
    }
    if ((gap !== 0 && gap !== spec.gap) || Number(match[4]) !== twips(spec.line))
      throw new Error('DOCUMENT_LAYOUT_FAILED');
    height += gap + spec.line;
    if (
      height > template.height - 2 * template.margin - template.heightReserve ||
      pages.length > DOCUMENT_RENDER_LIMITS.pages
    )
      throw new Error('DOCUMENT_PAGE_LIMIT');
    pages.at(-1)!.push({ style, gap, text: unescapeXml(match[5]!) });
  }
  const layout = { kind, pages };
  // Re-encoding and comparing the entire package makes extra parts, altered fonts,
  // relationship injection and unsupported XML fail closed before conversion.
  if (!pages[0]!.length || !encodeDocumentDocx(layout, fonts).equals(bytes))
    throw new Error('DOCUMENT_LAYOUT_FAILED');
  return layout;
}
