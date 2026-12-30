// P2 tests for the VSCode-derived Source Control panel UI:
// theme bridge (Orca host tokens + VSCode 2026 fallback), VSCode primitive
// integration (VirtualList recycling, ActionBar/Button/ProgressBar/menu),
// codicon spin states, and the preserved legacy fallback panel.
import { afterEach, assert, test } from 'orca/testing'
import { JSDOM } from 'jsdom'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const doms: JSDOM[] = []

afterEach(() => {
  for (const dom of doms.splice(0)) {
    try {
      dom.window.close()
    } catch {
      /* best effort */
    }
  }
})

function readSrc(name: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [path.resolve(here, name), path.resolve(here, '..', 'src', name), path.resolve(process.cwd(), 'src', name)]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return fs.readFileSync(candidate, 'utf8')
  }
  throw new Error('Cannot find src/' + name)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor<T>(fn: () => T | false | null | undefined, label: string, timeout = 3000): Promise<T> {
  const start = Date.now()
  let lastError: unknown = null
  while (Date.now() - start < timeout) {
    try {
      const value = fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(10)
  }
  throw new Error('Timed out waiting for ' + label + (lastError ? ': ' + String(lastError) : ''))
}

interface MockOptions {
  handlers?: Record<string, (input: any) => unknown>
  storage?: Record<string, unknown>
}

function createPanelMock(options: MockOptions = {}) {
  const handlers = new Map<string, (input: any) => unknown>(Object.entries(options.handlers || {}))
  const storage = new Map<string, unknown>(Object.entries(options.storage || {}))
  const calls: { name: string; input: any; options?: any }[] = []
  const eventListeners = new Map<string, ((payload: unknown) => void)[]>()
  const addListener = (event: string, handler: (payload: unknown) => void) => {
    const list = eventListeners.get(event) || []
    list.push(handler)
    eventListeners.set(event, list)
    return { dispose() {} }
  }
  const orca: any = {
    api: { major: 1, minor: 10 },
    locale: 'en-US',
    host: { call: async () => ({}), has: () => false },
    on: addListener,
    storage: {
      get: async (key: string) => (storage.has(key) ? storage.get(key) : null),
      set: async (key: string, value: unknown) => {
        storage.set(key, value)
      },
      delete: async (key: string) => {
        storage.delete(key)
      },
      keys: async () => [...storage.keys()],
      onDidChange: () => ({ dispose() {} })
    },
    settings: { get: async () => ({}), set: async () => {}, onDidChange: () => ({ dispose() {} }) },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    shell: { openExternal: async () => ({ opened: true }) },
    files: { saveAs: async () => ({ status: 'saved' }) },
    plugin: {
      request: async (name: string, input?: unknown, requestOptions?: unknown) => {
        calls.push({ name, input, options: requestOptions })
        const handler = handlers.get(name)
        if (!handler) throw new Error('unknown_method: ' + name)
        return await handler(input)
      },
      on: addListener
    }
  }
  return {
    orca,
    calls,
    handlers,
    storage,
    emit(event: string, payload?: unknown) {
      for (const listener of eventListeners.get(event) || []) listener(payload)
    }
  }
}

function loadPanel(htmlName: string, mock: ReturnType<typeof createPanelMock>) {
  const html = readSrc(htmlName)
  const scriptSrcs = [...html.matchAll(/<script src="\.\/([^"]+)"/g)].map((match) => match[1])
  const stripped = html.replace(/<script[\s\S]*?<\/script>/g, '')
  const dom = new JSDOM(stripped, {
    url: 'https://plugin.local/' + htmlName,
    runScripts: 'outside-only',
    pretendToBeVisual: true
  })
  doms.push(dom)
  const win = dom.window as any
  win.Element.prototype.scrollIntoView = function scrollIntoView() {}
  win.orca = mock.orca
  Object.defineProperty(win.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async () => {} }
  })
  for (const src of scriptSrcs) win.eval(readSrc(src))
  return { window: win, document: dom.window.document, dom }
}

function singleRepoHandlers(changes: unknown[] = [{ path: 'src/a.ts', index: ' ', worktree: 'M' }]) {
  return {
    'meta.workspaces': () => ({
      repos: [
        {
          key: 'local::p1',
          projectId: 'p1',
          name: 'alpha',
          hostId: 'local',
          path: 'D:/alpha',
          main: null,
          worktrees: [
            {
              id: 'w1',
              name: 'alpha',
              path: 'D:/alpha',
              branch: 'main',
              isMain: true,
              isActive: true,
              hostId: 'local',
              state: null,
              repoKey: 'local::p1'
            }
          ]
        }
      ],
      focusedWorkspaceId: 'w1'
    }),
    'sc.data': (input: any) => ({
      repoKey: input.repoKey,
      path: input.path,
      branch: 'main',
      detached: false,
      head: '1'.repeat(40),
      upstream: null,
      ahead: 0,
      behind: 0,
      changes
    }),
    'sc.sync': () => new Promise(() => {}),
    'git.op': () => ({ ok: true })
  }
}

