# Git Graph for Orca

VSCode-style **Source Control** and **Git Graph** for Orca worktrees, with a
source-first Git Diff editor, local/remote helpers, SSH authentication options and
automatic remote helper deployment.

## Install

```sh
orca plugin install ntmyHugh/orca-git-graph-plugin
```

Orca shows the plugin's permission fingerprint during installation; approve it with
`--approve <fingerprint>` as prompted. After installing/enabling the plugin, open the
**Source Control** panel from Orca's right sidebar or run **Git Graph: Open for Current
Workspace**.

## Update

```sh
orca plugin update ntmyHugh.git-graph   # plugin key as shown by `orca plugin list`
# or update all installed plugins:
orca plugin update --all
```

Branch installs move to the newest `main` commit, tag installs move to the newest
version tag, and commit pins stay pinned. If an update adds permissions, Orca may ask
for `--approve <fingerprint>`. Orca reloads the updated plugin afterward. Remote
helpers are updated from **Remote Mapping Settings** via **Auto-deploy helper** (on
mapping Save when enabled) or the **Deploy helper** button; the manual
`npm run build:helper` + `scp -r dist/helper` fallback is documented in
[docs/remote-helper.md](docs/remote-helper.md). There is no built-in plugin
self-updater—use Orca's plugin update command or the CLI manually.

## Release notes — v0.1.2

- **Collapse/expand is UI-only**: collapsing or expanding repository, worktree and
  change-group rows (and **Collapse All**) updates only local UI and persisted collapsed
  state; it issues no `meta.workspaces`/`sc.data` refresh, no worker scan request, and
  shows no `Scanning repositories…` banner or loading state.
- **Focused-context follow guards**: focus, visibility and `workspace.changed` follow
  handlers compare a normalized focused-workspace context key (workspace id, display
  name, branch); same-context churn—including clicks inside the Source Control panel,
  terminal/agent status updates or repeated same-workspace events—is ignored, while a
  real workspace/focus change still triggers an immediate scan and updates repositories.
- **Silent background refresh**: non-follow `meta.changed` updates (agent status or
  workspace-list churn) still refresh repository data but stay silent, without the
  scanning banner or scanning empty state; initial load, real context changes and
  manual refresh / **Refresh All** keep their scanning/loading feedback.
- **Tests**: jsdom coverage for pure collapse/expand persistence, unchanged
  focus/workspace events, changed-context scanning, silent background refresh and
  cached section expansion (276 tests across 19 files).

## Release notes — v0.1.1

- **Session and bot group-chat scope**: resolves member bots, group work items,
  group-created worktrees and multi-repo task-folder sibling repositories (including
  the 4th nested task-folder repo); group/bot homes remain anchors only, unrelated
  local repos and stale member worktrees stay excluded, and the scope picker shows a
  clear `<host> · 群聊 · <group name>` choice.
- **Source Control panel**: removed the redundant per-row `Remote helper (SSH)` and
  host/environment badges (nested repo rows included) while keeping the Scope-bar host
  label and worktree helper notice/error guidance; added a scanning/loading state on
  initial load and workspace/focus switches, showing the empty state only after a
  resolved empty scan and keeping load errors distinct.
- **Git Graph and Git Diff**: opening Git Graph from a session/group/selected scope
  keeps the current Source Control scope/list and avoids hijacking focus into the
  plugin's own dev workspace; selected commit-row graph lane overlays no longer cover
  branch lanes; diff/graph preview tab reuse settings and serialization apply across
  workspaces and split groups.
- **Remote helper**: SSH key/password configuration with write-only secrets, plus
  automatic/one-click helper deployment with version/hash verification, backups and
  manual fallback.

## Build from source

Requirements: Orca with plugin support and Node.js 20.6+ for plugin development.

```sh
npm install
npm run build              # build:helper + build:ui + build:graph-next
orca plugin validate .
orca plugin dev load .     # or: orca plugin install <folder-or-git-url>
```

For local development, load the plugin folder with `orca plugin dev load .`; the
released install path is `orca plugin install ntmyHugh/orca-git-graph-plugin` above.
Local workspaces work without any remote configuration.

`node_modules/`, `.orca/` and `.orca-git-graph/` are development/runtime artifacts and
are not part of the plugin's source distribution.

## Features

