# Implementation mismatches

Verification status: Partial
Last reviewed: 2026-12-13

The scope and starter directory implementations have focused verification. The supplied directory replaces the reference-set union requirement for the current #3 task. This is not an exhaustive implementation or security audit. Historical delivery reports remain dated evidence.

## Phase 4.5 document review and local export (2026-12-19)

The job-card document dialog supports explicit evidence selection, omitted claims, citations, immutable revisions, a previous-revision diff, PDF-derived pages, approval and local DOCX/PDF export. The additive v13 career migration stores revision/manifest and artifact hash bindings for approval, and pending/saved/failed export audit events. The write path checks freshness and approval after the save dialog, stages bytes in the destination directory, and renames only after rechecking. An interrupted export can retain a pending audit event because SQLite and a filesystem rename have separate durability boundaries. Historical revisions remain readable. The export rollback flag disables approval, export and the job-card entry.

On Windows, the full `npm run check` exited 0 using the installed Node 25.2.1 runtime: 898 unit/integration passes, eight configured skips, 87 desktop/Chromium acceptance passes and one opt-in skip. Final incremental changes were checked with Node 24.11.1: formatting, lint, type checking, 16 focused service/storage tests, build, and 61 focused desktop and release-corpus cases passed. These results span the full run and focused reruns. The high-severity dependency audit exited 0 with zero vulnerabilities.

