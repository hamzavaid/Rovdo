# Workable coverage review - November 22, 2026

Review performed November 22 Pacific / November 23 UTC. This is a dated release
sample, not an availability guarantee or certification of every starter board.
The supplied August dataset remains unchanged. No job descriptions, candidate data
or account credentials are included in this report.

## Measured coverage

| Measure | Previous release | November 22 release | Gain |
| --- | ---: | ---: | ---: |
| Directory employers | 9940 | 9957 | 17 |
| Recognized public board routes | 9907 | 9924 | 17 |
| Explicit unsupported gaps | 33 | 33 | 0 |
| Installed Workable employers | 0 | 17 | 17 |
| Workable boards live-reviewed successfully | 0 in the prior release review | 17 of 17 | 17 |

All 17 additions returned HTTP 200 through the existing DNS-pinned, bounded,
unauthenticated public GET reader. The exact-host robots policy allowed each feed
path. All 17 employer-controlled board pages also returned HTTP 200. The final
adapter parsed 705 location rows into 391 distinct employer/shortcode
postings with zero quarantined rows. Multiple locations do not inflate posting
counts. These observations measure the selected cohort only; the other 9,907
recognized routes were not recertified. No exhaustive major-employer claim is made.

## Board-family matrix

| Family | Previous members | Current members | Current recognized routes | Live review in this slice |
| --- | ---: | ---: | ---: | --- |
| ashby | 2855 | 2855 | 2855 | Not repeated |
| greenhouse | 4966 | 4966 | 4966 | Not repeated |
| lever | 2083 | 2083 | 2083 | Not repeated |
| smartrecruiters | 3 | 3 | 3 | Not repeated |
| unsupported | 33 | 33 | 0 | Not repeated |
| workable | 0 | 17 | 17 | 17 / 17 successful |

## Reference-set matrix

| Reference set | Previous members | Current members | Current recognized routes |
| --- | ---: | ---: | ---: |
| broader | 9940 | 9957 | 9924 |
| fortune-500 | 0 | 0 | 0 |
| nasdaq-100 | 0 | 0 | 0 |
| forbes-global-2000 | 0 | 0 | 0 |

Zero reference-list memberships means no verified memberships were supplied;
it does not mean the employers are absent from those lists. The approved #3 scope
uses the supplied directory rather than a complete Fortune/Nasdaq/Forbes union.

## Industry matrix

Industries are descriptive tags from reviewed employer career pages. Counts are
nonexclusive: an employer can have several tags. Untagged supplied entries remain
unclassified; names are not used to invent industry or parent-company membership.

| Industry tag | Previous members | Current members | Current recognized routes |
| --- | ---: | ---: | ---: |
| aerospace | 1 | 1 | 1 |
| analytics | 1 | 1 | 1 |
| artificial-intelligence | 0 | 1 | 1 |
| automotive | 1 | 1 | 1 |
| beverages | 0 | 1 | 1 |
| consulting | 0 | 1 | 1 |
| customer-service | 0 | 1 | 1 |
| design | 1 | 1 | 1 |
| education | 0 | 1 | 1 |
| energy | 0 | 3 | 3 |
| finance | 0 | 1 | 1 |
| financial-data | 0 | 1 | 1 |
| food | 0 | 2 | 2 |
| furniture | 0 | 1 | 1 |
| healthcare | 3 | 4 | 2 |
| hospitality | 0 | 1 | 1 |
| laboratory | 1 | 1 | 1 |
| logistics | 1 | 1 | 0 |
| manufacturing | 2 | 8 | 8 |
| nonprofit | 1 | 3 | 3 |
| pet-nutrition | 0 | 1 | 1 |
| recruiting | 1 | 1 | 1 |
| research | 2 | 2 | 1 |
| retail | 1 | 1 | 0 |
| software | 4 | 6 | 6 |
| sustainability | 0 | 1 | 1 |
| technology-services | 0 | 2 | 2 |
| transportation | 0 | 1 | 1 |
| venture-capital | 0 | 1 | 1 |
| Unclassified | 9930 | 9930 | 9899 |

## Reviewed Workable cohort

Career-page links identify employer-controlled boards; their corresponding fixed
public-feed URLs and observation timestamps are recorded in the release manifest.
Exact board identities and normalized names were checked against the prior release;
none of the 17 additions duplicates an existing employer identity. No speculative
parent/subsidiary consolidation was performed.

