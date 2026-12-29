import { afterEach, assert, test } from 'orca/testing'
import { JSDOM } from 'jsdom'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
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

function repoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [path.resolve(here, '..'), here, process.cwd()]
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'orca-plugin.json'))) return candidate
  }
  throw new Error('Cannot find repository root')
}

function readRepo(relative: string): string {
  return fs.readFileSync(path.join(repoRoot(), relative), 'utf8')
}

function readUiNext(name: string): string {
  return readRepo(path.posix.join('src/ui-next', name))
}

const SCRIPTS = ['icons.js', 'theme.js', 'primitives.js', 'scm.js', 'demo.js']

function loadWindow(html = '<!doctype html><html><body><div id="app"></div></body></html>') {
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true })
  doms.push(dom)
  const win = dom.window as unknown as Window & typeof globalThis & { UINext: any }
  for (const file of SCRIPTS) win.eval(readUiNext(file))
  return { dom, win, doc: win.document, UI: win.UINext }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor<T>(fn: () => T | false | null | undefined, label: string, timeout = 2000): Promise<T> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    try {
      const value = fn()
      if (value) return value
    } catch {
      /* retry */
    }
    await sleep(5)
  }
  throw new Error('Timed out waiting for ' + label)
}

function deferred<T = unknown>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function click(win: any, el: any) {
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }))
}

function keydown(win: any, el: any, key: string, extra: Record<string, unknown> = {}) {
  el.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
}

function commandSeparatorScmState() {
  return {
    repos: [
      {
        id: 'demo-repo',
        name: 'demo-repo',
        root: '~/demo',
        kind: 'repo',
        expanded: true,
        branch: {
          name: 'develop',
          commit: 'a1c4fa35892e98ba1533731f1347de30ee07d10c',
          upstream: { remote: 'origin', name: 'develop' },
          ahead: 0,
          behind: 4
        },
        branches: [{ name: 'develop', current: true }],
        remotes: [{ name: 'origin' }],
        showRemoteBranches: true,
        message: '',
        changes: [
          { path: 'nested/a.txt', status: 'M' },
          { path: 'nested/deep/b.txt', status: 'U' }
        ],
        staged: [],
        untracked: [],
        collapsedGroups: {},
        collapsedFolders: {}
      }
    ]
  }
}

test('ui-next static assets carry VSCode MIT / codicon attribution and expected CSS markers', () => {
  const files = [
    'src/ui-next/index.html',
    'src/ui-next/codicons.css',
    'src/ui-next/codicon.ttf',
    'src/ui-next/ui-next.css',
    'src/ui-next/demo.css',
    'src/ui-next/icons.js',
    'src/ui-next/theme.js',
    'src/ui-next/primitives.js',
    'src/ui-next/scm.js',
    'src/ui-next/demo.js',
    'src/ui-next/README.md',
    'src/ui-next/THIRD_PARTY_NOTICES.md'
  ]
  for (const file of files) {
    assert.ok(fs.existsSync(path.join(repoRoot(), file)), 'missing ' + file)
  }
  const html = readRepo('src/ui-next/index.html')
  const order = ['icons.js', 'theme.js', 'primitives.js', 'scm.js', 'demo.js'].map((script) =>
    html.indexOf('./' + script)
  )
  for (let i = 0; i < order.length; i++) assert.ok(order[i] >= 0, 'index.html loads ' + SCRIPTS[i])
  for (let i = 1; i < order.length; i++) assert.ok(order[i - 1] < order[i], 'script order icons→theme→primitives→scm→demo')
  assert.ok(html.includes('codicons.css') && html.includes('ui-next.css') && html.includes('demo.css'))

  const codicons = readRepo('src/ui-next/codicons.css')
  for (const marker of [
    '@font-face',
    'font-family: "codicon"',
    './codicon.ttf',
    ".codicon[class*='codicon-']",
    '@keyframes codicon-spin',
    '.codicon-modifier-spin',
    '.codicon-refresh.codicon-modifier-spin',
    '.codicon-menu-selection:before',
    '.codicon-menu-submenu:before',
    '.codicon-drop-down-button:before',
    '.codicon-git-fetch:before { content: "\\ec1d" }'
  ]) {
    assert.ok(codicons.includes(marker), 'codicons.css missing ' + marker)
  }
  const css = readRepo('src/ui-next/ui-next.css')
  for (const marker of [
    '.monaco-button-dropdown',
    '.monaco-text-button',
    '.monaco-action-bar',
    '.actions-container',
    '.action-menu-item',
    '.monaco-progress-container',
    '.monaco-menu-container',
    '.context-view.monaco-menu-container',
    '.menu-item-check',
    '.monaco-icon-label',
    '.monaco-inputbox',
    '.monaco-findInput',
    '.monaco-custom-toggle',
    '.monaco-list-row',
    '.monaco-tl-row',
    '.monaco-tl-twistie',
    '.monaco-tl-contents',
    '.scm-provider',
    '.resource-group',
    '.button-container',
    '.scm-editor',
    '--vscode-gitDecoration-modifiedResourceForeground'
  ]) {
    assert.ok(css.includes(marker), 'ui-next.css missing ' + marker)
  }
  const notices = readRepo('src/ui-next/THIRD_PARTY_NOTICES.md')
  assert.ok(notices.includes('MIT License'))
  assert.ok(notices.includes('CC-BY-4.0'))
  assert.ok(notices.includes('Microsoft Corporation'))
  assert.ok(notices.includes('references/vscode-ui/SOURCE.md'))
  const font = fs.readFileSync(path.join(repoRoot(), 'src/ui-next/codicon.ttf'))
  assert.ok(font.length > 100000, 'codicon.ttf bundled')
  assert.equal(font.subarray(0, 4).toString('hex'), '00010000', 'codicon.ttf is a TrueType font')
  const source = readRepo('references/vscode-ui/SOURCE.md')
  assert.ok(source.includes('1.151.1'))
  assert.ok(source.includes('5333c1dd678257d8b3d71cbd683e0923ad2d3d0d'))
  assert.ok(source.includes('@vscode/codicons@0.0.46-54'))
  const manifest = readRepo('references/vscode-ui/UPSTREAM-MANIFEST.sha256')
  const fontHash = crypto.createHash('sha256').update(font).digest('hex')
  assert.ok(manifest.includes(`${fontHash}  references/vscode-ui/src/vs/base/browser/ui/codicons/codicon/codicon.ttf`))
})

test('codicon label helpers parse icons, spin modifiers and escaped tokens', () => {
  const { win, UI } = loadWindow()
  const icons = UI.icons
  assert.deepEqual(Array.from(icons.iconClasses('sync', 'spin')), ['codicon', 'codicon-sync', 'codicon-modifier-spin'])
  assert.deepEqual(Array.from(icons.iconClasses('codicon-git-branch')), ['codicon', 'codicon-git-branch'])
  assert.equal(icons.iconClassName('sync'), 'codicon codicon-sync')
  const parts = icons.renderLabelWithIcons('$(sync~spin) 4$(arrow-down)')
  const spans = parts.filter((part: any) => typeof part !== 'string')
  assert.equal(spans.length, 2)
  assert.ok(spans[0].classList.contains('codicon-sync'))
  assert.ok(spans[0].classList.contains('codicon-modifier-spin'))
  assert.ok(spans[1].classList.contains('codicon-arrow-down'))
  assert.equal(icons.stripIcons('$(git-branch) develop*'), 'develop*')
  const escaped = icons.renderLabelWithIcons('\\$(sync) literal')
  assert.equal(typeof escaped[0], 'string')
  assert.ok(escaped.join('') === '$(sync) literal' || escaped[0] === '$(sync) literal')
  const host = win.document.createElement('div')
  icons.setIconLabel(host, '$(git-branch) main')
  assert.equal(host.querySelectorAll('.codicon').length, 1)
  assert.equal(host.textContent, ' main')
})