test('Source Control bootstrap wires ui-next assets, legacy fallback flag and VSCode primitive CSS', () => {
  const html = readSrc('panel.html')
  const bootstrap = readSrc('panel.js')
  const app = readSrc('ui-next/panel-app.js')
  const css = readSrc('panel.css')
  const codicons = readSrc('ui-next/codicons.css')

  assert.ok(html.includes('ui-next/codicons.css') && html.includes('ui-next/ui-next.css'))
  assert.ok(html.indexOf('ui-next/panel-app.js') < html.indexOf('panel.js'))
  assert.match(bootstrap, /new URLSearchParams/)
  assert.match(bootstrap, /params\.get\('ui'\) === 'legacy'/)
  assert.match(bootstrap, /sourceControl\.ui/)
  assert.match(bootstrap, /panel-legacy\.html/)
  assert.match(app, /new P\.VirtualList/)
  assert.match(app, /new P\.ProgressBar/)
  assert.match(app, /new P\.FindInput/)
  assert.match(app, /new P\.InputBox/)
  assert.match(app, /new P\.ButtonWithDropdown/)
  assert.match(app, /P\.showContextMenu/)
  assert.match(app, /sync~spin/)
  assert.match(app, /refresh~spin/)
  assert.match(app, /monaco-decoration-badge-content/)
  assert.match(css, /gitDecoration/)
  assert.match(app, /orca\.on\('theme'|onTheme/)
  assert.match(css, /\.codicon-refresh\.codicon-modifier-spin/)
  assert.match(css, /prefers-reduced-motion/)
  assert.match(codicons, /codicon-refresh/)
  assert.ok(fs.existsSync(path.resolve(process.cwd(), 'src/panel-legacy.html')))
  assert.ok(fs.existsSync(path.resolve(process.cwd(), 'src/panel-legacy.css')))
  assert.ok(fs.existsSync(path.resolve(process.cwd(), 'src/panel-legacy.js')))
})

test('Source Control theme bridge prefers Orca host tokens and falls back to VSCode light/dark', async () => {
  const mock = createPanelMock({ handlers: { 'meta.workspaces': () => ({ repos: [], scope: 'none' }) } })
  const { window, document } = loadPanel('panel.html', mock)
  const workbench = await waitFor(
    () => document.querySelector('.monaco-workbench') as HTMLElement | null,
    'workbench'
  )
  await waitFor(() => workbench.getAttribute('data-theme-mode'), 'theme applied')
  const root = document.documentElement
  assert.equal(workbench.getAttribute('data-theme-source'), 'vscode')
  assert.equal(workbench.getAttribute('data-theme-scheme'), 'light')
  assert.ok(root.style.getPropertyValue('--vscode-sideBar-background'), 'VSCode Light fallback palette applied')
  assert.equal(root.style.getPropertyValue('--vscode-button-background').includes('var(--orca-'), false)

  // Host Orca tokens on <html>/<body> switch the bridge to var(--orca-*, fallback).
  root.style.setProperty('--orca-background', '#f6f8f7')
  root.style.setProperty('--orca-primary', '#2e7d32')
  root.style.setProperty('--orca-primary-foreground', '#ffffff')
  window.UINext.panelApp.syncTheme('light')
  assert.equal(workbench.getAttribute('data-theme-source'), 'orca')
  assert.equal(workbench.getAttribute('data-theme-mode'), 'orca-light')
  assert.equal(root.getAttribute('data-orca-host'), 'true')
  assert.match(root.style.getPropertyValue('--vscode-button-background'), /var\(--orca-primary/)
  assert.match(root.style.getPropertyValue('--vscode-sideBar-background'), /var\(--orca-background/)

  // Host theme event flips light/dark while keeping the Orca token bridge.
  root.style.setProperty('--orca-background', '#101214')
  window.UINext.panelApp.syncTheme('dark')
  assert.equal(workbench.getAttribute('data-theme-mode'), 'orca-dark')
  assert.equal(workbench.getAttribute('data-theme-scheme'), 'dark')
  assert.ok(workbench.classList.contains('vs-dark'))

  // Without host tokens, authentic VSCode Dark 2026 fallback tokens are applied.
  root.style.removeProperty('--orca-background')
  window.UINext.panelApp.syncTheme('dark')
  assert.equal(workbench.getAttribute('data-theme-source'), 'vscode')
  assert.equal(workbench.getAttribute('data-theme-mode'), 'dark')
  assert.equal(root.getAttribute('data-orca-host'), null)
  assert.equal(root.style.getPropertyValue('--vscode-button-background').includes('var(--orca-'), false)
  assert.ok(root.style.getPropertyValue('--vscode-sideBar-background'))
})

test('Source Control panel renders a VSCode virtualized tree with ActionBar/Button/menu/progress primitives and spin icons', async () => {
  const mock = createPanelMock({ handlers: singleRepoHandlers() })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(() => document.querySelector('.monaco-list-row.file-row'), 'panel rendered')
  const list = window.UINext.panelApp.getList()
  assert.ok(list instanceof window.UINext.primitives.VirtualList, 'panel uses UINext VirtualList')
  assert.ok(
    document.querySelector('.monaco-list .monaco-scrollable-element .monaco-list-rows .monaco-list-row'),
    'VSCode list DOM'
  )
  assert.ok(document.querySelector('.monaco-list-row.wt-row .monaco-tl-row .monaco-tl-twistie'))
  assert.ok(document.querySelector('.scm-view .scm-input .scm-editor textarea.scm-commit-textarea'))
  assert.ok(document.querySelector('.commit-row .monaco-button-dropdown .monaco-text-button'))
  assert.ok(document.querySelector('.wt-row .actions .monaco-action-bar .action-label.branch-btn'))
  assert.ok(document.querySelector('.wt-row .actions .action-label.sync-btn'))
  assert.ok(document.querySelector('.scm-view .scm-editor-toolbar .action-label.codicon-sparkle'))

  // Split commit menu is a ui-next VSCode menu with .action-menu-item rows.
  ;(document.querySelector('.commit-menu-btn') as HTMLElement).click()
  const menu = await waitFor(() => document.querySelector('.context-view .monaco-menu'), 'commit menu')
  assert.ok(menu.querySelector('.monaco-action-bar.vertical .actions-container[role="menu"]'))
  assert.ok(Array.from(menu.querySelectorAll('.action-menu-item')).some((item) => item.textContent === 'Commit & Push'))
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(document.querySelector('.context-view'), null)

  // Sync busy: sync codicon spins, refresh/commit actions disable, progress bar activates.
  ;(document.querySelector('.wt-row .sync-btn') as HTMLElement).click()
  await waitFor(() => document.querySelector('.monaco-progress-container.active.infinite'), 'panel progress bar')
  const busySync = document.querySelector('.wt-row .sync-btn') as HTMLElement
  assert.ok(busySync.classList.contains('syncing'))
  assert.ok(busySync.querySelector('.codicon-sync.codicon-modifier-spin'))
  assert.equal(busySync.getAttribute('aria-busy'), 'true')
  assert.ok((document.querySelector('.wt-row .refresh-btn') as HTMLElement).classList.contains('disabled'))
})

test('UINext VirtualList windows rows and recycles DOM rows across scroll positions', () => {
  const dom = new JSDOM('<div id="host"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  doms.push(dom)
  const win = dom.window as any
  win.eval(readSrc('ui-core.js'))
  win.eval(readSrc('ui-next/icons.js'))
  win.eval(readSrc('ui-next/theme.js'))
  win.eval(readSrc('ui-next/primitives.js'))
  const host = dom.window.document.getElementById('host') as HTMLElement
  const items = Array.from({ length: 200 }, (_, i) => ({ i }))
  const list = new win.UINext.primitives.VirtualList(host, {
    viewportHeight: 44,
    rowHeight: 22,
    renderRow(row: HTMLElement, index: number, item: { i: number }) {
      row.textContent = 'row-' + item.i
      row.dataset.i = String(item.i)
    }
  })
  list.setItems(items, () => 22)
  const initial = list.getRenderedIndexes()
  assert.ok(initial.length > 0 && initial.length < 20, 'renders only viewport window rows')
  assert.ok(initial.includes(0))
  list.scrollable.scrollTop = 22 * 120
  list.renderVisible()
  assert.ok(list.getRenderedIndexes().includes(120), 'scrolls the virtual window')
  assert.ok(list.stats.recycledRows > 0, 'rows are recycled from the pool')
  assert.equal(host.querySelectorAll('.monaco-list-row').length, list.rendered.size)
  list.dispose()
})

test('Legacy fallback panel-legacy.html still renders the hand-written Source Control UI', async () => {
  const mock = createPanelMock({ handlers: singleRepoHandlers() })
  const { document } = loadPanel('panel-legacy.html', mock)
  await waitFor(
    () => document.querySelectorAll('.wt-section').length === 1 && document.querySelectorAll('.tree-row.file').length >= 1,
    'legacy panel rendered'
  )
  assert.match(document.querySelector('.topbar .title')?.textContent ?? '', /Source Control/)
  assert.ok(document.querySelector('.commit-btn'))
  assert.ok(document.querySelector('.sync-btn'))
  assert.equal(document.querySelector('.monaco-list-row'), null)
  assert.match(document.getElementById('status-main')?.textContent ?? '', /Source Control \(Ctrl\+Shift\+G\) — 1 pending changes/)
})
test('SCM tree guides use depth*indent+base padding and stay left of chevrons/icons at depths 0-4', async () => {
  const nestedChanges = [
    { path: 'docs/acceptance-report.md', index: 'A', worktree: ' ' },
    { path: 'docs/design.md', index: ' ', worktree: 'M' },
    { path: 'unit-cache-monitor-view-reg-inspection/real/state.json', index: ' ', worktree: 'M' },
    { path: 'unit-cache-monitor-view-reg-inspection/real/session.json', index: ' ', worktree: '?' },
    { path: 'pkg/readme.md', index: ' ', worktree: 'M' },
    { path: 'pkg/src/index.ts', index: ' ', worktree: 'M' },
    { path: 'lib/deep/nested/file.ts', index: ' ', worktree: 'M' }
  ]
  const otherChanges = [
    { path: 'lib/deep/nested/other.ts', index: ' ', worktree: 'M' },
    { path: 'lib/deep/other.ts', index: ' ', worktree: '?' }
  ]
  const mock = createPanelMock({
    handlers: {
      'meta.workspaces': () => ({
        repos: [
          {
            key: 'local::p1',
            projectId: 'p1',
            name: 'alpha',
            hostId: 'local',
            path: 'D:/alpha',
            main: null,
            dirtyCount: nestedChanges.length,
            worktrees: [
              {
                id: 'w1',
                name: 'alpha',
                path: 'D:/alpha',
                branch: 'main',
                isMain: true,
                isActive: true,
                hostId: 'local',
                state: null,
                repoKey: 'local::p1',
                autoExpand: true,
                dirtyCount: nestedChanges.length
              }
            ]
          }
        ],
        otherDirtyRepos: [
          {
            key: 'local::other',
            projectId: 'other',
            name: 'other',
            hostId: 'local',
            path: 'D:/other',
            main: null,
            dirtyCount: otherChanges.length,
            worktrees: [
              {
                id: 'w-other',
                name: 'other',
                path: 'D:/other',
                branch: 'main',
                isMain: true,
                isActive: false,
                hostId: 'local',
                state: null,
                repoKey: 'local::other',
                autoExpand: true,
                dirtyCount: otherChanges.length
              }
            ]
          }
        ],
        otherRecentRepos: [],
        focusedWorkspaceId: 'w1'
      }),
      'sc.data': (input: any) => {
        const other = input.repoKey === 'local::other'
        return {
          repoKey: input.repoKey,
          path: input.path,
          branch: 'main',
          detached: false,
          head: '1'.repeat(40),
          upstream: null,
          ahead: 0,
          behind: 0,
          changes: other ? otherChanges : nestedChanges,
          truncated: !other,
          totalChanges: other ? otherChanges.length : 1000,
          offset: 0,
          limit: other ? otherChanges.length : nestedChanges.length,
          nextOffset: other ? null : nestedChanges.length
        }
      },
      'sc.sync': () => new Promise(() => {}),
      'git.op': () => ({ ok: true })
    }
  })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(() => document.querySelector('.monaco-list-row.file-row'), 'nested tree rendered')
  const app = window.UINext.panelApp
  const css = readSrc('panel.css')
  assert.match(css, /--scm-tl-base:\s*8px/)
  assert.match(css, /--scm-tl-indent:\s*8px/)
  assert.match(
    css,
    /\.scm-view \.monaco-tl-row\s*\{[^}]*padding-left:\s*calc\(var\(--scm-tl-base, 8px\) \+ var\(--scm-tl-depth, 0\) \* var\(--scm-tl-indent, 8px\)\)/s,
    'CSS row padding uses base + depth * indent'
  )
  assert.match(css, /\.scm-view \.monaco-tl-twistie\s*\{[^}]*box-sizing:\s*border-box/s)
  assert.match(css, /\.scm-view \.monaco-tl-twistie\s*\{[^}]*padding:\s*0/s)
  assert.match(css, /\.scm-view \.monaco-tl-twistie\s*\{[^}]*transform:\s*none/s)
  assert.match(css, /\.scm-view \.monaco-tl-twistie\s*\{[^}]*width:\s*22px/s)
  assert.match(css, /\.scm-view \.monaco-tl-twistie\s*\{[^}]*padding:\s*0 6px 0 0/s)
  assert.match(css, /\.scm-view \.monaco-tl-indent\s*\{[^}]*left:\s*var\(--scm-tl-base, 8px\)/s)
  assert.match(css, /\.scm-view \.monaco-list:focus-within \.monaco-tl-indent > \.indent-guide\s*\{[^}]*opacity:\s*1/s)

  // Pure geometry contract across depths 0-4.
  for (let depth = 0; depth <= 4; depth++) {
    const geometry = app.treeGeometry(depth)
    assert.equal(geometry.paddingLeft, 8 + depth * 8)
    assert.equal(geometry.guideCount, depth)
    assert.equal(geometry.twistieLeft, geometry.paddingLeft)
    assert.equal(geometry.twistieWidth, 16)
    assert.equal(geometry.twistieGap, 6)
    assert.equal(geometry.twistieSlotWidth, 22)
    assert.equal(geometry.contentsLeft, geometry.paddingLeft + 22)
    assert.equal(geometry.contentsLeft, 30 + depth * 8, 'VSCode tree contents start: 8px twistie indent + 16px icon + 6px gap')
    assert.equal(geometry.guideEnd, geometry.paddingLeft)
    assert.equal(JSON.stringify(geometry.guideOffsets), JSON.stringify(Array.from({ length: depth }, (_, i) => 8 + i * 8)))
    for (const offset of geometry.guideOffsets) {
      assert.ok(offset >= 8, 'guide starts in gutter')
      assert.ok(offset + geometry.guideWidth <= geometry.twistieLeft, 'guide ends at or before twistie slot')
      assert.ok(offset + geometry.guideWidth <= geometry.contentsLeft, 'guide never reaches icon/text')
    }
  }

  const checkRow = (row: HTMLElement, depth: number, label: string) => {
    const geometry = app.treeGeometry(depth)
    assert.equal(row.dataset.depth, String(depth), label + ' data-depth')
    assert.equal(row.style.getPropertyValue('--scm-tl-depth'), String(depth), label + ' depth CSS var')
    const tlRow = row.querySelector(':scope > .monaco-tl-row') as HTMLElement
    assert.ok(tlRow, label + ' tl-row')
    assert.equal(tlRow.style.paddingLeft, geometry.paddingLeft + 'px', label + ' row paddingLeft')
    const indent = tlRow.querySelector(':scope > .monaco-tl-indent') as HTMLElement
    const guides = Array.from(indent.querySelectorAll(':scope > .indent-guide')) as HTMLElement[]
    assert.equal(indent.style.left, geometry.indentLeft + 'px', label + ' indent left')
    assert.equal(guides.length, depth, label + ' has one guide per ancestor level')
    guides.forEach((guide, i) => {
      assert.equal(guide.style.width, geometry.guideWidth + 'px', label + ' guide width')
      assert.equal(guide.dataset.level, String(i), label + ' guide level')
      const offset = geometry.indentLeft + i * geometry.guideWidth
      assert.equal(offset, geometry.guideOffsets[i], label + ' guide offset')
      assert.ok(offset + geometry.guideWidth <= geometry.paddingLeft, label + ' guide stays out of content padding')
    })
    const twistie = tlRow.querySelector(':scope > .monaco-tl-twistie') as HTMLElement
    assert.equal(twistie.style.paddingLeft, '', label + ' no legacy inline twistie padding')
    const contents = tlRow.querySelector(':scope > .monaco-tl-contents') as HTMLElement
    assert.equal(twistie.getBoundingClientRect ? typeof twistie.getBoundingClientRect : 'function', 'function')
    assert.ok(contents, label + ' contents')
    assert.ok(geometry.guideEnd <= geometry.twistieLeft, label + ' guide end before twistie')
    assert.ok(geometry.twistieLeft + geometry.twistieSlotWidth === geometry.contentsLeft, label + ' icon/text after twistie slot')
    return { tlRow, twistie, contents, geometry }
  }

  // Repo(0) -> worktree(1) -> group(2) -> compressed folder(3) -> file(4).
  const repoRow = document.querySelector('.monaco-list-row.repo-row') as HTMLElement
  const wtRow = document.querySelector('.monaco-list-row.wt-row') as HTMLElement
  const groupRow = document.querySelector('.monaco-list-row.group-row') as HTMLElement
  const compressedFolder = Array.from(document.querySelectorAll('.monaco-list-row.folder-row')).find((r) =>
    (r.textContent || '').includes('unit-cache-monitor-view-reg-inspection / real')
  ) as HTMLElement
  const nestedFile = Array.from(document.querySelectorAll('.monaco-list-row.file-row')).find(
    (r) => (r.querySelector('.label-name')?.textContent || '') === 'state.json'
  ) as HTMLElement
  assert.ok(repoRow && wtRow && groupRow && compressedFolder && nestedFile, 'fixture exposes depths 0-4')
  checkRow(repoRow, 0, 'repo')
  checkRow(wtRow, 1, 'worktree')
  checkRow(groupRow, 2, 'group')
  checkRow(compressedFolder, 3, 'compressed folder')
  checkRow(nestedFile, 4, 'file inside compressed folder')
  assert.equal(repoRow.querySelector('.monaco-tl-twistie')?.classList.contains('collapsible'), true)
  assert.equal(wtRow.querySelector('.monaco-tl-twistie')?.classList.contains('collapsible'), true)
  assert.equal(groupRow.querySelector('.monaco-tl-twistie')?.classList.contains('collapsible'), true)
  assert.equal(compressedFolder.querySelector('.monaco-tl-twistie')?.classList.contains('collapsible'), true)

  // Non-tree body rows must not render guides under inputs/commit/notice/truncation.
  for (const selector of ['.input-row', '.commit-row-row', '.truncated-row']) {
    const bodyRow = document.querySelector('.monaco-list-row' + selector) as HTMLElement
    assert.ok(bodyRow, 'body row ' + selector)
    assert.equal(bodyRow.querySelectorAll('.indent-guide').length, 0, selector + ' has no guides')
    assert.equal(bodyRow.dataset.depth, '1')
    assert.equal((bodyRow.querySelector(':scope > .monaco-tl-row') as HTMLElement).style.paddingLeft, '16px')
    assert.ok(bodyRow.querySelector('.monaco-tl-twistie.force-no-twistie'), selector + ' hides twistie slot')
  }

  // Other dirty group reuses the same depth/guide geometry.
  ;(document.querySelector('.other-dirty-header') as HTMLElement).click()
  await waitFor(() => document.querySelector('.monaco-list-row[data-wt-id="w-other"]'), 'other dirty repo rendered')
  // Collapse/expand itself is pure UI; an explicit refresh loads uncached other-group sc data.
  await window.UINext.panelApp.getRuntime().refresh(false, true)
  await waitFor(
    () => Array.from(document.querySelectorAll('.monaco-list-row[data-wt-id="w-other"]')).some((r) => r.classList.contains('file-row')),
    'other dirty nested file rendered'
  )
  const otherRows = Array.from(document.querySelectorAll('.monaco-list-row[data-wt-id="w-other"]')) as HTMLElement[]
  const otherWt = otherRows.find((r) => r.classList.contains('wt-row')) as HTMLElement
  const otherGroup = otherRows.find((r) => r.classList.contains('group-row')) as HTMLElement
  const otherFile = otherRows.find((r) => r.classList.contains('file-row')) as HTMLElement
  assert.ok(otherWt && otherGroup && otherFile, 'other dirty rows present')
  const otherGeometry = checkRow(otherWt, 1, 'other worktree')
  checkRow(otherGroup, 2, 'other group')
  const otherFileDepth = Number(otherFile.dataset.depth)
  assert.ok(otherFileDepth >= 3, 'other dirty file is nested below its group')
  checkRow(otherFile, otherFileDepth, 'other file')
  assert.ok(otherGeometry.geometry.guideEnd <= otherGeometry.geometry.twistieLeft)
  // Every rendered row with guides satisfies the no-overlap invariant.
  for (const row of Array.from(document.querySelectorAll('.monaco-list-row[data-depth]')) as HTMLElement[]) {
    const depth = Number(row.dataset.depth)
    const geometry = app.treeGeometry(depth)
    const guides = Array.from(row.querySelectorAll('.indent-guide')) as HTMLElement[]
    const isBodyRow = row.matches('.notice-row, .input-row, .commit-row-row, .empty-row, .truncated-row')
    assert.equal(guides.length, isBodyRow ? 0 : depth, 'guide count matches tree depth (or 0 for body rows)')
    for (const guide of guides) {
      const g = app.treeGeometry(depth)
      const level = Number(guide.dataset.level)
      const offset = geometry.indentLeft + level * g.guideWidth
      assert.ok(offset + g.guideWidth <= geometry.paddingLeft, 'row guide stays left of padding')
      assert.ok(offset + g.guideWidth <= geometry.contentsLeft, 'row guide stays left of icon/text')
    }
  }
})
test('SCM row alignment slots and codicon icon mapping match VSCode reference states', async () => {
  const zeroCounts = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }
  const mock = createPanelMock({
    handlers: {
      'meta.workspaces': () => ({
        repos: [
          {
            key: 'local::alpha',
            projectId: 'alpha',
            name: 'alpha',
            hostId: 'local',
            path: 'D:/alpha',
            main: null,
            dirtyCount: 2,
            worktrees: [
              {
                id: 'w-alpha',
                name: 'alpha',
                path: 'D:/alpha',
                branch: 'main',
                isMain: true,
                isActive: true,
                hostId: 'local',
                state: null,
                repoKey: 'local::alpha',
                autoExpand: true,
                counts: { staged: 1, unstaged: 1, untracked: 0, conflicted: 0 }
              }
            ]
          },
          {
            key: 'local::beta',
            projectId: 'beta',
            name: 'beta',
            hostId: 'local',
            path: 'D:/beta',
            main: null,
            dirtyCount: 1,
            worktrees: [
              {
                id: 'w-beta',
                name: 'beta',
                path: 'D:/beta',
                branch: 'feature',
                isMain: true,
                isActive: false,
                hostId: 'local',
                state: null,
                repoKey: 'local::beta',
                autoExpand: true,
                counts: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 }
              }
            ]
          },
          {
            key: 'local::gamma',
            projectId: 'gamma',
            name: 'gamma',
            hostId: 'local',
            path: 'D:/gamma',
            main: null,
            dirtyCount: 0,
            worktrees: [
              {
                id: 'w-gamma',
                name: 'gamma',
                path: 'D:/gamma',
                branch: 'develop',
                isMain: true,
                isActive: false,
                hostId: 'local',
                state: null,
                repoKey: 'local::gamma',
                autoExpand: true,
                counts: { ...zeroCounts }
              }
            ]
          },
          {
            key: 'local::delta',
            projectId: 'delta',
            name: 'delta',
            hostId: 'local',
            path: 'D:/delta',
            main: null,
            dirtyCount: 0,
            worktrees: [
              {
                id: 'w-delta',
                name: 'delta',
                path: 'D:/delta',
                branch: null,
                isMain: true,
                isActive: false,
                hostId: 'local',
                state: null,
                repoKey: 'local::delta',
                autoExpand: true,
                counts: { ...zeroCounts }
              }
            ]
          }
        ],
        otherDirtyRepos: [],
        otherRecentRepos: [],
        focusedWorkspaceId: 'w-alpha'
      }),
      'sc.data': (input: any) => {
        if (input.workspaceId === 'w-alpha') {
          return {
            repoKey: 'local::alpha',
            path: 'D:/alpha',
            branch: 'main',
            detached: false,
            head: 'a'.repeat(40),
            upstream: 'origin/main',
            ahead: 2,
            behind: 1,
            counts: { staged: 1, unstaged: 1, untracked: 0, conflicted: 0 },
            changes: [
              { path: 'src/app.ts', index: 'M', worktree: ' ' },
              { path: 'src/notes.md', index: ' ', worktree: 'M' },
              { path: 'data/config.json', index: ' ', worktree: 'M' },
              { path: 'assets/logo.png', index: '?', worktree: '?' },
              { path: 'docs/readme.txt', index: ' ', worktree: 'M' },
              { path: 'docs/table.csv', index: ' ', worktree: 'M' },
              { path: 'Makefile', index: ' ', worktree: 'M' },
              { path: 'LICENSE', index: ' ', worktree: 'M' },
              { path: 'nested/deep/file.ts', index: ' ', worktree: 'M' }
            ]
          }
        }
        if (input.workspaceId === 'w-beta') {
          return {
            repoKey: 'local::beta',
            path: 'D:/beta',
            branch: 'feature',
            detached: false,
            head: 'b'.repeat(40),
            upstream: null,
            ahead: 0,
            behind: 0,
            counts: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 },
            changes: [{ path: 'b.ts', index: ' ', worktree: 'M' }]
          }
        }
        if (input.workspaceId === 'w-gamma') {
          return {
            repoKey: 'local::gamma',
            path: 'D:/gamma',
            branch: 'develop',
            detached: false,
            head: 'c'.repeat(40),
            upstream: 'origin/develop',
            ahead: 0,
            behind: 0,
            counts: { ...zeroCounts },
            changes: []
          }
        }
        return {
          repoKey: 'local::delta',
          path: 'D:/delta',
          branch: null,
          detached: true,
          head: '53389714abcdefabcdefabcdefabcdefabcdef',
          upstream: null,
          ahead: 0,
          behind: 0,
          counts: { ...zeroCounts },
          changes: []
        }
      },
      'sc.sync': () => new Promise(() => {}),
      'git.op': () => ({ ok: true })
    }
  })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(
    () => document.querySelector('.monaco-list-row.file-row .codicon-file-code'),
    'icon fixture rendered'
  )
  const app = window.UINext.panelApp
  const css = readSrc('panel.css')
  const appSrc = readSrc('ui-next/panel-app.js')

  // VSCode tree alignment: 8px base + 8px per depth + 16px twistie + 6px gap.
  for (let depth = 0; depth <= 4; depth++) {
    const geometry = app.treeGeometry(depth)
    assert.equal(geometry.paddingLeft, 8 + depth * 8)
    assert.equal(geometry.twistieLeft, geometry.paddingLeft)
    assert.equal(geometry.twistieWidth, 16)
    assert.equal(geometry.twistieGap, 6)
    assert.equal(geometry.twistieSlotWidth, 22)
    assert.equal(geometry.contentsLeft, 30 + depth * 8)
    assert.ok(geometry.guideEnd <= geometry.twistieLeft)
    assert.ok(geometry.guideEnd <= geometry.contentsLeft)
  }
  // Repo name starts at VSCode repo-header x=48 CSS (contents 30 + icon 16 + gap 2);
  // folder/file label starts after the 16px icon + 6px VSCode IconLabel gap.
  assert.equal(app.treeGeometry(0).contentsLeft + 16 + 2, 48)
  assert.equal(app.treeGeometry(3).contentsLeft + 16 + 6, 76)
  assert.match(css, /\.scm-view \.monaco-tl-row\s*\{[^}]*padding-left:\s*calc\(var\(--scm-tl-base, 8px\) \+ var\(--scm-tl-depth, 0\) \* var\(--scm-tl-indent, 8px\)\)/s)
  assert.match(css, /\.scm-view \.monaco-list-row \.actions \.action-label\s*\{[^}]*height:\s*22px/s)
  assert.match(css, /\.scm-view \.monaco-list-row \.actions \.action-label > \.codicon\s*\{[^}]*width:\s*16px[^}]*height:\s*16px[^}]*font-size:\s*16px/s)
  assert.match(css, /\.scm-view \.monaco-list-row\.repo-row \.scm-provider\.repo-header\s*\{[^}]*padding-right:\s*12px/s)
  assert.match(css, /\.scm-view \.monaco-list-row\.repo-row \.scm-provider\.repo-header > \.icon\s*\{[^}]*margin-right:\s*2px/s)
  assert.match(css, /\.scm-view \.monaco-list-row\.repo-row \.scm-provider > \.actions\s*\{[^}]*flex:\s*0 0 auto/s)
  assert.match(css, /\.scm-view \.monaco-list-row\.wt-row \.wt-header\s*\{[^}]*padding-right:\s*12px/s)
  assert.match(css, /\.scm-view \.monaco-list-row\.wt-row \.wt-actions\s*\{[^}]*flex:\s*0 0 auto/s)
  assert.match(css, /\.scm-view \.monaco-list-row \.resource\s*\{[^}]*padding-right:\s*12px/s)
  assert.match(css, /\.scm-view \.monaco-list-row \.resource > \.name > \.monaco-icon-label > \.monaco-icon-label-iconpath\s*\{[^}]*margin-right:\s*6px/s)
  assert.match(css, /\.scm-view \.monaco-list-row\.group-row \.resource-group > \.count\s*\{[^}]*margin-left:\s*6px[^}]*margin-right:\s*3px/s)
  assert.match(css, /\.monaco-menu \.action-label\.codicon::before\s*\{[^}]*width:\s*16px[^}]*margin-right:\s*6px/s)

  // Repo icons: focused repo uses repo-selected with multiple repos; others use repo.
  const repoIcon = (key: string) =>
    document.querySelector(`.monaco-list-row.repo-row[data-repo-key="${key}"] .scm-provider > .icon`) as HTMLElement
  assert.ok(repoIcon('local::alpha').classList.contains('codicon-repo-selected'))
  assert.ok(repoIcon('local::beta').classList.contains('codicon-repo'))
  assert.equal(repoIcon('local::beta').classList.contains('codicon-repo-selected'), false)
  assert.ok(repoIcon('local::gamma').classList.contains('codicon-repo'))
  assert.ok(repoIcon('local::delta').classList.contains('codicon-repo'))

  // Worktree rows use VSCode's worktree codicon.
  for (const id of ['w-alpha', 'w-beta', 'w-gamma', 'w-delta']) {
    const wtIcon = document.querySelector(`.monaco-list-row.wt-row[data-wt-id="${id}"] .wt-icon`) as HTMLElement
    assert.ok(wtIcon.classList.contains('codicon-worktree'), id + ' worktree icon')
    assert.equal(wtIcon.classList.contains('codicon-git-branch'), false)
  }

  // Branch action icon states (staged > working/untracked > clean; detached => git-commit).
  assert.ok(document.querySelector('.wt-row[data-wt-id="w-alpha"] .branch-btn .codicon-git-branch-staged-changes'))
  assert.ok(document.querySelector('.wt-row[data-wt-id="w-beta"] .branch-btn .codicon-git-branch-changes'))
  assert.ok(document.querySelector('.wt-row[data-wt-id="w-gamma"] .branch-btn .codicon-git-branch'))
  assert.equal(document.querySelector('.wt-row[data-wt-id="w-gamma"] .branch-btn .codicon-git-branch-changes'), null)
  assert.ok(document.querySelector('.wt-row[data-wt-id="w-delta"] .branch-btn .codicon-git-commit'))
  assert.match(document.querySelector('.wt-row[data-wt-id="w-alpha"] .branch-btn')?.textContent ?? '', /main\*/)

  // Sync action icon states (upstream sync, publish cloud-upload, clean sync).
  assert.ok(document.querySelector('.wt-row[data-wt-id="w-alpha"] .sync-btn .codicon-sync'))
  assert.match(document.querySelector('.wt-row[data-wt-id="w-alpha"] .sync-btn')?.textContent ?? '', /1↓ 2↑/)
  assert.ok(document.querySelector('.wt-row[data-wt-id="w-beta"] .sync-btn .codicon-cloud-upload'))
  assert.equal((document.querySelector('.wt-row[data-wt-id="w-beta"] .sync-btn') as HTMLElement).title, 'Publish Branch')
  assert.ok(document.querySelector('.wt-row[data-wt-id="w-gamma"] .sync-btn .codicon-sync'))
  assert.equal(
    (document.querySelector('.wt-row[data-wt-id="w-gamma"] .sync-btn') as HTMLElement).title,
    'Synchronize Changes (origin/develop)'
  )

  // Refresh, graph (VSCode Source Control Graph container icon), More, commit check.
  const alphaWt = document.querySelector('.wt-row[data-wt-id="w-alpha"]') as HTMLElement
  assert.ok(alphaWt.querySelector('.refresh-btn.codicon.codicon-refresh'))
  assert.ok(alphaWt.querySelector('.action-label[title="View Git Graph (git log)"].codicon-source-control'))
  assert.ok(alphaWt.querySelector('.action-label[title="More Actions..."].codicon-ellipsis'))
  assert.ok(alphaWt.querySelector('.action-label[title="View Git Graph (git log)"].codicon-graph') === null)
  assert.ok(document.querySelector('.monaco-list-row.repo-row[data-repo-key="local::alpha"] .action-label[title="View Git Graph (repo)"].codicon-source-control'))
  assert.ok(document.querySelector('.monaco-list-row.commit-row-row[data-wt-id="w-alpha"] .commit-btn .codicon-check'))
  assert.ok(document.querySelector('.monaco-list-row.commit-row-row[data-wt-id="w-alpha"] .commit-menu-btn.codicon-drop-down-button'))

  // Group hover actions retain VSCode add/remove/discard classes.
  assert.ok(document.querySelector('.monaco-list-row.group-row[data-wt-id="w-alpha"][data-group="staged"] .actions .codicon-remove'))
  const changesGroup = document.querySelector('.monaco-list-row.group-row[data-wt-id="w-alpha"][data-group="changes"]') as HTMLElement
  assert.ok(changesGroup.querySelector('.actions .codicon-add'))
  assert.ok(changesGroup.querySelector('.actions .codicon-discard'))

  // Folder/file codicon mapping by file kind.
  const alphaFiles = Array.from(
    document.querySelectorAll('.monaco-list-row.file-row[data-wt-id="w-alpha"]')
  ) as HTMLElement[]
  const fileIconClass = (name: string) => {
    const row = alphaFiles.find((item) => (item.querySelector('.label-name')?.textContent || '') === name)
    assert.ok(row, 'file row present: ' + name)
    return (row!.querySelector('.monaco-icon-label-iconpath') as HTMLElement).className
  }
  assert.match(fileIconClass('app.ts'), /codicon-file-code/)
  assert.match(fileIconClass('notes.md'), /codicon-markdown/)
  assert.match(fileIconClass('config.json'), /codicon-json/)
  assert.match(fileIconClass('logo.png'), /codicon-file-media/)
  assert.match(fileIconClass('readme.txt'), /codicon-file-text/)
  assert.match(fileIconClass('table.csv'), /codicon-table/)
  assert.match(fileIconClass('Makefile'), /codicon-file-code/)
  assert.match(fileIconClass('LICENSE'), /codicon-file\b/)
  assert.equal(fileIconClass('LICENSE').includes('codicon-file-code'), false)
  assert.match(fileIconClass('file.ts'), /codicon-file-code/)
  const docsFolder = Array.from(
    document.querySelectorAll('.monaco-list-row.folder-row[data-wt-id="w-alpha"]')
  ).find((row) => (row.querySelector('.label-name')?.textContent || '') === 'docs') as HTMLElement
  assert.ok(docsFolder, 'docs folder row')
  assert.match((docsFolder.querySelector('.monaco-icon-label-iconpath') as HTMLElement).className, /codicon-folder-opened/)
  docsFolder.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  const closedDocs = await waitFor(() => {
    const row = Array.from(document.querySelectorAll('.monaco-list-row.folder-row[data-wt-id="w-alpha"]')).find(
      (item) => (item.querySelector('.label-name')?.textContent || '') === 'docs'
    )
    return row && /codicon-folder\b/.test((row.querySelector('.monaco-icon-label-iconpath') as HTMLElement).className)
      ? row
      : null
  }, 'folder collapsed uses closed folder codicon')
  closedDocs.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))

  // Menus use the same VSCode codicon classes as VSCode Git/SCM commands.
  const alphaWtMenu = document.querySelector('.wt-row[data-wt-id="w-alpha"]') as HTMLElement
  ;(alphaWtMenu.querySelector('.action-label[title="More Actions..."]') as HTMLElement).click()
  const menu = await waitFor(() => document.querySelector('.context-view .monaco-menu'), 'More menu open')
  const menuItemClass = (text: string) => {
    const items = Array.from(menu.querySelectorAll('.action-menu-item')) as HTMLElement[]
    const item = items.find((entry) => (entry.textContent || '').includes(text))
    assert.ok(item, 'menu item present: ' + text)
    return (item!.querySelector('.action-label') as HTMLElement).className
  }
  assert.match(menuItemClass('Checkout Branch/Tag...'), /codicon-git-branch-staged-changes/)
  assert.match(menuItemClass('Create Branch...'), /codicon-plus/)
  assert.match(menuItemClass('Pull'), /codicon-sync/)
  assert.match(menuItemClass('Push'), /codicon-cloud-upload/)
  assert.match(menuItemClass('Fetch'), /codicon-cloud-download/)
  assert.match(menuItemClass('Synchronize Changes'), /codicon-sync/)
  assert.match(menuItemClass('Stage All Changes'), /codicon-add/)
  assert.match(menuItemClass('Unstage All Changes'), /codicon-remove/)
  assert.match(menuItemClass('Discard All Changes'), /codicon-discard/)
  assert.match(menuItemClass('Commit All Changes'), /codicon-check/)
  assert.match(menuItemClass('View Git Graph'), /codicon-source-control/)
  assert.match(menuItemClass('Remote Mapping Settings'), /codicon-remote-explorer/)
  assert.match(menuItemClass('Refresh'), /codicon-refresh/)
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(document.querySelector('.context-view'), null)

  // Every codicon class used by the panel exists and maps to the same glyph codepoint as the VSCode reference CSS.
  const usedIcons = [
    'repo', 'repo-selected', 'worktree', 'git-branch', 'git-branch-changes', 'git-branch-staged-changes',
    'git-branch-conflicts', 'git-commit', 'tag', 'sync', 'cloud-upload', 'cloud-download', 'refresh',
    'source-control', 'graph', 'ellipsis', 'add', 'plus', 'remove', 'discard', 'check', 'sparkle',
    'remote-explorer', 'collapse-all', 'compare-changes', 'copy', 'edit', 'trash', 'folder',
    'folder-opened', 'file', 'file-code', 'file-media', 'file-text', 'file-binary', 'file-pdf',
    'file-zip', 'json', 'markdown', 'table'
  ]
  const parseCodiconMap = (source: string) => {
    const map = new Map<string, string>()
    for (const match of source.matchAll(/\.codicon-([a-z0-9-]+):before\s*\{\s*content:\s*"\\([0-9a-f]+)"/g)) {
      if (!map.has(match[1])) map.set(match[1], match[2].toLowerCase())
    }
    return map
  }
  const ours = parseCodiconMap(readSrc('ui-next/codicons.css'))
  const refCssPath = path.resolve(
    process.cwd(),
    'references/vscode-ui/src/vs/base/browser/ui/codicons/codicon/codicon-icons.generated.css'
  )
  const theirs = parseCodiconMap(fs.readFileSync(refCssPath, 'utf8'))
  for (const name of usedIcons) {
    assert.ok(ours.has(name), 'panel codicons.css includes glyph rule for ' + name)
    assert.ok(theirs.has(name), 'VSCode reference includes glyph rule for ' + name)
    assert.equal(ours.get(name), theirs.get(name), 'glyph codepoint matches VSCode for ' + name)
  }
  assert.ok(!/icon:\s*'graph'/.test(appSrc), 'graph actions use VSCode Source Control Graph icon instead of bar-chart graph')
  assert.match(appSrc, /icon:\s*'source-control'/)
  assert.match(appSrc, /repo-selected/)
  assert.match(appSrc, /git-branch-staged-changes/)
  assert.match(appSrc, /worktree/)
  assert.match(appSrc, /cloud-upload/)
})
test('Refresh button uses the real VSCode refresh codicon, distinct from sync, and font covers every panel glyph', async () => {
  const handlers: Record<string, (input: any) => unknown> = {
    ...singleRepoHandlers(),
    'sc.data': (input: any) => ({
      repoKey: input.repoKey,
      path: input.path,
      branch: 'main',
      detached: false,
      head: '1'.repeat(40),
      upstream: 'origin/main',
      ahead: 1,
      behind: 0,
      changes: [{ path: 'src/a.ts', index: ' ', worktree: 'M' }]
    })
  }
  const mock = createPanelMock({ handlers })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(() => document.querySelector('.monaco-list-row.wt-row .refresh-btn'), 'refresh button rendered')
  const refreshBtn = document.querySelector('.monaco-list-row.wt-row .refresh-btn') as HTMLElement
  const syncBtn = document.querySelector('.monaco-list-row.wt-row .sync-btn') as HTMLElement
  assert.ok(refreshBtn.classList.contains('codicon'))
  assert.ok(refreshBtn.classList.contains('codicon-refresh'))
  assert.ok(refreshBtn.classList.contains('icon'))
  assert.equal(refreshBtn.classList.contains('codicon-sync'), false)
  assert.equal(refreshBtn.classList.contains('codicon-rotate'), false)
  assert.equal(refreshBtn.classList.contains('codicon-loading'), false)
  assert.equal(refreshBtn.classList.contains('codicon-modifier-spin'), false)
  assert.equal(refreshBtn.getAttribute('aria-busy'), 'false')
  assert.equal(refreshBtn.title, 'Refresh')
  assert.equal(refreshBtn.querySelector('.codicon'), null, 'icon-only button label carries the codicon directly')
  assert.ok(syncBtn.classList.contains('sync-btn'))
  assert.ok(syncBtn.querySelector('.codicon-sync'), 'sync action keeps the distinct two-arrow sync codicon')
  assert.equal(syncBtn.classList.contains('codicon-refresh'), false)
  assert.equal(syncBtn.classList.contains('codicon-sync'), false)
  assert.notEqual(refreshBtn.className, syncBtn.className)

  // Panel header actions use the exact VSCode codicons (collapse-all/expand-all, remote-explorer, ellipsis).
  const header = document.getElementById('title-actions') as HTMLElement
  assert.ok(header.querySelector('#collapse-all.codicon.codicon-collapse-all'))
  assert.ok(header.querySelector('#remote-settings.codicon.codicon-remote-explorer'))
  assert.ok(header.querySelector('#views.codicon.codicon-ellipsis'))

  // Views menu uses refresh/collapse-all/source-control icons too.
  ;(document.getElementById('views') as HTMLElement).click()
  const viewsMenu = await waitFor(() => document.querySelector('.context-view .monaco-menu'), 'views menu')
  const viewsLabels = Array.from(viewsMenu.querySelectorAll('.action-menu-item .action-label')) as HTMLElement[]
  const viewsLabel = (text: string) => {
    const label = viewsLabels.find((item) => (item.textContent || '').includes(text))
    assert.ok(label, 'views menu label: ' + text)
    return label!.className
  }
  assert.match(viewsLabel('Refresh All'), /codicon-refresh/)
  assert.match(viewsLabel('Collapse All Repositories'), /codicon-collapse-all/)
  assert.match(viewsLabel('Open Git Graph for Focused Worktree'), /codicon-source-control/)
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(document.querySelector('.context-view'), null)

  // CSS: icon-only action labels and header actions must not let the 11px text rule shrink codicons.
  const css = readSrc('panel.css')
  assert.match(
    css,
    /\.scm-pane-header \.monaco-action-bar \.action-label\s*\{[^}]*font-size:\s*16px[^}]*line-height:\s*16px/s,
    'header action icons use 16px codicons'
  )
  assert.match(
    css,
    /\.scm-view \.monaco-list-row \.actions \.action-label\.icon,\s*\.scm-view \.monaco-list-row \.actions \.action-label\.codicon\s*\{[^}]*font-size:\s*16px[^}]*line-height:\s*16px/s,
    'icon-only row actions (refresh/graph/more) use 16px codicons'
  )
  assert.match(css, /\.scm-view \.monaco-list-row \.actions \.action-label > \.codicon\s*\{[^}]*font-size:\s*16px/s)
  assert.match(css, /\.scm-view \.scm-editor-toolbar \.action-label\s*\{[^}]*font-size:\s*16px/s)
  assert.match(css, /\.monaco-menu \.action-label\.codicon::before\s*\{[^}]*font-size:\s*16px/s)
  assert.equal(/\.refresh-btn\b[^{]*\{[^}]*(?:transform|rotate)\s*:/s.test(css), false, 'refresh button is never rotated/transformed except via spin modifier')
  assert.match(css, /\.codicon-refresh\.codicon-modifier-spin/)
  assert.match(css, /\.codicon-sync\.codicon-modifier-spin/)

  // Codepoint mapping must match VSCode's codicon-icons.generated.css; refresh != sync.
  const parseCodiconMap = (source: string) => {
    const map = new Map<string, string>()
    for (const match of source.matchAll(/\.codicon-([a-z0-9-]+):before\s*\{\s*content:\s*"\\([0-9a-f]+)"/g)) {
      if (!map.has(match[1])) map.set(match[1], match[2].toLowerCase())
    }
    return map
  }
  const codicons = readSrc('ui-next/codicons.css')
  const refCssPath = path.resolve(
    process.cwd(),
    'references/vscode-ui/src/vs/base/browser/ui/codicons/codicon/codicon-icons.generated.css'
  )
  const refCodicons = fs.readFileSync(refCssPath, 'utf8')
  const ours = parseCodiconMap(codicons)
  const theirs = parseCodiconMap(refCodicons)
  assert.equal(ours.get('refresh'), 'eb37')
  assert.equal(theirs.get('refresh'), 'eb37')
  assert.equal(ours.get('sync'), 'ea77')
  assert.equal(theirs.get('sync'), 'ea77')
  assert.equal(ours.get('source-control'), 'ea68')
  assert.equal(ours.get('cloud-upload'), 'eac3')
  assert.equal(ours.get('cloud-download'), 'eac2')
  assert.equal(ours.get('collapse-all'), 'eac5')
  assert.equal(ours.get('expand-all'), 'eb95')
  assert.equal(ours.get('remote-explorer'), 'eb39')
  assert.equal(ours.get('ellipsis'), 'ea7c')
  assert.notEqual(ours.get('refresh'), ours.get('sync'))
  assert.match(codicons, /@font-face\s*\{[^}]*font-family:\s*"codicon"[^}]*url\("\.\/codicon\.ttf"\)/s)

  // Font version/coverage: local codicon.ttf is byte-identical to VSCode 1.151.1's reference
  // @vscode/codicons@0.0.46-54 font and its cmap has real glyphs for every panel icon.
  const fontPath = path.resolve(process.cwd(), 'src/ui-next/codicon.ttf')
  const refFontPath = path.resolve(
    process.cwd(),
    'references/vscode-ui/src/vs/base/browser/ui/codicons/codicon/codicon.ttf'
  )
  const font = fs.readFileSync(fontPath)
  const refFont = fs.readFileSync(refFontPath)
  assert.ok(font.equals(refFont), 'local codicon.ttf matches VSCode reference font')
  assert.equal(
    createHash('sha256').update(font).digest('hex'),
    '23be5166868149da1b899f16e28dc2ce84ba04fd75e7dce46de2185f8d33786b'
  )
  const hasGlyph = (codepoint: number): boolean => {
    const numTables = font.readUInt16BE(4)
    let cmapOffset = 0
    for (let i = 0; i < numTables; i++) {
      const record = 12 + i * 16
      if (font.toString('ascii', record, record + 4) === 'cmap') {
        cmapOffset = font.readUInt32BE(record + 8)
        break
      }
    }
    assert.ok(cmapOffset > 0, 'codicon.ttf has cmap table')
    const numSubTables = font.readUInt16BE(cmapOffset + 2)
    const handled: { format: number; offset: number }[] = []
    for (let i = 0; i < numSubTables; i++) {
      const record = cmapOffset + 4 + i * 8
      const offset = cmapOffset + font.readUInt32BE(record + 4)
      handled.push({ format: font.readUInt16BE(offset), offset })
    }
    for (const sub of handled) {
      if (sub.format === 12) {
        const groups = font.readUInt32BE(sub.offset + 12)
        for (let g = 0; g < groups; g++) {
          const p = sub.offset + 16 + g * 12
          const start = font.readUInt32BE(p)
          const end = font.readUInt32BE(p + 4)
          const startGlyph = font.readUInt32BE(p + 8)
          if (codepoint >= start && codepoint <= end) return startGlyph + (codepoint - start) !== 0
        }
      } else if (sub.format === 4) {
        const segCount = font.readUInt16BE(sub.offset + 6) / 2
        const endCodes = sub.offset + 14
        const startCodes = endCodes + segCount * 2 + 2
        const idDeltas = startCodes + segCount * 2
        const idRangeOffsets = idDeltas + segCount * 2
        for (let i = 0; i < segCount; i++) {
          const end = font.readUInt16BE(endCodes + i * 2)
          if (codepoint > end) continue
          const start = font.readUInt16BE(startCodes + i * 2)
          if (codepoint < start) continue
          const delta = font.readInt16BE(idDeltas + i * 2)
          const rangeOffset = font.readUInt16BE(idRangeOffsets + i * 2)
          let glyph: number
          if (rangeOffset === 0) {
            glyph = (codepoint + delta) & 0xffff
          } else {
            const addr = idRangeOffsets + i * 2 + rangeOffset + (codepoint - start) * 2
            glyph = font.readUInt16BE(addr)
            if (glyph !== 0) glyph = (glyph + delta) & 0xffff
          }
          if (glyph !== 0) return true
        }
      }
    }
    return false
  }
  const glyphIcons = [
    'refresh', 'sync', 'source-control', 'cloud-upload', 'cloud-download', 'collapse-all', 'expand-all',
    'remote-explorer', 'ellipsis', 'repo', 'repo-selected', 'worktree', 'git-branch', 'git-branch-changes',
    'git-branch-staged-changes', 'git-branch-conflicts', 'git-commit', 'add', 'plus', 'remove', 'discard',
    'check', 'sparkle', 'folder', 'folder-opened', 'file', 'file-code', 'file-media', 'file-text',
    'file-binary', 'file-pdf', 'file-zip', 'markdown', 'json', 'table', 'compare-changes', 'copy', 'edit', 'trash'
  ]
  for (const name of glyphIcons) {
    const hex = ours.get(name)
    assert.ok(hex, 'codicons.css defines ' + name)
    assert.equal(hex, theirs.get(name), 'CSS codepoint matches VSCode for ' + name)
    assert.ok(hasGlyph(parseInt(hex!, 16)), 'codicon.ttf cmap contains glyph for ' + name + ' (U+' + hex + ')')
  }
  assert.ok(hasGlyph(0xeb37), 'refresh glyph U+EB37 exists in codicon.ttf')
  assert.ok(hasGlyph(0xea77), 'sync glyph U+EA77 exists in codicon.ttf')
  assert.equal(hasGlyph(0x0f0000), false, 'sanity: cmap lookup rejects non-icon codepoints')
})
test('toast dock sits at the bottom above the footer, stacks upward, preserves dismiss/timers and scroll padding', async () => {
  const mock = createPanelMock({ handlers: singleRepoHandlers() })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(() => document.querySelector('.monaco-list-row.wt-row'), 'panel loaded')
  const app = window.UINext.panelApp
  const rt: any = app.getRuntime()
  const workbench = document.getElementById('workbench') as HTMLElement
  const root = document.getElementById('root') as HTMLElement
  const toastRoot = document.getElementById('toast-root') as HTMLElement
  const listHost = document.getElementById('list-host') as HTMLElement
  const footer = document.querySelector('footer.status') as HTMLElement

  // DOM placement: toast root is the last child of #root, outside the scrollable list and footer,
  // with the status footer still following #root.
  assert.equal(root.lastElementChild, toastRoot)
  assert.equal(toastRoot.parentElement, root)
  assert.equal(listHost.contains(toastRoot), false)
  assert.equal(footer.contains(toastRoot), false)
  assert.equal(footer.parentElement, workbench)
  assert.equal(root.nextElementSibling, footer)
  assert.equal(toastRoot.getAttribute('aria-live'), 'polite')
  assert.match(document.getElementById('status-main')?.textContent ?? '', /Source Control \(Ctrl\+Shift\+G\)/)

  // CSS docking/stacking/inset/layering/footer and scroll-padding contracts.
  const css = readSrc('panel.css')
  assert.match(css, /#root\.scm-view\s*\{[^}]*position:\s*relative/s)
  assert.match(css, /\.toast-root\s*\{[^}]*position:\s*absolute/s)
  assert.match(css, /\.toast-root\s*\{[^}]*left:\s*0;[^}]*right:\s*0;[^}]*bottom:\s*0;/s)
  assert.match(css, /\.toast-root\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*justify-content:\s*flex-end;/s)
  assert.match(css, /\.toast-root\s*\{[^}]*gap:\s*6px;/s)
  assert.match(css, /\.toast-root\s*\{[^}]*padding:\s*0 8px 8px;/s)
  assert.match(css, /\.toast-root\s*\{[^}]*pointer-events:\s*none;/s)
  assert.match(css, /\.toast-root\s*\{[^}]*z-index:\s*30;/s)
  assert.match(css, /\.toast-root:empty\s*\{[^}]*display:\s*none;/s)
  assert.match(css, /\.panel-toast\s*\{[^}]*width:\s*100%;[^}]*margin:\s*0;/s)
  assert.match(css, /\.panel-toast\s*\{[^}]*pointer-events:\s*auto;/s)
  assert.match(
    css,
    /\.scm-view\.has-toast \.list-host \.monaco-list > \.monaco-scrollable-element\s*\{[^}]*padding-bottom:\s*calc\(var\(--scm-toast-space, 64px\) \+ 8px\)/s,
    'scrolling list gets bottom padding above the toast dock'
  )
  assert.match(
    css,
    /\.scm-view\.has-toast \.empty-slot\s*\{[^}]*padding-bottom:\s*calc\(var\(--scm-toast-space, 64px\) \+ 8px\)/s
  )
  assert.match(css, /\.status\s*\{[^}]*flex:\s*none;[^}]*height:\s*20px;/s, 'status footer stays visible below root')
  assert.match(css, /\.modal-backdrop\s*\{[^}]*z-index:\s*3000;/s)
  const menuCss = readSrc('ui-next/ui-next.css')
  assert.match(menuCss, /z-index:\s*2575;/)
  const toastZ = Number(/\.toast-root\s*\{[^}]*z-index:\s*(\d+)/s.exec(css)?.[1])
  assert.ok(toastZ > 0 && toastZ < 2575 && toastZ < 3000, 'toast layers above rows but below menus and modals')

  // Dynamic dock height -> scroll padding var, and toast remains outside scrolling list.
  toastRoot.getBoundingClientRect = () =>
    ({ height: 84, width: 300, top: 600, left: 0, right: 300, bottom: 684, x: 0, y: 600 }) as DOMRect
  rt.setToast('success', '已同步 alpha / main', 'ahead 0 / behind 0')
  const success = await waitFor(
    () => document.querySelector('.panel-toast.success') as HTMLElement | null,
    'success toast'
  )
  assert.equal(success.parentElement, toastRoot)
  assert.equal(root.classList.contains('has-toast'), true)
  assert.equal(root.style.getPropertyValue('--scm-toast-space'), '84px')
  assert.equal(success.querySelectorAll('.toast-close').length, 1)
  assert.equal(success.getAttribute('role'), 'status')
  assert.equal(rt.state.toastTimer !== null, true, 'success toast keeps 12s auto-dismiss timer')
  const scroller = document.querySelector('.list-host .monaco-scrollable-element') as HTMLElement
  scroller.scrollTop = 120
  assert.ok(document.querySelector('.panel-toast.success'), 'toast stays docked while rows scroll')
  ;(success.querySelector('.toast-close') as HTMLElement).click()
  await waitFor(() => toastRoot.childElementCount === 0, 'toast dismissed')
  assert.equal(root.classList.contains('has-toast'), false)
  assert.equal(root.style.getPropertyValue('--scm-toast-space'), '')

  // All toast kinds use the same bottom container; error/progress are sticky, info gets a timer.
  rt.setToast('progress', 'Syncing…', 'detail')
  const progress = await waitFor(
    () => document.querySelector('.panel-toast.progress') as HTMLElement | null,
    'progress toast'
  )
  assert.equal(progress.parentElement, toastRoot)
  assert.equal(rt.state.toastTimer, null, 'progress toast is sticky')
  rt.setToast('error', 'Sync failed', 'reason')
  const error = await waitFor(
    () => document.querySelector('.panel-toast.error') as HTMLElement | null,
    'error toast'
  )
  assert.equal(error.parentElement, toastRoot)
  assert.equal(error.getAttribute('role'), 'alert')
  assert.equal(rt.state.toastTimer, null, 'error toast is sticky')
  rt.setToast('info', 'Notice', 'detail')
  const info = await waitFor(
    () => document.querySelector('.panel-toast.info') as HTMLElement | null,
    'info toast'
  )
  assert.equal(info.parentElement, toastRoot)
  assert.equal(rt.state.toastTimer !== null, true, 'info toast auto-dismiss timer scheduled')
  rt.clearToast()
  rt.notify()
  await waitFor(() => toastRoot.childElementCount === 0, 'sticky/info toast cleared')
  assert.equal(root.classList.contains('has-toast'), false)

  // Multiple toasts render in order in the same upward-growing column; dismissing one leaves the other.
  rt.state.toasts = [
    { kind: 'progress', title: 'Progress One', detail: 'first' },
    { kind: 'success', title: 'Success Two', detail: 'second' }
  ]
  rt.notify()
  const stacked = await waitFor(() => {
    const nodes = Array.from(document.querySelectorAll('.panel-toast')) as HTMLElement[]
    return nodes.length === 2 ? nodes : null
  }, 'two stacked toasts')
  assert.match(stacked[0].textContent ?? '', /Progress One/)
  assert.match(stacked[1].textContent ?? '', /Success Two/)
  assert.equal(stacked[0].parentElement, toastRoot)
  assert.equal(stacked[1].parentElement, toastRoot)
  assert.equal(root.classList.contains('has-toast'), true)
  assert.equal(root.style.getPropertyValue('--scm-toast-space'), '84px')
  ;(stacked[0].querySelector('.toast-close') as HTMLElement).click()
  await waitFor(() => document.querySelectorAll('.panel-toast').length === 1, 'stacked toast dismissed individually')
  assert.match(document.querySelector('.panel-toast')?.textContent ?? '', /Success Two/)
  assert.equal(rt.state.toasts?.length, 1)
  rt.state.toasts = null
  rt.clearToast()
  rt.notify()
  await waitFor(() => toastRoot.childElementCount === 0, 'toast stack cleared')
  assert.equal(root.classList.contains('has-toast'), false)
  assert.equal(footer.hidden, false)
  assert.match(footer.textContent ?? '', /Source Control/)
})

