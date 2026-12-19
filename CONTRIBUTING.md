# Contributing to Rovdo

Rovdo v0.3.8 is a development preview with Phase 4 in progress. Deterministic discovery, profile imports, ranking, optional model/CLI chat and scoped browser tasks are available. Keep changes focused on an agreed milestone and preserve the separation between Electron main, preload, renderer, and shared contracts.

## Setup

Use Node.js 24 LTS and npm 11, clone the repository, then run:

```sh
npm ci
npx playwright install chromium
npm run dev
```

The root is an npm workspace. Run checks from the repository root. On Windows, use `npm.cmd` / `npx.cmd` if PowerShell blocks the corresponding script shims; do not change execution policy for setup. Do not install separate dependency trees in individual workspaces. Pin direct dependency versions and include lockfile updates when dependencies change.

## Changes and tests

1. Write a failing test for the intended behavior before implementing functionality.
2. Implement the smallest change that satisfies the contract and current milestone.
3. Use synthetic fixtures; keep live accounts, applicant data, API keys, browser profiles, and private design material out of the repository.
4. Run `npm run check` and `npm audit --audit-level=high` before submitting a change.
5. Describe the problem, resulting behavior, test evidence, and material limitations in the pull request. Use descriptive commits for independently working stages.

Unit tests live next to source files. Desktop E2E tests live in `tests/e2e` and run against compiled bundles. Linux needs Electron system libraries and a graphical session or `xvfb-run`; see the platform setup below. Automated tests must never submit real applications, send outreach, delete mail, or create third-party accounts.

Provider tests use injected fetch fixtures with the official SDKs. The desktop acceptance flow uses an explicit loopback server and a unique synthetic OS-vault entry, verifies restart persistence, and removes the credential. Never add a renderer read-key method or a test-only authentication bypass to the production app. Linux E2E needs an isolated D-Bus session and unlocked Secret Service vault as shown in the platform setup below and CI.

## Architecture boundaries

- Keep renderer code free of Node, Electron imports, secrets, storage access, and privileged service dependencies.
- Expose specific preload methods with validated inputs and outputs. Do not expose generic IPC, shell execution, or arbitrary filesystem operations.
- Treat all model output, web content, and inbound IPC as untrusted. Schema validation does not replace action authorization.
- Use enumerated diagnostic metadata. Never add unrestricted message, error, URL, document, or credential payloads to logs.
- Add integrations and dependencies only when the current milestone requires them. Document public behavior accurately; distinguish available features from plans.

## Security reports

Follow [SECURITY.md](SECURITY.md). Do not publish secrets, personal data, or active exploit details in a public issue.

Contributions are made under the project's Apache-2.0 license.

## Approved application snapshots

`@rovdo/career` exports `buildApprovedApplicationContext`; shared contracts export `ApprovedApplicationContextSchema` and `validateApprovedApplicationContext`. Preparation accepts a stored profile, selected job, ranking configuration, template ID/version/content SHA-256, and explicit approval selections. Qualification IDs are section-prefixed (for example, `skills:typescript`); fact IDs remain their stored IDs. Unknown IDs are rejected. Unverified, unsupported, sensitive or conflicting selections are omitted with reasons. Names and contacts are included only when explicitly selected.

Use the asynchronous validator at consumption boundaries. It checks evidence, claim and snapshot hashes. The Phase 4.1 `documentInputs` bridge previews stored selections and confirms the exact reviewed digest. Electron main checks current inputs again inside the write transaction and records the confirmed snapshot locally. Later document operations should use the main-process `requireFreshContext` method with a persisted snapshot ID. Preserve historical profiles and immutable preset weights, and version behavioral policies and cache keys when matching changes.

The Phase 4.3 `documentDrafts` bridge creates deterministic plans from confirmed snapshot IDs, lists the allowed field assertions, creates edited immutable revisions, and retrieves historical revisions. Optional model assistance requires a separate exact payload and budget preview and one-use confirmation. The Phase 4.4 `documentRender` bridge renders a stored revision, returns its manifest, and retrieves a single bounded PNG preview by page number. Both bridges use main-owned IDs and strict shared command/result schemas. Phase 4.5 extends the render bridge with job-specific history, revision context, exact-manifest approval and approved-format export. Main validates the revision and both artifact hashes, checks freshness again after the native save dialog, and writes through a same-directory temporary file. Set `ROVDO_DISABLE_DOCUMENT_EXPORT=1` to disable new approvals, exports and the job entry while retaining history.

