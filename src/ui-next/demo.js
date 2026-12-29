/*---------------------------------------------------------------------------------------------
 *  P1 demo page for src/ui-next — VSCode UI primitives + Source Control baseline.
 *
 *  Demo-only data and layout. Primitives/SCM behavior live in primitives.js/scm.js and are
 *  ported from Microsoft VSCode 1.151.1 (MIT); see references/vscode-ui/SOURCE.md.
 *--------------------------------------------------------------------------------------------*/
(function (root) {
  'use strict'

  const UI = (root.UINext = root.UINext || {})
  const P = UI.primitives
  const S = UI.scm
  const T = UI.theme
  const icons = UI.icons

  if (!P || !S || !T) throw new Error('UINext scripts must load in order: icons.js, theme.js, primitives.js, scm.js, demo.js')

  const {
    create,
    clearNode,
    separator,
    showContextMenu,
    Button,
    ButtonWithDropdown,
    Toolbar,
    ProgressBar,
    InputBox,
    FindInput,
    Checkbox,
    Toggle,
    IconLabel
  } = P

  function parseQuery(search) {
    const out = {}
    const raw = String(search || '')
    const queryIndex = raw.indexOf('?')
    const source = queryIndex >= 0 ? raw.slice(queryIndex + 1) : raw
    for (const part of source.split('&')) {
      if (!part) continue
      const eq = part.indexOf('=')
      const key = decodeURIComponent(eq >= 0 ? part.slice(0, eq) : part)
      const value = decodeURIComponent(eq >= 0 ? part.slice(eq + 1) : '')
      out[key] = value
    }
    return out
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  function createDemoState() {
    return {
      repos: [
        {
          id: 'sample-repo',
          name: 'sample-repo',
          root: '~/workspace/sample-workspace/sample-repo',
          kind: 'repo',
          icon: 'repo',
          expanded: true,
          branch: {
            name: 'develop',
            commit: 'a1c4fa35892e98ba1533731f1347de30ee07d10c',
            upstream: { remote: 'origin', name: 'develop' },
            ahead: 0,
            behind: 4
          },
          branches: [
            { name: 'develop', current: true },
            { name: 'origin/develop', remote: true },
            { name: 'main' },
            { name: 'feature/session-scope' }
          ],
          remotes: [{ name: 'origin' }],
          showRemoteBranches: true,
          alwaysShowStaged: false,
          message: '',
          changes: [
            { path: 'unit-cache-monitor-view-reg-inspection/real/state.json', status: 'M' },
            { path: 'unit-cache-monitor-view-reg-inspection/replay/session.json', status: 'M' },
            { path: 'unit-reg-inspection-recorder-output/nested/imageCog.csv', status: 'U' },
            { path: 'unit-reg-inspection-recorder-output/nested/ID--20261208_103047610.png', status: 'U' },
            { path: 'unit-reg-inspection-recorder-output/nested/ID--20261208_10311011.png', status: 'U' },
            { path: 'src/business/common/chart/cursor_section_manager.cpp', status: 'M' },
            { path: 'src/business/common/chart/overlay_renderer.cpp', status: 'M' },
            { path: 'docs/acceptance-report.md', status: 'A' }
          ],
          staged: [],
          untracked: [],
          merge: [],
          collapsedGroups: {},
          collapsedFolders: {},
          stashCount: 0
        },
        {
          id: 'sample-sdk',
          name: 'sample-sdk',
          root: '~/workspace/sample-workspace/sample-repo/sample-sdk',
          kind: 'repo',
          icon: 'repo',
          expanded: true,
          branch: {
            name: '',
            commit: '53389714f0e3a58f6c4d1d2e4b3a9f8c7e6d5c4b',
            upstream: null,
            ahead: 0,
            behind: 0
          },
          branches: [{ name: '53389714', current: true, detached: true }],
          remotes: [],
          showRemoteBranches: false,
          alwaysShowStaged: false,
          message: '',
          changes: [],
          staged: [],
          untracked: [],
          merge: [],
          collapsedGroups: {},
          collapsedFolders: {},
          stashCount: 0
        }
      ]
    }
  }

  const SWATCHES = [
    ['--vscode-sideBar-background', 'sideBar.background'],
    ['--vscode-editor-background', 'editor.background'],
    ['--vscode-foreground', 'foreground'],
    ['--vscode-descriptionForeground', 'descriptionForeground'],
    ['--vscode-button-background', 'button.background'],
    ['--vscode-button-foreground', 'button.foreground'],
    ['--vscode-button-secondaryBackground', 'button.secondaryBackground'],
    ['--vscode-input-background', 'input.background'],
    ['--vscode-input-border', 'input.border'],
    ['--vscode-list-hoverBackground', 'list.hoverBackground'],
    ['--vscode-list-activeSelectionBackground', 'list.activeSelectionBackground'],
    ['--vscode-menu-background', 'menu.background'],
    ['--vscode-menu-border', 'menu.border'],
    ['--vscode-badge-background', 'badge.background'],
    ['--vscode-progressBar-background', 'progressBar.background'],
    ['--vscode-focusBorder', 'focusBorder'],
    ['--vscode-gitDecoration-addedResourceForeground', 'gitDecoration.added'],
    ['--vscode-gitDecoration-modifiedResourceForeground', 'gitDecoration.modified'],
    ['--vscode-gitDecoration-deletedResourceForeground', 'gitDecoration.deleted'],
    ['--vscode-gitDecoration-untrackedResourceForeground', 'gitDecoration.untracked'],
    ['--vscode-gitDecoration-ignoredResourceForeground', 'gitDecoration.ignored'],
    ['--vscode-gitDecoration-conflictingResourceForeground', 'gitDecoration.conflicting']
  ]

  const DEMO_ICONS = [
    'git-branch',
    'git-branch-changes',
    'git-branch-staged-changes',
    'sync',
    'refresh',
    'cloud-upload',
    'cloud-download',
    'git-fetch',
    'ellipsis',
    'check',
    'discard',
    'add',
    'remove',
    'sparkle',
    'graph',
    'repo',
    'worktree',
    'file',
    'file-code',
    'file-media',
    'folder',
    'folder-opened',
    'loading',
    'warning',
    'error',
    'pass',
    'info',
    'search',
    'archive',
    'output'
  ]

  function section(doc, title, description) {
    const card = create(doc, 'section', 'demo-card')
    const h = create(doc, 'h2')
    h.textContent = title
    card.appendChild(h)
    if (description) {
      const p = create(doc, 'p', 'demo-desc')
      p.textContent = description
      card.appendChild(p)
    }
    return card
  }

  function demoRow(doc, className) {
    return create(doc, 'div', 'demo-row' + (className ? ' ' + className : ''))
  }

  function createDemo(options) {
    const opts = options || {}
    const base = Object.assign({}, root.__UINEXT_DEMO_OPTIONS__ || {}, opts)
    const doc = base.document || root.document
    const win = doc.defaultView || root
    const mount = base.mount || doc.getElementById('app') || doc.body
    const search =
      base.query != null
        ? base.query
        : root.__UINEXT_QUERY__ != null
          ? root.__UINEXT_QUERY__
          : (win.location && win.location.search) || ''
    const query = parseQuery(search)
    const preset = Object.assign({}, query, base.presets || {})
    const delays = Object.assign({ refresh: 900, sync: 1400, commit: 650, generate: 350 }, base.delays || {})
    const flags = { syncShouldFail: preset.sync === 'error' || preset.syncOutcome === 'error', syncNever: false, refreshNever: false }
    let statusText = 'Ready'

    clearNode(mount)

    const workbench = create(doc, 'div', 'monaco-workbench windows vs')
    workbench.id = 'workbench'
    mount.appendChild(workbench)

    // ---------- demo topbar ----------
    const topbar = create(doc, 'header', 'demo-topbar')
    const brand = create(doc, 'div', 'demo-brand')
    const brandIcon = create(doc, 'span', 'codicon codicon-beaker demo-brand-icon')
    brandIcon.setAttribute('aria-hidden', 'true')
    brand.appendChild(brandIcon)
    const brandText = create(doc, 'div', 'demo-brand-text')
    const h1 = create(doc, 'h1')
    h1.textContent = 'VSCode UI Primitives'
    const sub = create(doc, 'span', 'demo-sub')
    sub.textContent = 'Orca hybrid UI rebuild · P1 foundation (ported from VSCode 1.151.1)'
    brandText.appendChild(h1)
    brandText.appendChild(sub)
    brand.appendChild(brandText)
    topbar.appendChild(brand)

    const tools = create(doc, 'div', 'demo-toolbar')
    const themeLabel = create(doc, 'label', 'demo-field')
    const themeLabelText = create(doc, 'span')
    themeLabelText.textContent = 'Theme'
    const themeSelect = create(doc, 'select')
    themeSelect.id = 'demo-theme'
    themeSelect.setAttribute('aria-label', 'Theme')
    for (const [value, label] of [
      ['light', 'Light 2026 (VSCode 1.151.1)'],
      ['dark', 'Dark 2026 (VSCode 1.151.1)'],
      ['orca-light', 'Orca bridge · light'],
      ['orca-dark', 'Orca bridge · dark']
    ]) {
      const option = create(doc, 'option', null, { value })
      option.textContent = label
      themeSelect.appendChild(option)
    }
    themeLabel.appendChild(themeLabelText)
    themeLabel.appendChild(themeSelect)
    tools.appendChild(themeLabel)

    const outcomeLabel = create(doc, 'label', 'demo-field')
    const outcomeLabelText = create(doc, 'span')
    outcomeLabelText.textContent = 'Sync outcome'
    const outcomeSelect = create(doc, 'select')
    outcomeSelect.id = 'demo-sync-outcome'
    outcomeSelect.setAttribute('aria-label', 'Sync outcome')
    for (const [value, label] of [
      ['success', 'Success'],
      ['error', 'Error']
    ]) {
      const option = create(doc, 'option', null, { value })
      option.textContent = label
      outcomeSelect.appendChild(option)
    }
    outcomeLabel.appendChild(outcomeLabelText)
    outcomeLabel.appendChild(outcomeSelect)
    tools.appendChild(outcomeLabel)

    const statusEl = create(doc, 'span', 'demo-status')
    statusEl.id = 'demo-status'
    statusEl.setAttribute('role', 'status')
    statusEl.textContent = 'Ready'
    tools.appendChild(statusEl)
    topbar.appendChild(tools)
    workbench.appendChild(topbar)

    // ---------- layout ----------
    const layout = create(doc, 'div', 'demo-layout')
    const sidebar = create(doc, 'section', 'demo-sidebar')
    sidebar.setAttribute('aria-label', 'Source Control demo')
    const scmHost = create(doc, 'div', 'demo-scm-host')
    scmHost.id = 'scm-host'
    sidebar.appendChild(scmHost)
    const gallery = create(doc, 'section', 'demo-gallery')
    gallery.id = 'demo-gallery'
    gallery.setAttribute('aria-label', 'Primitives gallery')
    layout.appendChild(sidebar)
    layout.appendChild(gallery)
    workbench.appendChild(layout)

    function setStatus(text) {
      statusText = text == null ? '' : String(text)
      statusEl.textContent = statusText || 'Ready'
    }

    // ---------- SCM view ----------
    const state = base.state || createDemoState()
    const handlers = {
      onStatus: (text) => setStatus(text),
      onSelect: (row) => {
        if (row && row.type === 'file') setStatus('Selected ' + row.node.path)
      },
      onOpenFile: (repo, item) => setStatus('Open diff: ' + ((item && item.path) || item) + ' (demo)'),
      onViewGitGraph: () => setStatus('View Git Graph (git log) — Git Graph UI arrives in P3'),
      onGenerateMessage: (repo) => {
        const paths = []
        for (const item of [...(repo.staged || []), ...(repo.changes || []), ...(repo.untracked || [])]) paths.push(item.path)
        const first = paths[0] || 'files'
        return `chore: update ${first}`
      },
      onRefresh: (repo) => {
        if (flags.refreshNever) return new Promise(() => {})
        return wait(delays.refresh).then(() => ({}))
      },
      onSync: (repo) => {
        if (flags.syncNever) return new Promise(() => {})
        return wait(delays.sync).then(() => {
          if (flags.syncShouldFail) {
            throw new Error("fatal: unable to access 'origin': Could not resolve host: github.com")
          }
          const branch = repo.branch || {}
          const behind = branch.behind || 0
          const ahead = branch.ahead || 0
          const parts = []
          if (behind) parts.push(`pulled ${behind} commit${behind === 1 ? '' : 's'}`)
          if (ahead) parts.push(`pushed ${ahead} commit${ahead === 1 ? '' : 's'}`)
          const summary = parts.length ? parts.join(', ') : 'already up to date'
          const upstream = branch.upstream ? ` with ${branch.upstream.remote}/${branch.upstream.name}` : ''
          return {
            branch: Object.assign({}, branch, { ahead: 0, behind: 0 }),
            notice: { type: 'success', text: `Synchronized: ${summary}${upstream}` }
          }
        })
      },
      onCommit: (repo, mode) => {
        return wait(delays.commit).then(() => {
          const count =
            mode === 'staged'
              ? (repo.staged || []).length
              : (repo.staged || []).length + (repo.changes || []).length + (repo.untracked || []).length
          const branchName = (repo.branch && repo.branch.name) || 'HEAD'
          return {
            staged: [],
            changes: [],
            untracked: [],
            message: '',
            notice: {
              type: 'success',
              text: `Committed ${count} change${count === 1 ? '' : 's'} on "${branchName}" (demo)`
            }
          }
        })
      }
    }

    const view = new S.ScmView(scmHost, {
      state,
      paneHeader: true,
      handlers,
      menuContainer: workbench
    })

    // ---------- theme ----------
    function readComputedVar(el, name) {
      try {
        return String(win.getComputedStyle(el).getPropertyValue(name) || '').trim()
      } catch (_) {
        return ''
      }
    }

    function hostProvidesOrcaTokens() {
      return !!(readComputedVar(doc.documentElement, '--orca-background') || readComputedVar(doc.body, '--orca-background'))
    }

    function hostOrcaScheme() {
      const bg = readComputedVar(doc.documentElement, '--orca-background') || readComputedVar(doc.body, '--orca-background')
      let r, g, b
      let hex = /^#([0-9a-f]{6})/i.exec(bg)
      if (hex) {
        r = parseInt(hex[1].slice(0, 2), 16)
        g = parseInt(hex[1].slice(2, 4), 16)
        b = parseInt(hex[1].slice(4, 6), 16)
      } else {
        const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(bg)
        if (!rgb) return 'light'
        r = Number(rgb[1])
        g = Number(rgb[2])
        b = Number(rgb[3])
      }
      const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
      return luminance < 0.5 ? 'dark' : 'light'
    }

    let currentThemeMode = 'light'
    function setTheme(mode) {
      if (!T.MODES.includes(mode)) mode = 'light'
      T.clearOrcaSimTokens(doc.documentElement)
      const hostOrca = hostProvidesOrcaTokens()
      // When the Orca frame exposes --orca-* tokens, follow the host's light/dark background
      // instead of the demo query so semantic gitDecoration fallbacks match the host theme.
      if (hostOrca && String(mode).startsWith('orca-')) mode = 'orca-' + hostOrcaScheme()
      const resolved = T.applyTheme(mode, {
        document: doc,
        workbench,
        root: doc.documentElement,
        simulateOrca: !hostOrca
      })
      currentThemeMode = resolved.mode
      if (doc.documentElement.style) doc.documentElement.style.colorScheme = resolved.scheme
      workbench.dataset.themeSource = resolved.source
      workbench.dataset.hostOrca = hostOrca ? 'true' : 'false'
      if (themeSelect.value !== resolved.mode) themeSelect.value = resolved.mode
      return resolved
    }

    // ---------- primitives gallery ----------
    buildGallery(gallery, {
      doc,
      workbench,
      setStatus,
      getStatus: () => statusText,
      state,
      view
    })

    // ---------- controls ----------
    themeSelect.value = T.MODES.includes(preset.theme) ? preset.theme : 'light'
    themeSelect.addEventListener('change', () => setTheme(themeSelect.value))
    outcomeSelect.value = flags.syncShouldFail ? 'error' : 'success'
    outcomeSelect.addEventListener('change', () => {
      flags.syncShouldFail = outcomeSelect.value === 'error'
      setStatus('Next sync outcome: ' + outcomeSelect.value)
    })

    const viewMode = preset.view === 'scm' ? 'scm' : 'full'
    workbench.dataset.view = viewMode
    setTheme(themeSelect.value)

    // ---------- query presets for screenshots/tests ----------
    function openPresetMenu(kind) {
      const rootEl = view.root
      if (kind === 'more') {
        const label = rootEl.querySelector('.scm-provider .actions .action-label[aria-label="More Actions..."]')
        if (label) label.click()
      } else if (kind === 'commit') {
        const chevron = rootEl.querySelector('.button-container .monaco-dropdown-button')
        if (chevron) chevron.click()
      } else if (kind === 'branch') {
        const label = rootEl.querySelector('.scm-provider .actions .scm-status-bar-action .action-label')
        if (label) label.click()
      } else if (kind === 'context') {
        const button = gallery.querySelector('#gallery-menu-btn')
        if (button) {
          try {
            button.scrollIntoView({ block: 'center' })
          } catch (_) {
            /* jsdom */
          }
          button.click()
        }
      } else if (kind === 'file') {
        const row = rootEl.querySelector('.resource.status-U')
        if (row) {
          let target = row
          while (target && !target.classList.contains('monaco-list-row')) target = target.parentElement
          if (target) {
            const rect = target.getBoundingClientRect()
            const ev = new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 120, clientY: rect.top + 10 })
            row.dispatchEvent(ev)
          }
        }
      }
    }

    if (preset.sync === 'busy') {
      flags.syncNever = true
      view.sync('sample-repo')
    } else if (preset.sync === 'error') {
      flags.syncShouldFail = true
      outcomeSelect.value = 'error'
      view.sync('sample-repo')
    } else if (preset.sync === 'success' || preset.sync === 'auto') {
      flags.syncShouldFail = false
      outcomeSelect.value = 'success'
      view.sync('sample-repo')
    }
    if (preset.refresh === 'busy') {
      flags.refreshNever = true
      view.refresh('sample-repo')
    }
    if (preset.menu) {
      openPresetMenu(preset.menu)
    }

    const instance = {
      document: doc,
      window: win,
      workbench,
      topbar,
      sidebar,
      gallery,
      scmHost,
      state,
      view,
      flags,
      delays,
      setStatus,
      getStatus: () => statusText,
      setTheme,
      getTheme: () => currentThemeMode,
      openPresetMenu,
      destroy() {
        view.dispose()
        workbench.remove()
      }
    }
    return instance
  }

  function buildGallery(gallery, ctx) {
    const doc = ctx.doc
    const setStatus = ctx.setStatus
    const menuContainer = ctx.workbench

    // 1) Theme bridge tokens
    const themeCard = section(
      doc,
      'Theme bridge · --vscode-* → --orca-*',
      'VSCode 1.151.1 Light/Dark 2026 palette is the fallback; --vscode-* variables can bridge to Orca --orca-* tokens via var() when the host provides them.'
    )
    const swatches = create(doc, 'div', 'demo-swatches')
    for (const [token, label] of SWATCHES) {
      const swatch = create(doc, 'div', 'demo-swatch')
      const chip = create(doc, 'span', 'demo-swatch-chip')
      chip.style.backgroundColor = 'var(' + token + ')'
      const meta = create(doc, 'span', 'demo-swatch-meta')
      meta.textContent = label
      const varName = create(doc, 'code', 'demo-swatch-var')
      varName.textContent = token
      swatch.appendChild(chip)
      swatch.appendChild(meta)
      swatch.appendChild(varName)
      swatches.appendChild(swatch)
    }
    themeCard.appendChild(swatches)
    const bridgeList = create(doc, 'div', 'demo-bridge-list')
    for (const line of [
      '--vscode-foreground ← var(--orca-foreground, #202020 / #bfbfbf)',
      '--vscode-sideBar-background ← var(--orca-background, …)',
      '--vscode-button-background ← var(--orca-primary, …)',
      '--vscode-list-hoverBackground ← var(--orca-accent, …)',
      '--vscode-menu-background ← var(--orca-popover, var(--orca-card, …))',
      '--vscode-input-border ← var(--orca-input, var(--orca-border, …))',
      '--vscode-focusBorder ← var(--orca-ring, var(--orca-primary, …))',
      '--vscode-gitDecoration-* → fixed semantic VSCode palette (no Orca equivalent)'
    ]) {
      const lineEl = create(doc, 'code', 'demo-bridge-line')
      lineEl.textContent = line
      bridgeList.appendChild(lineEl)
    }
    themeCard.appendChild(bridgeList)
    gallery.appendChild(themeCard)

    // 2) Buttons
    const buttonCard = section(
      doc,
      'Buttons · primary / secondary / split',
      'Ported from button.ts + button.css (.monaco-button, .monaco-text-button, .monaco-button-dropdown, .monaco-dropdown-button).'
    )
    const buttonRow = demoRow(doc)
    const btnWrap = create(doc, 'div', 'demo-btn-wrap')
    new Button(btnWrap, {
      label: '$(check) Commit',
      title: 'Commit Changes on "develop"',
      onClick: () => setStatus('Primary button clicked')
    })
    buttonRow.appendChild(btnWrap)
    const btnWrap2 = create(doc, 'div', 'demo-btn-wrap')
    new Button(btnWrap2, {
      label: 'Cancel',
      secondary: true,
      onClick: () => setStatus('Secondary button clicked')
    })
    buttonRow.appendChild(btnWrap2)
    const btnWrap3 = create(doc, 'div', 'demo-btn-wrap demo-btn-small')
    new Button(btnWrap3, {
      label: 'Small',
      secondary: true,
      small: true,
      onClick: () => setStatus('Small button clicked')
    })
    buttonRow.appendChild(btnWrap3)
    const btnWrap4 = create(doc, 'div', 'demo-btn-wrap')
    new Button(btnWrap4, { label: 'Disabled', disabled: true })
    buttonRow.appendChild(btnWrap4)
    const btnWrap5 = create(doc, 'div', 'demo-btn-wrap demo-btn-wide')
    new ButtonWithDropdown(btnWrap5, {
      label: '$(check) Commit',
      title: 'Commit Changes on "develop"',
      dropdownTitle: 'More Commit Actions...',
      addPrimaryActionToDropdown: false,
      menuContainer,
      actions: [
        { id: 'demo.commit', label: 'Commit', group: '1_commit@1', icon: 'check', run: () => setStatus('Split button: Commit') },
        { id: 'demo.commitAmend', label: 'Commit (Amend)', group: '1_commit@2', icon: 'check', run: () => setStatus('Split button: Commit (Amend)') },
        { id: 'demo.commitPush', label: 'Commit & Push', group: '2_post@1', icon: 'arrow-up', run: () => setStatus('Split button: Commit & Push') },
        { id: 'demo.commitSync', label: 'Commit & Sync', group: '2_post@2', icon: 'sync', run: () => setStatus('Split button: Commit & Sync') }
      ],
      onClick: () => setStatus('Split button primary clicked')
    })
    buttonRow.appendChild(btnWrap5)
    buttonCard.appendChild(buttonRow)
    gallery.appendChild(buttonCard)

    // 3) Action bar / toolbar
    const actionCard = section(
      doc,
      'Action bar / toolbar · icon buttons + split menu',
      'Ported from actionbar.ts, actionViewItems.ts, toolbar.ts and style.css hover rules; icon actions use codicon classes and spin modifiers.'
    )
    const actionRow = demoRow(doc)
    const actionHost = create(doc, 'div', 'demo-actionbar-host')
    actionRow.appendChild(actionHost)
    const actionToolbar = new Toolbar(actionHost, { orientation: 'horizontal', ariaLabel: 'Demo actions', menuContainer })
    const toggled = { checked: true }
    actionToolbar.setActions([
      {
        id: 'demo.branch',
        statusBarAction: true,
        label: '$(git-branch-changes) develop*',
        tooltip: 'develop*, Checkout Branch/Tag...',
        run: () => setStatus('Branch action clicked')
      },
      { id: 'demo.sync', icon: 'sync', tooltip: 'Synchronize Changes', run: () => setStatus('Sync action clicked') },
      { id: 'demo.refresh', icon: 'refresh~spin', tooltip: 'Refresh (busy spin)', run: () => setStatus('Refresh action clicked') },
      {
        id: 'demo.more',
        icon: 'ellipsis',
        tooltip: 'More Actions...',
        menu: () => [
          { id: 'm.save', label: 'Save', group: '1_file@1', icon: 'save', keybinding: 'Ctrl+S', run: () => setStatus('Menu: Save') },
          { id: 'm.toggle', label: 'Show Minimap', group: '2_view@1', checked: toggled.checked, run: () => { toggled.checked = !toggled.checked; setStatus('Menu: Show Minimap ' + (toggled.checked ? 'on' : 'off')) } },
          {
            id: 'm.submenu',
            label: 'More Actions',
            group: '3_more@1',
            icon: 'ellipsis',
            actions: [
              { id: 'm.sub.settings', label: 'Settings', icon: 'settings-gear', run: () => setStatus('Submenu: Settings') },
              { id: 'm.sub.disabled', label: 'Unavailable', enabled: false, run: () => {} }
            ]
          }
        ]
      }
    ])
    actionCard.appendChild(actionRow)
    gallery.appendChild(actionCard)

    // 4) Progress bar + loading indicator
    const progressCard = section(
      doc,
      'Progress bar / loading indicator',
      'Ported from progressbar.ts/.css (.monaco-progress-container, .active/.infinite/.discrete/.done) and codicon spin modifiers.'
    )
    const progressRow = demoRow(doc, 'demo-progress-row')
    const infWrap = create(doc, 'div', 'demo-progress-item')
    const infLabel = create(doc, 'span', 'demo-label')
    infLabel.textContent = 'Infinite (sync progress)'
    const infHost = create(doc, 'div', 'demo-progress-host')
    const infBar = new ProgressBar(infHost, { ariaLabel: 'Infinite progress demo' })
    infBar.show()
    infBar.infinite()
    infWrap.appendChild(infLabel)
    infWrap.appendChild(infHost)
    progressRow.appendChild(infWrap)

    const decWrap = create(doc, 'div', 'demo-progress-item')
    const decLabel = create(doc, 'span', 'demo-label')
    decLabel.textContent = 'Discrete'
    const decHost = create(doc, 'div', 'demo-progress-host')
    const decBar = new ProgressBar(decHost, { ariaLabel: 'Discrete progress demo' })
    decBar.show()
    decBar.total(4)
    decBar.setWorked(1)
    let decStep = 1
    const decMeta = create(doc, 'span', 'demo-progress-meta')
    decMeta.textContent = '1 / 4'
    const stepWrap = create(doc, 'div', 'demo-btn-small')
    new Button(stepWrap, {
      label: 'Advance',
      secondary: true,
      small: true,
      onClick: () => {
        decStep = decStep >= 4 ? 1 : decStep + 1
        decBar.setWorked(decStep)
        decMeta.textContent = decStep + ' / 4'
        if (decStep === 4) decBar.done()
      }
    })
    decWrap.appendChild(decLabel)
    decWrap.appendChild(decHost)
    const decFooter = create(doc, 'div', 'demo-progress-footer')
    decFooter.appendChild(decMeta)
    decFooter.appendChild(stepWrap)
    decWrap.appendChild(decFooter)
    progressRow.appendChild(decWrap)

    const loadingWrap = create(doc, 'div', 'demo-progress-item')
    const loadingLabel = create(doc, 'span', 'demo-label')
    loadingLabel.textContent = 'Loading indicator'
    const loadingRow = create(doc, 'div', 'demo-loading')
    const loadingIcon = icons.createIcon('loading', 'spin', doc)
    loadingRow.appendChild(loadingIcon)
    const loadingText = create(doc, 'span')
    loadingText.textContent = 'codicon-loading codicon-modifier-spin'
    loadingRow.appendChild(loadingText)
    loadingWrap.appendChild(loadingLabel)
    loadingWrap.appendChild(loadingRow)
    progressRow.appendChild(loadingWrap)
    progressCard.appendChild(progressRow)
    gallery.appendChild(progressCard)

    // 5) Menu / context menu
    const menuCard = section(
      doc,
      'Menu / context menu · groups, order, enabled, checked, icon, keybinding, submenu',
      'Ported from menu.ts (DOM + getMenuWidgetCSS), contextview.css, cleanMenuActions and defaultStyles.ts. Hover an item, use arrow keys / Enter / Escape, or open a submenu.'
    )
    const menuRow = demoRow(doc)
    const menuBtnWrap = create(doc, 'div', 'demo-btn-wrap')
    const menuState = { wrap: true, minimap: false, autoSave: true }
    const menuButton = new Button(menuBtnWrap, {
      label: 'Open context menu',
      secondary: true,
      onClick: (event) => {
        const anchor = (event && event.currentTarget) || menuButton.element
        openGalleryMenu(anchor)
      }
    })
    menuButton.element.id = 'gallery-menu-btn'
    menuRow.appendChild(menuBtnWrap)
    function buildGalleryMenuItems() {
      return [
        { id: 'file.new', label: 'New File...', group: '1_file@1', icon: 'new-file', run: () => setStatus('Menu: New File...') },
        { id: 'file.open', label: 'Open...', group: '1_file@2', icon: 'folder-opened', keybinding: 'Ctrl+O', run: () => setStatus('Menu: Open...') },
        { id: 'file.save', label: 'Save', group: '1_file@3', icon: 'save', keybinding: 'Ctrl+S', enabled: false, run: () => {} },
        { id: 'edit.copy', label: 'Copy Path', group: '2_edit@1', icon: 'copy', keybinding: 'Ctrl+C', run: () => setStatus('Menu: Copy Path') },
        { id: 'edit.rename', label: 'Rename...', group: '2_edit@2', icon: 'edit', keybinding: 'F2', run: () => setStatus('Menu: Rename...') },
        { id: 'view.wrap', label: 'Word Wrap', group: '3_view@1', checked: menuState.wrap, run: () => { menuState.wrap = !menuState.wrap; setStatus('Menu: Word Wrap ' + (menuState.wrap ? 'on' : 'off')) } },
        { id: 'view.minimap', label: 'Show Minimap', group: '3_view@2', checked: menuState.minimap, run: () => { menuState.minimap = !menuState.minimap; setStatus('Menu: Show Minimap ' + (menuState.minimap ? 'on' : 'off')) } },
        { id: 'view.autoSave', label: 'Auto Save', group: '3_view@3', checked: menuState.autoSave, run: () => { menuState.autoSave = !menuState.autoSave; setStatus('Menu: Auto Save ' + (menuState.autoSave ? 'on' : 'off')) } },
        {
          id: 'more.submenu',
          label: 'More Actions',
          group: '4_more@1',
          icon: 'ellipsis',
          actions: [
            { id: 'more.commands', label: 'Command Palette...', icon: 'search', keybinding: 'Ctrl+Shift+P', run: () => setStatus('Submenu: Command Palette...') },
            { id: 'more.settings', label: 'Settings', icon: 'settings-gear', keybinding: 'Ctrl+,', run: () => setStatus('Submenu: Settings') },
            separator(),
            { id: 'more.disabled', label: 'Unavailable Action', enabled: false, run: () => {} }
          ]
        },
        { id: 'danger.delete', label: 'Delete File', group: '5_danger@1', icon: 'trash', enabled: false, danger: true, run: () => {} }
      ]
    }
    function openGalleryMenu(anchor) {
      if (!anchor) return null
      return showContextMenu({
        anchor,
        items: buildGalleryMenuItems(),
        container: menuContainer,
        ariaLabel: 'Editor context menu',
        groupTitles: { '3_view': 'View Options' },
        onAction: (item, ev) => {
          if (typeof item.run === 'function') item.run(item, ev)
        }
      })
    }
    menuRow.appendChild(menuBtnWrap)
    menuCard.appendChild(menuRow)
    gallery.appendChild(menuCard)

    // 6) Inputs / find / toggle
    const inputCard = section(
      doc,
      'Input box / find input / checkbox toggle',
      'Ported from inputBox.ts/.css, findInput.ts/.css, findInputToggles.ts and toggle.ts/.css.'
    )
    const inputRow = demoRow(doc, 'demo-inputs-row')
    const inputCol = create(doc, 'div', 'demo-input-col')
    const inputLabel = create(doc, 'span', 'demo-label')
    inputLabel.textContent = 'InputBox'
    const inputHost = create(doc, 'div', 'demo-input-host')
    const inputBox = new InputBox(inputHost, {
      placeholder: 'Search commits...',
      ariaLabel: 'Search commits',
      onInput: (value) => setStatus('Input: ' + value)
    })
    inputCol.appendChild(inputLabel)
    inputCol.appendChild(inputHost)

    const errorLabel = create(doc, 'span', 'demo-label')
    errorLabel.textContent = 'InputBox with validation'
    const errorHost = create(doc, 'div', 'demo-input-host')
    const errorInput = new InputBox(errorHost, {
      placeholder: 'Commit message',
      ariaLabel: 'Commit message with validation',
      value: 'x',
      validationMessage: 'Commit message is too short.',
      validationType: 'error'
    })
    inputCol.appendChild(errorLabel)
    inputCol.appendChild(errorHost)
    inputRow.appendChild(inputCol)

    const findCol = create(doc, 'div', 'demo-input-col')
    const findLabel = create(doc, 'span', 'demo-label')
    findLabel.textContent = 'FindInput (case · whole word · regex)'
    const findHost = create(doc, 'div', 'demo-find-host')
    const findState = create(doc, 'div', 'demo-find-state')
    const findInput = new FindInput(findHost, {
      placeholder: 'Find in graph',
      label: 'Find in graph',
      onInput: (value) => setStatus('Find: ' + value),
      onDidOptionChange: (opts) => {
        findState.textContent =
          'caseSensitive=' + opts.caseSensitive + ' · wholeWord=' + opts.wholeWord + ' · regex=' + opts.regex
      }
    })
    const findSub = create(doc, 'div', 'demo-find-state')
    findSub.textContent = 'findInput.optionsState() reflects the toggle buttons.'
    findCol.appendChild(findLabel)
    findCol.appendChild(findHost)
    findCol.appendChild(findState)
    findCol.appendChild(findSub)
    inputRow.appendChild(findCol)

    const toggleCol = create(doc, 'div', 'demo-input-col')
    const toggleLabel = create(doc, 'span', 'demo-label')
    toggleLabel.textContent = 'Toggle / checkbox'
    const toggleHost = create(doc, 'div', 'demo-toggle-host')
    const checkRow = create(doc, 'label', 'demo-check-row')
    const checkbox = new Checkbox({
      title: 'Show Remote Branches',
      isChecked: true,
      onChange: (checked) => setStatus('Show Remote Branches: ' + (checked ? 'on' : 'off'))
    })
    const checkText = create(doc, 'span')
    checkText.textContent = 'Show Remote Branches'
    checkRow.appendChild(checkbox.domNode)
    checkRow.appendChild(checkText)
    checkRow.addEventListener('click', (e) => {
      if (e.target !== checkbox.domNode) checkbox.toggleByLabel()
    })
    toggleHost.appendChild(checkRow)
    const disabledCheckRow = create(doc, 'div', 'demo-check-row')
    const disabledCheckbox = new Checkbox({ title: 'Disabled checkbox', isChecked: false, disabled: true })
    const disabledText = create(doc, 'span')
    disabledText.textContent = 'Disabled checkbox'
    disabledCheckRow.appendChild(disabledCheckbox.domNode)
    disabledCheckRow.appendChild(disabledText)
    toggleHost.appendChild(disabledCheckRow)
    const toggleRow = create(doc, 'div', 'demo-check-row')
    const plainToggle = new Toggle({
      doc,
      icon: 'circle-filled',
      title: 'Standalone Toggle',
      isChecked: true,
      onChange: (viaKeyboard) => setStatus('Toggle changed' + (viaKeyboard ? ' (keyboard)' : ''))
    })
    const plainText = create(doc, 'span')
    plainText.textContent = 'Standalone Toggle (role=checkbox)'
    toggleRow.appendChild(plainToggle.domNode)
    toggleRow.appendChild(plainText)
    toggleHost.appendChild(toggleRow)
    toggleCol.appendChild(toggleLabel)
    toggleCol.appendChild(toggleHost)
    inputRow.appendChild(toggleCol)
    inputCard.appendChild(inputRow)
    gallery.appendChild(inputCard)

    // 7) Icon label / badge / keybinding / codicons
    const iconCard = section(
      doc,
      'Icon label · count badge · keybinding · codicons',
      'iconlabel.css / countBadge.css / keybindingLabel.css; codicon glyphs come from codicon.ttf (icons CC-BY-4.0, code MIT).'
    )
    const metaRow = demoRow(doc, 'demo-meta-row')
    const iconLabelHost = create(doc, 'div', 'demo-iconlabel-host')
    const iconLabel = new IconLabel(iconLabelHost)
    iconLabel.setIcon('git-branch')
    iconLabel.setLabel('develop', 'origin/develop', { bold: true })
    metaRow.appendChild(iconLabelHost)
    const badge = create(doc, 'span', 'monaco-count-badge')
    badge.textContent = '992'
    metaRow.appendChild(badge)
    const kb = create(doc, 'span', 'monaco-keybinding')
    for (const [i, key] of ['Ctrl', 'Enter'].entries()) {
      if (i > 0) {
        const plus = create(doc, 'span', 'monaco-keybinding-key-separator')
        plus.textContent = '+'
        kb.appendChild(plus)
      }
      const cap = create(doc, 'span', 'monaco-keybinding-key')
      cap.textContent = key
      kb.appendChild(cap)
    }
    metaRow.appendChild(kb)
    iconCard.appendChild(metaRow)
    const iconGrid = create(doc, 'div', 'demo-icon-grid')
    for (const name of DEMO_ICONS) {
      const cell = create(doc, 'div', 'demo-icon-cell')
      const iconEl = icons.createIcon(name, name === 'loading' ? 'spin' : null, doc)
      const text = create(doc, 'span', 'demo-icon-name')
      text.textContent = name
      cell.appendChild(iconEl)
      cell.appendChild(text)
      iconGrid.appendChild(cell)
    }
    iconCard.appendChild(iconGrid)
    gallery.appendChild(iconCard)

    // 8) Tree/list note
    const treeCard = section(
      doc,
      'Virtual list / tree rows (SCM view on the left)',
      'The Source Control view uses .monaco-list > .monaco-scrollable-element > .monaco-list-rows > .monaco-list-row with absolute positions, RangeMap and row recycling (RangeMap is a direct port of list/rangeMap.ts).'
    )
    const treeNote = create(doc, 'p', 'demo-desc')
    treeNote.textContent =
      'Rows rendered in the SCM tree: ' +
      ctx.view.rows.length +
      ' (windowed by viewport height; rows are recycled by VirtualList).'
    treeCard.appendChild(treeNote)
    gallery.appendChild(treeCard)
  }

  UI.demo = {
    init: createDemo,
    createDemoState,
    parseQuery,
    SWATCHES,
    DEMO_ICONS
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
