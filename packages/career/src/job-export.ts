/** Export stored public job data only; source redistribution restrictions and CSV formula safety apply. */
import type { JobMatch } from '@rovdo/shared';
/** Qualification review (confidence/coverage) is independent of published eligibility outcomes. */
export function eligibilityOutcome(
  match: Pick<JobMatch, 'checks' | 'excluded'>,
): 'PASS' | 'FAIL' | 'UNKNOWN' {
  return match.excluded || match.checks.some((c) => c.result === 'FAIL')
    ? 'FAIL'
    : !match.checks.length || match.checks.some((c) => c.result === 'UNKNOWN')
      ? 'UNKNOWN'
      : 'PASS';
}
export function exportJobs(
  matches: (JobMatch | Pick<JobMatch, 'job'>)[],
  format: 'csv' | 'json',
): { data: string; skipped: number } {
  const allowed = matches.filter(
    (m) =>
      m.job.discovery?.exportAllowed !== false &&
      !m.job.provenance.some((p) => p.fields.exportAllowed === 'false'),
  );
  const rows = allowed.map((m) => ({
    company: m.job.company,
    title: m.job.title,
    location: m.job.location,
    workMode: m.job.workMode,
    salary: m.job.salary ? JSON.stringify(m.job.salary) : '',
    postedAt: m.job.postedAt ?? '',
    source: m.job.discovery?.sourceName ?? m.job.source,
    availability:
      m.job.discovery?.availability ?? (m.job.activeStatus === 'open' ? 'verified' : 'unverified'),
    applicationUrl: m.job.discovery?.attributionUrl ?? m.job.canonicalUrl,
    qualificationScore: 'score' in m ? m.score : null,
    confidence: 'score' in m ? m.confidence : null,
    eligibility: 'score' in m ? eligibilityOutcome(m) : null,
    reviewRequired: 'score' in m ? m.review : null,
    requiredCoverage: 'score' in m ? (m.ranking?.requiredCoverage ?? null) : null,
    ranking: 'score' in m ? (m.ranking?.configId ?? m.scorerVersion) : null,
    assessment: 'score' in m ? (m.ranking?.assessment?.status ?? 'legacy') : null,
    matchedSkills: JSON.stringify('score' in m ? m.matchedSkills : []),
    gaps: JSON.stringify('score' in m ? m.gaps : []),
    requirements: JSON.stringify('score' in m ? (m.ranking?.requirements ?? []) : []),
  }));
  if (format === 'json')
    return { data: JSON.stringify(rows, null, 2), skipped: matches.length - allowed.length };
  const columns = [
    'company',
    'title',
    'location',
    'workMode',
    'salary',
    'postedAt',
    'source',
    'availability',
    'applicationUrl',
    'qualificationScore',
    'confidence',
    'eligibility',
    'requiredCoverage',
    'ranking',
    'reviewRequired',
    'assessment',
    'matchedSkills',
    'gaps',
    'requirements',
  ] as const;
  const escape = (value: unknown) => {
    let cell = String(value ?? '');
    if (/^[\s]*[=+@-]/.test(cell)) cell = "'" + cell;
    return '"' + cell.replaceAll('"', '""') + '"';
  };
  return {
    data: [columns.join(','), ...rows.map((r) => columns.map((c) => escape(r[c])).join(','))].join(
      '\r\n',
    ),
    skipped: matches.length - allowed.length,
  };
}
