# Starter employer directory

`Rovdo_Starter_Directory.json` is the supplied release of 9,935 employer ATS board
candidates, not individual job postings. Startup retains five additional legacy entries
and preserves established identities and reviewed metadata for matching boards.

Source crawl dates are July 11 through August 1, 2026. They do not establish current
live verification, collection permission or open postings. Date-only source values are
encoded as midnight UTC. The 31 source slugs containing periods remain unsupported
by the current tenant matcher and visible as coverage gaps.

## Attribution and license

Original dataset: [LastRound AI ATS Company Directory](https://github.com/fyrosofttech/lastroundai-hiring-data/tree/main/ats-directory)

Original source: [August 2026 CSV](https://github.com/fyrosofttech/lastroundai-hiring-data/blob/main/ats-directory/lastroundai-ats-company-directory-2026-08.csv)

Related study: [LastRound AI pay transparency study](https://lastroundai.com/blog/salary-transparency-study-2026)

License: [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/).

Adaptation: JSON normalization and Rovdo manifest conversion added November 14, 2026.
Source company names, board slugs, providers and crawl dates are preserved.

## Reviewed Workable addition

The November 22, 2026 release adds 17 employer-controlled public Workable boards
from `workable-2026-11-22.json`. It preserves the supplied dataset and previous
manifest unchanged. Each addition records its board, observed public feed and
Workable's public-feed documentation as dated provenance. These entries belong
only to the broader reference set; no Fortune, Nasdaq or Forbes membership is inferred.

The [dated coverage review](workable-coverage-2026-11-22.md) reports recognized routes,
live successes, distinct postings and descriptive industries separately. Runtime
collection still checks robots policy, public addressing and quotas; inclusion
does not set a live-success timestamp or grant user-reviewed saved polling.
