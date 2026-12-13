/** Paged factual directory; inclusion and adapter labels never claim live collection. */
import { useEffect, useState } from 'react';
import type { CareerViewSchema } from '@rovdo/shared';
import type { z } from 'zod';
import { Pager } from './JobsCollection';
import { dateLabel } from './jobs-state';
type Page = NonNullable<z.infer<typeof CareerViewSchema>['starterDirectoryPage']>;
export function StarterEmployerDirectory({ initial }: { initial: Page | undefined }) {
  const [page, setPage] = useState(initial),
    [query, setQuery] = useState(''),
    [offset, setOffset] = useState(0),
    [open, setOpen] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let stale = false;
    const timer = setTimeout(() => {
      void window
        .rovdo!.careerCommand({ op: 'starterDirectoryPage', query: { query, offset } })
        .then((r) => {
          if (!stale && r.ok) {
            setPage(r.view.starterDirectoryPage);
            setError('');
          } else if (!stale) setError('Unable to load starter employers');
        })
        .catch(() => {
          if (!stale) setError('Unable to load starter employers');
        });
    }, 200);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [open, query, offset, initial?.total]);
  return (
    <section className="surface-card" aria-labelledby="starter-directory-title">
      <h2 id="starter-directory-title">Starter employers</h2>
      <p className="help-text">
        Bundled employer leads and coverage gaps. See the Verified Source Directory for live board
        status.
      </p>
      <details className="company-list" onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>Browse starter employers</summary>
        <p className="help-text">
          From the August 2026 LastRound AI directory, retained employer metadata, and the November
          2026 Workable cohort.
        </p>
        <label>
          Search starter employers
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOffset(0);
            }}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        {page?.rows.map((e) => (
          <details className="company-directory-card" key={e.id}>
            <summary>{e.name}</summary>
            {!!e.categories.length && <p>{e.categories.join(', ')}</p>}
            {!!e.referenceSets.length && (
              <p>{e.referenceSets.map((r) => `${r.id} (${r.edition})`).join(', ')}</p>
            )}
            {e.boards.map((b) => (
              <p key={b.url} className="company-source-url">
                {b.url} | Intended adapter: {b.adapter} |{' '}
                {['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable'].includes(b.adapter)
                  ? 'Live status in board inventory'
                  : 'Coverage gap: no automatic collector for this board'}
              </p>
            ))}
            <p className="help-text">
              Source checked: {dateLabel(Date.parse(e.provenance[0]!.checkedAt))}
            </p>
          </details>
        ))}
        <Pager offset={offset} size={25} total={page?.total ?? 0} onChange={setOffset} />
      </details>
    </section>
  );
}
