(() => {
  const UI = window.UICore
  const ICON = {
    chevDown:
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3.5 5.5L8 10l4.5-4.5"/></svg>',
    chevRight:
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5.5 3.5L10 8l-4.5 4.5"/></svg>',
    repo: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2 3.5h4l1.2 1.5H14v8.5H2z"/><path d="M2 7h12"/></svg>',
    branch:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="4.5" cy="3.5" r="1.7"/><circle cx="4.5" cy="12.5" r="1.7"/><circle cx="11.5" cy="5.5" r="1.7"/><path d="M4.5 5.2v5.6M11.5 7.2c0 2.4-7 1.1-7 3.6"/></svg>',
    folder:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2 4.5A1.5 1.5 0 013.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0114 6v5.5a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 11.5z"/></svg>',
    file: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M4 1.5h5l3 3V14.5H4z"/><path d="M9 1.5v3h3"/></svg>',
    sync: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 7.5a5 5 0 019.2-2.6M13 8.5A5 5 0 013.8 11.1"/><path d="M12.5 2.5v3h-3M3.5 13.5v-3h3"/></svg>',
    refresh:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M13.5 8a5.5 5.5 0 10-1.6 3.9"/><path d="M13.5 3.5v3h-3"/></svg>',
    graph:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="4" cy="8" r="1.4"/><circle cx="12" cy="4" r="1.4"/><circle cx="12" cy="12" r="1.4"/><path d="M5.4 8h2l3.2-3M7.4 8l3.2 3"/></svg>',
    more: '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="3" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="13" cy="8" r="1.1"/></svg>',
    plus: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 3v10M3 8h10"/></svg>',
    minus: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 8h10"/></svg>',
    discard:
      '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.5 8.5h6l.5-8.5"/></svg>',
    sparkle:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M8 1.5l1.3 3.9 3.9 1.3-3.9 1.3L8 11.9 6.7 8 2.8 6.7l3.9-1.3z"/></svg>',
    check: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 8.5l3 3 6.5-7"/></svg>',
    collapseAll:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 6l5-3 5 3M3 10l5 3 5-3"/></svg>',
    expandAll:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 5l5 3 5-3M3 11l5-3 5 3"/></svg>'
  }

  /** Orca plugin.request default timeout is 30s; network git ops may take longer (max 120s). */
  const REMOTE_NETWORK_REQUEST_TIMEOUT_MS = 120000

  let repos = []
  let focusedId = null
  let lastFollowedId = null
  const expandedSections = new Set()
  const collapsedSections = new Set()
  const repoCollapsed = new Set()
  const groupCollapsed = new Map()
  const dirCollapsed = new Set()
  const scCache = new Map()
  const messages = new Map()
  const loading = new Set()
  const loadingPromises = new Map()
  const syncing = new Set()
  const refreshing = new Set()
  const loadingMore = new Set()
  let statusMessage = ''
  let scopeMode = 'none'
  let remoteNotice = ''
  let scopeLabel = ''
  let sessionChoices = []
  let selectedSessionKey = null
  let sessionHint = ''
  let otherDirtyRepos = []
  let otherDirtyCollapsed = true
  let otherRecentRepos = []
  let otherRecentCollapsed = true
  let persistedSessionKey = ''
  let persistedScopeRoot = ''
  let toast = null
  let toastTimer = null
  let scanning = true
  let scanError = ''
  let hasLoadedOnce = false
  let graphScopePin = null
  let lastHostContextKey
  let focusCheckSeq = 0

  const rootEl = document.getElementById('root')
  const statusMain = document.getElementById('status-main')
  const statusMsg = document.getElementById('status-msg')
  const menuLayer = document.getElementById('menu-layer')
  const modalRoot = document.getElementById('modal-root')

  function el(tag, cls, text) {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }

  function iconSpan(cls, svg) {
    const span = el('span', cls)
    span.innerHTML = svg
    return span
  }

  function fileKindOf(name) {
    const ext = String(name || '')
      .toLowerCase()
      .split('.')
      .pop()
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp'].indexOf(ext) !== -1) return 'image'
    if (['csv', 'tsv'].indexOf(ext) !== -1) return 'csv'
    if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'cpp', 'cc', 'c', 'h', 'hpp', 'java', 'go', 'rs', 'cs', 'sql', 'sh', 'ps1'].indexOf(ext) !== -1) return 'code'
    if (['json', 'yml', 'yaml', 'toml', 'ini'].indexOf(ext) !== -1) return 'config'
    if (['md', 'txt', 'rst'].indexOf(ext) !== -1) return 'text'
    return 'file'
  }

  function fileIconSvg(name) {
    const kind = fileKindOf(name)
    if (kind === 'image') {
      return '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><circle cx="5.5" cy="6" r="1"/><path d="M3 12l3.2-3.2 2 2L10.5 8l2.5 4"/></svg>'
    }
    if (kind === 'csv') {
      return '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="2" y="2.5" width="12" height="11" rx="1"/><path d="M2 6h12M2 9.5h12M6 2.5v11M10 2.5v11"/></svg>'
    }
    if (kind === 'code') {
      return '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4M9 3l-2 10"/></svg>'
    }
    if (kind === 'config') {
      return '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3M6 7.5h4M6 10h4"/></svg>'
    }
    if (kind === 'text') {
      return '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3M6 8h4M6 10.5h4M6 5.5h2"/></svg>'
    }
    return ICON.file
  }

  function iconButton(cls, title, svg, onClick) {
    const btn = el('button', cls)
    btn.type = 'button'
    btn.title = title
    btn.setAttribute('aria-label', title)
    btn.innerHTML = svg
    if (onClick) btn.addEventListener('click', onClick)
    return btn
  }

  function setStatus(text) {
    statusMessage = text || ''
    renderStatus()
  }

  function clearToast() {
    if (toastTimer) {
      clearTimeout(toastTimer)
      toastTimer = null
    }
    toast = null
  }

  function setToast(kind, title, detail) {
    if (toastTimer) {
      clearTimeout(toastTimer)
      toastTimer = null
    }
    toast = { kind, title, detail: detail || '' }
    if (kind !== 'error' && kind !== 'progress') {
      toastTimer = setTimeout(() => {
        toastTimer = null
        toast = null
        build()
      }, 12000)
      const timer = toastTimer
      if (timer && typeof timer.unref === 'function') timer.unref()
    }
    build()
  }

  function scTotalChanges(data) {
    if (!data) return 0
    if (typeof data.totalChanges === 'number' && Number.isFinite(data.totalChanges)) {
      return Math.max(0, Math.floor(data.totalChanges))
    }
    if (data.counts && typeof data.counts.total === 'number' && Number.isFinite(data.counts.total)) {
      return Math.max(0, Math.floor(data.counts.total))
    }
    return Array.isArray(data.changes) ? data.changes.length : 0
  }

  function formatPendingCount(total) {
    if (!Number.isFinite(total) || total <= 0) return '0'
    const n = Math.floor(total)
    if (n > 9999999) return `${Math.floor(n / 1000000)}M+`
    return String(n)
  }

  function renderStatus() {
    let total = 0
    for (const repo of repos) {
      for (const wt of repo.worktrees) {
        const data = scCache.get(wt.id)
        if (data) total += scTotalChanges(data)
        else if (typeof wt.dirtyCount === 'number') total += wt.dirtyCount
      }
    }
    statusMain.textContent = `Source Control (Ctrl+Shift+G) — ${formatPendingCount(total)} pending changes`
    statusMsg.textContent = statusMessage
  }

  function hostLabel(hostId) {
    if (!hostId || hostId === 'local') return 'local'
    if (String(hostId).startsWith('ssh:')) return 'SSH'
    if (String(hostId).startsWith('runtime:')) return 'remote'
    return String(hostId)
  }

  function findWorktree(id) {
    for (const repo of repos) {
      for (const wt of repo.worktrees) {
        if (wt.id === id) return { repo, wt }
      }
    }
    return null
  }

  function worktreeLabel(wt) {
    for (const repo of repos) {
      if (repo.key === wt.repoKey || repo.worktrees.some((item) => item.id === wt.id)) {
        return repo.name && repo.name !== wt.name ? `${repo.name} / ${wt.name}` : repo.name || wt.name || 'repo'
      }
    }
    return wt.name || wt.repoKey || 'worktree'
  }

  function syncButtonTitle(sc) {
    if (sc && sc.upstream) {
      const behind = sc.behind || 0
      const ahead = sc.ahead || 0
      if (behind > 0) {
        return `Pull ${behind} commit${behind === 1 ? '' : 's'} from ${sc.upstream}`
      }
      if (ahead > 0) {
        return `Push ${ahead} commit${ahead === 1 ? '' : 's'} to ${sc.upstream}`
      }
      return `Synchronize Changes (${sc.upstream})`
    }
    return 'Synchronize Changes'
  }

  function syncPlanHint(sc) {
    if (!sc || !sc.upstream) return 'pushing new branch (set upstream)'
    const ahead = sc.ahead || 0
    const behind = sc.behind || 0
    if (ahead > 0 && behind === 0) return `pushing ${ahead} commit${ahead === 1 ? '' : 's'}`
    if (behind > 0) return `fetching + fast-forwarding ${behind} commit${behind === 1 ? '' : 's'} (push skipped if nothing ahead)`
    return 'fetching upstream (push skipped if nothing ahead)'
  }

  function formatSyncStages(stages) {
    if (!Array.isArray(stages) || stages.length === 0) return ''
    return stages
      .map((stage) => {
        const name = stage && stage.name ? String(stage.name) : 'stage'
        const detail = stage && stage.detail ? String(stage.detail) : ''
        if (stage && stage.skipped) return `${name} skipped${detail ? ` (${detail})` : ''}`
        const ms = stage && typeof stage.durationMs === 'number' ? ` ${Math.round(stage.durationMs)}ms` : ''
        return `${name}${ms}${detail ? ` (${detail})` : ''}`
      })
      .join(' · ')
  }
  function branchLabel(wt, sc) {
    if (sc && sc.branch) return sc.branch
    if (wt.branch) return wt.branch
    if (sc && sc.detached && sc.head) return sc.head.slice(0, 8)
    if (sc && sc.head) return sc.head.slice(0, 8)
    return 'detached'
  }

  function isExpanded(wt) {
    if (collapsedSections.has(wt.id)) return false
    if (expandedSections.has(wt.id)) return true
    if (wt.autoExpand === false) return false
    return wt.isMain
  }

  function toggleSection(wt) {
    if (isExpanded(wt)) {
      collapsedSections.add(wt.id)
      expandedSections.delete(wt.id)
      build()
    } else {
      collapsedSections.delete(wt.id)
      expandedSections.add(wt.id)
      build()
    }
  }

  function toggleRepo(repo) {
    if (repoCollapsed.has(repo.key)) repoCollapsed.delete(repo.key)
    else repoCollapsed.add(repo.key)
    persistCollapsedRepos()
    build()
  }

  function persistCollapsedRepos() {
    try {
      const value = [...repoCollapsed]
      Promise.resolve(orca.storage.set('sourceControl.collapsedRepos', value)).catch(() => {})
    } catch {
      /* storage is best effort */
    }
  }

  function groupKey(wt, group) {
    return `${wt.id}:${group}`
  }

  function isGroupCollapsed(wt, group) {
    return groupCollapsed.get(groupKey(wt, group)) === true
  }

  function toggleGroup(wt, group) {
    const key = groupKey(wt, group)
    groupCollapsed.set(key, !isGroupCollapsed(wt, group))
    build()
  }

  function dirKey(wt, group, dirPath) {
    return `${wt.id}:${group}:${dirPath}`
  }

  function build() {
    rootEl.textContent = ''
    updateCollapseAllButton()
    if (scanning && !repos.length) {
      const loading = el('div', 'empty scanning-state')
      loading.setAttribute('role', 'status')
      loading.setAttribute('aria-live', 'polite')
      loading.appendChild(el('span', 'scanning-text', 'Scanning repositories…'))
      rootEl.appendChild(loading)
      renderStatus()
      return
    }
    if (scanError && !repos.length) {
      const failed = el('div', 'empty error-state scan-error', 'Error loading repositories: ' + scanError)
      failed.setAttribute('role', 'alert')
      rootEl.appendChild(failed)
      renderStatus()
      return
    }
    if (remoteNotice) {
      rootEl.appendChild(el('div', 'empty remote-notice', remoteNotice))
      renderStatus()
      return
    }
    if (scopeLabel || sessionChoices.length > 0) {
      const scopeBar = el('div', 'scope-bar')
      const scopeBtn = el('button', 'scope-btn')
      scopeBtn.type = 'button'
      scopeBtn.title = '选择会话或作用域根'
      scopeBtn.appendChild(el('span', 'scope-prefix', 'Scope'))
      scopeBtn.appendChild(el('span', 'scope-value', scopeLabel || '会话'))
      scopeBtn.addEventListener('click', (event) => {
        event.stopPropagation()
        openSessionMenu(scopeBtn)
      })
      scopeBar.appendChild(scopeBtn)
      rootEl.appendChild(scopeBar)
      if (sessionHint) rootEl.appendChild(el('div', 'scope-hint', sessionHint))
    }
    if (toast) {
      const banner = el('div', 'panel-toast ' + (toast.kind || 'info'))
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
        clearToast()
        build()
      })
      banner.appendChild(close)
      rootEl.appendChild(banner)
    }
    if (!repos.length) {
      rootEl.appendChild(
        el(
          'div',
          'empty',
          scopeMode === 'session'
            ? '当前会话尚无未提交修改'
            : scopeMode === 'none'
              ? 'No Git worktrees in the focused workspace. Focus a Git workspace or start a worker in one.'
              : 'No git worktrees found.'
        )
      )
      renderStatus()
      return
    }
    for (const repo of repos) rootEl.appendChild(renderRepoGroup(repo))
    if (otherDirtyRepos.length > 0) {
      const other = el('div', 'repo-group other-dirty-group')
      const header = el('button', 'other-dirty-header')
      header.type = 'button'
      header.textContent = `其他有未提交修改的仓库 (${otherDirtyRepos.length}) [${otherDirtyCollapsed ? '展开' : '收起'}]`
      header.addEventListener('click', (event) => {
        event.stopPropagation()
        otherDirtyCollapsed = !otherDirtyCollapsed
        build()
      })
      other.appendChild(header)
      if (!otherDirtyCollapsed) {
        for (const repo of otherDirtyRepos) other.appendChild(renderRepoGroup(repo))
      }
      rootEl.appendChild(other)
    }
    if (otherRecentRepos.length > 0) {
      const other = el('div', 'repo-group other-recent-group')
      const header = el('button', 'other-dirty-header')
      header.type = 'button'
      header.textContent = `其他最近活跃仓库 (${otherRecentRepos.length}) [${otherRecentCollapsed ? '展开' : '收起'}]`
      header.addEventListener('click', (event) => {
        event.stopPropagation()
        otherRecentCollapsed = !otherRecentCollapsed
        build()
      })
      other.appendChild(header)
      if (!otherRecentCollapsed) {
        for (const repo of otherRecentRepos) other.appendChild(renderRepoGroup(repo))
      }
      rootEl.appendChild(other)
    }
    renderStatus()
  }

  function renderRepoGroup(repo) {
    const group = el('div', 'repo-group')
    group.dataset.repoKey = repo.key
    if (repo.hostId && repo.hostId !== 'local') group.classList.add('remote-repo')
    const collapsed = repoCollapsed.has(repo.key)
    const header = el('div', 'repo-header')
    header.appendChild(iconSpan('repo-chev', collapsed ? ICON.chevRight : ICON.chevDown))
    header.appendChild(iconSpan('repo-icon', ICON.repo))
    header.appendChild(el('span', 'repo-name', repo.name))
    header.appendChild(el('span', 'spacer'))
    if (repo.totalChanges !== undefined) {
      header.appendChild(el('span', 'repo-changes', `${repo.totalChanges} changes`))
    }
    if (repo.branchSummary) {
      header.appendChild(el('span', 'repo-branch', repo.branchSummary))
    }
    const repoGraphBtn = iconButton('tb-btn repo-graph-btn', 'View Git Graph (repo)', ICON.graph, (event) => {
      event.stopPropagation()
      const target = repo.worktrees.find((wt) => wt.isActive) || repo.main || repo.worktrees[0]
      if (target) void openGraph(repo, target)
    })
    repoGraphBtn.setAttribute('aria-label', 'View Git Graph (repo ' + String(repo.name) + ')')
    header.appendChild(repoGraphBtn)
    header.addEventListener('click', () => toggleRepo(repo))
    group.appendChild(header)
    if (!collapsed) {
      const children = el('div', 'repo-children')
      for (const wt of repo.worktrees) children.appendChild(renderSection(repo, wt))
      group.appendChild(children)
    }
    return group
  }

  function renderSection(repo, wt) {
    const isExpandedNow = isExpanded(wt)
    const section = el(
      'div',
      'wt-section' +
        (wt.isMain ? ' main' : '') +
        (wt.isLinkedWorktree ? ' linked' : '') +
        (isExpandedNow ? ' expanded' : '') +
        (wt.id === focusedId ? ' focused' : '') +
        (wt.isActive ? ' active' : '')
    )
    section.dataset.wtId = wt.id
    section.dataset.wtName = wt.name
    section.dataset.repoKey = repo.key
    const header = el('div', 'wt-header')

    const chev = iconButton('wt-chev', isExpandedNow ? 'Collapse' : 'Expand', isExpandedNow ? ICON.chevDown : ICON.chevRight, (event) => {
      event.stopPropagation()
      toggleSection(wt)
    })
    header.appendChild(chev)
    header.appendChild(iconSpan('wt-icon', ICON.branch))
    header.appendChild(el('span', 'wt-name', wt.name))
    if (wt.isMain) header.appendChild(el('span', 'wt-badge', 'main'))
    if (wt.isLinkedWorktree) header.appendChild(el('span', 'wt-badge linked-badge', 'linked'))
    if (wt.isActive) header.appendChild(el('span', 'current-badge', '当前'))
    header.appendChild(el('span', 'spacer'))

    const sc = scCache.get(wt.id) || null
    const branchName = branchLabel(wt, sc)
    const dirty = Boolean(sc && sc.changes && sc.changes.length > 0)

    const branchBtn = el('button', 'tb-btn branch-btn')
    branchBtn.type = 'button'
    branchBtn.title = 'Checkout Branch/Tag...'
    branchBtn.setAttribute('aria-label', 'Checkout Branch/Tag...')
    branchBtn.appendChild(iconSpan('branch-icon', ICON.branch))
    branchBtn.appendChild(el('span', 'branch-label', branchName + (dirty ? '*' : '')))
    branchBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      void openBranchPicker(wt)
    })
    header.appendChild(branchBtn)
    if (wt.counts) {
      const countText = `S${wt.counts.staged} U${wt.counts.unstaged} ?${wt.counts.untracked} C${wt.counts.conflicted}`
      const counts = el('span', 'wt-counts', countText)
      counts.title = `staged ${wt.counts.staged}, unstaged ${wt.counts.unstaged}, untracked ${wt.counts.untracked}, conflicted ${wt.counts.conflicted}`
      header.appendChild(counts)
    }

    const syncBtn = el('button', 'tb-btn sync-btn')
    syncBtn.type = 'button'
    const syncBusy = syncing.has(wt.id)
    const refreshBusy = refreshing.has(wt.id)
    const syncTitle = syncBusy ? `Synchronizing… (${syncPlanHint(sc)})` : syncButtonTitle(sc)
    syncBtn.title = syncTitle
    syncBtn.setAttribute('aria-label', syncTitle)
    syncBtn.disabled = syncBusy || refreshBusy
    syncBtn.setAttribute('aria-busy', syncBusy ? 'true' : 'false')
    if (syncBusy) syncBtn.classList.add('syncing')
    syncBtn.innerHTML = ICON.sync
    if (syncBusy) {
      syncBtn.appendChild(el('span', 'sync-counts', 'Syncing…'))
    } else if (sc && sc.upstream && ((sc.behind || 0) > 0 || (sc.ahead || 0) > 0)) {
      syncBtn.appendChild(el('span', 'sync-counts', `${sc.behind || 0}↓ ${sc.ahead || 0}↑`))
    }
    syncBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      void doSync(wt)
    })
    header.appendChild(syncBtn)

    const refreshBtn = iconButton(
      'tb-btn refresh-btn' + (refreshBusy ? ' refreshing' : ''),
      'Refresh',
      ICON.refresh,
      (event) => {
      event.stopPropagation()
      void refreshWorktree(wt)
    })
    refreshBtn.disabled = refreshBusy || syncBusy
    refreshBtn.setAttribute('aria-busy', refreshBusy ? 'true' : 'false')
    header.appendChild(refreshBtn)

    const graphBtn = iconButton('tb-btn', 'View Git Graph (git log)', ICON.graph, (event) => {
      event.stopPropagation()
      void openGraph(repo, wt)
    })
    header.appendChild(graphBtn)

    const moreBtn = iconButton('tb-btn', 'More Actions...', ICON.more, (event) => {
      event.stopPropagation()
      openMoreMenu(repo, wt, moreBtn, sc)
    })
    header.appendChild(moreBtn)

    if (!wt.isMain) {
      header.addEventListener('click', (event) => {
        if (event.target === header || event.target === chev) toggleSection(wt)
      })
    }
    section.appendChild(header)
    if (!isExpandedNow) return section

    const body = el('div', 'wt-body')
    if (wt.hostId && wt.hostId !== 'local') {
      const helperNotice = el(
        'div',
        'remote-notice remote-helper-notice',
        'Remote helper (SSH): ' + String(wt.hostId) + ' — git writes run on the remote host through the configured SSH helper.'
      )
      body.appendChild(helperNotice)
    }
    if (sc && sc.error) {
      body.appendChild(el('div', 'remote-notice', sc.error))
    } else if (wt.remoteDiscovered === false && !sc) {
      body.appendChild(
        el(
          'div',
          'remote-notice',
          'Changes are not scanned because this remote workspace is outside the configured mapping pathPrefix/allowRoots; for Orca-managed worktrees, add <home>/orca/workspaces (for example /srv/dev/orca/workspaces) to allowRoots and widen pathPrefix in Remote Mapping Settings… (keep allowRoots explicit and bounded). The current repo/worktree row is still available for View Git Graph.'
        )
      )
    }
    const inputWrap = el('div', 'commit-input-wrap')
    const textarea = document.createElement('textarea')
    textarea.className = 'commit-msg'
    textarea.rows = 1
    textarea.placeholder = `Message (Ctrl+Enter to commit on "${branchName}")`
    textarea.value = messages.get(wt.id) || ''
    textarea.addEventListener('input', () => messages.set(wt.id, textarea.value))
    textarea.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault()
        void doCommit(wt, textarea.value)
      }
    })
    inputWrap.appendChild(textarea)
    const sparkle = iconSpan('sparkle', ICON.sparkle)
    sparkle.title = 'Generate Commit Message'
    inputWrap.appendChild(sparkle)
    body.appendChild(inputWrap)

    const commitRow = el('div', 'commit-row')
    const commitLabel = branchName ? `Commit Changes on "${branchName}"` : 'Commit Changes'
    const commitBtn = el('button', 'commit-btn')
    commitBtn.type = 'button'
    commitBtn.title = commitLabel
    commitBtn.disabled = !dirty
    const commitIcon = el('span', 'commit-icon')
    commitIcon.innerHTML = ICON.check
    commitBtn.appendChild(commitIcon)
    commitBtn.appendChild(el('span', 'commit-label', commitLabel))
    commitBtn.addEventListener('click', () => void doCommit(wt, textarea.value))
    commitRow.appendChild(commitBtn)

    const commitMenuBtn = el('button', 'commit-menu-btn')
    commitMenuBtn.type = 'button'
    commitMenuBtn.title = 'More Commit Actions...'
    commitMenuBtn.setAttribute('aria-label', 'More Commit Actions...')
    commitMenuBtn.textContent = '▾'
    commitMenuBtn.disabled = !dirty
    commitMenuBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      const hasStaged = sc && UI.splitChanges(sc.changes).staged.length > 0
      openMenu(commitMenuBtn, [
        {
          label: 'Commit All Changes',
          disabled: !dirty,
          action: () => void doCommit(wt, textarea.value, 'all')
        },
        {
          label: 'Commit Staged Changes',
          disabled: !hasStaged,
          action: () => void doCommit(wt, textarea.value, 'staged')
        },
        { separator: true },
        {
          label: 'Commit & Push',
          disabled: !dirty,
          action: () => void doCommit(wt, textarea.value, undefined, { post: 'push' })
        },
        {
          label: 'Commit & Sync',
          disabled: !dirty,
          action: () => void doCommit(wt, textarea.value, undefined, { post: 'sync' })
        },
        {
          label: 'Amend Last Commit',
          action: () => void doCommit(wt, textarea.value, hasStaged ? 'staged' : 'all', { amend: true })
        }
      ])
    })
    commitRow.appendChild(commitMenuBtn)
    body.appendChild(commitRow)

    body.appendChild(renderChanges(wt, sc))
    section.appendChild(body)
    return section
  }

  async function openDiffInEditor(wt, file, staged) {
    try {
      setStatus(`Opening diff: ${file}…`)
      const result = await orca.plugin.request('sc.openDiff', {
        workspaceId: wt.id,
        repoKey: wt.repoKey,
        repoName: wt.name,
        path: wt.path,
        file,
        staged: Boolean(staged),
        hostId: wt.hostId
      })
      const visible = Boolean(result && result.opened && result.visible !== false)
      if (visible) {
        setStatus(`Opened diff in editor: ${file}`)
      } else {
        const reason =
          (result && result.reason) ||
          (result && result.visible === false
            ? 'The diff tab opened in a hidden/remote window and is not visible here.'
            : 'Cannot open diff')
        setStatus(`Cannot open diff: ${file} — ${reason}`)
        setToast('error', `无法打开差异：${file}`, reason)
      }
    } catch (error) {
      const message = error && error.message ? error.message : String(error)
      setStatus(`Error: ${message}`)
      setToast('error', `无法打开差异：${file}`, message)
    }
  }
  function collectTreeFiles(node, out) {
    const files = out || []
    for (const file of node.files || []) files.push(file)
    for (const dir of node.dirs.values()) collectTreeFiles(dir, files)
    return files
  }

  function renderTreeNodes(container, node, depth, wt, group, isStaged, dirPath) {
    for (const [initialName, initialDir] of node.dirs) {
      let dir = initialDir
      const chain = [initialName]
      let fullDir = dirPath ? `${dirPath}/${initialName}` : initialName
      // Compact single-child folder chains like VSCode's Source Control tree.
      while ((dir.files || []).length === 0 && dir.dirs.size === 1) {
        const nextEntry = dir.dirs.entries().next().value
        if (!nextEntry) break
        chain.push(nextEntry[0])
        dir = nextEntry[1]
        fullDir = `${fullDir}/${nextEntry[0]}`
      }
      const name = chain.join(' / ')
      const key = dirKey(wt, group, fullDir)
      const collapsed = dirCollapsed.has(key)
      const row = el('div', 'tree-row dir')
      row.style.paddingLeft = `${6 + depth * 12}px`
      row.appendChild(iconSpan('tree-chev', collapsed ? ICON.chevRight : ICON.chevDown))
      row.appendChild(iconSpan('tree-icon', ICON.folder))
      row.appendChild(el('span', 'tree-name', name))
      row.title = fullDir
      row.appendChild(el('span', 'spacer'))
      const actions = el('div', 'row-actions')
      const dirFiles = collectTreeFiles(dir).map((file) => file.path)
      if (!isStaged) {
        actions.appendChild(
          iconButton('tb-btn row-action', 'Discard Changes', ICON.discard, (event) => {
            event.stopPropagation()
            void doDiscard(wt, dirFiles)
          })
        )
        actions.appendChild(
          iconButton('tb-btn row-action', 'Stage Changes', ICON.plus, (event) => {
            event.stopPropagation()
            void doStage(wt, dirFiles, false)
          })
        )
      } else {
        actions.appendChild(
          iconButton('tb-btn row-action', 'Unstage Changes', ICON.minus, (event) => {
            event.stopPropagation()
            void doStage(wt, dirFiles, true)
          })
        )
      }
      row.appendChild(actions)
      row.addEventListener('click', (event) => {
        if (event.target.closest && event.target.closest('.row-action')) return
        if (dirCollapsed.has(key)) dirCollapsed.delete(key)
        else dirCollapsed.add(key)
        build()
      })
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        event.stopPropagation()
        openDirContextMenu(event, wt, fullDir, dirFiles, isStaged, () => {
          if (dirCollapsed.has(key)) dirCollapsed.delete(key)
          else dirCollapsed.add(key)
          build()
        })
      })
      container.appendChild(row)
      if (!collapsed) renderTreeNodes(container, dir, depth + 1, wt, group, isStaged, fullDir)
    }
    for (const file of node.files) {
      const row = el('div', 'tree-row file')
      row.style.paddingLeft = `${20 + depth * 12}px`
      row.appendChild(iconSpan('tree-icon file-kind-' + fileKindOf(file.name), fileIconSvg(file.name)))
      row.appendChild(el('span', 'tree-name', file.name))
      row.appendChild(el('span', 'spacer'))
      const actions = el('div', 'row-actions')
      if (!isStaged) {
        actions.appendChild(
          iconButton('tb-btn row-action', 'Discard Changes', ICON.discard, (event) => {
            event.stopPropagation()
            void doDiscard(wt, [file.path])
          })
        )
        actions.appendChild(
          iconButton('tb-btn row-action', 'Stage Changes', ICON.plus, (event) => {
            event.stopPropagation()
            void doStage(wt, [file.path], false)
          })
        )
      } else {
        actions.appendChild(
          iconButton('tb-btn row-action', 'Unstage Changes', ICON.minus, (event) => {
            event.stopPropagation()
            void doStage(wt, [file.path], true)
          })
        )
      }
      row.appendChild(actions)
      const badge = el('span', `tree-status status-${file.code}`, file.code)
      badge.title = file.label
      row.appendChild(badge)
      row.classList.add('clickable')
      row.tabIndex = 0
      row.title = 'View diff'
      row.addEventListener('click', (event) => {
        if (event.target.closest && event.target.closest('.row-action')) return
        void openDiffInEditor(wt, file.path, isStaged)
      })
      row.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          void openDiffInEditor(wt, file.path, isStaged)
        }
      })
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        event.stopPropagation()
        openFileContextMenu(event, wt, file, isStaged)
      })
      container.appendChild(row)
    }
  }

  function openFileContextMenu(event, wt, file, isStaged) {
    const items = [
      {
        label: isStaged ? 'Open Staged Diff' : 'Open Changes (Diff)',
        action: () => void openDiffInEditor(wt, file.path, isStaged)
      },
      { separator: true }
    ]
    if (isStaged) {
      items.push({
        label: 'Unstage Changes',
        action: () => void doStage(wt, [file.path], true)
      })
    } else {
      items.push({
        label: 'Stage Changes',
        action: () => void doStage(wt, [file.path], false)
      })
      items.push({
        label: 'Discard Changes',
        danger: true,
        action: () => void doDiscard(wt, [file.path])
      })
    }
    items.push(
      { separator: true },
      { label: 'Copy Path', action: () => void copyToClipboardPanel(file.path) }
    )
    openMenuAt(event.clientX, event.clientY, items)
  }

  function openDirContextMenu(event, wt, dirPath, dirFiles, isStaged, toggleCollapse) {
    const items = [
      {
        label: isStaged ? 'Unstage Changes' : 'Stage Changes',
        disabled: dirFiles.length === 0,
        action: () => void doStage(wt, dirFiles, isStaged)
      }
    ]
    if (!isStaged) {
      items.push({
        label: 'Discard Changes',
        danger: true,
        disabled: dirFiles.length === 0,
        action: () => void doDiscard(wt, dirFiles)
      })
    }
    items.push(
      { separator: true },
      { label: 'Copy Path', action: () => void copyToClipboardPanel(dirPath) },
      { label: 'Collapse/Expand Folder', action: toggleCollapse }
    )
    openMenuAt(event.clientX, event.clientY, items)
  }

  function openGroupContextMenu(event, wt, items, isStaged, groupName) {
    const files = items.map((item) => item.path)
    openMenuAt(event.clientX, event.clientY, [
      {
        label: isStaged ? 'Unstage All Changes' : 'Stage All Changes',
        disabled: files.length === 0,
        action: () => void doStage(wt, undefined, isStaged)
      },
      ...(isStaged
        ? []
        : [
            {
              label: 'Discard All Changes',
              danger: true,
              disabled: files.length === 0,
              action: () => void doDiscard(wt, files)
            }
          ]),
      { separator: true },
      {
        label: 'Copy All Paths',
        disabled: files.length === 0,
        action: () => void copyToClipboardPanel(files.join('\n'))
      },
      { label: 'Collapse/Expand Group', action: () => toggleGroup(wt, groupName) }
    ])
  }

  async function copyToClipboardPanel(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const area = document.createElement('textarea')
        area.value = text
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        area.remove()
      }
      setStatus('Copied to clipboard')
    } catch (error) {
      setStatus('Copy failed: ' + (error && error.message ? error.message : String(error)))
    }
  }

  function renderChangesGroup(wt, title, items, isStaged) {
    const groupName = isStaged ? 'staged' : 'changes'
    const collapsed = isGroupCollapsed(wt, groupName)
    const group = el('div', 'changes-group')
    const header = el('div', 'group-header')
    const chev = iconButton('group-chev', collapsed ? 'Expand' : 'Collapse', collapsed ? ICON.chevRight : ICON.chevDown, (event) => {
      event.stopPropagation()
      toggleGroup(wt, groupName)
    })
    header.appendChild(chev)
    header.appendChild(el('span', 'group-title', title))
    header.appendChild(el('span', 'count-pill', String(items.length)))
    header.appendChild(el('span', 'spacer'))
    const actions = el('div', 'group-actions')
    if (!isStaged) {
      actions.appendChild(
        iconButton('tb-btn', 'Discard All Changes', ICON.discard, () => {
          void doDiscard(
            wt,
            items.map((item) => item.path)
          )
        })
      )
      actions.appendChild(
        iconButton('tb-btn', 'Stage All Changes', ICON.plus, () => void doStage(wt, undefined, false))
      )
    } else {
      actions.appendChild(
        iconButton('tb-btn', 'Unstage All Changes', ICON.minus, () => void doStage(wt, undefined, true))
      )
    }
    header.appendChild(actions)
    header.addEventListener('click', (event) => {
      if (event.target.closest && event.target.closest('.group-actions')) return
      toggleGroup(wt, groupName)
    })
    header.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      event.stopPropagation()
      openGroupContextMenu(event, wt, items, isStaged, groupName)
    })
    group.appendChild(header)

    if (!collapsed) {
      const tree = el('div', 'file-tree')
      const treeItems = items.map((item) => {
        const badge = UI.statusBadge(item, isStaged)
        return { path: item.path, code: badge.code, label: badge.label }
      })
      renderTreeNodes(tree, UI.buildFileTree(treeItems), 0, wt, groupName, isStaged, '')
      group.appendChild(tree)
    }
    return group
  }

  function renderChanges(wt, sc) {
    const wrap = el('div', 'changes')
    const changes = sc ? sc.changes || [] : []
    if (!changes.length) {
      wrap.appendChild(el('div', 'empty small', sc && sc.error ? 'Changes unavailable' : 'No changes'))
      return wrap
    }
    const total = scTotalChanges(sc)
    if (sc && (sc.truncated || (typeof sc.nextOffset === 'number' && sc.nextOffset !== null))) {
      const notice = el('div', 'changes-truncated')
      notice.appendChild(
        el(
          'span',
          'changes-truncated-text',
          `Showing ${changes.length} of ${total} changes (truncated to fit Orca's response limit)`
        )
      )
      if (sc.nextOffset !== null && sc.nextOffset !== undefined) {
        const more = el('button', 'small-btn load-more-changes', 'Load more')
        more.type = 'button'
        more.title = `Load more changes (${Math.max(0, total - changes.length)} remaining)`
        more.disabled = loadingMore.has(wt.id)
        if (loadingMore.has(wt.id)) more.textContent = 'Loading…'
        more.addEventListener('click', (event) => {
          event.stopPropagation()
          void loadMoreSc(wt)
        })
        notice.appendChild(more)
      }
      wrap.appendChild(notice)
    }
    const split = UI.splitChanges(changes)
    if (split.unstaged.length) wrap.appendChild(renderChangesGroup(wt, 'Changes', split.unstaged, false))
    if (split.staged.length) wrap.appendChild(renderChangesGroup(wt, 'Staged Changes', split.staged, true))
    return wrap
  }

  async function loadSc(wt, force) {
    if (!wt) return
    if (!force && scCache.has(wt.id)) return
    while (loadingPromises.has(wt.id)) {
      const active = loadingPromises.get(wt.id)
      try {
        await active
      } catch {
        /* previous load already reported its error */
      }
      if (!force && scCache.has(wt.id)) return
    }
    if (!force && scCache.has(wt.id)) return
    const task = (async () => {
      try {
        const data = await orca.plugin.request(
          'sc.data',
          {
            workspaceId: wt.id,
            repoKey: wt.repoKey,
            repoName: wt.name,
            path: wt.path,
            hostId: wt.hostId
          },
          { timeoutMs: REMOTE_NETWORK_REQUEST_TIMEOUT_MS }
        )
        scCache.set(wt.id, data)
      } catch (error) {
        scCache.set(wt.id, null)
        setStatus('git error: ' + (error && error.message ? error.message : String(error)))
      }
    })()
    loading.add(wt.id)
    loadingPromises.set(wt.id, task)
    try {
      await task
    } finally {
      loading.delete(wt.id)
      if (loadingPromises.get(wt.id) === task) loadingPromises.delete(wt.id)
    }
  }

  async function loadMoreSc(wt) {
    if (!wt || loadingMore.has(wt.id)) return
    const current = scCache.get(wt.id)
    if (!current || current.nextOffset === null || current.nextOffset === undefined) return
    loadingMore.add(wt.id)
    build()
    try {
      const data = await orca.plugin.request(
        'sc.data',
        {
          workspaceId: wt.id,
          repoKey: wt.repoKey,
          repoName: wt.name,
          path: wt.path,
          hostId: wt.hostId,
          offset: current.nextOffset
        },
        { timeoutMs: REMOTE_NETWORK_REQUEST_TIMEOUT_MS }
      )
      const existing = scCache.get(wt.id) || current
      const merged = [...(existing.changes || []), ...(data.changes || [])]
      scCache.set(wt.id, {
        ...data,
        changes: merged,
        offset: typeof existing.offset === 'number' ? existing.offset : 0,
        limit: typeof existing.limit === 'number' ? existing.limit : data.limit,
        totalChanges: scTotalChanges(data),
        counts: data.counts || existing.counts,
        truncated: Boolean(data.truncated || (data.nextOffset !== null && data.nextOffset !== undefined))
      })
      setStatus(`Loaded ${merged.length} of ${scTotalChanges(data)} changes`)
    } catch (error) {
      setStatus('git error: ' + (error && error.message ? error.message : String(error)))
    } finally {
      loadingMore.delete(wt.id)
      build()
    }
  }

  async function doStage(wt, files, unstage) {
    try {
        const result = await orca.plugin.request(unstage ? 'sc.unstage' : 'sc.stage', {
          workspaceId: wt.id,
          path: wt.path,
          files,
          hostId: wt.hostId
        })
      setStatus(result.ok ? (unstage ? 'Unstaged changes' : 'Staged changes') : result.reason || 'git operation failed')
      await loadSc(wt, true)
      build()
    } catch (error) {
      setStatus('Error: ' + (error && error.message ? error.message : String(error)))
    }
  }

  async function doDiscard(wt, files) {
    const list = files && files.length ? files : null
    const label = list ? `${list.length} file${list.length === 1 ? '' : 's'}` : 'all changes'
    const ok = await confirmDialog(
      'Discard Changes',
      `Are you sure you want to discard changes to ${label}? This action cannot be undone.`,
      'Discard Changes'
    )
    if (!ok) return
    try {
        const result = await orca.plugin.request('sc.discard', {
          workspaceId: wt.id,
          path: wt.path,
          hostId: wt.hostId,
          ...(list ? { files: list } : {})
        })
      setStatus(result.ok ? 'Discarded changes' : result.reason || 'Discard failed')
      await loadSc(wt, true)
      build()
    } catch (error) {
      setStatus('Error: ' + (error && error.message ? error.message : String(error)))
    }
  }

  async function doCommit(wt, text, explicitMode, options) {
    const opts = options || {}
    const message = text !== undefined ? text : messages.get(wt.id) || ''
    if (!opts.amend && !message.trim()) {
      setStatus('Commit message is empty')
      return
    }
    const sc = scCache.get(wt.id)
    const hasStaged = Boolean(sc && UI.splitChanges(sc.changes).staged.length > 0)
    const mode = explicitMode || (hasStaged ? 'staged' : 'all')
    setStatus(opts.amend ? 'Amending…' : 'Committing…')
    try {
        const result = await orca.plugin.request('sc.commit', {
          workspaceId: wt.id,
          path: wt.path,
          hostId: wt.hostId,
          message,
          mode,
          ...(opts.amend ? { amend: true } : {})
        })
      if (result.committed) {
        messages.set(wt.id, '')
        setStatus((opts.amend ? 'Amended ' : 'Committed ') + (result.hash ? result.hash.slice(0, 7) : ''))
        if (opts.post === 'push') {
          const pushed = await orca.plugin.request(
            'git.op',
            {
              path: wt.path,
              workspaceId: wt.id,
              hostId: wt.hostId,
              action: 'push'
            },
            { timeoutMs: REMOTE_NETWORK_REQUEST_TIMEOUT_MS }
          )
          setStatus(pushed.ok ? 'Committed and pushed' : pushed.reason || 'Commit succeeded; push failed')
        } else if (opts.post === 'sync') {
          const synced = await orca.plugin.request(
            'sc.sync',
            {
              workspaceId: wt.id,
              path: wt.path,
              hostId: wt.hostId
            },
            { timeoutMs: REMOTE_NETWORK_REQUEST_TIMEOUT_MS }
          )
          setStatus(synced.ok ? 'Committed and synchronized' : synced.reason || 'Commit succeeded; sync failed')
        }
        await loadSc(wt, true)
        build()
      } else {
        setStatus(result.reason || (opts.amend ? 'Amend failed' : 'Commit failed'))
      }
    } catch (error) {
      setStatus('Error: ' + (error && error.message ? error.message : String(error)))
    }
  }

  async function refreshWorktree(wt) {
    if (!wt || refreshing.has(wt.id) || syncing.has(wt.id)) return
    refreshing.add(wt.id)
    build()
    try {
      await loadSc(wt, true)
    } finally {
      refreshing.delete(wt.id)
      build()
    }
  }

  async function runGitOp(wt, input) {
    const op = input && input.action ? input.action : 'git'
    const tracked = ['pull', 'fetch', 'push', 'sync'].includes(op)
    if (tracked && (syncing.has(wt.id) || refreshing.has(wt.id))) return false
    const label = worktreeLabel(wt)
    if (tracked) {
      syncing.add(wt.id)
      setStatus(`${op}…`)
      setToast('progress', `正在执行 ${op}：${label}…`, wt.hostId && wt.hostId !== 'local' ? `Remote helper (SSH): ${wt.hostId}` : '')
      build()
    }
    try {
      const result = await orca.plugin.request(
        'git.op',
        {
          path: wt.path,
          workspaceId: wt.id,
          hostId: wt.hostId,
          ...input
        },
        tracked ? { timeoutMs: REMOTE_NETWORK_REQUEST_TIMEOUT_MS } : undefined
      )
      if (tracked) {
        syncing.delete(wt.id)
        build()
      }
      if (tracked) await loadSc(wt, true)
      if (tracked) build()
      if (result.ok) {
        if (!tracked || statusMessage === `${op}…`) setStatus(`${op} done`)
        if (tracked) {
          setToast('success', `${op} 完成：${label}`, result.output ? String(result.output).trim() : '已刷新 ahead/behind 和 Changes')
        }
      } else {
        const reason = result.reason || `${op} failed`
        if (!tracked || statusMessage === `${op}…`) setStatus(reason)
        if (tracked) setToast('error', `${op} 失败：${label}`, reason)
      }
      if (!tracked && result.ok) {
        await loadSc(wt, true)
        build()
      }
      return result.ok
    } catch (error) {
      if (tracked) {
        syncing.delete(wt.id)
        build()
      }
      const message = error && error.message ? error.message : String(error)
      if (!tracked || statusMessage === `${op}…`) setStatus('Error: ' + message)
      if (tracked) {
        setToast('error', `${op} 出错：${label}`, message)
        try {
          await loadSc(wt, true)
          build()
        } catch {
          /* ignore refresh failure */
        }
      }
      return false
    }
  }

  async function doSync(wt) {
    if (syncing.has(wt.id) || refreshing.has(wt.id)) return
    const label = worktreeLabel(wt)
    const before = scCache.get(wt.id) || null
    const action = syncButtonTitle(before)
    syncing.add(wt.id)
    setStatus('Synchronizing…')
    setToast(
      'progress',
      `正在同步 ${label}…`,
      `${action}\n${syncPlanHint(before)}${wt.hostId && wt.hostId !== 'local' ? `\nRemote helper (SSH): ${wt.hostId}` : ''}`
    )
    build()
    try {
      const result = await orca.plugin.request(
        'sc.sync',
        {
          workspaceId: wt.id,
          path: wt.path,
          hostId: wt.hostId
        },
        { timeoutMs: REMOTE_NETWORK_REQUEST_TIMEOUT_MS }
      )
      // Clear the busy spinner immediately when the network sync finishes, even if
      // post-sync Changes refresh still runs in the background.
      syncing.delete(wt.id)
      if (result && result.ok) {
        const hasSummary = typeof result.ahead === 'number' && typeof result.behind === 'number'
        if (hasSummary) {
          const cached = scCache.get(wt.id)
          if (cached) {
            scCache.set(wt.id, {
              ...cached,
              ...(typeof result.upstream === 'string' || result.upstream === null ? { upstream: result.upstream } : {}),
              ahead: result.ahead,
              behind: result.behind,
              ...(typeof result.head === 'string' || result.head === null ? { head: result.head } : {})
            })
          }
          build()
          const fresh = scCache.get(wt.id) || null
          const summary = `ahead ${result.ahead} / behind ${result.behind}`
          const refresh = `已刷新 ${result.upstream || (fresh && fresh.upstream) || 'upstream'}（${summary}）`
          const stageText = formatSyncStages(result.stages)
          const detailParts = []
          const outputText = result.output ? String(result.output).trim() : ''
          if (stageText) detailParts.push(stageText)
          else if (outputText) detailParts.push(outputText)
          detailParts.push(refresh)
          const needsRefresh = result.workingTreeChanged !== false || !cached
          if (needsRefresh) detailParts.push('正在后台刷新 Changes…')
          setStatus(needsRefresh ? 'Refreshing Changes…' : 'Synchronized')
          setToast('success', `已同步 ${label}`, detailParts.join('\n'))
          if (needsRefresh) {
            void loadSc(wt, true)
              .then(() => {
                build()
                if (statusMessage === 'Refreshing Changes…') setStatus('Synchronized')
              })
              .catch((error) => {
                if (statusMessage === 'Refreshing Changes…') {
                  setStatus('Sync refresh failed: ' + (error && error.message ? error.message : String(error)))
                }
              })
          }
          return
        }
        // Older result shape without sync summary: refresh first, then report.
        build()
        await loadSc(wt, true)
        build()
        const fresh = scCache.get(wt.id) || null
        const refresh = fresh
          ? `已刷新 ${fresh.upstream || 'upstream'}（ahead ${fresh.ahead || 0} / behind ${fresh.behind || 0}）`
          : '已刷新 sc.data'
        if (statusMessage === 'Synchronizing…') setStatus('Synchronized')
        setToast(
          'success',
          `已同步 ${label}`,
          `${result.output ? String(result.output).trim() : action}\n${refresh}`
        )
      } else {
        const reason = (result && result.reason) || 'Sync failed'
        build()
        if (statusMessage === 'Synchronizing…') setStatus('Sync failed: ' + reason)
        setToast('error', `同步失败：${label}`, reason)
        // Reconcile state after a failed network/write attempt without holding
        // the busy spinner or the error toast on the status scan.
        void loadSc(wt, true)
          .then(() => build())
          .catch(() => {})
      }
    } catch (error) {
      syncing.delete(wt.id)
      build()
      const message = error && error.message ? error.message : String(error)
      if (statusMessage === 'Synchronizing…') setStatus('Sync error: ' + message)
      setToast('error', `同步出错：${label}`, message)
      try {
        await loadSc(wt, true)
        build()
      } catch {
        /* ignore refresh failure */
      }
    }
  }

  function isGraphScopePinned() {
    if (!graphScopePin) return false
    if (Date.now() < graphScopePin.until) return true
    graphScopePin = null
    return false
  }

  function focusContextKey(context) {
    if (!context || typeof context !== 'object') return 'none'
    const workspaceId = typeof context.workspaceId === 'string' ? context.workspaceId : ''
    const displayName = typeof context.displayName === 'string' ? context.displayName : ''
    const branch = typeof context.branch === 'string' ? context.branch : ''
    if (!workspaceId && !displayName && !branch) return 'none'
    return `${workspaceId}|${displayName}|${branch}`
  }

  async function readHostFocusContext() {
    try {
      if (!orca.host || typeof orca.host.call !== 'function') return undefined
      const context = await orca.host.call('workspace.readContext', {})
      if (context === null) return null
      if (context && typeof context === 'object') return context
      return undefined
    } catch {
      return undefined
    }
  }

  async function pinScopeForGraphOpen() {
    if (scopeMode !== 'session' || !selectedSessionKey) return null
    if (persistedSessionKey || persistedScopeRoot) return null
    const key = String(selectedSessionKey)
    const previous = {
      persistedSessionKey,
      persistedScopeRoot,
      selectedSessionKey
    }
    persistedSessionKey = key
    graphScopePin = { key, previous, until: Date.now() + 2500 }
    try {
      await orca.storage.set('sourceControl.sessionKey', key)
    } catch {
      /* storage is best effort */
    }
    return { key, previous }
  }

  async function releaseScopePinOnFailure(pin) {
    if (!pin) return
    if (persistedSessionKey === pin.key) {
      persistedSessionKey = pin.previous.persistedSessionKey
      persistedScopeRoot = pin.previous.persistedScopeRoot
      selectedSessionKey = pin.previous.selectedSessionKey
      try {
        if (pin.previous.persistedSessionKey) {
          await orca.storage.set('sourceControl.sessionKey', pin.previous.persistedSessionKey)
        } else {
          await orca.storage.delete('sourceControl.sessionKey')
        }
      } catch {
        /* storage is best effort */
      }
    }
    if (graphScopePin && graphScopePin.key === pin.key) graphScopePin = null
  }

  async function openGraph(repo, wt) {
    const label = repo && wt && repo.name !== wt.name ? `${repo.name} / ${wt.name}` : repo ? repo.name : wt ? wt.name : 'repo'
    const scopePin = await pinScopeForGraphOpen()
    try {
      setStatus('Opening Git Graph…')
      const result = await orca.plugin.request('graph.open', {
        workspaceId: wt.id,
        repoKey: wt.repoKey,
        repoName: repo.name,
        hostId: wt.hostId,
        path: wt.path,
        branch: wt.branch
      })
      if (result.opened) {
        if (scopePin && graphScopePin && graphScopePin.key === scopePin.key) {
          graphScopePin.until = Date.now() + 1500
        }
        const remote = Boolean(wt.hostId && wt.hostId !== 'local')
        const focused = !focusedId || wt.id === focusedId
        const detailParts = []
        if (result.path) detailParts.push(String(result.path))
        if (result.bridged) {
          detailParts.push('已在当前窗口打开 Git Graph 标签页；远程数据通过 helper 加载。')
        } else if (remote && !focused && !result.visible) {
          detailParts.push(
            '远程工作区的 Git Graph 标签页已打开；当前窗口显示的是其他工作区，切换到该远程工作区即可查看。'
          )
        }
        setStatus('Opened Git Graph')
        setToast('success', `已打开 Git Graph：${label}`, detailParts.join('\n'))
      } else {
        await releaseScopePinOnFailure(scopePin)
        const reason = result.reason || 'unknown error'
        const unregistered =
          Boolean(wt.workspaceKnown === false) || String(wt.id || '').startsWith('remote-worktree:')
        setStatus('Cannot open graph: ' + reason)
        setToast(
          'error',
          unregistered
            ? `无法打开 Git Graph：${label}（远程仓库未注册为 Orca 工作区）`
            : `无法打开 Git Graph：${label}`,
          reason
        )
      }
    } catch (error) {
      await releaseScopePinOnFailure(scopePin)
      const message = error && error.message ? error.message : String(error)
      setStatus('Error: ' + message)
      setToast('error', `无法打开 Git Graph：${label}`, message)
    }
  }

  async function openBranchPicker(wt) {
    try {
        const result = await orca.plugin.request('git.branches', {
          path: wt.path,
          workspaceId: wt.id,
          hostId: wt.hostId
        })
      const branches = result.branches || []
      const ref = await pickRefDialog(branches, branchLabel(wt, scCache.get(wt.id)))
      if (!ref) return
        const checkout = await orca.plugin.request('sc.checkout', {
          workspaceId: wt.id,
          path: wt.path,
          hostId: wt.hostId,
          ref
        })
      setStatus(checkout.ok ? `Checked out ${ref}` : checkout.reason || 'Checkout failed')
      await loadSc(wt, true)
      build()
    } catch (error) {
      setStatus('Error: ' + (error && error.message ? error.message : String(error)))
    }
  }

  async function createBranchDialog(wt) {
    const values = await promptDialog(
      'Create Branch',
      [{ name: 'name', label: 'Branch name', placeholder: 'feature/my-branch', required: true }],
      'Create Branch'
    )
    if (!values || !values.name.trim()) return
    const ok = await runGitOp(wt, {
      action: 'create-branch',
      name: values.name.trim(),
      checkout: true
    })
    if (ok) setStatus(`Created and checked out ${values.name.trim()}`)
  }

  function openMoreMenu(repo, wt, anchor, sc) {
    const dirty = Boolean(sc && sc.changes && sc.changes.length > 0)
    const split = sc ? UI.splitChanges(sc.changes || []) : { staged: [], unstaged: [] }
    openMenu(anchor, [
      { label: 'Checkout Branch/Tag...', action: () => void openBranchPicker(wt) },
      { label: 'Create Branch...', action: () => void createBranchDialog(wt) },
      { separator: true },
      { label: 'Pull', action: () => void runGitOp(wt, { action: 'pull' }) },
      { label: 'Push', action: () => void runGitOp(wt, { action: 'push' }) },
      { label: 'Fetch', action: () => void runGitOp(wt, { action: 'fetch' }) },
      { label: 'Synchronize Changes', action: () => void doSync(wt) },
      { separator: true },
      {
        label: 'Stage All Changes',
        disabled: split.unstaged.length === 0,
        action: () => void doStage(wt, undefined, false)
      },
      {
        label: 'Unstage All Changes',
        disabled: split.staged.length === 0,
        action: () => void doStage(wt, undefined, true)
      },
      {
        label: 'Discard All Changes',
        danger: true,
        disabled: !dirty,
        action: () =>
          void doDiscard(
            wt,
            sc ? sc.changes.map((item) => item.path) : []
          )
      },
      {
        label: 'Commit All Changes',
        disabled: !dirty,
        action: () => void doCommit(wt, messages.get(wt.id) || '', 'all')
      },
      { separator: true },
      { label: 'View Git Graph (git log)', action: () => void openGraph(repo, wt) },
      { label: 'Remote Mapping Settings…', action: () => void openRemoteMappingDialog() },
      {
        label: 'Refresh',
        action: () => {
          void loadSc(wt, true).then(build)
        }
      }
    ])
  }

  function openViewsMenu(anchor) {
    openMenu(anchor, [
      {
        label: 'Refresh All',
        action: () => {
          for (const repo of repos) {
            for (const wt of repo.worktrees) scCache.delete(wt.id)
          }
          for (const repo of otherDirtyRepos) {
            for (const wt of repo.worktrees) scCache.delete(wt.id)
          }
          void refresh(false, true)
        }
      },
      {
        label: allReposCollapsed() ? 'Expand All Repositories' : 'Collapse All Repositories',
        action: () => toggleCollapseAll()
      },
      { separator: true },
      {
        label: 'Open Git Graph for Focused Worktree',
        disabled: !focusedId,
        action: () => {
          const found = focusedId ? findWorktree(focusedId) : null
          if (found) void openGraph(found.repo, found.wt)
        }
      }
    ])
  }

  function openSessionMenu(anchor) {
    const items = [
      {
        label: (selectedSessionKey ? '' : '✓ ') + '自动（跟随当前聚焦工作区）',
        action: () => void selectSession('')
      }
    ]
    if (sessionChoices.length > 0) {
      items.push({ separator: true })
      items.push({ title: '会话 / 作用域' })
      for (const choice of sessionChoices) {
        items.push({
          label: (choice.key === selectedSessionKey ? '✓ ' : '') + choice.label,
          action: () => void selectSession(choice.key)
        })
      }
    }
    items.push({ separator: true })
    items.push({ label: '自定义作用域根…', action: () => void promptCustomScope() })
    openMenu(anchor, items)
  }

  async function selectSession(key) {
    graphScopePin = null
    selectedSessionKey = key || null
    persistedSessionKey = key || ''
    persistedScopeRoot = ''
    try {
      if (key) await orca.storage.set('sourceControl.sessionKey', key)
      else await orca.storage.delete('sourceControl.sessionKey')
      await orca.storage.delete('sourceControl.scopeRoot')
    } catch {
      /* storage is best effort */
    }
    await refresh(true)
  }

  async function promptCustomScope() {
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
    graphScopePin = null
    persistedScopeRoot = values.path.trim()
    persistedSessionKey = ''
    selectedSessionKey = null
    try {
      await orca.storage.set('sourceControl.scopeRoot', persistedScopeRoot)
      await orca.storage.delete('sourceControl.sessionKey')
    } catch {
      /* storage is best effort */
    }
    await refresh(true)
  }

  function collapseAll() {
    const allRepos = [...repos, ...otherDirtyRepos, ...otherRecentRepos]
    for (const repo of allRepos) {
      repoCollapsed.add(repo.key)
      for (const wt of repo.worktrees) {
        collapsedSections.add(wt.id)
        expandedSections.delete(wt.id)
      }
    }
    otherDirtyCollapsed = true
    otherRecentCollapsed = true
    persistCollapsedRepos()
    build()
  }

  function allReposCollapsed() {
    if (!repos.length) return false
    if (!repos.every((repo) => repoCollapsed.has(repo.key))) return false
    if (otherDirtyRepos.length > 0 && !otherDirtyCollapsed) return false
    if (otherRecentRepos.length > 0 && !otherRecentCollapsed) return false
    return true
  }

  function updateCollapseAllButton() {
    const button = document.getElementById('collapse-all')
    if (!button) return
    const collapsed = allReposCollapsed()
    const label = collapsed ? 'Expand All Repositories' : 'Collapse All Repositories'
    button.title = label
    button.setAttribute('aria-label', label)
    button.classList.toggle('collapse-all-expand', collapsed)
    button.innerHTML = collapsed ? ICON.expandAll : ICON.collapseAll
  }

  function expandAll() {
    repoCollapsed.clear()
    collapsedSections.clear()
    expandedSections.clear()
    if (otherDirtyRepos.length > 0) otherDirtyCollapsed = false
    if (otherRecentRepos.length > 0) otherRecentCollapsed = false
    persistCollapsedRepos()
    build()
  }

  function toggleCollapseAll() {
    if (allReposCollapsed()) expandAll()
    else collapseAll()
  }

  function closeMenu() {
    menuLayer.hidden = true
    menuLayer.textContent = ''
  }

  function openMenuItems(items) {
    closeMenu()
    menuLayer.hidden = false
    menuLayer.textContent = ''
    const menu = el('div', 'menu')
    menu.setAttribute('role', 'menu')
    for (const item of items) {
      if (item.separator) {
        menu.appendChild(el('div', 'menu-separator'))
        continue
      }
      if (item.title) {
        menu.appendChild(el('div', 'menu-title', item.title))
        continue
      }
      const btn = el('button', 'menu-item' + (item.danger ? ' danger' : ''), item.label)
      btn.type = 'button'
      btn.setAttribute('role', 'menuitem')
      btn.disabled = Boolean(item.disabled)
      btn.addEventListener('click', () => {
        closeMenu()
        item.action()
      })
      menu.appendChild(btn)
    }
    menuLayer.appendChild(menu)
    return menu
  }

  function openMenu(anchor, items) {
    const menu = openMenuItems(items)
    const rect = anchor.getBoundingClientRect()
    const mw = menu.offsetWidth
    const mh = menu.offsetHeight
    let left = Math.min(rect.right - mw, window.innerWidth - mw - 6)
    left = Math.max(4, left)
    let top = rect.bottom + 2
    if (top + mh > window.innerHeight - 6) top = Math.max(4, rect.top - mh - 2)
    menu.style.left = `${left}px`
    menu.style.top = `${top}px`
  }

  function openMenuAt(x, y, items) {
    const menu = openMenuItems(items)
    const pos = UI.menuPosition(
      { left: x, top: y },
      { width: menu.offsetWidth, height: menu.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight }
    )
    menu.style.left = `${pos.left}px`
    menu.style.top = `${pos.top}px`
  }

  menuLayer.addEventListener('mousedown', (event) => {
    if (event.target === menuLayer) closeMenu()
  })

  UI.installPopupDismiss({
    isOpen: () => !menuLayer.hidden,
    close: closeMenu
  })

  let activeModal = null

  function closeModal() {
    if (activeModal && activeModal.cancel) activeModal.cancel()
    else modalRoot.textContent = ''
  }

  function makeModal(title, bodyBuilder, buttons, onCancel) {
    return new Promise((resolve) => {
      modalRoot.textContent = ''
      const backdrop = el('div', 'modal-backdrop')
      const modal = el('div', 'modal')
      modal.setAttribute('role', 'dialog')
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
      for (const btnDef of buttons) {
        const btn = el('button', 'dialog-btn' + (btnDef.kind ? ` ${btnDef.kind}` : ''), btnDef.label)
        btn.type = 'button'
        btn.addEventListener('click', () => btnDef.onClick && btnDef.onClick(finish))
        actions.appendChild(btn)
      }
      backdrop.addEventListener('mousedown', (event) => {
        if (event.target === backdrop) finish(onCancel())
      })
    })
  }

  function confirmDialog(title, message, confirmLabel) {
    return makeModal(
      title,
      (body, _resolve) => {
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
          const input = el('input', 'field-input')
          input.type = 'text'
          input.name = field.name
          input.placeholder = field.placeholder || ''
          input.value = field.value || ''
          input.dataset.required = field.required ? '1' : ''
          input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              const primary = modalRoot.querySelector('.dialog-btn.primary')
              if (primary) primary.click()
            }
          })
          label.appendChild(input)
          body.appendChild(label)
        }
        setTimeout(() => {
          const first = body.querySelector('input')
          if (first) first.focus()
        }, 0)
      },
      [
        { label: 'Cancel', cancel: true, onClick: (resolve) => resolve(null) },
        {
          label: confirmLabel || 'OK',
          kind: 'primary',
          onClick: (resolve) => {
            const values = {}
            let valid = true
            for (const input of modalRoot.querySelectorAll('input')) {
              if (input.dataset.required && !input.value.trim()) {
                input.focus()
                valid = false
                break
              }
              values[input.name] = input.value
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
        const search = el('input', 'search-input')
        search.type = 'search'
        search.placeholder = 'Filter branches and tags'
        body.appendChild(search)
        const list = el('div', 'ref-list')
        body.appendChild(list)
        const render = () => {
          list.textContent = ''
          const query = search.value.trim().toLowerCase()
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
              btn.appendChild(iconSpan('ref-icon', type === 'tag' ? ICON.check : ICON.branch))
              btn.appendChild(el('span', '', item.name))
              btn.appendChild(el('span', 'ref-kind', item.type))
              btn.addEventListener('click', () => resolve(item.name))
              list.appendChild(btn)
              shown++
            }
          }
          if (!shown) list.appendChild(el('div', 'empty small', 'No matching refs'))
        }
        search.addEventListener('input', render)
        render()
        setTimeout(() => search.focus(), 0)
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
    } catch (error) {
      /* fall through to manual generator */
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
      const r = Math.floor(Math.random() * 16)
      const v = ch === 'x' ? r : (r & 0x3) | 0x8
      return v.toString(16)
    })
  }

  async function openRemoteMappingDialog() {
    let snapshot = null
    try {
      snapshot = await orca.plugin.request('remote.config')
    } catch (error) {
      snapshot = {
        mode: 'helper',
        hosts: [],
        saved: false,
        error: error && error.message ? error.message : String(error)
      }
    }
    const state = {
      mode: snapshot && snapshot.mode === 'standard' ? 'standard' : 'helper',
      hosts: Array.isArray(snapshot && snapshot.hosts)
        ? snapshot.hosts.map((host) => ({
            ...host,
            allowRoots: Array.isArray(host.allowRoots)
              ? host.allowRoots.join('\n')
              : String(host.allowRoots || '')
          }))
        : [],
      status: '',
      error: snapshot && snapshot.error ? String(snapshot.error) : ''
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
        out.push({
          hostKey: val('.mapping-host-key').trim(),
          matchHostId: val('.mapping-match-host-id').trim(),
          pathPrefix: val('.mapping-path-prefix').trim(),
          transport: 'ssh-stdio',
          sshTarget: val('.mapping-ssh-target').trim(),
          nodePath: val('.mapping-node-path').trim(),
          helperPath: val('.mapping-helper-path').trim(),
          allowRoots: val('.mapping-allow-roots')
            .split(/[\n,]+/)
            .map((item) => item.trim())
            .filter(Boolean),
          createdAt: Number(val('.mapping-created-at'))
        })
      })
      return out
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
        card.appendChild(el('div', 'mapping-host-title', 'Mapping ' + String(index + 1)))
        const addField = (labelText, selector, value, placeholder, type) => {
          const label = el('label', 'field-label')
          label.appendChild(el('span', '', labelText))
          const input = el(type === 'textarea' ? 'textarea' : 'input', 'field-input ' + selector)
          if (type === 'textarea') {
            input.rows = 2
            input.placeholder = placeholder || ''
            input.value = value === undefined || value === null ? '' : String(value)
          } else {
            input.type = type || 'text'
            input.placeholder = placeholder || ''
            input.value = value === undefined || value === null ? '' : String(value)
          }
          label.appendChild(input)
          card.appendChild(label)
          return input
        }
        addField(
          'hostKey (UUID)',
          'mapping-host-key',
          host.hostKey,
          'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'
        )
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
        addField('sshTarget', 'mapping-ssh-target', host.sshTarget, 'remote-server')
        addField('nodePath', 'mapping-node-path', host.nodePath, '/path/to/node')
        addField('helperPath', 'mapping-helper-path', host.helperPath, '/path/to/helper/main.js')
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
          nodePath: '',
          helperPath: '',
          allowRoots: '',
          createdAt: Date.now()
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
        ? result.hosts.map((host) => ({
            ...host,
            allowRoots: Array.isArray(host.allowRoots)
              ? host.allowRoots.join('\n')
              : String(host.allowRoots || '')
          }))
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
                const result = await orca.plugin.request('remote.config', { reset: true })
                if (result && result.saved) {
                  state.mode = 'helper'
                  state.hosts = []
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
              try {
                const result = await orca.plugin.request('remote.config', {
                  mode: state.mode,
                  hosts: readHosts()
                })
                if (result && result.saved) {
                  applySnapshot(result)
                  state.status =
                    'Remote mapping saved (' +
                    state.mode +
                    ', ' +
                    String(state.hosts.length) +
                    ' host' +
                    (state.hosts.length === 1 ? '' : 's') +
                    ')'
                  state.error = ''
                } else {
                  state.status = ''
                  state.error = (result && result.error) || 'Save failed'
                }
              } catch (error) {
                state.status = ''
                state.error = error && error.message ? error.message : String(error)
              }
              render()
            })()
          }
        }
      ],
      () => null
    )
  }

  let refreshInFlight = null
  let refreshQueuedFollow = false
  let refreshQueuedForce = false
  let scanEpoch = 0

  function clearRowsForScan() {
    repos = []
    otherDirtyRepos = []
    otherRecentRepos = []
    remoteNotice = ''
    scopeMode = 'none'
    scCache.clear()
  }

  function beginScan(followNow, showScanning) {
    const epoch = ++scanEpoch
    if (showScanning !== false || !hasLoadedOnce) scanning = true
    scanError = ''
    if (followNow && hasLoadedOnce) clearRowsForScan()
    build()
    return epoch
  }

  function refresh(follow, force) {
    const followNow = Boolean(follow)
    if (refreshInFlight) {
      refreshQueuedFollow = refreshQueuedFollow || followNow
      refreshQueuedForce = refreshQueuedForce || Boolean(force)
      if (followNow) beginScan(followNow)
      return refreshInFlight
    }
    const showScanning = followNow || Boolean(force) || !hasLoadedOnce
    const epoch = beginScan(followNow, showScanning)
    const run = (async () => {
      try {
        const request = {}
        if (persistedScopeRoot) request.scopeRoot = persistedScopeRoot
        else if (persistedSessionKey) request.sessionKey = persistedSessionKey
        if (force) request.refresh = true
        const result =
          Object.keys(request).length > 0
            ? await orca.plugin.request('meta.workspaces', request, {
                timeoutMs: REMOTE_NETWORK_REQUEST_TIMEOUT_MS
              })
            : await orca.plugin.request('meta.workspaces', {}, {
                timeoutMs: REMOTE_NETWORK_REQUEST_TIMEOUT_MS
              })
        if (epoch !== scanEpoch) return
        repos = result.repos || []
        otherDirtyRepos = Array.isArray(result.otherDirtyRepos) ? result.otherDirtyRepos : []
        otherRecentRepos = Array.isArray(result.otherRecentRepos) ? result.otherRecentRepos : []
        scopeMode = result.scope || 'none'
        remoteNotice = result.notice || ''
        focusedId = result.focusedWorkspaceId || null
        scopeLabel = result.scopeLabel || ''
        sessionChoices = Array.isArray(result.sessionChoices) ? result.sessionChoices : []
        selectedSessionKey = result.selectedSessionKey ?? (persistedSessionKey || null)
        sessionHint = result.sessionHint || ''
        if (followNow && focusedId) {
          const found = findWorktree(focusedId)
          if (found && found.wt.remoteDiscovered !== false) {
            if (lastFollowedId && lastFollowedId !== focusedId) {
              const prev = findWorktree(lastFollowedId)
              if (prev && !prev.wt.isMain) expandedSections.delete(lastFollowedId)
            }
            collapsedSections.delete(focusedId)
            expandedSections.add(focusedId)
            lastFollowedId = focusedId
          }
        }
        const alive = new Set()
        for (const repo of repos) for (const wt of repo.worktrees) alive.add(wt.id)
        for (const repo of otherDirtyRepos) for (const wt of repo.worktrees) alive.add(wt.id)
        for (const repo of otherRecentRepos) for (const wt of repo.worktrees) alive.add(wt.id)
        for (const key of [...scCache.keys()]) if (!alive.has(key)) scCache.delete(key)

        const toLoad = []
        const renderedRepos = [
          ...repos,
          ...(otherDirtyCollapsed ? [] : otherDirtyRepos),
          ...(otherRecentCollapsed ? [] : otherRecentRepos)
        ]
        for (const repo of renderedRepos) {
          for (const wt of repo.worktrees) {
            if (isExpanded(wt) && !loading.has(wt.id) && !scCache.has(wt.id)) {
              toLoad.push(loadSc(wt))
            }
          }
        }
        if (followNow && focusedId) {
          const found = findWorktree(focusedId)
          if (found && found.wt.remoteDiscovered !== false) toLoad.push(loadSc(found.wt, true))
        }
        if (toLoad.length > 0) await Promise.all(toLoad)
        if (epoch !== scanEpoch) return
        hasLoadedOnce = true
        scanning = false
        scanError = ''
        build()
        if (followNow && focusedId) {
          const target = [...rootEl.querySelectorAll('[data-wt-id]')].find(
            (node) => node.getAttribute('data-wt-id') === focusedId
          )
          if (target && target.scrollIntoView) target.scrollIntoView({ block: 'nearest' })
        }
      } catch (error) {
        if (epoch !== scanEpoch) return
        const message = error && error.message ? error.message : String(error)
        hasLoadedOnce = true
        scanning = false
        scanError = message
        setStatus('Error: ' + message)
        build()
      }
    })()
    refreshInFlight = run
    void run.then(() => {
      if (refreshInFlight !== run) return
      refreshInFlight = null
      if (refreshQueuedFollow) {
        const queued = refreshQueuedFollow
        const queuedForce = refreshQueuedForce
        refreshQueuedFollow = false
        refreshQueuedForce = false
        void refresh(queued, queuedForce)
      } else {
        refreshQueuedForce = false
      }
    })
    return run
  }
  document.getElementById('collapse-all').addEventListener('click', () => toggleCollapseAll())
  const remoteSettingsBtn = document.getElementById('remote-settings')
  if (remoteSettingsBtn) {
    remoteSettingsBtn.addEventListener('click', () => void openRemoteMappingDialog())
  }
  document.getElementById('views').addEventListener('click', (event) => {
    event.stopPropagation()
    openViewsMenu(event.currentTarget)
  })
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!menuLayer.hidden) closeMenu()
      else if (modalRoot.firstChild) closeModal()
    }
  })
  let metaChangedTimer
  orca.plugin.on('meta.changed', (payload) => {
    const follow = Boolean(payload && payload.follow)
    const pinned = isGraphScopePinned()
    if (follow) {
      if (metaChangedTimer) {
        clearTimeout(metaChangedTimer)
        metaChangedTimer = undefined
      }
      if (pinned) return
      const contextKey =
        payload && typeof payload.contextKey === 'string' && payload.contextKey
          ? payload.contextKey
          : null
      if (contextKey && contextKey === lastHostContextKey) return
      if (contextKey) lastHostContextKey = contextKey
      void refresh(true)
      return
    }
    if (pinned || metaChangedTimer) return
    metaChangedTimer = setTimeout(() => {
      metaChangedTimer = undefined
      void refresh(false)
    }, 300)
  })
  async function handleFocusOrVisibilityLegacy() {
    if (isGraphScopePinned()) return
    if (document.hidden || document.visibilityState === 'hidden') return
    const seq = ++focusCheckSeq
    const hostContext = await readHostFocusContext()
    if (seq !== focusCheckSeq || hostContext === undefined) return
    const key = focusContextKey(hostContext)
    if (key === lastHostContextKey) return
    lastHostContextKey = key
    void refresh(true)
  }
  try {
    const workspaceSubscription = orca.on('workspace.changed', async (payload) => {
      if (isGraphScopePinned()) return
      let context
      if (payload && typeof payload === 'object' && 'context' in payload) {
        context = payload.context
      } else if (
        payload &&
        typeof payload === 'object' &&
        ('workspaceId' in payload || 'displayName' in payload || 'branch' in payload)
      ) {
        context = payload
      }
      if (context !== undefined) {
        const key = focusContextKey(context)
        if (key === lastHostContextKey) return
        lastHostContextKey = key
        void refresh(true)
        return
      }
      const seq = ++focusCheckSeq
      const hostContext = await readHostFocusContext()
      if (seq !== focusCheckSeq || hostContext === undefined) return
      const key = focusContextKey(hostContext)
      if (key === lastHostContextKey) return
      lastHostContextKey = key
      void refresh(true)
    })
    void workspaceSubscription
  } catch {
    /* workspace event subscription is best effort */
  }
  window.addEventListener('focus', handleFocusOrVisibilityLegacy)
  document.addEventListener('visibilitychange', handleFocusOrVisibilityLegacy)

  async function loadPersistedUi() {
    try {
      const saved = await orca.storage.get('sourceControl.sessionKey')
      if (typeof saved === 'string') persistedSessionKey = saved
    } catch {
      /* storage is best effort */
    }
    try {
      const savedRoot = await orca.storage.get('sourceControl.scopeRoot')
      if (typeof savedRoot === 'string') persistedScopeRoot = savedRoot
    } catch {
      /* storage is best effort */
    }
    try {
      const savedCollapsed = await orca.storage.get('sourceControl.collapsedRepos')
      if (Array.isArray(savedCollapsed)) {
        for (const key of savedCollapsed) {
          if (typeof key === 'string' && key) repoCollapsed.add(key)
        }
      }
    } catch {
      /* storage is best effort */
    }
  }

  void (async () => {
    await loadPersistedUi()
    const initialHostContext = await readHostFocusContext()
    if (initialHostContext !== undefined) lastHostContextKey = focusContextKey(initialHostContext)
    await refresh(true)
  })()
})()