test('Source Control preview reuse toggles in Views menu and Remote Mapping dialog persist via preview.config', async () => {
  const previewState = { reuseDiffTab: true, reuseGraphTab: true }
  const handlers: Record<string, (input: any) => unknown> = {
    ...singleRepoHandlers(),
    'preview.config': (input) => {
      if (input && typeof input === 'object') {
        if (typeof input.reuseDiffTab === 'boolean') previewState.reuseDiffTab = input.reuseDiffTab
        if (typeof input.reuseGraphTab === 'boolean') previewState.reuseGraphTab = input.reuseGraphTab
        return { ...previewState, saved: true }
      }
      return { ...previewState }
    },
    'remote.config': (input) => ({
      mode: input && input.mode === 'standard' ? 'standard' : 'helper',
      hosts: Array.isArray(input && input.hosts) ? input.hosts : [],
      saved: Boolean(input)
    })
  }
  const mock = createPanelMock({ handlers })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(() => document.querySelector('.monaco-list-row.wt-row'), 'panel rendered')
  await waitFor(
    () => mock.calls.some((call) => call.name === 'preview.config' && !call.input),
    'preview config loaded at init'
  )

  ;(document.getElementById('views') as HTMLElement).click()
  const viewsMenu = await waitFor(() => document.querySelector('.context-view .monaco-menu'), 'views menu')
  const menuItems = Array.from(viewsMenu.querySelectorAll('.action-menu-item')) as HTMLElement[]
  const diffMenuItem = menuItems.find((item) => (item.textContent || '').includes('Reuse one preview Diff tab'))
  const graphMenuItem = menuItems.find((item) => (item.textContent || '').includes('Reuse one preview Git Graph tab'))
  assert.ok(diffMenuItem, 'views menu diff reuse toggle')
  assert.ok(graphMenuItem, 'views menu graph reuse toggle')
  diffMenuItem!.click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) =>
          call.name === 'preview.config' &&
          call.input &&
          call.input.reuseDiffTab === false &&
          call.input.reuseGraphTab === undefined
      ),
    'views menu diff toggle request'
  )
  assert.equal(previewState.reuseDiffTab, false)
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

  ;(document.getElementById('remote-settings') as HTMLElement).click()
  const modal = await waitFor(() => {
    const node = document.querySelector('.modal')
    return node && node.querySelector('.preview-reuseDiffTab') ? node : null
  }, 'mapping settings preview toggles')
  const diffToggle = modal.querySelector('.preview-reuseDiffTab') as HTMLInputElement
  const graphToggle = modal.querySelector('.preview-reuseGraphTab') as HTMLInputElement
  assert.equal(diffToggle.checked, false, 'dialog reflects saved diff reuse setting')
  assert.equal(graphToggle.checked, true)
  assert.ok((modal.textContent || '').includes('Reuse one preview Diff tab'))
  assert.ok((modal.textContent || '').includes('Reuse one preview Git Graph tab'))
  diffToggle.checked = true
  graphToggle.checked = false
  mock.calls.length = 0
  ;(
    Array.from(modal.querySelectorAll('.dialog-btn')).find(
      (button) => (button.textContent || '') === 'Save'
    ) as HTMLElement
  ).click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) =>
          call.name === 'preview.config' &&
          call.input &&
          call.input.reuseDiffTab === true &&
          call.input.reuseGraphTab === false
      ),
    'dialog preview settings request'
  )
  await waitFor(
    () => mock.calls.some((call) => call.name === 'remote.config' && call.input && call.input.hosts),
    'dialog remote config request'
  )
  await waitFor(() => /Remote mapping saved/.test(modal.querySelector('.dialog-status')?.textContent ?? ''), 'save status')
  assert.equal(previewState.reuseDiffTab, true)
  assert.equal(previewState.reuseGraphTab, false)
})

