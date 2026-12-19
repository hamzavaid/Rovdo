# Security policy

Rovdo is an early development preview. There are no supported production releases or signed installers yet. Security fixes target the current main branch.

## Reporting a vulnerability

Use GitHub's **Security → Report a vulnerability** option when available. If private reporting is unavailable, contact the repository maintainer through the contact information on their GitHub profile to arrange a private channel. A public issue may request a private reporting channel, but should not contain exploit details.

Include the affected commit, operating system, a minimal reproduction with synthetic data, expected behavior, observed impact, and relevant redacted diagnostics. Never include API keys, passwords, cookies, resumes, or other personal data. Response times are not guaranteed during early development.

## Current security boundary

The desktop uses a sandboxed renderer with context isolation, specific validated preload methods, sender/main-frame checks, restricted local assets, and blocked renderer egress. Main-process SDK adapters handle model requests; no provider or vault module is importable by the renderer.

API keys enter through native password dialogs and persist only in the OS credential vault. The renderer receives credential status, never key values. SQLite stores nonsecret settings and numeric usage; chat stays in memory. SDK logs/tracing are disabled, errors are translated to fixed codes, and known credentials echoed across response fragments are redacted. Transient main-process/native memory necessarily holds credentials during authorized operations; no heap snapshots or raw error exports are collected by Rovdo.

Provider network controls restrict requests to the configured base path, validate and pin DNS destinations, reject redirects, preserve TLS verification, and permit HTTP only for explicit loopback-compatible endpoints. Provider streams and tool arguments have resource limits. Chat exposes the read-only `workspace_info` tool; later turns must match the visible, approved conversation revision. Tool traces are request-scoped, not hidden future chat history.

The browser runtime uses isolated sandboxed Chromium contexts and validated origin-scoped actions. Observation redaction removes input-like content before checkpoints and model payloads. Navigation and page network traffic remain policy-controlled; sensitive actions require explicit approval, and unsupported submission/upload/login capabilities are blocked. Observable completion assertions do not establish semantic completion of arbitrary real-world tasks. Job collection follows source permissions, robots policy and per-origin cooldowns; an unavailable source is not a successfully searched source.

Document and browser workers provide process separation, timeouts and resource bounds. Node processes and third-party native libraries run with the user's privileges: they are not OS security sandboxes against a compromised executable. CLI inference is main-process only, allowlisted, bounded and explicitly approved. Codex is restricted to the specifically verified interface/version and isolated configuration/tool settings; unsupported versions/modes fail closed. CLI-managed authentication is not copied into Rovdo. Remote CLI providers may transmit prompts and charge under their own subscriptions; unknown costs are not reported as free.

Candidate profiles, job evidence, document revisions, rendered artifacts and settings are local plaintext SQLite, while API keys use the OS credential vault. Protect local account access, backups and exports accordingly. Optional PII redaction is heuristic and does not guarantee anonymization; review the disclosed outbound payload and destination before consent. Content hashes establish reproducibility and modification detection, not authenticity or an approval signature. Approved application snapshots contain only explicitly selected supported claims and record deterministic eligibility uncertainty. Main resolves the persisted confirmation and rechecks current inputs before authorizing a local draft or render operation.

Application-document model assistance shares the exact reviewed selection payload, with contact and identity material held locally, after one-use consent bound to configuration, destination, revision and spending limit. Provider tools are disabled. The same deterministic field, wording and citation validation governs manual and model selections. The document converter receives only main-owned canonical revisions, creates a private scoped process/profile, and uses an offline sandboxed Chromium context. Every browser resource is fulfilled from the fixed local asset set or blocked. It accepts the exact generated OOXML subset, verifies text, layout and hashes, and atomically stores the complete artifact set with previews from its PDF bytes. The preload surface provides typed IDs, a manifest and one bounded preview image per request. Native export and explicit rendered-revision approval belong to Phase 4.5.

Changes that expand IPC, network access, filesystem access, dependencies, permissions, or logging require explicit tests for the expanded boundary. Live external submissions and destructive actions must not be used in automated verification.


### Chat sharing and selected-content capabilities

CLI sharing approval is stored as chat/selected-content permissions bound to a SHA-256 identity of the detected executable metadata, version, effective model and reviewed tool-isolation policy. No CLI credentials are copied. Matching trust survives restarts; identity changes invalidate it. Failed probes block inference until re-tested. CLI-managed account changes are opaque and require user revocation when appropriate. Sharing permission grants no browser, shell or filesystem tools. Existing browser action approvals are independent.

Only the owning main frame can invoke strict native-picker, release, permission and dictation commands. The renderer cannot provide filesystem paths or executables. Random attachment capabilities refer to bounded, expiring in-memory text snapshots; native paths are withheld. Symlinks/junctions and hidden entries are rejected/skipped, traversal and extraction are bounded, and files are checked for replacement during reads. Selected documents reuse the bounded worker; selection is not an OS sandbox against compromised native libraries. Attachment text is untrusted model input, never executable instructions. The visible outbound preview and main-process committed transcript include identical snapshot content. Revocation clears the affected conversation, preventing previously attached content from being silently reused.

Optional Windows dictation launches fixed application-owned recognition code through the bounded main-process runtime only after consent. It uses a local installed recognizer and creates no audio file or network transcription request. Cancellation, navigation and shutdown stop its process tree. Electron renderer media/device permissions remain denied. Transcription remains draft text until explicitly sent.

Public company discovery uses fixed keyless CDX/index providers, never renderer-supplied search endpoints. Archive content is not treated as live job evidence. Retired source tasks are blocked and their jobs remain stored; active collection uses the existing pinned-DNS, TLS, robots and per-origin cooldown boundary.