The generated DOCX subset uses versioned Letter-size templates with embedded Noto Sans regular and bold fonts. The isolated converter reads its own DOCX bytes, prints them using the existing Playwright Chromium installation, and verifies/rasterizes the resulting PDF using pinned PDF.js browser modules. Build copies the fonts, their OFL license, and the PDF.js modules into the private main-process output directory. Template revisions bind page geometry, font hashes and rendering/preview versions. A newly versioned template requires fresh input approval; historical records remain readable. To roll back document actions while retaining history, set `ROVDO_DISABLE_DOCUMENT_DRAFTS=1` or `ROVDO_DISABLE_DOCUMENT_RENDER=1` at launch. `ROVDO_DISABLE_DOCUMENT_ASSISTANCE=1` independently disables model assistance. See [verification and platform scope](MISMATCH.md#phase-44-local-conversion-engine-selection-2026-12-19).

## Reading the code

Start at [Electron main](apps/desktop/src/main/index.ts), the application composition root. It constructs the stores and services, wires validated IPC, creates the isolated window, and coordinates shutdown. [Preload](apps/desktop/src/preload/index.ts) exposes the narrow capability API declared in [shared contracts](packages/shared/src/index.ts). [App](apps/desktop/src/renderer/App.tsx) owns the renderer shell and navigation. Renderer components cannot import privileged services directly.

Follow an end-to-end workflow through these modules:

| Workflow | UI and orchestration | Business rules and IO |
| --- | --- | --- |
| Jobs | `JobsWorkspace` / `JobsScope` / `JobsCollection` -> `career-service` | `job-discovery` schedules `job-sources` reads; `CareerStore` persists/searches; `career` ranks deterministically |
| Profile import | `ProfileIntelligence` -> `intelligence-service` -> `profile-file`/`profile-worker` | `profile-import` decodes and proposes records; `ImportReview` obtains approval before an atomic profile merge |
| Ranking | `JobsRanking` / `RankingEditor` -> intelligence and career commands | `candidate.ts` reconciles history, `requirements.ts` parses postings, and `scorer-v2.ts` applies the selected immutable or custom configuration |
| Models/chat | `Models`/`Chat` -> `byok-ipc` -> `ByokService` | `providers` normalizes streams/tools/usage; network policy and the OS vault stay in privileged code |
| Browser | `BrowserRun` -> `browser-service` | `BrowserRuntime` persists the policy/approval loop; `BrowserWorker` executes scoped semantic DOM actions |
| Appearance | `appearance.ts` -> intelligence appearance command | `tokens.css` supplies semantic values; base/feature styles precede `workspace.css` refinements |

Keep policy and persistence distinct: schemas validate shape, services authorize and coordinate, pure career helpers calculate results, and stores transact durable changes. Comments next to evidence aggregation, approval consumption, import merging, retry limits and cache identity explain the invariants that connect these layers. Co-located test names describe expected behavior; `tests/e2e` exercises the compiled desktop boundaries with fixtures.

## Readability and formatting

Use module comments to explain responsibility and trust boundaries. Add function/inline comments for non-obvious decisions, units, failure recovery and invariants; avoid narrating every assignment or duplicating a clear name. Update comments when behavior changes, and keep private design documents and applicant information out of source comments.

The repository uses two-space formatting, single-quoted JavaScript/TypeScript, a 100-column target and LF line endings. The committed Prettier configuration also covers CSS. A pinned, on-demand formatter avoids changing runtime or development dependencies:

```sh
npx --yes prettier@3.6.2 --check "apps/desktop/src/**/*.{ts,tsx,css}" "packages/*/src/**/*.ts" "tests/**/*.{ts,tsx}" "scripts/*.{mjs,ts}" "*.{js,ts}" .prettierrc.json
```

Replace `--check` with `--write` to format. The formatter must be cached or downloaded on first use; `--offline` can be passed through npm exec when cached. Generated bundles, dependencies, private `/docs`, lockfiles, artifacts and the separate roadmap file are excluded. Keep JSON manifests valid; explain their design rationale in contributor guidance instead of adding unsupported JSON comments. Preserve JSX text spacing when reformatting and run the regression gate after broad formatting changes.

The automated source/workflow formatting gate is `npm run format:check` and is included in `npm run check` and CI. CI helper TypeScript files and their tests are covered by the normal static/unit gates. Run `npm run benchmark:matching` to regenerate the synthetic matching report; see [QUALITY.md](QUALITY.md) for rubric, baseline provenance, metrics and limitations. Never recapture the frozen baseline to accommodate a failing regression.

## Development commands and platform setup

| Command              | Purpose                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `npm run dev`        | Build and open the desktop application                                                     |
| `npm run build`      | Compile renderer, main process, preload and bounded import worker into `apps/desktop/dist` |
| `npm run lint`       | Lint source and configuration with zero warnings allowed                                   |
| `npm run typecheck`  | Check strict TypeScript contracts                                                          |
| `npm test`           | Run Vitest unit and boundary tests                                                         |
| `npm run test:watch` | Run unit tests in watch mode                                                               |
| `npm run test:e2e`   | Verify Electron isolation, native-vault use, settings restart, and mock-provider chat      |
| `npm run check`      | Run formatting, lint, typecheck, unit/integration tests, build, and Electron E2Es                                  |

Build before running E2E tests directly. Playwright drives Electron and isolated Chromium fixtures; install Chromium with `npx playwright install chromium`. Tests use synthetic credentials in the real OS vault and remove them afterward. Provider HTTP responses are mocked or served by an explicit loopback fixture; no paid provider requests are made. On headless Linux, install system libraries and run an isolated D-Bus/keyring session with a virtual display:

```sh
npx playwright install-deps chromium
sudo apt-get install gnome-keyring zenity dbus-x11 libdbus-1-3
dbus-run-session -- sh -c 'printf "rovdo-ci-fixture\n" | gnome-keyring-daemon --unlock --components=secrets; xvfb-run --auto-servernum npm run check'
```

CI is configured for Windows, macOS and Linux, plus a dependency audit. A configured matrix is not evidence of a successful hosted run; verify actual results before release.


## Project structure

```text
apps/desktop/         Electron main, sandboxed preload, React renderer
packages/shared/      Zod contracts, shared types, error codes
packages/agent-core/  Policy, approvals, bounded browser loop, safe diagnostics
packages/browser-worker/ Disposable Chromium sessions and semantic DOM tools
packages/career/      Versioned requirements, eligibility, taxonomy and pure ranking
packages/profile-import/ Bounded document, LinkedIn archive and public GitHub imports
packages/job-sources/ ATS/API/feed/list/index adapters and source capability registry
packages/job-discovery/ Saved polling, qualification queries and resumable global collection
packages/providers/   Provider-independent gateway and official SDK adapters
packages/storage/     SQLite WAL settings, run checkpoints, jobs and FTS5
tests/e2e/            Electron, vault, browser and career checks with synthetic data
scripts/              Build and launch helpers
.github/workflows/    Cross-platform CI
```

The stack is Electron, React, TypeScript, Vite, Zod, Vitest, and Playwright Test. Runtime and tooling versions are pinned in the workspace manifests and lockfile. Additional modules will be introduced with their development milestones.


## Documentation maintenance

[README.md](README.md) is the short public entry point; [USER_GUIDE.md](USER_GUIDE.md) owns usage instructions. [QUALITY.md](QUALITY.md) owns benchmark methods and limitations; [MISMATCH.md](MISMATCH.md) records implementation discrepancies and verification scope. Use the [glossary](GLOSSARY.md) consistently.

Keep internal architecture, specification, research, audit logs and historical evidence in Gitignored `docs/`. Public build/setup instructions must stand alone. Never publish private material through source comments or tracked documentation. Preserve original evidence before removing historical documentation; do not treat old test counts as current verification.