test('Remote Mapping Settings exposes SSH fields/auth methods and keeps/clears write-only secrets', async () => {
  let currentHost = {
    hostKey: '11111111-1111-4111-8111-111111111111',
    matchHostId: 'runtime:test',
    pathPrefix: '/srv/work',
    transport: 'ssh-stdio',
    sshTarget: 'remote-server',
    sshHost: '',
    sshPort: 22,
    sshUser: '',
    authMethod: 'password',
    keyPath: '',
    nodePath: '/usr/bin/node',
    helperPath: '/opt/helper/main.js',
    allowRoots: ['/srv/work'],
    createdAt: 1798363000000,
    hasPassword: true,
    hasKeyPassphrase: true
  }
  const handlers: Record<string, (input: any) => unknown> = {
    ...singleRepoHandlers(),
    'preview.config': () => ({ reuseDiffTab: true, reuseGraphTab: true }),
    'remote.config': (input) => {
      if (!input) return { mode: 'helper', hosts: [currentHost], saved: false }
      if (input.reset) return { mode: 'helper', hosts: [], saved: true }
      const incoming = Array.isArray(input.hosts) ? input.hosts : []
      const nextHost = incoming[0] || currentHost
      const authMethod = nextHost.authMethod || 'agent'
      const hasPassword =
        authMethod === 'password'
          ? nextHost.clearPassword
            ? false
            : Boolean(nextHost.password) || Boolean(currentHost.hasPassword)
          : false
      const hasKeyPassphrase =
        authMethod === 'key'
          ? nextHost.clearKeyPassphrase
            ? false
            : Boolean(nextHost.keyPassphrase) || Boolean(currentHost.hasKeyPassphrase)
          : Boolean(currentHost.hasKeyPassphrase)
      currentHost = {
        ...currentHost,
        ...nextHost,
        transport: 'ssh-stdio',
        hasPassword,
        hasKeyPassphrase
      }
      return { mode: input.mode === 'standard' ? 'standard' : 'helper', hosts: [currentHost], saved: true }
    }
  }
  const mock = createPanelMock({ handlers })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(() => document.querySelector('.monaco-list-row.wt-row'), 'panel rendered')
  ;(document.getElementById('remote-settings') as HTMLElement).click()
  const modal = await waitFor(() => {
    const node = document.querySelector('.modal')
    return node && node.querySelector('.mapping-host') ? node : null
  }, 'mapping modal')
  let card = modal.querySelector('.mapping-host') as HTMLElement
  const waitForRerender = async () => {
    const next = await waitFor(() => {
      const candidate = modal.querySelector('.mapping-host')
      return candidate && candidate !== card ? candidate : null
    }, 'mapping rerender')
    card = next as HTMLElement
  }
  const field = (selector: string) => card.querySelector(selector) as HTMLInputElement
  assert.equal(field('.mapping-connection-mode').value, 'alias')
  assert.equal(field('.mapping-ssh-target').value, 'remote-server')
  assert.ok(card.querySelector('.mapping-ssh-host'))
  assert.equal(field('.mapping-ssh-port').value, '22')
  assert.ok(card.querySelector('.mapping-ssh-user'))
  const auth = field('.mapping-auth-method') as unknown as HTMLSelectElement
  assert.deepEqual(
    Array.from(auth.options).map((option) => [option.value, option.textContent]),
    [
      ['agent', 'Agent / SSH config'],
      ['key', 'Private key'],
      ['password', 'Password']
    ]
  )
  assert.equal(auth.value, 'password')
  assert.ok(card.querySelector('.mapping-key-path'))
  const passwordInput = field('.mapping-password')
  assert.equal(passwordInput.type, 'password')
  assert.equal(passwordInput.value, '', 'stored passwords are never rendered')
  assert.equal(passwordInput.placeholder, '已保存，留空保持不变')
  assert.match(card.querySelector('.mapping-password-hint')?.textContent ?? '', /已保存，留空保持不变/)
  assert.ok(card.querySelector('.mapping-clear-password'))
  const passphraseInput = field('.mapping-key-passphrase')
  assert.equal(passphraseInput.type, 'password')
  assert.equal(passphraseInput.value, '')
  assert.equal(passphraseInput.placeholder, '已保存，留空保持不变')
  assert.ok(card.querySelector('.mapping-clear-key-passphrase'))
  assert.match(card.querySelector('.mapping-ssh-security-hint')?.textContent ?? '', /known_hosts|StrictHostKeyChecking/)

  // Save with blank write-only password keeps the saved secret and sends no raw password.
  mock.calls.length = 0
  ;(
    Array.from(modal.querySelectorAll('.dialog-btn')).find(
      (button) => (button.textContent || '') === 'Save'
    ) as HTMLElement
  ).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'remote.config' && call.input && call.input.hosts), 'save 1')
  const save1 = mock.calls.find((call) => call.name === 'remote.config' && call.input && call.input.hosts)!.input.hosts[0]
  await waitForRerender()
  assert.equal(save1.authMethod, 'password')
  assert.equal(save1.password, undefined)
  assert.equal(save1.clearPassword, undefined)
  assert.equal(save1.hasPassword, undefined, 'derived UI flags are not sent back')
  assert.equal((card.querySelector('.mapping-password') as HTMLInputElement).value, '')

  // Explicit host/port/user + key auth + new passphrase.
  const modeSelect = field('.mapping-connection-mode') as unknown as HTMLSelectElement
  modeSelect.value = 'host'
  modeSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
  field('.mapping-ssh-host').value = '192.0.2.11'
  field('.mapping-ssh-port').value = '2200'
  field('.mapping-ssh-user').value = 'alice'
  const authSelect = field('.mapping-auth-method') as unknown as HTMLSelectElement
  authSelect.value = 'key'
  authSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
  field('.mapping-key-path').value = 'C:\\Users\\alice\\.ssh\\id_ed25519'
  ;(card.querySelector('.mapping-key-passphrase') as HTMLInputElement).value = 'key-pass-secret'
  mock.calls.length = 0
  ;(
    Array.from(modal.querySelectorAll('.dialog-btn')).find(
      (button) => (button.textContent || '') === 'Save'
    ) as HTMLElement
  ).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'remote.config' && call.input && call.input.hosts), 'save 2')
  const save2 = mock.calls.find((call) => call.name === 'remote.config' && call.input && call.input.hosts)!.input.hosts[0]
  await waitForRerender()
  assert.equal(save2.sshTarget, '')
  assert.equal(save2.sshHost, '192.0.2.11')
  assert.equal(save2.sshPort, 2200)
  assert.equal(save2.sshUser, 'alice')
  assert.equal(save2.authMethod, 'key')
  assert.equal(save2.keyPath, 'C:\\Users\\alice\\.ssh\\id_ed25519')
  assert.equal(save2.keyPassphrase, 'key-pass-secret')
  assert.equal(save2.password, undefined)
  assert.equal((card.querySelector('.mapping-key-passphrase') as HTMLInputElement).value, '')

  // Clear saved password + set a new one on separate saves.
  const authSelect2 = (modal.querySelector('.mapping-auth-method') as HTMLSelectElement)
  authSelect2.value = 'password'
  authSelect2.dispatchEvent(new window.Event('change', { bubbles: true }))
  const clearPwd = card.querySelector('.mapping-clear-password') as HTMLInputElement
  clearPwd.checked = true
  mock.calls.length = 0
  ;(
    Array.from(modal.querySelectorAll('.dialog-btn')).find(
      (button) => (button.textContent || '') === 'Save'
    ) as HTMLElement
  ).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'remote.config' && call.input && call.input.hosts), 'save clear')
  const saveClear = mock.calls.find((call) => call.name === 'remote.config' && call.input && call.input.hosts)!.input.hosts[0]
  await waitForRerender()
  assert.equal(saveClear.clearPassword, true)
  assert.equal(saveClear.password, undefined)
  assert.equal(currentHost.hasPassword, false)
  assert.equal((card.querySelector('.mapping-password') as HTMLInputElement).placeholder, 'SSH password (stored in Orca plugin secrets)')
  ;(card.querySelector('.mapping-clear-password') as HTMLInputElement).checked = false
  ;(card.querySelector('.mapping-password') as HTMLInputElement).value = 'new-password-secret'
  mock.calls.length = 0
  ;(
    Array.from(modal.querySelectorAll('.dialog-btn')).find(
      (button) => (button.textContent || '') === 'Save'
    ) as HTMLElement
  ).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'remote.config' && call.input && call.input.hosts), 'save new')
  const saveNew = mock.calls.find((call) => call.name === 'remote.config' && call.input && call.input.hosts)!.input.hosts[0]
  await waitForRerender()
  assert.equal(saveNew.password, 'new-password-secret')
  assert.equal(saveNew.clearPassword, undefined)
  assert.equal((card.querySelector('.mapping-password') as HTMLInputElement).placeholder, '已保存，留空保持不变')
  assert.equal((card.querySelector('.mapping-password') as HTMLInputElement).value, '')
})
test('Remote Mapping Settings auto-deploys on Save and supports explicit Deploy helper with progress/result/error', async () => {
  const hostKey = '22222222-2222-4222-8222-222222222222'
  const resolvedHelperPath =
    '/home/tester/.local/share/orca-git-graph/helper/adapters/remote-helper/helper/main.js'
  const resolvedNodePath = '/home/tester/.nvm/versions/node/v20.20.2/bin/node'
  const customHelperPath = '/custom/base/helper/adapters/remote-helper/helper/main.js'
  let currentHost = {
    hostKey,
    matchHostId: 'runtime:deploy-test',
    pathPrefix: '/srv/work',
    transport: 'ssh-stdio',
    sshTarget: 'remote-server',
    sshHost: '',
    sshPort: 22,
    sshUser: '',
    authMethod: 'agent',
    keyPath: '',
    nodePath: '',
    helperPath: '',
    allowRoots: ['/srv/work'],
    createdAt: 1798363000000,
    hasPassword: false,
    hasKeyPassphrase: false
  }
  let deployCalls: any[] = []
  let deployResponse: any = null
  let saveCalls = 0
  const handlers = {
    ...singleRepoHandlers(),
    'preview.config': () => ({ reuseDiffTab: true, reuseGraphTab: true, saved: true }),
    'remote.config': (input: any) => {
      if (!input) return { mode: 'helper', hosts: [currentHost], saved: false }
      if (input.reset) return { mode: 'helper', hosts: [], saved: true }
      saveCalls++
      const incoming = Array.isArray(input.hosts) ? input.hosts : []
      const nextHost = incoming[0] || currentHost
      currentHost = { ...currentHost, ...nextHost, transport: 'ssh-stdio' }
      return { mode: input.mode === 'standard' ? 'standard' : 'helper', hosts: [currentHost], saved: true }
    },
    'remote.deployHelper': (input: any) => {
      deployCalls.push(input)
      if (deployResponse) return deployResponse
      return {
        ok: true,
        helperPath: resolvedHelperPath,
        nodePath: resolvedNodePath,
        helperVersion: '0.4.0',
        files: 12,
        bytes: 2048,
        autoDetectedNode: true,
        persisted: true
      }
    }
  }
  const mock = createPanelMock({ handlers })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(() => document.querySelector('.monaco-list-row.wt-row'), 'panel rendered')
  ;(document.getElementById('remote-settings') as HTMLElement).click()
  const modal = await waitFor(() => {
    const node = document.querySelector('.modal')
    return node && node.querySelector('.mapping-host') ? node : null
  }, 'mapping modal')
  const card = (): HTMLElement => modal.querySelector('.mapping-host') as HTMLElement
  const field = (selector: string): HTMLInputElement =>
    card().querySelector(selector) as HTMLInputElement

  assert.ok(card().querySelector('.mapping-auto-deploy-helper'), 'auto-deploy checkbox present')
  const autoCheck = card().querySelector('.mapping-auto-deploy-helper') as HTMLInputElement
  assert.equal(autoCheck.checked, true, 'auto-deploy defaults enabled when snapshot omits it')
  assert.ok(
    card().querySelector('.mapping-auto-deploy-hint')?.textContent?.includes('POSIX remote')
  )
  const deployBtn = card().querySelector('.mapping-deploy-helper') as HTMLButtonElement
  assert.ok(deployBtn)
  assert.equal((deployBtn.textContent || '').trim(), 'Deploy helper')
  assert.ok(card().querySelector('.mapping-deploy-status'))

  // Save with auto-deploy enabled saves config first, then deploys with ifNeeded and auto-fills paths.
  mock.calls.length = 0
  deployCalls = []
  deployResponse = null
  ;(
    Array.from(modal.querySelectorAll('.dialog-btn')).find(
      (button) => (button.textContent || '') === 'Save'
    ) as HTMLElement
  ).click()
  await waitFor(() => deployCalls.length === 1, 'auto deploy called on save')
  assert.equal(saveCalls, 1, 'config saved before deploy')
  const saveIndex = mock.calls.findIndex(
    (call) => call.name === 'remote.config' && call.input && call.input.hosts
  )
  const deployIndex = mock.calls.findIndex((call) => call.name === 'remote.deployHelper')
  assert.ok(saveIndex >= 0 && deployIndex > saveIndex, 'save precedes deploy in request order')
  assert.equal(deployCalls[0].hostKey, hostKey)
  assert.equal(deployCalls[0].ifNeeded, true)
  assert.equal(deployCalls[0].helperPath, undefined)
  assert.equal(deployCalls[0].nodePath, undefined)
  await waitFor(
    () => (card().querySelector('.mapping-helper-path') as HTMLInputElement).value === resolvedHelperPath,
    'auto-filled helperPath'
  )
  assert.equal((card().querySelector('.mapping-node-path') as HTMLInputElement).value, resolvedNodePath)
  await waitFor(
    () => /Helper deployed/.test(card().querySelector('.mapping-deploy-status')?.textContent ?? ''),
    'auto deploy success status'
  )
  assert.match(card().querySelector('.mapping-deploy-status')?.textContent ?? '', /Node auto-detected/)
  assert.match(modal.querySelector('.dialog-status')?.textContent ?? '', /Remote mapping saved/)

  // Explicit Deploy helper saves the current form first, then deploys with current paths and shows backup.
  const newHelperPath = customHelperPath
  field('.mapping-helper-path').value = newHelperPath
  deployResponse = {
    ok: true,
    helperPath: newHelperPath,
    nodePath: resolvedNodePath,
    helperVersion: '0.4.0',
    files: 12,
    bytes: 999,
    autoDetectedNode: false,
    backup: '/custom/base/helper.bak-20261229-121212'
  }
  mock.calls.length = 0
  deployCalls = []
  ;(card().querySelector('.mapping-deploy-helper') as HTMLElement).click()
  await waitFor(() => deployCalls.length === 1, 'explicit deploy called')
  assert.equal(saveCalls, 2, 'explicit deploy saved form first')
  const explicitSaveIndex = mock.calls.findIndex(
    (call) => call.name === 'remote.config' && call.input && call.input.hosts
  )
  const explicitDeployIndex = mock.calls.findIndex((call) => call.name === 'remote.deployHelper')
  assert.ok(explicitSaveIndex >= 0 && explicitDeployIndex > explicitSaveIndex)
  assert.equal(deployCalls[0].hostKey, hostKey)
  assert.equal(deployCalls[0].helperPath, newHelperPath)
  assert.equal(deployCalls[0].ifNeeded, undefined)
  await waitFor(
    () => /backup: \/custom\/base\/helper\.bak-20261229-121212/.test(card().querySelector('.mapping-deploy-status')?.textContent ?? ''),
    'explicit deploy backup status'
  )
  assert.equal((card().querySelector('.mapping-helper-path') as HTMLInputElement).value, newHelperPath)

  // Deploy failure shows error in deploy status but keeps saved mapping/config.
  deployResponse = { ok: false, error: 'Node.js >=20 not found on remote host' }
  mock.calls.length = 0
  deployCalls = []
  ;(card().querySelector('.mapping-deploy-helper') as HTMLElement).click()
  await waitFor(() => deployCalls.length === 1, 'failing deploy called')
  await waitFor(
    () => /Helper deploy failed: Node\.js >=20 not found/.test(card().querySelector('.mapping-deploy-status')?.textContent ?? ''),
    'explicit deploy error status'
  )
  assert.match(modal.querySelector('.dialog-status')?.textContent ?? '', /Remote mapping saved/)
  assert.equal((card().querySelector('.mapping-helper-path') as HTMLInputElement).value, newHelperPath)

  // With auto-deploy unchecked, Save does not call deployHelper and persists autoDeployHelper=false.
  deployResponse = null
  ;(card().querySelector('.mapping-auto-deploy-helper') as HTMLInputElement).checked = false
  mock.calls.length = 0
  deployCalls = []
  ;(
    Array.from(modal.querySelectorAll('.dialog-btn')).find(
      (button) => (button.textContent || '') === 'Save'
    ) as HTMLElement
  ).click()
  await waitFor(() => saveCalls === 3, 'save with auto deploy disabled')
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(deployCalls.length, 0, 'auto-deploy disabled does not deploy')
  const finalSave = mock.calls.find(
    (call) => call.name === 'remote.config' && call.input && call.input.hosts
  )!
  assert.equal((finalSave.input.hosts[0] as any).autoDeployHelper, false)
})

