/*
 * Orca Source Control panel — VSCode 1.151.1-derived view.
 *
 * Portions adapted from Microsoft VSCode 1.151.1 (MIT, see references/vscode-ui/
 * and THIRD_PARTY_NOTICES.md):
 *   - workbench/contrib/scm/browser/media/scm.css, scmViewPane.ts,
 *     scmRepositoryRenderer.ts, scmInput.ts, scm.contribution.ts
 *   - platform/actions/browser/menuEntryActionViewItem.css, menu.ts
 *   - base/browser/ui/{button,actionbar,menu,contextview,progressbar,list,tree,inputbox,findinput,toggle}
 *   - extensions/git/{package.json,src/{decorationProvider,statusbar,repository,postCommitCommands}.ts}
 * Codicon glyphs: @vscode/codicons 0.0.46-54 (icons CC-BY-4.0, code MIT).
 *
 * The legacy hand-written panel remains available as src/panel-legacy.* and is
 * selected by ?ui=legacy or storage key sourceControl.ui === 'legacy'.
 */
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis
  const U = root.UINext
  const UI = root.UICore
  if (!U || !U.primitives || !U.theme || !U.icons || !U.panelRuntime || !UI) {
    throw new Error('Source Control panel requires ui-core.js and the ui-next scripts')
  }
  const P = U.primitives
  const T = U.theme
  const I = U.icons
  const R = U.panelRuntime
  const doc = root.document
  const REMOTE_NETWORK_REQUEST_TIMEOUT_MS = R.REMOTE_NETWORK_REQUEST_TIMEOUT_MS

  const workbench = doc.getElementById('workbench')
  const rootEl = doc.getElementById('root')
  const titleActions = doc.getElementById('title-actions')
  const scopeSlot = doc.getElementById('scope-slot')
  const toastRoot = doc.getElementById('toast-root')
  const bannersSlot = doc.getElementById('banners-slot')
  const progressSlot = doc.getElementById('progress-slot')
  const emptySlot = doc.getElementById('empty-slot')
  const listHost = doc.getElementById('list-host')
  const statusMain = doc.getElementById('status-main')
  const statusMsg = doc.getElementById('status-msg')
  const menuLayer = doc.getElementById('menu-layer')
  const modalRoot = doc.getElementById('modal-root')

  let runtime = null
  let vlist = null
  let progressBar = null
  let topbarToolbar = null
  let collapseAction = null
  let activeMenu = null
  let activeModal = null
  let pendingFollowScrollId = null
  let currentRows = []
  let rowIndexByWt = new Map()
  let focusedEditorState = null
  let toastResizeObserver = null

  // ---------------------------------------------------------------------------
  // DOM helpers
  // ---------------------------------------------------------------------------
  function el(tag, cls, text) {
    const node = doc.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }

  function stop(e) {
    if (!e) return
    e.preventDefault()
    e.stopPropagation()
  }

  function createIcon(iconName) {
    const icon = el('span', 'codicon codicon-' + iconName)
    icon.setAttribute('aria-hidden', 'true')
    return icon
  }

  // ---------------------------------------------------------------------------
  // Theme bridge: Orca --orca-* host tokens + VSCode Light/Dark 2026 fallback
  // ---------------------------------------------------------------------------
  let hostSchemeOverride = ''
  let lastThemeSignature = ''
  let themeObserver = null

  function computedVar(name) {
    const targets = [doc.documentElement, doc.body].filter(Boolean)
    for (const target of targets) {
      try {
        const value = root.getComputedStyle(target).getPropertyValue(name)
        if (value && value.trim()) return value.trim()
      } catch {
        /* computed style is best effort */
      }
    }
    return ''
  }

  function schemeFromHostBackground() {
    const bg = computedVar('--orca-background')
    if (!bg) return ''
    let r
    let g
    let b
    const hex = /^#([0-9a-f]{6})/i.exec(bg)
    if (hex) {
      r = parseInt(hex[1].slice(0, 2), 16)
      g = parseInt(hex[1].slice(2, 4), 16)
      b = parseInt(hex[1].slice(4, 6), 16)
    } else {
      const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(bg)
      if (!rgb) return ''
      r = Number(rgb[1])
      g = Number(rgb[2])
      b = Number(rgb[3])
    }
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
    return luminance < 0.5 ? 'dark' : 'light'
  }

  function currentScheme() {
    if (hostSchemeOverride === 'light' || hostSchemeOverride === 'dark') return hostSchemeOverride
    const classes = doc.documentElement.classList
    if (classes.contains('dark')) return 'dark'
    if (classes.contains('light')) return 'light'
    try {
      if (root.matchMedia && root.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark'
    } catch {
      /* matchMedia is best effort */
    }
    return 'light'
  }

  function syncTheme(schemeHint) {
    if (schemeHint === 'light' || schemeHint === 'dark') hostSchemeOverride = schemeHint
    const hasHostTokens = Boolean(computedVar('--orca-background'))
    let scheme = currentScheme()
    if (hasHostTokens) {
      const fromBg = schemeFromHostBackground()
      if (fromBg) scheme = fromBg
    }
    const mode = hasHostTokens ? 'orca-' + scheme : scheme
    const signature = mode + '|' + (hasHostTokens ? 'host' : 'vscode')
    if (signature === lastThemeSignature) return
    lastThemeSignature = signature
    T.applyTheme(mode, {
      document: doc,
      workbench,
      root: doc.documentElement,
      simulateOrca: false
    })
    if (hasHostTokens) doc.documentElement.setAttribute('data-orca-host', 'true')
    else doc.documentElement.removeAttribute('data-orca-host')
  }

  function setupTheme() {
    syncTheme()
    try {
      const media = root.matchMedia && root.matchMedia('(prefers-color-scheme: dark)')
      if (media && typeof media.addEventListener === 'function') {
        media.addEventListener('change', () => {
          hostSchemeOverride = ''
          syncTheme()
        })
      }
    } catch {
      /* matchMedia is best effort */
    }
    if (root.MutationObserver) {
      themeObserver = new root.MutationObserver(() => {
        hostSchemeOverride = ''
        syncTheme()
      })
      themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['class'] })
      if (doc.body) themeObserver.observe(doc.body, { attributes: true, attributeFilter: ['class'] })
    }
  }

  // ---------------------------------------------------------------------------
  // Topbar: VSCode ActionBar/Toolbar with stable action DOM (ids for UIA/tests)
  // ---------------------------------------------------------------------------
  function setupTopbar() {
    topbarToolbar = new P.Toolbar(titleActions, {
      orientation: 'horizontal',
      ariaLabel: 'Source Control title actions'
    })
    collapseAction = {
      id: 'collapse-all',
      icon: 'collapse-all',
      tooltip: 'Collapse All Repositories',
      run: () => {
        if (runtime) runtime.toggleCollapseAll()
      }
    }
    const remoteSettingsAction = {
      id: 'remote-settings',
      icon: 'remote-explorer',
      tooltip: 'Remote Mapping Settings…',
      run: () => {
        void openRemoteMappingDialog()
      }
    }
    const viewsAction = {
      id: 'views',
      icon: 'ellipsis',
      tooltip: 'Views and More Actions…',
      menu: () => adaptMenuItems(getViewsMenuItems())
    }
    topbarToolbar.setActions([collapseAction, remoteSettingsAction, viewsAction])
    for (const entry of topbarToolbar.actionBar.entries) {
      if (!entry || !entry.label) continue
      if (entry.action.id === 'collapse-all') entry.label.id = 'collapse-all'
      else if (entry.action.id === 'remote-settings') entry.label.id = 'remote-settings'
      else if (entry.action.id === 'views') entry.label.id = 'views'
    }
  }

  function updateCollapseAllButton() {
    if (!topbarToolbar) return
    const collapsed = runtime ? runtime.allReposCollapsed() : false
    const text = collapsed ? 'Expand All Repositories' : 'Collapse All Repositories'
    const entry = topbarToolbar.actionBar.entries.find((item) => item.action === collapseAction)
    if (!entry || !entry.label) return
    const label = entry.label
    const iconName = collapsed ? 'expand-all' : 'collapse-all'
    const old = Array.from(label.classList).filter((cls) => cls.startsWith('codicon-'))
    label.classList.remove(...old)
    label.classList.add(...I.classNameArray(iconName))
    label.title = text
    label.setAttribute('aria-label', text)
    label.classList.toggle('collapse-all-expand', collapsed)
    collapseAction.icon = iconName
    collapseAction.tooltip = text
  }

  function getViewsMenuItems() {
    return [
      {
        label: 'Refresh All',
        icon: 'refresh',
        action: () => {
          if (!runtime) return
          for (const repo of [...runtime.state.repos, ...runtime.state.otherDirtyRepos, ...runtime.state.otherRecentRepos]) {
            for (const wt of repo.worktrees) runtime.state.scCache.delete(wt.id)
          }
          void runtime.refresh(false, true)
        }
      },
      {
        label: runtime && runtime.allReposCollapsed() ? 'Expand All Repositories' : 'Collapse All Repositories',
        icon: runtime && runtime.allReposCollapsed() ? 'expand-all' : 'collapse-all',
        action: () => {
          if (runtime) runtime.toggleCollapseAll()
        }
      },
      { separator: true },
      {
        label: 'Open Git Graph for Focused Worktree',
        icon: 'source-control',
        disabled: !(runtime && runtime.state.focusedId),
        action: () => {
          if (!runtime || !runtime.state.focusedId) return
          const found = runtime.findWorktree(runtime.state.focusedId)
          if (found) void runtime.openGraph(found.repo, found.wt)
        }
      },
      { separator: true },
      {
        label: 'Reuse one preview Diff tab',
        checked: Boolean(runtime && runtime.state.previewConfig && runtime.state.previewConfig.reuseDiffTab),
        action: () => {
          if (!runtime) return
          const current = runtime.state.previewConfig || { reuseDiffTab: true, reuseGraphTab: true }
          void runtime.setPreviewConfig({ reuseDiffTab: !current.reuseDiffTab })
        }
      },
      {
        label: 'Reuse one preview Git Graph tab',
        checked: Boolean(runtime && runtime.state.previewConfig && runtime.state.previewConfig.reuseGraphTab),
        action: () => {
          if (!runtime) return
          const current = runtime.state.previewConfig || { reuseDiffTab: true, reuseGraphTab: true }
          void runtime.setPreviewConfig({ reuseGraphTab: !current.reuseGraphTab })
        }
      }
    ]
  }

  function getSessionMenuItems() {
    const state = runtime ? runtime.state : { selectedSessionKey: null, sessionChoices: [] }
    const items = [
      {
        label: '自动（跟随当前聚焦工作区）',
        checked: !state.selectedSessionKey,
        action: () => {
          if (runtime) void runtime.selectSession('')
        }
      }
    ]
    if (state.sessionChoices.length > 0) {
      items.push({ separator: true })
      items.push({ title: '会话 / 作用域' })
      for (const choice of state.sessionChoices) {
        items.push({
          label: choice.label,
          checked: choice.key === state.selectedSessionKey,
          action: () => {
            if (runtime) void runtime.selectSession(choice.key)
          }
        })
      }
    }
    items.push({ separator: true })
    items.push({
      label: '自定义作用域根…',
      action: () => {
        void promptCustomScope()
      }
    })
    return items
  }

  // ---------------------------------------------------------------------------
  // Menus (ui-next Menu / showContextMenu) + popup dismissal
  // ---------------------------------------------------------------------------
  function adaptMenuItems(items) {
    const out = []
    for (const item of items || []) {
      if (!item) continue
      if (item.separator) {
        out.push(P.separator())
        continue
      }
      if (item.title) {
        out.push(P.separator(item.title))
        continue
      }
      const mapped = {
        id: item.id,
        label: item.label,
        enabled: item.disabled ? false : item.enabled !== false,
        icon: item.icon,
        keybinding: item.keybinding,
        checked: item.checked,
        actions: item.actions ? adaptMenuItems(item.actions) : undefined,
        class: item.danger ? 'danger' : item.class
      }
      const fn = item.run || item.action
      if (typeof fn === 'function') mapped.run = () => fn()
      out.push(mapped)
    }
    return out
  }

  function closeAnyMenu() {
    if (activeMenu) {
      const menu = activeMenu
      activeMenu = null
      try {
        menu.close()
      } catch {
        /* ignore */
      }
    }
    // Close menus opened internally by ActionBar / ButtonWithDropdown too.
    if (doc.querySelector('.context-view')) {
      try {
        doc.dispatchEvent(new root.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      } catch {
        /* best effort */
      }
    }
  }

  function openPanelMenu(anchor, items, options) {
    closeAnyMenu()
    const opts = options || {}
    let controller = null
    controller = P.showContextMenu({
      anchor,
      items: adaptMenuItems(items),
      container: opts.container || doc.body,
      ariaLabel: opts.ariaLabel || 'Source Control menu',
      onHide: () => {
        if (activeMenu === controller) activeMenu = null
        if (typeof opts.onHide === 'function') opts.onHide()
      }
    })
    activeMenu = controller
    return controller
  }

  function openContextMenuAt(x, y, items) {
    return openPanelMenu({ left: x, top: y, right: x, bottom: y, width: 0, height: 0 }, items)
  }

  function setupPopupDismissal() {
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) closeAnyMenu()
    })
    root.addEventListener('pagehide', () => closeAnyMenu())
    root.addEventListener('blur', () => closeAnyMenu())
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return
      if (doc.querySelector('.context-view')) {
        closeAnyMenu()
        return
      }
      if (modalRoot && modalRoot.firstChild) closeModal()
    })
  }

  // ---------------------------------------------------------------------------
  // Modal dialogs (VSCode-styled chrome; InputBox/Button primitives inside)
  // ---------------------------------------------------------------------------
  function closeModal() {
    if (activeModal && activeModal.cancel) activeModal.cancel()
    else if (modalRoot) modalRoot.textContent = ''
  }

  function modalButton(actions, def) {
    const button = new P.Button(actions, {
      label: def.label,
      small: true,
      secondary: Boolean(def.cancel) || def.kind === 'clear' || def.kind === 'secondary',
      onClick: () => {
        if (typeof def.onClick === 'function') def.onClick(def.finish)
      }
    })
    button.element.classList.add('dialog-btn')
    if (def.kind) button.element.classList.add(def.kind)
    if (def.cancel) button.element.classList.add('cancel')
    return button
  }

  function makeModal(title, bodyBuilder, buttons, onCancel) {
    return new Promise((resolve) => {
      modalRoot.textContent = ''
      const backdrop = el('div', 'modal-backdrop')
      const modal = el('div', 'modal')
      modal.setAttribute('role', 'dialog')
      modal.setAttribute('aria-modal', 'true')
      modal.setAttribute('aria-label', title)
      modal.appendChild(el('div', 'modal-title', title))
      const body = el('div', 'modal-body')
      modal.appendChild(body)
      const actions = el('div', 'modal-actions')
      modal.appendChild(actions)
      backdrop.appendChild(modal)
      modalRoot.appendChild(backdrop)
      let done = false
      const finish = (value) => {
        if (done) return
        done = true
        modalRoot.textContent = ''
        activeModal = null
        resolve(value)
      }
      activeModal = { cancel: () => finish(onCancel()) }
      bodyBuilder(body, finish)
      for (const def of buttons) {
        const wrapped = { ...def, finish }
        modalButton(actions, wrapped)
      }
      backdrop.addEventListener('mousedown', (event) => {
        if (event.target === backdrop) finish(onCancel())
      })
      modal.addEventListener('mousedown', (event) => {
        event.stopPropagation()
      })
      setTimeout(() => {
        if (done) return
        const focusable = modal.querySelector('input, textarea, .monaco-button, button')
        if (focusable && typeof focusable.focus === 'function') focusable.focus()
      }, 0)
    })
  }

  function confirmDialog(title, message, confirmLabel) {
    return makeModal(
      title,
      (body) => {
        body.appendChild(el('div', 'modal-message', message))
      },
      [
        { label: 'Cancel', cancel: true, onClick: (resolve) => resolve(false) },
        { label: confirmLabel || 'Confirm', kind: 'danger', onClick: (resolve) => resolve(true) }
      ],
      () => false
    )
  }

  function promptDialog(title, fields, confirmLabel) {
    return makeModal(
      title,
      (body) => {
        for (const field of fields) {
          const label = el('label', 'field-label')
          label.appendChild(el('span', '', field.label))
          const box = new P.InputBox(label, {
            placeholder: field.placeholder || '',
            ariaLabel: field.label,
            value: field.value || ''
          })
          box.input.classList.add('field-input')
          box.input.dataset.required = field.required ? '1' : ''
          box.input.name = field.name
          label.appendChild(box.element)
          body.appendChild(label)
        }
      },
      [
        { label: 'Cancel', cancel: true, onClick: (resolve) => resolve(null) },
        {
          label: confirmLabel || 'OK',
          kind: 'primary',
          onClick: (resolve) => {
            const values = {}
            let valid = true
            const inputs = Array.from(modalRoot.querySelectorAll('input, textarea.field-input'))
            for (const input of inputs) {
              if (input.dataset.required && !input.value.trim()) {
                input.focus()
                valid = false
                break
              }
              if (input.name) values[input.name] = input.value
            }
            if (valid) resolve(values)
          }
        }
      ],
      () => null
    )
  }

  async function pickRefDialog(branches, current) {
    return makeModal(
      'Checkout Branch/Tag',
      (body, resolve) => {
        const findInput = new P.FindInput(body, {
          placeholder: 'Filter branches and tags',
          label: 'Filter branches and tags',
          showCommonFindToggles: false,
          onInput: () => render()
        })
        findInput.domNode.classList.add('search-input')
        findInput.inputBox.input.classList.add('search-input')
        const list = el('div', 'ref-list')
        body.appendChild(list)
        const render = () => {
          list.textContent = ''
          const query = (findInput.inputBox.value || '').trim().toLowerCase()
          const filtered = branches.filter((item) => !query || item.name.toLowerCase().includes(query))
          const groups = [
            ['local', 'Local Branches'],
            ['remote', 'Remote Branches'],
            ['tag', 'Tags']
          ]
          let shown = 0
          for (const [type, label] of groups) {
            const items = filtered.filter((item) => item.type === type)
            if (!items.length) continue
            list.appendChild(el('div', 'menu-title', label))
            for (const item of items) {
              const btn = el('button', 'ref-item' + (item.name === current ? ' current' : ''))
              btn.type = 'button'
              btn.appendChild(createIcon(type === 'tag' ? 'tag' : 'git-branch'))
              btn.appendChild(el('span', '', item.name))
              btn.appendChild(el('span', 'ref-kind', item.type))
              btn.addEventListener('click', () => resolve(item.name))
              list.appendChild(btn)
              shown++
            }
          }
          if (!shown) list.appendChild(el('div', 'empty small', 'No matching refs'))
        }
        render()
        setTimeout(() => {
          try {
            findInput.inputBox.focus()
          } catch {
            /* ignore */
          }
        }, 0)
      },
      [{ label: 'Cancel', cancel: true, onClick: (resolve) => resolve(null) }],
      () => null
    )
  }

  function randomUuid() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID()
      }
    } catch {
      /* fall through */
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
      const r = Math.floor(Math.random() * 16)
      const v = ch === 'x' ? r : (r & 0x3) | 0x8
      return v.toString(16)
    })
  }

  async function openRemoteMappingDialog() {
    if (!runtime) return
    let snapshot = null
    try {
      snapshot = await runtime.request('remote.config')
    } catch (error) {
      snapshot = {
        mode: 'helper',
        hosts: [],
        saved: false,
        error: error && error.message ? error.message : String(error)
      }
    }
    let previewSnapshot = null
    try {
      previewSnapshot = await runtime.request('preview.config')
    } catch {
      previewSnapshot = null
    }
    const hostToUi = (host) => ({
      hostKey: String(host && host.hostKey ? host.hostKey : ''),
      matchHostId: String(host && host.matchHostId ? host.matchHostId : ''),
      pathPrefix: String(host && host.pathPrefix ? host.pathPrefix : ''),
      transport: 'ssh-stdio',
      sshTarget: String(host && host.sshTarget ? host.sshTarget : ''),
      sshHost: String(host && host.sshHost ? host.sshHost : ''),
      sshPort: host && host.sshPort !== undefined && host.sshPort !== null ? host.sshPort : 22,
      sshUser: String(host && host.sshUser ? host.sshUser : ''),
      authMethod: host && host.authMethod ? host.authMethod : 'agent',
      keyPath: String(host && host.keyPath ? host.keyPath : ''),
      nodePath: String(host && host.nodePath ? host.nodePath : ''),
      helperPath: String(host && host.helperPath ? host.helperPath : ''),
      autoDeployHelper:
        host && typeof host.autoDeployHelper === 'boolean' ? host.autoDeployHelper : true,
      allowRoots: Array.isArray(host && host.allowRoots)
        ? host.allowRoots.join('\n')
        : String((host && host.allowRoots) || ''),
      createdAt: host && host.createdAt !== undefined ? host.createdAt : Date.now(),
      hasPassword: Boolean(host && host.hasPassword),
      hasKeyPassphrase: Boolean(host && host.hasKeyPassphrase)
    })
    const state = {
      mode: snapshot && snapshot.mode === 'standard' ? 'standard' : 'helper',
      hosts: Array.isArray(snapshot && snapshot.hosts)
        ? snapshot.hosts.map(hostToUi)
        : [],
      preview: {
        reuseDiffTab: !previewSnapshot || previewSnapshot.reuseDiffTab !== false,
        reuseGraphTab: !previewSnapshot || previewSnapshot.reuseGraphTab !== false
      },
      status: '',
      error: snapshot && snapshot.error ? String(snapshot.error) : '',
      deployStatus: {}
    }
    let bodyEl = null
    const readHosts = () => {
      if (!bodyEl) return []
      const cards = bodyEl.querySelectorAll('.mapping-host')
      const out = []
      cards.forEach((card) => {
        const val = (selector) => {
          const node = card.querySelector(selector)
          return node ? String(node.value || '') : ''
        }
        const outHost = {
          hostKey: val('.mapping-host-key').trim(),
          matchHostId: val('.mapping-match-host-id').trim(),
          pathPrefix: val('.mapping-path-prefix').trim(),
          transport: 'ssh-stdio',
          sshTarget: val('.mapping-connection-mode') === 'host' ? '' : val('.mapping-ssh-target').trim(),
          sshHost: val('.mapping-connection-mode') === 'host' ? val('.mapping-ssh-host').trim() : '',
          sshPort: (() => {
            const raw = val('.mapping-ssh-port').trim()
            return raw ? Number(raw) : 22
          })(),
          sshUser: val('.mapping-connection-mode') === 'host' ? val('.mapping-ssh-user').trim() : '',
          authMethod: val('.mapping-auth-method') || 'agent',
          keyPath: val('.mapping-auth-method') === 'key' ? val('.mapping-key-path').trim() : '',
          nodePath: val('.mapping-node-path').trim(),
          helperPath: val('.mapping-helper-path').trim(),
          autoDeployHelper: Boolean(card.querySelector('.mapping-auto-deploy-helper')?.checked),
          allowRoots: val('.mapping-allow-roots')
            .split(/[\n,]+/)
            .map((item) => item.trim())
            .filter(Boolean),
          createdAt: Number(val('.mapping-created-at')),
          hasPassword: card.dataset.hasPassword === '1',
          hasKeyPassphrase: card.dataset.hasKeyPassphrase === '1'
        }
        const clearPwd = Boolean(card.querySelector('.mapping-clear-password')?.checked)
        const clearPass = Boolean(card.querySelector('.mapping-clear-key-passphrase')?.checked)
        if (clearPwd) outHost.clearPassword = true
        else {
          const pwd = val('.mapping-password')
          if (pwd) outHost.password = pwd
        }
        if (clearPass) outHost.clearKeyPassphrase = true
        else {
          const pass = val('.mapping-key-passphrase')
          if (pass) outHost.keyPassphrase = pass
        }
        out.push(outHost)
      })
      return out
    }
    const readPreviewUpdate = () => {
      const previewDiffEl = bodyEl && bodyEl.querySelector('.preview-reuseDiffTab')
      const previewGraphEl = bodyEl && bodyEl.querySelector('.preview-reuseGraphTab')
      return {
        reuseDiffTab: previewDiffEl ? previewDiffEl.checked : state.preview.reuseDiffTab,
        reuseGraphTab: previewGraphEl ? previewGraphEl.checked : state.preview.reuseGraphTab
      }
    }
    const saveCurrentMapping = async (hosts, mode, previewUpdate) => {
      let previewResult = null
      try {
        previewResult = await runtime.request('preview.config', previewUpdate)
      } catch {
        previewResult = null
      }
      try {
        const result = await runtime.request('remote.config', {
          mode,
          hosts: hosts.map(({ hasPassword, hasKeyPassphrase, ...host }) => host)
        })
        if (result && result.saved) {
          applySnapshot(result)
          if (previewResult) {
            state.preview = {
              reuseDiffTab: previewResult.reuseDiffTab !== false,
              reuseGraphTab: previewResult.reuseGraphTab !== false
            }
            if (runtime && runtime.state) runtime.state.previewConfig = { ...state.preview }
          }
          state.status =
            'Remote mapping saved (' +
            state.mode +
            ', ' +
            String(state.hosts.length) +
            ' host' +
            (state.hosts.length === 1 ? '' : 's') +
            ')' +
            (previewResult && previewResult.saved === false
              ? '; preview settings failed: ' + String(previewResult.error || 'unknown error')
              : '')
          state.error = ''
          return { ok: true, result }
        }
        state.status = ''
        state.error = (result && result.error) || 'Save failed'
        return { ok: false, error: state.error, result }
      } catch (error) {
        state.status = ''
        state.error = error && error.message ? error.message : String(error)
        return { ok: false, error: state.error }
      }
    }
    const formatDeploySuccess = (result) => {
      const parts = [
        'Helper ' +
          (result.skipped ? 'already up to date' : 'deployed') +
          (result.helperVersion ? ' (v' + result.helperVersion + ')' : '')
      ]
      if (result.files !== undefined) parts.push(String(result.files) + ' files')
      if (result.bytes !== undefined) parts.push(String(result.bytes) + ' bytes')
      if (result.autoDetectedNode && result.nodePath) parts.push('Node auto-detected: ' + result.nodePath)
      if (result.persisted) parts.push('saved to mapping')
      if (result.backup) parts.push('backup: ' + result.backup)
      return parts.join(' · ')
    }
    const deployHost = async (host, options) => {
      const hostKey = host.hostKey
      if (!hostKey) {
        return { ok: false, error: 'hostKey is required' }
      }
      state.deployStatus[hostKey] = {
        kind: 'deploying',
        message: 'Deploying helper to ' + (host.sshHost || host.sshTarget || hostKey) + '…'
      }
      render()
      let result
      try {
        result = await runtime.request('remote.deployHelper', {
          hostKey,
          ...(host.helperPath ? { helperPath: host.helperPath } : {}),
          ...(host.nodePath ? { nodePath: host.nodePath } : {}),
          ...(options && options.ifNeeded ? { ifNeeded: true } : {})
        })
      } catch (error) {
        result = { ok: false, error: error && error.message ? error.message : String(error) }
      }
      const current = state.hosts.find((item) => item.hostKey === hostKey)
      if (result && result.ok) {
        if (current) {
          if (result.helperPath) current.helperPath = result.helperPath
          if (result.nodePath) current.nodePath = result.nodePath
        }
        state.deployStatus[hostKey] = { kind: 'success', message: formatDeploySuccess(result) }
      } else {
        state.deployStatus[hostKey] = {
          kind: 'error',
          message: 'Helper deploy failed: ' + ((result && result.error) || 'unknown error')
        }
      }
      render()
      return result
    }
    const render = () => {
      if (!bodyEl) return
      bodyEl.textContent = ''
      bodyEl.appendChild(
        el(
          'div',
          'field-hint',
          'Remote helper mapping is stored in plugin settings (never workspace metadata). helper routes matched remote workspaces through the SSH stdio helper; standard disables the local helper for the service-hosted plugin.'
        )
      )
      const previewSection = el('div', 'preview-settings-section')
      previewSection.appendChild(el('div', 'field-label', 'Preview tabs'))
      const addPreviewCheck = (labelText, key, className) => {
        const label = el('label', 'field-check preview-setting')
        const input = document.createElement('input')
        input.type = 'checkbox'
        input.className = className
        input.checked = Boolean(state.preview[key])
        input.setAttribute('aria-label', labelText)
        input.addEventListener('change', () => {
          state.preview[key] = input.checked
        })
        label.appendChild(input)
        label.appendChild(document.createTextNode(labelText))
        previewSection.appendChild(label)
      }
      addPreviewCheck('Reuse one preview Diff tab', 'reuseDiffTab', 'preview-reuseDiffTab')
      addPreviewCheck('Reuse one preview Git Graph tab', 'reuseGraphTab', 'preview-reuseGraphTab')
      previewSection.appendChild(
        el(
          'div',
          'field-hint',
          'Applies immediately to subsequent diff and View Git Graph opens; stored in Orca plugin settings.'
        )
      )
      bodyEl.appendChild(previewSection)
      const modeLabel = el('label', 'field-label')
      modeLabel.appendChild(el('span', '', 'Execution mode (remoteExecution.mode)'))
      const modeSelect = el('select', 'field-input mapping-mode')
      modeSelect.setAttribute('aria-label', 'Remote execution mode')
      const optHelper = el('option', '', 'helper (SSH stdio helper)')
      optHelper.value = 'helper'
      const optStandard = el('option', '', 'standard (service-hosted plugin)')
      optStandard.value = 'standard'
      modeSelect.appendChild(optHelper)
      modeSelect.appendChild(optStandard)
      modeSelect.value = state.mode
      modeSelect.addEventListener('change', () => {
        state.mode = modeSelect.value
      })
      modeLabel.appendChild(modeSelect)
      bodyEl.appendChild(modeLabel)

      const list = el('div', 'mapping-hosts')
      state.hosts.forEach((host, index) => {
        const card = el('div', 'mapping-host')
        card.dataset.index = String(index)
        card.dataset.hasPassword = host.hasPassword ? '1' : '0'
        card.dataset.hasKeyPassphrase = host.hasKeyPassphrase ? '1' : '0'
        card.appendChild(el('div', 'mapping-host-title', 'Mapping ' + String(index + 1)))
        const addField = (labelText, selector, value, placeholder, type) => {
          const label = el('label', 'field-label')
          label.appendChild(el('span', '', labelText))
          const box = new P.InputBox(label, {
            placeholder: placeholder || '',
            ariaLabel: labelText,
            value:
              value === undefined || value === null
                ? ''
                : Array.isArray(value)
                  ? value.join('\n')
                  : String(value),
            flexibleHeight: type === 'textarea'
          })
          box.input.classList.add('field-input', selector)
          if (type === 'number') box.input.type = 'number'
          else if (type === 'password') box.input.type = 'password'
          else if (type === 'textarea') box.input.rows = 2
          label.appendChild(box.element)
          card.appendChild(label)
          return box
        }
        addField('hostKey (UUID)', 'mapping-host-key', host.hostKey, 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx')
        addField('matchHostId', 'mapping-match-host-id', host.matchHostId, 'runtime:...')
        addField('pathPrefix', 'mapping-path-prefix', host.pathPrefix, '/home/...')
        const transportLabel = el('label', 'field-label')
        transportLabel.appendChild(el('span', '', 'transport'))
        const transportSelect = el('select', 'field-input mapping-transport')
        const sshOpt = el('option', '', 'ssh-stdio')
        sshOpt.value = 'ssh-stdio'
        transportSelect.appendChild(sshOpt)
        transportSelect.value = 'ssh-stdio'
        transportSelect.disabled = true
        transportLabel.appendChild(transportSelect)
        card.appendChild(transportLabel)
        card.appendChild(el('div', 'mapping-section-title', 'SSH connection'))
        const addSelect = (labelText, selector, value, options) => {
          const label = el('label', 'field-label')
          label.appendChild(el('span', '', labelText))
          const select = el('select', 'field-input ' + selector)
          select.setAttribute('aria-label', labelText)
          for (const [optionValue, optionLabel] of options) {
            const option = el('option', '', optionLabel)
            option.value = optionValue
            select.appendChild(option)
          }
          select.value = value
          label.appendChild(select)
          card.appendChild(label)
          return { label, select }
        }
        const initialMode = host.sshHost && !host.sshTarget ? 'host' : 'alias'
        const connectionModeField = addSelect(
          'SSH connection mode',
          'mapping-connection-mode',
          initialMode,
          [
            ['alias', 'SSH alias (~/.ssh/config)'],
            ['host', 'Explicit host / port / user']
          ]
        )
        const aliasField = addField(
          'SSH alias (sshTarget)',
          'mapping-ssh-target',
          host.sshTarget,
          'remote-server'
        )
        const hostField = addField(
          'SSH host (sshHost)',
          'mapping-ssh-host',
          host.sshHost,
          '192.0.2.10 or host.example.com'
        )
        const portField = addField(
          'SSH port (sshPort)',
          'mapping-ssh-port',
          host.sshPort === undefined || host.sshPort === null ? 22 : host.sshPort,
          '22',
          'number'
        )
        const userField = addField(
          'SSH user (sshUser)',
          'mapping-ssh-user',
          host.sshUser,
          'dev'
        )
        const authField = addSelect('SSH authentication (authMethod)', 'mapping-auth-method', host.authMethod || 'agent', [
          ['agent', 'Agent / SSH config'],
          ['key', 'Private key'],
          ['password', 'Password']
        ])
        const keyPathField = addField(
          'Private key path (keyPath)',
          'mapping-key-path',
          host.keyPath,
          'C:\\Users\\you\\.ssh\\id_ed25519 or /home/you/.ssh/id_ed25519'
        )
        card.appendChild(
          el(
            'div',
            'field-hint mapping-key-path-hint',
            'Local absolute private key path; passed as -i <keyPath> -o IdentitiesOnly=yes with BatchMode=yes (or askpass when a passphrase is saved). Leave blank to use ssh config identities.'
          )
        )
        const passphraseField = addField(
          'Private key passphrase (write-only)',
          'mapping-key-passphrase',
          '',
          host.hasKeyPassphrase
            ? '已保存，留空保持不变'
            : 'Optional passphrase (stored in Orca plugin secrets)',
          'password'
        )
        const clearPassphraseLabel = el('label', 'field-check mapping-clear-passphrase-label')
        const clearPassphrase = document.createElement('input')
        clearPassphrase.type = 'checkbox'
        clearPassphrase.className = 'mapping-clear-key-passphrase'
        clearPassphrase.setAttribute('aria-label', 'Clear saved key passphrase')
        clearPassphraseLabel.appendChild(clearPassphrase)
        clearPassphraseLabel.appendChild(document.createTextNode('Clear saved key passphrase'))
        card.appendChild(clearPassphraseLabel)
        if (host.hasKeyPassphrase) {
          card.appendChild(
            el('div', 'field-hint mapping-key-passphrase-hint', '已保存，留空保持不变 — saved passphrase is never shown in the UI.')
          )
        }
        const passwordField = addField(
          'SSH password (write-only)',
          'mapping-password',
          '',
          host.hasPassword
            ? '已保存，留空保持不变'
            : 'SSH password (stored in Orca plugin secrets)',
          'password'
        )
        const clearPasswordLabel = el('label', 'field-check mapping-clear-password-label')
        const clearPassword = document.createElement('input')
        clearPassword.type = 'checkbox'
        clearPassword.className = 'mapping-clear-password'
        clearPassword.setAttribute('aria-label', 'Clear saved password')
        clearPasswordLabel.appendChild(clearPassword)
        clearPasswordLabel.appendChild(document.createTextNode('Clear saved password'))
        card.appendChild(clearPasswordLabel)
        card.appendChild(
          el(
            'div',
            'field-hint mapping-password-hint',
            host.hasPassword
              ? '已保存，留空保持不变 — saved password is never shown; check Clear to remove it.'
              : 'Write-only; stored only in Orca plugin secrets (never tempRemoteHosts/settings/metadata or returned to frames).'
          )
        )
        const syncSshFields = () => {
          const toggleField = (box, visible) => {
            const label = box && box.element ? box.element.closest('.field-label') : null
            if (label) label.style.display = visible ? '' : 'none'
          }
          const explicit = connectionModeField.select.value === 'host'
          toggleField(aliasField, !explicit)
          toggleField(hostField, explicit)
          toggleField(portField, explicit)
          toggleField(userField, explicit)
          const auth = authField.select.value
          toggleField(keyPathField, auth === 'key')
          toggleField(passphraseField, auth === 'key')
          clearPassphraseLabel.style.display = auth === 'key' ? '' : 'none'
          toggleField(passwordField, auth === 'password')
          clearPasswordLabel.style.display = auth === 'password' ? '' : 'none'
        }
        connectionModeField.select.addEventListener('change', syncSshFields)
        authField.select.addEventListener('change', syncSshFields)
        syncSshFields()
        card.appendChild(
          el(
            'div',
            'field-hint mapping-ssh-security-hint',
            'SSH host keys are verified with known_hosts/StrictHostKeyChecking. Password/passphrase auth uses SSH_ASKPASS with a temporary local helper (OpenSSH 8.4+, Windows OpenSSH 8.6+).'
          )
        )
        addField('nodePath', 'mapping-node-path', host.nodePath, '/path/to/node')
        addField('helperPath', 'mapping-helper-path', host.helperPath, '/path/to/helper/main.js')
        const autoDeployLabel = el('label', 'field-check mapping-auto-deploy-helper-label')
        const autoDeployCheckbox = document.createElement('input')
        autoDeployCheckbox.type = 'checkbox'
        autoDeployCheckbox.className = 'mapping-auto-deploy-helper'
        autoDeployCheckbox.checked = host.autoDeployHelper !== false
        autoDeployCheckbox.setAttribute('aria-label', 'Auto-deploy helper when missing/outdated')
        autoDeployLabel.appendChild(autoDeployCheckbox)
        autoDeployLabel.appendChild(document.createTextNode('Auto-deploy helper when missing/outdated'))
        card.appendChild(autoDeployLabel)
        card.appendChild(
          el(
            'div',
            'field-hint mapping-auto-deploy-hint',
            'On Save, verifies/deploys the bundled helper when missing or outdated using this SSH connection (POSIX remote, git, Node.js >=20); resolved helperPath/nodePath are saved back when blank.'
          )
        )
        const deployBtn = el('button', 'small-btn mapping-deploy-helper', 'Deploy helper')
        deployBtn.type = 'button'
        const currentDeployStatus = state.deployStatus[host.hostKey]
        deployBtn.disabled = Boolean(currentDeployStatus && currentDeployStatus.kind === 'deploying')
        deployBtn.addEventListener('click', () => {
          void (async () => {
            const hostKey = host.hostKey
            const modeSelectEl = bodyEl && bodyEl.querySelector('.mapping-mode')
            const modeValue = modeSelectEl ? modeSelectEl.value : state.mode
            const hosts = readHosts()
            const hostBeforeSave = hosts.find((item) => item.hostKey === hostKey)
            if (!hostBeforeSave) {
              state.deployStatus[hostKey] = {
                kind: 'error',
                message: 'Helper deploy failed: mapping not found in form'
              }
              render()
              return
            }
            state.deployStatus[hostKey] = {
              kind: 'deploying',
              message: 'Saving mapping then deploying helper…'
            }
            const previewUpdate = readPreviewUpdate()
            render()
            const saved = await saveCurrentMapping(
              hosts,
              modeValue === 'standard' ? 'standard' : 'helper',
              previewUpdate
            )
            if (!saved.ok) {
              state.deployStatus[hostKey] = {
                kind: 'error',
                message: 'Helper deploy failed: ' + (saved.error || 'save failed')
              }
              render()
              return
            }
            const savedHost = state.hosts.find((item) => item.hostKey === hostKey)
            if (!savedHost) {
              state.deployStatus[hostKey] = {
                kind: 'error',
                message: 'Helper deploy failed: mapping not found after save'
              }
              render()
              return
            }
            await deployHost(savedHost)
          })()
        })
        card.appendChild(deployBtn)
        const deployStatusEl = el(
          'div',
          'mapping-deploy-status' +
            (currentDeployStatus ? ' is-' + currentDeployStatus.kind : ''),
          currentDeployStatus ? currentDeployStatus.message : ''
        )
        deployStatusEl.setAttribute(
          'role',
          currentDeployStatus && currentDeployStatus.kind === 'error' ? 'alert' : 'status'
        )
        deployStatusEl.dataset.hostKey = host.hostKey
        card.appendChild(deployStatusEl)
        addField(
          'allowRoots (one per line)',
          'mapping-allow-roots',
          host.allowRoots,
          '/srv/dev/orca/workspaces',
          'textarea'
        )
        card.appendChild(
          el(
            'div',
            'field-hint mapping-allow-roots-hint',
            'Orca-managed remote worktrees live under <home>/orca/workspaces (for example /srv/dev/orca/workspaces). Add that root explicitly and widen pathPrefix to cover it (for example /srv/dev) so those worktrees match; allowRoots stays bounded and explicit.'
          )
        )
        addField('createdAt (epoch ms)', 'mapping-created-at', host.createdAt, '1798363000000', 'number')
        const removeBtn = el('button', 'small-btn danger mapping-remove-host', 'Remove Host')
        removeBtn.type = 'button'
        removeBtn.addEventListener('click', () => {
          state.hosts = readHosts()
          state.hosts.splice(index, 1)
          render()
        })
        card.appendChild(removeBtn)
        list.appendChild(card)
      })
      if (!state.hosts.length) {
        list.appendChild(
          el('div', 'field-hint mapping-empty', 'No tempRemoteHosts mappings configured (remote helper is opt-in).')
        )
      }
      bodyEl.appendChild(list)
      const actions = el('div', 'remote-form')
      const addBtn = el('button', 'small-btn mapping-add-host', 'Add Host')
      addBtn.type = 'button'
      addBtn.addEventListener('click', () => {
        state.hosts = readHosts()
        state.hosts.push({
          hostKey: randomUuid(),
          matchHostId: '',
          pathPrefix: '',
          transport: 'ssh-stdio',
          sshTarget: '',
          sshHost: '',
          sshPort: 22,
          sshUser: '',
          authMethod: 'agent',
          keyPath: '',
          nodePath: '',
          helperPath: '',
          autoDeployHelper: true,
          allowRoots: '',
          createdAt: Date.now(),
          hasPassword: false,
          hasKeyPassphrase: false
        })
        state.status = ''
        state.error = ''
        render()
      })
      actions.appendChild(addBtn)
      bodyEl.appendChild(actions)
      if (state.error) {
        const err = el('div', 'dialog-error', state.error)
        err.setAttribute('role', 'alert')
        bodyEl.appendChild(err)
      }
      if (state.status) bodyEl.appendChild(el('div', 'dialog-status', state.status))
    }
    const applySnapshot = (result) => {
      if (!result || !result.saved) return
      state.mode = result.mode === 'standard' ? 'standard' : 'helper'
      state.hosts = Array.isArray(result.hosts)
        ? result.hosts.map(hostToUi)
        : []
    }
    await makeModal(
      'Remote Mapping Settings',
      (body) => {
        bodyEl = body
        render()
      },
      [
        { label: 'Cancel', cancel: true, onClick: (resolve) => resolve(null) },
        {
          label: 'Clear',
          kind: 'clear',
          onClick: () => {
            void (async () => {
              try {
                const result = await runtime.request('remote.config', { reset: true })
                if (result && result.saved) {
                  state.mode = 'helper'
                  state.hosts = []
                  state.deployStatus = {}
                  state.status = 'Remote mapping cleared'
                  state.error = ''
                } else {
                  state.status = ''
                  state.error = (result && result.error) || 'Clear failed'
                }
              } catch (error) {
                state.status = ''
                state.error = error && error.message ? error.message : String(error)
              }
              render()
            })()
          }
        },
        {
          label: 'Save',
          kind: 'primary',
          onClick: () => {
            void (async () => {
              const modeSelectEl = bodyEl && bodyEl.querySelector('.mapping-mode')
              const modeValue = modeSelectEl ? modeSelectEl.value : state.mode
              state.mode = modeValue === 'standard' ? 'standard' : 'helper'
              const saved = await saveCurrentMapping(readHosts(), state.mode, readPreviewUpdate())
              if (saved.ok && state.mode === 'helper') {
                const autoHosts = state.hosts.filter((host) => host.autoDeployHelper !== false)
                if (autoHosts.length > 0) {
                  for (const host of autoHosts) {
                    state.deployStatus[host.hostKey] = {
                      kind: 'deploying',
                      message:
                        'Auto-deploying helper to ' +
                        (host.sshHost || host.sshTarget || host.hostKey) +
                        '…'
                    }
                  }
                  render()
                  for (const host of autoHosts) {
                    const current = state.hosts.find((item) => item.hostKey === host.hostKey)
                    if (current) await deployHost(current, { ifNeeded: true })
                  }
                  return
                }
              }
              render()
            })()
          }
        }
      ],
      () => null
    )
  }

  // ---------------------------------------------------------------------------
  // Branch picker / scope prompt / actions used by runtime and rows
  // ---------------------------------------------------------------------------
  async function openBranchPicker(wt) {
    if (!runtime) return
    try {
      const branches = await runtime.loadBranches(wt)
      const ref = await pickRefDialog(branches, runtime.branchLabel(wt, runtime.state.scCache.get(wt.id)))
      if (!ref) return
      await runtime.checkout(wt, ref)
    } catch (error) {
      runtime.setStatus('Error: ' + (error && error.message ? error.message : String(error)))
    }
  }

  async function createBranchDialog(wt) {
    if (!runtime) return
    const values = await promptDialog(
      'Create Branch',
      [{ name: 'name', label: 'Branch name', placeholder: 'feature/my-branch', required: true }],
      'Create Branch'
    )
    if (!values || !values.name.trim()) return
    const ok = await runtime.runGitOp(wt, {
      action: 'create-branch',
      name: values.name.trim(),
      checkout: true
    })
    if (ok) runtime.setStatus(`Created and checked out ${values.name.trim()}`)
  }

  async function promptCustomScope() {
    if (!runtime) return
    const values = await promptDialog(
      'Scope Root',
      [
        {
          name: 'path',
          label: 'Remote scope root (absolute POSIX path)',
          placeholder: '/srv/dev/workspace/sample-workspace',
          required: true
        }
      ],
      'Use Scope Root'
    )
    if (!values || !values.path.trim()) return
    await runtime.useScopeRoot(values.path.trim())
  }

  // ---------------------------------------------------------------------------
  // Row utilities / tree rendering
  // ---------------------------------------------------------------------------
  function statusLabel(code) {
    return UI.statusLabel ? UI.statusLabel(code) : 'Modified'
  }

  const CODE_FILE_EXTS = [
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json5', 'css', 'scss', 'less', 'html', 'htm',
    'xml', 'xhtml', 'svg', 'vue', 'svelte', 'astro', 'py', 'pyw', 'go', 'rs', 'java', 'kt',
    'kts', 'scala', 'c', 'cc', 'cpp', 'cxx', 'h', 'hh', 'hpp', 'hxx', 'cs', 'rb', 'php',
    'pl', 'pm', 'lua', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd', 'sql', 'graphql',
    'gql', 'proto', 'cmake', 'gradle', 'dockerfile', 'makefile', 'mk', 'nix', 'swift',
    'dart', 'r', 'm', 'mm', 'asm', 's', 'v', 'vhd', 'vhdl', 'ipynb', 'vue'
  ]

  function fileIconFor(name) {
    const lower = String(name || '').toLowerCase()
    const base = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower
    const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : ''
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'tif', 'tiff', 'avif'].includes(ext)) {
      return 'file-media'
    }
    if (ext === 'pdf') return 'file-pdf'
    if (['zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'tar'].includes(ext)) return 'file-zip'
    if (['bin', 'exe', 'dll', 'so', 'a', 'o', 'obj', 'class', 'wasm', 'dylib'].includes(ext)) {
      return 'file-binary'
    }
    if (['md', 'mdx', 'markdown'].includes(ext)) return 'markdown'
    if (['json', 'jsonc'].includes(ext)) return 'json'
    if (['csv', 'tsv'].includes(ext)) return 'table'
    if (['txt', 'log', 'ini', 'cfg', 'conf', 'toml', 'env', 'properties', 'rst', 'adoc'].includes(ext)) {
      return 'file-text'
    }
    if (base === 'dockerfile' || base === 'makefile' || base === 'cmakelists.txt') return 'file-code'
    if (CODE_FILE_EXTS.includes(ext)) return 'file-code'
    return 'file'
  }

  // VSCode SCM repository/checkout status-bar icon states:
  // - RepositoryRenderer: repo-selected for the visible focused repo when multiple repos exist.
  // - extensions/git sourceControl.ts: worktree repositories use the `worktree` icon.
  // - extensions/git statusbar.ts: checkout uses git-commit for detached HEAD, git-branch-conflicts,
  //   git-branch-staged-changes, git-branch-changes, or git-branch (staged takes precedence).
  function repoRowIcon(repo) {
    const state = runtime && runtime.state
    if (!state) return 'repo'
    const total = (state.repos ? state.repos.length : 0) +
      (state.otherDirtyRepos ? state.otherDirtyRepos.length : 0) +
      (state.otherRecentRepos ? state.otherRecentRepos.length : 0)
    const focused = (repo.worktrees || []).some((wt) => wt.id === state.focusedId)
    return total > 1 && focused ? 'repo-selected' : 'repo'
  }

  function worktreeRowIcon() {
    return 'worktree'
  }

  function branchStateIcon(wt, sc) {
    if (sc && sc.detached) return 'git-commit'
    if (sc && sc.tag) return 'tag'
    let staged = 0
    let unstaged = 0
    let untracked = 0
    let conflicted = 0
    const counts = (sc && sc.counts) || (wt && wt.counts) || null
    if (counts) {
      staged = counts.staged || 0
      unstaged = counts.unstaged || 0
      untracked = counts.untracked || 0
      conflicted = counts.conflicted || 0
    } else if (sc && Array.isArray(sc.changes)) {
      for (const change of sc.changes) {
        const index = String((change && change.index) || ' ')
        const worktree = String((change && change.worktree) || ' ')
        if (index === 'U' || worktree === 'U' || (index === 'A' && worktree === 'A') || (index === 'D' && worktree === 'D')) {
          conflicted++
          continue
        }
        const untrackedChange = index === '?' || worktree === '?'
        if (untrackedChange) untracked++
        if (!untrackedChange && index !== ' ') staged++
        if (!untrackedChange && worktree !== ' ') unstaged++
      }
    }
    if (conflicted > 0) return 'git-branch-conflicts'
    if (staged > 0) return 'git-branch-staged-changes'
    if (unstaged + untracked > 0) return 'git-branch-changes'
    return 'git-branch'
  }

  function worktreeSyncModel(wt, sc) {
    const syncBusy = runtime.state.syncing.has(wt.id)
    const hasUpstream = Boolean(sc && sc.upstream)
    const publish = Boolean(sc && !sc.detached && sc.branch && !hasUpstream && !syncBusy)
    const behind = (sc && sc.behind) || 0
    const ahead = (sc && sc.ahead) || 0
    if (syncBusy) {
      return {
        syncBusy,
        publish,
        label: '$(sync~spin) Syncing…',
        title: `Synchronizing… (${runtime.syncPlanHint(sc)})`
      }
    }
    if (publish) {
      return { syncBusy, publish, label: '$(cloud-upload)', title: 'Publish Branch' }
    }
    if (hasUpstream && (behind > 0 || ahead > 0)) {
      return {
        syncBusy,
        publish,
        label: `$(sync) ${behind}↓ ${ahead}↑`,
        title: runtime.syncButtonTitle(sc)
      }
    }
    return { syncBusy, publish, label: '$(sync)', title: runtime.syncButtonTitle(sc) }
  }

  function collectTreeFiles(node, out) {
    const files = out || []
    for (const file of node.files || []) files.push(file)
    for (const dir of node.dirs.values()) collectTreeFiles(dir, files)
    return files
  }

  // VSCode SCM tree geometry: depth 0 = repository row, 1 = worktree, 2 = resource group,
  // 3+ = folders/files (compressed folder chains keep their slot; children +1).
  // Row padding-left and every vertical guide are derived from the same base/step so
  // guides always live in the gutter strictly left of the twistie/chevron/icon/text.
  const TREE_BASE_PADDING = 8
  const TREE_INDENT_SIZE = 8
  const TREE_TWISTIE_WIDTH = 16
  const TREE_TWISTIE_GAP = 6
  const TREE_TWISTIE_SLOT_WIDTH = TREE_TWISTIE_WIDTH + TREE_TWISTIE_GAP

  function treeGeometry(depth) {
    const d = Math.max(0, Math.floor(Number(depth) || 0))
    const paddingLeft = TREE_BASE_PADDING + d * TREE_INDENT_SIZE
    const guideOffsets = []
    for (let i = 0; i < d; i++) guideOffsets.push(TREE_BASE_PADDING + i * TREE_INDENT_SIZE)
    return {
      depth: d,
      basePadding: TREE_BASE_PADDING,
      indentSize: TREE_INDENT_SIZE,
      paddingLeft,
      indentLeft: TREE_BASE_PADDING,
      guideCount: d,
      guideOffsets,
      guideWidth: TREE_INDENT_SIZE,
      guideEnd: TREE_BASE_PADDING + d * TREE_INDENT_SIZE,
      twistieLeft: paddingLeft,
      twistieWidth: TREE_TWISTIE_WIDTH,
      twistieGap: TREE_TWISTIE_GAP,
      twistieSlotWidth: TREE_TWISTIE_SLOT_WIDTH,
      contentsLeft: paddingLeft + TREE_TWISTIE_SLOT_WIDTH
    }
  }

  function createTreeRow(row, depth, options) {
    const opts = options || {}
    const geometry = treeGeometry(depth)
    row.dataset.depth = String(geometry.depth)
    row.style.setProperty('--scm-tl-depth', String(geometry.depth))
    const tlRow = el('div', 'monaco-tl-row')
    tlRow.style.paddingLeft = geometry.paddingLeft + 'px'
    const indent = el('div', 'monaco-tl-indent')
    indent.style.left = geometry.indentLeft + 'px'
    if (!opts.noGuides) {
      for (let i = 0; i < geometry.guideCount; i++) {
        const guide = el('div', 'indent-guide')
        guide.style.width = geometry.guideWidth + 'px'
        guide.dataset.level = String(i)
        if (i === geometry.guideCount - 1) guide.classList.add('active')
        indent.appendChild(guide)
      }
    }
    const twistie = el('div', 'monaco-tl-twistie')
    const contents = el('div', 'monaco-tl-contents')
    tlRow.appendChild(indent)
    tlRow.appendChild(twistie)
    tlRow.appendChild(contents)
    row.appendChild(tlRow)
    row.setAttribute(
      'aria-level',
      String(opts.ariaLevel != null ? opts.ariaLevel : geometry.depth + 1)
    )
    if (opts.noTwistie) {
      twistie.classList.add('force-no-twistie')
    } else if (opts.twistie) {
      twistie.classList.add('codicon', 'codicon-tree-item-expanded', 'collapsible')
      twistie.classList.toggle('collapsed', !!opts.collapsed)
      if (opts.twistieClass) twistie.classList.add(opts.twistieClass)
      row.setAttribute('aria-expanded', String(!opts.collapsed))
    }
    return { tlRow, indent, twistie, contents, geometry }
  }

  function makeRowFocusable(row) {
    row.tabIndex = 0
  }

  function tagToolbarActions(toolbar, attrsById) {
    for (const entry of toolbar.actionBar.entries) {
      if (!entry || !entry.label) continue
      const id = entry.action && entry.action.id
      if (id) entry.label.setAttribute('data-action', String(id))
      const attrs = attrsById && attrsById[id]
      if (!attrs) continue
      for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null) continue
        if (key === 'ariaLabel') entry.label.setAttribute('aria-label', String(value))
        else entry.label.setAttribute(key, String(value))
      }
    }
  }

  function estimateTextHeight(text, minHeight) {
    const width = (rootEl && rootEl.clientWidth) || 360
    const charsPerLine = Math.max(18, Math.floor((width - 28) / 6.5))
    const lines = String(text || '')
      .split('\n')
      .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0)
    return Math.max(minHeight || 24, 12 + lines * 17)
  }

  function renderRepoRow(row, item) {
    const repo = item.repo
    row.classList.add('repo-row')
    row.dataset.repoKey = repo.key
    if (repo.hostId && repo.hostId !== 'local') row.classList.add('remote-repo')
    const { contents, twistie } = createTreeRow(row, 0, { twistie: true, collapsed: item.collapsed })
    const provider = el('div', 'scm-provider repo-header')
    if (repo.hostId && repo.hostId !== 'local') provider.classList.add('remote-repo')
    const icon = createIcon(repoRowIcon(repo))
    icon.classList.add('icon')
    provider.appendChild(icon)
    const label = el('div', 'monaco-icon-label')
    const labelContainer = el('div', 'monaco-icon-label-container')
    const nameContainer = el('span', 'monaco-icon-name-container')
    const name = el('a', 'label-name repo-name', repo.name || '')
    name.title = repo.path || repo.name || ''
    nameContainer.appendChild(name)
    labelContainer.appendChild(nameContainer)
    label.appendChild(labelContainer)
    provider.appendChild(label)
    provider.appendChild(el('span', 'spacer'))
    if (repo.totalChanges !== undefined) {
      provider.appendChild(el('span', 'repo-changes', `${repo.totalChanges} changes`))
    }
    if (repo.branchSummary) provider.appendChild(el('span', 'repo-branch', repo.branchSummary))
    const actions = el('div', 'actions')
    const toolbar = new P.Toolbar(actions, {
      orientation: 'horizontal',
      ariaLabel: `Repository ${repo.name || ''} actions`
    })
    toolbar.setActions([
      {
        id: 'repo-graph',
        icon: 'source-control',
        tooltip: 'View Git Graph (repo)',
        class: 'repo-graph-btn',
        run: () => {
          const target = repo.worktrees.find((wt) => wt.isActive) || repo.main || repo.worktrees[0]
          if (target) void runtime.openGraph(repo, target)
        }
      }
    ])
    tagToolbarActions(toolbar, {
      'repo-graph': { 'aria-label': 'View Git Graph (repo ' + String(repo.name) + ')' }
    })
    provider.appendChild(actions)
    contents.appendChild(provider)
    makeRowFocusable(row)
  }

  function renderWorktreeRow(row, item) {
    const { repo, wt } = item
    const state = runtime.state
    row.classList.add('wt-row')
    if (wt.isMain) row.classList.add('main')
    if (wt.isLinkedWorktree) row.classList.add('linked')
    if (wt.isActive) row.classList.add('active')
    if (wt.id === state.focusedId) row.classList.add('focused')
    if (item.expanded) row.classList.add('expanded')
    row.dataset.wtId = wt.id
    row.dataset.wtName = wt.name
    row.dataset.repoKey = repo.key
    const { contents, twistie } = createTreeRow(row, 1, {
      twistie: true,
      collapsed: !item.expanded,
      twistieClass: 'wt-chev'
    })
    contents.classList.add('wt-header')
    const icon = createIcon(worktreeRowIcon())
    icon.classList.add('wt-icon')
    contents.appendChild(icon)
    contents.appendChild(el('span', 'wt-name', wt.name))
    if (wt.isMain) contents.appendChild(el('span', 'wt-badge', 'main'))
    if (wt.isLinkedWorktree) contents.appendChild(el('span', 'wt-badge linked-badge', 'linked'))
    if (wt.isActive) contents.appendChild(el('span', 'current-badge', '当前'))
    contents.appendChild(el('span', 'spacer'))
    const sc = state.scCache.get(wt.id) || null
    const branchName = runtime.branchLabel(wt, sc)
    const dirty = Boolean(sc && sc.changes && sc.changes.length > 0)
    if (wt.counts) {
      const countText = `S${wt.counts.staged} U${wt.counts.unstaged} ?${wt.counts.untracked} C${wt.counts.conflicted}`
      const counts = el('span', 'wt-counts', countText)
      counts.title = `staged ${wt.counts.staged}, unstaged ${wt.counts.unstaged}, untracked ${wt.counts.untracked}, conflicted ${wt.counts.conflicted}`
      contents.appendChild(counts)
    }
    const refreshBusy = state.refreshing.has(wt.id)
    const syncModel = worktreeSyncModel(wt, sc)
    const syncBusy = syncModel.syncBusy
    const syncTitle = syncModel.title
    const syncLabel = syncModel.label
    const actions = el('div', 'actions wt-actions')
    const toolbar = new P.Toolbar(actions, {
      orientation: 'horizontal',
      ariaLabel: 'Source Control actions'
    })
    toolbar.setActions([
      {
        id: 'checkout',
        statusBarAction: true,
        label: `$(${branchStateIcon(wt, sc)}) ${branchName}${dirty ? '*' : ''}`,
        tooltip: 'Checkout Branch/Tag...',
        class: 'branch-btn',
        run: () => {
          void openBranchPicker(wt)
        }
      },
      {
        id: 'sync',
        statusBarAction: true,
        label: syncLabel,
        tooltip: syncTitle,
        enabled: !(syncBusy || refreshBusy),
        class: 'sync-btn' + (syncBusy ? ' syncing' : ''),
        run: () => {
          void runtime.doSync(wt)
        }
      },
      {
        id: 'refresh',
        icon: refreshBusy ? 'refresh~spin' : 'refresh',
        tooltip: 'Refresh',
        enabled: !(refreshBusy || syncBusy),
        class: 'refresh-btn' + (refreshBusy ? ' refreshing' : ''),
        run: () => {
          void runtime.refreshWorktree(wt)
        }
      },
      {
        id: 'graph',
        icon: 'source-control',
        tooltip: 'View Git Graph (git log)',
        run: () => {
          void runtime.openGraph(repo, wt)
        }
      },
      {
        id: 'more',
        icon: 'ellipsis',
        tooltip: 'More Actions...',
        menu: () => adaptMenuItems(getMoreMenuItems(repo, wt, sc))
      }
    ])
    tagToolbarActions(toolbar, {
      sync: { 'aria-busy': syncBusy ? 'true' : 'false', 'aria-label': syncTitle },
      refresh: { 'aria-busy': refreshBusy ? 'true' : 'false', 'aria-label': 'Refresh' }
    })
    contents.appendChild(actions)
    makeRowFocusable(row)
  }

  function renderNoticeRow(row, item) {
    row.classList.add('notice-row')
    if (item.wt) row.dataset.wtId = item.wt.id
    const { contents } = createTreeRow(row, 1, { noTwistie: true, noGuides: true, ariaLevel: 3 })
    const notice = el(
      'div',
      'remote-notice' + (item.kind === 'helper' ? ' remote-helper-notice' : ''),
      item.text
    )
    contents.appendChild(notice)
  }

  function renderInputRow(row, item) {
    const { wt } = item
    const state = runtime.state
    row.classList.add('input-row', 'force-no-hover')
    row.dataset.wtId = wt.id
    const { contents } = createTreeRow(row, 1, { noTwistie: true, noGuides: true, ariaLevel: 3 })
    const sc = state.scCache.get(wt.id)
    const branchName = runtime.branchLabel(wt, sc)
    const placeholder = `Message (Ctrl+Enter to commit on "${branchName}")`
    const scmInput = el('div', 'scm-input')
    const editor = el('div', 'scm-editor')
    const container = el('div', 'scm-editor-container')
    const textarea = el('textarea', 'scm-commit-textarea commit-msg')
    textarea.rows = 1
    textarea.placeholder = placeholder
    textarea.setAttribute('aria-label', placeholder)
    textarea.value = state.messages.get(wt.id) || ''
    textarea.dataset.wtId = wt.id
    textarea.addEventListener('input', () => {
      state.messages.set(wt.id, textarea.value)
    })
    textarea.addEventListener('focus', () => editor.classList.add('synthetic-focus'))
    textarea.addEventListener('blur', () => editor.classList.remove('synthetic-focus'))
    textarea.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        stop(event)
        void runtime.doCommit(wt, textarea.value)
      }
    })
    container.appendChild(textarea)
    editor.appendChild(container)
    const toolbarContainer = el('div', 'scm-editor-toolbar')
    const toolbar = new P.Toolbar(toolbarContainer, {
      orientation: 'horizontal',
      ariaLabel: 'Commit message actions'
    })
    toolbar.setActions([
      {
        id: 'generate-commit-message',
        icon: 'sparkle',
        tooltip: 'Generate Commit Message',
        run: () => {}
      }
    ])
    editor.appendChild(toolbarContainer)
    scmInput.appendChild(editor)
    contents.appendChild(scmInput)
  }

  function renderCommitRow(row, item) {
    const { wt } = item
    const state = runtime.state
    row.classList.add('commit-row-row', 'cursor-default', 'force-no-hover')
    row.dataset.wtId = wt.id
    const { contents } = createTreeRow(row, 1, { noTwistie: true, noGuides: true, ariaLevel: 3 })
    const wrap = el('div', 'commit-row')
    const sc = state.scCache.get(wt.id) || null
    const dirty = Boolean(sc && sc.changes && sc.changes.length > 0)
    const branchName = runtime.branchLabel(wt, sc)
    const commitLabel = branchName ? `Commit Changes on "${branchName}"` : 'Commit Changes'
    const hasStaged = Boolean(sc && UI.splitChanges(sc.changes).staged.length > 0)
    const textValue = () => {
      const editors = Array.from(rootEl.querySelectorAll('textarea.scm-commit-textarea'))
      const current = editors.find((editor) => editor.dataset.wtId === wt.id)
      return current ? current.value : state.messages.get(wt.id) || ''
    }
    const dropdown = new P.ButtonWithDropdown(wrap, {
      label: '$(check) Commit',
      title: commitLabel,
      ariaLabel: commitLabel,
      disabled: !dirty,
      addPrimaryActionToDropdown: false,
      dropdownTitle: 'More Commit Actions...',
      actions: [
        {
          label: 'Commit All Changes',
          icon: 'check',
          enabled: dirty,
          run: () => void runtime.doCommit(wt, textValue(), 'all')
        },
        {
          label: 'Commit Staged Changes',
          icon: 'check',
          enabled: hasStaged,
          run: () => void runtime.doCommit(wt, textValue(), 'staged')
        },
        P.separator(),
        {
          label: 'Commit & Push',
          icon: 'cloud-upload',
          enabled: dirty,
          run: () => void runtime.doCommit(wt, textValue(), undefined, { post: 'push' })
        },
        {
          label: 'Commit & Sync',
          icon: 'sync',
          enabled: dirty,
          run: () => void runtime.doCommit(wt, textValue(), undefined, { post: 'sync' })
        },
        {
          label: 'Amend Last Commit',
          icon: 'edit',
          run: () => void runtime.doCommit(wt, textValue(), hasStaged ? 'staged' : 'all', { amend: true })
        }
      ],
      onClick: () => void runtime.doCommit(wt, textValue())
    })
    dropdown.primaryButton.element.classList.add('commit-btn')
    dropdown.primaryButton.element.setAttribute('aria-label', commitLabel)
    dropdown.primaryButton.element.title = commitLabel
    dropdown.dropdownButton.element.classList.add('commit-menu-btn')
    dropdown.dropdownButton.element.setAttribute('aria-label', 'More Commit Actions...')
    contents.appendChild(wrap)
  }

  function renderEmptyRow(row, item) {
    row.classList.add('empty-row')
    const { contents } = createTreeRow(row, 1, { noTwistie: true, noGuides: true, ariaLevel: 3 })
    contents.appendChild(el('div', item.small ? 'empty small' : 'empty', item.text))
  }

  function renderTruncatedRow(row, item) {
    row.classList.add('truncated-row')
    const { contents } = createTreeRow(row, 1, { noTwistie: true, noGuides: true, ariaLevel: 3 })
    const notice = el('div', 'changes-truncated')
    notice.appendChild(
      el(
        'span',
        'changes-truncated-text',
        `Showing ${item.loaded} of ${item.total} changes (truncated to fit Orca's response limit)`
      )
    )
    if (item.hasMore) {
      const more = el('button', 'small-btn load-more-changes', item.loading ? 'Loading…' : 'Load more')
      more.type = 'button'
      more.title = `Load more changes (${item.remaining} remaining)`
      more.disabled = item.loading
      more.addEventListener('click', (event) => {
        stop(event)
        void runtime.loadMoreSc(item.wt)
      })
      notice.appendChild(more)
    }
    contents.appendChild(notice)
  }

  function groupActionItems(item) {
    const { wt, items, isStaged } = item
    if (isStaged) {
      return [
        {
          id: 'unstage-all',
          icon: 'remove',
          tooltip: 'Unstage All Changes',
          enabled: items.length > 0,
          run: () => void runtime.doStage(wt, undefined, true)
        }
      ]
    }
    return [
      {
        id: 'discard-all',
        icon: 'discard',
        tooltip: 'Discard All Changes',
        enabled: items.length > 0,
        run: () =>
          void runtime.doDiscard(
            wt,
            items.map((change) => change.path)
          )
      },
      {
        id: 'stage-all',
        icon: 'add',
        tooltip: 'Stage All Changes',
        enabled: items.length > 0,
        run: () => void runtime.doStage(wt, undefined, false)
      }
    ]
  }

  function renderGroupRow(row, item) {
    row.classList.add('group-row')
    row.dataset.group = item.group
    row.dataset.wtId = item.wt.id
    const { contents, twistie } = createTreeRow(row, 2, {
      twistie: true,
      collapsed: item.collapsed,
      twistieClass: 'group-chev'
    })
    const group = el('div', 'resource-group')
    group.appendChild(el('span', 'name group-title', item.title))
    const actions = el('div', 'actions')
    const toolbar = new P.Toolbar(actions, {
      orientation: 'horizontal',
      ariaLabel: item.title + ' actions'
    })
    toolbar.setActions(groupActionItems(item))
    group.appendChild(actions)
    const count = el('div', 'count')
    count.appendChild(el('span', 'monaco-count-badge count-pill', String(item.items.length)))
    group.appendChild(count)
    contents.appendChild(group)
    makeRowFocusable(row)
  }

  function resourceActionItems(item) {
    const { wt, isStaged } = item
    const targets = item.type === 'folder' ? item.dirFiles : [item.path]
    if (isStaged) {
      return [
        {
          id: 'unstage',
          icon: 'remove',
          tooltip: 'Unstage Changes',
          enabled: true,
          run: () => void runtime.doStage(wt, targets, true)
        }
      ]
    }
    return [
      {
        id: 'discard',
        icon: 'discard',
        tooltip: 'Discard Changes',
        enabled: true,
        run: () => void runtime.doDiscard(wt, targets)
      },
      {
        id: 'stage',
        icon: 'add',
        tooltip: 'Stage Changes',
        enabled: true,
        run: () => void runtime.doStage(wt, targets, false)
      }
    ]
  }

  function renderResourceLabel(contents, item) {
    const isFolder = item.type === 'folder'
    const code = isFolder ? null : item.code || 'M'
    const resource = el('div', 'resource' + (isFolder ? ' folder' : ' status-' + code))
    const name = el('div', 'name')
    const iconLabel = el('div', 'monaco-icon-label')
    const icon = el(
      'span',
      'monaco-icon-label-iconpath codicon codicon-' + (isFolder ? (item.collapsed ? 'folder' : 'folder-opened') : fileIconFor(item.name))
    )
    icon.setAttribute('aria-hidden', 'true')
    iconLabel.appendChild(icon)
    const labelContainer = el('div', 'monaco-icon-label-container')
    const nameContainer = el('span', 'monaco-icon-name-container')
    const labelName = el('a', 'label-name', isFolder ? item.label : item.name)
    const pathText = isFolder ? item.fullDir : item.path
    const tooltip = isFolder ? pathText : `${pathText} (${item.label})`
    iconLabel.title = tooltip
    labelName.title = tooltip
    nameContainer.appendChild(labelName)
    labelContainer.appendChild(nameContainer)
    iconLabel.appendChild(labelContainer)
    if (!isFolder) {
      const badge = el('span', 'monaco-decoration-badge-content status-' + code)
      badge.title = item.label
      const last = el('span', 'monaco-decoration-badge-last-character', code)
      badge.appendChild(last)
      iconLabel.appendChild(badge)
    }
    const actions = el('div', 'actions')
    const toolbar = new P.Toolbar(actions, {
      orientation: 'horizontal',
      ariaLabel: (isFolder ? item.label : item.name) + ' actions'
    })
    toolbar.setActions(resourceActionItems(item))
    if (!isFolder) iconLabel.insertBefore(actions, iconLabel.lastChild)
    else iconLabel.appendChild(actions)
    name.appendChild(iconLabel)
    resource.appendChild(name)
    contents.appendChild(resource)
  }

  function renderFolderRow(row, item) {
    row.classList.add('folder-row')
    row.dataset.wtId = item.wt.id
    const { contents, twistie } = createTreeRow(row, item.depth, {
      twistie: true,
      collapsed: item.collapsed,
      twistieClass: 'tree-chev'
    })
    renderResourceLabel(contents, item)
    makeRowFocusable(row)
  }

  function renderFileRow(row, item) {
    row.classList.add('file-row')
    row.dataset.wtId = item.wt.id
    row.title = 'View diff'
    const { contents } = createTreeRow(row, item.depth, {})
    renderResourceLabel(contents, item)
    makeRowFocusable(row)
  }

  // ---------------------------------------------------------------------------
  // Context menus
  // ---------------------------------------------------------------------------
  function openFileContextMenuAt(x, y, wt, file, isStaged) {
    const items = [
      {
        label: isStaged ? 'Open Staged Diff' : 'Open Changes (Diff)',
        icon: 'compare-changes',
        action: () => void runtime.openDiffInEditor(wt, file.path, isStaged)
      },
      { separator: true }
    ]
    if (isStaged) {
      items.push({
        label: 'Unstage Changes',
        icon: 'remove',
        action: () => void runtime.doStage(wt, [file.path], true)
      })
    } else {
      items.push({
        label: 'Stage Changes',
        icon: 'add',
        action: () => void runtime.doStage(wt, [file.path], false)
      })
      items.push({
        label: 'Discard Changes',
        icon: 'discard',
        danger: true,
        action: () => void runtime.doDiscard(wt, [file.path])
      })
    }
    items.push(
      { separator: true },
      { label: 'Copy Path', icon: 'copy', action: () => void runtime.copyToClipboard(file.path) }
    )
    openContextMenuAt(x, y, items)
  }

  function openDirContextMenuAt(x, y, wt, dirPath, dirFiles, isStaged, toggleCollapse) {
    const items = [
      {
        label: isStaged ? 'Unstage Changes' : 'Stage Changes',
        icon: isStaged ? 'remove' : 'add',
        disabled: dirFiles.length === 0,
        action: () => void runtime.doStage(wt, dirFiles, isStaged)
      }
    ]
    if (!isStaged) {
      items.push({
        label: 'Discard Changes',
        icon: 'discard',
        danger: true,
        disabled: dirFiles.length === 0,
        action: () => void runtime.doDiscard(wt, dirFiles)
      })
    }
    items.push(
      { separator: true },
      { label: 'Copy Path', icon: 'copy', action: () => void runtime.copyToClipboard(dirPath) },
      { label: 'Collapse/Expand Folder', action: toggleCollapse }
    )
    openContextMenuAt(x, y, items)
  }

  function openGroupContextMenuAt(x, y, wt, items, isStaged, groupName) {
    const files = items.map((item) => item.path)
    const menuItems = [
      {
        label: isStaged ? 'Unstage All Changes' : 'Stage All Changes',
        icon: isStaged ? 'remove' : 'add',
        disabled: files.length === 0,
        action: () => void runtime.doStage(wt, undefined, isStaged)
      }
    ]
    if (!isStaged) {
      menuItems.push({
        label: 'Discard All Changes',
        icon: 'discard',
        danger: true,
        disabled: files.length === 0,
        action: () => void runtime.doDiscard(wt, files)
      })
    }
    menuItems.push(
      { separator: true },
      {
        label: 'Copy All Paths',
        icon: 'copy',
        disabled: files.length === 0,
        action: () => void runtime.copyToClipboard(files.join('\n'))
      },
      { label: 'Collapse/Expand Group', action: () => runtime.toggleGroup(wt, groupName) }
    )
    openContextMenuAt(x, y, menuItems)
  }

  function getMoreMenuItems(repo, wt, sc) {
    const dirty = Boolean(sc && sc.changes && sc.changes.length > 0)
    const split = sc ? UI.splitChanges(sc.changes || []) : { staged: [], unstaged: [] }
    return [
      {
        label: 'Checkout Branch/Tag...',
        icon: branchStateIcon(wt, sc),
        action: () => void openBranchPicker(wt)
      },
      { label: 'Create Branch...', icon: 'plus', action: () => void createBranchDialog(wt) },
      { separator: true },
      { label: 'Pull', icon: 'sync', action: () => void runtime.runGitOp(wt, { action: 'pull' }) },
      { label: 'Push', icon: 'cloud-upload', action: () => void runtime.runGitOp(wt, { action: 'push' }) },
      { label: 'Fetch', icon: 'cloud-download', action: () => void runtime.runGitOp(wt, { action: 'fetch' }) },
      { label: 'Synchronize Changes', icon: 'sync', action: () => void runtime.doSync(wt) },
      { separator: true },
      {
        label: 'Stage All Changes',
        icon: 'add',
        disabled: split.unstaged.length === 0,
        action: () => void runtime.doStage(wt, undefined, false)
      },
      {
        label: 'Unstage All Changes',
        icon: 'remove',
        disabled: split.staged.length === 0,
        action: () => void runtime.doStage(wt, undefined, true)
      },
      {
        label: 'Discard All Changes',
        icon: 'discard',
        danger: true,
        disabled: !dirty,
        action: () =>
          void runtime.doDiscard(
            wt,
            sc ? sc.changes.map((item) => item.path) : []
          )
      },
      {
        label: 'Commit All Changes',
        icon: 'check',
        disabled: !dirty,
        action: () => void runtime.doCommit(wt, runtime.state.messages.get(wt.id) || '', 'all')
      },
      { separator: true },
      {
        label: 'View Git Graph (git log)',
        icon: 'source-control',
        action: () => void runtime.openGraph(repo, wt)
      },
      {
        label: 'Remote Mapping Settings…',
        icon: 'remote-explorer',
        action: () => void openRemoteMappingDialog()
      },
      {
        label: 'Refresh',
        icon: 'refresh',
        action: () => {
          void runtime.loadSc(wt, true).then(() => runtime.notify())
        }
      }
    ]
  }

  // ---------------------------------------------------------------------------
  // Row list building (VirtualList / RowCache-style recycling)
  // ---------------------------------------------------------------------------
  function pushFileRows(rows, repo, wt, groupName, isStaged, tree, treeDepth, dirPath, baseLevel) {
    for (const [initialName, initialDir] of tree.dirs) {
      let dir = initialDir
      const chain = [initialName]
      let fullDir = dirPath ? `${dirPath}/${initialName}` : initialName
      while ((dir.files || []).length === 0 && dir.dirs.size === 1) {
        const nextEntry = dir.dirs.entries().next().value
        if (!nextEntry) break
        chain.push(nextEntry[0])
        dir = nextEntry[1]
        fullDir = `${fullDir}/${nextEntry[0]}`
      }
      const label = chain.join(' / ')
      const collapsed = runtime.isDirCollapsed(wt, groupName, fullDir)
      const dirFiles = collectTreeFiles(dir).map((file) => file.path)
      rows.push({
        type: 'folder',
        repo,
        wt,
        group: groupName,
        isStaged,
        label,
        fullDir,
        dirFiles,
        collapsed,
        depth: baseLevel + treeDepth,
        height: 22
      })
      if (!collapsed) pushFileRows(rows, repo, wt, groupName, isStaged, dir, treeDepth + 1, fullDir, baseLevel)
    }
    for (const file of tree.files || []) {
      rows.push({
        type: 'file',
        repo,
        wt,
        group: groupName,
        isStaged,
        path: file.path,
        name: file.name,
        code: file.code,
        label: file.label,
        depth: baseLevel + treeDepth,
        height: 22
      })
    }
  }

  function pushChangesRows(rows, repo, wt, sc) {
    const changes = sc ? sc.changes || [] : []
    if (!changes.length) {
      rows.push({
        type: 'empty',
        small: true,
        text: sc && sc.error ? 'Changes unavailable' : 'No changes',
        wt,
        depth: 1,
        height: 22
      })
      return
    }
    const total = runtime.scTotalChanges(sc)
    if (sc && (sc.truncated || (typeof sc.nextOffset === 'number' && sc.nextOffset !== null))) {
      const hasMore = sc.nextOffset !== null && sc.nextOffset !== undefined
      rows.push({
        type: 'truncated',
        repo,
        wt,
        loaded: changes.length,
        total,
        remaining: Math.max(0, total - changes.length),
        hasMore,
        nextOffset: sc.nextOffset,
        loading: runtime.state.loadingMore.has(wt.id),
        depth: 1,
        height: 54
      })
    }
    const split = UI.splitChanges(changes)
    const groups = [
      { group: 'staged', title: 'Staged Changes', items: split.staged, isStaged: true },
      { group: 'changes', title: 'Changes', items: split.unstaged, isStaged: false }
    ]
    for (const def of groups) {
      if (!def.items.length) continue
      const collapsed = runtime.isGroupCollapsed(wt, def.group)
      rows.push({
        type: 'group',
        repo,
        wt,
        group: def.group,
        title: def.title,
        items: def.items,
        isStaged: def.isStaged,
        collapsed,
        depth: 2,
        height: 22
      })
      if (collapsed) continue
      const treeItems = def.items.map((item) => {
        const badge = UI.statusBadge(item, def.isStaged)
        return { path: item.path, code: badge.code, label: badge.label }
      })
      const tree = UI.buildFileTree(treeItems)
      pushFileRows(rows, repo, wt, def.group, def.isStaged, tree, 1, '', 2)
    }
  }

  function pushWorktreeRows(rows, repo, wt) {
    const state = runtime.state
    const expanded = runtime.isExpanded(wt)
    rows.push({
      type: 'worktree',
      repo,
      wt,
      expanded,
      depth: 1,
      height: 22
    })
    if (!expanded) return
    const sc = state.scCache.get(wt.id) || null
    if (!state.scCache.has(wt.id) && !state.loading.has(wt.id) && wt.remoteDiscovered !== false) {
      void runtime.loadSc(wt).then(() => runtime.notify())
    }
    if (wt.hostId && wt.hostId !== 'local') {
      const text =
        'Remote helper (SSH): ' +
        String(wt.hostId) +
        ' — git writes run on the remote host through the configured SSH helper.'
      rows.push({
        type: 'notice',
        kind: 'helper',
        text,
        wt,
        height: estimateTextHeight(text, 28)
      })
    }
    if (sc && sc.error) {
      rows.push({
        type: 'notice',
        kind: 'error',
        text: String(sc.error),
        wt,
        height: estimateTextHeight(String(sc.error), 28)
      })
    } else if (wt.remoteDiscovered === false && !sc) {
      const text =
        'Changes are not scanned because this remote workspace is outside the configured mapping pathPrefix/allowRoots; for Orca-managed worktrees, add <home>/orca/workspaces (for example /srv/dev/orca/workspaces) to allowRoots and widen pathPrefix in Remote Mapping Settings… (keep allowRoots explicit and bounded). The current repo/worktree row is still available for View Git Graph.'
      rows.push({
        type: 'notice',
        kind: 'undiscovered',
        text,
        wt,
        height: estimateTextHeight(text, 44)
      })
    }
    rows.push({ type: 'input', repo, wt, depth: 1, height: 36 })
    rows.push({ type: 'commit', repo, wt, depth: 1, height: 36 })
    pushChangesRows(rows, repo, wt, sc)
  }

  function buildRows() {
    const state = runtime.state
    const rows = []
    const pushRepo = (repo) => {
      const collapsed = state.repoCollapsed.has(repo.key)
      rows.push({ type: 'repo', repo, collapsed, depth: 0, height: 22 })
      if (collapsed) return
      for (const wt of repo.worktrees) pushWorktreeRows(rows, repo, wt)
    }
    for (const repo of state.repos) pushRepo(repo)
    if (state.otherDirtyRepos.length > 0) {
      rows.push({
        type: 'other-header',
        group: 'otherDirty',
        count: state.otherDirtyRepos.length,
        collapsed: state.otherDirtyCollapsed,
        height: 24
      })
      if (!state.otherDirtyCollapsed) for (const repo of state.otherDirtyRepos) pushRepo(repo)
    }
    if (state.otherRecentRepos.length > 0) {
      rows.push({
        type: 'other-header',
        group: 'otherRecent',
        count: state.otherRecentRepos.length,
        collapsed: state.otherRecentCollapsed,
        height: 24
      })
      if (!state.otherRecentCollapsed) for (const repo of state.otherRecentRepos) pushRepo(repo)
    }
    return rows
  }

  function renderRow(row, index, item) {
    row.tabIndex = -1
    row.removeAttribute('title')
    row.removeAttribute('data-wt-id')
    row.removeAttribute('data-repo-key')
    row.removeAttribute('data-group')
    row.removeAttribute('data-depth')
    row.style.removeProperty('--scm-tl-depth')
    switch (item.type) {
      case 'repo':
        renderRepoRow(row, item)
        break
      case 'worktree':
        renderWorktreeRow(row, item)
        break
      case 'notice':
        renderNoticeRow(row, item)
        break
      case 'input':
        renderInputRow(row, item)
        break
      case 'commit':
        renderCommitRow(row, item)
        break
      case 'empty':
        renderEmptyRow(row, item)
        break
      case 'truncated':
        renderTruncatedRow(row, item)
        break
      case 'group':
        renderGroupRow(row, item)
        break
      case 'folder':
        renderFolderRow(row, item)
        break
      case 'file':
        renderFileRow(row, item)
        break
      case 'other-header': {
        row.classList.add('other-group-row')
        const label =
          item.group === 'otherDirty'
            ? `其他有未提交修改的仓库 (${item.count}) [${item.collapsed ? '展开' : '收起'}]`
            : `其他最近活跃仓库 (${item.count}) [${item.collapsed ? '展开' : '收起'}]`
        const button = el('button', 'other-dirty-header', label)
        button.type = 'button'
        button.addEventListener('click', (event) => {
          event.stopPropagation()
          if (item.group === 'otherDirty') runtime.toggleOtherDirty()
          else runtime.toggleOtherRecent()
        })
        row.appendChild(button)
        row.setAttribute('aria-expanded', String(!item.collapsed))
        break
      }
      default:
        break
    }
  }

  // ---------------------------------------------------------------------------
  // Static regions: status, scope bar, toast, progress
  // ---------------------------------------------------------------------------
  function renderStatusOnly() {
    if (!statusMain) return
    const state = runtime ? runtime.state : null
    const total = runtime ? runtime.pendingCount() : 0
    statusMain.textContent = `Source Control (Ctrl+Shift+G) — ${runtime ? runtime.formatPendingCount(total) : '0'} pending changes`
    if (statusMsg) statusMsg.textContent = state ? state.statusMessage : ''
  }

  function renderScopeSlot() {
    if (!scopeSlot || !runtime) return
    const state = runtime.state
    scopeSlot.textContent = ''
    if (state.scopeLabel || state.sessionChoices.length > 0) {
      const scopeBar = el('div', 'scope-bar')
      const scopeBtn = el('button', 'scope-btn')
      scopeBtn.type = 'button'
      scopeBtn.title = '选择会话或作用域根'
      scopeBtn.appendChild(el('span', 'scope-prefix', 'Scope'))
      scopeBtn.appendChild(el('span', 'scope-value', state.scopeLabel || '会话'))
      scopeBtn.addEventListener('click', (event) => {
        event.stopPropagation()
        openPanelMenu(scopeBtn, getSessionMenuItems(), { ariaLabel: '会话 / 作用域' })
      })
      scopeBar.appendChild(scopeBtn)
      scopeSlot.appendChild(scopeBar)
      if (state.sessionHint) scopeSlot.appendChild(el('div', 'scope-hint', state.sessionHint))
    }
  }

  function updateToastDock() {
    if (!rootEl || !toastRoot) return
    if (!toastRoot.childElementCount) {
      rootEl.classList.remove('has-toast')
      rootEl.style.removeProperty('--scm-toast-space')
      return
    }
    rootEl.classList.add('has-toast')
    let height = 0
    if (typeof toastRoot.getBoundingClientRect === 'function') {
      const rect = toastRoot.getBoundingClientRect()
      if (rect && typeof rect.height === 'number') height = rect.height
    }
    if (!height) height = toastRoot.offsetHeight || 0
    if (!height) height = 56
    rootEl.style.setProperty('--scm-toast-space', Math.ceil(height) + 'px')
  }

  function renderToast() {
    if (!toastRoot || !runtime) return
    const state = runtime.state
    const toasts =
      Array.isArray(state.toasts) && state.toasts.length > 0
        ? state.toasts.slice()
        : state.toast
          ? [state.toast]
          : []
    toastRoot.textContent = ''
    for (let index = 0; index < toasts.length; index++) {
      const toast = toasts[index]
      if (!toast) continue
      const banner = el('div', 'panel-toast ' + (toast.kind || 'info'))
      banner.dataset.toastIndex = String(index)
      banner.setAttribute('role', toast.kind === 'error' ? 'alert' : 'status')
      const body = el('div', 'toast-body')
      body.appendChild(el('div', 'toast-title', toast.title || ''))
      if (toast.detail) body.appendChild(el('div', 'toast-detail', toast.detail))
      banner.appendChild(body)
      const close = el('button', 'toast-close', '×')
      close.type = 'button'
      close.title = 'Dismiss'
      close.setAttribute('aria-label', 'Dismiss')
      close.addEventListener('click', (event) => {
        event.stopPropagation()
        if (Array.isArray(state.toasts)) {
          const at = state.toasts.indexOf(toast)
          if (at >= 0) state.toasts.splice(at, 1)
          if (state.toasts.length === 0) {
            state.toasts = null
            if (!state.toast) runtime.clearToast()
          }
        } else {
          runtime.clearToast()
        }
        runtime.notify()
      })
      banner.appendChild(close)
      toastRoot.appendChild(banner)
    }
    updateToastDock()
  }

  function updateProgress() {
    if (!progressBar || !runtime) return
    const state = runtime.state
    const busy = state.syncing.size > 0 || state.refreshing.size > 0
    if (busy) {
      if (!progressBar.isActive()) {
        progressBar.show()
        progressBar.infinite()
      }
      progressBar.element.classList.add('busy')
    } else {
      if (progressBar.isActive()) progressBar.stop()
      progressBar.hide()
      progressBar.element.classList.remove('busy')
    }
  }

  function captureFocusedEditor() {
    const active = doc.activeElement
    if (!active || !active.classList || !active.classList.contains('scm-commit-textarea')) return null
    return {
      wtId: active.dataset.wtId || '',
      selectionStart: active.selectionStart,
      selectionEnd: active.selectionEnd
    }
  }

  function restoreFocusedEditor(captured) {
    if (!captured || !captured.wtId) return
    const index = currentRows.findIndex((row) => row.type === 'input' && row.wt && row.wt.id === captured.wtId)
    if (index < 0) return
    if (vlist) {
      const row = vlist.getRowElement(index)
      const textarea = row && row.querySelector('textarea.scm-commit-textarea')
      if (textarea) {
        try {
          textarea.focus()
          if (typeof textarea.setSelectionRange === 'function') {
            const start = captured.selectionStart == null ? textarea.value.length : captured.selectionStart
            const end = captured.selectionEnd == null ? start : captured.selectionEnd
            textarea.setSelectionRange(start, end)
          }
        } catch {
          /* focus restoration is best effort */
        }
      }
    }
  }

  function scrollToWorktree(id) {
    if (!vlist || !id) return
    const index = rowIndexByWt.get(id)
    if (index == null) return
    try {
      vlist.scrollToIndex(index)
    } catch {
      /* ignore */
    }
    const row =
      (typeof vlist.getRowElement === 'function' && vlist.getRowElement(index)) ||
      Array.from(rootEl.querySelectorAll('.monaco-list-row.wt-row')).find(
        (node) => node.dataset.wtId === id
      )
    if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
  }

  // ---------------------------------------------------------------------------
  // Build / render cycle
  // ---------------------------------------------------------------------------
  function build() {
    if (!runtime) return
    const state = runtime.state
    updateCollapseAllButton()
    renderStatusOnly()
    renderScopeSlot()
    renderToast()
    updateProgress()
    if (!bannersSlot) {
      /* layout guard */
    } else {
      bannersSlot.textContent = ''
    }
    const hasRows = state.repos.length > 0
    rootEl.classList.toggle('is-scanning', state.scanning === true && hasRows)
    const showEmptyState = (className, text, role, scanState) => {
      listHost.hidden = true
      emptySlot.hidden = false
      emptySlot.textContent = ''
      emptySlot.dataset.state = scanState
      const node = el('div', 'empty ' + className)
      if (role) node.setAttribute('role', role)
      if (className.includes('scanning-state')) {
        node.setAttribute('aria-live', 'polite')
        const spinner = el('span', 'codicon codicon-loading codicon-modifier-spin scanning-spinner')
        spinner.setAttribute('aria-hidden', 'true')
        node.appendChild(spinner)
        node.appendChild(el('span', 'scanning-text', text))
      } else {
        node.textContent = text
      }
      emptySlot.appendChild(node)
      currentRows = []
      rowIndexByWt = new Map()
      if (vlist) vlist.setItems([], () => 22)
    }
    if (state.scanning && !hasRows) {
      showEmptyState('scanning-state', 'Scanning repositories…', 'status', 'scanning')
      return
    }
    if (state.scanError && !hasRows) {
      showEmptyState('error-state scan-error', 'Error loading repositories: ' + state.scanError, 'alert', 'error')
      return
    }
    if (state.remoteNotice) {
      listHost.hidden = true
      emptySlot.hidden = false
      emptySlot.textContent = ''
      emptySlot.dataset.state = 'notice'
      emptySlot.appendChild(el('div', 'empty remote-notice', state.remoteNotice))
      currentRows = []
      rowIndexByWt = new Map()
      if (vlist) vlist.setItems([], () => 22)
      return
    }
    if (!hasRows) {
      listHost.hidden = true
      emptySlot.hidden = false
      emptySlot.textContent = ''
      emptySlot.dataset.state = 'empty'
      const text =
        state.scopeMode === 'session'
          ? '当前会话尚无未提交修改'
          : state.scopeMode === 'none'
            ? 'No Git worktrees in the focused workspace. Focus a Git workspace or start a worker in one.'
            : 'No git worktrees found.'
      emptySlot.appendChild(el('div', 'empty', text))
      currentRows = []
      rowIndexByWt = new Map()
      if (vlist) vlist.setItems([], () => 22)
      return
    }
    if (bannersSlot) {
      if (state.scanning) {
        const banner = el('div', 'scanning-banner')
        banner.setAttribute('role', 'status')
        const spinner = el('span', 'codicon codicon-loading codicon-modifier-spin scanning-spinner')
        spinner.setAttribute('aria-hidden', 'true')
        banner.appendChild(spinner)
        banner.appendChild(el('span', 'scanning-text', 'Scanning repositories…'))
        bannersSlot.appendChild(banner)
      } else if (state.scanError) {
        const banner = el('div', 'scan-error-banner', 'Error loading repositories: ' + state.scanError)
        banner.setAttribute('role', 'alert')
        bannersSlot.appendChild(banner)
      }
    }
    emptySlot.hidden = true
    emptySlot.textContent = ''
    delete emptySlot.dataset.state
    listHost.hidden = false
    const rows = buildRows()
    currentRows = rows
    rowIndexByWt = new Map()
    rows.forEach((row, index) => {
      if (row.type === 'worktree') rowIndexByWt.set(row.wt.id, index)
    })
    const focusedEditor = captureFocusedEditor()
    if (vlist) vlist.setItems(rows, (row) => row.height || 22)
    restoreFocusedEditor(focusedEditor)
    if (pendingFollowScrollId) {
      const id = pendingFollowScrollId
      pendingFollowScrollId = null
      scrollToWorktree(id)
    }
  }

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------
  function handleRowActivate(item, event) {
    if (!item || !runtime) return
    const target = event && event.target
    if (
      target &&
      target.closest &&
      target.closest('input, textarea, select, button, .monaco-action-bar, .actions, .commit-row, .scm-input')
    ) {
      return
    }
    switch (item.type) {
      case 'repo':
        runtime.toggleRepo(item.repo)
        break
      case 'worktree':
        runtime.toggleSection(item.wt)
        break
      case 'group':
        runtime.toggleGroup(item.wt, item.group)
        break
      case 'folder':
        runtime.toggleDir(item.wt, item.group, item.fullDir)
        break
      case 'file':
        void runtime.openDiffInEditor(item.wt, item.path, item.isStaged)
        break
      default:
        break
    }
  }

  function handleRowContextMenu(item, event) {
    if (!item || !runtime || !event) return
    if (item.type === 'file') {
      event.preventDefault()
      event.stopPropagation()
      openFileContextMenuAt(event.clientX, event.clientY, item.wt, item, item.isStaged)
    } else if (item.type === 'folder') {
      event.preventDefault()
      event.stopPropagation()
      openDirContextMenuAt(event.clientX, event.clientY, item.wt, item.fullDir, item.dirFiles, item.isStaged, () =>
        runtime.toggleDir(item.wt, item.group, item.fullDir)
      )
    } else if (item.type === 'group') {
      event.preventDefault()
      event.stopPropagation()
      openGroupContextMenuAt(event.clientX, event.clientY, item.wt, item.items, item.isStaged, item.group)
    }
  }

  function handleListKeyDown(event) {
    const target = event.target
    if (
      target &&
      target.closest &&
      target.closest('input, textarea, select, button, .monaco-action-bar, .actions, .commit-row, .scm-input')
    ) {
      return
    }
    const rowEl = target && target.closest ? target.closest('.monaco-list-row') : null
    if (!rowEl || !runtime || !vlist) return
    const index = Number(rowEl.dataset.index)
    const item = currentRows[index]
    if (event.key === 'Enter' || event.key === ' ') {
      if (!item) return
      if (['repo', 'worktree', 'group', 'folder', 'file'].includes(item.type)) {
        stop(event)
        handleRowActivate(item, event)
      }
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
    const interactive = Array.from(vlist.rendered.values()).filter((row) => row.tabIndex === 0)
    if (!interactive.length) return
    let current = interactive.indexOf(doc.activeElement)
    if (current < 0) current = interactive.indexOf(rowEl)
    if (current < 0) current = 0
    let next = current
    if (event.key === 'ArrowDown') next = Math.min(interactive.length - 1, current + 1)
    else if (event.key === 'ArrowUp') next = Math.max(0, current - 1)
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = interactive.length - 1
    stop(event)
    try {
      interactive[next].focus()
    } catch {
      /* ignore */
    }
  }

  function setupList() {
    if (vlist || !listHost) return
    vlist = new P.VirtualList(listHost, {
      role: 'tree',
      rowRole: 'treeitem',
      ariaLabel: 'Source Control',
      renderRow: (row, index, item) => renderRow(row, index, item),
      onRowClick: (index, event, item) => handleRowActivate(item, event),
      onRowContextMenu: (index, event, item) => handleRowContextMenu(item, event),
      onKeyDown: (event) => handleListKeyDown(event)
    })
  }

  function setupProgress() {
    const host = progressSlot || bannersSlot || rootEl
    if (!host || progressBar) return
    progressBar = new P.ProgressBar(host, { ariaLabel: 'Source Control progress' })
    progressBar.hide()
  }

  function createRuntime() {
    runtime = R.create({
      orca: root.orca,
      ui: UI,
      onRender: () => build(),
      onStatus: () => renderStatusOnly(),
      onFollow: (id) => {
        pendingFollowScrollId = id
        scrollToWorktree(id)
        pendingFollowScrollId = null
      },
      onTheme: (scheme) => syncTheme(scheme),
      confirmDiscard: (title, message, label) => confirmDialog(title, message, label)
    })
  }

  function init() {
    if (runtime) return Promise.resolve(runtime)
    setupTheme()
    setupTopbar()
    setupList()
    setupProgress()
    setupPopupDismissal()
    createRuntime()
    if (menuLayer) menuLayer.hidden = true
    build()
    if (toastRoot && typeof root.ResizeObserver === 'function' && !toastResizeObserver) {
      try {
        toastResizeObserver = new root.ResizeObserver(() => updateToastDock())
        toastResizeObserver.observe(toastRoot)
      } catch {
        toastResizeObserver = null
      }
    }
    return runtime
      .init()
      .then(() => {
        build()
        return runtime
      })
      .catch((error) => {
        const message = error && error.message ? error.message : String(error)
        runtime.setStatus('Error: ' + message)
        build()
        return runtime
      })
  }

  U.panelApp = {
    init,
    build,
    syncTheme,
    treeGeometry,
    getRuntime: () => runtime,
    getList: () => vlist
  }
})()
