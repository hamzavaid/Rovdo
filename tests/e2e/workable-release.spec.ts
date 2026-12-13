import { resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { CareerCommand } from '@rovdo/shared';

test('automatically collects shipped Workable employers and retains scoped jobs across restart', async () => {
  // A fresh directory traverses nearly 10,000 boards in bounded batches on the normal scheduler.
  test.setTimeout(600000);
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const args = [
    resolve('apps/desktop'),
    `--rovdo-data-dir=${test.info().outputPath('release-data')}`,
  ];
  let app = await electron.launch({ args, env });
  try {
    await app.evaluate(() => {
      const { createRequire } = process.getBuiltinModule('node:module');
      const require = createRequire(process.cwd() + '/fixture.cjs');
      const { EventEmitter } = process.getBuiltinModule('node:events');
      (require('node:dns/promises') as { lookup: unknown }).lookup = async () => [
        { address: '93.184.216.34', family: 4 },
      ];
      (require('node:https') as { request: unknown }).request = (
        url: URL,
        options: { method: string; headers: Record<string, string> },
        callback: (res: unknown) => void,
      ) => {
        if (
          url.origin !== 'https://apply.workable.com' ||
          options.method !== 'GET' ||
          Object.keys(options.headers).some((h) => /authorization|cookie/i.test(h))
        )
          throw new Error('Unexpected request');
        const jobs =
          url.pathname === '/api/v1/widget/accounts/huggingface'
            ? [
                {
                  shortcode: 'BOTH',
                  title: 'Fixture Shipped Workable Engineer',
                  country: 'United States',
                  telecommuting: true,
                  description: '<p>TypeScript experience required.</p>',
                  url: 'https://apply.workable.com/j/BOTH',
                },
                {
                  shortcode: 'BOTH',
                  title: 'Fixture Shipped Workable Engineer',
                  country: 'Germany',
                  telecommuting: true,
                  description: '<p>TypeScript experience required.</p>',
                  url: 'https://apply.workable.com/j/BOTH',
                },
                {
                  shortcode: 'DEONLY',
                  title: 'Excluded Shipped German Engineer',
                  country: 'Germany',
                  description: '<p>TypeScript experience required.</p>',
                  url: 'https://apply.workable.com/j/DEONLY',
                },
              ]
            : [];
        const body =
          url.pathname === '/robots.txt' ? 'User-agent: *\nDisallow:' : JSON.stringify({ jobs });
        return Object.assign(new EventEmitter(), {
          end() {
            setImmediate(() => {
              const response = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
              callback(response);
              response.emit('data', Buffer.from(body));
              response.emit('end');
            });
          },
          destroy() {},
        });
      };
    });
    let page = await app.firstWindow();
    for (const command of [
      {
        op: 'collectionSettings',
        scope: 'global',
        options: { sourceIds: ['workable'], overrides: {} },
      },
      { op: 'companyDiscovery', action: 'automatic', enabled: false },
      { op: 'saveCollectionScope', scope: { version: 1, countries: ['US'], origin: 'user' } },
    ] satisfies CareerCommand[]) {
      const result = await page.evaluate((input) => window.rovdo!.careerCommand(input), command);
      expect(result.ok).toBe(true);
    }
    // Enable the real automatic scheduler only after all network fixtures and scope are installed.
    await app.evaluate(() => {
      process.env.ROVDO_OFFLINE_FIXTURES = '0';
    });
    await page.getByRole('button', { name: 'Jobs', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Fixture Shipped Workable Engineer', exact: true }),
    ).toBeVisible({ timeout: 480000 });
    await expect(
      page.getByRole('heading', { name: 'Excluded Shipped German Engineer', exact: true }),
    ).toHaveCount(0);
    await expect(page.locator('.job-card')).toHaveCount(1);
    await page.getByRole('button', { name: 'Companies', exact: true }).click();
    await page.getByText('Browse starter employers', { exact: true }).click();
    await page.getByLabel('Search starter employers').fill('Hugging Face');
    const starter = page.getByRole('region', { name: 'Starter employers', exact: true });
    await starter.getByText('Hugging Face', { exact: true }).click();
    await expect(starter.getByText(/Intended adapter: workable/)).toBeVisible();
    await app.close();
    app = await electron.launch({ args, env });
    page = await app.firstWindow();
    await page.getByRole('button', { name: 'Jobs', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Fixture Shipped Workable Engineer', exact: true }),
    ).toBeVisible();
    await expect(page.locator('.job-card')).toHaveCount(1);
  } finally {
    await app.close();
  }
});
