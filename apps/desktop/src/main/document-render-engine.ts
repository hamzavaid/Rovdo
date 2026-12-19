/** Offline engine for the exact bundled DOCX subset. The only browser resources
 * are fulfilled from memory by the converter; no page can reach the network. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import {
  bundledDocumentTemplate,
  DOCUMENT_RENDER_LIMITS,
  DOCUMENT_RENDER_VERSION,
} from '@rovdo/career';
import { contentHash, DocumentRevisionSchema } from '@rovdo/shared';
import type { DocumentRevision } from '@rovdo/shared';
import {
  assertDocumentFonts,
  decodeDocumentDocx,
  documentParagraphs,
  encodeDocumentDocx,
  escapeDocumentXml,
  paginateDocument,
} from './document-docx';
import type { DocumentLayout, Fonts, Paragraph, WrappedParagraph } from './document-docx';

export type RenderedPage = {
  png: Buffer;
  width: number;
  height: number;
  ink: { x: number; y: number; width: number; height: number };
  textSha256: string;
  pngSha256: string;
  pdfSha256: string;
};
export type RenderedDocument = {
  docx: Buffer;
  pdf: Buffer;
  pages: RenderedPage[];
  layoutSha256: string;
  docxSha256: string;
  pdfSha256: string;
  renderer: { version: string; chromium: string; pdfjs: string };
};
const origin = 'https://rovdo-document.invalid';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const fontCss =
  '@font-face{font-family:RovdoNoto;src:url(/regular.ttf) format("truetype");font-weight:400}@font-face{font-family:RovdoNoto;src:url(/bold.ttf) format("truetype");font-weight:700}';
const csp =
  "default-src 'none'; style-src 'unsafe-inline'; font-src 'self' blob: data:; script-src 'self'; worker-src 'self' blob:; connect-src 'self'; img-src data: blob:; base-uri 'none'; form-action 'none'";
const html = (body: string, css = '') =>
  '<!doctype html><html><head><meta charset="utf-8"><style>' +
  fontCss +
  css +
  '</style></head><body>' +
  body +
  '</body></html>';
const check = (signal: AbortSignal) => {
  if (signal.aborted) throw new Error('DOCUMENT_RENDER_CANCELED');
};

async function wrap(
  page: Page,
  revision: DocumentRevision,
  paragraphs: Paragraph[],
): Promise<WrappedParagraph[]> {
  const template = bundledDocumentTemplate(revision.plan.kind);
  const result = await page.evaluate(
    async ({ input, styles, maxWidth }) => {
      await Promise.all([
        document.fonts.load('10pt RovdoNoto'),
        document.fonts.load('bold 12pt RovdoNoto'),
      ]);
      const ctx = document.createElement('canvas').getContext('2d')!;
      return input.map((paragraph) => {
        const style = styles[paragraph.style];
        ctx.font = (style.bold ? 'bold ' : '') + style.size + 'pt RovdoNoto';
        ctx.fontKerning = 'none';
        const lines: string[] = [];
        let line = '';
        for (const word of paragraph.text.split(' ')) {
          if (ctx.measureText(word).width > maxWidth) return null;
          const candidate = line ? line + ' ' + word : word;
          if (ctx.measureText(candidate).width > maxWidth) {
            lines.push(line);
            line = word;
          } else line = candidate;
        }
        if (line) lines.push(line);
        return { style: paragraph.style, lines };
      });
    },
    {
      input: paragraphs,
      styles: template.styles,
      maxWidth: ((template.width - 2 * template.margin - template.widthReserve) * 4) / 3,
    },
  );
  if (result.some((paragraph) => !paragraph?.lines.length))
    throw new Error('DOCUMENT_LAYOUT_FAILED');
  return result as WrappedParagraph[];
}
function printHtml(layout: DocumentLayout) {
  const template = bundledDocumentTemplate(layout.kind);
  const css =
    `@page{size:${template.width}pt ${template.height}pt;margin:0}html,body{margin:0;padding:0}
    body{font-family:RovdoNoto;font-variant-ligatures:none;font-feature-settings:"liga" 0,"clig" 0;font-kerning:none}
    .sheet{box-sizing:border-box;width:${template.width}pt;height:${template.height}pt;padding:${template.margin}pt;break-after:page}
    .sheet:last-child{break-after:auto}.line{white-space:pre;break-inside:avoid;margin:0;padding:0}
    .line span{display:inline-block}` +
    Object.entries(template.styles)
      .map(
        ([name, style]) =>
          `.${name}{font-size:${style.size}pt;line-height:${style.line}pt;font-weight:${style.bold ? 700 : 400};color:#${style.color}}`,
      )
      .join('');
  return html(
    layout.pages
      .map(
        (page) =>
          '<section class="sheet">' +
          page
            .map(
              (line) =>
                `<div class="line ${line.style}" style="padding-top:${line.gap}pt"><span>${escapeDocumentXml(line.text)}</span></div>`,
            )
            .join('') +
          '</section>',
      )
      .join(''),
    css,
  );
}
async function verifyPrintLayout(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const fits = await page.locator('.line').evaluateAll((lines) =>
    lines.every((line) => {
      const parent = line.getBoundingClientRect();
      const span = line.querySelector('span')!.getBoundingClientRect();
      return span.width > 0 && span.left >= parent.left - 0.5 && span.right <= parent.right + 0.5;
    }),
  );
  if (!fits) throw new Error('DOCUMENT_LAYOUT_FAILED');
  // CDP reports the actual fonts used by Chromium, including fallback glyphs.
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    const { nodeIds } = await session.send('DOM.querySelectorAll', {
      nodeId: root.nodeId,
      selector: '.line span',
    });
    for (const nodeId of nodeIds) {
      const result = await session.send('CSS.getPlatformFontsForNode', { nodeId });
      if (
        !result.fonts.length ||
        result.fonts.some((font) => !font.isCustomFont || !font.familyName.startsWith('Noto Sans'))
      )
        throw new Error('DOCUMENT_FONT_UNSUPPORTED');
    }
  } finally {
    await session.detach();
  }
}
async function previewPdf(page: Page, pdf: Buffer, layout: DocumentLayout) {
  const template = bundledDocumentTemplate(layout.kind);
  const result = await page.evaluate(
    async ({ data, expected, width, height, margin, limits, moduleUrl }) => {
      const pdfjs = (await import(/* @vite-ignore */ moduleUrl)) as typeof import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('/pdf.worker.mjs', location.href).href;
      const loading = pdfjs.getDocument({
        data: Uint8Array.from(atob(data), (char) => char.charCodeAt(0)),
        useWasm: false,
        useSystemFonts: false,
      });
      const normalize = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim();
      try {
        const document = await loading.promise;
        if (document.numPages > limits.pages) throw new Error('DOCUMENT_PAGE_LIMIT');
        if (document.numPages !== expected.length) throw new Error('DOCUMENT_LAYOUT_FAILED');
        const pages = [];
        let total = 0;
        for (let i = 1; i <= document.numPages; i++) {
          const pdfPage = await document.getPage(i);
          const viewport = pdfPage.getViewport({ scale: 1 });
          if (Math.abs(viewport.width - width) > 0.1 || Math.abs(viewport.height - height) > 0.1)
            throw new Error('DOCUMENT_LAYOUT_FAILED');
          const content = await pdfPage.getTextContent();
          const lines: { y: number; text: string; right: number }[] = [];
          for (const item of content.items) {
            if (!('str' in item) || !item.str.trim()) continue;
            const x = item.transform[4]!,
              y = item.transform[5]!;
            if (
              x < margin - 1 ||
              x + item.width > width - margin + 1 ||
              y < margin - 1 ||
              y + item.height > height - margin + 1
            )
              throw new Error('DOCUMENT_LAYOUT_FAILED');
            const prior = lines.at(-1);
            if (prior && Math.abs(prior.y - y) < 0.5) {
              prior.text += (x - prior.right > 1.5 ? ' ' : '') + item.str;
              prior.right = x + item.width;
            } else lines.push({ y, text: item.str, right: x + item.width });
          }
          const actual = lines.map((line) => normalize(line.text));
          if (JSON.stringify(actual) !== JSON.stringify(expected[i - 1]!.map(normalize)))
            throw new Error('DOCUMENT_LAYOUT_FAILED');
          const canvas = window.document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext('2d')!;
          await pdfPage.render({ canvas, canvasContext: context, viewport }).promise;
          const pixels = context.getImageData(0, 0, width, height).data;
          let x0 = width,
            y0 = height,
            x1 = -1,
            y1 = -1;
          for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++) {
              const p = (y * width + x) * 4;
              if (
                pixels[p + 3]! > 0 &&
                Math.min(pixels[p]!, pixels[p + 1]!, pixels[p + 2]!) < 200
              ) {
                x0 = Math.min(x0, x);
                y0 = Math.min(y0, y);
                x1 = Math.max(x1, x);
                y1 = Math.max(y1, y);
              }
            }
          if (
            x1 < x0 ||
            y1 < y0 ||
            x0 < margin - 2 ||
            y0 < margin - 2 ||
            x1 >= width - margin + 2 ||
            y1 >= height - margin + 2
          )
            throw new Error('DOCUMENT_LAYOUT_FAILED');
          const png = canvas.toDataURL('image/png').split(',')[1]!;
          const size = atob(png).length;
          total += size;
          if (size > limits.previewBytes || total > limits.previewTotalBytes)
            throw new Error('DOCUMENT_OUTPUT_LIMIT');
          pages.push({
            png,
            width,
            height,
            ink: { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 },
            text: actual,
          });
          canvas.width = canvas.height = 0;
          pdfPage.cleanup();
        }
        return { pages, version: pdfjs.version };
      } finally {
        await loading.destroy();
      }
    },
    {
      data: pdf.toString('base64'),
      expected: layout.pages.map((lines) => lines.map((line) => line.text)),
      width: template.width,
      height: template.height,
      margin: template.margin,
      limits: DOCUMENT_RENDER_LIMITS,
      moduleUrl: origin + '/pdf.mjs',
    },
  );
  return {
    version: result.version,
    pages: await Promise.all(
      result.pages.map(async ({ png, text, ...page }) => {
        const bytes = Buffer.from(png, 'base64');
        return {
          ...page,
          png: bytes,
          pngSha256: digest(bytes),
          pdfSha256: digest(pdf),
          textSha256: await contentHash(text),
        };
      }),
    ),
  };
}

