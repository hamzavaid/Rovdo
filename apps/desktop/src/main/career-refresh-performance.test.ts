/** Refreshing any Jobs page must not validate the unrelated global source registry. */
import { expect, it, vi } from 'vitest';
import { CareerStore } from '@rovdo/storage';
import { DiscoveryEngine } from '@rovdo/job-discovery';
import { createCareerService } from './career-service';

it('keeps Jobs refresh validation independent of previously collected boards', async () => {
  const store = new CareerStore(':memory:');
  const engine = new DiscoveryEngine(store);
  const service = createCareerService(store, engine, async () => {});
  try {
    for (let i = 0; i < 40; i++)
      store.globalSource(`fixture-${i}`, 'Fixture', 'https://careers.example');
    const formatter = vi.spyOn(Intl, 'DateTimeFormat');
    for (const summary of [true, false]) {
      formatter.mockClear();
      const result = await service.command(
        {
          op: 'view',
          summary,
          search: {
            query: '',
            company: '',
            workMode: 'all',
            savedOnly: false,
            includeExcluded: false,
          },
        },
        { url: 'rovdo://app/index.html', isMainFrame: true, ownsWindow: true },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.code);
      expect(result.view.sources).toEqual([]);
      // Timezone validation creates a formatter. Unrelated global rows must not be parsed.
      expect(formatter.mock.calls.length).toBeLessThan(5);
    }
  } finally {
    vi.restoreAllMocks();
    await service.shutdown();
    await engine.shutdown();
    store.close();
  }
});
