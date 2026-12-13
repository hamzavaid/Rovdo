/** Exercises real Electron IPC/storage with a mocked public transport; no network or model calls. */
import { resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

test('globally discovers an unsaved employer, separates scopes, exports and persists a paused search', async () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const args = [
    resolve('apps/desktop'),
    `--rovdo-data-dir=${test.info().outputPath('global-data')}`,
  ];
  let app = await electron.launch({ args, env });
  try {
    await app.evaluate(async () => {
      const { createRequire } = process.getBuiltinModule('node:module');
      const require = createRequire(process.cwd() + '/fixture.cjs');
      const { EventEmitter } = process.getBuiltinModule('node:events');
      const fixture = { releaseBoard: undefined as (() => void) | undefined };
      Object.assign(globalThis, { companyDiscoveryFixture: fixture });
      (require('node:dns/promises') as { lookup: unknown }).lookup = async () => [
        { address: '93.184.216.34', family: 4 },
      ];
      (require('node:https') as { request: unknown }).request = (
        url: URL,
        _options: unknown,
        callback: (res: unknown) => void,
      ) => {
        let data: unknown;
        let statusCode = 200;
        if (url.hostname === 'web.archive.org' && url.pathname !== '/robots.txt') {
          if (url.searchParams.get('url') !== 'job-boards.greenhouse.io/a') {
            data = {};
            statusCode = 429;
          } else data = [['original'], ['https://jobs.lever.co/unsaved-fixture/123']];
        } else if (url.pathname === '/robots.txt') data = 'User-agent: *\nAllow: /';
        else if (url.hostname === 'jobs.lever.co')
          data =
            '<script type="application/ld+json">{"@type":"JobPosting","title":"Outside Directory Engineer","description":"TypeScript required","url":"https://jobs.lever.co/unsaved-fixture/123","hiringOrganization":{"name":"Unsaved Fixture"}}</script>';
        else if (url.hostname === 'api.lever.co')
          data = [
            {
              id: '123',
              text: 'Outside Directory Engineer',
              hostedUrl: 'https://jobs.lever.co/unsaved-fixture/123',
              descriptionPlain: 'TypeScript required',
              categories: { location: 'Remote' },
            },
          ];
        else throw new Error('Unexpected fixture destination');
        return Object.assign(new EventEmitter(), {
          end() {
            const send = () => {
              const res = Object.assign(new EventEmitter(), {
                statusCode,
                headers: statusCode === 429 ? { 'retry-after': '600' } : {},
              });
              callback(res);
              res.emit('data', Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)));
              res.emit('end');
            };
            if (url.hostname === 'api.lever.co' && !fixture.releaseBoard) {
              fixture.releaseBoard = send;
              return;
            }
            setTimeout(send, 20);
          },
          destroy() {},
        });
      };
    });
    let page = await app.firstWindow();
    await page.evaluate(() =>
      window.rovdo!.careerCommand({
        op: 'saveCollectionScope',
        scope: { version: 1, countries: ['US'], origin: 'user' },
      }),
    );
    await page.getByRole('button', { name: 'Jobs', exact: true }).click();
    await page.getByRole('button', { name: 'Scope & Collection', exact: true }).click();
    await expect(page.getByLabel('Search scope', { exact: true })).toHaveValue('global');
    await expect(
      page.getByRole('option', { name: 'Search All Saved Companies', exact: true }),
    ).toHaveCount(1);
    await page.getByRole('button', { name: 'Scope & Collection', exact: true }).click();
    await page.getByRole('button', { name: '+ Select sources', exact: true }).click();
    await expect(page.locator('.discovery-source')).toHaveCount(12);
    await page.getByRole('button', { name: 'Select all', exact: true }).click();
    await expect(page.locator('.discovery-source')).toHaveCount(12);
    await expect(page.getByRole('checkbox', { name: 'Workable', exact: true })).toBeChecked();
    expect(
      await page
        .locator('.discovery-source')
        .first()
        .evaluate((e) => e.getBoundingClientRect().height),
    ).toBeLessThan(65);
    await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    const jobsNav = page.getByRole('navigation', { name: 'Jobs views' });
    await jobsNav.getByRole('button', { name: 'Companies', exact: true }).click();
    await page.getByRole('button', { name: 'Discover more boards', exact: true }).click();
    await page.getByText('Browse and test boards', { exact: true }).click();
    await expect(
      page.getByRole('list', { name: 'Employers currently being checked' }),
    ).toContainText(/Unsaved Fixture|unsaved-fixture/);
    await expect
      .poll(() =>
        app.evaluate(() => typeof Reflect.get(globalThis, 'companyDiscoveryFixture').releaseBoard),
      )
      .toBe('function');
    await app.evaluate(() => Reflect.get(globalThis, 'companyDiscoveryFixture').releaseBoard());
    const activity = page.getByRole('region', { name: 'Company discovery progress', exact: true });
    await expect(activity.getByText(/\d+ newly verified boards? this run/)).toBeVisible({
      timeout: 2000,
    });
    await expect(activity.getByRole('list', { name: 'Latest verified employers' })).toContainText(
      'Unsaved Fixture',
      { timeout: 2000 },
    );
    await jobsNav.getByRole('button', { name: 'Scope & Collection', exact: true }).click();
    await page.getByRole('button', { name: '+ Select sources', exact: true }).click();
    await page.getByLabel('Find discovery sources', { exact: true }).fill('Lever');
    await page.getByRole('checkbox', { name: 'Lever', exact: true }).check();
    await page
      .getByRole('navigation', { name: 'Jobs views' })
      .getByRole('button', { name: 'Find Jobs', exact: true })
      .click();
    await page.locator('form').getByRole('button', { name: 'Find Jobs', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Outside Directory Engineer', exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await expect(
      page.getByRole('region', { name: 'Discovery progress', exact: true }),
    ).toContainText('1 unique jobs in this run');
    await page.evaluate(() =>
      window.rovdo!.careerCommand({ op: 'companyDiscovery', action: 'pause' }),
    );
    await page.getByRole('button', { name: 'Scope & Collection', exact: true }).click();
    await page.getByLabel('Search scope', { exact: true }).selectOption('saved-companies');
    await page
      .getByRole('navigation', { name: 'Jobs views' })
      .getByRole('button', { name: 'Find Jobs', exact: true })
      .click();
    await expect(page.locator('.job-card')).toHaveCount(0);
    await page.getByRole('button', { name: 'Scope & Collection', exact: true }).click();
    await page.getByLabel('Search scope', { exact: true }).selectOption('global');
    await page
      .getByRole('navigation', { name: 'Jobs views' })
      .getByRole('button', { name: 'Find Jobs', exact: true })
      .click();
    await expect(page.locator('.job-card')).toHaveCount(1);
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, test.info().outputPath('export.csv'));
    await page.getByText('Export current page', { exact: true }).click();
    await page.getByRole('button', { name: 'Export page CSV', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'File saved for this page' }),
    ).toBeVisible();
    const settings = await page.evaluate(() => window.rovdo!.getSettings());
    expect(settings.ok && settings.settings.profiles.length).toBe(0);
    await page.screenshot({ path: test.info().outputPath('global-jobs.png') });
    await app.close();
    app = await electron.launch({ args, env });
    page = await app.firstWindow();
    await page.getByRole('button', { name: 'Jobs', exact: true }).click();
    const restored = await page.evaluate(() =>
      window.rovdo!.careerCommand({
        op: 'view',
        search: {
          query: '',
          company: '',
          workMode: 'all',
          savedOnly: false,
          includeExcluded: false,
        },
        summary: true,
      }),
    );
    expect(restored.ok && restored.view.companyDiscovery!.run!.status).toBe('paused');
    await expect(page.locator('.job-card')).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test('publishes independent jobs and status while an archive request is stalled', async () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const app = await electron.launch({
    args: [
      resolve('apps/desktop'),
      `--rovdo-data-dir=${test.info().outputPath('archive-recovery-data')}`,
    ],
    env,
  });
  try {
    await app.evaluate(() => {
      const { createRequire } = process.getBuiltinModule('node:module');
      const require = createRequire(process.cwd() + '/fixture.cjs');
      const { EventEmitter } = process.getBuiltinModule('node:events');
      const archive = { started: false, aborted: false };
      Object.assign(globalThis, { stalledArchive: archive });
      (require('node:dns/promises') as { lookup: unknown }).lookup = async () => [
        { address: '93.184.216.34', family: 4 },
      ];
      (require('node:https') as { request: unknown }).request = (
        url: URL,
        options: { signal: AbortSignal },
        callback: (r: unknown) => void,
      ) => {
        const request = Object.assign(new EventEmitter(), {
          end() {
            if (
              ['web.archive.org', 'index.commoncrawl.org', 'data.commoncrawl.org'].includes(
                url.hostname,
              ) &&
              url.pathname !== '/robots.txt' &&
              !archive.started
            ) {
              archive.started = true;
              options.signal.addEventListener(
                'abort',
                () => {
                  archive.aborted = true;
                  request.destroy(new Error('Synthetic archive request aborted'));
                },
                { once: true },
              );
              return;
            }
            setTimeout(() => {
              const independent = url.hostname === 'remotive.com';
              const robots = url.pathname === '/robots.txt';
              const res = Object.assign(new EventEmitter(), {
                statusCode: independent || robots ? 200 : 503,
                headers: {},
              });
              callback(res);
              res.emit(
                'data',
                Buffer.from(
                  robots
                    ? 'User-agent: *\nAllow: /'
                    : JSON.stringify(
                        independent
                          ? {
                              jobs: [
                                {
                                  id: 1,
                                  title: 'Independent Feed Engineer',
                                  company_name: 'Recovery Fixture',
                                  url: 'https://careers.recovery.example/jobs/1',
                                  description: 'TypeScript required.',
                                  candidate_required_location: 'Remote',
                                  job_type: 'full_time',
                                },
                              ],
                            }
                          : { error: 'Unavailable' },
                      ),
                ),
              );
              res.emit('end');
            }, 10);
          },
          destroy(error?: Error) {
            if (error) request.emit('error', error);
          },
        });
        return request;
      };
    });
    const page = await app.firstWindow();
    await page.evaluate(() =>
      window.rovdo!.careerCommand({
        op: 'saveCollectionScope',
        scope: { version: 1, countries: ['US'], origin: 'user' },
      }),
    );
    await page.getByRole('button', { name: 'Jobs', exact: true }).click();
    await page.evaluate(() =>
      window.rovdo!.careerCommand({ op: 'companyDiscovery', action: 'start' }),
    );
    const readArchive = () =>
      app.evaluate(
        () => Reflect.get(globalThis, 'stalledArchive') as { started: boolean; aborted: boolean },
      );
    // Wait for the archive fixture to become active before measuring the independent feed.
    await expect.poll(readArchive, { timeout: 10000 }).toEqual({ started: true, aborted: false });
    await page.evaluate(() =>
      window.rovdo!.careerCommand({
        op: 'startDiscovery',
        consent: true,
        options: { sourceIds: ['remotive'], overrides: {} },
      }),
    );
    await expect(
      page.getByRole('heading', { name: 'Independent Feed Engineer', exact: true }),
    ).toBeVisible({ timeout: 15000 });
    await expect(
      page.getByRole('region', { name: 'Discovery progress', exact: true }),
    ).toContainText('1 unique jobs in this run');
    const statusStart = performance.now();
    const status = await page.evaluate(() => window.rovdo!.discoveryStatus());
    expect(performance.now() - statusStart).toBeLessThanOrEqual(2000);
    expect(status.jobs.progress?.jobsAdded).toBe(1);
    expect(await readArchive()).toEqual({ started: true, aborted: false });
    await page.evaluate(() =>
      window.rovdo!.careerCommand({ op: 'companyDiscovery', action: 'pause' }),
    );
    await expect.poll(readArchive).toEqual({ started: true, aborted: true });
    const settings = await page.evaluate(() => window.rovdo!.getSettings());
    expect(settings.ok && settings.settings.profiles.length).toBe(0);
  } finally {
    await app.close();
  }
});
