# VSCode UI Source References (P1 foundation)

This folder contains unmodified reference copies of selected **Microsoft VSCode** UI
source files, plus the codicon font, used to port UI primitives faithfully in
`src/ui-next/`. It is a read-only reference tree; the plugin never imports from it at
runtime. Files keep their original copyright headers.

## Upstream pin

| Field | Value |
| --- | --- |
| Repository | https://github.com/microsoft/vscode |
| Tag | `1.151.1` (lightweight tag -> commit; matches the QA baseline `VSCode 1.151.1`) |
| Commit | `5333c1dd678257d8b3d71cbd683e0923ad2d3d0d` |
| Tree | `65972f23f64f43f0ae46115e326491030ebcf334` |
| Commit date | 2026-12-19T00:41:15Z |
| Commit subject | `fix: cherry-pick c00d450dc609 from v8 (#354320)` |
| Raw URL pattern | `https://raw.githubusercontent.com/microsoft/vscode/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/<path>` |
| VSCode license | MIT (`LICENSE.txt`, Copyright (c) 2015 - present Microsoft Corporation) |

Source files were fetched on 2026-12-28 via direct HTTPS (`raw.githubusercontent.com`)
and verified against the pinned commit. `UPSTREAM-MANIFEST.sha256` lists SHA-256 for
every file in this folder except this document and the manifest itself (98 files).

### Codicon font provenance

VSCode does not check `codicon.ttf` into the repository. Its
`src/vs/base/browser/ui/codicons/codicon/README.md` says the font is copied from the
`@vscode/codicons` npm package at build time. VSCode `1.151.1` root `package.json`
declares `"@vscode/codicons": "^0.0.46-54"`; the matching published version
`0.0.46-54` was downloaded:

| Field | Value |
| --- | --- |
| Package | `@vscode/codicons@0.0.46-54` |
| Tarball | https://registry.npmjs.org/@vscode/codicons/-/codicons-0.0.46-54.tgz |
| Tarball SHA-256 | `13720cefd5f4f0253eba28438d330073e473763764a322dad63e0491f71d6b64` |
| npm shasum | `816b375e6c870fbaba2786c675a648f4804bc8bc` |
| npm integrity | `sha512-TscdbBK+qTBVd2e3VWm5rlnlm0zG4PR8UpCeMaxBln62mgxYe7bkw8xn1neJPxzKw589qKBeHb8E/PCG9ul3BA==` |
| Package license | `CC-BY-4.0` (icons; `codicon-package-LICENSE.txt`, Copyright (c) Microsoft Corporation) |
| Code license | MIT (`codicon-package-LICENSE-CODE.txt`) |

Files taken from that package:

- `src/vs/base/browser/ui/codicons/codicon/codicon.ttf` (font, SHA-256
  `23be5166868149da1b899f16e28dc2ce84ba04fd75e7dce46de2185f8d33786b`)
- `src/vs/base/browser/ui/codicons/codicon/codicon-icons.generated.css` (package
  `dist/codicon.css`, all base codicon glyph rules)
- `codicon-package-LICENSE.txt`, `codicon-package-LICENSE-CODE.txt`,
  `codicon-package-package.json`

Attribution note: the codicon **glyphs** are CC-BY-4.0 by Microsoft; the icon CSS/TS
code and the rest of VSCode are MIT. Any distributed copy of the font in `src/ui-next/`
must retain both notices (see `src/ui-next/THIRD_PARTY_NOTICES.md`).

## What was captured and why

The tree mirrors upstream repo-relative paths. Files are kept in full (not excerpts)
where they are small enough to audit; the largest files (`commands.ts`,
`repository.ts`, `package.json`, `scmViewPane.ts`, `abstractTree.ts`) are also kept in
full because they are the authoritative behavior references for later phases. For P1
the relevant parts are the CSS/classes/algorithms listed below.

### Codicons