test('theme bridge resolves Light/Dark 2026 palettes and Orca var() mapping', () => {
  const { win, doc, UI } = loadWindow()
  const T = UI.theme
  const light = T.resolveTokens('light')
  const dark = T.resolveTokens('dark')
  assert.equal(light.scheme, 'light')
  assert.equal(light.source, 'vscode')
  assert.equal(light.tokens['--vscode-button-background'], '#0069CC')
  assert.equal(light.tokens['--vscode-sideBar-background'], '#FAFAFD')
  assert.equal(light.tokens['--vscode-gitDecoration-untrackedResourceForeground'], '#587c0c')
  assert.equal(dark.tokens['--vscode-button-background'], '#297AA0')
  assert.equal(dark.tokens['--vscode-sideBar-background'], '#191A1B')
  assert.equal(dark.tokens['--vscode-gitDecoration-untrackedResourceForeground'], '#73c991')
  // Every palette token has a stable value both schemes.
  for (const key of Object.keys(T.LIGHT)) assert.ok(key.startsWith('--vscode-'), key)
  assert.deepEqual(Object.keys(T.LIGHT).sort(), Object.keys(T.DARK).sort())
  // Orca bridge: mapped variables reference --orca-* with fallback, gitDecoration stays fixed.
  const orca = T.resolveTokens('orca-dark')
  assert.equal(orca.source, 'orca')
  assert.equal(orca.tokens['--vscode-button-background'], 'var(--orca-primary, #297AA0)')
  assert.equal(orca.tokens['--vscode-sideBar-background'], 'var(--orca-background, #191A1B)')
  assert.equal(orca.tokens['--vscode-menu-background'], 'var(--orca-popover, var(--orca-card, #202122))')
  assert.equal(orca.tokens['--vscode-input-border'], 'var(--orca-input, var(--orca-border, #333536))')
  assert.equal(orca.tokens['--vscode-gitDecoration-modifiedResourceForeground'], '#e5ba7d')
  assert.ok(orca.tokens['--vscode-button-hoverBackground'].startsWith('color-mix('))
  const workbench = doc.createElement('div')
  workbench.className = 'monaco-workbench'
  doc.body.appendChild(workbench)
  const appliedDark = T.applyTheme('dark', { document: doc, workbench })
  assert.equal(appliedDark.scheme, 'dark')
  assert.ok(workbench.classList.contains('vs-dark'))
  assert.equal(doc.documentElement.style.getPropertyValue('--vscode-button-background'), '#297AA0')
  const appliedOrca = T.applyTheme('orca-light', { document: doc, workbench })
  assert.equal(appliedOrca.source, 'orca')
  assert.ok(workbench.classList.contains('vs'))
  assert.equal(doc.documentElement.style.getPropertyValue('--vscode-button-background'), 'var(--orca-primary, #0069CC)')
  assert.equal(doc.documentElement.style.getPropertyValue('--orca-primary'), '#171717')
  assert.equal(doc.documentElement.getAttribute('data-ui-theme'), 'orca-light')
  const appliedLight = T.applyTheme('light', { document: doc, workbench })
  assert.equal(appliedLight.source, 'vscode')
  assert.equal(doc.documentElement.style.getPropertyValue('--orca-primary'), '')
  assert.equal(doc.documentElement.style.getPropertyValue('--vscode-button-background'), '#0069CC')
  assert.equal(T.cssVariable('button.background'), 'var(--vscode-button-background)')
})

test('Button and ButtonWithDropdown implement VSCode button DOM, states and menus', () => {
  const { win, doc, UI } = loadWindow()
  const P = UI.primitives
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  let clicks = 0
  const button = new P.Button(host, {
    label: '$(check) Commit',
    title: 'Commit Changes on "develop"',
    onClick: () => clicks++
  })
  assert.ok(button.element.classList.contains('monaco-button'))
  assert.ok(button.element.classList.contains('monaco-text-button'))
  assert.ok(button.element.classList.contains('default-colors'))
  assert.equal(button.element.getAttribute('role'), 'button')
  assert.equal(button.element.title, 'Commit Changes on "develop"')
  assert.equal(button.element.getAttribute('aria-label'), 'Commit Changes on "develop"')
  assert.equal(button.element.querySelectorAll('.codicon-check').length, 1)
  click(win, button.element)
  assert.equal(clicks, 1)
  keydown(win, button.element, 'Enter')
  assert.equal(clicks, 2)
  button.enabled = false
  assert.ok(button.element.classList.contains('disabled'))
  assert.equal(button.element.getAttribute('aria-disabled'), 'true')
  click(win, button.element)
  assert.equal(clicks, 2)
  const secondary = new P.Button(host, { label: 'Cancel', secondary: true, small: true })
  assert.ok(secondary.element.classList.contains('secondary'))
  assert.ok(secondary.element.classList.contains('small'))
  const primary = new P.Button(host, { label: 'Plain' })
  assert.ok(!primary.element.classList.contains('secondary'))

  let primaryClicks = 0
  let actionRun = ''
  const dropdown = new P.ButtonWithDropdown(host, {
    label: '$(check) Commit',
    title: 'Commit Changes on "develop"',
    addPrimaryActionToDropdown: false,
    actions: [
      { id: 'a', label: 'Commit Staged', group: '1_commit@2', icon: 'check', run: () => (actionRun = 'staged') },
      { id: 'b', label: 'Commit All', group: '1_commit@1', icon: 'check', run: () => (actionRun = 'all') },
      { id: 'c', label: 'Commit & Push', group: '2_post@1', icon: 'arrow-up', keybinding: 'Ctrl+Enter', run: () => (actionRun = 'push') }
    ],
    onClick: () => primaryClicks++
  })
  assert.ok(dropdown.element.classList.contains('monaco-button-dropdown'))
  assert.ok(dropdown.element.classList.contains('default-colors'))
  assert.ok(dropdown.primaryButton.element.classList.contains('monaco-text-button'))
  assert.ok(dropdown.dropdownButton.element.classList.contains('monaco-dropdown-button'))
  assert.ok(dropdown.dropdownButton.element.classList.contains('codicon-drop-down-button'))
  // VSCode adds monaco-text-button only when a label is set, so the icon-only dropdown stays narrow.
  assert.ok(!dropdown.dropdownButton.element.classList.contains('monaco-text-button'))
  assert.equal(dropdown.dropdownButton.element.getAttribute('aria-haspopup'), 'true')
  assert.equal(dropdown.dropdownButton.element.getAttribute('aria-expanded'), 'false')
  click(win, dropdown.primaryButton.element)
  assert.equal(primaryClicks, 1)
  click(win, dropdown.dropdownButton.element)
  assert.equal(dropdown.dropdownButton.element.getAttribute('aria-expanded'), 'true')
  const menu = doc.querySelector('.context-view.fixed.monaco-menu-container')
  assert.ok(menu, 'dropdown opens context menu')
  const labels = Array.from(menu!.querySelectorAll('.action-menu-item .action-label')).map((el) => el.textContent)
  assert.deepEqual(labels, ['Commit All', 'Commit Staged', 'Commit & Push'])
  assert.equal(menu!.querySelectorAll('.action-item .action-label.separator').length, 1)
  assert.equal(menu!.querySelector('.keybinding')?.textContent, 'Ctrl+Enter')
  // click the first item (Commit All) -> runs and closes
  click(win, menu!.querySelector('.action-menu-item')!)
  assert.equal(actionRun, 'all')
  assert.equal(dropdown.dropdownButton.element.getAttribute('aria-expanded'), 'false')
  assert.equal(doc.querySelector('.context-view.fixed.monaco-menu-container'), null)
  dropdown.enabled = false
  assert.ok(dropdown.element.classList.contains('disabled'))
  assert.ok(dropdown.primaryButton.element.classList.contains('disabled'))
  assert.ok(dropdown.dropdownButton.element.classList.contains('disabled'))
})