test('Source Control shows scanning state initially and resolved empty only after meta.workspaces completes', async () => {
  let resolveMeta: (value: any) => void = () => {}
  let metaCalls = 0
  const mock = createPanelMock({
    handlers: {
      'meta.workspaces': () => {
        metaCalls += 1
        return new Promise((resolve) => {
          resolveMeta = resolve
        })
      }
    }
  })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(
    () => metaCalls >= 1 && document.querySelector('.empty-slot .scanning-state'),
    'initial scanning state'
  )
  const emptySlot = document.querySelector('.empty-slot') as HTMLElement
  assert.equal(emptySlot.dataset.state, 'scanning')
  assert.equal(emptySlot.hidden, false)
  assert.ok(emptySlot.querySelector('.codicon-loading.codicon-modifier-spin'))
  assert.match(emptySlot.textContent ?? '', /Scanning repositories/)
  assert.equal((emptySlot.textContent ?? '').includes('No Git worktrees'), false, 'no empty-state flash while scanning')
  assert.equal(document.querySelector('.monaco-list-row.wt-row'), null)
  // A non-follow meta.changed (agent/status churn) queued during the scan must not
  // orphan the in-flight scan or leave the loading state stuck forever.
  mock.emit('meta.changed', {})
  await sleep(360)
  assert.equal((document.querySelector('.empty-slot') as HTMLElement).dataset.state, 'scanning')
  resolveMeta({ repos: [], scope: 'none' })
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'empty', 'empty state after response')
  const resolved = document.querySelector('.empty-slot') as HTMLElement
  assert.equal(resolved.hidden, false)
  assert.match(resolved.textContent ?? '', /No Git worktrees in the focused workspace/)
  assert.equal(resolved.querySelector('.scanning-state'), null)
  assert.equal(resolved.querySelector('.error-state'), null)
})