| Upstream path | Use in P1 |
| --- | --- |
| `src/vs/base/browser/ui/codicons/codicon/{codicon.css,codicon-modifiers.css,codicon.ttf}` | `@font-face`, `.codicon[class*='codicon-']`, spin keyframes (`codicon-spin` 1.5s steps(30)), `.codicon-modifier-spin`, `.codicon-modifier-disabled` |
| `src/vs/base/browser/ui/codicons/codiconStyles.ts` | how the workbench injects the font style + generated glyph class rules |
| `src/vs/base/common/codiconsLibrary.ts` | generated `id -> codepoint` map |
| `src/vs/base/common/codicons.ts` | `codiconsDerived` aliases (e.g. `menuSelection` -> `check`, `menuSubmenu` -> `chevron-right`, `dropDownButton` 0xeab4) |
| `src/vs/base/common/codiconsUtil.ts` | `register()` behavior |
| `src/vs/base/common/iconLabels.ts` | `$(icon-name)` inline label parsing, spin modifier syntax `$(sync~spin)`, `stripIcons`, aria label helpers |

### Base UI primitives

| Upstream path | Use in P1 |
| --- | --- |
| `src/vs/base/browser/ui/button/{button.ts,button.css}` | `.monaco-button`, `.monaco-text-button`, `.secondary`, `.small`, `.disabled`, `.monaco-button-dropdown`, separator, dropdown button, `ButtonWithDescription` |
| `src/vs/base/browser/ui/dropdown/dropdown.css` | `.monaco-dropdown`, `.dropdown-label`, `.monaco-dropdown-with-primary` (split action + dropdown base) |
| `src/vs/base/browser/ui/actionbar/{actionbar.ts,actionbar.css,actionViewItems.ts}` | `.monaco-action-bar`, `.actions-container`, `.action-item`, `.action-label`, `.action-label.codicon`, separator, `.disabled`, vertical menu action bar, focus/active classes |
| `src/vs/base/browser/ui/toolbar/{toolbar.ts,toolbar.css}` | `.monaco-toolbar`, `.toolbar-toggle-more`, responsive classes |
| `src/vs/base/browser/ui/progressbar/{progressbar.ts,progressbar.css}` | `.monaco-progress-container`, `.progress-bit`, `.active/.discrete/.infinite/.infinite-long-running/.done`, `@keyframes progress` |
| `src/vs/base/browser/ui/menu/menu.ts` | menu DOM (`monaco-menu-container > .monaco-menu > .monaco-action-bar.vertical > .actions-container > .action-item > a.action-menu-item`), check/submenu/keybinding spans, separator/header, keyboard navigation, **in-file `getMenuWidgetCSS` (lines 1513-2074)** since there is no `menu.css` |
| `src/vs/base/browser/ui/contextview/{contextview.ts,contextview.css}` | `.context-view`, `.context-view.fixed` |
| `src/vs/platform/theme/browser/defaultStyles.ts` | how widget styles are bound to `--vscode-*` tokens |
| `src/vs/platform/theme/common/sizes/baseSizes.ts`, `sizeUtils.ts`, `semanticSizes.ts` | modern size/radius/spacing tokens (`cornerRadius-*`, `spacing-size*`, `strokeThickness`, `fontSize-label2`, `fontWeight-*`, `codiconFontSize`) |
| `src/vs/platform/theme/common/colorUtils.ts` | `asCssVariableName()` (`--vscode-${id.replace(/\./g, '-')}`) |
| `src/vs/base/common/themables.ts` | `ThemeIcon.asClassNameArray()` (`codicon codicon-*` + modifier classes) and `$(icon~modifier)` expression |
| `src/vs/platform/actions/common/actions.ts` | `MenuItemAction.class = icon && ThemeIcon.asClassName(icon)` (menu item icon class source) |
| `src/vs/base/browser/ui/iconLabel/{iconLabel.ts,iconlabel.css,iconLabels.ts}` | `.monaco-icon-label`, `-iconpath`, `-container`, `-name-container`, `.label-name`, description, suffix, badge |
| `src/vs/base/browser/ui/inputbox/{inputBox.ts,inputBox.css}` | `.monaco-inputbox > .ibwrapper > input.input`, `.mirror`, `.synthetic-focus`, action bar slot |
| `src/vs/base/browser/ui/findinput/{findInput.ts,findInput.css,findInputToggles.ts}` | `.monaco-findInput`, `.controls`, match-case/whole-word/regex toggles |
| `src/vs/base/browser/ui/toggle/{toggle.ts,toggle.css}` | `.monaco-custom-toggle`, `.monaco-checkbox`, checked styles via `--monaco-custom-toggle-*` |
| `src/vs/base/browser/ui/list/{list.css,listView.ts,listWidget.ts,rowCache.ts,rangeMap.ts}` | `.monaco-list`, `.monaco-list-rows`, absolute `.monaco-list-row` rows, row recycling (`rowCache.ts`), height/offset mapping (`rangeMap.ts`) |
| `src/vs/base/browser/ui/tree/{media/tree.css,tree.ts,abstractTree.ts}` | `.monaco-tl-row`, `.monaco-tl-indent`, `.monaco-tl-twistie` (collapsed rotate -90deg, loading spin), `.monaco-tl-contents` |
| `src/vs/workbench/browser/media/style.css` | workbench font stack, `.codicon` color/size, focus-visible outlines, **action-bar hover/toggled background rules at end of file**, dropdown select arrow |
| `src/vs/base/browser/ui/keybindingLabel/keybindingLabel.css`, `src/vs/base/browser/ui/countBadge/countBadge.css` | keybinding and count/badge primitives |
| `src/vs/platform/actions/browser/menuEntryActionViewItem.css` | `.monaco-dropdown-with-default` (split action + dropdown), toggled states |
| `src/vs/workbench/browser/actions/media/actions.css` | (auxiliary; mostly quick-input/screencast) |