test('ActionBar supports icon buttons, status bar labels, busy spin and split dropdowns', () => {
  const { win, doc, UI } = loadWindow()
  const P = UI.primitives
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  let clicked = ''
  const bar = new P.ActionBar(host, {
    orientation: 'horizontal',
    ariaLabel: 'Repo actions',
    actions: [
      {
        id: 'branch',
        statusBarAction: true,
        label: '$(git-branch-changes) develop*',
        tooltip: 'develop*, Checkout Branch/Tag...',
        run: () => (clicked = 'branch')
      },
      {
        id: 'refresh',
        icon: 'refresh~spin',
        tooltip: 'Refreshing...',
        enabled: false,
        run: () => (clicked = 'refresh')
      },
      { id: 'sep', type: 'separator' },
      {
        id: 'split',
        label: 'Split',
        actions: [{ id: 'sub', label: 'Sub Action', run: () => (clicked = 'sub') }],
        run: () => (clicked = 'split-primary')
      },
      {
        id: 'more',
        icon: 'ellipsis',
        tooltip: 'More Actions...',
        menu: () => [{ id: 'm1', label: 'Menu One', run: () => (clicked = 'menu-one') }]
      }
    ]
  })
  const items = bar.actionsList.querySelectorAll('.action-item')
  assert.equal(items.length, 5)
  assert.equal(bar.actionsList.getAttribute('role'), 'toolbar')
  assert.equal(bar.actionsList.getAttribute('aria-label'), 'Repo actions')
  const branchLabel = items[0].querySelector('.action-label') as HTMLElement
  assert.ok(items[0].classList.contains('scm-status-bar-action'))
  assert.equal(branchLabel.querySelectorAll('.codicon').length, 1)
  assert.ok(branchLabel.querySelector('.codicon-git-branch-changes'))
  assert.equal(branchLabel.getAttribute('aria-label'), 'develop*, Checkout Branch/Tag...')
  click(win, branchLabel)
  assert.equal(clicked, 'branch')
  const refreshLabel = items[1].querySelector('.action-label') as HTMLElement
  assert.ok(items[1].classList.contains('disabled'))
  assert.ok(refreshLabel.classList.contains('codicon-refresh'))
  assert.ok(refreshLabel.classList.contains('codicon-modifier-spin'))
  assert.equal(refreshLabel.getAttribute('aria-disabled'), 'true')
  click(win, refreshLabel)
  assert.equal(clicked, 'branch', 'disabled action ignored')
  assert.ok(items[2].querySelector('.action-label.separator'))
  // split dropdown entry
  assert.ok(items[3].classList.contains('menu-entry'))
  assert.ok(items[3].querySelector('.monaco-dropdown-with-default'))
  const chevron = items[3].querySelector('.dropdown-label > .codicon-drop-down-button') as HTMLElement
  assert.ok(chevron)
  click(win, chevron)
  const splitMenu = doc.querySelector('.context-view.monaco-menu-container')
  assert.ok(splitMenu)
  click(win, splitMenu!.querySelector('.action-menu-item')!)
  assert.equal(clicked, 'sub')
  // icon action with direct menu
  const moreLabel = items[4].querySelector('.action-label') as HTMLElement
  assert.equal(moreLabel.getAttribute('aria-haspopup'), 'true')
  click(win, moreLabel)
  const moreMenu = doc.querySelector('.context-view.monaco-menu-container')
  assert.ok(moreMenu)
  assert.equal(moreMenu!.querySelector('.action-label')!.textContent, 'Menu One')
  // outside mousedown closes
  doc.body.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true }))
  assert.equal(doc.querySelector('.context-view.monaco-menu-container'), null)
  bar.dispose()
})

test('ProgressBar implements infinite/discrete/done/stop states', () => {
  const { doc, UI } = loadWindow()
  const P = UI.primitives
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const bar = new P.ProgressBar(host, { ariaLabel: 'Sync progress' })
  assert.equal(bar.getContainer().getAttribute('role'), 'progressbar')
  assert.equal(bar.getContainer().getAttribute('aria-label'), 'Sync progress')
  bar.show()
  assert.notEqual(bar.getContainer().style.display, 'none')
  bar.infinite()
  assert.ok(bar.getContainer().classList.contains('active'))
  assert.ok(bar.getContainer().classList.contains('infinite'))
  assert.ok(bar.isActive())
  bar.stop()
  assert.ok(!bar.getContainer().classList.contains('active'))
  assert.ok(!bar.isActive())
  bar.total(4)
  bar.worked(2)
  assert.ok(bar.getContainer().classList.contains('discrete'))
  assert.equal(bar.getContainer().getAttribute('aria-valuenow'), '2')
  assert.equal(bar.bit.style.width, '50%')
  assert.equal(bar.hasTotal(), true)
  bar.hide()
  assert.equal(bar.getContainer().style.display, 'none')
  bar.dispose()
})

test('Menu sorts groups/order and renders separators, disabled, checked, icons, keybindings and submenus', () => {
  const { win, doc, UI } = loadWindow()
  const P = UI.primitives
  const items = [
    { id: 'c', label: 'Third', group: '2_view@2', enabled: false },
    { id: 'a', label: 'First', group: '1_file@2', icon: 'save' },
    { id: 'b', label: 'Second', group: '1_file@1', keybinding: 'Ctrl+S' },
    { id: 'd', label: 'Checked', group: '2_view@1', checked: true },
    P.separator(),
    { id: 'e', label: 'More', group: '3_more@1', actions: [{ id: 'sub1', label: 'Sub One' }, { id: 'sub2', label: 'Sub Two', enabled: false }] }
  ]
  const model = P.buildMenuItems(items, { groupTitles: { '2_view': 'View Options' } })
  const nonSep = Array.from(model.filter((item: any) => !P.isSeparator(item)).map((item: any) => item.id))
  assert.deepEqual(nonSep, ['b', 'a', 'd', 'c', 'e'])
  assert.ok(model.some((item: any) => P.isSeparator(item) && item.label === 'View Options'), 'labeled group header')
  // trailing separator removed, consecutive collapsed
  assert.ok(!P.isSeparator(model[model.length - 1]))
  const cleaned = P.cleanMenuActions([P.separator(), { id: 'x', label: 'X' }, P.separator(), P.separator(), { id: 'y', label: 'Y' }, P.separator()], {})
  assert.equal(cleaned.length, 3)
  assert.equal(cleaned[0].id, 'x')
  assert.ok(P.isSeparator(cleaned[1]))
  assert.equal(cleaned[2].id, 'y')

  let ran = ''
  const controller = P.showContextMenu({
    document: doc,
    container: doc.body,
    anchor: { x: 20, y: 30 },
    ariaLabel: 'Demo menu',
    groupTitles: { '2_view': 'View Options' },
    items,
    onAction: (item: any) => {
      ran = item.id
    }
  })
  const root = controller.element
  assert.ok(root.classList.contains('context-view'))
  assert.ok(root.classList.contains('fixed'))
  assert.ok(root.classList.contains('monaco-menu-container'))
  assert.ok(root.querySelector('.monaco-menu > .monaco-action-bar.vertical > .actions-container[role="menu"]'))
  assert.equal(root.querySelector('.actions-container')!.getAttribute('aria-label'), 'Demo menu')
  const rows = root.querySelectorAll('.action-item')
  // separators: between 1_file and 2_view, and between 2_view and 3_more; plus labeled header
  assert.ok(root.querySelectorAll('.action-label.separator').length >= 2)
  assert.equal(root.querySelector('.menu-header-title')?.textContent, 'View Options')
  const rowById = (id: string) => root.querySelector(`.action-item[data-action-id="${id}"] .action-menu-item`) as HTMLElement
  assert.equal(rowById('b').querySelector('.keybinding')?.textContent, 'Ctrl+S')
  assert.equal(rowById('c').getAttribute('aria-disabled'), 'true')
  assert.ok(rowById('c').classList.contains('disabled'))
  assert.ok(rowById('c').parentElement!.classList.contains('disabled'))
  const checked = rowById('d')
  assert.equal(checked.getAttribute('role'), 'menuitemcheckbox')
  assert.equal(checked.getAttribute('aria-checked'), 'true')
  assert.ok(checked.classList.contains('checked'))
  assert.ok(rowById('a').querySelector('.action-label.codicon.codicon-save'))
  const more = rowById('e')
  assert.ok(more.classList.contains('monaco-submenu-item'))
  assert.ok(more.querySelector('.submenu-indicator.codicon-menu-submenu'))
  assert.equal(more.getAttribute('aria-haspopup'), 'true')
  // click disabled item does nothing
  click(win, rowById('c'))
  assert.equal(ran, '')
  assert.ok(doc.querySelector('.context-view.monaco-menu-container'))
  // click submenu item opens submenu
  click(win, more)
  const submenu = doc.querySelector('.context-view.monaco-menu-container.monaco-submenu')
  assert.ok(submenu, 'submenu opens')
  assert.equal(submenu!.querySelectorAll('.action-menu-item').length, 2)
  assert.equal(more.getAttribute('aria-expanded'), 'true')
  // Escape closes everything
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  assert.equal(doc.querySelector('.context-view.monaco-menu-container'), null)

  // Keyboard navigation + action activation
  const controller2 = P.showContextMenu({
    document: doc,
    container: doc.body,
    anchor: { x: 0, y: 0 },
    items: [
      { id: 'one', label: 'One', group: '1_g@1' },
      { id: 'two', label: 'Two', group: '1_g@2' },
      { id: 'sep', type: 'separator' },
      { id: 'three', label: 'Three', group: '2_g@1', enabled: false },
      { id: 'four', label: 'Four', group: '2_g@2' }
    ],
    onAction: (item: any) => {
      ran = item.id
    }
  })
  const list = controller2.menu.actionsList
  keydown(win, list, 'ArrowDown')
  assert.ok(controller2.element.querySelectorAll('.action-item')[0].classList.contains('focused'))
  keydown(win, list, 'ArrowDown')
  assert.ok(controller2.element.querySelectorAll('.action-item')[1].classList.contains('focused'))
  keydown(win, list, 'ArrowDown') // skips disabled three -> four
  const focusedRow = controller2.element.querySelector('.action-item.focused')!
  assert.equal(focusedRow.getAttribute('data-action-id'), 'four')
  keydown(win, list, 'ArrowUp')
  assert.equal(controller2.element.querySelector('.action-item.focused')!.getAttribute('data-action-id'), 'two')
  keydown(win, list, 'Enter')
  assert.equal(ran, 'two')
  assert.equal(doc.querySelector('.context-view.monaco-menu-container'), null)
})