- **Source Control panel** (`src/panel.html` / `src/panel.css` / `src/panel.js`, built
  on the VSCode-derived primitives in `src/ui-next/`): multi-repo and worktree sections
  with main worktree pinned, focused worktree auto-follow, branch/tag checkout picker,
  ahead/behind sync, Refresh, View Git Graph, More Actions, nested Changes/Staged file
  tree with U/M/A/D/R badges, hover Discard/Stage/Unstage actions, commit message input
  with Ctrl+Enter (Commit All / Commit Staged) and **Remote Mapping Settings…**.
- **Git Graph editor** for `.orcg` documents (`src/graph-next/` → built
  `src/graph-next/dist/index.html`, based on the MIT-licensed mhutchie/vscode-git-graph
  v1.4.6 web UI with an Orca adapter): SVG swimlanes, HEAD/merge/revert markers, emoji
  shortcodes, ref pills, commit tooltip, inline commit details with nested Files Changed
  tree and diff open/copy actions, compare, Code Review viewed markers, branch filters,
  Find, context menus for branch/tag/stash/commit/remote operations, repository
  switching, Repository Settings (remotes, Remote Execution mapping, Issue Linking, PR
  URLs, columns, palette, config export), commit archive via `graph.archive` (local
  zip/tar), and the **Git Graph: Open for Current Workspace** command.
- **Git Diff editor** for `.orcdiff` documents (`src/editor/` → built `ui/editor.html`):
  isolated-frame offline Monaco DiffEditor in the main editor area with inline and
  side-by-side views, word-level highlights, syntax highlighting, Fold unchanged /
  Ignore whitespace, previous/next change navigation, theme sync with Orca tokens and
  optional raw patch view. Source Control file clicks reuse one preview diff tab (see
  Preview reuse below).
- **Session-aware scope**: bot/chat/worker and bot-group sessions can span repositories;
  bot home folders and bot-group home folders (for example `.orca/bots/group-bot`,
  display name = group chat title) are only anchors (never shown as repos or scanned for
  git). Read-only inventory resolves group membership from member bots' group chats
  (`bot-group-member-*` ids / "shared group" asks), group work items and member
  worktrees, ignoring stale member worktrees; the group appears once in the scope picker
  as `<host> · 群聊 · <group name>` and scans only resolved member repository roots (never
  all allowRoots/home). When a group's home terminal is live/recent and newer than the
  stale focused workspace reported by `workspace.readContext`, the active group is used
  instead of an unrelated local repo. Other dirty repos are grouped separately and clean
  unrelated repos are excluded. A scope/session picker and persisted
  `sourceControl.sessionKey` / `sourceControl.scopeRoot` are provided; when no session
  mapping is available, local focused behavior is used. Group membership is inferred from
  Member worktrees that Orca places inside a multi-repo task folder also include sibling
  repo worktrees, and worktrees whose bot owner origin chat is a member group chat are
  included regardless of age (unrelated stale member repos stay excluded).
  CLI inventory (no dedicated Orca group-chat plugin API): active-group detection is
  best-effort based on the group home anchor's live terminal, group chat/work item
  recency and member activity; explicit picker selection is always stable.
- **Scanning/loading and compact remote rows**: the Source Control panel shows a
  distinct scanning/loading state ("Scanning repositories…" with spinner) on initial
  load and immediately on focus/workspace switch (`workspace.changed`, follow
  `meta.changed`, visibility and window focus trigger prompt refresh without the 300ms
  debounce), clearing or dimming stale rows, and only shows the empty-state message after
  resolution confirms no repositories; load errors render a separate alert state. Remote
  repo rows stay compact: row-level `Remote helper (SSH)` and host/environment badges are
  removed (nested repo rows included) while the Scope bar keeps the host label, expanded
  remote worktrees keep their Remote helper notice/error guidance, and Remote Mapping
  Settings remains available. Opening Git Graph from a selected/session/group scope
  pins that scope while the graph tab opens and bridges remote descriptors through a
  neutral idle local host (never the plugin's own dev workspace by recency, bot homes
  or unrelated active workspaces), so the Source Control scope/repository list does not
  flip when focus changes.
