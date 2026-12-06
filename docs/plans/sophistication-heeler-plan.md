# Heeler Sophistication Checkpoint Plan

![Heeler Before vs Target Architecture and Coverage](../images/sophistication-before-after.png)

## 1. Objective & Verified Scope Boundary

Bring `jeffscottward/Heeler` to a canonical sophistication checkpoint across every surface that can be deterministically built, tested, and verified on Linux and Ubuntu GitHub Actions:

- **In scope (100% locally & CI verifiable):**
  1. **Graphify-style architecture & dependency map** (`docs/agents/architecture-map.md`, linked from `docs/agents/navigation.md` and validated by `make test-tools` / `scripts/check-agent-docs.py`).
  2. **Node herdr plugin (`plugin/`)**: decompose monolithic entrypoints (`pair-popup.js` 545L, `activity-hook.js` 517L, `notify-hook.js` 350L), extract shared hook runtime (`hook-runtime.js`), preserve all `herdr-plugin.toml` commands and SSH `ForceCommand` (`pair-accept.js`) behavior, and push all `plugin/src/*.js` modules to 100% line & 100% function coverage with high deterministic branch coverage enforced via CI.
  3. **Cloudflare Push Relay (`relay/`)**: decompose `worker.js` (396L) into `validation.js`, `apns-client.js`, and `worker.js` using pure Web/Cloudflare Workers APIs (zero `node:*` imports, zero external npm dependencies), and push `relay/src` to **100% lines / 100% branches / 100% functions** enforced via CI.
  4. **CI coverage gate (`.github/workflows/ci-node.yml` + `package.json`)**: enforce Node 24 native `--experimental-test-coverage` minimum thresholds in `test:coverage` while keeping `npm test` Node >=20 compatible.
  5. **`README.md` refresh**: keep concise and accurate, adding a verified **Directory Structure** tree matching the actual repository layout.
  6. **Landing site (`landing/`) audit**: verify `npm ci && npm run check && npm run build` stays green with zero warnings/errors and zero unreferenced components.

- **Out of scope (explicitly guarded):**
  - **`Sources/`, `Tests/`, `Packages/HeelerSSH/`, `Heeler.xcodeproj/`, `project.yml`**: macOS/Xcode/XcodeGen-only Swift targets. Editing Swift files without a Swift compiler or `xcodegen` cannot be verified locally and risks desynchronizing `Heeler.xcodeproj` (`check-test-target-membership.py`). Their structure and target graph are accurately mapped in `docs/agents/architecture-map.md`.
  - **`plugin/test-vectors/` and `Sources/Heeler/Transport/Generated/`**: shared cross-language contracts locked to Swift + `herdr-schema.json`; kept untouched so Swift/Node wire parity stays exact.
  - **`scripts/` and `Makefile`**: already covered by `make test-tools`; modifying `scripts/**` or `Makefile` triggers the 44-minute `macos-26` `ci.yml` lane. Audited for dead files (`scripts/notification-tracer.sh` is an intentional documented manual tracer tool, not dead code).

## 2. Architecture & Modularization Design

### 2.1 `plugin/src/` Acyclic Module Split

All CLI entrypoints use a shared symlink-safe `isMainModule(metaUrl)` helper in `hook-runtime.js` (guarding `Boolean(process.argv[1])` and comparing `pathToFileURL(realpathSync(process.argv[1])).href === metaUrl` with a safe fallback when `realpathSync` fails) so direct CLI execution (including symlinked herdr installs) and unit-test imports both behave identically.

| Current File | Target Modules (all < 270L, 0 cycles) | Preserved Entrypoint / Invariant |
| --- | --- | --- |
| `pair-popup.js` (545L, 0% cov) | `pair-popup-render.js` (pure ANSI views + QR formatter taking injectable `stdout`/`QRCode`), `pair-popup-flow.js` (dependency-injected state machine & ceremony lifecycle testable headlessly in CI without a real TTY), `pair-popup.js` (thin CLI wiring with `isMainModule` guard + non-TTY exit check, <80L) | `herdr-plugin.toml` `node src/pair-popup.js` unchanged |
| `activity-hook.js` (517L, 64.8% br) | `hook-runtime.js` (shared `isMainModule`, `parseStatusEvent` preserving optional `workspaceId`/`title` fields, `runHerdr`, `requireEnv`, `writeAtomic`, `postRelayPush` with explicit `handleRelayOrigin413` option, shared constants), `activity-store.js` (state, claims, herdr queries), `activity-delivery.js` (size-fitting ladder, device store/prune, `deliver`), `activity-hook.js` (thin `runActivityHook` + CLI main, <130L) | `herdr-plugin.toml` `node src/activity-hook.js` unchanged; relay-origin 413 returns `"too_large"` to drive size ladder; all 398 existing tests pass verbatim |
| `notify-hook.js` (350L, 69.6% br) | Reuses `hook-runtime.js` (`handleRelayOrigin413: false`, preserving HTTP 413 as a non-retryable error); exports `runNotifyHook` & helpers; `notify-hook.js` drops to <220L | `herdr-plugin.toml` `node src/notify-hook.js` unchanged |
| `pair-accept.js` (146L, 91.8% L) | Keep single-file SSH `ForceCommand` entrypoint (`authorized-keys.js` invokes `src/pair-accept.js`); export testable runner guarded by `isMainModule` or close remaining CLI edge branches (`missing args/HOME`, `expired under lock`, `locked write error`) | Forced-command invocation and exit/JSON protocol unchanged |
| `pair-action.js` (21L, 0% cov) & `sidebar-hook.js` (12L, 75% L) | Export `runPairAction` / `runSidebarHook` guarded by `isMainModule` so both unit tests and direct CLI invocation work identically | `herdr-plugin.toml` commands unchanged |