test('InputBox, FindInput, Toggle and Checkbox match VSCode DOM/state behavior', () => {
  const { win, doc, UI } = loadWindow()
  const P = UI.primitives
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  let inputValue = ''
  const input = new P.InputBox(host, {
    placeholder: 'Message (Ctrl+Enter to commit on "develop")',
    ariaLabel: 'Commit message',
    onInput: (value: string) => (inputValue = value)
  })
  assert.ok(input.element.classList.contains('monaco-inputbox'))
  assert.ok(input.element.classList.contains('idle'))
  assert.ok(input.input.classList.contains('input'))
  assert.ok(input.input.classList.contains('empty'))
  assert.equal(input.input.getAttribute('placeholder'), 'Message (Ctrl+Enter to commit on "develop")')
  assert.equal(input.input.getAttribute('aria-label'), 'Commit message')
  input.input.value = 'feat: x'
  input.input.dispatchEvent(new win.Event('input', { bubbles: true }))
  assert.equal(inputValue, 'feat: x')
  assert.ok(!input.input.classList.contains('empty'))
  input.input.dispatchEvent(new win.FocusEvent('focus'))
  assert.ok(input.element.classList.contains('synthetic-focus'))
  input.validate('Too short', 'warning')
  assert.ok(input.element.classList.contains('warning'))
  assert.equal(input.messageElement.textContent, 'Too short')
  assert.equal(input.messageContainer.style.display, '')
  input.clearValidation()
  assert.ok(input.element.classList.contains('idle'))
  assert.equal(input.messageContainer.style.display, 'none')

  let optionsState: any = null
  const findHost = doc.createElement('div')
  doc.body.appendChild(findHost)
  const find = new P.FindInput(findHost, {
    placeholder: 'Find in graph',
    label: 'Find in graph',
    onDidOptionChange: (state: any) => (optionsState = state)
  })
  assert.ok(find.domNode.classList.contains('monaco-findInput'))
  assert.equal(find.controls.querySelectorAll('.monaco-custom-toggle').length, 3)
  const toggles = Array.from(find.controls.querySelectorAll('.monaco-custom-toggle')) as HTMLElement[]
  assert.ok(toggles[0].classList.contains('codicon-case-sensitive'))
  assert.ok(toggles[1].classList.contains('codicon-whole-word'))
  assert.ok(toggles[2].classList.contains('codicon-regex'))
  assert.equal(toggles[0].getAttribute('role'), 'checkbox')
  assert.equal(toggles[0].getAttribute('aria-label'), 'Match Case')
  click(win, toggles[2])
  assert.ok(toggles[2].classList.contains('checked'))
  assert.equal(toggles[2].getAttribute('aria-checked'), 'true')
  assert.deepEqual({ ...optionsState }, { caseSensitive: false, wholeWord: false, regex: true })
  // keyboard toggle with Space
  toggles[0].focus()
  keydown(win, toggles[0], ' ')
  assert.ok(toggles[0].classList.contains('checked'))
  assert.deepEqual({ ...find.optionsState() }, { caseSensitive: true, wholeWord: false, regex: true })
  keydown(win, find.domNode, 'Escape')
  find.inputBox.input.focus()
  assert.equal(find.value, '')

  // Checkbox is a Toggle with monaco-checkbox + check glyph when checked.
  let checkState: boolean | null = null
  const checkbox = new P.Checkbox({
    doc,
    title: 'Show Remote Branches',
    isChecked: true,
    onChange: (checked: boolean) => (checkState = checked)
  })
  doc.body.appendChild(checkbox.domNode)
  assert.ok(checkbox.domNode.classList.contains('monaco-custom-toggle'))
  assert.ok(checkbox.domNode.classList.contains('monaco-checkbox'))
  assert.ok(checkbox.domNode.classList.contains('codicon-check'))
  assert.equal(checkbox.domNode.getAttribute('role'), 'checkbox')
  click(win, checkbox.domNode)
  assert.equal(checkbox.checked, false)
  assert.equal(checkState, false)
  assert.equal(checkbox.domNode.querySelector(':scope > .codicon-check') || checkbox.domNode.classList.contains('codicon-check'), false)
  checkbox.toggleByLabel()
  assert.equal(checkbox.checked, true)
  assert.equal(checkState, true)
  assert.ok(checkbox.domNode.classList.contains('codicon-check'))
  const disabled = new P.Toggle({ doc, icon: 'circle-filled', title: 'Disabled', isChecked: false, disabled: true })
  doc.body.appendChild(disabled.domNode)
  assert.ok(disabled.domNode.classList.contains('disabled'))
  assert.equal(disabled.domNode.getAttribute('aria-disabled'), 'true')
  click(win, disabled.domNode)
  assert.equal(disabled.checked, false)

  // IconLabel
  const labelHost = doc.createElement('div')
  doc.body.appendChild(labelHost)
  const iconLabel = new P.IconLabel(labelHost)
  iconLabel.setIcon('git-branch')
  iconLabel.setLabel('develop', 'origin/develop', { bold: true })
  assert.ok(iconLabel.element.querySelector('.monaco-icon-label-iconpath.codicon-git-branch'))
  assert.equal(iconLabel.element.querySelector('.label-name')?.textContent, 'develop')
  assert.equal(iconLabel.element.querySelector('.label-description')?.textContent, 'origin/develop')
  assert.ok(iconLabel.element.classList.contains('bold'))
})