The frozen 30-case corpus passed for both document kinds. All 20 accepted cases rendered and exported both formats with approved hashes, exact claim selection and zero unsupported candidate claims. All 40 rejection cases produced no revision. The Windows Electron fixture inspected both templates, followed evidence with the keyboard, approved exact rendered revisions, edited a successor without inheriting approval, exported both formats via a fixture save-dialog response, and verified persistence after restart. A final focused Windows Electron rerun also passed fresh post-restart exports of both formats for both document kinds, and rejected exports after the candidate input changed. The synthetic fixture verifies exported bytes and PDF/DOCX layout constraints, with Windows golden images. Current Phase 4.5 macOS/Linux runs and hosted CI remain unverified. No real applicant data, provider calls or application submissions were used. [Phase 4.5 ticket #14](https://github.com/hamzavaid/Rovdo/issues/14)

## Phase 4.4 local conversion engine selection (2026-12-19)

The engine comparison preceded dependency pinning. LibreOffice Writer offers a cross-platform, MPL-licensed general DOCX importer and PDF exporter, but requires a separate office installation and a fresh user installation profile on every conversion. No installation was available on the test machine, and isolating its network and font configuration uniformly on all three desktop platforms would need additional platform work. Word automation would introduce a proprietary Windows-only dependency. A restricted WordprocessingML converter using the existing sandboxed Playwright Chromium is viable for Rovdo's two generated templates. It reads explicit lines and page breaks from the generated DOCX and uses Chromium's local PDF print engine. Arbitrary imported DOCX feature compatibility remains outside the template scope. [LibreOffice conversion](https://wiki.documentfoundation.org/images/1/15/Trucchi_libreoffice_-_20180331.pdf#page=9) · [Playwright PDF printing](https://playwright.dev/docs/api/class-page#page-pdf)

The selected preview engine is PDF.js (Apache-2.0), rasterizing the resulting PDF bytes in the isolated browser. Noto Sans regular and bold are bundled under OFL-1.1 and embedded into both formats. The font source is [notofonts/noto-fonts at ffebf8c](https://github.com/notofonts/noto-fonts/tree/ffebf8c1ee449e544955a7e813c54f9b73848eac/hinted/ttf/NotoSans). A Windows pilot with Node 24.11.1 and Chromium 156.0.8078.4 printed and previewed three 612 × 792 pt pages of synthetic Latin, Greek and Cyrillic text. The first run took 2.29 seconds, the second 1.17 seconds with ligatures disabled. The latter produced 14,194 PDF bytes and 115–118 KB PNGs per page. Pilot controller RSS was 124 MiB; Chromium subprocess memory was not measured. The PDF.js 6.5.438 browser modules total approximately 3.14 MB. These results support a 45-second worker deadline, a 256 MiB Node heap limit, 20-page limit, 4 MiB DOCX and 8 MiB PDF limits, and 1 MiB per preview/10 MiB aggregate preview limit. [PDF.js](https://github.com/mozilla/pdf.js) · [Font license](https://github.com/notofonts/NotoSans/blob/main/LICENSE)

## Phase 4.4 rendering verification (2026-12-19)

The Windows Node 24.11.1 fixture generated a two-page resume and a one-page cover letter with controlled Latin, Greek and Cyrillic text. Three shared raster baselines were reviewed visually and passed the final built Electron test. Independent ZIP CRC, XML, embedded-font deobfuscation, page-size/break and output-digest checks on synthetic artifacts verified 77 resume lines (1,172,482 DOCX bytes and 21,302 PDF bytes) and eight letter lines (1,155,849 DOCX bytes and 12,277 PDF bytes). The bundled converter checks wrapping, exact extracted PDF text, ink bounds, embedded font usage and page limits. Unsupported glyphs fail closed. Layout certification applies to the restricted generated templates and bundled converter; Microsoft Word/LibreOffice layout, arbitrary OOXML and wider font/script coverage remain unverified. Template v2 approval is required for new renders; v1 snapshots and revisions remain readable.

The local `npm run check` exited 0 with 895 unit/integration passes, eight skips, 27 desktop acceptance passes and one opt-in skip. The focused real v11-to-v12 migration test was added and passed separately, including rollback of a failed second preview insert and successful retry. The dependency audit reported zero vulnerabilities. The final document review/approval/export flow and the release-level zero-unsupported-claims measurement in actual approvable/exportable output remain Phase 4.5 work. [Rendering ticket #13](https://github.com/hamzavaid/Rovdo/issues/13)

[Hosted run 51](https://github.com/hamzavaid/Rovdo/actions/runs/50420425157) failed the clean install on all three platforms because the workspace-scoped dependency installation had removed the existing optional `undici@7.30.5` lock entry. Restoring its previous pinned resolution fixed a real root `npm ci` on Windows with Node 24.11.1 and npm 11.6.2. The clean-tree audit reported zero vulnerabilities, 28 focused rendering, storage and provider-network tests passed, and a new build passed both compiled desktop isolation and rendering acceptance scenarios.

[Hosted run 52](https://github.com/hamzavaid/Rovdo/actions/runs/50420913704) passed clean installs, static checks, unit/integration tests and build on all platforms. Windows passed the desktop gate. Linux and macOS reached the document visual test and differed from the Windows reference by 27,829 and 11,324 pixels respectively on the first resume page (approximately 6% and 3%). The existing 1% pixel-difference limit is retained. Platform-specific baselines permit different rasterization while keeping exact extracted content, page geometry and clipping checks in force. The original Windows PNGs were moved unchanged and the focused Windows visual test passed with missing baseline updates disabled. The failed visual diagnostic step uploads only the named synthetic document fixture PNGs.

[Hosted diagnostic run 53](https://github.com/hamzavaid/Rovdo/actions/runs/50421962256) passed Windows and reported only the deliberately missing three visual references on each of Linux and macOS. All six uploaded synthetic PNGs were retrieved, checked for ZIP CRC integrity and exact 612 × 792 dimensions, and visually inspected before being recorded under their respective platform directories. Both resumes retain two pages and the letters retain one page with readable, in-bounds text. The 1% comparison limit remains unchanged and CI cannot generate missing references.

## Phase 4.3 grounded revisions (2026-12-19)

The versioned planner selects and orders approved field assertions, rejects altered wording, values and citations, and omits bindings with empty excerpts. Main checks snapshot freshness at revision publication. Immutable revision rows retain their parent and content digests. The no-key planner, manual edits and consent-bound provider suggestions use the same field selection validation. The document workflow has no review/export interface until Phase 4.5.

On Windows with Node 24.11.1, the full check passed formatting, lint, types, 877 unit/integration tests (eight skips) and build. Electron recorded 25 passes, one opt-in skip and one exact preload-key ordering assertion failure. The assertion was corrected to the actual approved bridge order; the focused desktop isolation and document revision/restart scenarios both passed. The final planner/service fixture run passed 124 checks, including independently disabled assistance and read-only rollback. The dependency audit reported zero vulnerabilities. [Phase 4.3 ticket](https://github.com/hamzavaid/Rovdo/issues/12) · [Hosted CI run 50 passed on all three platforms](https://github.com/hamzavaid/Rovdo/actions/runs/50417052968)

## Phase 4.2 claim corpus (2026-12-18)

The 30 synthetic cases in `tests/fixtures/claim-grounding.ts` specify candidate claim values, evidence references, proposals and expected outcomes for both document kinds. The Vitest seam exercises existing snapshot authorization and the independent claim oracle with fixture provider responses. An empty but correctly hashed evidence excerpt currently survives Phase 4.1 snapshot preparation (case 12). The corpus requires rejection of that claim in the document workflow. Phase 4.3 must enforce this requirement, and Phase 4.5 must measure unsupported candidate claims in actual approvable and exportable output, with a required count of zero. [Corpus ticket #11](https://github.com/hamzavaid/Rovdo/issues/11) · [Planner ticket #12](https://github.com/hamzavaid/Rovdo/issues/12) · [Release workflow ticket #14](https://github.com/hamzavaid/Rovdo/issues/14)

The focused corpus checks passed all 62 tests on Windows with Node 24.11.1. The local full `npm run check` on Node 25.2.1 and npm 11.6.2 exited 0 with 754 unit/integration passes, eight skips, 26 desktop acceptance passes and one opt-in skip. Formatting, lint, types and build passed. The dependency audit exited 0 with zero vulnerabilities.

## CI audit and Windows migrations (2026-12-17)

[Hosted run 50227143388](https://github.com/hamzavaid/Rovdo/actions/runs/50227143388) reached the dependency audit on Ubuntu and macOS, where both jobs failed on Vite 7.3.7 and semver 7.8.5 advisories. The Windows job reported 690 unit/integration passes, eight skips, and two failures: the settings v1 and company migration fixtures took 10.987 and 14.610 seconds respectively against the existing five-second deadline. Both fixtures passed locally before the change, so the precise hosted I/O latency has not been reproduced.

The fix pins Vite 7.3.8 and locks semver 7.8.6. Settings, career and discovery schema writes are batched into atomic transactions, and legacy fixture setup uses single transactions. Existing database assertions, durability settings and deadlines are retained. The focused five-file test run passed all 19 tests. A clean Windows `npm ci` and `npm audit --audit-level=high` both exited 0 with zero reported vulnerabilities.

The local `npm run check` passed formatting, lint, types, all 692 unit/integration tests (eight skips), and the build. It exited 1 after 24 desktop passes, one opt-in skip, and two timing failures. The profile refinement scenario passed a focused rerun. The collection responsiveness scenario exceeded the 1,000 ms cached-results budget on the full run (1,905 ms) and the 100 ms input p95 budget on rerun (767 ms). The cause of those local timing failures remains unverified; the responsiveness assertions and deadlines remain in force.

## Phase 4.1 verification (2026-12-17)

On Windows with Node 24.11.1 and npm 11.6.2, `npm run check` passed formatting, lint, type checking, build, and 692 unit and integration tests with eight skips. It exited 1 after desktop acceptance recorded 25 passes, one opt-in skip, and one failure in the exact preload allowlist. The allowlist now includes the approved `documentInputs` method. A focused `npm run test:e2e -- tests/e2e/desktop.spec.ts tests/e2e/document-inputs.spec.ts` rerun passed both the isolation and snapshot restart scenarios. The desktop results come from the full run and the focused rerun.

During verification of [Phase 4.1](https://github.com/hamzavaid/Rovdo/issues/10), `npm audit --audit-level=high` exited 1 with a critical advisory for the existing Vite 7.3.7 pin and a moderate advisory for semver. This supersedes earlier passing audit results for the current dependency set. Phase 4.1 made no dependency changes. [Vite advisory](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) · [semver advisory](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)

## Companies and discovery release verification for #8 (2026-12-13)

Companies now has three sections. The Verified Source Directory shows the company discovery run, names up to three previously unverified boards recorded in that run, and lists in-flight employer checks when the board directory is expanded. Starter employers lists bundled leads and coverage gaps. Saved sources keeps polling controls and saved policy records together. Each employer expands to show its details or available actions. The existing career and discovery IPC methods read board checks from task leases and verification outcomes from the local database.

The focused integration checks confirmed that a partial feed can add valid entries without marking missing jobs. Repeated complete in-scope snapshots can mark an unseen job as unknown after its grace period. A scope exclusion preserves the job and saved history. The user guide reflects the existing 15-second deadline for Wayback and Common Crawl collection requests.

The final `npm run check` exited 0. Formatting, lint, strict type checking and the build passed. Unit and integration tests reported 679 passes and eight skips. Desktop acceptance reported 25 passes and one opt-in skip. The skipped scrolling diagnostic passed in its separate opt-in run. The first complete gate reached Electron and reported two fixture failures. Both passed after the fixtures waited for their held requests to start before measuring or releasing them. The standard tool sandbox blocked Windows Electron startup through an installation access check. Native Windows test execution kept Electron's own app sandbox active and completed the desktop gate.

Three serial Windows 10 trials on an Intel Core i5-6600K with Node 24.11.1 and npm 11.6.2 used 240 stored jobs and a mixed-role, mixed-country feed of 1,200 fixture records. Cached cards appeared in 312–336 ms, fresh scored results in 7.70–8.17 s, progress in 100–179 ms, and cancel completed in 87–110 ms. Input-to-next-frame p95 was 7.8–10.7 ms with no job collection and 18.4–23.7 ms under load. The maximum observed main-loop delay was 137 ms, and the renderer reported zero long tasks. Two focused Electron scenarios verified the transition from an active check to the employer’s new-verification notice and confirmed that healthy jobs and status progressed while a real archive task remained stalled. The opt-in Jobs scroll and IPC diagnostic also passed with 9,907 synthetic collected sources. Raw timings are recorded locally in `artifacts/ticket-8-responsiveness.json` and `artifacts/jobs-performance/ticket-8-electron.json`.

The November 22 coverage record holds 9,957 directory entries, 9,924 recognized routes across five board families, and 33 explicit unsupported gaps. Workday remains outside the supported collection scope, and Fortune 500, Nasdaq-100 and Forbes Global 2000 memberships remain unverified. The Windows fixtures provide release regression evidence. Current live board availability, manual accessibility certification and macOS/Linux remain unverified. [Dated coverage matrix](packages/job-sources/data/workable-coverage-2026-11-22.md)

The initial dependency audit reported one critical transitive `cross-spawn` finding and nine moderate findings. Updating the pinned ESLint tooling and locking `cross-spawn` 7.1.2 and `minimatch` 11.0.13 cleared the dependency gate. `npm audit --audit-level=high` exited 0 and reported zero vulnerabilities. [Ticket #8](https://github.com/hamzavaid/Rovdo/issues/8)

## Ashby board diagnostics (2026-12-13)

The Ashby adapter now accepts null `workplaceType` and `isRemote` fields and uses the existing work-mode evidence or unknown fallback. The discovery engine reports missing ATS boards as `HTTP_404`, stops retrying them in that run, and attributes board requests and failures to the ATS provider. Other malformed responses still report `SCHEMA_DRIFT`. A new search can recheck blocked boards after a restart into the updated build.

## Discovery responsiveness and outcome progress for #6 and #7 (2026-12-12)

Rank batches, public feed decoding, ATS normalization and search-metadata extraction
run through a bounded, validated worker. SQLite and source authorization stay in
Electron main. The Jobs view shows stored postings during the first ranking pass
and publishes scores as batches commit. Filter changes cancel superseded ranking
work. The collection-country prompt waits for the initial preview to settle, leaving
immediate navigation to Ranking Methods available. Startup uses smaller directory
transactions and gives timers more time between batches during active collection. [Ticket #6](https://github.com/hamzavaid/Rovdo/issues/6)

The discovery status IPC reads per-run outcomes independently of job search.
Jobs added, jobs updated, employer checks and unchanged checks are recorded with
the state they describe. Replayed ingestion preserves the counters after a restart.
Historical runs without an outcome record show unavailable counts. Technical stages
and source health remain available from the collection views. [Ticket #7](https://github.com/hamzavaid/Rovdo/issues/7)

The final `npm run check` exited 0 on Windows with Node 24.11.1 and npm 11.6.2.
Formatting, lint, type checking and the build passed. Unit and integration tests
reported 677 passes and eight skips. Electron reported 25 passes and one opt-in
skip. The collection-country restart and background archive outage scenarios passed.

Two additional loaded trials passed on an Intel Core i5-6600K with 240 stored jobs
and a 1,200-record feed. First stored cards appeared in 232?277 ms, newly scored
results in 4.10?4.15 s, progress in 118?119 ms and cancellation in 127?133 ms.
Input p95 was 20.8?20.9 ms and the worst observed main-loop delay was 129 ms.
The renderer recorded no long tasks. SQLite transaction p95 was 13.8?15.3 ms
with a 41.2 ms maximum. Earlier startup measurements, including a 202 ms delay
before pacing was adjusted, are preserved alongside final distributions in the
ignored discovery upgrade metrics artifact. These results cover synthetic Windows
fixtures.

The separate high-severity audit exited 1 on the existing transitive
`cross-spawn` critical advisory and reported nine moderate advisories. The audit
remains a release blocker.

## Discovery dispatcher for #5 (2026-11-29)

The dispatcher now refills free slots on task completion and shares three request slots,
per-origin serialization, durable cooldowns and board leases across the collectors. One
background request can run while foreground work is active. Archive requests have a
15-second deadline. Retryable cursors and cooldowns survive restart, and Collection
Health shows the next scheduled archive retry. The internal
`ROVDO_DISCOVERY_DISPATCHER=v1` switch restores single-batch scheduling with the same
task IDs, cursors and safety checks. [Ticket #5](https://github.com/hamzavaid/Rovdo/issues/5)

The initial fixture run reproduced three dispatcher failures. Eighteen focused Windows
fixture checks passed, covering early publication, shared origin and board leases,
bounded background progress, pause/cancel/shutdown, and archive retry across SQLite
restart. The broader `npm test` run reported 657 passed, 16 failed and eight skipped.
The failures were 13 deferred #7 progress expectations, two expired saved-source
fixtures, and a 1,000-job corpus timeout. An isolated snapshot of unchanged HEAD
reproduced both expired-fixture failures and the corpus timeout.
`npm run check` reaches type checking after formatting and lint, then exits on the
deferred `DiscoveryProgressSchema` export. The high-severity audit gate passed and
reported nine moderate advisories. [Ticket #7](https://github.com/hamzavaid/Rovdo/issues/7)

The Windows build passed. The first full Electron run reported 22 passed, three
failed and one opt-in skip. Automatic collection of bundled Workable jobs passed.
The saved Workable registration and restart scenario passed on rerun. The final
build passed both Global Discovery scenarios, including the earlier unsaved-employer
timeout and collection during an archive outage. The cached-card deadline in
`discovery-upgrade-responsiveness.spec.ts:136` remains open. [Ticket #6](https://github.com/hamzavaid/Rovdo/issues/6)

## Workable directory release for #4 (2026-11-22)

The additive release installs 17 reviewed Workable employers alongside the unchanged
supplied directory: 9,957 entries, 9,924 recognized boards and 33 retained gaps. The
prior supplied manifest keeps its original release identity and immutable checkpoint.
The dated public coverage matrix separates reference memberships, descriptive industry
tags, recognized routes and observed live success; no exhaustive reference-set claim
or Workday support is added.

The November 22 Pacific / November 23 UTC review successfully read all 17 feeds using
the existing bounded, DNS-pinned public reader and allowed robots paths. The adapter
parsed 705 location rows into 391 distinct postings with zero quarantines. Valid nullable
region and employment-type fields previously rejected postings. Repeated shortcode rows
previously overwrote location restrictions; they now combine under one stable identity,
with deterministic hashes and combined provenance. The additive `workable-v2` job parser
version preserves persisted `ats-v1` records. Oversized combined restrictions fail closed.

Five behavioral acceptance failures were observed before their fixes (four initial
adapter/release failures and one nullable-employment failure). The focused release suite
passed 17 tests, including upgrade from the exact previous release, opt-outs, user labels,
restart, rollback to an older manifest, scoped inventory collection and malformed siblings.
An isolated snapshot excluding unrelated uncommitted performance changes also passed all
17 tests. The broader adapter/directory/scope regression passed 91 tests with three live
checks skipped. No future-feature assertions or existing deadlines were changed.

The compiled Windows Electron scenario passed automatic collection from a fresh installed
directory, combined locations, exclusion of an incompatible posting, starter-directory
visibility and restart persistence. It took seven minutes on the normal scheduler because
the full inventory is traversed cooperatively before the later Workable family. This is
documented startup behavior, not a claim of immediate collection or a throughput benchmark.

`npm run check` still exits 2 at the deferred #7 `DiscoveryProgressSchema` import after
formatting and lint pass. The full unit suite exits 1: 652 passed, 19 failed and eight
skipped. Sixteen failures remain in deferred #5/#7 dispatcher/progress expectations. Three
legacy career-service tests rely on seed permissions whose fixed refresh date expired
November 17; two find no enabled saved source. The Search All case also times out;
expiry triggers its refresh path, but the timeout cause was not separately isolated.
Those tests do not freeze a clock or fully fixture that refresh.
No permission expiry was extended and no assertion was weakened for this release.
Build and the high-severity dependency audit pass; audit reports nine moderate advisories.
The remaining Electron regression run passed 23 scenarios, skipped one opt-in benchmark
and failed the existing cached-card assertion at `discovery-upgrade-responsiveness.spec.ts:136`
(1,000 ms). Together with the separately run new release scenario, all 26 scenarios were
exercised: 24 passed, one failed and one skipped, across two invocations. This is not a
single uninterrupted green suite. Existing assertions and deadlines remain intact.
These Windows results do not certify hosted CI, other platforms or future source availability.

## Workable adapter slice for #4 (2026-11-15)

Workable now collects its documented public GET feed through the existing bounded,
unauthenticated transport. Source/job/board/manifest schemas, registry defaults,
installer recognition, archive host scopes, saved polling, global collection and
source controls accept the new family. Shortcodes and fixed public job links retain
stable identity; descriptions, multiple locations and remote restrictions survive
normalization. Empty boards, malformed siblings, conditional refresh, cancellation,
robots denial and historical removal grace have fixture coverage. No generic POST,
IPC capability, database layout, dependency or existing directory release changed.

The dated coverage review found 9,907 recognized routes among 9,940 startup entries.
The supplied directory has no Workable or Workday entries, so no installed-directory
coverage gain is claimed. Reference-list membership and most industry classifications
were not supplied. Workday and the two custom-site gaps remain unsupported; this
slice does not claim exhaustive major-employer coverage or authorized Workday access.

Windows, Node 24.11.1 and npm 11.6.2: behavioral adapter and saved-board-URL regressions
failed before their fixes. Before committing, an isolated staged snapshot excluding
the separate Jobs-refresh performance changes passed all nine Workable tests. The
broader suite figures below were measured in the shared working tree, which also
contained those performance changes. The focused regression command passed 58 tests with three
live-source skips. The final `npm test` exited 1 with 649 passes, 16 existing #5/#7
dispatcher/progress failures and eight skips; all nine new Workable tests passed.
`npm run check` exited 2 at the existing missing `DiscoveryProgressSchema` export,
after formatting and lint passed. `npm run build` and
`npm audit --audit-level=high` exited 0; audit reported nine moderate advisories.

The full `npm run test:e2e` exited 1 with 21 passes, three failures and one opt-in
skip. The existing cached-card responsiveness failure remains at the 1,000 ms
assertion before active collection. An old source-picker assertion expected eleven
sources; it now requires twelve and explicitly checks Workable selection. The other
failure was the existing cached-search scenario's 30-second timeout. A subsequent
targeted run of global discovery, cached search and Workable acceptance exited 0
with all four scenarios passing, including registration, scoped collection, restart
persistence and Workable company filtering. This is not a single green full-suite
result; the timeout's cause remains unestablished.

No deadline, isolation or policy gate was weakened. These are Windows fixture
results; live protocol checks establish only dated feasibility, not ongoing board
availability or other-platform certification. The coverage matrix, source decision,
contract review and detailed command evidence remain in private local documentation.

## Jobs refresh performance (2026-11-15)

Jobs refreshes parsed every collected global source before discarding them. The same
full-registry reads also occurred during source updates and polling revocation checks.
Filtered SQLite reads and indexed point lookups now preserve source validation, saved
feed behavior and current revocation checks without that repeated work. No stored rows
or IPC schemas changed; added indexes are non-unique and additive.

On Windows with Node 24.11.1 and an Intel i5-6600K, an offline fixture with 9,907 collected
sources and 240 jobs reduced service refreshes from 1.6–2.2 seconds to 43–164 ms across
five measured samples per view type after warmup. Historical compiled Electron calls
using a fixed unfiltered query across all five Jobs pages while scrolling took 45–193 ms
versus 1.3–3.5 seconds before (three samples per page). Payload sizes and result counts
were preserved. These measurements identify a main-process refresh bottleneck;
they do not establish live collection frame
rates, other-platform performance, or completion of deferred worker/progress tickets.

At the November 15 checkpoint, the new regression checks, compiled scrolling benchmark,
formatting, lint, build and high-severity audit passed. The full unit suite had 640 passes,
16 existing deferred dispatcher/progress failures and eight skips; Electron had 22 passes,
the existing initial cached-card responsiveness failure and one opt-in skip. Type checking
still failed on the deferred `DiscoveryProgressSchema` import. The loaded responsiveness
test failed before reaching its active-collection assertions; those budgets remain unverified.

The November 22 independent review found no actionable storage or polling regression.
It did find that the Electron benchmark used the unfiltered query on Saved Jobs.
A new count assertion reproduced the mismatch before correction. The benchmark now
uses the saved-only query and checks its 30 results, ten-card page and saved membership;
summary pages check that cards are omitted. The corrected benchmark passed, with Saved
Jobs IPC samples of 60–67 ms. The repeated service benchmark passed at 36–194 ms across
summary/results samples. No corrected-query baseline comparison is claimed; the older
Electron numbers above describe the historical fixed-query workload.

The final November 22 review run passed all three new source-access/refresh regression
tests; an independent storage review passed 12 compatibility/integrity tests. Formatting,
lint, build and the high-severity audit gate exited 0 (nine moderate advisories).
`npm run check` exited 2 solely at the deferred #7 progress-schema import. The complete
unit suite exited 1 with 653 passed, 18 failed and eight skipped: 16 deferred #5/#7
dispatcher/progress failures and two legacy saved-source fixtures affected by the fixed
November 17 permission expiry. The earlier Search All timeout did not reproduce.
No permission dates, existing assertions or deadlines were weakened. These results do
not establish a green repository-wide gate or hosted CI run.

## MM-001: Conflicting Jobs navigation, ranking and pagination instructions

- Status: Resolved
- Severity: Low
- Expected: The user guide describes the current Jobs pages, ranking controls and page sizes consistently.
- Actual: The prior README mixed older controls and fixed 50-row pagination with the newer five-page workflow. The consolidated guide uses five pages, 10/25/50 result sizes (default 10), company default 25, and the actual draft preview/import controls.
- Evidence: `apps/desktop/src/renderer/JobsWorkspace.tsx:232`, `JobsWorkspace.tsx:469`, `JobsCollection.tsx:347`, `JobsRanking.tsx:163`, `jobs-state.ts:18`.
- Proposed resolution: Documentation corrected; no application change required.
- Verification: Source inspection; `JobsWorkspace.test.tsx` passed in the focused test run below.

## MM-002: Retired discovery integration described as current

- Status: Resolved
- Severity: Low
- Expected: Current documentation describes supported adapters and separates company archive discovery from foreground job collection.
- Actual: The prior QUALITY.md still described an optional Python JobSpy broker. Current contracts expose eleven foreground adapters and a separate archive lane. The public guides now describe supported sources and identify the old job-row import workflow as retired.
- Evidence: `packages/job-sources/src/registry.ts:29`, `registry.ts:54`, `packages/job-discovery/src/source-taxonomy.test.ts:7`; current career command schemas in `packages/shared/src/career.ts`.
- Proposed resolution: Documentation corrected; preserve historical source records and compatibility behavior.
- Verification: Source taxonomy, company scheduler and discovery-control fixture tests passed.

## MM-003: Starter directory reference-set union replaced by supplied dataset

- Status: Resolved for the explicitly revised #3 scope (2026-11-14)
- Severity: Medium
- Expected: The user explicitly replaced #3's three-reference-set union with the supplied `Rovdo_Starter_Directory.json`.
- Actual: Startup uses all 9,935 supplied candidates, retains five additional legacy entries and preserves established identities for five matching boards. The source file is unchanged under `packages/job-sources/data/`. No complete reference-set membership or current live verification is claimed.
- Resolution: The revised release has 9,940 directory entries, 9,907 recognized boards and 33 coverage gaps. Earlier manifests and installed history remain available; only exact reviewed canonical-board matches share legacy identities.

## MM-004: Delayed geography prompt blocked ranking edits

- Status: Resolved (2026-11-14)
- Severity: Medium
- Expected: An unresolved collection geography must not interrupt editing a ranking configuration or browsing other Jobs pages.
- Actual: The country dialog mounted on every Jobs page when a delayed view response arrived. The native modal made the ranking form inert, so keyboard edits were ignored and the Save button incorrectly appeared to stay enabled for an under-allocated draft.
- Resolution: Show the one-time prompt only on Find Jobs. Returning there still asks for unresolved geography; dismissal and saved country settings retain their existing behavior. No ranking/scoring, IPC, schema or storage contract changed.
- Verification: The new no-dialog assertion failed before the fix. After the fix, the existing ranking flow verifies that edits persist, a 95-point allocation disables Save, keyboard reallocation restores 100 points, and returning to Find Jobs still prompts for countries. The ranking and geography Electron scenarios passed, including the full suite.

## MM-006: Jobs view shifts during matching and company verification progress is hard to read

- **Reported behavior.** While Find Jobs displays matching progress, cards change shape or shift during interaction. Company verification can appear slow, and the verification count can exceed the number of names shown.
- **Confirmed causes.** Scored results replaced pending rows rendered by a different component. Action responses also dropped pending rows before the next refresh. The All Filters picker used employers from the ranking-preview sample. The verification banner showed three recent names alongside the full run total.
- **Changes.** Pending and scored results share a card and job key. **Ignore user profile** uses indexed search and explicit filters without qualification scoring or exclusions. The company picker searches and pages through verified boards. The banner shows up to ten recent verifications, enough to name all seven in the reported case, with a link to the full paginated list for larger runs.
- **Verification speed.** A read-only queue sample contained thousands of pending tasks and a task deferred for `DAILY_BUDGET`. The scheduler shares three request slots with foreground search, allows one background request at a time, and caps live validation at 128 requests per UTC day. One board can require multiple requests. The directory now uses a compact response. Live verification throughput and residual ranking reordering still need representative measurement.
- **Verification.** The Windows `npm run check` exited 0 with 681 unit and integration tests and 25 desktop tests passing. Eight unit tests and one opt-in desktop test were skipped. Tests exercised profile-free results, lookup of a verified employer outside the ranking preview, the full newly verified list, and responsiveness under fixture collection. `npm audit --audit-level=high` reported zero vulnerabilities.

## Current regression verification (2026-11-14)

Windows, Node 24.11.1 and npm 11.6.2, synthetic fixtures only. The final `npm test` exited 1 with 637 passed, 16 failed and seven skipped; every failure belongs to the deferred #5 dispatcher or #7 progress tests. The final full Electron run exited 1 with 22 passed and one failed: `discovery-upgrade-responsiveness.spec.ts:136`, owned by #6/#8. All current-scope tests passed in these final runs.

Formatting, lint, build and the high-severity audit gate passed. Audit reported nine moderate advisories. `npm run check` exited 2 at #7's missing `DiscoveryProgressSchema` export. The earlier corpus, inventory and CLI permission timeouts did not reproduce in the focused baseline (14 tests passed) or final unit suite. One intermediate combined Electron run timed out in the existing search scenario; that scenario passed in the final full run. These results do not establish the causes of intermittent timeouts. No assertions, timeouts, isolation, policy checks or deferred tests were weakened or removed.

## Current CI limitation

The latest inspected hosted data-branch run, `43576781918`, fails Prettier on `scripts/build-lastroundai-manifest.mjs`. The generator was initially reused, formatted and verified to reproduce the supplied manifest. The user subsequently requested removal of the duplicate `data/ats` source; that folder and its now-unused generator were removed. The runtime manifest remains unchanged, with attribution beside it in `packages/job-sources/data/README.md`.

The committed tests also cover deferred Issues #5-#8. Their progress contract, pump and responsiveness expectations remain active and outside this implementation's scope. Full type checking still reports the missing `DiscoveryProgressSchema` from the deferred progress tests. No future-feature test or gate was disabled. The focused passing checks do not establish a green hosted CI run.

## Starter release verification (2026-11-14)

Windows, Node 24.11.1, npm 11.6.2; fixture traffic only. The existing directory schema/installer tests passed before implementation (36 tests including source-directory tests). Two additional release-wiring tests failed before implementation because supplied boards were absent. A full-size installation initially exceeded 30 seconds; an additive canonical-board lookup index removed repeated inventory scans. The final focused run passed 40 tests across manifest validation, full-release installation, restart, immutable releases, opt-outs, historical rollback, board identity and geographic integration. Installer batch size remains capped at 50 with cooperative yields.

`npm run format:check`, `npm run lint`, `npm run build`, and `npm audit --audit-level=high` exited 0. Audit reported nine moderate advisories. `npm run typecheck` and the final `npm run check` both exited 2 solely at the existing deferred progress-schema import. The latest complete unit/integration run reported 634 passed, 19 failed and seven skipped: 16 failures in deferred progress/pump tests and three timeouts (the 1,000-job corpus, employer inventory backfill and CLI permission persistence). On a focused rerun, CLI permission persistence passed; the corpus and inventory timeouts reproduced. The corpus timeout also occurred before implementation. Assertions and deadlines were preserved; these results do not establish the causes of the timeouts.

The four focused built Electron scenarios passed: automatic saved-company fixture collection, manual geography persistence and unsupported gaps, inferred geography, and directory pagination/search/ranking. The latest full Electron run was interrupted after six passes and a CLI failure. Both CLI scenarios and all unfinished scenarios were rerun: 15 passed and two failed (exit 1). Combined coverage across the completed and resumed scenarios is 21 passed and two failed across all 23 scenarios; this is not a single uninterrupted suite result. Both CLI scenarios passed on resume. The remaining failures are deferred discovery responsiveness (cached card not visible within 1,000ms) and the previously documented ranking-save disabled-state expectation. No unrelated CLI/ranking/pump implementation or test deadline was changed.

Interface review found no shared-schema, IPC, sink-signature or SQLite row-format changes; the added export and index are compatible additions. Code review covered consumers, release hashes, canonical matching, prior releases and preservation of existing board state; the native JSON import-attribute regression found by the full E2E loader was corrected and the app rebuilt. The supplied file's SHA-256 remains `4670c59a7e31a79f3185e20b448784f7af00fd892e4492b82d11251c86de1c4a`. These results do not establish live board availability, current employer membership accuracy, or macOS/Linux/hosted CI certification.

## Scope and directory verification (2026-11-12)

The #2/#3 boundary and integration tests pass, including country inference, scope revisions, raw-cache replay, historical closure safety, installer restart, release ordering and opt-outs. The built Windows Electron suite passed 21 scenarios and failed two: the deferred discovery responsiveness scenario and the existing ranking-editor expectation that Save becomes disabled after a weight edit. No ranking implementation was changed in this task; that failure's cause remains unisolated.

The full unit/integration suite passed 635 tests, failed 16 deferred progress/pump tests, and skipped seven existing opt-in checks. Formatting, lint and build pass. Type checking stops at the deferred `DiscoveryProgressSchema` import. The dependency audit passed its high-severity threshold and reported ten moderate advisories. No assertion, deadline or check was disabled. These Windows fixture results do not establish live source availability or hosted macOS/Linux CI success.

## Verification coverage

On 2026-11-11, this cleanup ran:

```sh
npx --no-install vitest run packages/career/src/matching-benchmark.test.ts apps/desktop/src/renderer/JobsWorkspace.test.tsx packages/job-discovery/src/source-taxonomy.test.ts packages/storage/src/discovery-controls.test.ts packages/job-discovery/src/company-scheduler.test.ts
node scripts/quality-summary.ts
```

Both commands exited 0: five test files and eleven tests passed. The provisional benchmark reproduced P@10 0.3750, NDCG@10 0.9388, recall@5 0.9500 and known hard-mismatch false-positive rate 0. These are synthetic regression results, not hiring accuracy. An initial sandbox invocation could not load the Vitest configuration because esbuild lacked parent-directory access; the successful run used the installed tools outside that restriction.

Static checks compared package scripts/engine/version, the CI matrix, ranking/parser/candidate/taxonomy constants, model version guards, attachment limits/expiry, import-worker bounds and current Jobs controls. Backup hashes, document outcomes, privacy boundaries and current local links were checked separately. No application source, tests, deployment configuration or dependencies were changed.

The full application gate, Electron UI, native microphone/vault/CLI isolation tests, live source availability, remote links, hosted CI and other operating systems were not rerun. Long retained specification/research/audit references received a scoped review, not full substantive revalidation; private coverage records state those limits. Historical reference links to retired source may remain as evidence and are accounted for privately.
