import { GlobalDiscoveryEngine } from '@rovdo/job-discovery';
/**
 * Electron composition root: constructs stores, privileged services and the main window.
 * Registers owned-frame IPC handlers, serves local assets, and drains active work before closing SQLite.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { setImmediate as yieldTurn, setTimeout as yieldDelay } from 'node:timers/promises';
import {
  app,
  nativeTheme,
  BrowserWindow,
  ipcMain,
  protocol,
  session,
  dialog,
  shell,
} from 'electron';
import { improveImport } from './import-assistance';
import { createIntelligenceService } from './intelligence-service';
import { readProfileFile } from './profile-file';
import { INTELLIGENCE_CHANNEL } from '@rovdo/shared';
import { createLogger } from '@rovdo/agent-core';
import {
  APP_INFO_CHANNEL,
  BYOK_CHANNELS,
  BROWSER_CHANNEL,
  CAREER_CHANNEL,
  DISCOVERY_STATUS_CHANNEL,
} from '@rovdo/shared';
import { SettingsStore, RuntimeStore, CareerStore } from '@rovdo/storage';
import {
  AtsAdapter,
  SourceError,
  installStarterDirectory,
  STARTER_DIRECTORY,
} from '@rovdo/job-sources';
import type { AtsCompute } from '@rovdo/job-sources';
import { DiscoveryEngine, EMPLOYERS } from '@rovdo/job-discovery';
import { createCareerService } from './career-service';
import { createDocumentInputService } from './document-input-service';
import { createDocumentDraftService } from './document-draft-service';
import { createDocumentRenderService } from './document-render-service';
import {
  DOCUMENT_INPUT_CHANNEL,
  DOCUMENT_DRAFT_CHANNEL,
  DOCUMENT_RENDER_CHANNEL,
} from '@rovdo/shared';
import { CareerComputeClient } from './career-compute-client';
import { reviewShortlist } from './career-reviewer';
import { createBrowserService } from './browser-service';
import { ProviderRegistry, createAdapter } from '@rovdo/providers';
import { ByokService } from './byok-service';
import { CliService } from './cli-service';
import { createNativeVault } from './native-vault';
import { handleByok } from './byok-ipc';
import { ChatFiles } from './chat-files';
import { readChatDocument } from './profile-file';
import { getAppInfo } from './ipc';
import { APP_URL, CONTENT_SECURITY_POLICY, getAssetPath, WINDOW_WEB_PREFERENCES } from './security';

const log = createLogger((line) => process.stdout.write(line));
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
let mainWindow: BrowserWindow | null = null;
let service: ByokService | null = null;
let store: SettingsStore | null = null;
let runStore: RuntimeStore | null = null;
let browserService: ReturnType<typeof createBrowserService> | null = null;
let careerStore: CareerStore | null = null;
let discovery: DiscoveryEngine | null = null;
let careerService: ReturnType<typeof createCareerService> | null = null;
let documentInputs: ReturnType<typeof createDocumentInputService> | null = null;
let documentDrafts: ReturnType<typeof createDocumentDraftService> | null = null;
let documentRender: ReturnType<typeof createDocumentRenderService> | null = null;
let intelligenceService: ReturnType<typeof createIntelligenceService> | null = null;
let discoveryTimer: ReturnType<typeof setInterval> | null = null;
let globalTimer: ReturnType<typeof setInterval> | null = null;
const reviewController = new AbortController();
const directoryController = new AbortController();
let directoryInstall: Promise<void> | null = null;
let directoryReady = false;
let shutdownComplete = false;
let shutdownStarted = false;

app.setName('Rovdo');
const dataOverride = app.commandLine.getSwitchValue('rovdo-data-dir');
if (dataOverride) app.setPath('userData', resolve(dataOverride));
app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'rovdo',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

async function createWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1160,
    height: 800,
    minWidth: 760,
    minHeight: 580,
    title: 'Rovdo',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#101725' : '#f5f6f8',
    show: true,
    webPreferences: { ...WINDOW_WEB_PREFERENCES, preload: join(__dirname, '../preload/index.cjs') },
  });
  mainWindow = window;
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.on('did-start-navigation', (event) => {
    if (mainWindow === window && event.isMainFrame) {
      documentInputs?.invalidateReviews();
      documentDrafts?.invalidate();
      documentRender?.invalidate();
    }
  });
  window.webContents.on('render-process-gone', () => {
    if (mainWindow === window) {
      documentInputs?.invalidateReviews();
      documentDrafts?.invalidate();
      documentRender?.invalidate();
    }
  });
  window.on('closed', () => {
    // before-quit already drained services and may have closed their stores.
    // A second reset here would read a closed database during graceful shutdown.
    if (!shutdownStarted) {
      service?.reset();
      void browserService?.runtime.shutdown();
    }
    if (mainWindow === window) {
      documentInputs?.invalidateReviews();
      documentDrafts?.invalidate();
      documentRender?.invalidate();
      mainWindow = null;
    }
  });
  await window.loadURL(APP_URL);
  window.show();
}

async function initialize(): Promise<void> {
  await mkdir(app.getPath('userData'), { recursive: true });
  // Compose privileged dependencies here; feature modules receive only the capabilities they need.
  store = new SettingsStore(join(app.getPath('userData'), 'rovdo.sqlite'));
  const registry = new ProviderRegistry();
  for (const kind of ['openai', 'anthropic', 'compatible'] as const)
    registry.register(kind, createAdapter);
  const vault = createNativeVault(() => nativeTheme.shouldUseDarkColors);
  service = new ByokService(
    store,
    vault,
    (config, key) => registry.create(config, key),
    app.getVersion(),
    new CliService(store),
    new ChatFiles(async (kind) => {
      if (!mainWindow) throw new Error('ATTACHMENT_UNAVAILABLE');
      const result = await dialog.showOpenDialog(mainWindow, {
        title: kind === 'files' ? 'Attach files to chat' : 'Attach folders to chat',
        properties:
          kind === 'files' ? ['openFile', 'multiSelections'] : ['openDirectory', 'multiSelections'],
      });
      return result.canceled ? [] : result.filePaths;
    }, readChatDocument),
  );
  runStore = new RuntimeStore(join(app.getPath('userData'), 'rovdo.sqlite'));
  browserService = createBrowserService(runStore, store, vault);
  careerStore = new CareerStore(join(app.getPath('userData'), 'rovdo.sqlite'));
  documentInputs = createDocumentInputService(careerStore);
  documentDrafts = createDocumentDraftService(
    careerStore,
    documentInputs,
    process.env.ROVDO_DISABLE_DOCUMENT_ASSISTANCE === '1' ? undefined : { settings: store, vault },
    Date.now,
    process.env.ROVDO_DISABLE_DOCUMENT_DRAFTS !== '1',
  );
  documentRender = createDocumentRenderService(careerStore, documentInputs, {
    enabled: process.env.ROVDO_DISABLE_DOCUMENT_RENDER !== '1',
    reviewEnabled: process.env.ROVDO_DISABLE_DOCUMENT_EXPORT !== '1',
    saveDialog: async (format) => {
      if (!mainWindow) return null;
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save approved document',
        defaultPath: 'application.' + format,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
  });
  ipcMain.handle(DOCUMENT_RENDER_CHANNEL, (event, payload: unknown) =>
    documentRender!.command(payload, {
      url: event.senderFrame?.url ?? '',
      isMainFrame: event.senderFrame === event.sender.mainFrame,
      ownsWindow: !shutdownStarted && !!mainWindow && event.sender === mainWindow.webContents,
    }),
  );
  ipcMain.handle(DOCUMENT_DRAFT_CHANNEL, (event, payload: unknown) =>
    documentDrafts!.command(payload, {
      url: event.senderFrame?.url ?? '',
      isMainFrame: event.senderFrame === event.sender.mainFrame,
      ownsWindow: !shutdownStarted && !!mainWindow && event.sender === mainWindow.webContents,
    }),
  );
  ipcMain.handle(DOCUMENT_INPUT_CHANNEL, (event, payload: unknown) =>
    documentInputs!.command(payload, {
      url: event.senderFrame?.url ?? '',
      isMainFrame: event.senderFrame === event.sender.mainFrame,
      ownsWindow: !shutdownStarted && !!mainWindow && event.sender === mainWindow.webContents,
    }),
  );
  const appearance = careerStore.setting('appearance');
  nativeTheme.themeSource = appearance === 'dark' || appearance === 'light' ? appearance : 'system';
  intelligenceService = createIntelligenceService(
    careerStore,
    async (signal, purpose) => {
      if (!mainWindow) throw new Error('NO_WINDOW');
      const result = await dialog.showOpenDialog(mainWindow, {
        title:
          purpose === 'transcript'
            ? 'Import academic transcript'
            : 'Import candidate qualifications',
        properties: ['openFile'],
        filters: [
          {
            name: 'Profile documents or LinkedIn archives',
            extensions:
              purpose === 'transcript'
                ? ['pdf', 'docx', 'txt', 'md', 'markdown', 'csv']
                : ['pdf', 'docx', 'txt', 'md', 'markdown', 'json', 'zip', 'csv'],
          },
        ],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      return readProfileFile(result.filePaths[0], signal, purpose);
    },
    (mode) => {
      nativeTheme.themeSource = mode;
    },
    (preview, request, signal) => improveImport(preview, request, store!, vault, signal),
  );
  // A valid payload is insufficient: every command also carries the owning-window/main-frame identity.
  ipcMain.handle(INTELLIGENCE_CHANNEL, (event, payload: unknown) =>
    intelligenceService!.command(payload, {
      url: event.senderFrame?.url ?? '',
      isMainFrame: event.senderFrame === event.sender.mainFrame,
      ownsWindow: !!mainWindow && event.sender === mainWindow.webContents,
    }),
  );
  careerStore.seedDirectory(EMPLOYERS);
  directoryInstall = installStarterDirectory(STARTER_DIRECTORY, careerStore, {
    signal: directoryController.signal,
    batchSize: 16,
    // Leave more time for I/O and IPC timers when discovery is writing its own batches.
    yieldTurn: () => {
      const options = { signal: directoryController.signal };
      return careerStore!.global.currentRun('jobs')?.status === 'running'
        ? yieldDelay(1, undefined, options)
        : yieldTurn(undefined, options);
    },
  })
    .then(() => {
      directoryReady = true;
      void careerService?.tick().catch(() => {});
    })
    .catch(() => {
      if (!directoryController.signal.aborted)
        log({
          level: 'error',
          event: 'discovery.directory-install-failed',
          component: 'main',
          errorCode: 'INTERNAL_ERROR',
        });
    });
  const compute = new CareerComputeClient(join(__dirname, 'career-compute-worker.cjs'));
  const ats: AtsCompute = async (source, input, signal) => {
    const reply = await compute.run({ op: 'ats', source, input }, signal);
    if (reply.op === 'invalid-source') throw new SourceError(200, 0, 'SCHEMA_DRIFT');
    if (
      reply.op !== 'ats' ||
      reply.result.kind !== input.kind ||
      (reply.result.kind !== 'listing' &&
        reply.result.jobs.some(
          (job) =>
            job.source !== source.ats ||
            job.tenant !== source.tenant ||
            job.provenance.some((record) => record.sourceId !== source.id),
        ))
    )
      throw new Error('COMPUTE_RETRY');
    return reply.result;
  };
  const discoveryCompute: NonNullable<
    NonNullable<ConstructorParameters<typeof GlobalDiscoveryEngine>[1]>['compute']
  > = (signal) => ({
    ats,
    async decode(input) {
      const reply = await compute.run({ op: 'feed', input }, signal);
      if (reply.op !== 'feed' || reply.page.records.some((row) => row.sourceId !== input.sourceId))
        throw new Error('COMPUTE_RETRY');
      return reply.page;
    },
    async normalize(records, source, runId, observedAt) {
      const reply = await compute.run(
        { op: 'normalize', records, source, runId, observedAt },
        signal,
      );
      if (
        reply.op !== 'normalize' ||
        reply.jobs.length !== records.length ||
        reply.jobs.some(
          (job) =>
            job &&
            (job.discovery?.runId !== runId ||
              job.tenant !== source.tenant ||
              job.provenance.some((entry) => entry.sourceId !== source.id)),
        )
      )
        throw new Error('COMPUTE_RETRY');
      return reply.jobs;
    },
  });
  discovery = new DiscoveryEngine(
    careerStore,
    (source) => new AtsAdapter(source, undefined, { compute: ats }),
  );
  careerService = createCareerService(
    careerStore,
    discovery,
    (request) => reviewShortlist(request, careerStore!, store!, vault, reviewController.signal),
    new GlobalDiscoveryEngine(careerStore, {
      compute: discoveryCompute,
    }),
    async (format, data) => {
      if (!mainWindow) return false;
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Export job results',
        defaultPath: `rovdo-jobs.${format}`,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (result.canceled || !result.filePath) return false;
      // The native dialog grants this exact destination; renderer IPC accepts no paths or arbitrary content.
      await writeFile(result.filePath, data, { encoding: 'utf8' });
      return true;
    },
    async (url) => {
      await shell.openExternal(url);
    },
    compute,
    discoveryCompute,
  );
  globalTimer = setInterval(() => {
    if (!directoryReady) return;
    void careerService?.tick().catch(() => {});
  }, 2000);
  ipcMain.handle(DISCOVERY_STATUS_CHANNEL, (event, payload: unknown) =>
    careerService!.status(payload, {
      url: event.senderFrame?.url ?? '',
      isMainFrame: event.senderFrame === event.sender.mainFrame,
      ownsWindow: !!mainWindow && event.sender === mainWindow.webContents,
    }),
  );
  ipcMain.handle(CAREER_CHANNEL, (event, payload: unknown) =>
    careerService!.command(payload, {
      url: event.senderFrame?.url ?? '',
      isMainFrame: event.senderFrame === event.sender.mainFrame,
      ownsWindow: !!mainWindow && event.sender === mainWindow.webContents,
    }),
  );
  if (process.env.ROVDO_OFFLINE_FIXTURES !== '1') {
    discoveryTimer = setInterval(() => {
      void discovery?.pollAll().catch(() => {});
    }, 60000);
    void discovery.pollAll().catch(() => {});
  }
  ipcMain.handle(BROWSER_CHANNEL, (event, payload: unknown) =>
    browserService!.command(payload, {
      url: event.senderFrame?.url ?? '',
      isMainFrame: event.senderFrame === event.sender.mainFrame,
      ownsWindow: !!mainWindow && event.sender === mainWindow.webContents,
    }),
  );
  for (const channel of Object.values(BYOK_CHANNELS).filter(
    (name) => name !== BYOK_CHANNELS.event,
  )) {
    ipcMain.handle(channel, (event, payload: unknown) =>
      handleByok(
        service!,
        channel,
        payload,
        {
          url: event.senderFrame?.url ?? '',
          isMainFrame: event.senderFrame === event.sender.mainFrame,
          ownsWindow: !!mainWindow && event.sender === mainWindow.webContents,
        },
        (message) => {
          if (!event.sender.isDestroyed() && event.senderFrame?.url === APP_URL)
            event.sender.send(BYOK_CHANNELS.event, message);
        },
      ),
    );
  }
  // The renderer loads local application assets only. Main-process services own all permitted egress.
  const rendererRoot = join(__dirname, '../renderer');
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['<all_urls>'] },
    (details, callback) => {
      callback({ cancel: !details.url.startsWith('rovdo://app/') });
    },
  );
  protocol.handle('rovdo', async (request) => {
    const assetPath = getAssetPath(request.url, rendererRoot);
    if (request.method !== 'GET' || !assetPath) return new Response('Not found', { status: 404 });
    try {
      const content = await readFile(assetPath);
      return new Response(new Uint8Array(content), {
        headers: {
          'Content-Type': MIME_TYPES[extname(assetPath)] ?? 'application/octet-stream',
          'Content-Security-Policy': CONTENT_SECURITY_POLICY,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });

  ipcMain.handle(APP_INFO_CHANNEL, (event, payload: unknown) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('IPC_FORBIDDEN');
      return getAppInfo(
        payload,
        {
          url: event.senderFrame?.url ?? '',
          isMainFrame: event.senderFrame === event.sender.mainFrame,
        },
        app.getVersion(),
      );
    } catch {
      log({ level: 'warn', event: 'ipc.rejected', component: 'main', errorCode: 'IPC_FORBIDDEN' });
      throw new Error('IPC_FORBIDDEN');
    }
  });

  await createWindow();
  log({ level: 'info', event: 'app.started', component: 'main' });
}

function failStartup(): void {
  log({ level: 'error', event: 'app.stopped', component: 'main', errorCode: 'INTERNAL_ERROR' });
  app.exit(1);
}

void app.whenReady().then(initialize).catch(failStartup);
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && app.isReady())
    void createWindow().catch(failStartup);
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
// Abort and drain producers before closing the stores they may still be writing to.
app.on('before-quit', (event) => {
  if (shutdownComplete || !store) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  documentInputs?.invalidateReviews();
  if (discoveryTimer) clearInterval(discoveryTimer);
  if (globalTimer) clearInterval(globalTimer);
  reviewController.abort();
  directoryController.abort();
  void Promise.all([
    directoryInstall,
    service?.shutdown(),
    documentDrafts?.shutdown(),
    documentRender?.shutdown(),
    browserService?.runtime.shutdown(),
    discovery?.shutdown(),
    careerService?.shutdown(),
    intelligenceService?.shutdown(),
  ]).finally(() => {
    careerStore?.close();
    runStore?.close();
    store?.close();
    shutdownComplete = true;
    app.quit();
  });
});
app.on('will-quit', () => {
  service?.cancel();
  log({ level: 'info', event: 'app.stopped', component: 'main' });
});
