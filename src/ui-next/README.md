# `src/ui-next/` — VSCode UI primitives (Phase P1)

Standalone, zero-dependency HTML/CSS/JS port of VSCode 1.151.1 UI primitives and the
Source Control view templates. Not wired into `orca-plugin.json` or existing UI yet;
`src/panel.*`, `src/graph.*`, `src/worker.ts` stay untouched until parity phases.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Standalone demo entry (primitives gallery + SCM sidebar replica) |
| `codicons.css` + `codicon.ttf` | VSCode codicon font, base glyph rules, derived aliases, `.codicon-modifier-spin` |
| `ui-next.css` | Ported VSCode CSS (button, actionbar, toolbar, progressbar, menu, contextview, iconlabel, inputbox, findinput, toggle, list, tree, SCM rows) |
| `demo.css` | Demo page only layout (uses `--vscode-*` tokens) |
| `icons.js` | `$(icon)` / `$(icon~modifier)` parsing, `stripIcons`, icon spans |
| `theme.js` | Light/Dark 2026 fallback palettes, `--vscode-*` variables, Orca `--orca-*` bridge mapping, `applyTheme(mode)` |
| `primitives.js` | `ActionBar`, `Toolbar`, `Button`, `ButtonWithDropdown`, `ProgressBar`, `Toggle`, `Checkbox`, `InputBox`, `FindInput`, `IconLabel`, `Menu`, `showContextMenu`, `RangeMap`, `VirtualList` |
| `scm.js` | `ScmView` (repo header/worktree action bar, refresh/sync/commit busy states, commit input/button/menu, resource groups, file tree rows, status decoration, menus) |
| `demo.js` | Demo data + gallery + query presets used for screenshots/tests |
| `THIRD_PARTY_NOTICES.md` | MIT (VSCode) + CC-BY-4.0 / MIT (codicons) attribution |
| `../../src/ui-next.test.ts` | jsdom tests (orca/testing) for primitives, theme bridge, SCM busy/error/success states |

## Open the demo

```powershell
# Full demo page (gallery + SCM sidebar)
start src/ui-next/index.html

# SCM-only (360px style sidebar; used for baseline comparison / plugin shot)
start "src/ui-next/index.html?view=scm&theme=light"

# Other presets
# ?theme=light|dark|orca-light|orca-dark
# ?view=full|scm
# ?sync=busy|success|error
# ?refresh=busy
# ?menu=more|commit|branch|context|file
```

`window.__uiNextDemo` exposes the live demo instance (`view`, `setTheme`, `setStatus`,
`flags`, `delays`, `openPresetMenu`) and `window.__UINEXT_DEMO_OPTIONS__` /
`window.__UINEXT_QUERY__` can preset options for previewing states without modifying
repository files.

## Theme bridge

`UINext.theme.applyTheme(mode, { document, workbench, simulateOrca })`:

- `light` / `dark`: VSCode 1.151.1 Light 2026 / Dark 2026 palettes (assembled from
  `light_modern`/`dark_modern` + `2026-light`/`2026-dark` + color registry defaults).
- `orca-light` / `orca-dark`: sets every mapped `--vscode-*` variable to
  `var(--orca-<token>, <fallback>)` so Orca frame tokens override them live; Git
  decoration colors stay on the VSCode semantic palette. When the host does not expose
  `--orca-*` variables the demo falls back to the Orca neutral palette from
  `src/editor/theme.ts` for previewing.

## Tests

```powershell
npx tsc -p .            # typecheck (tests are TS; module scripts are plain JS)
orca plugin test .      # runs src/ui-next.test.ts together with the existing suite
```

See `THIRD_PARTY_NOTICES.md` for source versions and licensing.