test('RangeMap and VirtualList provide range mapping, absolute rows, focus and row recycling', () => {
  const { win, doc, UI } = loadWindow()
  const P = UI.primitives
  const map = new P.RangeMap()
  map.splice(0, 0, [{ size: 22 }, { size: 36 }, { size: 22 }])
  assert.equal(map.count, 3)
  assert.equal(map.size, 80)
  assert.equal(map.positionAt(0), 0)
  assert.equal(map.positionAt(1), 22)
  assert.equal(map.positionAt(2), 58)
  assert.equal(map.indexAt(21), 0)
  assert.equal(map.indexAt(22), 1)
  assert.equal(map.indexAt(58), 2)
  assert.equal(map.indexAfter(22), 2)
  assert.equal(map.positionAt(3), -1)

  const items = Array.from({ length: 20 }, (_, i) => ({ id: i, label: 'Item ' + i }))
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const clicked: number[] = []
  const list = new P.VirtualList(host, {
    role: 'tree',
    ariaLabel: 'Virtual list',
    rowRole: 'treeitem',
    rowHeight: 20,
    viewportHeight: 60,
    overscan: 0,
    renderRow: (row: HTMLElement, index: number, item: any) => {
      row.classList.add('custom-row')
      const text = doc.createElement('span')
      text.textContent = item.label
      row.appendChild(text)
    },
    onRowClick: (index: number) => clicked.push(index)
  })
  list.setItems(items)
  // viewport 60 => rows 0..2 visible plus row 3 at the edge, overscan 0 => 0..3 (4 rows)
  assert.deepEqual(Array.from(list.getRenderedIndexes()), [0, 1, 2, 3])
  assert.equal(list.stats.createdRows, 4)
  assert.ok(list.rowsContainer.style.height === '400px')
  const row0 = list.getRowElement(0)!
  assert.equal(row0.style.top, '0px')
  assert.equal(row0.style.height, '20px')
  assert.equal(row0.getAttribute('role'), 'treeitem')
  assert.ok(row0.classList.contains('monaco-list-row'))
  assert.ok(row0.classList.contains('custom-row'))
  assert.equal(row0.textContent, 'Item 0')
  click(win, row0)
  assert.deepEqual(clicked, [0])
  list.setSelection([2])
  list.setFocused(2)
  assert.ok(list.getRowElement(2)!.classList.contains('selected'))
  assert.ok(list.getRowElement(2)!.classList.contains('focused'))
  assert.equal(list.getRowElement(2)!.getAttribute('aria-selected'), 'true')

  // Scrolling recycles rows instead of creating new elements.
  list.scrollable.scrollTop = 200
  list.scrollable.dispatchEvent(new win.Event('scroll'))
  const rendered = list.getRenderedIndexes()
  assert.ok(rendered.length <= 4)
  assert.ok(rendered.includes(10))
  assert.ok(!rendered.includes(0))
  assert.ok(list.stats.recycledRows > 0, 'rows recycled from pool')
  assert.equal(list.stats.createdRows, 4, 'no new row elements after scrolling')
  assert.equal(list.getRowElement(10)!.style.top, '200px')
  list.scrollToIndex(19)
  assert.ok(list.getRenderedIndexes().includes(19))
  assert.equal(list.getRowElement(19)!.textContent, 'Item 19')
  list.updateHeight(19, 36)
  assert.equal(list.rowsContainer.style.height, '416px')
  list.dispose()
})

test('ScmView renders VSCode SCM templates for repo header, commit box, groups and file rows', () => {
  const { win, doc, UI } = loadWindow()
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const view = new UI.scm.ScmView(host, { state: commandSeparatorScmState(), paneHeader: true })
  const root = view.root
  assert.ok(root.classList.contains('scm-view'))
  assert.equal(root.querySelector('.scm-pane-header .title')?.textContent, 'Source Control')
  assert.equal(root.querySelectorAll('.monaco-list-row').length, view.rows.length)
  const provider = root.querySelector('.scm-provider')!
  assert.ok(provider.querySelector('.icon.codicon-repo'))
  assert.equal(provider.querySelector('.label-name')?.textContent, 'demo-repo')
  const actions = provider.querySelectorAll('.scm-provider > .actions .scm-status-bar-action')
  assert.equal(actions.length, 2)
  const branchText = actions[0].textContent!.replace(/\s+/g, ' ').trim()
  assert.equal(branchText, 'develop*')
  assert.ok(actions[0].querySelector('.codicon-git-branch-changes'))
  assert.ok(actions[1].querySelector('.codicon-sync'))
  assert.match(actions[1].textContent || '', /4↓ 0↑/)
  assert.equal(actions[1].querySelector('.action-label')?.getAttribute('aria-label'), 'Pull 4 commits from origin/develop')
  assert.equal(actions[1].querySelector('.action-label')?.getAttribute('aria-disabled'), null)
  const navLabels = (Array.from(provider.querySelectorAll('.scm-provider > .actions .action-label[aria-label]')) as Element[]).map((el) =>
    el.getAttribute('aria-label')
  )
  assert.ok(navLabels.includes('Refresh'))
  assert.ok(navLabels.includes('View Git Graph (git log)'))
  assert.ok(navLabels.includes('More Actions...'))
  assert.ok(provider.querySelector('.action-label.codicon-refresh'))
  assert.ok(provider.querySelector('.action-label.codicon-ellipsis'))

  const input = root.querySelector('textarea.scm-commit-textarea') as HTMLTextAreaElement
  assert.equal(input.placeholder, 'Message (Ctrl+Enter to commit on "develop")')
  assert.ok(root.querySelector('.scm-input .scm-editor .scm-editor-container'))
  assert.ok(root.querySelector('.scm-editor-toolbar .codicon-sparkle'))
  const primary = root.querySelector('.button-container .monaco-text-button') as HTMLElement
  assert.equal(primary.textContent!.trim(), 'Commit')
  assert.equal(primary.getAttribute('aria-label'), 'Commit Changes on "develop"')
  assert.equal(primary.getAttribute('aria-disabled'), 'false')
  assert.ok(root.querySelector('.button-container .monaco-dropdown-button'))
  assert.ok(root.querySelector('.button-container .codicon-check'))

  // Groups and tree rows
  const groups = (Array.from(root.querySelectorAll('.resource-group')) as Element[]).map((g) => ({
    name: g.querySelector('.name')?.textContent,
    count: g.querySelector('.count .monaco-count-badge')?.textContent
  }))
  assert.deepEqual(groups, [{ name: 'Changes', count: '2' }])
  assert.ok(root.querySelector('.resource.folder .codicon-folder-opened'))
  const folderNames = (Array.from(root.querySelectorAll('.resource.folder .label-name')) as Element[]).map((el) => el.textContent)
  assert.deepEqual(folderNames, ['nested', 'deep'])
  assert.equal(root.querySelectorAll('.resource.status-M').length, 1)
  assert.equal(root.querySelectorAll('.resource.status-U').length, 1)
  const badgeM = root.querySelector('.resource.status-M .monaco-decoration-badge-content')!
  assert.ok(badgeM.classList.contains('status-M'))
  assert.equal(badgeM.textContent, 'M')
  assert.equal(badgeM.title, 'Modified')
  const badgeU = root.querySelector('.resource.status-U .monaco-decoration-badge-content')!
  assert.ok(badgeU.classList.contains('status-U'))
  assert.equal(badgeU.textContent, 'U')
  assert.ok(root.querySelector('.resource.status-U .codicon-file'))
  // Inline hover actions (hidden by CSS until hover/focused)
  const resourceActionTitles = (Array.from(root.querySelectorAll('.resource .actions .action-label')) as Element[]).map((el) =>
    el.getAttribute('aria-label')
  )
  assert.ok(resourceActionTitles.includes('Discard Changes'))
  assert.ok(resourceActionTitles.includes('Stage Changes'))
  // Row click selects + opens handler
  view._handleRowClick(view.rows.findIndex((r: any) => r.type === 'file'), new win.MouseEvent('click'), view.rows.find((r: any) => r.type === 'file'))
  assert.equal(view._selectedKey, view.rows.find((r: any) => r.type === 'file')!.key)
  view.dispose()
})

