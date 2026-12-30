/*
 * Orca Source Control panel runtime (controller / data layer).
 *
 * Behaviour preserved from the legacy hand-written panel (src/panel-legacy.js)
 * and wired to the same worker protocol. Rendering lives in panel-app.js and
 * uses the VSCode 1.151.1-derived primitives under src/ui-next/.
 */
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis
  const U = (root.UINext = root.UINext || {})
  const UI = root.UICore

  const REMOTE_NETWORK_REQUEST_TIMEOUT_MS = 120000

  function create(options) {
    const opts = options || {}
    const orca = opts.orca || root.orca
    if (!orca) throw new Error('panel-runtime requires an orca frame bridge')
    const ui = opts.ui || UI
    if (!ui) throw new Error('panel-runtime requires ui-core.js')

    const state = {
      repos: [],
      focusedId: null,
      lastFollowedId: null,
      expandedSections: new Set(),
      collapsedSections: new Set(),
      repoCollapsed: new Set(),
      groupCollapsed: new Map(),
      dirCollapsed: new Set(),
      scCache: new Map(),
      messages: new Map(),
      loading: new Set(),
      loadingPromises: new Map(),
      syncing: new Set(),
      refreshing: new Set(),
      loadingMore: new Set(),
      statusMessage: '',
      scanning: true,
      scanError: '',
      hasLoadedOnce: false,
      scopeMode: 'none',
      remoteNotice: '',
      scopeLabel: '',
      sessionChoices: [],
      selectedSessionKey: null,
      sessionHint: '',
      otherDirtyRepos: [],
      otherDirtyCollapsed: true,
      otherRecentRepos: [],
      otherRecentCollapsed: true,
      persistedSessionKey: '',
      persistedScopeRoot: '',
      previewConfig: { reuseDiffTab: true, reuseGraphTab: true },
      toast: null,
      toastTimer: null
    }

    let refreshInFlight = null
    let refreshQueuedFollow = false
    let refreshQueuedForce = false
    let metaChangedTimer
    let scanEpoch = 0
    let graphScopePin = null
    let lastHostContextKey
    let focusCheckSeq = 0
    let disposed = false
    let themeSubscription = null
    let workspaceSubscription = null
    let focusHandler = null
    let visibilityHandler = null

    const notify = () => {
      if (!disposed && typeof opts.onRender === 'function') opts.onRender()
    }
    const statusChanged = () => {
      if (!disposed && typeof opts.onStatus === 'function') opts.onStatus()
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
      if (state.scopeMode !== 'session' || !state.selectedSessionKey) return null
      if (state.persistedSessionKey || state.persistedScopeRoot) return null
      const key = String(state.selectedSessionKey)
      const previous = {
        persistedSessionKey: state.persistedSessionKey,
        persistedScopeRoot: state.persistedScopeRoot,
        selectedSessionKey: state.selectedSessionKey
      }
      state.persistedSessionKey = key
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
      if (state.persistedSessionKey === pin.key) {
        state.persistedSessionKey = pin.previous.persistedSessionKey
        state.persistedScopeRoot = pin.previous.persistedScopeRoot
        state.selectedSessionKey = pin.previous.selectedSessionKey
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

    function setStatus(text) {
      state.statusMessage = text || ''
      statusChanged()
    }

    function clearToast() {
      if (state.toastTimer) {
        clearTimeout(state.toastTimer)
        state.toastTimer = null
      }
      state.toast = null
    }

    function setToast(kind, title, detail) {
      if (state.toastTimer) {
        clearTimeout(state.toastTimer)
        state.toastTimer = null
      }
      state.toast = { kind, title, detail: detail || '' }
      if (kind !== 'error' && kind !== 'progress') {
        state.toastTimer = setTimeout(() => {
          state.toastTimer = null
          state.toast = null
          notify()
        }, 12000)
        const timer = state.toastTimer
        if (timer && typeof timer.unref === 'function') timer.unref()
      }
      notify()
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

    function pendingCount() {
      let total = 0
      for (const repo of state.repos) {
        for (const wt of repo.worktrees) {
          const data = state.scCache.get(wt.id)
          if (data) total += scTotalChanges(data)
          else if (typeof wt.dirtyCount === 'number') total += wt.dirtyCount
        }
      }
      return total
    }

    function hostLabel(hostId) {
      if (!hostId || hostId === 'local') return 'local'
      if (String(hostId).startsWith('ssh:')) return 'SSH'
      if (String(hostId).startsWith('runtime:')) return 'remote'
      return String(hostId)
    }

    function findWorktree(id) {
      for (const repo of state.repos) {
        for (const wt of repo.worktrees) {
          if (wt.id === id) return { repo, wt }
        }
      }
      return null
    }

    function allRepos() {
      return [...state.repos, ...state.otherDirtyRepos, ...state.otherRecentRepos]
    }

    function worktreeLabel(wt) {
      for (const repo of allRepos()) {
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
      if (state.collapsedSections.has(wt.id)) return false
      if (state.expandedSections.has(wt.id)) return true
      if (wt.autoExpand === false) return false
      return wt.isMain
    }

    function toggleSection(wt) {
      if (isExpanded(wt)) {
        state.collapsedSections.add(wt.id)
        state.expandedSections.delete(wt.id)
        notify()
      } else {
        state.collapsedSections.delete(wt.id)
        state.expandedSections.add(wt.id)
        notify()
      }
    }

    function toggleRepo(repo) {
      if (state.repoCollapsed.has(repo.key)) state.repoCollapsed.delete(repo.key)
      else state.repoCollapsed.add(repo.key)
      persistCollapsedRepos()
      notify()
    }

    function persistCollapsedRepos() {
      try {
        const value = [...state.repoCollapsed]
        Promise.resolve(orca.storage.set('sourceControl.collapsedRepos', value)).catch(() => {})
      } catch {
        /* storage is best effort */
      }
    }

    function groupKey(wt, group) {
      return `${wt.id}:${group}`
    }

    function isGroupCollapsed(wt, group) {
      return state.groupCollapsed.get(groupKey(wt, group)) === true
    }

    function toggleGroup(wt, group) {
      const key = groupKey(wt, group)
      state.groupCollapsed.set(key, !isGroupCollapsed(wt, group))
      notify()
    }

    function dirKey(wt, group, dirPath) {
      return `${wt.id}:${group}:${dirPath}`
    }

    function isDirCollapsed(wt, group, dirPath) {
      return state.dirCollapsed.has(dirKey(wt, group, dirPath))
    }

    function toggleDir(wt, group, dirPath) {
      const key = dirKey(wt, group, dirPath)
      if (state.dirCollapsed.has(key)) state.dirCollapsed.delete(key)
      else state.dirCollapsed.add(key)
      notify()
    }

    function collapseAll() {
      const repos = allRepos()
      for (const repo of repos) {
        state.repoCollapsed.add(repo.key)
        for (const wt of repo.worktrees) {
          state.collapsedSections.add(wt.id)
          state.expandedSections.delete(wt.id)
        }
      }
      state.otherDirtyCollapsed = true
      state.otherRecentCollapsed = true
      persistCollapsedRepos()
      notify()
    }

    function allReposCollapsed() {
      if (!state.repos.length) return false
      if (!state.repos.every((repo) => state.repoCollapsed.has(repo.key))) return false
      if (state.otherDirtyRepos.length > 0 && !state.otherDirtyCollapsed) return false
      if (state.otherRecentRepos.length > 0 && !state.otherRecentCollapsed) return false
      return true
    }

    function expandAll() {
      state.repoCollapsed.clear()
      state.collapsedSections.clear()
      state.expandedSections.clear()
      if (state.otherDirtyRepos.length > 0) state.otherDirtyCollapsed = false
      if (state.otherRecentRepos.length > 0) state.otherRecentCollapsed = false
      persistCollapsedRepos()
      notify()
    }

    function toggleCollapseAll() {
      if (allReposCollapsed()) expandAll()
      else collapseAll()
    }

    function toggleOtherDirty() {
      state.otherDirtyCollapsed = !state.otherDirtyCollapsed
      notify()
    }

    function toggleOtherRecent() {
      state.otherRecentCollapsed = !state.otherRecentCollapsed
      notify()
    }

    async function loadSc(wt, force) {
      if (!wt) return
      if (!force && state.scCache.has(wt.id)) return
      while (state.loadingPromises.has(wt.id)) {
        const active = state.loadingPromises.get(wt.id)
        try {
          await active
        } catch {
          /* previous load already reported its error */
        }
        if (!force && state.scCache.has(wt.id)) return
      }
      if (!force && state.scCache.has(wt.id)) return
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
          state.scCache.set(wt.id, data)
        } catch (error) {
          state.scCache.set(wt.id, null)
          setStatus('git error: ' + (error && error.message ? error.message : String(error)))
        }
      })()
      state.loading.add(wt.id)
      state.loadingPromises.set(wt.id, task)
      try {
        await task
      } finally {
        state.loading.delete(wt.id)
        if (state.loadingPromises.get(wt.id) === task) state.loadingPromises.delete(wt.id)
      }
    }

    async function loadMoreSc(wt) {
      if (!wt || state.loadingMore.has(wt.id)) return
      const current = state.scCache.get(wt.id)
      if (!current || current.nextOffset === null || current.nextOffset === undefined) return
      state.loadingMore.add(wt.id)
      notify()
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
        const existing = state.scCache.get(wt.id) || current
        const merged = [...(existing.changes || []), ...(data.changes || [])]
        state.scCache.set(wt.id, {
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
        state.loadingMore.delete(wt.id)
        notify()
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
        notify()
      } catch (error) {
        setStatus('Error: ' + (error && error.message ? error.message : String(error)))
      }
    }

    async function doDiscard(wt, files) {
      const list = files && files.length ? files : null
      const label = list ? `${list.length} file${list.length === 1 ? '' : 's'}` : 'all changes'
      const ok = opts.confirmDiscard
        ? await opts.confirmDiscard('Discard Changes', `Are you sure you want to discard changes to ${label}? This action cannot be undone.`, 'Discard Changes')
        : false
      if (!ok) return false
      try {
        const result = await orca.plugin.request('sc.discard', {
          workspaceId: wt.id,
          path: wt.path,
          hostId: wt.hostId,
          ...(list ? { files: list } : {})
        })
        setStatus(result.ok ? 'Discarded changes' : result.reason || 'Discard failed')
        await loadSc(wt, true)
        notify()
        return Boolean(result.ok)
      } catch (error) {
        setStatus('Error: ' + (error && error.message ? error.message : String(error)))
        return false
      }
    }

    async function doCommit(wt, text, explicitMode, options) {
      const commitOpts = options || {}
      const message = text !== undefined ? text : state.messages.get(wt.id) || ''
      if (!commitOpts.amend && !message.trim()) {
        setStatus('Commit message is empty')
        return
      }
      const sc = state.scCache.get(wt.id)
      const hasStaged = Boolean(sc && ui.splitChanges(sc.changes).staged.length > 0)
      const mode = explicitMode || (hasStaged ? 'staged' : 'all')
      setStatus(commitOpts.amend ? 'Amending…' : 'Committing…')
      try {
        const result = await orca.plugin.request('sc.commit', {
          workspaceId: wt.id,
          path: wt.path,
          hostId: wt.hostId,
          message,
          mode,
          ...(commitOpts.amend ? { amend: true } : {})
        })
        if (result.committed) {
          state.messages.set(wt.id, '')
          setStatus((commitOpts.amend ? 'Amended ' : 'Committed ') + (result.hash ? result.hash.slice(0, 7) : ''))
          if (commitOpts.post === 'push') {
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
          } else if (commitOpts.post === 'sync') {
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
          notify()
        } else {
          setStatus(result.reason || (commitOpts.amend ? 'Amend failed' : 'Commit failed'))
        }
      } catch (error) {
        setStatus('Error: ' + (error && error.message ? error.message : String(error)))
      }
    }

    async function refreshWorktree(wt) {
      if (!wt || state.refreshing.has(wt.id) || state.syncing.has(wt.id)) return
      state.refreshing.add(wt.id)
      notify()
      try {
        await loadSc(wt, true)
      } finally {
        state.refreshing.delete(wt.id)
        notify()
      }
    }

    async function runGitOp(wt, input) {
      if (!wt || !input) return false
      const op = input && input.action ? input.action : 'git'
      const tracked = ['pull', 'fetch', 'push', 'sync'].includes(op)
      if (tracked && (state.syncing.has(wt.id) || state.refreshing.has(wt.id))) return false
      const label = worktreeLabel(wt)
      if (tracked) {
        state.syncing.add(wt.id)
        setStatus(`${op}…`)
        setToast('progress', `正在执行 ${op}：${label}…`, wt.hostId && wt.hostId !== 'local' ? `Remote helper (SSH): ${wt.hostId}` : '')
        notify()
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
          state.syncing.delete(wt.id)
          notify()
        }
        if (tracked) await loadSc(wt, true)
        if (tracked) notify()
        if (result.ok) {
          if (!tracked || state.statusMessage === `${op}…`) setStatus(`${op} done`)
          if (tracked) {
            setToast('success', `${op} 完成：${label}`, result.output ? String(result.output).trim() : '已刷新 ahead/behind 和 Changes')
          }
        } else {
          const reason = result.reason || `${op} failed`
          if (!tracked || state.statusMessage === `${op}…`) setStatus(reason)
          if (tracked) setToast('error', `${op} 失败：${label}`, reason)
        }
        if (!tracked && result.ok) {
          await loadSc(wt, true)
          notify()
        }
        return result.ok
      } catch (error) {
        if (tracked) {
          state.syncing.delete(wt.id)
          notify()
        }
        const message = error && error.message ? error.message : String(error)
        if (!tracked || state.statusMessage === `${op}…`) setStatus('Error: ' + message)
        if (tracked) {
          setToast('error', `${op} 出错：${label}`, message)
          try {
            await loadSc(wt, true)
            notify()
          } catch {
            /* ignore refresh failure */
          }
        }
        return false
      }
    }

    async function doSync(wt) {
      if (state.syncing.has(wt.id) || state.refreshing.has(wt.id)) return
      const label = worktreeLabel(wt)
      const before = state.scCache.get(wt.id) || null
      const action = syncButtonTitle(before)
      state.syncing.add(wt.id)
      setStatus('Synchronizing…')
      setToast(
        'progress',
        `正在同步 ${label}…`,
        `${action}\n${syncPlanHint(before)}${wt.hostId && wt.hostId !== 'local' ? `\nRemote helper (SSH): ${wt.hostId}` : ''}`
      )
      notify()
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
        state.syncing.delete(wt.id)
        if (result && result.ok) {
          const hasSummary = typeof result.ahead === 'number' && typeof result.behind === 'number'
          if (hasSummary) {
            const cached = state.scCache.get(wt.id)
            if (cached) {
              state.scCache.set(wt.id, {
                ...cached,
                ...(typeof result.upstream === 'string' || result.upstream === null ? { upstream: result.upstream } : {}),
                ahead: result.ahead,
                behind: result.behind,
                ...(typeof result.head === 'string' || result.head === null ? { head: result.head } : {})
              })
            }
            notify()
            const fresh = state.scCache.get(wt.id) || null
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
                  notify()
                  if (state.statusMessage === 'Refreshing Changes…') setStatus('Synchronized')
                })
                .catch((error) => {
                  if (state.statusMessage === 'Refreshing Changes…') {
                    setStatus('Sync refresh failed: ' + (error && error.message ? error.message : String(error)))
                  }
                })
            }
            return
          }
          // Older result shape without sync summary: refresh first, then report.
          notify()
          await loadSc(wt, true)
          notify()
          const fresh = state.scCache.get(wt.id) || null
          const refresh = fresh
            ? `已刷新 ${fresh.upstream || 'upstream'}（ahead ${fresh.ahead || 0} / behind ${fresh.behind || 0}）`
            : '已刷新 sc.data'
          if (state.statusMessage === 'Synchronizing…') setStatus('Synchronized')
          setToast(
            'success',
            `已同步 ${label}`,
            `${result.output ? String(result.output).trim() : action}\n${refresh}`
          )
        } else {
          const reason = (result && result.reason) || 'Sync failed'
          notify()
          if (state.statusMessage === 'Synchronizing…') setStatus('Sync failed: ' + reason)
          setToast('error', `同步失败：${label}`, reason)
          // Reconcile state after a failed network/write attempt without holding
          // the busy spinner or the error toast on the status scan.
          void loadSc(wt, true)
            .then(() => notify())
            .catch(() => {})
        }
      } catch (error) {
        state.syncing.delete(wt.id)
        notify()
        const message = error && error.message ? error.message : String(error)
        if (state.statusMessage === 'Synchronizing…') setStatus('Sync error: ' + message)
        setToast('error', `同步出错：${label}`, message)
        try {
          await loadSc(wt, true)
          notify()
        } catch {
          /* ignore refresh failure */
        }
      }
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
        if (result && result.opened && result.visible !== false) {
          setStatus(`Opened diff in editor: ${file}`)
          return result
        }
        const reason =
          result && result.reason
            ? result.reason
            : result && result.opened
              ? 'Editors are hidden in the current workspace'
              : 'Cannot open diff'
        setStatus(`Cannot open diff: ${file} — ${reason}`)
        setToast('error', `无法打开差异：${file}`, reason)
        return result
      } catch (error) {
        const message = error && error.message ? error.message : String(error)
        setStatus(`Error: ${message}`)
        setToast('error', `无法打开差异：${file}`, message)
        return null
      }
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
          const focused = !state.focusedId || wt.id === state.focusedId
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

    async function loadPreviewConfig() {
      try {
        const result = await orca.plugin.request('preview.config')
        state.previewConfig = {
          reuseDiffTab: !result || result.reuseDiffTab !== false,
          reuseGraphTab: !result || result.reuseGraphTab !== false
        }
      } catch {
        state.previewConfig = { reuseDiffTab: true, reuseGraphTab: true }
      }
      return state.previewConfig
    }

    async function setPreviewConfig(update) {
      try {
        const result = await orca.plugin.request('preview.config', update)
        state.previewConfig = {
          reuseDiffTab: !result || result.reuseDiffTab !== false,
          reuseGraphTab: !result || result.reuseGraphTab !== false
        }
        if (result && result.saved === false) {
          setStatus('Preview setting failed: ' + (result.error || 'unknown error'))
        }
      } catch (error) {
        setStatus('Preview setting failed: ' + (error && error.message ? error.message : String(error)))
      }
      notify()
      return state.previewConfig
    }

    async function loadBranches(wt) {
      const result = await orca.plugin.request('git.branches', {
        path: wt.path,
        workspaceId: wt.id,
        hostId: wt.hostId
      })
      return (result && result.branches) || []
    }

    async function checkout(wt, ref) {
      try {
        const result = await orca.plugin.request('sc.checkout', {
          workspaceId: wt.id,
          path: wt.path,
          hostId: wt.hostId,
          ref
        })
        setStatus(result.ok ? `Checked out ${ref}` : result.reason || 'Checkout failed')
        await loadSc(wt, true)
        notify()
        return result
      } catch (error) {
        setStatus('Error: ' + (error && error.message ? error.message : String(error)))
        return null
      }
    }

    async function copyToClipboard(text) {
      try {
        if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) {
          await root.navigator.clipboard.writeText(text)
        } else {
          const area = root.document.createElement('textarea')
          area.value = text
          area.style.position = 'fixed'
          area.style.opacity = '0'
          root.document.body.appendChild(area)
          area.select()
          root.document.execCommand && root.document.execCommand('copy')
          area.remove()
        }
        setStatus('Copied to clipboard')
      } catch (error) {
        setStatus('Copy failed: ' + (error && error.message ? error.message : String(error)))
      }
    }

    function refresh(follow, force) {
      const followNow = Boolean(follow)
      if (refreshInFlight) {
        refreshQueuedFollow = refreshQueuedFollow || followNow
        refreshQueuedForce = refreshQueuedForce || Boolean(force)
        if (followNow) beginScan(followNow)
        return refreshInFlight
      }
      const showScanning = followNow || Boolean(force) || !state.hasLoadedOnce
      const epoch = beginScan(followNow, showScanning)
      const run = (async () => {
        try {
          const request = {}
          if (state.persistedScopeRoot) request.scopeRoot = state.persistedScopeRoot
          else if (state.persistedSessionKey) request.sessionKey = state.persistedSessionKey
          if (force) request.refresh = true
          const result =
            Object.keys(request).length > 0
              ? await orca.plugin.request('meta.workspaces', request, { timeoutMs: REMOTE_NETWORK_REQUEST_TIMEOUT_MS })
              : await orca.plugin.request('meta.workspaces', {}, { timeoutMs: REMOTE_NETWORK_REQUEST_TIMEOUT_MS })
          if (epoch !== scanEpoch) return
          state.repos = result.repos || []
          state.otherDirtyRepos = Array.isArray(result.otherDirtyRepos) ? result.otherDirtyRepos : []
          state.otherRecentRepos = Array.isArray(result.otherRecentRepos) ? result.otherRecentRepos : []
          state.scopeMode = result.scope || 'none'
          state.remoteNotice = result.notice || ''
          state.focusedId = result.focusedWorkspaceId || null
          state.scopeLabel = result.scopeLabel || ''
          state.sessionChoices = Array.isArray(result.sessionChoices) ? result.sessionChoices : []
          state.selectedSessionKey = result.selectedSessionKey ?? (state.persistedSessionKey || null)
          state.sessionHint = result.sessionHint || ''
          if (followNow && state.focusedId) {
            const found = findWorktree(state.focusedId)
            if (found && found.wt.remoteDiscovered !== false) {
              if (state.lastFollowedId && state.lastFollowedId !== state.focusedId) {
                const prev = findWorktree(state.lastFollowedId)
                if (prev && !prev.wt.isMain) state.expandedSections.delete(state.lastFollowedId)
              }
              state.collapsedSections.delete(state.focusedId)
              state.expandedSections.add(state.focusedId)
              state.lastFollowedId = state.focusedId
            }
          }
          const alive = new Set()
          for (const repo of allRepos()) for (const wt of repo.worktrees) alive.add(wt.id)
          for (const key of [...state.scCache.keys()]) if (!alive.has(key)) state.scCache.delete(key)

          const toLoad = []
          const renderedRepos = [
            ...state.repos,
            ...(state.otherDirtyCollapsed ? [] : state.otherDirtyRepos),
            ...(state.otherRecentCollapsed ? [] : state.otherRecentRepos)
          ]
          for (const repo of renderedRepos) {
            for (const wt of repo.worktrees) {
              if (isExpanded(wt) && !state.loading.has(wt.id) && !state.scCache.has(wt.id)) {
                toLoad.push(loadSc(wt))
              }
            }
          }
          if (followNow && state.focusedId) {
            const found = findWorktree(state.focusedId)
            if (found && found.wt.remoteDiscovered !== false) toLoad.push(loadSc(found.wt, true))
          }
          if (toLoad.length > 0) await Promise.all(toLoad)
          if (epoch !== scanEpoch) return
          state.hasLoadedOnce = true
          state.scanning = false
          state.scanError = ''
          notify()
          if (followNow && state.focusedId) {
            if (typeof opts.onFollow === 'function') opts.onFollow(state.focusedId)
            else if (typeof opts.onRender === 'function') opts.onRender()
          }
        } catch (error) {
          if (epoch !== scanEpoch) return
          const message = error && error.message ? error.message : String(error)
          state.hasLoadedOnce = true
          state.scanning = false
          state.scanError = message
          setStatus('Error: ' + message)
          notify()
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

    function clearRowsForScan() {
      state.repos = []
      state.otherDirtyRepos = []
      state.otherRecentRepos = []
      state.remoteNotice = ''
      state.scopeMode = 'none'
      state.scCache.clear()
    }

    function beginScan(followNow, showScanning) {
      const epoch = ++scanEpoch
      if (showScanning !== false || !state.hasLoadedOnce) state.scanning = true
      state.scanError = ''
      if (followNow && state.hasLoadedOnce) clearRowsForScan()
      notify()
      return epoch
    }

    async function loadPersistedUi() {
      try {
        const saved = await orca.storage.get('sourceControl.sessionKey')
        if (typeof saved === 'string') state.persistedSessionKey = saved
      } catch {
        /* storage is best effort */
      }
      try {
        const savedRoot = await orca.storage.get('sourceControl.scopeRoot')
        if (typeof savedRoot === 'string') state.persistedScopeRoot = savedRoot
      } catch {
        /* storage is best effort */
      }
      try {
        const savedCollapsed = await orca.storage.get('sourceControl.collapsedRepos')
        if (Array.isArray(savedCollapsed)) {
          for (const key of savedCollapsed) {
            if (typeof key === 'string' && key) state.repoCollapsed.add(key)
          }
        }
      } catch {
        /* storage is best effort */
      }
    }

    async function selectSession(key) {
      graphScopePin = null
      state.selectedSessionKey = key || null
      state.persistedSessionKey = key || ''
      state.persistedScopeRoot = ''
      try {
        if (key) await orca.storage.set('sourceControl.sessionKey', key)
        else await orca.storage.delete('sourceControl.sessionKey')
        await orca.storage.delete('sourceControl.scopeRoot')
      } catch {
        /* storage is best effort */
      }
      await refresh(true)
    }

    async function useScopeRoot(path) {
      const trimmed = String(path || '').trim()
      if (!trimmed) return
      graphScopePin = null
      state.persistedScopeRoot = trimmed
      state.persistedSessionKey = ''
      state.selectedSessionKey = null
      try {
        await orca.storage.set('sourceControl.scopeRoot', trimmed)
        await orca.storage.delete('sourceControl.sessionKey')
      } catch {
        /* storage is best effort */
      }
      await refresh(true)
    }

    function handleMetaChanged(payload) {
      // Preview reuse toggles can change from the Git Graph settings modal; keep
      // the Source Control menu/dialog checkboxes in sync with worker settings.
      void loadPreviewConfig()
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
    }

    async function handleWorkspaceChanged(payload) {
      if (disposed) return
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
      if (disposed || seq !== focusCheckSeq || hostContext === undefined) return
      const key = focusContextKey(hostContext)
      if (key === lastHostContextKey) return
      lastHostContextKey = key
      void refresh(true)
    }

    async function handleFocusOrVisibility() {
      if (disposed) return
      if (isGraphScopePinned()) return
      const documentRef = root.document
      if (documentRef && (documentRef.hidden || documentRef.visibilityState === 'hidden')) return
      const seq = ++focusCheckSeq
      const hostContext = await readHostFocusContext()
      if (disposed || seq !== focusCheckSeq || hostContext === undefined) return
      const key = focusContextKey(hostContext)
      if (key === lastHostContextKey) return
      lastHostContextKey = key
      void refresh(true)
    }

    let initialized = false
    async function init() {
      if (initialized) return
      initialized = true
      try {
        themeSubscription = orca.on('theme', (payload) => {
          if (typeof opts.onTheme === 'function') opts.onTheme(payload && payload.colorScheme)
        })
      } catch {
        themeSubscription = null
      }
      try {
        orca.plugin.on('meta.changed', handleMetaChanged)
      } catch {
        /* plugin events are best effort in some harnesses */
      }
      try {
        workspaceSubscription = orca.on('workspace.changed', handleWorkspaceChanged)
      } catch {
        workspaceSubscription = null
      }
      try {
        focusHandler = () => handleFocusOrVisibility()
        root.addEventListener('focus', focusHandler)
        if (root.document && typeof root.document.addEventListener === 'function') {
          visibilityHandler = () => handleFocusOrVisibility()
          root.document.addEventListener('visibilitychange', visibilityHandler)
        }
      } catch {
        /* window focus/visibility best effort in some harnesses */
      }
      await loadPersistedUi()
      await loadPreviewConfig()
      const initialHostContext = await readHostFocusContext()
      if (initialHostContext !== undefined) lastHostContextKey = focusContextKey(initialHostContext)
      await refresh(true)
    }

    function dispose() {
      disposed = true
      if (state.toastTimer) clearTimeout(state.toastTimer)
      if (metaChangedTimer) clearTimeout(metaChangedTimer)
      if (themeSubscription && typeof themeSubscription.dispose === 'function') themeSubscription.dispose()
      if (workspaceSubscription && typeof workspaceSubscription.dispose === 'function') {
        try {
          workspaceSubscription.dispose()
        } catch {
          /* best effort */
        }
      }
      try {
        if (focusHandler) root.removeEventListener('focus', focusHandler)
        if (visibilityHandler && root.document && typeof root.document.removeEventListener === 'function') {
          root.document.removeEventListener('visibilitychange', visibilityHandler)
        }
      } catch {
        /* best effort */
      }
    }

    return {
      state,
      init,
      dispose,
      refresh,
      loadSc,
      loadMoreSc,
      doStage,
      doDiscard,
      doCommit,
      doSync,
      refreshWorktree,
      runGitOp,
      openDiffInEditor,
      openGraph,
      loadPreviewConfig,
      setPreviewConfig,
      loadBranches,
      checkout,
      copyToClipboard,
      selectSession,
      useScopeRoot,
      toggleCollapseAll,
      collapseAll,
      expandAll,
      allReposCollapsed,
      toggleRepo,
      toggleSection,
      toggleGroup,
      toggleOtherDirty,
      toggleOtherRecent,
      isExpanded,
      isGroupCollapsed,
      isDirCollapsed,
      toggleDir,
      dirKey,
      groupKey,
      setStatus,
      clearToast,
      setToast,
      notify,
      pendingCount,
      formatPendingCount,
      scTotalChanges,
      findWorktree,
      worktreeLabel,
      branchLabel,
      hostLabel,
      syncButtonTitle,
      syncPlanHint,
      formatSyncStages,
      request: (name, input, requestOptions) => orca.plugin.request(name, input, requestOptions),
      storage: orca.storage
    }
  }

  U.panelRuntime = {
    REMOTE_NETWORK_REQUEST_TIMEOUT_MS,
    create
  }
})()