- **Remote mapped mode**: with an opt-in mapping, Source Control and Git Graph show a
  `Remote helper (SSH)` badge and the remote environment label. Session discovery uses
  typed read-only helper `repo.discover` + `status.batch` RPCs bounded to resolved scope
  roots; remote reads/writes run through the helper; `graph.open`/`sc.openDiff` write
  visible `.orca-git-graph/` descriptors (local, focused remote, or local bridge for
  unfocused/discovered remote repos) and never create hidden remote tabs. See
  [docs/remote-helper.md](docs/remote-helper.md) for setup, security and limits.
- **SSH connection configuration** (Remote Mapping Settings → SSH section): alias mode
  (`sshTarget`) or explicit host mode (`sshHost` + `sshPort` default 22 + `sshUser`),
  auth method `agent` / `key` (local absolute `keyPath`) / `password`, write-only
  password and key-passphrase fields with saved-only indicators and Clear options.
  Secrets are stored only through Orca plugin secrets (`secrets:own`), never in
  `tempRemoteHosts` JSON/settings/metadata/logs/frame payloads; snapshots expose only
  `hasPassword`/`hasKeyPassphrase`. Key auth uses `-i <keyPath> -o IdentitiesOnly=yes`
  with `BatchMode=yes` (askpass when a passphrase is saved); password auth uses
  `SSH_ASKPASS` + `SSH_ASKPASS_REQUIRE=force` + `PreferredAuthentications=password,keyboard-interactive`
  (no BatchMode). `ssh -4` is used first with a one-time fallback; POSIX
  `ControlMaster=auto`/`ControlPersist=120` is used with fallback, and native Windows
  OpenSSH (no AF_UNIX ControlMaster) has it disabled by default. Host-key checking and
  `known_hosts` are never disabled. Password/passphrase auth needs OpenSSH 8.4+
  (Windows OpenSSH 8.6+) for `SSH_ASKPASS_REQUIRE=force`; old clients show a clear
  auth hint.
- **Automatic / one-click helper deployment**: Remote Mapping Settings adds an
  `Auto-deploy helper when missing/outdated` checkbox (default on), a `Deploy helper`
  button and a progress/result/error status area. The worker packages local
  `dist/helper` in pure Node (all helper files preserved with `helper/...` layout,
  version/hash manifest, in-memory tar.gz, no local tar/scp), probes POSIX/git/`$HOME`/
  Node >= 20 (explicit `nodePath` or auto-detection via `PATH`/nvm/common locations),
  validates or defaults `helperPath` (`$HOME/.local/share/orca-git-graph/helper/adapters/remote-helper/helper/main.js`),
  uploads over SSH stdin, extracts/verifies/backs up (`helper.bak-YYYYMMDD-HHMMSS`,
  keeping old backups)/atomically replaces with temp cleanup, verifies helper `hello`,
  and auto-fills/persists resolved `helperPath`/`nodePath`. Save saves config first
  then deploys with `ifNeeded` skipping when hashes/version match; explicit Deploy saves
  the form then forces deployment; deploy errors do not corrupt saved config. Manual
  `npm run build:helper` + `scp -r dist/helper` remains the fallback when auto-deploy is
  disabled or the remote base is not writable.
- **Preview tab reuse**: settings `preview.reuseDiffTab` and `preview.reuseGraphTab`
  (defaults `true`) control whether Graph/Diff opens reuse `.orca-git-graph/preview.orcg`
  / `.orca-git-graph/diffs/preview.orcdiff` or use unique per-target descriptor paths.
  Toggles are available in Git Graph Repository Settings → General, the Source Control
  Views menu and Remote Mapping Settings, and in the Orca plugin settings page.
  Concurrent opens are serialized; a reused descriptor updates readers via
  `graph.updated`/`diff.updated`/document change. If a reused diff tab is moved to a
  split group, the active group gets a new preview tab.
- **Local/remote execution model**: local workspaces use only the local execution
  host; non-local host ids are rejected for local git/fs/metadata work unless the
  remote feature gate matches a mapping. The helper is a Node.js >= 20 zero-dependency
  typed NDJSON JSON-RPC v2 process (`--stdio --allow-root`) with allow-root realpath
  containment, traversal/symlink/option-injection rejection, fixed argv/env and no
  shell/exec RPC. Writes are serialized per repo and never auto-retry; timeouts/disconnects
  return structured `uncertain` errors. `remoteExecution.mode = "standard"` disables
  the local helper for a future service-hosted deployment.
