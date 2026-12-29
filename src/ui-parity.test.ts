import { assert, test } from 'orca/testing'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

function repoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [path.resolve(here, '..'), here, process.cwd()]
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'orca-plugin.json'))) return candidate
  }
  throw new Error('Cannot find repository root')
}

function readRepoFile(relative: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(here, relative),
    path.resolve(here, '..', relative),
    path.resolve(process.cwd(), relative)
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return fs.readFileSync(candidate, 'utf8')
  }
  throw new Error('Cannot find ' + relative)
}

function assertContainsAll(text: string, markers: string[], label: string): void {
  for (const marker of markers) {
    assert.ok(text.includes(marker), `${label} is missing baseline marker: ${marker}`)
  }
}

test('Source Control panel implements the VSCode baseline layout markers', () => {
  const html = readRepoFile('src/panel.html')
  const bootstrap = readRepoFile('src/panel.js')
  const app = readRepoFile('src/ui-next/panel-app.js')
  const runtime = readRepoFile('src/ui-next/panel-runtime.js')
  const css = readRepoFile('src/panel.css')
  const uiNextCss = readRepoFile('src/ui-next/ui-next.css')
  const codiconsCss = readRepoFile('src/ui-next/codicons.css')
  const legacyHtml = readRepoFile('src/panel-legacy.html')
  const legacyCss = readRepoFile('src/panel-legacy.css')
  const legacyJs = readRepoFile('src/panel-legacy.js')

  assertContainsAll(
    html,
    [
      'Source Control',
      'panel.css',
      'ui-core.js',
      'ui-next/codicons.css',
      'ui-next/ui-next.css',
      'ui-next/icons.js',
      'ui-next/theme.js',
      'ui-next/primitives.js',
      'ui-next/scm.js',
      'ui-next/panel-runtime.js',
      'ui-next/panel-app.js',
      'panel.js',
      'monaco-workbench',
      'scm-view',
      'list-host'
    ],
    'panel.html'
  )
  assert.ok(html.indexOf('ui-core.js') < html.indexOf('ui-next/primitives.js'), 'ui-core.js must load before ui-next scripts')
  assert.ok(html.indexOf('ui-next/primitives.js') < html.indexOf('ui-next/panel-app.js'), 'primitives load before panel-app.js')
  assert.ok(html.indexOf('ui-next/panel-app.js') < html.indexOf('panel.js'), 'panel-app.js loads before bootstrap panel.js')

  // VSCode primitives / SCM templates / theme bridge / codicons wired into the live panel.
  assertContainsAll(
    app,
    [
      'UINext',
      'VirtualList',
      'ProgressBar',
      'ButtonWithDropdown',
      'InputBox',
      'FindInput',
      'Toolbar',
      'showContextMenu',
      'monaco-list-row',
      'monaco-tl-row',
      'monaco-tl-twistie',
      'monaco-tl-indent',
      'monaco-tl-contents',
      'scm-provider',
      'scm-input',
      'scm-editor',
      'scm-commit-textarea',
      'monaco-icon-label',
      'monaco-decoration-badge-content',
      'monaco-count-badge',
      'monaco-action-bar',
      'refresh~spin',
      'sync~spin',
      'commit-btn',
      'commit-menu-btn',
      'branch-btn',
      'sync-btn',
      'refresh-btn',
      'panel-toast',
      'changes-truncated',
      'load-more-changes',
      'Remote Mapping Settings',
      'Checkout Branch/Tag',
      'Remote helper (SSH)',
      'Source Control (Ctrl+Shift+G)',
      'pending changes',
      'Message (Ctrl+Enter to commit on "',
      'Commit Changes on "',
      'Commit All Changes',
      'Commit Staged Changes',
      'More Commit Actions...',
      'Changes',
      'Staged Changes',
      'Discard Changes',
      'Stage Changes',
      'Unstage Changes',
      'Stage All Changes',
      'Unstage All Changes',
      'Discard All Changes',
      'Create Branch...',
      'Refresh',
      'remote.config',
      'scrollIntoView',
      'Ctrl+Enter to commit',
      'applyTheme',
      'data-orca-host',
      'simulateOrca: false'
    ],
    'ui-next/panel-app.js'
  )
  assertContainsAll(
    runtime,
    [
      'meta.workspaces',
      'sc.data',
      'sc.commit',
      'sc.stage',
      'sc.unstage',
      'sc.discard',
      'sc.openDiff',
      'openDiffInEditor',
      'Opened diff in editor',
      'sc.checkout',
      'sc.sync',
      'graph.open',
      'git.branches',
      'git.op',
      'Pull ',
      'Synchronize Changes',
      'meta.changed',
      'focusedId',
      'REMOTE_NETWORK_REQUEST_TIMEOUT_MS',
      'refreshing',
      'syncing',
      'sourceControl.sessionKey',
      'sourceControl.scopeRoot',
      'sourceControl.collapsedRepos',
      'pendingCount',
      'loadMoreSc',
      'doStage',
      'doDiscard',
      'doCommit',
      'doSync'
    ],
    'ui-next/panel-runtime.js'
  )
  // Keyboard shortcut handler for Ctrl/Cmd+Enter commit.
  assert.match(app, /ctrlKey \|\| event\.metaKey/)
  assert.match(app, /event\.key === 'Enter'/)
  // Commit button is disabled when there are no changes.
  assert.match(app, /disabled: !dirty/)
  // Branch, ahead/behind sync, splitChanges and ARIA labels.
  assert.match(runtime, /wt\.isMain/)
  assert.match(runtime, /splitChanges/)
  assert.match(app, /aria-label/)
  assert.match(bootstrap, /ui=legacy|get\('ui'\) === 'legacy'/)
  assert.match(bootstrap, /sourceControl\.ui/)
  assert.match(bootstrap, /panel-legacy\.html/)

  // Legacy hand-written panel remains available as src/panel-legacy.*
  assertContainsAll(
    legacyHtml,
    ['Source Control', 'panel-legacy.css', 'ui-core.js', 'panel-legacy.js'],
    'panel-legacy.html'
  )
  assertContainsAll(legacyJs, ['meta.workspaces', 'sc.data', 'sc.commit', 'wt-section', "getElementById('menu-layer')"], 'panel-legacy.js')
  assertContainsAll(legacyCss, ['.wt-section', '.repo-children', '--scm-commit-bg'], 'panel-legacy.css')

  assertContainsAll(
    css,
    [
      '--vscode-sideBar-background',
      '--vscode-sideBar-foreground',
      '--vscode-button-background',
      '--vscode-button-foreground',
      '--vscode-focusBorder',
      '--vscode-input-background',
      '--vscode-list-hoverBackground',
      '--vscode-gitDecoration-addedResourceForeground',
      '.scm-pane-header',
      '.scm-view .monaco-list-row',
      '.scm-view .monaco-list-row.repo-row .scm-provider.repo-header',
      '.scm-view .monaco-list-row.wt-row .wt-header',
      '.scm-view .scm-editor',
      '.scm-view .scm-commit-textarea',
      '.commit-row-row',
      '.monaco-button-dropdown',
      '.resource-group',
      '.monaco-decoration-badge-content',
      '.changes-truncated',
      '.panel-toast.error',
      '.panel-toast.progress',
      '.modal-backdrop',
      '.mapping-host',
      '.ref-item',
      '.codicon-refresh.codicon-modifier-spin',
      'prefers-reduced-motion'
    ],
    'panel.css'
  )
  assertContainsAll(
    uiNextCss,
    ['.monaco-list', '.monaco-tl-row', '.monaco-progress-container', '.context-view', '.monaco-menu', '.scm-view .scm-provider'],
    'ui-next/ui-next.css'
  )
  assertContainsAll(codiconsCss, ['@font-face', 'codicon-refresh', 'codicon-modifier-spin'], 'ui-next/codicons.css')
})
test('Git Graph legacy fallback implements the mhutchie baseline UI markers', () => {
  const html = readRepoFile('src/graph-legacy.html')
  const js = readRepoFile('src/graph-legacy.js')
  const css = readRepoFile('src/graph-legacy.css')

  assertContainsAll(
    html,
    [
      'Graph',
      'Description',
      'Date',
      'Author',
      'Commit',
      'Repo:',
      'Branches:',
      'Find (Ctrl+F)',
      'Open in Terminal',
      'Repository Settings',
      'Fetch from Remote(s)',
      'Refresh (+R)',
      'Find in message, date, author, hash, branch or tag',
      'col-resizer',
      'find-bar',
      'compare-bar',
      'tooltip',
      'ui-core.js',
      'graph-legacy.js'
    ],
    'graph-legacy.html'
  )
  assert.ok(html.indexOf('ui-core.js') < html.indexOf('graph-legacy.js'), 'ui-core.js must load before graph-legacy.js')
  assert.equal((html.match(/class="col-resizer"/g) ?? []).length >= 4, true)

  assertContainsAll(
    js,
    [
      'graph.data',
      'graph.detail',
      'graph.compare',
      'graph.refsContaining',
      'graph.terminal',
      'git.branches',
      'git.op',
      'git.remotes',
      'git.tagDetail',
      'meta.workspaces',
      'file.open',
      'Uncommitted Changes',
      'Load More Commits',
      'Show All',
      'Files Changed',
      'Diff',
      'Compare ',
      'Compare with Selected Commit',
      'Compare with Uncommitted Changes',
      'Compare with HEAD',
      'Loading references',
      'Remote branches',
      'Stashes',
      'Not contained in any branch or tag',
      // Context menu operations from baseline section 3.
      'Checkout Branch',
      'Create Branch...',
      'Delete Branch',
      'Rename Branch...',
      'Reset Branch to Commit...',
      'Merge into Current Branch',
      'Rebase Current Branch onto',
      'Fetch',
      'Pull',
      'Push',
      'View Tag Details',
      'Push Tag...',
      'Delete Tag',
      'Add Tag at Commit...',
      'Checkout Commit',
      'Cherry Pick Commit',
      'Drop Commit',
      'Revert Commit',
      'Merge Commit into Current Branch',
      'Apply Stash',
      'Pop Stash',
      'Create Branch From Stash...',
      'Drop Stash',
      'Clean Untracked Files',
      'Reset Hard (Discard All Changes)',
      'Stash Changes...',
      'Stash Staged Changes',
      'Copy Commit Hash',
      'Copy Commit Message',
      'Copy Branch Name',
      'Copy Stash Name',
      'Copy Tag Name',
      'Repository Settings',
      'Remotes',
      'Issue Linking',
      'Pull Request Creation',
      'Columns',
      'Graph Style & Colors',
      'Export Configuration',
      'Add Remote',
      'Prune',
      'Set',
      'Export Config',
      'Open PR Page',
      'Reset Columns',
      'find-bar',
      'stepFind',
      'locateHead',
      'viewed-toggle',
      'Mark Viewed',
      'buildDetailContinuationSvg',
      'formatFullCommitDate',
      'parent-link',
      'SWIMLANE_WIDTH = 16',
      'SWIMLANE_OFFSET_X = 8',
      'pruneReviewState',
      'remapPaletteColor',
      'buildPrUrl',
      'emojify',
      'commitTypePrefix',
      'nextColumnWidth',
      'branchFilter',
      'filterCommitsByBranches',
      'parsePatchSections',
      'openExternal',
      'orca.storage'
    ],
    'graph-legacy.js'
  )
  // Keyboard shortcuts: Ctrl/Cmd+F find, H locate HEAD, R refresh, S / Shift+S stash.
  assert.match(js, /mod && key\.toLowerCase\(\) === 'f'/)
  assert.match(js, /key === 'h' \|\| key === 'H'/)
  assert.match(js, /key === 'r' \|\| key === 'R'/)
  assert.match(js, /key === 's' \|\| key === 'S'/)
  assert.match(js, /event\.shiftKey/)
  // Compare gesture: click one commit, Ctrl/Cmd-click a second.
  assert.match(js, /event\.ctrlKey \|\| event\.metaKey/)
  // Branch selection filters and custom glob.
  assert.ok(/mode: patterns\.length \? 'glob' : 'all'/.test(js), 'graph.js uses a custom branch glob filter')
  assert.ok(/mode: selection\.size \? 'selected' : 'all'/.test(js), 'graph.js uses a selected-branches filter')
  // Context menu triggers on rows/pills.
  assert.match(js, /addEventListener\('contextmenu'/)
  // Tooltip on graph node hover.
  assert.match(js, /addEventListener\('mouseenter'/)
  // Hideable columns via header context menu and settings.
  assert.match(js, /classList\.toggle\('hide-'/)
  assert.match(js, /col-resizer/)

  assertContainsAll(
    css,
    [
      '--orca-background',
      '--orca-foreground',
      'font-size: 13px',
      'padding: 6px 12px',
      'line-height: 24px',
      'padding: 0 4px',
      'border-bottom: 1px solid rgba(128, 128, 128, 0.5)',
      '.row.current .desc-text',
      'font-weight: 700',
      '.graph-svg path.line',
      'stroke-width: 2',
      '.graph-svg path.shaddow',
      '.graph-svg circle.node',
      'stroke-width: 1',
      '.graph-svg circle.node.current',
      'stroke-width: 2',
      '#commit-table th.col-graph',
      'min-width: var(--graph-width, 64px)',
      '#commit-table tr.inline-detail-row td.inline-detail-graph',
      '.changed-files-tree .file-actions',
      '.row.muted .desc-text',
      '.git-ref',
      'border-radius: 5px',
      '.tooltip',
      'cursor: col-resize',
      '.hide-date .col-date',
      '.find-match',
      '.diff-line.add',
      '.diff-line.del',
      '.viewed-toggle'
    ],
    'graph.css'
  )
})

test('live Git Graph wires graph-next dist offline with legacy fallback and build scripts', () => {
  const manifest = JSON.parse(readRepoFile('orca-plugin.json')) as {
    contributes: { customEditors: { id: string; extensions: string[]; entry: string; frame?: string }[] }
  }
  const graphEditor = manifest.contributes.customEditors.find((editor) => editor.id === 'git-graph')
  assert.ok(graphEditor, 'manifest contributes the live git-graph custom editor')
  assert.deepEqual(graphEditor?.extensions, ['.orcg'])
  assert.equal(graphEditor?.entry, 'src/graph-next/dist/index.html')
  assert.equal(graphEditor?.frame, 'isolated', 'graph-next editor uses isolated frame so orca.files.saveAs is available')
  const distHtml = readRepoFile('src/graph-next/dist/index.html')
  const assets = [...distHtml.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map((match) => match[1])
  assert.ok(assets.some((asset) => /^assets\/index-.*\.js$/.test(asset)), 'dist references bundled JS')
  assert.ok(assets.some((asset) => /^assets\/index-.*\.css$/.test(asset)), 'dist references bundled CSS')
  for (const asset of assets) {
    assert.ok(fs.existsSync(path.join(repoRoot(), 'src/graph-next/dist', asset)), 'missing dist asset ' + asset)
  }
  assert.equal(/<script[^>]+src="https?:|<link[^>]+href="https?:/.test(distHtml), false, 'dist has no CDN assets')
  const distJsName = assets.find((asset) => asset.endsWith('.js')) as string
  const distJs = readRepoFile(path.join('src/graph-next/dist', distJsName))
  for (const marker of ['Uncommitted Changes', 'Repository Settings', 'graph.archive', 'graph.archiveChunk', 'graph.openSourceControl']) {
    assert.ok(distJs.includes(marker), 'dist JS missing ' + marker)
  }
  assert.equal(distJs.includes('commands.run'), false, 'graph-next frame bundle must not call worker-only commands.run')
  const distCssName = assets.find((asset) => asset.endsWith('.css')) as string
  const distCss = readRepoFile(path.join('src/graph-next/dist', distCssName))
  for (const marker of ['--orca-background', '--vscode-editor-background', '#commitDetailsSummary', '#commitDetailsFiles', '.gitRef']) {
    assert.ok(distCss.includes(marker), 'dist CSS missing ' + marker)
  }
  const adapter = readRepoFile('src/graph-next/adapter.ts')
  assert.ok(adapter.includes("'graph.archive'"))
  assert.ok(adapter.includes("'graph.archiveChunk'"))
  assert.ok(adapter.includes("'graph.archiveCleanup'"))
  assert.ok(adapter.includes("'graph.openSourceControl'"))
  assert.equal(adapter.includes('commands.run'), false)
  for (const file of ['src/graph-legacy.html', 'src/graph-legacy.js', 'src/graph-legacy.css']) {
    assert.ok(fs.existsSync(path.join(repoRoot(), file)), 'missing legacy fallback ' + file)
  }
  assert.equal(readRepoFile('src/graph-legacy.js'), readRepoFile('src/graph.js'))
  assert.equal(readRepoFile('src/graph-legacy.css'), readRepoFile('src/graph.css'))
  const legacyHtml = readRepoFile('src/graph-legacy.html')
  assert.ok(legacyHtml.includes('./graph-legacy.css') && legacyHtml.includes('./graph-legacy.js'))
  const pkg = JSON.parse(readRepoFile('package.json')) as { scripts: Record<string, string> }
  assert.equal(pkg.scripts['build:graph-next'], 'vite build --config vite.graph-next.config.mjs')
  assert.ok(pkg.scripts.build.includes('build:graph-next'))
  assert.ok(pkg.scripts['build:ui'].includes('vite.config.mjs'))
  const notice = readRepoFile('NOTICE')
  assert.ok(notice.includes('src/graph-next/'))
  assert.ok(notice.includes('licenses/mhutchie-vscode-git-graph-v1.4.6-MIT.txt'))
  assert.ok(fs.existsSync(path.join(repoRoot(), 'licenses/mhutchie-vscode-git-graph-v1.4.6-MIT.txt')))
})

test('Git Diff custom editor uses the isolated Monaco editor bundle markers', () => {
  const html = readRepoFile('src/editor/editor.html')
  const js = readRepoFile('src/editor/main.ts')
  const state = readRepoFile('src/editor/state.ts')
  const theme = readRepoFile('src/editor/theme.ts')
  const css = readRepoFile('src/editor/styles.css')
  const builtHtml = readRepoFile('ui/editor.html')
  assertContainsAll(
    html,
    [
      'diff-file',
      'diff-scope',
      'diff-stats',
      'diff-old-label',
      'diff-new-label',
      'diff-old-path',
      'diff-new-path',
      'mode-inline',
      'mode-split',
      'fold-toggle',
      'ignore-space-toggle',
      'prev-change',
      'next-change',
      'change-counter',
      'raw-toggle',
      'raw-patch',
      'monaco-container',
      'diff-state',
      'refresh-btn',
      'Inline',
      'Side-by-side',
      'Fold unchanged',
      'Ignore whitespace',
      'Raw patch',
      'Previous change',
      'Next change',
      'Refresh diff',
      'main.ts'
    ],
    'src/editor/editor.html'
  )
  assertContainsAll(
    js,
    [
      'monaco-editor/editor/editor.api.js',
      'editor.worker.js?worker',
      'MonacoEnvironment',
      'createDiffEditor',
      'goToDiff',
      'hideUnchangedRegions',
      'renderSideBySide',
      'ignoreTrimWhitespace',
      'orca.document',
      'plugin.request',
      'sc.diff',
      'parsePatchSections',
      'parseDiffLines',
      'Binary file',
      "plugin.on('meta.changed'",
      'ctrlKey || event.metaKey'
    ],
    'src/editor/main.ts'
  )
  assertContainsAll(
    state,
    [
      'parseDescriptor',
      'scDiffPayload',
      'compareContext',
      'diffMode',
      'noticesFor',
      'patchStats',
      'parsePatchSections',
      'parseDiffLines',
      'monacoLanguageForPath',
      'changeIndexForCursor'
    ],
    'src/editor/state.ts'
  )
  assertContainsAll(theme, ['--orca-background', 'defineTheme', 'setTheme', "orca.on('theme'", 'diffEditor.insertedLineBackground'], 'src/editor/theme.ts')
  assertContainsAll(
    css,
    [
      '--orca-background',
      '--orca-foreground',
      '.diff-mode-btn',
      '.diff-source-labels',
      '.monaco-container',
      '.diff-state',
      '.diff-raw',
      '.diff-raw .diff-line.add',
      '.diff-raw .diff-line.hunk'
    ],
    'src/editor/styles.css'
  )
  assertContainsAll(builtHtml, ['<script type="module"', './assets/', '<link rel="stylesheet"'], 'ui/editor.html')
})

test('protocol, worker, frames and manifest stay in sync', () => {  const protocol = readRepoFile('src/protocol.ts')
  const worker = readRepoFile('src/worker.ts')
  const panel = [readRepoFile('src/panel.js'), readRepoFile('src/ui-next/panel-runtime.js'), readRepoFile('src/ui-next/panel-app.js')].join('\\n')
  const graph = readRepoFile('src/graph-legacy.js')
  const graphNext = [readRepoFile('src/graph-next/adapter.ts'), readRepoFile('src/graph-next/app.ts')].join('\n')
  const diff = readRepoFile('src/editor/main.ts')
  const manifest = JSON.parse(readRepoFile('orca-plugin.json')) as {
    contributes: {
      panels: { id: string; title: string; icon: string; entry: string; ui: string }[]
      customEditors: { id: string; title: string; extensions: string[]; entry: string; frame?: string }[]
      commands: { id: string }[]
      statusBarItems: { id: string; text?: string; icon?: string; command?: string }[]
      newFiles: { extension: string; template: string }[]
    }
    capabilities: { kind: string }[]
  }

  const declared = new Set<string>()
  for (const match of protocol.matchAll(/'([a-z][a-zA-Z]*(?:\.[a-zA-Z]+)+)':\s*\{\s*(?:input|output)/g)) {
    declared.add(match[1])
  }
  const handled = new Set<string>()
  for (const match of worker.matchAll(/panels\.handle\(\s*'([^']+)'/g)) handled.add(match[1])
  assert.deepEqual([...handled].sort(), [...declared].sort())

  const used = new Set<string>()
  for (const source of [panel, graph, graphNext, diff]) {
    for (const match of source.matchAll(/\.request(?:<[^>]*>)?\(\s*'([^']+)'/g)) used.add(match[1])
    for (const dynamic of ['sc.stage', 'sc.unstage']) {
      if (source.includes(`'${dynamic}'`)) used.add(dynamic)
    }
  }
  for (const name of used) {
    assert.ok(handled.has(name), `UI requests ${name} but the worker has no handler`)
  }
  assert.ok(used.has('sc.stage') && used.has('sc.unstage'))
  assert.ok(used.has('file.open'))
  assert.ok(used.has('sc.diff') && used.has('sc.openDiff'))
  assert.ok(worker.includes("panels.post('meta.changed'"))
  assert.ok(worker.includes("panels.post('graph.updated'"))
  assert.ok(worker.includes("panels.handle('remote.config'") || worker.includes("panels.handle('remote.config'"))
  const workerRemote = readRepoFile('src/worker-remote.ts')
  assert.ok(workerRemote.includes('sshPasswordSecretKey'))
  assert.ok(workerRemote.includes('readMappingSecrets'))
  assert.ok(worker.includes('remote.config'))
  assert.ok(panel.includes('mapping-auth-method') && panel.includes('mapping-password') && panel.includes('clearPassword'))
  assert.ok(graphNext.includes('mapping-auth-method') && graphNext.includes('mapping-password') && graphNext.includes('clearPassword'))
  assert.ok(protocol.includes("'remote.config'"))
  assert.ok(panel.includes("plugin.on('meta.changed'"))
  assert.ok(graph.includes("plugin.on('meta.changed'"))
  assert.ok(graphNext.includes("plugin.on('meta.changed'"))
  assert.ok(diff.includes("plugin.on('meta.changed'"))
  assert.ok(handled.has('preview.config'))
  assert.ok(used.has('preview.config'))
  assert.ok(graphNext.includes("'graph.updated'"))
  assert.ok(panel.includes("'preview.config'"))
  for (const name of ['graph.archive', 'graph.archiveChunk', 'graph.archiveCleanup', 'graph.openSourceControl']) {
    assert.ok(handled.has(name), 'worker is missing graph-next handler ' + name)
    assert.ok(used.has(name), 'graph-next adapter/UI does not request ' + name)
  }
  assert.equal(graphNext.includes('commands.run'), false)

  assert.equal(manifest.contributes.panels[0].id, 'source-control')
  assert.equal(manifest.contributes.panels[0].title, 'Source Control')
  assert.equal(manifest.contributes.panels[0].icon, 'branch')
  assert.equal(manifest.contributes.panels[0].entry, 'src/panel.html')
  assert.equal(manifest.contributes.panels[0].ui, 'html')
  assert.equal(manifest.contributes.customEditors[0].id, 'git-graph')
  assert.equal(manifest.contributes.customEditors[0].title, 'Git Graph')
  assert.deepEqual(manifest.contributes.customEditors[0].extensions, ['.orcg'])
  assert.equal(manifest.contributes.customEditors[0].entry, 'src/graph-next/dist/index.html')
  assert.equal(manifest.contributes.customEditors[0].frame, 'isolated')
  const diffEditor = manifest.contributes.customEditors.find((editor) => editor.id === 'git-diff')
  assert.ok(diffEditor, 'manifest contributes the Git Diff custom editor')
  assert.equal(diffEditor?.title, 'Git Diff')
  assert.deepEqual(diffEditor?.extensions, ['.orcdiff'])
  assert.equal(diffEditor?.entry, 'ui/editor.html')
  assert.equal(diffEditor?.frame, 'isolated')
  assert.ok(manifest.contributes.commands.some((command) => command.id === 'git-graph.open'))
  assert.ok(
    manifest.contributes.statusBarItems.some(
      (item) => item.id === 'source-control' && item.command === 'git-graph.open'
    )
  )
  assert.ok(manifest.contributes.newFiles.some((file) => file.extension === '.orcg'))
  assert.ok(manifest.capabilities.some((capability) => capability.kind === 'storage:own'))

  const template = JSON.parse(readRepoFile('templates/new-graph.orcg')) as Record<string, unknown>
  assert.ok('path' in template)
})
