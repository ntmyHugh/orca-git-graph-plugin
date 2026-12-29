# Third-party notices — `src/graph-next/` (P3 Git Graph UI rebuild)

This directory contains the P3 rebuilt Git Graph web UI. Its frontend base is a
wholesale port of the MIT-licensed **mhutchie/vscode-git-graph v1.4.6** web
frontend, re-wired to this plugin's Orca adapter/worker/core/helper data layer
and extended with the plugin's own 1.30-level features (Find, Repository
Settings, Branch multi-select/glob, colored typed ref pills, compare, Code
Review, emoji, shortcuts, remote/session flows).

## 1. mhutchie/vscode-git-graph v1.4.6 — MIT License

- Repository: https://github.com/mhutchie/vscode-git-graph
- Tag: `v1.4.6` (commit `e56379d616f8b0b8ee075497948131c31639f6b1`, tree
  `d118fee883d85175468bf7b65567981a8ebc7e05`)
- Copyright: Copyright (c) 2019-present, mhutchie
- License: MIT (full text below; unmodified reference copy and manifest are in
  `docs/reference/mhutchie-1.4.6/`, including `LICENSE`, `SOURCE.md` and
  `UPSTREAM-MANIFEST.sha256`).
- Version boundary: only v1.4.6 was used. **v1.5.0 and later (including
  v1.30.0) are not MIT licensed and no source code or assets from them were
  copied or adapted.** The 1.30-level capabilities in this directory were
  implemented from this plugin's own existing source (`src/graph.js`,
  `src/graph.css`, `src/ui-core.js`, `src/panel.js`) and the behavioral
  behavior covered by this plugin's own tests.

Adapted with per-file attribution headers:

| New file | Adapted from mhutchie v1.4.6 |
| --- | --- |
| `graph.ts` | `web/graph.ts` (Branch/Vertex/Graph SVG lanes, vertex layout, rounded/angular paths, shadow paths, current hollow node, expanded-commit stretch, lane gradient mask) |
| `dropdown.ts` | `web/dropdown.ts` (filtered dropdown DOM/filter/no-results behavior; `Dropdown` class) |
| `app.ts` | `web/main.ts` (GitGraphView table/column resizers/ref pills/file tree/context menu/dialog/form/ref validation structure and layout hooks); extended for Orca features |
| `dropdown.css` | `media/dropdown.css` (dropdown/filter/no-results styles) |
| `main.css` | `media/main.css` (controls, graph, table, commit details two-column layout, file tree, ref pills, loading, context menu, dialogs, buttons) |
| `icons.ts` | `web/main.ts` `svgIcons` (alert, branch, close, tag, loading, openFolder, closedFolder, file) |

Carried over from this plugin's own existing UI (not third-party code from
mhutchie >= 1.5.0): Find widget, Settings tabs/User Details/Remotes/Issue
Linking/PR/Columns/palette/Export/Remote Execution mapping, Branch
multi-select/glob/Show Remote Branches, colored typed ref pills/HEAD/stash/
muted rows, compare, Code Review, emoji shortcodes, keyboard shortcuts, hover
tooltip, uncommitted/stash/tag/context-menu extensions, session/multi-repo/
remote badges, sticky toasts and theme token bridge patterns (`src/graph.css`,
`src/ui-core.js`, `src/graph.js`, `src/panel.js`).

### MIT License text (mhutchie/vscode-git-graph v1.4.6)

```text
MIT License

Copyright (c) 2019-present, mhutchie

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 2. Microsoft Visual Studio Code 1.151.1 — MIT License / codicons CC-BY-4.0

No VSCode source files were copied into `src/graph-next/`. The theme token
bridge (`main.css`, `theme.ts`) reads Orca's `--orca-*` CSS tokens and falls
back to VSCode-compatible `--vscode-*` names / light/dark palettes documented
by the P1/P2 references under `references/vscode-ui/` (VSCode 1.151.1, MIT,
Copyright (c) Microsoft Corporation; see `references/vscode-ui/SOURCE.md` and
`licenses/vscode.txt`). If any P3b integration imports P1/P2 assets (e.g.
`src/ui-next/codicon.ttf`, CC-BY-4.0), their notices in
`src/ui-next/THIRD_PARTY_NOTICES.md` and the root `NOTICE` apply.

## 3. Root notice updates (completed in P3b)

P3b integrated `src/graph-next/dist/index.html` as the live `git-graph` custom
editor (`"frame": "isolated"`, `.orcg`) and completed the notices:

1. Root `NOTICE` section 1 now lists the wholesale v1.4.6 port in
   `src/graph-next/` (source and built `dist/`) and the legacy rollback copies
   `src/graph-legacy.*` / `src/graph.*`, and references this notice file.
2. `licenses/mhutchie-vscode-git-graph-v1.4.6-MIT.txt` is a verbatim copy of
   the upstream v1.4.6 MIT LICENSE (SHA-256 `a5ea16b0...`).
3. The graph-next entry does not import P1/P2 VSCode-derived assets; P1/P2
   VSCode MIT and codicon CC-BY-4.0 notices remain in root `NOTICE` section 4
   and `src/ui-next/THIRD_PARTY_NOTICES.md`.
4. `src/graph-next/dist/` is self-contained/offline; rebuilding it via
   `npm run build:graph-next` does not add network/CDN assets or third-party
   code beyond the notices above.