test('ScmView action button precedence, sync busy/progress/success/error, refresh spin and commit flow', async () => {
  const { win, doc, UI } = loadWindow()
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const syncDeferred = deferred<any>()
  const refreshDeferred = deferred<any>()
  const commitDeferred = deferred<any>()
  const handlers = {
    onSync: () => syncDeferred.promise,
    onRefresh: () => refreshDeferred.promise,
    onCommit: () => commitDeferred.promise,
    onStatus: () => {}
  }
  const view = new UI.scm.ScmView(host, { state: commandSeparatorScmState(), paneHeader: false, handlers })
  const repo = view.getRepo('demo-repo')
  const root = view.root

  // Initial: 2 changes -> commit button enabled (suggestSmartCommit default true).
  assert.equal(view.computeActionButton(repo).kind, 'commit')
  assert.equal(view.computeActionButton(repo).enabled, true)

  // --- Refresh busy: spinning refresh icon, disabled while busy
  const refreshPromise = view.refresh('demo-repo')
  assert.equal(repo.refreshing, true)
  assert.ok(root.querySelector('.scm-provider .codicon-refresh.codicon-modifier-spin'), 'refresh spins while busy')
  const refreshLabel = root.querySelector('.scm-provider .action-label[aria-label="Refreshing..."]') as HTMLElement
  assert.ok(refreshLabel)
  assert.equal(refreshLabel.getAttribute('aria-disabled'), 'true')
  refreshDeferred.resolve({})
  await refreshPromise
  assert.equal(repo.refreshing, false)
  assert.equal(root.querySelector('.scm-provider .codicon-refresh.codicon-modifier-spin'), null)
  assert.ok(root.querySelector('.scm-provider .action-label.codicon-refresh'))

  // --- Sync busy: spinning sync icon + progress bar infinite + disabled sync action
  const syncPromise = view.sync('demo-repo')
  assert.equal(repo.syncing, true)
  const syncIcon = root.querySelector('.scm-provider .codicon-sync.codicon-modifier-spin')
  assert.ok(syncIcon, 'sync icon spins while syncing')
  const syncAction = root.querySelector('.scm-provider .scm-status-bar-action:nth-child(2) .action-label') as HTMLElement
  assert.ok(syncAction)
  assert.equal(syncAction.getAttribute('aria-disabled'), 'true')
  assert.equal(syncAction.getAttribute('aria-label'), 'Synchronizing Changes...')
  const progress = root.querySelector('.scm-progress-slot .monaco-progress-container')!
  assert.ok(progress.classList.contains('active'))
  assert.ok(progress.classList.contains('infinite'))
  // Sync requested while syncing is ignored
  await view.sync('demo-repo')
  assert.equal(repo.syncing, true)
  // Success patch: clears ahead/behind and sets success notice
  syncDeferred.resolve({
    branch: { ...repo.branch, ahead: 0, behind: 0 },
    notice: { type: 'success', text: 'Synchronized: pulled 4 commits with origin/develop' }
  })
  await syncPromise
  assert.equal(repo.syncing, false)
  assert.equal(root.querySelector('.scm-provider .codicon-modifier-spin'), null)
  assert.ok(!progress.classList.contains('active'))
  assert.equal(root.querySelector('.scm-provider .scm-status-bar-action:nth-child(2) .action-label')?.textContent?.replace(/\s+/g, ' ').trim(), '')
  const successBanner = root.querySelector('.scm-status-banner.success')!
  assert.ok(successBanner)
  assert.ok(successBanner.textContent!.includes('Synchronized: pulled 4 commits with origin/develop'))
  assert.ok(successBanner.querySelector('.codicon-pass'))

  // --- Sync error state: error banner with role=alert, spinner/progress cleared
  const errorDeferred = deferred<any>()
  handlers.onSync = () => errorDeferred.promise
  const errorPromise = view.sync('demo-repo')
  assert.ok(root.querySelector('.scm-provider .codicon-sync.codicon-modifier-spin'))
  errorDeferred.reject(new Error('Could not resolve host: github.com'))
  await errorPromise
  assert.equal(repo.syncing, false)
  assert.equal(root.querySelector('.scm-provider .codicon-modifier-spin'), null)
  assert.ok(!progress.classList.contains('active'))
  const errorBanner = root.querySelector('.scm-error-banner[role="alert"]')!
  assert.ok(errorBanner)
  assert.ok(errorBanner.textContent!.includes('Synchronization failed: Could not resolve host: github.com'))
  assert.ok(errorBanner.querySelector('.codicon-error'))

  // --- Commit validation + commit success switches action button to Sync Changes
  repo.message = ''
  handlers.onCommit = () => commitDeferred.promise
  await view.commit('demo-repo', 'smart')
  const validation = root.querySelector('.scm-editor-validation-container.validation-warning')!
  assert.ok(validation)
  assert.ok(validation.textContent!.includes('Please provide a commit message'))
  assert.ok(!repo.committing)
  // Typing clears validation row (textarea input event)
  repo.validation = null
  view.render()
  repo.message = 'feat: sync timeout'
  const textarea = root.querySelector('textarea.scm-commit-textarea') as HTMLTextAreaElement
  textarea.value = repo.message
  textarea.dispatchEvent(new win.Event('input', { bubbles: true }))
  const commitPromise = view.commit('demo-repo', 'smart')
  assert.equal(repo.committing, true)
  assert.equal(root.querySelector('.button-container .monaco-button')?.getAttribute('aria-disabled'), 'true')
  assert.equal(root.querySelector('.button-container .monaco-text-button')?.getAttribute('aria-label'), 'Committing Changes...')
  commitDeferred.resolve({
    staged: [],
    changes: [],
    untracked: [],
    message: '',
    notice: { type: 'success', text: 'Committed 2 changes on "develop"' }
  })
  await commitPromise
  assert.equal(repo.committing, false)
  assert.equal(repo.changes.length, 0)
  assert.equal(root.querySelector('.resource-group'), null)
  // With changes cleared and behind=4, ActionButton falls back to Sync Changes with short label.
  repo.branch = { ...repo.branch, ahead: 0, behind: 4 }
  view.render()
  const button = view.computeActionButton(repo)
  assert.equal(button.kind, 'sync')
  assert.equal(button.shortLabel, '$(sync) 4$(arrow-down)')
  assert.ok(root.querySelector('.button-container .monaco-text-button-with-short-label'))
  assert.equal(root.querySelector('.button-container .monaco-button-label-short')?.textContent?.replace(/\s+/g, ' ').trim(), '4')
  // Also test commit button precedence when no changes and no upstream -> Publish Branch.
  repo.changes = []
  repo.branch = { ...repo.branch, upstream: null, behind: 0, ahead: 0 }
  view.render()
  const publishButton = view.computeActionButton(repo)
  assert.equal(publishButton.kind, 'publish')
  assert.ok(publishButton.label.includes('Publish Branch'))
  // Clean repo with upstream & ahead -> sync button; clean with no changes stays disabled commit when up to date.
  repo.branch = { ...repo.branch, upstream: { remote: 'origin', name: 'develop' }, ahead: 1, behind: 0 }
  view.render()
  assert.equal(view.computeActionButton(repo).kind, 'sync')
  repo.branch = { ...repo.branch, ahead: 0, behind: 0 }
  view.render()
  const disabledCommit = view.computeActionButton(repo)
  assert.equal(disabledCommit.kind, 'commit')
  assert.equal(disabledCommit.enabled, false)
  assert.equal(root.querySelector('.button-container .monaco-text-button')?.getAttribute('aria-disabled'), 'true')
  view.dispose()
})