test('workspace/focus switch enters scanning state immediately, clears old rows and triggers refresh without 300ms debounce', async () => {
  const makeRepo = (name: string, id: string) => ({
    key: `local::${name}`,
    projectId: name,
    name,
    hostId: 'local',
    path: `D:/${name}`,
    main: null,
    worktrees: [
      {
        id,
        name,
        path: `D:/${name}`,
        branch: 'main',
        isMain: true,
        isActive: true,
        hostId: 'local',
        state: null,
        repoKey: `local::${name}`,
        dirtyCount: 0
      }
    ]
  })
  const handlers: Record<string, (input: any) => unknown> = {
    'meta.workspaces': () => ({ repos: [makeRepo('alpha', 'w-alpha')], focusedWorkspaceId: 'w-alpha' }),
    'sc.data': (input: any) => ({ repoKey: input.repoKey, path: input.path, branch: 'main', changes: [] })
  }
  const mock = createPanelMock({ handlers })
  let hostContext: any = { workspaceId: 'w-alpha', branch: 'main', displayName: 'alpha', terminals: [] }
  mock.orca.host.call = async (method: string) => (method === 'workspace.readContext' ? hostContext : {})
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(
    () => document.querySelector('.repo-row .repo-name')?.textContent === 'alpha',
    'alpha rendered'
  )
  assert.equal((document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state, undefined)

  // Direct Orca workspace.changed event: immediate scanning + clear old rows + prompt request.
  let resolveNext: (value: any) => void = () => {}
  let refreshed = 0
  mock.handlers.set('meta.workspaces', () => {
    refreshed += 1
    return new Promise((resolve) => {
      resolveNext = resolve
    })
  })
  const started = Date.now()
  hostContext = { workspaceId: 'w-beta', branch: 'main', displayName: 'beta', terminals: [] }
  mock.emit('workspace.changed', { context: hostContext })
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'scanning', 'scanning on workspace.changed')
  assert.ok(Date.now() - started < 250, 'workspace switch does not wait for the 300ms debounce')
  assert.equal(document.querySelector('.repo-row .repo-name'), null, 'old unrelated rows are cleared while scanning')
  assert.equal((document.querySelector('.empty-slot')?.textContent ?? '').includes('No Git worktrees'), false)
  await waitFor(() => refreshed >= 1, 'workspace refresh requested')
  resolveNext({ repos: [makeRepo('beta', 'w-beta')], focusedWorkspaceId: 'w-beta' })
  await waitFor(() => document.querySelector('.repo-row .repo-name')?.textContent === 'beta', 'beta rendered')

  // meta.changed {follow:true} also scans immediately.
  let resolveFollow: (value: any) => void = () => {}
  let followCalls = 0
  mock.handlers.set('meta.workspaces', () => {
    followCalls += 1
    return new Promise((resolve) => {
      resolveFollow = resolve
    })
  })
  const followStarted = Date.now()
  hostContext = { workspaceId: 'w-gamma', branch: 'main', displayName: 'gamma', terminals: [] }
  mock.emit('meta.changed', { follow: true, contextKey: 'w-gamma|gamma|main' })
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'scanning', 'scanning on meta.changed follow')
  assert.ok(Date.now() - followStarted < 250, 'follow meta.changed is not debounced')
  assert.equal(document.querySelector('.repo-row'), null)
  await waitFor(() => followCalls >= 1, 'follow refresh requested')
  resolveFollow({ repos: [makeRepo('gamma', 'w-gamma')], focusedWorkspaceId: 'w-gamma' })
  await waitFor(() => document.querySelector('.repo-row .repo-name')?.textContent === 'gamma', 'gamma rendered')

  // visibilitychange when visible triggers scanning + refresh.
  let resolveVisible: (value: any) => void = () => {}
  let visibleCalls = 0
  mock.handlers.set('meta.workspaces', () => {
    visibleCalls += 1
    return new Promise((resolve) => {
      resolveVisible = resolve
    })
  })
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  hostContext = { workspaceId: 'w-empty', branch: 'main', displayName: 'empty', terminals: [] }
  document.dispatchEvent(new window.Event('visibilitychange'))
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'scanning', 'scanning on visibilitychange')
  await waitFor(() => visibleCalls >= 1, 'visibility refresh requested')
  resolveVisible({ repos: [], scope: 'none' })
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'empty', 'empty after visibility refresh')

  // window focus triggers scanning + refresh as well.
  let resolveFocus: (value: any) => void = () => {}
  let focusCalls = 0
  mock.handlers.set('meta.workspaces', () => {
    focusCalls += 1
    return new Promise((resolve) => {
      resolveFocus = resolve
    })
  })
  hostContext = { workspaceId: 'w-delta', branch: 'main', displayName: 'delta', terminals: [] }
  window.dispatchEvent(new window.Event('focus'))
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'scanning', 'scanning on window focus')
  await waitFor(() => focusCalls >= 1, 'focus refresh requested')
  resolveFocus({ repos: [makeRepo('delta', 'w-delta')], focusedWorkspaceId: 'w-delta' })
  await waitFor(() => document.querySelector('.repo-row .repo-name')?.textContent === 'delta', 'delta rendered')
})