### 2.2 `relay/src/` Acyclic Module Split

All `relay/src/` modules MUST remain **Cloudflare Workers runtime compatible**: pure Web Standard APIs only (`TextEncoder`, `Response`, `URL`, `fetch`, `crypto.subtle`), **zero `node:*` imports**, and **zero external npm dependencies** (`ci-node.yml` runs `npm test` / `npm run test:coverage` in `relay/` without `npm ci`).

| Current File | Target Modules (all < 180L, 0 cycles) | Preserved Invariant |
| --- | --- | --- |
| `worker.js` (396L, 97.7% L) | `validation.js` (`validatePush`, `validateActivity`, `validCounts`, `buildLiveActivityApnsBody`, limits), `apns-client.js` (`APNS_HOSTS`, `forwardToApns`, status/error relay), `worker.js` (config, `clientIp`, rate limiting, routing, named `export function createRelay()` + `export default createRelay()`, <160L) | Both named `createRelay` and default export preserved; all 88 existing relay contract tests pass verbatim |

### 2.3 Dead-Code & Unused-Export Cleanup

- Audit unused exports in `plugin/src/` (`activity-envelope.js`, `envelope.js`, `notification-envelope.js`): keep constants that form public protocol contracts (`PAIRING_CODE_PREFIX`, `PAIRING_CODE_VERSION`, `ACTIVITY_ENVELOPE_VERSION`, `ACTIVITY_AAD`, `NOTIFICATION_ENVELOPE_VERSION`, `canonicalActivityPlaintext`) and cover them in unit tests rather than breaking public module APIs; remove any truly dead internal code found during refactoring.
- Keep `scripts/notification-tracer.sh` (documented manual tracer for deployed relay) and `output/` / `.testloop/` (App Store mockup pipeline and QA reports) intact after verifying each is active.

## 3. Coverage Ratchet & CI Gate

- **Import-completeness guard (anti-blind-spot):** Add a test in `plugin/test/` and `relay/test/` asserting every `src/*.js` file is loaded during the test run so no newly added or untouched module can silently escape V8 coverage.
- **Remaining gap-closing targets in `plugin/src/`:** In addition to refactored entrypoints, close all uncovered lines/branches in `copy-pairing-code.js`, `pair-accept.js`, `device-key.js`, `authorized-keys.js`, `pairing-session.js`, `activity-state.js`, `activity-envelope.js`, and `envelope.js`.
- **Determinism requirement:** Run `npm run test:coverage` 3 consecutive times in both `plugin/` and `relay/` to confirm deterministic coverage with zero flakiness before finalizing branch thresholds.
- **`relay/`**: `npm run test:coverage` enforces `--test-coverage-include='src/**' --test-coverage-lines=100 --test-coverage-branches=100 --test-coverage-functions=100`.
- **`plugin/`**: `npm run test:coverage` enforces `--test-coverage-include='src/**' --test-coverage-lines=100 --test-coverage-functions=100 --test-coverage-branches=<verified deterministic integer floor, target >=95%>`.
- **`.github/workflows/ci-node.yml`**: switch `plugin-test` and `relay-test` from `npm test` to `npm run test:coverage` (Node 24) so regressions fail CI immediately. Never add coverage exclusions or weaken thresholds.

## 4. Documentation & Architecture Map

- **`docs/agents/architecture-map.md`**: complete cross-surface dependency map covering Swift targets, `Packages/HeelerSSH`, `plugin/src` DAG, `relay/src` DAG, `landing/src` structure, `scripts/` tooling, and cross-language wire contracts. Linked from `docs/agents/navigation.md`.
- **`README.md`**: concise, accurate, adding a verified **Directory Structure** tree and links to `docs/agents/architecture-map.md` and sibling package READMEs. Every relative path/link in `README.md` will be verified by an automated local path-existence check (since `scripts/check-agent-docs.py` only scans `CLAUDE.md`, `CONTRIBUTING.md`, `docs/agents/**`, and `docs/adr/**`).