test('ScmView stage/unstage/discard updates groups and file rows; menus list groups/checked/submenu actions', () => {
  const { win, doc, UI } = loadWindow()
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const view = new UI.scm.ScmView(host, { state: commandSeparatorScmState(), paneHeader: true })
  const root = view.root
  const repo = view.getRepo('demo-repo')
  // stage the modified file -> staged group appears, the remaining untracked change stays in Changes
  view.stage('demo-repo', 'nested/a.txt', 'workingTree')
  assert.equal(repo.staged.length, 1)
  assert.equal(repo.staged[0].status, 'M')
  assert.equal(repo.changes.length, 1)
  assert.equal(repo.changes[0].path, 'nested/deep/b.txt')
  const groups = (Array.from(root.querySelectorAll('.resource-group > .name')) as Element[]).map((el) => el.textContent)
  assert.deepEqual(groups, ['Staged Changes', 'Changes'])
  assert.equal(root.querySelectorAll('.resource.status-M').length, 1)
  assert.equal(root.querySelectorAll('.resource.status-U').length, 1)
  // unstage restores it to Changes
  view.unstage('demo-repo', 'nested/a.txt')
  assert.equal(repo.staged.length, 0)
  assert.equal(repo.changes.length, 2)
  // staging an untracked file turns it into A
  view.stage('demo-repo', 'nested/deep/b.txt', 'workingTree')
  assert.equal(repo.staged[0].status, 'A')
  assert.equal(repo.changes.length, 1)
  view.unstageAll('demo-repo')
  assert.equal(repo.untracked.length, 1)
  assert.equal(repo.untracked[0].status, 'U')
  assert.equal(repo.changes.length, 1)
  // discard a folder in workingTree then the untracked group
  view.discard('demo-repo', 'nested', 'workingTree')
  view.discard('demo-repo', 'nested', 'untracked')
  assert.equal(repo.changes.length, 0)
  assert.equal(repo.untracked.length, 0)
  // Clean tree + branch behind upstream -> action button falls back to enabled Sync Changes.
  const cleanButton = view.computeActionButton(repo)
  assert.equal(cleanButton.kind, 'sync')
  assert.equal(cleanButton.enabled, true)

  // More menu: groups/order/checked/submenu/keybinding/disabled
  const moreLabel = root.querySelector('.scm-provider .action-label[aria-label="More Actions..."]') as HTMLElement
  click(win, moreLabel)
  const menu = doc.querySelector('.context-view.monaco-menu-container')!
  assert.ok(menu)
  const labels = Array.from(menu.querySelectorAll('.action-menu-item .action-label')).map((el) => el.textContent)
  const idxCommitAll = labels.indexOf('Commit All Changes')
  const idxCommitStaged = labels.indexOf('Commit Staged Changes')
  const idxDiscard = labels.indexOf('Discard All Changes')
  const idxFetch = labels.indexOf('Fetch')
  const idxSync = labels.indexOf('Synchronize Changes')
  const idxStash = labels.indexOf('Stash')
  const idxRemote = labels.indexOf('Show Remote Branches')
  const idxRefresh = labels.indexOf('Refresh')
  assert.ok(idxCommitAll >= 0 && idxCommitAll < idxCommitStaged && idxCommitStaged < idxDiscard && idxDiscard < idxFetch)
  assert.ok(idxFetch < idxSync && idxSync < idxStash && idxStash < idxRemote && idxRemote < idxRefresh)
  // no changes now -> commit/discard disabled; staged disabled; remote checked; stash has submenu indicator
  const rowOf = (label: string) =>
    Array.from(menu.querySelectorAll('.action-item')).find((li) => li.querySelector('.action-label')?.textContent === label) as HTMLElement
  assert.equal(rowOf('Commit All Changes').querySelector('.action-menu-item')?.getAttribute('aria-disabled'), 'true')
  assert.equal(rowOf('Commit Staged Changes').querySelector('.action-menu-item')?.getAttribute('aria-disabled'), 'true')
  assert.equal(rowOf('Show Remote Branches').querySelector('.action-menu-item')?.getAttribute('aria-checked'), 'true')
  assert.ok(rowOf('Show Remote Branches').querySelector('.action-menu-item.checked'))
  assert.ok(rowOf('Stash').querySelector('.action-menu-item.monaco-submenu-item'))
  assert.ok(rowOf('Stash').querySelector('.submenu-indicator'))
  assert.equal(rowOf('Commit All Changes').querySelector('.keybinding')?.textContent, 'Ctrl+Enter')
  assert.equal(rowOf('Refresh').querySelector('.keybinding')?.textContent, 'F5')
  // open Stash submenu; items include disabled Pop Latest Stash
  click(win, rowOf('Stash').querySelector('.action-menu-item')!)
  const sub = doc.querySelector('.context-view.monaco-menu-container.monaco-submenu')!
  assert.ok(sub)
  const subLabels = Array.from(sub.querySelectorAll('.action-menu-item .action-label')).map((el) => el.textContent)
  assert.deepEqual(subLabels, ['Stash All Changes', 'Stash Staged Changes', 'Pop Latest Stash'])
  assert.equal(sub.querySelectorAll('.action-label.separator').length, 1)
  // Clean tree + no stash: all three stash commands are disabled.
  assert.equal(sub.querySelectorAll('.action-menu-item.disabled').length, 3)
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  assert.equal(doc.querySelector('.context-view.monaco-menu-container'), null)

  // Container click toggles collapse, twistie toggles folder
  repo.changes = [{ path: 'nested/a.txt', status: 'M' }]
  view.render()
  const folderRow = view.rows.find((row: any) => row.type === 'folder')
  view._toggleCollapse(folderRow)
  assert.equal(view.rows.some((row: any) => row.type === 'file' && row.key.includes('a.txt')), false)
  view._toggleCollapse(view.rows.find((row: any) => row.type === 'folder'))
  assert.equal(view.rows.some((row: any) => row.type === 'file' && row.key.includes('a.txt')), true)
  view.dispose()
})

