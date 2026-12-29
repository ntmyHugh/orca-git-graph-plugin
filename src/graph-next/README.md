# graph-next — P3 Git Graph editor (mhutchie v1.4.6 base + Orca adapter)

Live P3 replacement for the legacy hand-written Git Graph editor. As of P3b
`orca-plugin.json` maps the `git-graph` custom editor (`.orcg`,
`"frame": "isolated"`) to the built `src/graph-next/dist/index.html`. The old
editor is preserved for rollback in `src/graph-legacy.*` (plus the original
`src/graph.*`).

## Base and license

- Frontend base: wholesale port of **mhutchie/vscode-git-graph v1.4.6** (MIT,
  commit `e56379d616f8b0b8ee075497948131c31639f6b1`): `web/main.ts`,
  `web/graph.ts`, `web/dropdown.ts`, `media/main.css`, `media/dropdown.css`,
  inline SVG icons.
- Extensions: 1.30-level features ported from this plugin's existing source
  (`src/graph.js/css`, `src/ui-core.js`, `src/panel.js`): Find, Repository
  Settings tabs/User Details/Remotes/Issue Linking/PR/Columns/palette/Export (+ General preview reuse toggles “Reuse one preview Diff tab” / “Reuse one preview Git Graph tab” via worker preview.config),
  Remote Execution mapping dialog, Branch multi-select/custom glob/Show Remote
  Branches, colored typed ref pills/HEAD/stash/muted rows, compare, Code
  Review (90-day), emoji shortcode, merge/revert icons, hover tooltip,
  keyboard shortcuts, uncommitted row/menus, tag details, truncation/error/
  remote/session flows.
- Attribution: per-file headers + `THIRD_PARTY_NOTICES.md` in this directory.
  No code from mhutchie >= 1.5.0 / v1.30.0 is used.

## Architecture

| File | Role |
| --- | --- |
| `index.html` | Webview shell (mhutchie `#controls`/`#content`/`#commitTable`/`#contextMenu`/`#dialog` DOM + Find/compare/settings layers) |
| `main.ts` | Boots `GraphNextApp` with `createOrcaAdapter(window.orca)` |
| `adapter.ts` | Orca shim: `graph.data/detail/compare/refsContaining/archive/archiveChunk/archiveCleanup/openSourceControl`, `git.branches/op/remotes/tagDetail/userDetails`, `meta.workspaces`, `sc.openDiff` (existing Monaco Git Diff editor), `file.open`, `remote.config`, storage/document/events; plus `createVsCodeApiShim()` (`acquireVsCodeApi`/`postMessage`/`getState`/`setState` compatibility) |
| `graph.ts` | mhutchie v1.4.6 Branch/Vertex/Graph whole-SVG lane renderer |
| `dropdown.ts` | mhutchie filtered `Dropdown` + `BranchDropdown` (filter input, Show All, multi-select, custom glob) |
| `app.ts` | Ported GitGraphView table/details/tree/menus/dialogs + 1.30 features |
| `helpers.ts` | Pure helpers (date formats, ref validation, emoji, branch reachability, columns, review prune, file tree, etc.) |
| `theme.ts` | Orca (`--orca-*`) + VSCode (`--vscode-*`) token/scheme/palette bridge |
| `main.css`, `dropdown.css` | mhutchie base CSS mapped to tokens + feature styles |
| `dist/` | Built self-contained offline artifact (generated) |

Diff behaviour: clicking a commit/compare/uncommitted file calls
`sc.openDiff` with descriptors (`base`/`commit` for commits and commit-to-commit
compare; working-tree descriptor for uncommitted); the worker opens the
existing isolated Monaco Git Diff custom editor, handles local native CLI /
remote helper / visible bridge / auto-focus, and the UI shows sticky toasts
for remote-invisible or failed opens. Monaco is not embedded in this editor.

## Build

```sh
npm run build:graph-next     # vite build --config vite.graph-next.config.mjs
npm run build                # helper + Monaco diff UI + graph-next
```

`build:ui` (Monaco Git Diff to `ui/`) is unchanged and still required for the
`git-diff` custom editor. Output of `build:graph-next`:
`src/graph-next/dist/index.html` + `assets/` (offline, no CDN, no runtime
`node_modules`).

## Test

```sh
orca plugin test .
```

`src/graph-next.test.ts` plus worker/ui-parity/frame tests cover adapter/message
mapping, graph lanes/ref pills/description widths, inline details/file tree/diff
descriptors, context menus/ref validation, Find, Settings/remote mapping,
Branches filter, compare, review, emoji, shortcuts, tooltip, theme, chunked
archive creation/save/cancel/error/cleanup, Open Source Control relay, live
manifest entry, offline dist assets and legacy rollback copies.

## P3b integration (applied)

1. `orca-plugin.json`: `git-graph` (`.orcg`) now points at
   `src/graph-next/dist/index.html` with `"frame": "isolated"` so
   `orca.files.saveAs` is available for archives. Keep `git-graph-legacy.html`
   as the rollback target.
2. `package.json`: `build:graph-next` and combined `build` scripts added;
   existing `build:ui`, `build:helper`, `typecheck`, `test` unchanged.
3. Worker/protocol: `graph.openSourceControl` relays
   `commands.run('sidebar.sourceControl.toggle')` from the worker (frames never
   call `commands.run` directly); `graph.archive` + `graph.archiveChunk` +
   `graph.archiveCleanup` implement chunked local archives (metadata-only
   response; chunks <=384 KiB; 24 MiB cap; safe resolved commit; TTL/cleanup).
   Remote repositories return a structured `unsupported_remote` error until the
   SSH helper gains an archive op (helper 0.4.0 does not have one).
4. Root `NOTICE`, `licenses/mhutchie-vscode-git-graph-v1.4.6-MIT.txt` and
   `THIRD_PARTY_NOTICES.md` cover the live graph-next port and rollback copies.
5. Rollback: set the `git-graph` custom editor entry back to
   `src/graph-legacy.html` (remove `"frame": "isolated"`), rebuild/reload; the
   legacy graph tests load `graph-legacy.html` and the new worker handlers are
   additive.