- **Popup/menu behavior**: dropdowns and context menus close on blur, visibility change,
  Escape and outside clicks; progress/error/success toasts are sticky where appropriate.
  Large change lists are bounded/paginated with `Load more` and exact totals in the
  status bar.

## Remote setup quick reference

1. Ensure local SSH to the remote host works non-interactively and its host key is in
   `known_hosts`.
2. Open **Remote Mapping Settings…** (Source Control panel or Git Graph Repository
   Settings → Remote Mapping), select `helper` mode and add a mapping:
   - `hostKey`: generated UUID; `matchHostId`: remote Orca host id;
   - `pathPrefix`: e.g. `/srv/dev`; `allowRoots`: explicit roots such as
     `/srv/dev/workspace` and `/srv/dev/orca/workspaces`;
   - SSH connection: alias (`remote-server`) or explicit host/port/user;
   - auth: Agent/SSH config, private key path, or password;
   - `nodePath`/`helperPath` can be left blank for auto-detection/default deployment.
3. Save (auto-deploys when enabled) or click **Deploy helper**; wait for the deployed
   version/file/Node status. For manual deployment, see
   [docs/remote-helper.md](docs/remote-helper.md).
4. Open a matched remote workspace or select it from the scope picker.

Full remote configuration, helper protocol/security, deployment/backup/fallback and
troubleshooting details are in [docs/remote-helper.md](docs/remote-helper.md).

## Develop and test

```sh
npx tsc -p .              # type-check src against generated Orca typings
npm run build:helper      # compile the deployable remote helper to dist/helper
npm run build:ui          # Vite-build Monaco Git Diff assets to ui/
npm run build:graph-next  # Vite-build the live Git Graph editor to src/graph-next/dist/
npm run build             # all three builds
orca plugin validate .    # validate manifest
orca plugin check .       # validate + check custom editors/panels
orca plugin test .        # Node test suite (276 tests / 19 files at time of writing)
```

`orca plugin types .` regenerates typings in `.orca/types/`. Orca transpiles worker and
panel scripts when they load; rebuild `ui/` and `src/graph-next/dist/` after changing
editor sources, then run `orca plugin dev reload .` (or reload the installed plugin).

## Architecture and documentation

- `src/model.ts`, `src/ui-core.js`, `src/graph-layout.ts`: data model/parsers, shared UI
  helpers and the VSCode Source Control Graph swimlane layout (MIT).
- `src/core/`: typed execution-host contract, shared local/remote git read/write ops,
  metadata `.orcg`/`.orcdiff` handling, helper protocol, remote config validation,
  session scope and porcelain v2 parsing.
- `src/adapters/remote-helper/`: deployable helper engine, pure Node bundler,
  auto-deploy flow, persistent SSH stdio transport, shared SSH command runner and typed
  helper client. `src/adapters/session-inventory/`: optional read-only Orca CLI probe
  for session inventory. Only `src/worker-remote.ts` imports these adapters.
- `src/worker.ts` / `src/worker-remote.ts` / `src/protocol.ts`: Orca worker composition,
  routing and protocol types.
- `src/graph-next/`: live mhutchie v1.4.6-based Git Graph editor (see
  [src/graph-next/README.md](src/graph-next/README.md) and
  [src/graph-next/THIRD_PARTY_NOTICES.md](src/graph-next/THIRD_PARTY_NOTICES.md)).
- `src/ui-next/`: VSCode-derived UI primitives and Source Control templates (see
  [src/ui-next/README.md](src/ui-next/README.md) and
  [src/ui-next/THIRD_PARTY_NOTICES.md](src/ui-next/THIRD_PARTY_NOTICES.md)).
- `src/editor/`: isolated Monaco Git Diff editor.
- `docs/reference/mhutchie-1.4.6/` and `references/vscode-ui/`: unmodified upstream
  MIT/CC-BY reference sources and manifests; `licenses/` and [NOTICE](NOTICE) contain
  the corresponding license texts and attribution.

Upstream attribution: mhutchie/vscode-git-graph v1.4.6 (MIT), Microsoft Visual Studio
Code UI/codicons (MIT / CC-BY-4.0) and Monaco Editor (MIT). No code from mhutchie
v1.5.0+ or v1.30.0 is included.
