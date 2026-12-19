/** Task-first job results, adapted from the supplied prototype using actual persisted matches and IPC actions. */
import type { ReactNode, MouseEvent } from 'react';
import { rankingLabel } from './jobs-state';
import { useState } from 'react';
import { eligibilityOutcome } from '@rovdo/career';
import type { CareerCommand, CareerViewSchema, Job, JobMatch, RankingProfile } from '@rovdo/shared';
import type { z } from 'zod';
type View = z.infer<typeof CareerViewSchema>;
export function JobCard({
  job,
  match: m,
  matching,
  saved,
  marker,
  rankings,
  reviews,
  compareId,
  command,
  onReview,
  onDocuments,
  busy,
}: {
  job: Job;
  match?: JobMatch | undefined;
  matching: boolean;
  saved: boolean;
  marker: View['markers'][number] | undefined;
  rankings: readonly RankingProfile[];
  reviews: View['reviews'];
  compareId: string;
  command: (c: CareerCommand, onSuccess?: () => void) => Promise<void>;
  onReview: () => void;
  onDocuments?: () => void;
  busy: boolean;
}) {
  const url = job.canonicalUrl;
  const eligibility = m ? eligibilityOutcome(m) : null;
  const verified =
    job.activeStatus === 'open' &&
    (job.discovery
      ? job.discovery.kind === 'employer' && job.discovery.availability === 'verified'
      : ['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable'].includes(job.source) &&
        job.provenance.length > 0);
  const checked =
    job.discovery?.checkedAt ??
    (verified ? Math.max(...job.provenance.map((p) => p.collectedAt)) : null);
  const [notes, setNotes] = useState<string | null>(null);
  const link = (children: ReactNode, className?: string) =>
    !verified ? (
      <span className={className} title="An authoritative live posting has not been verified">
        {children}
      </span>
    ) : (
      <a
        className={className}
        href={url}
        onClick={(e: MouseEvent<HTMLAnchorElement>) => {
          e.preventDefault();
          void command({ op: 'openJob', jobId: job.id });
        }}
      >
        {children}
      </a>
    );
  const legacy = m?.ranking?.method === 'legacy-v1' || !m?.ranking;
  const method =
    (rankings.find((p) => p.id === m?.ranking?.configId)
      ? rankingLabel(rankings.find((p) => p.id === m?.ranking?.configId)!)
      : null) ??
    (legacy
      ? 'Legacy v1'
      : m?.ranking?.method === 'technical-v2'
        ? 'Technical qualification'
        : 'Opportunity fit');
  const salary = job.salary;
  const amount = (n: number | null) =>
    n === null
      ? 'Unknown'
      : new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(n);
  const period = salary?.interval
    .replace(/^(per-|per_)/, '')
    .replace(/-salary$/, '')
    .replace(/yearly|annual/, 'year')
    .replace(/hourly/, 'hour');
  return (
    <article className="job-card job-card-v2">
      <header className="job-headline">
        <div>
          <div className="job-employer">
            <span className="company-mark" aria-hidden="true">
              {job.company
                .split(/\s+/)
                .slice(0, 2)
                .map((s) => s[0])
                .join('')
                .toUpperCase()}
            </span>
            <strong>{job.company}</strong>
            {(marker?.seenAt ?? 0) < job.firstSeenAt && (
              <span className="new-badge">Newly discovered</span>
            )}
            {!!job.contentChangedAt &&
              job.contentChangedAt > job.firstSeenAt &&
              job.contentChangedAt > (marker?.seenAt ?? 0) && (
                <span className="new-badge">Recently updated</span>
              )}
          </div>
          <h2>{link(job.title, 'job-title-link')}</h2>
          <div className="job-meta">
            <span>{job.location || 'Location unknown'}</span>
            <span>{job.workMode}</span>
            {salary && (
              <span>
                {salary.currency} {amount(salary.min)} - {amount(salary.max)} / {period}
              </span>
            )}
            <span>
              {job.postedAt
                ? `Posted ${new Date(job.postedAt).toLocaleDateString()}`
                : 'Posting date unknown'}
            </span>
          </div>
        </div>
        {m ? (
          <aside className="job-score" aria-label={`${method} score`}>
            <small>Match score</small>
            <strong>
              {m.score.toFixed(1)} <span>/ 100</span>
            </strong>
            <meter min={0} max={100} value={m.score} aria-label="Match score out of 100" />
            <small>{method}</small>
          </aside>
        ) : matching ? (
          <aside className="job-score job-score-pending">
            <small>Match pending</small>
          </aside>
        ) : null}
      </header>
      <div className="job-card-actions">
        {verified ? (
          link('View posting', 'button-link posting-link')
        ) : (
          <button disabled title="An authoritative live posting has not been verified">
            View posting unavailable
          </button>
        )}
        {onDocuments && <button onClick={onDocuments}>Application documents</button>}
        <span className="action-spacer" />
        <button
          className="save-job-button"
          disabled={busy}
          aria-pressed={saved}
          onClick={() => void command({ op: 'saveJob', jobId: job.id, saved: !saved })}
        >
          {saved ? 'Remove saved opportunity' : 'Save opportunity'}
        </button>
      </div>
      <div className="job-verification">
        <span className={verified ? 'verified-label' : 'unverified-label'}>
          {verified ? '✓ Verified posting' : 'Unverified discovery'}
        </span>
        <small>
          {checked
            ? `Checked ${new Date(checked).toLocaleString()}`
            : 'No live posting check recorded'}
        </small>
      </div>
      <p
        className={`compact-eligibility fit-badge ${eligibility === 'FAIL' ? 'failed' : eligibility === 'UNKNOWN' ? 'review' : 'passed'}`}
      >
        {eligibility === null
          ? null
          : eligibility === 'FAIL'
            ? 'Excluded by hard requirement'
            : eligibility === 'UNKNOWN'
              ? 'Eligibility needs review'
              : 'Published checks passed'}
        {marker?.applied && (
          <>
            {' '}
            {eligibility && '/ '}
            <span>Applied</span>
          </>
        )}
      </p>
      <details className="job-details">
        <summary>Details</summary>
        {saved && (
          <section className="saved-job-notes">
            <label>
              Application status
              <select
                value={marker?.applicationStatus ?? (marker?.applied ? 'applied' : 'not-applied')}
                onChange={(e) =>
                  void command({
                    op: 'markJob',
                    jobId: job.id,
                    applicationStatus: e.target.value as
                      | 'not-applied'
                      | 'applied'
                      | 'interviewing'
                      | 'offer'
                      | 'rejected',
                  })
                }
              >
                {['not-applied', 'applied', 'interviewing', 'offer', 'rejected'].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              Private notes
              <textarea
                maxLength={10000}
                rows={3}
                value={notes ?? marker?.notes ?? ''}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>
            <button
              disabled={busy || notes === null || notes === (marker?.notes ?? '')}
              onClick={() =>
                void command({ op: 'markJob', jobId: job.id, notes: notes ?? '' }, () =>
                  setNotes(null),
                )
              }
            >
              Save notes
            </button>
          </section>
        )}
        {m && (
          <section className="job-fit-snapshot" aria-label="Job fit snapshot">
            <div>
              <small>Eligibility</small>
              <strong
                className={`fit-badge ${eligibility === 'FAIL' ? 'failed' : eligibility === 'UNKNOWN' ? 'review' : 'passed'}`}
              >
                {eligibility === 'FAIL'
                  ? 'Excluded by hard requirement'
                  : eligibility === 'UNKNOWN'
                    ? 'Eligibility needs review'
                    : 'Published checks passed'}
              </strong>
            </div>
            <div>
              <small>Evidence confidence</small>
              <strong>{Math.round(m.confidence * 100)}%</strong>
              <span>{m.matchedSkills.length} verified skill matches</span>
              {m.review && eligibility === 'PASS' && (
                <span>Qualification evidence needs review</span>
              )}
            </div>
            <div>
              <small>Required-skill coverage</small>
              <strong>
                {legacy
                  ? 'Not assessed by Legacy v1'
                  : `${Math.round((m?.ranking?.requiredCoverage ?? 0) * 100)}%`}
              </strong>
              <span>
                {m?.ranking?.preferenceScore === null || m?.ranking?.preferenceScore === undefined
                  ? 'Preference fit unknown'
                  : `Preference fit ${m.ranking.preferenceScore}%`}
              </span>
            </div>
          </section>
        )}
        {m?.ranking?.assessment && !m.ranking.assessment.complete && (
          <p role="note" className="help-text">
            {m.ranking.assessment.status === 'not-published'
              ? 'Qualification requirements were not published; automatic shortlisting is unavailable.'
              : `Assessment incomplete: ${m.ranking.assessment.assessed}/${m.ranking.assessment.total} requirements interpreted. Unresolved mandatory qualifications need review.`}
          </p>
        )}
        {!!marker?.feedbackConflicts?.length && (
          <p role="note">
            Merged sources had conflicting relevance feedback. Choose Relevant or Irrelevant to
            resolve it.
          </p>
        )}
        <div
          className="job-detail-actions"
          onClick={(event) => {
            // Dismiss the action menu after a choice without collapsing the job's evidence.
            if (event.target instanceof HTMLElement && event.target.closest('button'))
              event.currentTarget.querySelector('details')?.removeAttribute('open');
          }}
        >
          <button
            aria-pressed={marker?.feedback === 'relevant'}
            onClick={() =>
              void command({
                op: 'markJob',
                jobId: job.id,
                feedback: marker?.feedback === 'relevant' ? 'none' : 'relevant',
              })
            }
          >
            Relevant
          </button>
          <details className="job-more">
            <summary aria-label="More job actions">More actions</summary>
            <div className="job-action-menu">
              <button
                onClick={() =>
                  void command({ op: 'markJob', jobId: job.id, applied: !marker?.applied })
                }
              >
                {marker?.applied ? 'Clear applied marker' : 'Mark as applied'}
              </button>
              <button
                aria-pressed={marker?.feedback === 'irrelevant'}
                onClick={() =>
                  void command({ op: 'markJob', jobId: job.id, feedback: 'irrelevant' })
                }
              >
                Irrelevant
              </button>
              <button
                onClick={() => void command({ op: 'markJob', jobId: job.id, feedback: 'none' })}
              >
                Clear feedback
              </button>
              <button onClick={() => void command({ op: 'markJob', jobId: job.id, seen: true })}>
                Mark as read
              </button>
              {m && (
                <button
                  onClick={() =>
                    void command({
                      op: 'compare',
                      jobId: job.id,
                      rankingIds: [
                        ...new Set([
                          m?.ranking?.configId ?? 'builtin:technical-balanced',
                          compareId,
                          m?.ranking?.configId === 'builtin:technical-balanced'
                            ? 'builtin:legacy-v1'
                            : 'builtin:technical-balanced',
                        ]),
                      ].slice(0, 2),
                    })
                  }
                >
                  Compare ranking methods
                </button>
              )}
              {saved && m && !m.excluded && (
                <button onClick={onReview}>Preview optional AI review</button>
              )}
            </div>
          </details>
        </div>
        <div className="job-card-explanation">
          <p className="job-credit">
            Source: {link(job.discovery?.sourceName ?? job.source)}{' '}
            <span className="verification-badge">
              {verified ? 'verified' : 'unverified'} posting
            </span>
          </p>
          <details>
            <summary>{m ? 'Eligibility, ranking and provenance' : 'Provenance'}</summary>
            {m && (
              <>
                <p>Matched skills: {m.matchedSkills.join(', ') || 'None verified'}</p>
                <p>Qualification gaps: {m.gaps.join(', ') || 'No explicit gaps extracted'}</p>
                {m.ranking && (
                  <>
                    <p>
                      Configuration {m.ranking.configId} revision {m.ranking.configRevision} /
                      taxonomy {m.ranking.taxonomyVersion}
                      {' / requirements '}
                      {m.ranking.parserVersion} / evidence {m.ranking.evidenceVersion}
                      {' / as of '}
                      {m.ranking.asOf}
                    </p>
                    <table className="ranking-breakdown">
                      <thead>
                        <tr>
                          <th>Component</th>
                          <th>Match</th>
                          <th>Active weight</th>
                          <th>Points</th>
                        </tr>
                      </thead>
                      <tbody>
                        {m.ranking.components.map((c) => (
                          <tr key={c.name}>
                            <td>{c.name}</td>
                            <td>
                              {c.value === null ? 'Inactive' : `${Math.round(c.value * 100)}%`}
                            </td>
                            <td>{(c.activeWeight * 100).toFixed(1)}%</td>
                            <td>{c.contribution.toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {m.ranking.requirements.map((r) => (
                      <p key={r.id}>
                        {r.importance}: {r.excerpt} / {Math.round(r.strength * 100)}
                        {'% / '}
                        {r.explanation}
                        {r.matchedSkillId ? ` / satisfied by ${r.matchedSkillId}` : ''} / evidence{' '}
                        {r.evidenceIds.join(', ') || 'missing'}
                      </p>
                    ))}
                  </>
                )}
                <ul>
                  {m.checks.map((c, i) => (
                    <li key={i}>
                      {c.result} · {c.rule}: {c.excerpt}
                    </li>
                  ))}
                </ul>
                <p>
                  Profile v{m.profileVersion} · {m.scorerVersion}
                  {' · BM25 '}
                  {m.bm25Raw.toFixed(6)} (lower is more relevant)
                </p>
                {m.reasons.map((r, i) => (
                  <p key={i}>{r}</p>
                ))}
              </>
            )}
            <p>
              {job.duplicateGroup
                ? 'Possible duplicate or employer conflict: review required.'
                : 'No duplicate conflict detected.'}
            </p>
            <ul>
              {job.provenance.map((p) => (
                <li key={p.sourceKey}>
                  {p.sourceKey} · {p.url}
                  {' · collected '}
                  {new Date(p.collectedAt).toLocaleString()}
                  {' · raw hash '}
                  {p.rawSha256.slice(0, 16)}
                </li>
              ))}
            </ul>
          </details>

          {reviews
            .filter((r) => r.jobId === job.id)
            .map((r) => (
              <details key={`${r.model}-${r.createdAt}`}>
                <summary>Advisory AI review / {r.model}</summary>
                <p>{r.text}</p>
                <p>
                  Estimated ${r.estimatedUsd?.toFixed(6) ?? 'unavailable'}. Deterministic evidence
                  remains authoritative.
                </p>
              </details>
            ))}
        </div>
      </details>
    </article>
  );
}