test('Source Control distinguishes load errors from resolved empty state', async () => {
  let fail = true
  const mock = createPanelMock({
    handlers: {
      'meta.workspaces': () => {
        if (fail) return Promise.reject(new Error('remote helper unavailable'))
        return { repos: [], scope: 'none' }
      }
    }
  })
  const { document, window } = loadPanel('panel.html', mock)
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'error', 'error state')
  const errorNode = document.querySelector('.empty-slot .empty.error-state') as HTMLElement
  assert.ok(errorNode)
  assert.equal(errorNode.getAttribute('role'), 'alert')
  assert.match(errorNode.textContent ?? '', /Error loading repositories: remote helper unavailable/)
  assert.equal((errorNode.textContent ?? '').includes('No Git worktrees'), false)
  assert.equal(document.querySelector('.scanning-state'), null)
  fail = false
  mock.emit('meta.changed', { follow: true })
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'scanning', 'scanning retry')
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'empty', 'empty after retry')
  assert.match(document.querySelector('.empty-slot')?.textContent ?? '', /No Git worktrees in the focused workspace/)
  assert.equal(document.querySelector('.empty-state'), null)
  void window
})

test('Source Control repo and nested repo rows omit row-level Remote helper/host badges but keep scope host label, changes, branch and actions', async () => {
  const remoteHost = 'runtime:env-1'
  const remoteRepo = (name: string, id: string, key: string, isSubmodule = false) => ({
    key,
    projectId: name,
    name,
    hostId: remoteHost,
    hostLabel: 'remote-server',
    path: `/srv/dev/workspace/${name}`,
    totalChanges: 2,
    branchSummary: 'develop',
    relevance: 'session',
    main: null,
    worktrees: [
      {
        id,
        name: 'develop',
        path: `/srv/dev/workspace/${name}`,
        branch: 'develop',
        isMain: true,
        isActive: false,
        hostId: remoteHost,
        state: null,
        repoKey: key,
        dirtyCount: 2,
        counts: { staged: 0, unstaged: 2, untracked: 0, conflicted: 0, total: 2 },
        workspaceKnown: true,
        remoteDiscovered: true,
        relevance: 'session',
        isSubmodule,
        autoExpand: false
      }
    ]
  })
  const mock = createPanelMock({
    handlers: {
      'meta.workspaces': () => ({
        repos: [
          remoteRepo('sample-app', 'w-main', 'host-key::/r/.git/sample-app'),
          remoteRepo('ui-manager', 'w-sub', 'host-key::/r/.git/modules/ui-manager', true)
        ],
        focusedWorkspaceId: 'w-main',
        scope: 'session',
        scopeLabel: '会话 · 群聊 · Sample Build Group · remote-server',
        sessionChoices: [
          {
            key: 'group:host-key:Sample%20Build%20Group',
            kind: 'group-chat',
            hostKey: 'host-key',
            hostId: remoteHost,
            hostLabel: 'remote-server',
            groupName: 'Sample Build Group',
            label: 'remote-server · 群聊 · Sample Build Group'
          }
        ]
      }),
      'sc.data': (input: any) => ({ repoKey: input.repoKey, path: input.path, branch: 'develop', changes: [] })
    }
  })
  const { document } = loadPanel('panel.html', mock)
  await waitFor(() => document.querySelectorAll('.repo-row .repo-name').length === 2, 'remote repo rows rendered')
  assert.match(document.querySelector('.scope-btn .scope-value')?.textContent ?? '', /remote-server/)
  const headers = Array.from(document.querySelectorAll('.repo-row .repo-name')).map((node) => node.textContent)
  assert.deepEqual(headers, ['sample-app', 'ui-manager'])
  for (const row of Array.from(document.querySelectorAll('.repo-row'))) {
    assert.equal(row.querySelector('.host-badge'), null)
    assert.equal(row.querySelector('.remote-helper-badge'), null)
    assert.equal(row.querySelector('.repo-host-label'), null)
    assert.equal(/Remote helper \(SSH\)|remote-server/.test(row.textContent ?? ''), false, 'row text has no remote-helper/host badge')
    assert.equal(row.querySelector('.repo-changes')?.textContent, '2 changes')
    assert.equal(row.querySelector('.repo-branch')?.textContent, 'develop')
    assert.ok(row.querySelector('.actions .repo-graph-btn'), 'repo action button remains aligned')
  }
})

test('Source Control pins the resolved group/session scope when opening Git Graph and ignores focus-induced flips', async () => {
  const groupKey = 'group:host-key:Sample%20Build%20Group'
  const remoteHost = 'runtime:env-1'
  const remoteRepo = (name: string, id: string, key: string) => ({
    key,
    projectId: name,
    name,
    hostId: remoteHost,
    hostLabel: 'remote-server',
    path: `/srv/dev/workspace/${name}`,
    totalChanges: 0,
    branchSummary: 'develop',
    relevance: 'session',
    main: null,
    worktrees: [
      {
        id,
        name: 'develop',
        path: `/srv/dev/workspace/${name}`,
        branch: 'develop',
        isMain: true,
        isActive: false,
        hostId: remoteHost,
        state: null,
        repoKey: key,
        dirtyCount: 0,
        counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 },
        workspaceKnown: true,
        remoteDiscovered: true,
        relevance: 'session',
        autoExpand: false
      }
    ]
  })
  const localPluginRepo = {
    key: 'local::plugin',
    projectId: 'plugin',
    name: 'orca-git-graph-plugin',
    hostId: 'local',
    path: 'C:/workspace/orca-git-graph-plugin',
    totalChanges: 1,
    branchSummary: 'master',
    relevance: 'focused',
    main: null,
    worktrees: [
      {
        id: 'w-plugin',
        name: 'master',
        path: 'C:/workspace/orca-git-graph-plugin',
        branch: 'master',
        isMain: true,
        isActive: true,
        hostId: 'local',
        state: null,
        repoKey: 'local::plugin',
        dirtyCount: 1,
        counts: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0, total: 1 },
        workspaceKnown: true,
        remoteDiscovered: false,
        relevance: 'focused',
        autoExpand: false
      }
    ]
  }
  const groupResponse = {
    repos: [
      remoteRepo('sample-app', 'w-app', 'host-key::/r/.git/sample-app'),
      remoteRepo('sample-board', 'w-board', 'host-key::/r/.git/sample-board')
    ],
    focusedWorkspaceId: 'folder:group-home',
    scope: 'session',
    scopeLabel: '会话 · 群聊 · Sample Build Group · remote-server',
    selectedSessionKey: groupKey,
    sessionChoices: [
      {
        key: groupKey,
        kind: 'group-chat',
        hostKey: 'host-key',
        hostId: remoteHost,
        hostLabel: 'remote-server',
        groupName: 'Sample Build Group',
        label: 'remote-server · 群聊 · Sample Build Group'
      }
    ]
  }
  const pluginResponse = {
    repos: [localPluginRepo],
    focusedWorkspaceId: 'w-plugin',
    scope: 'focused',
    scopeLabel: '会话 · 本地',
    selectedSessionKey: null,
    sessionChoices: []
  }
  let focusFlipped = false
  const graphRequests: any[] = []
  const mock = createPanelMock({
    handlers: {
      'meta.workspaces': (input: any) => {
        if (input && input.sessionKey === groupKey) return groupResponse
        if (input && input.sessionKey) return groupResponse
        return focusFlipped ? pluginResponse : groupResponse
      },
      'sc.data': (input: any) => ({ repoKey: input.repoKey, path: input.path, branch: 'develop', changes: [] }),
      'graph.open': (input: any) => {
        graphRequests.push(input)
        focusFlipped = true
        return {
          opened: true,
          bridged: true,
          visible: true,
          bridgeWorkspaceId: 'w-neutral',
          path: '/srv/dev/neutral/.orca-git-graph/preview.orcg'
        }
      }
    }
  })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(
    () => document.querySelectorAll('.repo-row .repo-name').length === 2,
    'group repos rendered'
  )
  assert.match(document.querySelector('.scope-btn .scope-value')?.textContent ?? '', /Sample Build Group/)
  ;(document.querySelector('.repo-row .repo-graph-btn') as HTMLElement).click()
  await waitFor(() => graphRequests.length === 1, 'graph.open requested')
  await waitFor(
    () => mock.storage.get('sourceControl.sessionKey') === groupKey,
    'current session scope pinned to storage'
  )
  mock.calls.length = 0
  // Simulate focus/workspace/meta events caused by graph.open bringing up a bridge host.
  mock.emit('workspace.changed', {})
  mock.emit('meta.changed', { follow: true })
  window.dispatchEvent(new window.Event('focus'))
  await sleep(120)
  assert.deepEqual(
    Array.from(document.querySelectorAll('.repo-row .repo-name')).map((node) => node.textContent),
    ['sample-app', 'sample-board'],
    'graph-open focus events do not flip the panel to the plugin/local workspace'
  )
  assert.match(document.querySelector('.scope-btn .scope-value')?.textContent ?? '', /Sample Build Group/)
  const runtime = window.UINext.panelApp.getRuntime()
  await runtime.refresh(true)
  await waitFor(
    () => document.querySelectorAll('.repo-row .repo-name').length === 2,
    'group repos still rendered after refresh'
  )
  assert.deepEqual(
    Array.from(document.querySelectorAll('.repo-row .repo-name')).map((node) => node.textContent),
    ['sample-app', 'sample-board']
  )
  assert.equal(
    mock.calls.some((call) => call.name === 'meta.workspaces' && call.input?.sessionKey),
    true,
    'scope refreshes request the pinned explicit session key'
  )
  assert.equal(document.body.textContent?.includes('orca-git-graph-plugin') ?? false, false)
})

