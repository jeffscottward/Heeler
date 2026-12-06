# Heeler Directory-Tree & Modularization Sweep Plan

![Before vs After Directory-Tree Sweep](tree-sweep-heeler-before-after.png)

## 1. Full Directory-Tree Audit (1,218 Tracked Files)

### Top-Level Inventory
- **Root files (14):** `.gitattributes`, `.gitignore`, `AGENTS.md`, `CHANGELOG.md`, `CLAUDE.md`, `CONTEXT.md`, `CONTRIBUTING.md`, `LICENSE`, `Makefile`, `PRIVACY.md`, `README-zh.md`, `README.md`, `lefthook.yml`, `project.yml`. Clean and minimal; no misplaced scratch files.
- **Top-level directories (12):** `.github/`, `.testloop/`, `Heeler.xcodeproj/`, `Packages/`, `Sources/`, `Tests/`, `docs/`, `landing/`, `output/`, `plugin/`, `relay/`, `scripts/`.
- **`output/` audit:** Contains 33 tracked files under `output/app-store/{ipad-13,iphone-6.9}/` (Python mockup generators `compose_mockups.py`, generated dark backgrounds, simulator capture sources, SHA-256 `manifest.json`, and App Store Connect PNG exports; local `.zip` archives are already excluded in `output/app-store/.gitignore`). `scripts/test-run-with-timeout.sh` enforces that `output/**` is excluded from macOS CI triggers, `output/app-store/iphone-6.9/compose_mockups.py` resolves repo root relative to `output/app-store/iphone-6.9/`, and `README.md` already documents `output/`. **Disposition:** verified active marketing asset pipeline with zero build/scratch artifacts; keep in place.
- **`.testloop/` audit:** 6 concise QA run reports under `.testloop/reports/`; scratch artifacts already excluded in `.gitignore`. Keep intact.

### Sibling Near-Duplicates & Overlapping Buckets
- **Exact or normalized/plural-singular near-duplicate sibling directories:** **0** currently exist across all 1,218 tracked files.
- **Overlapping bucket found:** `scripts/testdata/` (1 file: `gate-2f50170.log`) overlaps with sibling `scripts/fixtures/` (test fixtures & harness helpers). **Action:** move `scripts/testdata/gate-2f50170.log` → `scripts/fixtures/gate-2f50170.log`, remove `scripts/testdata/`, and update the 2 references in `scripts/test-run-ci-ios-tests-guards.sh`.