### Theme tokens

| Upstream path | Use in P1 |
| --- | --- |
| `src/vs/platform/theme/common/colors/baseColors.ts` | `foreground`, `disabledForeground`, `errorForeground`, `descriptionForeground`, `icon.foreground`, `focusBorder`, text link, etc. defaults |
| `src/vs/platform/theme/common/colors/listColors.ts` | list hover/selection/focus/outline/highlight defaults |
| `src/vs/platform/theme/common/colors/inputColors.ts` | input/dropdown/button/checkbox/keybinding label defaults |
| `src/vs/platform/theme/common/colors/menuColors.ts` | menu foreground/background/selection/separator defaults |
| `src/vs/platform/theme/common/colors/miscColors.ts` | badge/scrollbar/progressBar defaults |
| `src/vs/platform/theme/common/colors/editorColors.ts` | `editorWidget.*`, `widget.shadow`, editor widget border |
| `extensions/theme-defaults/themes/{dark,light}_{modern,plus,vs}.json` | Light Modern / Dark Modern (VSCode themes) concrete palette values, incl. button/list/menu/sideBar/statusBar |
| `extensions/theme-defaults/themes/{2026-light,2026-dark}.json`, `extensions/theme-defaults/package.json` | VSCode 1.151.1 default Light 2026 / Dark 2026 themes layered on Light/Dark Modern (used as `theme.js` fallback palettes) |
| `extensions/git/package.json` (`contributes.colors`) | `gitDecoration.*ResourceForeground` (added/modified/deleted/renamed/untracked/ignored/stageModified/stageDeleted/conflicting/submodule) dark+light values |
| `src/vs/workbench/contrib/scm/browser/scm.contribution.ts` | SCM view registration/commands (colors in this tag are in other contributions; graph colors are deferred to P3) |

### SCM / Git view behavior