test('Source Control explicit session scope survives Git Graph open and workspace/focus events', async () => {
  const groupKey = 'group:host-key:Sample%20Build%20Group'
  const groupRepo = {
    key: 'host-key::/r/.git/sample-app',
    projectId: 'sample-app',
    name: 'sample-app',
    hostId: 'runtime:env-1',
    hostLabel: 'remote-server',
    path: '/srv/dev/workspace/sample-app',
    totalChanges: 0,
    branchSummary: 'develop',
    relevance: 'session',
    main: null,
    worktrees: [
      {
        id: 'w-app',
        name: 'develop',
        path: '/srv/dev/workspace/sample-app',
        branch: 'develop',
        isMain: true,
        isActive: false,
        hostId: 'runtime:env-1',
        state: null,
        repoKey: 'host-key::/r/.git/sample-app',
        dirtyCount: 0,
        counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 },
        workspaceKnown: true,
        remoteDiscovered: true,
        relevance: 'session',
        autoExpand: false
      }
    ]
  }
  const pluginRepo = {
    key: 'local::plugin',
    projectId: 'plugin',
    name: 'orca-git-graph-plugin',
    hostId: 'local',
    path: 'C:/workspace/orca-git-graph-plugin',
    totalChanges: 1,
    branchSummary: 'master',
    relevance: 'focused',
    main: null,
    worktrees: [
      {
        id: 'w-plugin',
        name: 'master',
        path: 'C:/workspace/orca-git-graph-plugin',
        branch: 'master',
        isMain: true,
        isActive: true,
        hostId: 'local',
        state: null,
        repoKey: 'local::plugin',
        dirtyCount: 1,
        counts: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0, total: 1 },
        workspaceKnown: true,
        remoteDiscovered: false,
        relevance: 'focused',
        autoExpand: false
      }
    ]
  }
  let flipped = false
  const mock = createPanelMock({
    storage: { 'sourceControl.sessionKey': groupKey },
    handlers: {
      'meta.workspaces': (input: any) => {
        if (input?.sessionKey === groupKey) {
          return {
            repos: [groupRepo],
            focusedWorkspaceId: 'folder:group-home',
            scope: 'session',
            scopeLabel: '会话 · 群聊 · Sample Build Group · remote-server',
            selectedSessionKey: groupKey,
            sessionChoices: []
          }
        }
        return {
          repos: [pluginRepo],
          focusedWorkspaceId: 'w-plugin',
          scope: 'focused',
          scopeLabel: '会话 · 本地',
          selectedSessionKey: null,
          sessionChoices: []
        }
      },
      'sc.data': (input: any) => ({ repoKey: input.repoKey, path: input.path, branch: 'develop', changes: [] }),
      'graph.open': () => {
        flipped = true
        return { opened: true, bridged: true, visible: true, bridgeWorkspaceId: 'w-neutral' }
      }
    }
  })
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(
    () => Array.from(document.querySelectorAll('.repo-row .repo-name')).some((node) => node.textContent === 'sample-app'),
    'explicit group repo rendered'
  )
  ;(document.querySelector('.repo-row .repo-graph-btn') as HTMLElement).click()
  await waitFor(() => flipped, 'graph opened')
  mock.emit('workspace.changed', {})
  mock.emit('meta.changed', { follow: true })
  window.dispatchEvent(new window.Event('focus'))
  await waitFor(
    () => {
      const names = Array.from(document.querySelectorAll('.repo-row .repo-name')).map((node) => node.textContent)
      return names.length === 1 && names[0] === 'sample-app'
    },
    'explicit group scope preserved after focus events'
  )
  assert.match(document.querySelector('.scope-btn .scope-value')?.textContent ?? '', /Sample Build Group/)
  assert.equal(document.body.textContent?.includes('orca-git-graph-plugin') ?? false, false)
  const metaCalls = mock.calls.filter((call) => call.name === 'meta.workspaces')
  assert.ok(metaCalls.length > 0)
  assert.ok(metaCalls.every((call) => call.input?.sessionKey === groupKey), 'all focus refreshes keep the explicit session key')
})

test('collapse and expand are pure UI/storage interactions with no repo or sc refresh and no scanning state', async () => {
  const mock = createPanelMock({ handlers: singleRepoHandlers() })
  mock.orca.host.call = async (method: string) =>
    method === 'workspace.readContext'
      ? { workspaceId: 'w1', branch: 'main', displayName: 'alpha', terminals: [] }
      : {}
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(
    () => document.querySelector('.monaco-list-row.file-row') && document.querySelector('.monaco-list-row.group-row'),
    'initial expanded worktree loaded'
  )
  await waitFor(
    () => mock.calls.some((call) => call.name === 'meta.workspaces') && mock.calls.some((call) => call.name === 'sc.data'),
    'initial meta/sc loads complete'
  )
  mock.calls.length = 0

  // Repo row collapse/expand: storage persists and no worker calls happen.
  ;(document.querySelector('.monaco-list-row.repo-row') as HTMLElement).click()
  await waitFor(() => document.querySelectorAll('.monaco-list-row.wt-row').length === 0, 'repo collapsed')
  assert.ok(
    ((mock.storage.get('sourceControl.collapsedRepos') as string[]) || []).includes('local::p1'),
    'collapsed repo persisted'
  )
  await sleep(40)
  assert.equal(mock.calls.some((call) => call.name === 'meta.workspaces' || call.name === 'sc.data'), false)
  assert.equal(document.querySelector('.scanning-state'), null)
  assert.equal((document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state, undefined)
  ;(document.querySelector('.monaco-list-row.repo-row') as HTMLElement).click()
  await waitFor(() => Boolean(document.querySelector('.monaco-list-row.wt-row')), 'repo expanded')
  await sleep(40)
  assert.deepEqual(
    ((mock.storage.get('sourceControl.collapsedRepos') as string[]) || []).includes('local::p1'),
    false,
    'expanded repo removed from persisted collapsed list'
  )
  assert.equal(mock.calls.some((call) => call.name === 'meta.workspaces' || call.name === 'sc.data'), false)

  // Worktree row collapse/expand uses cached changes and never reloads sc.data.
  ;(document.querySelector('.monaco-list-row.wt-row .wt-chev') as HTMLElement).click()
  await waitFor(
    () => !(document.querySelector('.monaco-list-row.wt-row') as HTMLElement).classList.contains('expanded'),
    'worktree collapsed'
  )
  ;(document.querySelector('.monaco-list-row.wt-row .wt-chev') as HTMLElement).click()
  await waitFor(
    () => (document.querySelector('.monaco-list-row.wt-row') as HTMLElement).classList.contains('expanded'),
    'worktree expanded'
  )
  await sleep(40)
  assert.equal(mock.calls.some((call) => call.name === 'meta.workspaces' || call.name === 'sc.data'), false)
  assert.equal(document.querySelector('.scanning-state'), null)

  // Change-group row collapse/expand is pure UI as well.
  ;(document.querySelector('.monaco-list-row.group-row') as HTMLElement).click()
  await waitFor(() => document.querySelectorAll('.monaco-list-row.file-row').length === 0, 'change group collapsed')
  ;(document.querySelector('.monaco-list-row.group-row') as HTMLElement).click()
  await waitFor(() => Boolean(document.querySelector('.monaco-list-row.file-row')), 'change group expanded')
  await sleep(40)
  assert.equal(mock.calls.some((call) => call.name === 'meta.workspaces' || call.name === 'sc.data'), false)
  assert.equal(document.querySelector('.scanning-state'), null)

  // Collapse All / Expand All buttons also do not trigger scans.
  ;(document.getElementById('collapse-all') as HTMLElement).click()
  await waitFor(() => document.querySelectorAll('.monaco-list-row.wt-row').length === 0, 'collapse all')
  ;(document.getElementById('collapse-all') as HTMLElement).click()
  await waitFor(() => Boolean(document.querySelector('.monaco-list-row.wt-row')), 'expand all')
  await sleep(40)
  assert.equal(mock.calls.some((call) => call.name === 'meta.workspaces' || call.name === 'sc.data'), false)
  assert.equal(document.querySelector('.scanning-state'), null)

  // Window focus / visibility events with unchanged context must not refresh.
  window.dispatchEvent(new window.Event('focus'))
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  document.dispatchEvent(new window.Event('visibilitychange'))
  await sleep(80)
  assert.equal(
    mock.calls.some((call) => call.name === 'meta.workspaces' || call.name === 'sc.data'),
    false,
    'focus/visibility with unchanged focused workspace does not scan'
  )
  assert.equal(document.querySelector('.scanning-state'), null)
})

test('focus and workspace.changed events only refresh when the focused workspace context actually changes', async () => {
  const makeRepo = (name: string, id: string) => ({
    key: `local::${name}`,
    projectId: name,
    name,
    hostId: 'local',
    path: `D:/${name}`,
    main: null,
    worktrees: [
      {
        id,
        name,
        path: `D:/${name}`,
        branch: 'main',
        isMain: true,
        isActive: true,
        hostId: 'local',
        state: null,
        repoKey: `local::${name}`,
        dirtyCount: 0
      }
    ]
  })
  const handlers: Record<string, (input: any) => unknown> = {
    'meta.workspaces': () => ({ repos: [makeRepo('alpha', 'w-alpha')], focusedWorkspaceId: 'w-alpha' }),
    'sc.data': (input: any) => ({ repoKey: input.repoKey, path: input.path, branch: 'main', changes: [] })
  }
  const mock = createPanelMock({ handlers })
  let hostContext: any = { workspaceId: 'w-alpha', branch: 'main', displayName: 'alpha', terminals: [] }
  mock.orca.host.call = async (method: string) => (method === 'workspace.readContext' ? hostContext : {})
  const { window, document } = loadPanel('panel.html', mock)
  await waitFor(() => document.querySelector('.repo-row .repo-name')?.textContent === 'alpha', 'alpha rendered')
  mock.calls.length = 0
  const unchangedContext = { workspaceId: 'w-alpha', branch: 'main', displayName: 'alpha', terminals: [] }
  mock.emit('workspace.changed', { context: unchangedContext })
  window.dispatchEvent(new window.Event('focus'))
  document.dispatchEvent(new window.Event('visibilitychange'))
  await sleep(80)
  assert.equal(mock.calls.some((call) => call.name === 'meta.workspaces'), false, 'same context events are ignored')
  assert.equal(document.querySelector('.scanning-state'), null)

  let resolveNext: (value: any) => void = () => {}
  let calls = 0
  mock.handlers.set('meta.workspaces', () => {
    calls += 1
    return new Promise((resolve) => {
      resolveNext = resolve
    })
  })
  hostContext = { workspaceId: 'w-beta', branch: 'main', displayName: 'beta', terminals: [] }
  mock.emit('workspace.changed', { context: hostContext })
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'scanning', 'changed context scans')
  await waitFor(() => calls >= 1, 'changed context refresh requested')
  resolveNext({ repos: [makeRepo('beta', 'w-beta')], focusedWorkspaceId: 'w-beta' })
  await waitFor(() => document.querySelector('.repo-row .repo-name')?.textContent === 'beta', 'beta rendered')

  // A later real focus change via host readContext also refreshes.
  let resolveFocus: (value: any) => void = () => {}
  let focusCalls = 0
  mock.handlers.set('meta.workspaces', () => {
    focusCalls += 1
    return new Promise((resolve) => {
      resolveFocus = resolve
    })
  })
  hostContext = { workspaceId: 'w-gamma', branch: 'main', displayName: 'gamma', terminals: [] }
  window.dispatchEvent(new window.Event('focus'))
  await waitFor(() => (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state === 'scanning', 'changed host focus scans')
  await waitFor(() => focusCalls >= 1, 'focus refresh requested')
  resolveFocus({ repos: [makeRepo('gamma', 'w-gamma')], focusedWorkspaceId: 'w-gamma' })
  await waitFor(() => document.querySelector('.repo-row .repo-name')?.textContent === 'gamma', 'gamma rendered')
})

test('background meta.changed refresh stays silent without scanning banner while rows are visible', async () => {
  const makeRepo = (name: string, id: string) => ({
    key: `local::${name}`,
    projectId: name,
    name,
    hostId: 'local',
    path: `D:/${name}`,
    main: null,
    worktrees: [
      {
        id,
        name,
        path: `D:/${name}`,
        branch: 'main',
        isMain: true,
        isActive: true,
        hostId: 'local',
        state: null,
        repoKey: `local::${name}`,
        dirtyCount: 0
      }
    ]
  })
  let nextRepo = makeRepo('alpha', 'w-alpha')
  let resolveMeta: (value: any) => void = () => {}
  let metaCalls = 0
  const mock = createPanelMock({
    handlers: {
      'meta.workspaces': () => {
        metaCalls += 1
        if (metaCalls === 1) return { repos: [nextRepo], focusedWorkspaceId: nextRepo.worktrees[0].id }
        return new Promise((resolve) => {
          resolveMeta = resolve
        })
      },
      'sc.data': (input: any) => ({ repoKey: input.repoKey, path: input.path, branch: 'main', changes: [] })
    }
  })
  mock.orca.host.call = async (method: string) =>
    method === 'workspace.readContext'
      ? { workspaceId: 'w-alpha', branch: 'main', displayName: 'alpha', terminals: [] }
      : {}
  const { document } = loadPanel('panel.html', mock)
  await waitFor(() => document.querySelector('.repo-row .repo-name')?.textContent === 'alpha', 'alpha rendered')
  mock.emit('meta.changed', {})
  await waitFor(() => metaCalls >= 2, 'background refresh requested')
  assert.equal(
    (document.querySelector('.empty-slot') as HTMLElement | null)?.dataset.state,
    undefined,
    'no scanning empty-state while rows visible'
  )
  assert.equal(document.querySelector('.scanning-banner'), null, 'no scanning banner for background refresh')
  assert.equal(document.querySelector('.scanning-state'), null)
  assert.equal(document.querySelector('.is-scanning'), null)
  nextRepo = makeRepo('beta', 'w-beta')
  resolveMeta({ repos: [nextRepo], focusedWorkspaceId: 'w-beta' })
  await waitFor(() => document.querySelector('.repo-row .repo-name')?.textContent === 'beta', 'beta updated silently')
  assert.equal(document.querySelector('.scanning-banner'), null)
  assert.equal(document.querySelector('.scanning-state'), null)
})