export async function renderDocument(
  revisionInput: unknown,
  assetDir: string,
  signal: AbortSignal,
): Promise<RenderedDocument> {
  const revision = DocumentRevisionSchema.parse(revisionInput);
  const template = bundledDocumentTemplate(revision.plan.kind);
  if (
    revision.plan.template.id !== template.id ||
    revision.plan.template.version !== template.version ||
    revision.plan.template.contentSha256 !== (await contentHash(template))
  )
    throw new Error('DOCUMENT_TEMPLATE_UNAVAILABLE');
  check(signal);
  const [regular, bold, license, pdfjs, pdfWorker] = await Promise.all(
    ['NotoSans-Regular.ttf', 'NotoSans-Bold.ttf', 'OFL.txt', 'pdf.mjs', 'pdf.worker.mjs'].map(
      (name) =>
        readFile(join(assetDir, name)).catch(() => {
          throw new Error('DOCUMENT_ENGINE_UNAVAILABLE');
        }),
    ),
  );
  const fonts: Fonts = { regular: regular!, bold: bold!, license: license! };
  assertDocumentFonts(fonts);
  const assets = new Map<string, [string, Buffer]>([
    ['/regular.ttf', ['font/ttf', fonts.regular]],
    ['/bold.ttf', ['font/ttf', fonts.bold]],
    ['/pdf.mjs', ['text/javascript', pdfjs!]],
    ['/pdf.worker.mjs', ['text/javascript', pdfWorker!]],
    ['/measure', ['text/html', Buffer.from(html(''))]],
    ['/preview', ['text/html', Buffer.from(html(''))]],
  ]);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|HOME|USERPROFILE|DISPLAY|XAUTHORITY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|PLAYWRIGHT_BROWSERS_PATH)$/i.test(
          entry[0],
        ) && entry[1] !== undefined,
    ),
  );
  let browser: Browser | undefined;
  const abort = () => {
    void browser?.close().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    browser = await chromium
      .launch({
        headless: true,
        chromiumSandbox: true,
        env,
        timeout: 12000,
        args: [
          '--disable-background-networking',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ],
      })
      .catch(() => {
        throw new Error('DOCUMENT_ENGINE_UNAVAILABLE');
      });
    check(signal);
    const context = await browser.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      offline: true,
    });
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const item =
        url.origin === origin && !url.search && route.request().method() === 'GET'
          ? assets.get(url.pathname)
          : undefined;
      if (!item) return route.abort('blockedbyclient');
      await route.fulfill({
        contentType: item[0],
        body: item[1],
        headers: { 'Content-Security-Policy': csp },
      });
    });
    const page = await context.newPage();
    await page.goto(origin + '/measure');
    const paragraphs = documentParagraphs(revision.plan);
    const wrapped = await wrap(page, revision, paragraphs);
    const layout = paginateDocument(revision.plan.kind, wrapped);
    const docx = encodeDocumentDocx(layout, fonts);
    const decoded = decodeDocumentDocx(docx, revision.plan.kind, fonts);
    check(signal);
    assets.set('/print', ['text/html', Buffer.from(printHtml(decoded))]);
    await page.goto(origin + '/print');
    await verifyPrintLayout(page);
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    if (!pdf.length || pdf.length > DOCUMENT_RENDER_LIMITS.pdfBytes)
      throw new Error('DOCUMENT_OUTPUT_LIMIT');
    check(signal);
    await page.goto(origin + '/preview');
    const preview = await previewPdf(page, pdf, decoded);
    check(signal);
    return {
      docx,
      pdf,
      pages: preview.pages,
      layoutSha256: await contentHash(decoded),
      docxSha256: digest(docx),
      pdfSha256: digest(pdf),
      renderer: {
        version: DOCUMENT_RENDER_VERSION,
        chromium: browser.version(),
        pdfjs: preview.version,
      },
    };
  } catch (error) {
    if (signal.aborted) throw new Error('DOCUMENT_RENDER_CANCELED', { cause: error });
    // Playwright errors may contain candidate text; preserve only enumerated codes.
    const code =
      error instanceof Error
        ? error.message.match(
            /\bDOCUMENT_(?:LAYOUT_FAILED|FONT_UNSUPPORTED|PAGE_LIMIT|OUTPUT_LIMIT|ENGINE_UNAVAILABLE|TEMPLATE_UNAVAILABLE)\b/,
          )?.[0]
        : undefined;
    throw new Error(code ?? 'DOCUMENT_RENDER_FAILED', { cause: error });
  } finally {
    signal.removeEventListener('abort', abort);
    await browser?.close().catch((error: unknown) => {
      if (!signal.aborted) throw new Error('DOCUMENT_CLEANUP_FAILED', { cause: error });
    });
  }
}