| Employer / board | Industry tags | Returned location rows | Unique postings | Observed primary countries |
| --- | --- | ---: | ---: | --- |
| [Hugging Face](https://apply.workable.com/huggingface) | software, artificial-intelligence | 10 | 10 | FR, France, US, United States |
| [LearnWorlds](https://apply.workable.com/learnworlds) | education, software | 12 | 2 | GR, PT |
| [SupportYourApp](https://apply.workable.com/supportyourapp) | customer-service, technology-services | 272 | 51 | AL, AM, AR, BA, BG, CL, CO, CR, CZ, ES, FR, GE, IT, JM, KZ, LT, MK, MU, MX, PE, PL, RO, RS, SK, TN, UA |
| [First Focus](https://apply.workable.com/first-focus) | technology-services | 55 | 30 | AU, NZ, PH |
| [ThinkWell](https://apply.workable.com/thinkwell) | healthcare, consulting | 11 | 11 | CO, UG, United States |
| [Lyka](https://apply.workable.com/lyka) | pet-nutrition, manufacturing | 23 | 20 | AU |
| [Airtree Ventures](https://apply.workable.com/airtree-ventures) | finance, venture-capital | 4 | 4 | AU |
| [GRESB](https://apply.workable.com/gresb) | sustainability, financial-data | 3 | 3 | NL |
| [SIGMA](https://apply.workable.com/sigmausjobs) | food, manufacturing | 48 | 31 | US |
| [BRC Group Inc.](https://apply.workable.com/brc-group-inc) | furniture, manufacturing | 15 | 9 | CA |
| [Carfair](https://apply.workable.com/carfair) | manufacturing, transportation | 10 | 10 | CA, US |
| [AG Barr](https://apply.workable.com/ag-barr) | beverages, manufacturing | 24 | 18 | GB |
| [Energy Trust of Oregon](https://apply.workable.com/energy-trust-of-oregon) | energy, nonprofit | 6 | 6 | US |
| [Scout Clean Energy](https://apply.workable.com/scout-clean-energy) | energy | 39 | 39 | US |
| [New Energy Nexus](https://apply.workable.com/newenergynexus) | energy, nonprofit | 22 | 7 | CA, GB, PH, TH, US |
| [Kepak Group](https://apply.workable.com/kepak) | food, manufacturing | 101 | 90 | FR, GB, IE |
| [Numo Hotels & Resorts](https://apply.workable.com/numo-hotelsand-resorts) | hospitality | 50 | 50 | GR |

Country values summarize each normalized posting's primary country (ISO codes or names); multi-country
restrictions are retained on the job and can include additional countries. Remote
does not imply worldwide eligibility. Geographic scope is applied after acquisition.

## Contract, policy and limits

[Workable's official documentation](https://help.workable.com/hc/en-us/articles/115012771647-Using-the-Workable-API-to-create-a-careers-page) describes the unauthenticated
published-jobs feed and the descriptions option. Its documented legacy URL redirects
to the fixed exact-host widget route used by Rovdo. Runtime requests do not follow
redirects, send credentials or introduce POST. Robots policy, TLS/public-address
checks, response bounds, cancellation and shared per-origin quotas still apply.

Nullable optional location/employment metadata is accepted. Repeated shortcode rows
become one stable job with combined locations and provenance. Oversized combinations
fail closed as schema drift rather than truncate eligibility boundaries. Parsing uses
the additive `workable-v2` job version; persisted `ats-v1` jobs remain valid.

The release installs cooperatively and resumably without setting live-success
timestamps, enrolling credentialed accounts or granting user-reviewed saved polling.
Existing names, disabled boards, jobs and immutable prior release checkpoints remain.
The first collection traverses the full installed inventory in bounded batches;
later board families can take several minutes to begin on a fresh installation.

Workday remains deferred by explicit scope choice. The 33 existing unsupported gaps
(31 supplied period-containing slugs plus Mayo Clinic and Walmart) remain visible.
Rollback disables Workable collection while retaining directory and posting history.
Fixture checks and the observed live sample do not certify other operating systems,
hosted CI, future source policy, exhaustive industry coverage or reference memberships.