## 5. Open Tensions & Disagreements (AMS)

1. **Swift monoliths vs Linux-only verification boundary:**
   - *Tension:* The largest files in the repository are Swift files (`SessionDriver.swift` 5,407L, `HeelerSSHTransport.swift` 2,930L, `ConsoleView.swift` 2,373L), yet this environment runs Ubuntu Linux x64 with no Swift compiler, no Xcode, and no `xcodegen`.
   - *Resolution:* Do NOT make uncompilable, unverified Swift edits or risk `Heeler.xcodeproj` drift, and do NOT modify `Makefile` or `scripts/**` (both trigger `ci.yml` `macos-26`). Apply full modularization, dead-code cleanup, and 100% coverage gating to every locally verifiable runtime surface (`plugin/`, `relay/`, `landing/`, `docs/`, `README.md`, `ci-node.yml`), and document the Swift target boundaries honestly in `docs/agents/architecture-map.md`.
2. **Strict `engines.node >= 20` vs Node 24 coverage threshold CLI flags:**
   - *Tension:* Putting `--test-coverage-lines=100` directly into `"test"` could break contributors running older Node 20.x locally, whereas omitting it from CI leaves no coverage gate.
   - *Resolution:* Keep `"test": "node --test"` compatible with Node >=20, add `"test:coverage"` using Node 24 native threshold flags, pair it with the `src/*.js` import-completeness test, keep `relay/` strictly zero-dependency, and run `npm run test:coverage` in `ci-node.yml` (pinned to `node-version: 24`).
3. **Subprocess-only hook tests vs direct module unit tests:**
   - *Tension:* Existing `activity-hook.test.js` and `notify-hook.test.js` spawn `node src/...` subprocesses, which verify real CLI behavior end-to-end but cannot easily exercise internal retry/error/abort/edge branches deterministically.
   - *Resolution:* Keep every existing subprocess integration test untouched AND add direct unit tests against extracted modules (`hook-runtime.js`, `activity-store.js`, `activity-delivery.js`, `pair-popup-render.js`, `pair-popup-flow.js`, `validation.js`, `apns-client.js`, plus `pair-action.js`, `sidebar-hook.js`, `pair-accept.js`, and the 6 remaining plugin modules).
4. **Unused public protocol constants vs dead-code removal:**
   - *Tension:* Static import scanning flagged `ACTIVITY_ENVELOPE_VERSION`, `ACTIVITY_AAD`, `canonicalActivityPlaintext`, `PAIRING_CODE_PREFIX`, `PAIRING_CODE_VERSION`, and `NOTIFICATION_ENVELOPE_VERSION` as unused across `src/` and `test/`.
   - *Resolution:* These are public protocol specification constants/functions exported by library modules for consumers and cross-language audits; preserve and explicitly test them rather than deleting stable protocol exports.

## 6. Verification & Acceptance Checklist

- [ ] `docs/agents/architecture-map.md` created, linked from `docs/agents/navigation.md`, and passes `make test-tools`.
- [ ] Zero JS modules >300L in `plugin/src/` and `relay/src/`; zero import cycles verified by static graph check; zero `node:*` imports in `relay/src/`.
- [ ] `plugin` `npm run test:coverage` passes 3 consecutive times with 100% lines & 100% functions (and deterministic branch floor >=95%), every `plugin/src/*.js` imported & measured, all 398 existing tests + new tests green.
- [ ] `relay` `npm run test:coverage` passes 3 consecutive times with 100% lines, 100% branches, 100% functions, every `relay/src/*.js` imported & measured, all 88 existing tests + new tests green.
- [ ] `landing` `npm ci && npm run check && npm run build` passes with 0 errors/warnings.
- [ ] `scripts/generate-wire-types.py --check --schema scripts/herdr-schema.json` reports `up to date`.
- [ ] `README.md` includes concise, accurate Directory Structure tree with all relative links verified locally.
- [ ] Commits and PR title/body pass `bash .github/scripts/check-co-authors.sh main HEAD`, `check-commit-msg.sh`, and `check-pr-attribution.sh` (zero attribution trailers or emails).
- [ ] Independent edge-case test pass, plan-vs-implementation drift report, and fresh-context SHA-bound code review pass cleanly.

## 7. Goldfish Consolidated Review Resolution Log

- **Review mode:** Consolidated report with all review rubrics (auto-selected per standing rule).
- **Disposition counts:** `PROPOSE FIX`: **6** (`GF-01`..`GF-06`, all auto-accepted and applied above); `CONTEST`: **1** (`GF-07`, noted — internal jargon trimmed and `landing` `npm ci` made explicit); `DECLINE`: **0**; `ESCALATE`: **0**.