| Upstream path | Use in P1 |
| --- | --- |
| `src/vs/workbench/contrib/scm/browser/scmViewPane.ts` | renderers & templates: `SCMActionButton` (lines 2722-2807), `ActionButtonRenderer` (176-235), `InputRenderer`, `ResourceGroupRenderer` (523-587), `ResourceRenderer` (589-811), row heights (`ListDelegate`: 22px rows, action button 26px, input dynamic), `SCMTreeSorter` |
| `src/vs/workbench/contrib/scm/browser/scmRepositoryRenderer.ts` | repository header template: `.scm-provider > .icon + .monaco-icon-label + .actions(toolbar) + .count` |
| `src/vs/workbench/contrib/scm/browser/media/scm.css` | `.scm-provider`, `.actions`, row line-height 22px, `.resource-group > .name/.actions/.count`, `.resource > .name`, hover action visibility, `.button-container`, `.scm-editor`, commit button dropdown styles |
| `src/vs/workbench/contrib/scm/browser/scmInput.ts` | commit message input (`.scm-editor`, toolbar, validation, placeholder from `{0}` keybinding) |
| `src/vs/workbench/contrib/scm/browser/{menus.ts,scmViewPaneContainer.ts}`, `src/vs/workbench/contrib/scm/common/{scm.ts,scmService.ts}` | menu wiring and data model |
| `extensions/git/src/actionButton.ts` | **action button precedence** (`Commit Changes (enabled)` > `Publish Branch` > `Sync Changes` > `Commit Changes (disabled)`), spinning icon when `isSyncInProgress` (`$(sync~spin)`), ahead/behind label `$(arrow-up)`/`$(arrow-down)` with leading counts, `shortTitle` |
| `extensions/git/src/postCommitCommands.ts` | commit primary title `$(check) Commit`, tooltip `Commit Changes on "<branch>"`, dropdown commit groups (`Commit`, `Commit (Amend)`, provider `Commit & Push` / `Commit & Sync`) |
| `extensions/git/src/sourceControl.ts` | groups order (`merge`, `index` = "Staged Changes", `workingTree` = "Changes", `untracked`), `hideWhenEmpty`, `alwaysShowStagedChangesResourceGroup`, placeholder `Message ({0} to commit on "{1}")`, countBadge `all|tracked|off`, untrackedChanges `mixed|separate|hidden`, input enabled while commit runs |
| `extensions/git/src/decorationProvider.ts` | URI -> `gitDecoration.*` colors + `tools`/`~`/`!`/`*` badges, status letter mapping |
| `extensions/git/src/statusbar.ts` | status bar sync/commit/publish items |
| `extensions/git/src/{repository.ts,commands.ts,model.ts,main.ts,icons.ts}` | repository state, commands, SCM menu contributions, icon ids (`repo`, `worktree`, `cloud-upload`, `sync`, `refresh`, `ellipsis`, ...) |
| `extensions/git/package.json` | `contributes.commands` (commit/stage/unstage/clean/fetch/pull/push/sync/checkout/...), `contributes.menus` (`scm/title`, `scm/repository`, `scm/sourceControl`, `scm/resourceGroup/context`, `scm/resourceState/context`, ... groups & inline flags), `contributes.colors`, `contributes.configuration` (`git.enableSmartCommit`, `git.showActionButton`, `git.countBadge`, `git.alwaysShowStagedChangesResourceGroup`, `git.untrackedChanges`, `git.postCommitCommand`, ...) |

## What P1 actually consumes

The Phase P1 demo (`src/ui-next/`) ports the following faithfully from these refs with
MIT attribution in each source header:

1. Codicon font + `.codicon` / `.codicon-modifier-spin` CSS (from `codicon.css`,
   `codicon-modifiers.css`, derived rules from `codicons.ts` + generated CSS).
2. Buttons, split/dropdown buttons, action bar/toolbar, progress bar, menu/context
   menu, icon label, input box, find input (with case/word/regex toggles), checkbox
   toggle, and tree/list rows (rendered with the real `.monaco-list-row` /
   `.monaco-tl-*` class structure and VSCode CSS rules).
3. `--vscode-*` theme bridge: Light Modern / Dark Modern palettes assembled from
   `baseColors.ts` + `listColors.ts` + `inputColors.ts` + `menuColors.ts` +
   `miscColors.ts` + `editorColors.ts` + `dark_modern.json`/`light_modern.json` +
   `extensions/git/package.json` gitDecoration values, with every token falling back
   to stable values and `--orca-*` variables able to override the bridge when present.
4. SCM repo header + worktree/action bar + commit box + file tree rows template
   structure, applying the Git extension action button precedence and busy/spin states.

Not ported in P1 (deferred to P2/P3): full SCM view data services, git extension
repository/model/commands, SCM history graph colors, mhutchie Git Graph webview, and
Monaco diff editor integration.

## Re-downloading

```powershell
$sha = '5333c1dd678257d8b3d71cbd683e0923ad2d3d0d'
# each path listed in UPSTREAM-MANIFEST.sha256 (strip the first 66 chars)
$url = "https://raw.githubusercontent.com/microsoft/vscode/$sha/<path>"
# codicon.ttf: npm pack @vscode/codicons@0.0.46-54 / registry tarball above
```

If GitHub direct requests return transient `503 Backend.max_conn reached` (raw) or
connection resets, retry with short backoff; the AGENTS proxy fallback can be used in
the same command if direct fails.
