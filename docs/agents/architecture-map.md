# Architecture & Dependency Map

Machine-verified module dependency map across all Heeler deliverables. Use [navigation.md](navigation.md) to jump to a feature owner and [CONTEXT.md](../../CONTEXT.md) for domain terms.

## 1. Repository Surface Topology & CI Lanes

| Surface | Runtime / Language | CI Workflow | Verification Command |
| --- | --- | --- | --- |
| iOS App & Extensions (`Sources/`, `Tests/`) | Swift 6 / SwiftUI (iOS 18+) | [ci.yml](../../.github/workflows/ci.yml) (`macos-26`) | `make test` |
| SSH Package (`Packages/HeelerSSH/`) | Swift 6 + libssh2 / OpenSSL XCFrameworks | [ci.yml](../../.github/workflows/ci.yml) (`macos-26`) | `make test-ci-package` |
| herdr Pairing & Notification Plugin (`plugin/`) | Node.js ESM (`>=20`, CI Node 24) | [ci-node.yml](../../.github/workflows/ci-node.yml) (`ubuntu-latest`) | `cd plugin && npm run test:coverage` |
| Stateless Push Relay (`relay/`) | Cloudflare Workers / Web Standards JS (zero deps) | [ci-node.yml](../../.github/workflows/ci-node.yml) (`ubuntu-latest`) | `cd relay && npm run test:coverage` |
| Marketing Site (`landing/`) | Astro + TypeScript (Cloudflare Workers) | [landing.yml](../../.github/workflows/landing.yml) (`ubuntu-latest`) | `cd landing && npm run check && npm run build` |
| Agent & Build Tooling (`scripts/`, `docs/`) | Python 3 + POSIX sh | [agent-tools.yml](../../.github/workflows/agent-tools.yml) (`ubuntu-latest`) | `make test-tools` |

## 2. iOS / Swift Target Graph (macOS / XcodeGen)

Defined in [project.yml](../../project.yml) (committed Xcode project at `Heeler.xcodeproj`):

```text
Heeler (application, 264 Swift files)
 ├── Packages/HeelerSSH (local SPM package, 15 Swift files + pinned libssh2/OpenSSL)
 ├── GhosttyTerminal (pinned libghostty-spm Metal terminal renderer)
 ├── HeelerNotificationService (app-extension, 1 Swift file) ──► HeelerNotificationCore (6 Swift files)
 └── HeelerWidgets (app-extension, 3 Swift files) ──► HeelerActivityCore (4 Swift files)

HeelerTests (bundle.unit-test, 225 Swift files across 23 feature dirs + Support/)
 ├── Heeler, HeelerSSH, GhosttyTerminal
 └── plugin/test-vectors/*.json (shared wire fixtures)
```

`Sources/Heeler/` feature folders (domain-bucketed, max 23 direct files/dir):
- `Console/` (84 files across `Actions/` 13, `AgentDetail/` 16, `AgentList/` 12, `Attach/` 15, `Core/` 12, `Presentation/` 16)
- `Changes/` (39 files across `Diff/` 10, `GitProbe/` 10, `Model/` 10, `Views/` 9)
- `Transport/` (29 files across root core 11, `Credentials/` 10, `Wire/` 7, `Generated/` 1)
- `Settings/` (23), `Terminal/` (19), `Notifications/` (16), `Hosts/` (15), `Skills/` (8), `Support/` (8), `Pairing/` (6), `LiveActivities/` (4), `Snippets/` (4), `Attachments/` (2), `Images/` (2), `Demo/` (1), `Files/` (1).

## 3. herdr Plugin (`plugin/src/`) Module DAG

**33 ES modules · 0 import cycles · max file 280L · 100% lines / 100% functions / 96.57% branches (CI enforced).**

### Manifest Entrypoints (`plugin/herdr-plugin.toml`)
- **Startup (`[[startup]]`):** `sidebar-hook.js` -> `hook-runtime.js`, `sidebar-config.js`
- **Action (`[[actions]] pair`):** `pair-action.js` -> `hook-runtime.js`
- **Popup (`[[panes]] pair`):**
  ```text
  pair-popup.js (40L CLI wiring)
   ├── hook-runtime.js
   └── pair-popup-flow.js (280L ceremony state machine)
        ├── pair-popup-keys.js (83L pure keypress router) ──► copy-pairing-code.js, select-list.js
        ├── pair-popup-render.js (183L pure ANSI/QR views) ──► authorized-keys.js, envelope.js, pair-fatal.js, select-list.js, tailscale-ssh.js
        ├── addresses.js, host-key.js, pairing-config.js, tailscale-ssh.js
        └── pairing-session.js ──► bootstrap-key.js, authorized-keys.js
  ```
- **SSH Forced Command:**
  `pair-accept.js` -> `authorized-keys.js`, `device-key.js` (`-> host-key.js`), `hook-runtime.js`, `pairing-session.js`
- **Alert Event Hook (`[[events]]`):**
  ```text
  notify-hook.js (251L)
   ├── hook-runtime.js (shared event parsing, herdr CLI runner, atomic writes, retryable relay POST)
   ├── notification-envelope.js ──► seal-envelope.js
   ├── notification-config.js, sidebar-config.js, display-text.js, session.js
  ```
- **Live Activity Event Hook (`[[events]]`):**
  ```text
  activity-hook.js (150L orchestrator)
   ├── hook-runtime.js
   ├── activity-store.js (state, claims, herdr queries) ──► activity-state.js, display-text.js, hook-runtime.js
   ├── activity-delivery.js (device store, size-fitting ladder, relay POST) ──► activity-envelope.js (──► seal-envelope.js), activity-rows.js, display-text.js, hook-runtime.js, session.js
   └── activity-state.js, notification-config.js, session.js, sidebar-config.js
  ```

## 4. Push Relay (`relay/src/`) Module DAG

**5 pure Web-Standard ES modules · 0 import cycles · 0 `node:*` imports · 0 dependencies · max file 234L · 100% lines / 100% branches / 100% functions (CI enforced).**

```text
worker.js (165L routing, config, rate limits, createRelay + default export)
 ├── validation.js (234L alert + liveactivity validation, APNs body builder)
 ├── apns-client.js (58L APNs HTTP/2 forwarding & verdict relay)
 ├── apns-jwt.js (87L ES256 provider JWT signer & cache)
 └── rate-limit.js (60L fixed-window IP/token limiter)
```

## 5. Marketing Site (`landing/src/`) Component Graph

- `pages/index.astro` -> `layouts/Layout.astro` (`SiteHeader`, `SiteFooter`), `Hero` (`Badge`, `IpadShowcase`), `Features`, `Connect`, `Security`, `Faq`, `Cta`
- `pages/ipad.astro` -> `layouts/Layout.astro`, `IpadScreenshot`, `data/ipad-screens.ts`
- `pages/404.astro` -> `layouts/Layout.astro`, `Button`

## 6. Cross-Surface Wire Contracts

- **herdr JSON API:** [herdr-schema.json](../../scripts/herdr-schema.json) -> [generate-wire-types.py](../../scripts/generate-wire-types.py) -> `Sources/Heeler/Transport/Generated/HerdrAPITypes.swift` (drift-checked in `ci-node.yml`).
- **Pairing, Notifications, Live Activities & Sidebar Layout:** `plugin/test-vectors/*.json` consumed by both Swift `HeelerTests` and Node `plugin/test/` in lockstep with [live-activity-contract.md](live-activity-contract.md).
