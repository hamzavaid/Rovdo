/**
 * Electron/Chromium acceptance-test configuration.
 * Run serially against built bundles; automatic artifacts are disabled to avoid collecting incidental private data.
 */
import { defineConfig } from '@playwright/test';

// Fixture apps must never start unmocked archive traffic in the background.
process.env.ROVDO_OFFLINE_FIXTURES = '1';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: 'list',
  // Font rasterization differs across desktop systems even for the same embedded
  // glyphs. Preserve an independently inspected fixture baseline per platform.
  snapshotPathTemplate:
    '{testDir}/../fixtures/document-render-baselines/{testFilePath}/{platform}/{arg}{ext}',
  updateSnapshots: process.env.CI ? 'none' : 'missing',
  use: { trace: 'off', screenshot: 'off', video: 'off' },
});
