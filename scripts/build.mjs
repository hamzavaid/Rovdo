/**
 * Builds separate renderer, Electron main, isolated preload and worker bundles.
 * Externalize native/runtime dependencies and preserve worker output when building into the main directory.
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { cp, mkdir, copyFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'vite';

const desktopRoot = fileURLToPath(new URL('../apps/desktop/', import.meta.url));

await build({
  configFile: false,
  root: desktopRoot,
  base: './',
  build: { outDir: 'dist/renderer', emptyOutDir: true, target: 'chrome142' },
});

// Build process-specific entry points separately so renderer dependency restrictions remain inspectable.
for (const entry of ['main', 'preload']) {
  await build({
    configFile: false,
    root: desktopRoot,
    resolve: { conditions: entry === 'main' ? ['node', 'module'] : ['browser', 'module'] },
    build: {
      outDir: `dist/${entry}`,
      emptyOutDir: true,
      target: 'node22',
      lib: {
        entry: resolve(desktopRoot, `src/${entry}/index.ts`),
        formats: ['cjs'],
        fileName: () => 'index.cjs',
      },
      rollupOptions: {
        external: ['electron', '@napi-rs/keyring', 'playwright', 'pdf2json', /^node:/],
      },
      minify: false,
    },
  });
}
for (const worker of ['profile-worker', 'career-compute-worker', 'document-render-worker'])
  await build({
    configFile: false,
    root: desktopRoot,
    resolve: { conditions: ['node', 'module'] },
    build: {
      outDir: 'dist/main',
      emptyOutDir: false,
      target: 'node22',
      minify: false,
      lib: {
        entry: resolve(desktopRoot, `src/main/${worker}.ts`),
        formats: ['cjs'],
        fileName: () => `${worker}.cjs`,
      },
      rollupOptions: { external: ['pdf2json', 'playwright', /^node:/] },
    },
  });

// Only the local PDF.js browser modules and versioned OFL fonts are needed by
// the converter. They are not renderer-served assets or network dependencies.
const engineDir = resolve(desktopRoot, 'dist/main/document-engine');
await mkdir(engineDir, { recursive: true });
await cp(resolve(desktopRoot, 'assets/document-fonts'), engineDir, { recursive: true });
const require = createRequire(import.meta.url);
for (const file of ['pdf.mjs', 'pdf.worker.mjs'])
  await copyFile(require.resolve(`pdfjs-dist/build/${file}`), resolve(engineDir, file));
await copyFile(require.resolve('pdfjs-dist/LICENSE'), resolve(engineDir, 'PDFJS-LICENSE'));
