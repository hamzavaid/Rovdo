import { expect, it, vi } from 'vitest';
import { CareerStore } from './career';

it('preserves legacy saved feeds and applies enabled filters without changing unfiltered reads', () => {
  const store = new CareerStore(':memory:');
  try {
    const global = store.globalSource('global', 'Global', 'https://careers.example');
    const legacy = {
      ...store.globalSource('legacy', 'Legacy', 'https://careers.example'),
      collection: undefined,
    };
    const saved = {
      ...store.globalSource('saved', 'Saved', 'https://careers.example'),
      collection: 'saved' as const,
      enabled: true,
    };
    store.saveSource(legacy);
    store.saveSource(saved);
    expect(store.sources()).toHaveLength(3);
    expect(
      store
        .sources({ collection: 'saved' })
        .map((s) => s.config.id)
        .sort(),
    ).toEqual([legacy.id, saved.id].sort());
    expect(store.sources({ collection: 'global' }).map((s) => s.config.id)).toEqual([global.id]);
    expect(store.sources({ enabled: true }).map((s) => s.config.id)).toEqual([saved.id]);
    expect(store.sources({ collection: 'saved', enabled: false }).map((s) => s.config.id)).toEqual([
      legacy.id,
    ]);
    expect(store.source(saved.id)).toEqual(store.sources({ enabled: true })[0]);
    expect(store.source('missing')).toBeNull();
    store.deleteSource(saved.id);
    expect(store.source(saved.id)).toBeNull();
    expect(store.sources()).toHaveLength(2);
  } finally {
    store.close();
  }
});

it('updates a source without validating every unrelated collected board', () => {
  const store = new CareerStore(':memory:');
  try {
    const source = store.globalSource('target', 'Target', 'https://careers.example');
    for (let i = 0; i < 40; i++)
      store.globalSource(`other-${i}`, 'Other', 'https://careers.example');
    const formatter = vi.spyOn(Intl, 'DateTimeFormat');
    store.saveSource({ ...source, enabled: true });
    expect(formatter.mock.calls.length).toBeLessThan(5);
    formatter.mockRestore();
    expect(store.sources().find((s) => s.config.id === source.id)?.config.enabled).toBe(true);
    expect(() => store.saveSource({ ...source, tenant: 'changed' })).toThrow(
      'SOURCE_IDENTITY_IMMUTABLE',
    );
    expect(() =>
      store.saveSource({ ...source, id: '00000000-0000-4000-8000-000000000000' }),
    ).toThrow('DUPLICATE_SOURCE');
  } finally {
    vi.restoreAllMocks();
    store.close();
  }
});