### Oversized Flat Directories (> 25 Direct Files, Excluding Vendored Headers)
| Directory | Before | Action | After (max direct files/dir) |
| --- | ---: | --- | ---: |
| `Tests/HeelerTests/` | 199 (+ `Support/` 26) | Mirror `Sources/Heeler/` feature domains | 17 max across 23 feature subdirs (+ `Support/`, 24 leaf dirs total) |
| `Tests/HeelerTests/Support/` | 26 | Keep intact (cohesive test doubles/fixtures pinned by `LocalSSHTestEnvironment.swift`, `test-native-test-lifecycle.py`, `test-check-test-target-membership.py`, `run-ci-ios-tests.sh`) | 26 (retained) |
| `Sources/Heeler/Console/` | 84 | Split into 6 cohesive domain subdirs | 16 max (`Actions` 13, `AgentDetail` 16, `AgentList` 12, `Attach` 15, `Core` 12, `Presentation` 16) |
| `Sources/Heeler/Changes/` | 39 | Split into 4 cohesive domain subdirs | 10 max (`Diff` 10, `GitProbe` 10, `Model` 10, `Views` 9) |
| `Sources/Heeler/Transport/` | 28 (+ `Generated/` 1) | Extract `Credentials/` (10) & `Wire/` (7) | 11 core + `Credentials/` 10 + `Wire/` 7 + `Generated/` 1 |
| `scripts/` | 36 | Consolidate `testdata/` → `fixtures/`; keep `test-*` co-located; add 2 hygiene scripts | 38 (co-located with `Path(__file__).with_name(...)` tests & CI entrypoints) |
| `plugin/src/` & `plugin/test/` | 33 / 28 | Keep intact (PR #1 acyclic DAG, `herdr-plugin.toml` & Swift E2E pinned paths) | 33 / 28 (0 import cycles, 100% line/func coverage) |
| `Packages/HeelerSSH/.../openssl` | 144 x 2 | Out of scope (vendored `COpenSSL.xcframework`, never modified) | unchanged |

## 2. Target Structural Layout

### `Sources/Heeler/` Subdirectory Plan (151 Reorganized Files)
All files remain in the single `Heeler` Swift target (zero module/import/ABI changes, zero import cycles):
- **`Sources/Heeler/Console/` (84 → 6 subdirs, 0 loose files):**
  - `Core/` (12): `AgentName`, `AgentSessionConfig`, `ConsoleAgent`, `ConsoleStore`, `ConsoleTerminal`, `ConsoleView`, `GitBranchName`, `HeelerPluginStatusStore`, `HerdrSidebarSnapshotStore`, `HostConsoleProjection`, `PinnedAgentsStore`, `RecentWorkspaceStore`
  - `AgentList/` (12): `AgentCardView`, `AgentRowLayout`, `AgentRowLayoutResolver`, `AgentRowLayoutStore`, `AgentRowRenderer`, `AgentStatusPalette`, `AgentWindowDrag`, `ConsoleListPresentationStore`, `ConsoleRowSelection`, `SearchDrawerTuck`, `SidebarSearchDrawer`, `SolvingOrbView`
  - `AgentDetail/` (16): `AgentActionMenuContent`, `AgentComposerStore`, `AgentComposerView`, `AgentControlKeyboard`, `AgentDetailHeader`, `AgentDetailStatusChrome`, `AgentDetailView`, `AgentDirectInputChrome`, `AgentDirectInputPresentation`, `AgentFocusCoordinator`, `AgentSessionUsage`, `AgentSessionUsageStore`, `AgentUsageStrip`, `ComposerDrop`, `InputShortcutStripPresentation`, `MessageJumpControl`
  - `Attach/` (15): `AgentAttachStore`, `AgentTerminalCache`, `AgentTerminalView`, `AttachLinkIndex`, `AttachRestorationTrace`, `AttachTerminalStore`, `ShellTerminalStore`, `ShellTerminalView`, `TerminalConnectionPool`, `TerminalListPresentation`, `TerminalListView`, `TerminalRetentionBudget`, `TerminalStatusDialog`, `WorkspaceTerminalDetailView`, `WorkspaceTerminalDrawer`
  - `Presentation/` (16): `ConsoleCommandAvailability`, `ConsoleCommandRegistry`, `ConsoleCommands`, `ConsoleEmptyDetailPresentation`, `ConsoleHostIssueRow`, `ConsoleHostSectionHeaderPresentation`, `ConsoleHostStatusPresentation`, `ConsoleSheetPresentation`, `ConsoleSplitPresentation`, `ConsoleTabBarBridge`, `DetailCrossfade`, `EdgeDockLift`, `HostConnectionDetailView`, `HostTelemetryPresentation`, `InteractivePopGesture`, `LiveInAnotherWindowPresentation`
  - `Actions/` (13): `AgentArgumentsField`, `ClosePaneStore`, `NewTerminalStore`, `NewTerminalView`, `RemoteDirectoryBrowser`, `RemoteDirectoryBrowserView`, `RenameSheetView`, `RenameStore`, `StartAgentStore`, `StartAgentView`, `WorktreeDetailStore`, `WorktreeDetailView`, `WorktreeRemoval`
- **`Sources/Heeler/Changes/` (39 → 4 subdirs, 0 loose files):**
  - `GitProbe/` (10): `GitExecGate`, `GitProbe`, `GitProbe+{Changes,Failures,Numstat,Patch,PatchParser,Status,UntrackedDirectory,Version}`
  - `Diff/` (10): `DiffLayout`, `DiffLineViews`, `DiffPalette`, `DiffWordChanges`, `FileDiffListChangeNotice`, `FileDiffSideBySideRow`, `FileDiffStore`, `FileDiffView`, `FilePatch`, `SideBySideDiff`
  - `Model/` (10): `ChangesFreshness`, `ChangesReference`, `ChangesStore`, `ChangesStore+{AutoRefresh,FileDiff,References}`, `CheckoutChanges`, `CheckoutChanges+Limits`, `UntrackedDirectoryExpansions`, `UntrackedDirectoryListing`
  - `Views/` (9): `AgentChangesPresentation`, `AgentRowChanges`, `ChangesBadge`, `ChangesCountsViews`, `ChangesReferenceMenus`, `ChangesStateViews`, `ChangesUntrackedDirectoryRows`, `ChangesView`, `TideGitPrompt`
- **`Sources/Heeler/Transport/` (28 → core 11 + 3 subdirs):**
  - Root core (11): `AsyncDeadline`, `BootstrappedExecChannel`, `EventsSession`, `HeelerSSHTransport`, `SSHChannelAdmission`, `SSHTransportSettings`, `SharedAsyncOperation`, `TerminalAttach`, `Transport`, `TransportError+Presentation`, `WindowsTerminalChannel`
  - `Credentials/` (10): `DeviceKey`, `DeviceKeyStore`, `HeelerSSHHostKeyVerifier`, `HostKeyFingerprint`, `HostKeyPolicy`, `KnownHostsStore`, `RSAKey`, `RSAKeyStore`, `SSHCredentials`, `SecretStore`
  - `Wire/` (7): `AgentModelProbe`, `HeelerPluginInstallation`, `HerdrEvents`, `HerdrHostPath`, `HerdrWire`, `JSONValue`, `RemoteHostEnvironment`
  - `Generated/` (1, unchanged): `HerdrAPITypes`

### `Tests/HeelerTests/` Deterministic Mapping (199 → 23 Feature Subdirs + `Support/`, 24 Leaf Dirs Total)
- `App/` (6): `AppActivityCoordinatorTests`, `AppForegroundRecoveryTests`, `AppModelActivityDriverTests`, `DemoScreenshotModeTests`, `SkeletonTests`, `WindowInteractionTests`
- `Attachments/` (7): `ComposerAttachmentTests`, `ComposerStagingStoreTests`, `FilePreparerTests`, `ImagePreparerTests`, `ImageStagingE2ETests`, `ImageStagingTests`, `StagingPhaseBarrierTests`
- `Changes/Diff/` (8): `DiffLayoutPolicyTests`, `DiffWordChangesTests`, `FileDiffLayoutViewTests`, `FileDiffListChangeTests`, `FileDiffScrollMeasurementTests`, `FileDiffStoreTests`, `FileDiffViewTests`, `SideBySideDiffTests`
- `Changes/GitProbe/` (6): `ChangesGitExecGateTests`, `GitProbeFailureStateTests`, `GitProbeLineCountsTests`, `GitProbePatchTests`, `GitProbeTests`, `GitProbeUntrackedDirectoryTests`
- `Changes/Overview/` (14): `ChangesAutoRefreshTests`, `ChangesBadgeTests`, `ChangesFailureViewTests`, `ChangesFieldHostE2ETests`, `ChangesFreshnessTests`, `ChangesReferenceScrollMeasurementTests`, `ChangesReferenceTests`, `ChangesReferenceViewTests`, `ChangesStoreFailureStateTests`, `ChangesStoreLineCountsTests`, `ChangesStoreTests`, `ChangesUntrackedDirectoryTests`, `ChangesViewTests`, `FilePatchTransportSeamTests`
- `Console/Actions/` (8): `ClosePaneStoreTests`, `NewTerminalStoreTests`, `RemoteDirectoryBrowserTests`, `RemoteDirectoryListingTests`, `RenameStoreTests`, `StartAgentStoreTests`, `WorktreeDetailStoreTests`, `WorktreeRemovalTests`
- `Console/AgentDetail/` (7): `AgentComposerStoreTests`, `AgentDirectInputTests`, `AgentFocusCoordinatorTests`, `AgentReferenceInsertionTests`, `AgentSessionUsageTests`, `InputShortcutStripPresentationTests`, `MessageJumpControlTests`
- `Console/AgentList/` (10): `AgentNameTests`, `AgentRowLayoutResolverTests`, `AgentRowLayoutStoreTests`, `AgentRowLayoutTests`, `AgentRowRendererTests`, `AgentStatusPaletteTests`, `ConsoleAgentSearchTests`, `ConsoleListPresentationStoreTests`, `PinnedAgentsStoreTests`, `SolvingOrbRendererTests`
- `Console/Attach/` (13): `AgentSurfaceReplacementTests`, `AgentTerminalCacheTests`, `AttachRestorationTraceTests`, `AttachTerminalStoreTests`, `AttachUserMessageIndexTests`, `ConsoleTerminalInventoryTests`, `HostTerminalOwnershipTests`, `ShellTerminalStoreTests`, `TerminalConnectionPoolTests`, `TerminalListPresentationTests`, `TerminalRetentionBudgetTests`, `TerminalStatusDialogTests`, `WorkspaceTerminalPresentationTests`
- `Console/Core/` (5): `ConsoleStoreTests`, `GitBranchNameTests`, `HerdrSidebarSnapshotStoreTests`, `SidebarConsoleIntegrationTests`, `SidebarLayoutVectorTests`
- `Console/Presentation/` (11): `ConsoleCommandTests`, `ConsoleDetailPresentationTests`, `ConsoleEmptyDetailPresentationTests`, `ConsoleHostSectionHeaderPresentationTests`, `ConsoleHostStatusPresentationTests`, `ConsoleSheetPresentationTests`, `ConsoleSplitPresentationTests`, `ConsoleTabBarBridgeTests`, `DetailCrossfadeTests`, `HostTelemetryPresentationTests`, `LiveInAnotherWindowPresentationTests`
- `Hosts/` (9): `HeelerPluginTests`, `HomeCommandTests`, `HostDraftTests`, `HostListViewTests`, `HostOnboardingPresentationTests`, `HostOnboardingStoreTests`, `HostStoreTests`, `PreflightReportTests`, `WakeCommandTests`
- `LiveActivities/` (7): `AgentActivityContentBuilderTests`, `AgentActivityContentStateTests`, `AgentActivityEnvelopeTests`, `AgentActivityLinkTests`, `AgentActivityPresentationTests`, `HostLiveActivityCoordinatorTests`, `RelayContentStateDecodeTests`
- `Notifications/` (17): `AgentNotificationBannerStoreTests`, `AgentNotificationRendererTests`, `AgentNotificationRouterTests`, `AgentNotificationRoutingTests`, `AgentRouteTests`, `AgentSceneDirectoryTests`, `NotificationConfigFileTests`, `NotificationEnvelopeTests`, `NotificationKeyMirrorTests`, `NotificationKeyStoreTests`, `NotificationPreferencesStoreTests`, `NotificationPrivacyCopyTests`, `NotificationRegistrationCeremonyTests`, `NotificationRegistrationFileTests`, `NotificationRelaySettingsTests`, `NotificationSessionVectorTests`, `PushRegistrationStoreTests`
- `Pairing/` (4): `PairingCeremonyE2ETests`, `PairingCeremonyTests`, `PairingCodeTests`, `PairingScanStoreTests`
- `Settings/` (12): `AgentInputModeSettingsTests`, `AgentLayoutTokensEditingTests`, `AgentListFieldsEditorTests`, `AgentListFieldsPreviewTests`, `AppAppearanceSettingsTests`, `DiffLayoutSettingsTests`, `EdgeDockSettingsTests`, `LicenseNoticeTests`, `SettingsViewTests`, `TerminalFontSettingsTests`, `TerminalThemeSettingsTests`, `TerminalZoomSettingsTests`
- `Skills/` (4): `SkillFrontmatterTests`, `SkillProbeTests`, `SkillSuggestionTriggerTests`, `SkillsPaneStoreTests`
- `Snippets/` (2): `SnippetStoreTests`, `SnippetTests`
- `Support/` (26, unchanged): existing test doubles, fakes, and fixtures
- `Terminal/` (13): `TerminalAgentSwitcherTests`, `TerminalBackspaceButtonTests`, `TerminalFullKeyboardLayoutTests`, `TerminalInputControllerTests`, `TerminalInputTraitsTests`, `TerminalKeyModifiersTests`, `TerminalKeysKeyboardTests`, `TerminalMessageJumpControllerTests`, `TerminalMouseReportingTests`, `TerminalSurfaceOrphanLayerTests`, `TerminalSurfaceRetentionTests`, `TerminalTitleGlyphsTests`, `TerminalWindowResizeCoalescingTests`
- `Transport/Credentials/` (4): `DeviceKeyStoreTests`, `DeviceKeyTests`, `HeelerSSHHostKeyPolicyTests`, `KnownHostsStoreTests`
- `Transport/E2E/` (10): `HeelerSSHDirectStreamLocalE2ETests`, `HeelerSSHJumpHostGateE2ETests`, `HeelerSSHSessionE2ETests`, `HeelerSSHTransportBehaviorE2ETests`, `HeelerSSHTransportBehaviorE2ETests+{FailureStates,FilePatch,LineCounts,UntrackedDirectory}`, `WeakNetworkE2ETests`, `WeakNetworkE2ETests+Changes`
- `Transport/Session/` (14): `AsyncDeadlineTests`, `EventsSessionBufferingTests`, `EventsSessionKeepaliveTests`, `EventsSessionLatencyTests`, `EventsSessionSubscriptionsTests`, `HeelerSSHErrorMappingTests`, `HeelerSSHNativeRuntimeTests`, `ReconnectPolicyTests`, `RequestFailurePresentationTests`, `SSHChannelAdmissionTests`, `SSHSourcePolicyTests`, `TerminalAttachTests`, `TransportErrorPresentationTests`, `WindowsTerminalChannelTests`
- `Transport/Wire/` (8): `GeneratedWireTypesTests`, `HerdrEventsTests`, `HerdrHostPathTests`, `HerdrSocketLocationTests`, `HerdrWireTests`, `JSONValueTests`, `RemoteHostEnvironmentTests`, `RemoteHostPathTests`

## 3. Build, Xcode Project & Reference Integrity Matrix

1. **`Heeler.xcodeproj/project.pbxproj`:**
   - Preserve every existing `PBXFileReference` and `PBXBuildFile` 24-hex ID unchanged: the 3 multi-target app/extension files (`AgentStatusPalette.swift` in `Heeler` + `HeelerWidgets`; `SecretStore.swift` and `JSONValue.swift` in `Heeler` + `HeelerNotificationService` + `HeelerWidgets`) and all 199 `HeelerTests` files keep their exact build-phase target memberships automatically.
   - Generate deterministic 24-char uppercase hex IDs for every new `PBXGroup`, verified globally disjoint from every existing 24-hex ID across the entire `project.pbxproj`.
   - Insert new `PBXGroup` blocks in strict lexicographical ID order inside `/* Begin PBXGroup section */` with matching tab indentation.
   - Sort `children = (...)` inside every modified `PBXGroup` in XcodeGen canonical order: file references first (case-insensitive alphabetical), followed by child `PBXGroup`s (case-insensitive alphabetical).
2. **`project.yml` (5 explicit path updates):**
   - `Sources/Heeler/Console/AgentStatusPalette.swift` → `Sources/Heeler/Console/AgentList/AgentStatusPalette.swift` (`HeelerWidgets`)
   - `Sources/Heeler/Transport/SecretStore.swift` → `Sources/Heeler/Transport/Credentials/SecretStore.swift` (`HeelerNotificationService`, `HeelerWidgets`)
   - `Sources/Heeler/Transport/JSONValue.swift` → `Sources/Heeler/Transport/Wire/JSONValue.swift` (`HeelerNotificationService`, `HeelerWidgets`)
3. **Swift `#filePath` repository-root calculations (4 moved test files; `Support/LocalSSHTestEnvironment.swift` unchanged at 4 calls):**
   - `Tests/HeelerTests/Settings/LicenseNoticeTests.swift` (+1 level → 4 calls, 2 sites)
   - `Tests/HeelerTests/Settings/SettingsViewTests.swift` (+1 level → 4 calls, 1 site)
   - `Tests/HeelerTests/Pairing/PairingCeremonyE2ETests.swift` (+1 level → 4 calls, 1 site)
   - `Tests/HeelerTests/Transport/Session/SSHSourcePolicyTests.swift` (+2 levels → 5 calls, 1 site; `Sources/Heeler/Transport/HeelerSSHTransport.swift` stays in place)
4. **Scripts & docs:**
   - Update hardcoded test/fixture paths in `scripts/test-native-test-lifecycle.py`, `scripts/test-ci-ios-diagnostics.sh`, `scripts/test-run-ci-ios-tests-guards.sh`, and the comment in `scripts/generate-wire-types.py:90`.
   - Update all moved links in `docs/agents/navigation.md`, `docs/agents/architecture-map.md`, `docs/agents/simulator-ui.md`, and refresh `README.md` Directory Structure tree (lines 150 & 155 for nested `Sources/Heeler/` and `Tests/HeelerTests/`; `output/` is already documented).
   - **Historical boundary:** dated research/design/QA artifacts (`docs/research/`, `docs/design/`, `.testloop/reports/`, and captured compiler log contents inside `gate-2f50170.log`) are intentionally preserved untouched.

## 4. Directory-Hygiene & Project-Integrity CI Gate

Add `scripts/check-directory-hygiene.py` + unit tests `scripts/test-check-directory-hygiene.py`, wired into `Makefile` (`.PHONY` + `check-directory-hygiene` inside `test-tools`, enforced on every PR by `.github/workflows/agent-tools.yml`):
1. **Near-duplicate sibling directory guard:** Enumerates `git ls-files` (with a filesystem fallback ignoring `.git`, `node_modules`, `__pycache__`, `build`, `.build`, `.ci`, `.astro`, `.swiftpm`, `.wrangler`, `DerivedData`, `dist` for isolated unit tests), excluding vendored `Packages/HeelerSSH/Artifacts/`. Fails if any parent directory has sibling folders whose normalized names or singular/plural forms collide.
2. **Overlapping test-fixture bucket guard:** Blocks reintroducing sibling `testdata/` alongside `fixtures/`.
3. **Xcode project & `project.yml` path-resolution guard:**
   - Parses `Heeler.xcodeproj/project.pbxproj` from `mainGroup` through `PBXGroup` chains, honoring `sourceTree = SOURCE_ROOT` (repo-root relative), `sourceTree = "<group>"` (accumulated group path), and ignoring `BUILT_PRODUCTS_DIR` / `SDKROOT` / `DEVELOPER_DIR`.
   - Checks `Path.exists()` (supporting both regular files and directory-backed references like `AppIcon.icon` and `Resources/Notices`), and verifies 100% of `.swift` files under `Sources/` and `Tests/HeelerTests/` appear at their exact resolved disk path.
   - Verifies explicit `sources`, `info.path`, `entitlements.path`, and `packages.*.path` in `project.yml` exist on disk, and resolves `excludes:` entries relative to their enclosing `sources[].path`.
4. **Swift `#filePath` repo-root traversal guard:** Recursively scans `Tests/HeelerTests/**/*.swift` (including `Support/LocalSSHTestEnvironment.swift`), strips inline `//` comments across multi-line chains, and verifies every `URL(fileURLWithPath: #filePath)` + `.deletingLastPathComponent()` chain resolves to the repository root (`project.yml` + `README.md`).

## 5. Verification & Acceptance Checklist

- [ ] `make test-tools` passes (including `check-agent-docs`, `check-test-membership`, `check-directory-hygiene`, `test-check-directory-hygiene`, `test-native-test-lifecycle`, `test-ci-diagnostic-controls`, etc.).
- [ ] `scripts/test-run-ci-ios-tests-guards.sh` fixture path verified locally and `make test-ci-guards` passes in macOS `CI`.
- [ ] `plugin` (`npm run test:coverage`) and `relay` (`npm run test:coverage`) pass with unchanged 100% line/func coverage gates; `scripts/generate-wire-types.py --check --schema scripts/herdr-schema.json` reports `up to date`.
- [ ] `landing` (`npm run check && npm run build`) and `bash scripts/test-vps-ssh-access-scripts.sh` pass.
- [ ] `README.md` directory tree matches the actual tracked tree and all relative links resolve.
- [ ] Commits & PR title/body pass `.github/scripts/check-co-authors.sh` and `check-pr-attribution.sh` (zero attribution trailers/emails).
- [ ] Fresh-context Goldfish plan review, drift report, and fresh-context exact-head code review pass with 0 open findings.
- [ ] GitHub Actions CI (`Agent tooling`, `Check commit attribution`, `CI` macOS iOS Simulator build + Swift test lanes) passes green on exact PR head SHA; PR merged cleanly.

## 6. Goldfish Consolidated Review Resolution Log

- **Review mode:** Consolidated report with all review rubrics (`Structural`, `Build/Reference`, `Scope`, `Verification`; auto-selected per standing rule).
- **Disposition counts:** `PROPOSE FIX`: **9** (`GF-01`..`GF-09`, all auto-accepted and applied above); `CONTEST`: **0**; `DECLINE`: **0**; `ESCALATE`: **0**.
- **Key resolved adjustments:**
  - `GF-01`: Documented `SOURCE_ROOT` / `<group>` / `BUILT_PRODUCTS_DIR` handling, `Path.exists()` for folder references (`Notices`, `AppIcon.icon`), and relative `excludes:` validation in `project.yml`.
  - `GF-02`: Added XcodeGen canonical `PBXGroup` section & child sorting rules, global 24-hex ID disjointness check, and exact target-membership breakdown.
  - `GF-03`: Fixed leaf count (`23` feature subdirs + `Support/` = `24` leaf dirs) in plan and visual graphic, and enumerated deterministic destinations for all 199 `Tests/HeelerTests/` files.
  - `GF-04`, `GF-05`, `GF-06`, `GF-07`, `GF-08`, `GF-09`: Corrected `scripts/` count (`38`), added `make test-ci-guards` verification, specified `git ls-files` + filtered fallback + `.PHONY`, clarified `README.md` `output/` + historical-doc boundary + `generate-wire-types.py:90` comment, added `Tests/HeelerTests/Support/` retention rationale, and verified recursive `#filePath` scanning across `Support/`.
