import { resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
test('Search All Saved Companies collects fixture feeds without employer identifiers or AI', async () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const app = await electron.launch({
    args: [resolve('apps/desktop'), `--rovdo-data-dir=${test.info().outputPath('automatic-data')}`],
    env,
  });
  try {
    // Test-only main-process instrumentation. No transport flags or weakened DNS
    // permissions are shipped in production, and no real HTTP request is made.
    await app.evaluate(async () => {
      const { createRequire } = process.getBuiltinModule('node:module');
      const require = createRequire(process.cwd() + '/fixture.cjs');
      const { EventEmitter } = process.getBuiltinModule('node:events');
      (require('node:dns/promises') as { lookup: unknown }).lookup = async () => [
        { address: '93.184.216.34', family: 4 },
      ];
      (require('node:https') as { request: unknown }).request = (
        url: URL,
        _options: unknown,
        callback: (res: unknown) => void,
      ) => {
        const title = 'Fixture TypeScript Engineer';
        const content = 'Required skills: TypeScript';
        const data = url.hostname.includes('greenhouse')
          ? {
              jobs: [
                {
                  id: 1,
                  title,
                  content,
                  location: { name: 'Remote' },
                  absolute_url: 'https://employer.test/figma/1',
                },
              ],
            }
          : url.hostname.includes('lever')
            ? [
                {
                  id: '1',
                  text: title,
                  descriptionPlain: content,
                  hostedUrl: 'https://employer.test/palantir/1',
                  categories: { location: 'Remote' },
                },
              ]
            : url.hostname.includes('ashbyhq')
              ? {
                  jobs: [
                    {
                      id: '1',
                      title,
                      descriptionPlain: content,
                      jobUrl: 'https://employer.test/linear/1',
                      location: 'Remote',
                      isRemote: null,
                      workplaceType: null,
                    },
                  ],
                }
              : url.hostname.includes('smartrecruiters')
                ? { content: [], totalFound: 0 }
                : null;
        if (!data) throw new Error('Unexpected fixture destination');
        const request = Object.assign(new EventEmitter(), {
          end() {
            setTimeout(() => {
              const response = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
              callback(response);
              response.emit('data', Buffer.from(JSON.stringify(data)));
              response.emit('end');
            }, 600);
          },
          destroy() {},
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
    await page.getByRole('button', { name: 'Scope & Collection', exact: true }).click();
    await page.getByLabel('Search scope', { exact: true }).selectOption('saved-companies');
    await page
      .getByRole('navigation', { name: 'Jobs views' })
      .getByRole('button', { name: 'Find Jobs', exact: true })
      .click();
    await page.locator('form').getByRole('button', { name: 'Find Jobs', exact: true }).click();
    await expect(
      page.getByText('Refreshing saved-company feeds. Cached jobs remain visible.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.locator('form').getByRole('button', { name: 'Find Jobs', exact: true }),
    ).toBeDisabled();
    await expect(page.locator('.job-card')).toHaveCount(3, { timeout: 15000 });
    await page.getByRole('button', { name: 'Companies', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Verified Source Directory', exact: true }),
    ).toBeVisible();
    const inventory = page.getByRole('region', { name: 'Verified Source Directory', exact: true });
    const browse = inventory.getByText('Browse and test boards', { exact: true });
    await expect(inventory.locator('.company-directory-card:visible')).toHaveCount(0);
    await browse.focus();
    await page.keyboard.press('Enter');
    // The supplied starter release fills a page; collection status is independent of inclusion.
    await expect(inventory.locator('.company-directory-card:visible')).toHaveCount(25);
    const entry = inventory.locator('.company-directory-card:visible').first();
    const employer = entry.locator('summary').first();
    const toggle = entry.getByRole('button', { name: 'Disable', exact: true });
    await expect(toggle).toBeHidden();
    await employer.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toBeVisible();
    await expect(entry.getByRole('button', { name: 'Test', exact: true })).toBeVisible();
    expect(await entry.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await entry.screenshot({ path: test.info().outputPath('source-directory-entry.png') });
    const settings = await page.evaluate(() => window.rovdo!.getSettings());
    expect(settings.ok && settings.settings.profiles.length).toBe(0);
    // Three feeds can publish results before the independent empty feed finishes polling.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const result = await window.rovdo!.careerCommand({
            op: 'view',
            summary: true,
            search: {
              query: '',
              company: '',
              workMode: 'all',
              savedOnly: false,
              includeExcluded: false,
            },
          });
          return result.ok ? result.view.sources.map((s) => s.state.status).sort() : result.code;
        }),
      )
      .toEqual(['EMPTY_SOURCE', 'OK', 'OK', 'OK']);
  } finally {
    await app.close();
  }
});