test('demo page builds gallery primitives, theme switcher, menus and query presets', async () => {
  const { win, doc, UI } = loadWindow()
  const demo = UI.demo.init({
    query: 'view=full&theme=light&menu=context',
    delays: { refresh: 10, sync: 15, commit: 10 }
  })
  const workbench = doc.querySelector('.monaco-workbench') as HTMLElement
  assert.ok(workbench)
  assert.ok(workbench.classList.contains('vs'))
  assert.equal(workbench.getAttribute('data-view'), 'full')
  assert.equal(workbench.getAttribute('data-theme-source'), 'vscode')
  assert.equal(doc.documentElement.style.getPropertyValue('--vscode-button-background'), '#0069CC')
  assert.equal((doc.querySelector('#demo-theme') as HTMLSelectElement | null)?.value, 'light')

  // SCM sidebar
  const scm = doc.querySelector('.scm-view')!
  assert.ok(scm)
  assert.equal(scm.querySelectorAll('.scm-provider').length, 2)
  assert.equal(scm.querySelectorAll('.scm-provider')[0].querySelector('.label-name')?.textContent, 'sample-repo')
  assert.equal(scm.querySelectorAll('.scm-provider')[1].querySelector('.label-name')?.textContent, 'sample-sdk')
  const textareas = scm.querySelectorAll('textarea.scm-commit-textarea')
  assert.equal((textareas[0] as HTMLTextAreaElement).placeholder, 'Message (Ctrl+Enter to commit on "develop")')
  assert.equal((textareas[1] as HTMLTextAreaElement).placeholder, 'Message (Ctrl+Enter to commit on "53389714")')
  assert.equal(scm.querySelector('.scm-provider .scm-status-bar-action .action-label')?.textContent?.replace(/\s+/g, ' ').trim(), 'develop*')
  // compressed folder chain and status decorations
  const folderLabels = Array.from(scm.querySelectorAll('.resource.folder .label-name')).map((el) => el.textContent)
  assert.ok(folderLabels.includes('unit-reg-inspection-recorder-output / nested'))
  assert.ok(folderLabels.includes('unit-cache-monitor-view-reg-inspection'))
  assert.ok(folderLabels.includes('real'))
  assert.ok(folderLabels.includes('replay'))
  assert.equal(scm.querySelectorAll('.resource.status-U').length, 3)
  assert.equal(scm.querySelectorAll('.resource.status-M').length, 4)
  assert.equal(scm.querySelectorAll('.resource.status-A').length, 1)

  // Gallery cards
  const gallery = doc.querySelector('#demo-gallery')!
  assert.ok(gallery.querySelectorAll('.demo-card').length >= 7)
  assert.ok(gallery.querySelector('.demo-swatches .demo-swatch'))
  assert.ok(gallery.querySelectorAll('.monaco-button').length >= 5)
  assert.ok(gallery.querySelector('.monaco-button-dropdown'))
  assert.ok(gallery.querySelector('.monaco-action-bar'))
  assert.ok(gallery.querySelector('.monaco-progress-container.active.infinite'))
  assert.ok(gallery.querySelector('.codicon-loading.codicon-modifier-spin'))
  assert.ok(gallery.querySelector('.monaco-inputbox'))
  assert.ok(gallery.querySelector('.monaco-findInput'))
  assert.equal(gallery.querySelectorAll('.monaco-findInput .monaco-custom-toggle').length, 3)
  assert.ok(gallery.querySelector('.monaco-custom-toggle.monaco-checkbox'))
  assert.ok(gallery.querySelector('.demo-icon-grid .codicon'))
  // 'menu=context' preset opened the gallery menu (scrolled into view first)
  const menu = doc.querySelector('.context-view.monaco-menu-container')!
  assert.ok(menu)
  const labels = Array.from(menu.querySelectorAll('.action-menu-item .action-label')).map((el) => el.textContent)
  assert.ok(labels.indexOf('New File...') < labels.indexOf('Copy Path'))
  assert.ok(labels.indexOf('Word Wrap') < labels.indexOf('More Actions') && labels.indexOf('More Actions') < labels.indexOf('Delete File'))
  assert.equal(menu.querySelector('.menu-header-title')?.textContent, 'View Options')
  assert.equal(menu.querySelectorAll('.action-menu-item.checked').length, 2) // Word Wrap + Auto Save
  const disabledLabels = (Array.from(menu.querySelectorAll('.action-menu-item.disabled .action-label')) as Element[]).map((el) => el.textContent)
  assert.ok(disabledLabels.includes('Save'))
  assert.ok(disabledLabels.includes('Delete File'))
  assert.ok(menu.querySelector('.keybinding'))
  assert.ok(menu.querySelector('.action-label.codicon-save'))
  assert.ok(menu.querySelector('.submenu-indicator'))
  // open the submenu attached to More Actions
  const moreItem = (Array.from(menu.querySelectorAll('.action-menu-item')) as Element[]).find(
    (item) => item.querySelector('.action-label')?.textContent === 'More Actions'
  )!
  click(win, moreItem)
  const submenu = doc.querySelector('.context-view.monaco-menu-container.monaco-submenu')!
  assert.ok(submenu)
  const subLabels = (Array.from(submenu.querySelectorAll('.action-menu-item .action-label')) as Element[]).map((el) => el.textContent)
  assert.deepEqual(subLabels, ['Command Palette...', 'Settings', 'Unavailable Action'])
  assert.equal(submenu.querySelectorAll('.action-label.separator').length, 1)
  assert.equal(submenu.querySelectorAll('.action-menu-item.disabled').length, 1)
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  assert.equal(doc.querySelector('.context-view.monaco-menu-container'), null)

  // Theme switch to dark and Orca bridge
  const themeSelect = doc.querySelector('#demo-theme') as HTMLSelectElement
  themeSelect.value = 'dark'
  themeSelect.dispatchEvent(new win.Event('change', { bubbles: true }))
  assert.ok(workbench.classList.contains('vs-dark'))
  assert.equal(doc.documentElement.style.getPropertyValue('--vscode-button-background'), '#297AA0')
  themeSelect.value = 'orca-light'
  themeSelect.dispatchEvent(new win.Event('change', { bubbles: true }))
  assert.ok(workbench.classList.contains('vs'))
  assert.equal(workbench.getAttribute('data-theme-source'), 'orca')
  assert.equal(doc.documentElement.style.getPropertyValue('--vscode-button-background'), 'var(--orca-primary, #0069CC)')
  assert.equal(doc.documentElement.style.getPropertyValue('--orca-primary'), '#171717')

  // FindInput toggles update state text
  const regexToggle = gallery.querySelectorAll('.monaco-findInput .monaco-custom-toggle')[2] as HTMLElement
  click(win, regexToggle)
  assert.ok(gallery.querySelector('.demo-find-state')!.textContent!.includes('regex=true'))

  // More menu opens from the repo header preset helper
  demo.openPresetMenu('more')
  const moreMenu = doc.querySelector('.context-view.monaco-menu-container')!
  assert.ok(moreMenu)
  assert.ok(moreMenu.textContent!.includes('View Git Graph (git log)'))
  doc.body.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true }))
  assert.equal(doc.querySelector('.context-view.monaco-menu-container'), null)

  // Refresh busy preset via view method with deferred handlers
  const refreshDeferred = deferred<any>()
  const original = demo.view.handlers.onRefresh
  demo.view.handlers.onRefresh = () => refreshDeferred.promise
  const rp = demo.view.refresh('sample-repo')
  assert.ok(doc.querySelector('.scm-provider .codicon-refresh.codicon-modifier-spin'))
  refreshDeferred.resolve({})
  await rp
  assert.equal(doc.querySelector('.scm-provider .codicon-refresh.codicon-modifier-spin'), null)
  demo.view.handlers.onRefresh = original

  // Sync success via demo handler (short delays)
  const sp = demo.view.sync('sample-repo')
  assert.ok(doc.querySelector('.scm-provider .codicon-sync.codicon-modifier-spin'))
  assert.ok(doc.querySelector('.monaco-progress-container.active.infinite'))
  await sp
  const success = doc.querySelector('.scm-status-banner.success')!
  assert.ok(success)
  assert.ok(success.textContent!.includes('Synchronized: pulled 4 commits with origin/develop'))
  assert.equal(demo.view.getRepo('sample-repo').branch.behind, 0)

  // Sync error via outcome select
  const outcome = doc.querySelector('#demo-sync-outcome') as HTMLSelectElement
  outcome.value = 'error'
  outcome.dispatchEvent(new win.Event('change', { bubbles: true }))
  await demo.view.sync('sample-repo')
  const errorBanner = doc.querySelector('.scm-error-banner[role="alert"]')!
  assert.ok(errorBanner)
  assert.ok(errorBanner.textContent!.includes('Could not resolve host: github.com'))

  // Ctrl+Enter in the commit input triggers commit flow (deferred)
  const textarea = doc.querySelector('textarea.scm-commit-textarea') as HTMLTextAreaElement
  textarea.value = 'feat: p1 primitives'
  textarea.dispatchEvent(new win.Event('input', { bubbles: true }))
  const commitDeferred = deferred<any>()
  const originalCommit = demo.view.handlers.onCommit
  demo.view.handlers.onCommit = () => commitDeferred.promise
  textarea.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
  assert.equal(demo.view.getRepo('sample-repo').committing, true)
  commitDeferred.resolve({ changes: [], staged: [], untracked: [], message: '', notice: { type: 'success', text: 'Committed 8 changes on "develop" (demo)' } })
  await waitFor(() => demo.view.getRepo('sample-repo').committing === false, 'commit finish')
  assert.equal(doc.querySelector('.scm-status-banner.success')?.textContent?.includes('Committed 8 changes'), true)
  demo.view.handlers.onCommit = originalCommit
  demo.destroy()
})

test('demo query presets capture busy/error/menu states deterministically', async () => {
  const { doc, UI } = loadWindow()
  const busy = UI.demo.init({ query: 'view=scm&theme=light&sync=busy', delays: { sync: 5000 } })
  assert.equal(busy.view.getRepo('sample-repo').syncing, true)
  assert.ok(doc.querySelector('.scm-provider .codicon-sync.codicon-modifier-spin'))
  assert.ok(doc.querySelector('.scm-progress-slot .monaco-progress-container.active.infinite'))
  assert.equal(doc.querySelector('.monaco-workbench')?.getAttribute('data-view'), 'scm')
  assert.ok(doc.querySelector('.monaco-workbench')?.classList.contains('vs'))
  busy.destroy()

  const error = UI.demo.init({ query: 'view=scm&sync=error', delays: { sync: 1 } })
  await waitFor(() => doc.querySelector('.scm-error-banner[role="alert"]'), 'error banner')
  assert.ok(doc.querySelector('.scm-error-banner[role="alert"]')!.textContent!.includes('Could not resolve host'))
  assert.equal(error.view.getRepo('sample-repo').syncing, false)
  error.destroy()

  const success = UI.demo.init({ query: 'view=full&theme=dark&sync=success', delays: { sync: 1 } })
  await waitFor(() => doc.querySelector('.scm-status-banner.success'), 'success banner')
  assert.ok(doc.querySelector('.scm-status-banner.success')!.textContent!.includes('Synchronized: pulled 4 commits'))
  assert.ok(doc.querySelector('.monaco-workbench')?.classList.contains('vs-dark'))
  success.destroy()
})
