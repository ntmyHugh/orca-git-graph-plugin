(() => {
  try {
  const UI = window.UICore
  const SVG_NS = 'http://www.w3.org/2000/svg'

  // Geometry aligned with the VSCode Source Control Graph and the mhutchie Git Graph baseline.
  // Geometry aligned with mhutchie/vscode-git-graph v1.4.6 (web/main.ts grid:
  // x = 16, y = 24, offsetX = 8, offsetY = 12; web/graph.ts node r = 4).
  const SWIMLANE_HEIGHT = 24
  const SWIMLANE_WIDTH = 16
  const SWIMLANE_OFFSET_X = 8
  const CIRCLE_RADIUS = 4
  const INITIAL_LIMIT = 100
  const MORE_STEP = 100
  const REVIEW_MAX_AGE_DAYS = 90
  const MAX_VISIBLE_REFS = 4

  const controlBar = document.getElementById('control-bar')
  const commitBody = document.getElementById('commit-body')
  const commitTable = document.getElementById('commit-table')
  const tooltipEl = document.getElementById('tooltip')
  const menuLayer = document.getElementById('menu-layer')
  const modalRoot = document.getElementById('modal-root')
  const toastEl = document.getElementById('toast')
  const repoSelectBtn = document.getElementById('repo-select')
  const remoteBadgeEl = document.getElementById('remote-badge')
  const branchesSelectBtn = document.getElementById('branches-select')
  const showRemoteEl = document.getElementById('show-remote')
  const findBar = document.getElementById('find-bar')
  const findInput = document.getElementById('find-input')
  const findCaseBtn = document.getElementById('find-case')
  const findRegexBtn = document.getElementById('find-regex')
  const findCountEl = document.getElementById('find-count')
  const compareBar = document.getElementById('compare-bar')
  const compareLabelEl = document.getElementById('compare-label')
  const tableHead = document.getElementById('table-head')

  let meta = null
  let activeRepo = null
  let data = null
  let branches = []
  let workspaces = []
  let remotes = []
  let limit = INITIAL_LIMIT
  let selected = null
  let compare = null
  let detail = null
  let detailToken = 0
  const collapsedDirs = new Set()
  let columnState = UI.defaultColumnState()
  let branchFilter = { mode: 'all', patterns: [], selected: [] }
  let settings = defaultSettings()
  let showRemote = true
  let hasStoredBranchFilter = false
  let findOpen = false
  let findQuery = ''
  let findCaseSensitive = false
  let findRegex = false
  let findMarks = []
  let findIndex = 0
  let toastTimer = null
  let tipTimer = null
  let tipHash = null
  let activeModal = null
  let refsContainingCache = new Map()
  let reviewState = {}
  let remoteConfigSnapshot = null
  let settingsActiveTab = 'general'
  let userDetailsState = {
    loaded: false,
    loading: false,
    saving: false,
    userName: '',
    userEmail: '',
    scope: 'local',
    error: '',
    status: ''
  }

  function defaultSettings() {
    return {
      dateFormat: 'Date & Time',
      dateType: 'Author Date',
      graphStyle: 'rounded',
      initialLoadCommits: INITIAL_LIMIT,
      loadMoreCommits: MORE_STEP,
      showCurrentBranchByDefault: false,
      showUncommittedChanges: true,
      autoCenterCommitDetailsView: true,
      fetchAvatars: false,
      maxDepthOfRepoSearch: 0,
      showStatusBarItem: true,
      tabIconColourTheme: 'colour',
      issueLink: {
        enabled: false,
        template: 'https://github.com/{owner}/{repo}/issues/{issue}'
      },
      pr: {
        enabled: false,
        template: 'https://github.com/{owner}/{repo}/compare/{base}...{branch}?expand=1',
        baseBranch: 'main'
      },
      palette: null
    }
  }

  function normalizeSettings(raw) {
    const base = defaultSettings()
    if (!raw || typeof raw !== 'object') return base
    if (raw.dateFormat === 'Date Only' || raw.dateFormat === 'Relative' || raw.dateFormat === 'Date & Time') {
      base.dateFormat = raw.dateFormat
    }
    if (raw.dateType === 'Commit Date' || raw.dateType === 'Author Date') base.dateType = raw.dateType
    if (raw.graphStyle === 'angular' || raw.graphStyle === 'rounded') base.graphStyle = raw.graphStyle
    const intIn = (value, fallback, min, max) => {
      const n = Number(value)
      if (!Number.isFinite(n)) return fallback
      return Math.max(min, Math.min(max, Math.round(n)))
    }
    base.initialLoadCommits = intIn(raw.initialLoadCommits, base.initialLoadCommits, 10, 5000)
    base.loadMoreCommits = intIn(raw.loadMoreCommits, base.loadMoreCommits, 10, 5000)
    base.maxDepthOfRepoSearch = intIn(raw.maxDepthOfRepoSearch, base.maxDepthOfRepoSearch, 0, 10)
    for (const key of [
      'showCurrentBranchByDefault',
      'showUncommittedChanges',
      'autoCenterCommitDetailsView',
      'fetchAvatars',
      'showStatusBarItem'
    ]) {
      if (typeof raw[key] === 'boolean') base[key] = raw[key]
    }
    if (raw.tabIconColourTheme === 'grey' || raw.tabIconColourTheme === 'colour') {
      base.tabIconColourTheme = raw.tabIconColourTheme
    }
    if (raw.issueLink && typeof raw.issueLink === 'object') {
      base.issueLink.enabled = Boolean(raw.issueLink.enabled)
      if (typeof raw.issueLink.template === 'string') base.issueLink.template = raw.issueLink.template
    }
    if (raw.pr && typeof raw.pr === 'object') {
      base.pr.enabled = Boolean(raw.pr.enabled)
      if (typeof raw.pr.template === 'string') base.pr.template = raw.pr.template
      if (typeof raw.pr.baseBranch === 'string') base.pr.baseBranch = raw.pr.baseBranch
    }
    if (Array.isArray(raw.palette) && raw.palette.length === 8) {
      const colors = raw.palette.filter((color) => typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color))
      if (colors.length === 8) base.palette = colors
    }
    return base
  }

  function normalizeBranchFilter(raw) {
    if (!raw || typeof raw !== 'object') return { mode: 'all', patterns: [], selected: [] }
    const mode = raw.mode === 'glob' || raw.mode === 'selected' ? raw.mode : 'all'
    return {
      mode,
      patterns: Array.isArray(raw.patterns) ? raw.patterns.filter((p) => typeof p === 'string') : [],
      selected: Array.isArray(raw.selected) ? raw.selected.filter((s) => typeof s === 'string') : []
    }
  }

  function showFatal(error) {
    try {
      const box = document.createElement('pre')
      box.className = 'fatal-error'
      box.textContent = 'Git Graph error: ' + (error && (error.stack || error.message) ? error.stack || error.message : String(error))
      document.body.appendChild(box)
      console.error(box.textContent)
    } catch (inner) {
      /* nothing else to do */
    }
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }

  function toStringError(error) {
    return error && error.message ? error.message : String(error)
  }

  async function storeGet(key) {
    try {
      return await orca.storage.get(key)
    } catch (error) {
      return null
    }
  }

  async function storeSet(key, value) {
    try {
      await orca.storage.set(key, value)
    } catch (error) {
      /* storage is best effort */
    }
  }

  function repoKey() {
    if (activeRepo && activeRepo.repoKey) return activeRepo.repoKey
    if (meta && meta.repoKey) return meta.repoKey
    return 'repo'
  }

  function repoPath() {
    return activeRepo ? activeRepo.path : meta && meta.path ? meta.path : ''
  }

  function hostId() {
    return activeRepo ? activeRepo.hostId : meta ? meta.hostId : null
  }

  function isRemote() {
    const id = hostId()
    return Boolean(id && id !== 'local')
  }

  function shortHash(hash) {
    return String(hash || '').slice(0, 8)
  }

  function findCommit(hash) {
    if (!data || !data.commits) return null
    return data.commits.find((commit) => commit.hash === hash) || null
  }

  function renderColor(color) {
    if (!settings.palette || !settings.palette.length) return color
    return UI.remapPaletteColor(color, settings.palette)
  }

  function toast(message, isError, sticky) {
    toastEl.hidden = false
    toastEl.className = 'toast' + (isError ? ' error' : '')
    toastEl.textContent = message
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = null
    toastEl.onclick = () => {
      toastEl.hidden = true
      if (toastTimer) clearTimeout(toastTimer)
      toastTimer = null
    }
    if (!sticky) {
      toastTimer = setTimeout(() => {
        toastEl.hidden = true
        toastTimer = null
      }, 3200)
    }
  }

  async function copyText(text, successMessage) {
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
      toast(successMessage || 'Copied to clipboard')
    } catch (error) {
      toast('Copy failed: ' + toStringError(error), true)
    }
  }

  async function openExternal(url) {
    try {
      if (orca.shell && orca.shell.openExternal) {
        const result = await orca.shell.openExternal(url)
        if (result && result.opened === false) toast('Could not open link: ' + (result.reason || 'cancelled'), true)
      } else if (typeof window.open === 'function') {
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    } catch (error) {
      toast('Could not open link: ' + toStringError(error), true)
    }
  }

  /* ---------- storage-backed UI state ---------- */

  async function loadRepoUiState() {
    const key = repoKey()
    columnState = UI.normalizeColumnState(await storeGet('columns:' + key))
    const rawBranchFilter = await storeGet('branchFilter:' + key)
    hasStoredBranchFilter = Boolean(rawBranchFilter)
    branchFilter = normalizeBranchFilter(rawBranchFilter)
    settings = normalizeSettings(await storeGet('repoSettings:' + key))
    limit = settings.initialLoadCommits
    showRemote = true
  }

  async function saveColumns() {
    await storeSet('columns:' + repoKey(), columnState)
  }

  async function saveBranchFilter() {
    await storeSet('branchFilter:' + repoKey(), branchFilter)
  }

  async function saveSettings() {
    await storeSet('repoSettings:' + repoKey(), settings)
  }

  async function reviewKey(hash) {
    return 'review:' + repoKey() + ':' + hash
  }

  async function loadReviewState(hash) {
    const raw = await storeGet(await reviewKey(hash))
    reviewState = UI.pruneReviewState(raw, Date.now(), REVIEW_MAX_AGE_DAYS)
    return reviewState
  }

  async function saveReviewState(hash) {
    await storeSet(await reviewKey(hash), reviewState)
  }

  /* ---------- meta / data ---------- */

  async function loadMeta() {
    try {
      const doc = await orca.document.get()
      const text = doc.content && doc.content.kind === 'text' ? doc.content.text : ''
      meta = JSON.parse(text)
      activeRepo = {
        repoKey: meta.repoKey,
        repoName: meta.repoName || meta.repoKey,
        workspaceId: meta.workspaceId,
        hostId: meta.hostId,
        path: meta.path,
        branch: meta.branch
      }
    } catch (error) {
      meta = null
      activeRepo = null
    }
  }

  async function loadWorkspaces() {
    try {
      const result = await orca.plugin.request('meta.workspaces', {
        repoKey: activeRepo && activeRepo.repoKey ? activeRepo.repoKey : meta && meta.repoKey ? meta.repoKey : undefined,
        workspaceId: activeRepo && activeRepo.workspaceId ? activeRepo.workspaceId : undefined
      })
      if (result.notice) toast(result.notice, true)
      const list = []
      for (const repo of result.repos || []) {
        for (const wt of repo.worktrees || []) {
          list.push({
            repoKey: wt.repoKey || repo.key,
            repoName: repo.name,
            workspaceId: wt.id,
            hostId: wt.hostId,
            path: wt.path,
            branch: wt.branch,
            label: repo.name + (wt.isMain ? '' : ' / ' + wt.name)
          })
        }
      }
      workspaces = list
    } catch (error) {
      workspaces = []
    }
  }

  async function loadGraph() {
    if (!activeRepo || !activeRepo.path) {
      data = null
      return
    }
    try {
        const result = await orca.plugin.request('graph.data', {
          repoKey: activeRepo.repoKey,
          repoName: activeRepo.repoName,
          path: activeRepo.path,
          workspaceId: activeRepo.workspaceId,
          hostId: activeRepo.hostId,
          limit
        })
      data = result
      if (data && data.branch) activeRepo.branch = data.branch
    } catch (error) {
      data = {
        repoKey: activeRepo.repoKey,
        repoName: activeRepo.repoName,
        path: activeRepo.path,
        branch: null,
        detached: false,
        commits: [],
        truncated: false,
        uncommitted: { count: 0, date: null },
        error: toStringError(error)
      }
    }
  }

  async function loadBranches() {
    if (!activeRepo || !activeRepo.path) {
      branches = []
      return
    }
    try {
        const result = await orca.plugin.request('git.branches', {
          path: activeRepo.path,
          workspaceId: activeRepo.workspaceId,
          hostId: activeRepo.hostId
        })
      branches = result.branches || []
    } catch (error) {
      branches = []
    }
  }

  let refreshInFlight = null
  let refreshQueued = false
  function refreshAll() {
    if (refreshInFlight) {
      refreshQueued = true
      return refreshInFlight
    }
    const run = (async () => {
      if (!activeRepo || !activeRepo.path) {
        render()
        return
      }
      await Promise.all([loadGraph(), loadBranches()])
      refsContainingCache.clear()
      render()
    })().catch((error) => {
      toast(toStringError(error), true)
    })
    refreshInFlight = run
    void run.then(() => {
      if (refreshInFlight !== run) return
      refreshInFlight = null
      if (refreshQueued) {
        refreshQueued = false
        void refreshAll()
      }
    })
    return run
  }

  async function reloadWithDetail() {
    const prev = detail
    await refreshAll()
    if (!prev) return
    if (prev.kind === 'commit') {
      if (findCommit(prev.hash) || (data && data.truncated)) {
        await openCommitDetail(prev.hash, { keepSelection: true })
      } else {
        closeDetail()
      }
    } else if (prev.kind === 'uncommitted') {
      await openUncommittedDetail()
    } else if (prev.kind === 'compare') {
      await openCompare(prev.from, prev.to)
    }
  }

  function updateControlBar() {
    repoSelectBtn.textContent = activeRepo && activeRepo.repoName ? activeRepo.repoName : 'No repository'
    repoSelectBtn.title = activeRepo ? activeRepo.path : 'Repository'
    branchesSelectBtn.textContent = branchFilterLabel()
    showRemoteEl.checked = showRemote
    if (remoteBadgeEl) {
      if (isRemote()) {
        remoteBadgeEl.hidden = false
        remoteBadgeEl.title = 'Remote helper (SSH) — ' + String(hostId() || '')
      } else {
        remoteBadgeEl.hidden = true
        remoteBadgeEl.title = ''
      }
    }
  }

  function render() {
    updateControlBar()
    renderTable()
  }

  function branchFilterLabel() {
    if (branchFilter.mode === 'glob') {
      return 'Custom: ' + ((branchFilter.patterns || []).join(', ') || '*')
    }
    if (branchFilter.mode === 'selected') {
      const names = branchFilter.selected || []
      if (names.length === 1) return names[0]
      return 'Selected Branches (' + names.length + ')'
    }
    return 'Show All'
  }

  /* ---------- SVG graph (mhutchie v1.4.6 geometry) ---------- */

  function laneX(index) {
    return SWIMLANE_OFFSET_X + SWIMLANE_WIDTH * index
  }

  function graphSvgWidth(maxLanes) {
    return Math.max(SWIMLANE_WIDTH, Math.max(1, maxLanes) * SWIMLANE_WIDTH)
  }

  function graphColumnWidth(maxLanes) {
    // mhutchie main.ts graph column: max(graph.getWidth() + 16, 64)
    return Math.max(graphSvgWidth(maxLanes) + 16, 64)
  }

  function createPath(color, strokeWidth, cls) {
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('class', 'line' + (cls ? ' ' + cls : ''))
    path.setAttribute('fill', 'none')
    path.setAttribute('stroke-width', String(strokeWidth))
    path.setAttribute('stroke-linecap', 'round')
    path.setAttribute('stroke', color)
    return path
  }

  /** mhutchie draws a background-coloured 4px shadow path under every 2px lane path. */
  function appendGraphPath(svg, d, color, strokeWidth, cls) {
    const shadow = createPath('var(--orca-background)', 4, 'shaddow')
    shadow.setAttribute('stroke-opacity', '0.75')
    shadow.setAttribute('d', d)
    if (cls) shadow.classList.add(cls)
    svg.appendChild(shadow)
    const line = createPath(color, strokeWidth || 2)
    line.setAttribute('d', d)
    if (cls) line.classList.add(cls)
    svg.appendChild(line)
  }

  function appendVertical(svg, x, y1, y2, color, cls) {
    appendGraphPath(svg, `M ${x} ${y1} V ${y2}`, color, 2, cls)
  }

  function drawCircle(index, radius, fill, stroke, strokeWidth, cls) {
    const circle = document.createElementNS(SVG_NS, 'circle')
    circle.setAttribute('class', 'node' + (cls ? ' ' + cls : ''))
    circle.setAttribute('cx', String(laneX(index)))
    circle.setAttribute('cy', String(SWIMLANE_HEIGHT / 2))
    circle.setAttribute('r', String(radius))
    circle.setAttribute('fill', fill || 'none')
    if (stroke) circle.setAttribute('stroke', stroke)
    if (strokeWidth) circle.setAttribute('stroke-width', String(strokeWidth))
    return circle
  }

  function transitionPath(fromIndex, fromY, toIndex, toY) {
    const x1 = laneX(fromIndex)
    const x2 = laneX(toIndex)
    if (x1 === x2) return `M ${x1} ${fromY} V ${toY}`
    const d = SWIMLANE_HEIGHT * 0.8
    if (fromY === 0 && toY === SWIMLANE_HEIGHT) {
      return `M ${x1} 0 C ${x1} ${d} ${x2} ${SWIMLANE_HEIGHT - d} ${x2} ${SWIMLANE_HEIGHT}`
    }
    if (fromY === SWIMLANE_HEIGHT / 2 && toY === SWIMLANE_HEIGHT) {
      return `M ${x1} ${fromY} C ${x2} ${fromY} ${x2} ${fromY} ${x2} ${SWIMLANE_HEIGHT}`
    }
    const mid = (fromY + toY) / 2
    return `M ${x1} ${fromY} C ${x1} ${mid} ${x2} ${mid} ${x2} ${toY}`
  }

  function findOutputLane(output, id, used, preferredIndex) {
    if (
      preferredIndex !== undefined &&
      preferredIndex >= 0 &&
      preferredIndex < output.length &&
      output[preferredIndex].id === id &&
      !used.has(preferredIndex)
    ) {
      return preferredIndex
    }
    for (let i = 0; i < output.length; i++) {
      if (!used.has(i) && output[i].id === id) return i
    }
    for (let i = 0; i < output.length; i++) {
      if (output[i].id === id) return i
    }
    return -1
  }

  function buildRowGraphSvg(commit, graphWidth) {
    const input = commit.inputSwimlanes || []
    const output = commit.outputSwimlanes || []
    const parents = commit.parents || []
    const svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('class', 'graph-svg')
    svg.setAttribute('width', String(graphWidth))
    svg.setAttribute('height', String(SWIMLANE_HEIGHT))

    const inputIndex = input.findIndex((node) => node.id === commit.hash)
    let circleIndex = inputIndex
    if (circleIndex === -1) {
      if (parents.length > 0) {
        const firstParentOut = output.findIndex((node) => node.id === parents[0])
        circleIndex = firstParentOut !== -1 ? firstParentOut : input.length
      } else {
        circleIndex = input.length
      }
    }
    const circleColor =
      circleIndex < output.length
        ? renderColor(output[circleIndex].color)
        : inputIndex !== -1
          ? renderColor(input[inputIndex].color)
          : renderColor('#0085d9')

    const usedOutput = new Set()

    // Non-node input lanes continue to their matching output lane (vertical when
    // unchanged; a rounded cubic transition when their lane index shifts).
    for (let index = 0; index < input.length; index++) {
      if (input[index].id === commit.hash) continue
      const outIndex = findOutputLane(output, input[index].id, usedOutput, index)
      if (outIndex === -1) continue
      usedOutput.add(outIndex)
      const color = renderColor(input[index].color)
      appendGraphPath(svg, transitionPath(index, 0, outIndex, SWIMLANE_HEIGHT), color, 2)
    }

    // Incoming segment from the previous row into this commit node.
    if (inputIndex !== -1) {
      appendVertical(svg, laneX(circleIndex), 0, SWIMLANE_HEIGHT / 2, renderColor(input[inputIndex].color))
    }

    // Every parent continues to its output lane; extra merge parents branch from
    // the node with a smooth curve to their lane.
    const drawnParents = new Set()
    for (let p = 0; p < parents.length; p++) {
      const parentHash = parents[p]
      if (drawnParents.has(parentHash)) continue
      drawnParents.add(parentHash)
      const preferred = p === 0 && output[circleIndex]?.id === parentHash ? circleIndex : undefined
      let outIndex = findOutputLane(output, parentHash, usedOutput, preferred)
      if (outIndex === -1) outIndex = findOutputLane(output, parentHash, new Set(), preferred)
      if (outIndex === -1) continue
      usedOutput.add(outIndex)
      const color = renderColor(output[outIndex].color)
      if (outIndex === circleIndex) {
        appendVertical(svg, laneX(circleIndex), SWIMLANE_HEIGHT / 2, SWIMLANE_HEIGHT, color)
      } else {
        appendGraphPath(
          svg,
          transitionPath(circleIndex, SWIMLANE_HEIGHT / 2, outIndex, SWIMLANE_HEIGHT),
          color,
          2
        )
      }
    }

    if (commit.kind === 'HEAD') {
      svg.appendChild(drawCircle(circleIndex, CIRCLE_RADIUS, 'var(--orca-background)', circleColor, 2, 'current'))
    } else {
      svg.appendChild(drawCircle(circleIndex, CIRCLE_RADIUS, circleColor, 'var(--orca-background)', 1))
    }
    return svg
  }

  function buildDetailContinuationSvg(lanes, graphWidth) {
    const list = lanes || []
    const svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('class', 'graph-svg graph-continuation')
    svg.setAttribute('width', String(graphWidth))
    svg.setAttribute('height', '100%')
    svg.setAttribute('viewBox', `0 0 ${graphWidth} 100`)
    svg.setAttribute('preserveAspectRatio', 'none')
    for (let index = 0; index < list.length; index++) {
      const color = renderColor(list[index].color)
      const x = laneX(index)
      for (const cls of ['shaddow', 'line']) {
        const path = createPath(
          cls === 'shaddow' ? 'var(--orca-background)' : color,
          cls === 'shaddow' ? 4 : 2,
          cls
        )
        path.setAttribute('vector-effect', 'non-scaling-stroke')
        if (cls === 'shaddow') path.setAttribute('stroke-opacity', '0.75')
        path.setAttribute('d', `M ${x} 0 V 100`)
        svg.appendChild(path)
      }
    }
    return svg
  }

  function infoIconSvg(graphWidth) {
    const svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('class', 'graph-svg')
    svg.setAttribute('width', String(graphWidth))
    svg.setAttribute('height', String(SWIMLANE_HEIGHT))
    svg.appendChild(drawCircle(0, 5, 'none', 'var(--orca-muted-foreground)', 1.5))
    svg.appendChild(drawCircle(0, 1.5, 'var(--orca-muted-foreground)', undefined, undefined))
    return svg
  }

  function computeGraphWidth(commits) {
    let maxLanes = 1
    for (const commit of commits || []) {
      maxLanes = Math.max(maxLanes, (commit.inputSwimlanes || []).length, (commit.outputSwimlanes || []).length)
    }
    return graphColumnWidth(maxLanes)
  }

  /* ---------- tooltip ---------- */

  function attachGraphTooltip(cell, commit) {
    cell.addEventListener('mouseenter', (event) => {
      if (tipTimer) clearTimeout(tipTimer)
      const x = event.clientX
      const y = event.clientY
      tipTimer = setTimeout(() => {
        void showGraphTooltip(commit, x, y)
      }, 180)
    })
    cell.addEventListener('mousemove', (event) => {
      if (!tooltipEl.hidden) positionTooltip(event.clientX, event.clientY)
    })
    cell.addEventListener('mouseleave', () => {
      if (tipTimer) clearTimeout(tipTimer)
      tipHash = null
      tooltipEl.hidden = true
    })
  }

  function positionTooltip(x, y) {
    const w = tooltipEl.offsetWidth || 240
    const h = tooltipEl.offsetHeight || 60
    let left = x + 14
    let top = y + 14
    if (left + w > window.innerWidth - 6) left = Math.max(4, x - w - 10)
    if (top + h > window.innerHeight - 6) top = Math.max(4, y - h - 10)
    tooltipEl.style.left = left + 'px'
    tooltipEl.style.top = top + 'px'
  }

  async function showGraphTooltip(commit, x, y) {
    tipHash = commit.hash
    tooltipEl.hidden = false
    tooltipEl.textContent = ''
    tooltipEl.appendChild(
      el('div', 'tooltip-title', shortHash(commit.hash) + ' · ' + UI.emojify(commit.subject))
    )
    tooltipEl.appendChild(el('div', 'tooltip-row', 'Loading references…'))
    positionTooltip(x, y)
    let refs = refsContainingCache.get(commit.hash)
    if (!refs) {
      try {
          const result = await orca.plugin.request('graph.refsContaining', {
            path: repoPath(),
            hash: commit.hash,
            workspaceId: activeRepo ? activeRepo.workspaceId : undefined,
            hostId: hostId()
          })
        refs = result.refs || []
        refsContainingCache.set(commit.hash, refs)
      } catch (error) {
        refs = []
      }
    }
    if (tipHash !== commit.hash) return
    tooltipEl.textContent = ''
    tooltipEl.appendChild(
      el('div', 'tooltip-title', shortHash(commit.hash) + ' · ' + UI.emojify(commit.subject))
    )
    const groups = [
      ['head', 'HEAD'],
      ['branch', 'Branches'],
      ['remote', 'Remote branches'],
      ['tag', 'Tags'],
      ['stash', 'Stashes']
    ]
    let any = false
    for (const [type, label] of groups) {
      const names = refs.filter((ref) => ref.type === type).map((ref) => ref.name)
      if (!names.length) continue
      any = true
      const row = el('div', 'tooltip-row')
      if (type === 'head') {
        row.appendChild(el('span', 'tooltip-label', 'HEAD'))
      } else {
        row.appendChild(el('span', 'tooltip-label', label + ': '))
        row.appendChild(document.createTextNode(names.join(', ')))
      }
      tooltipEl.appendChild(row)
    }
    if (!any) tooltipEl.appendChild(el('div', 'tooltip-row', 'Not contained in any branch or tag'))
    positionTooltip(x, y)
  }

  /* ---------- table rendering ---------- */

  function applyColumnState() {
    for (const col of UI.DEFAULT_COLUMNS) {
      const th = tableHead.querySelector(`th[data-col="${col.key}"]`)
      if (!th) continue
      if (col.key === 'graph') continue
      const width = columnState.widths[col.key]
      th.style.width = typeof width === 'number' && width > 0 ? width + 'px' : ''
      if (col.hideable) {
        commitTable.classList.toggle('hide-' + col.key, Boolean(columnState.hidden[col.key]))
      }
    }
  }

  function appendHighlighted(container, text, wrapTag) {
    const value = String(text === undefined || text === null ? '' : text)
    const query = findOpen && findQuery ? findQuery.trim() : ''
    if (!query) {
      container.appendChild(wrapTag ? el(wrapTag, '', value) : document.createTextNode(value))
      return
    }
    const matches = UI.findMatches(value, query, {
      caseSensitive: findCaseSensitive,
      regex: findRegex
    })
    if (!matches.length) {
      container.appendChild(wrapTag ? el(wrapTag, '', value) : document.createTextNode(value))
      return
    }
    let last = 0
    for (const match of matches) {
      if (match.start > last) {
        const chunk = value.slice(last, match.start)
        container.appendChild(wrapTag ? el(wrapTag, '', chunk) : document.createTextNode(chunk))
      }
      const mark = el('mark', 'find-match', value.slice(match.start, match.end))
      container.appendChild(mark)
      last = match.end
    }
    if (last < value.length) {
      const tail = value.slice(last)
      container.appendChild(wrapTag ? el(wrapTag, '', tail) : document.createTextNode(tail))
    }
  }

  function addMessageRow(message) {
    const tr = el('tr', 'empty-row')
    const td = el('td', 'empty', message)
    td.colSpan = 5
    tr.appendChild(td)
    commitBody.appendChild(tr)
  }

  function rowSelectionClasses(tr, target) {
    if (selected === target) tr.classList.add('selected')
    if (compare && compare.from === target) tr.classList.add('compare-from')
    if (compare && compare.to === target) tr.classList.add('compare-to')
  }

  function renderTable() {
    commitBody.textContent = ''
    applyColumnState()
    if (!meta || !activeRepo || !activeRepo.path) {
      addMessageRow('This graph file has no repository target.')
      updateCompareBar()
      return
    }
    if (!data) {
      addMessageRow('Loading…')
      updateCompareBar()
      return
    }
    if (data.error) {
      addMessageRow(data.error)
      updateCompareBar()
      return
    }
    const visible = UI.filterCommitsByBranches(data.commits || [], branchFilter, showRemote)
    const graphWidth = computeGraphWidth(visible)
    commitTable.style.setProperty('--graph-width', graphWidth + 'px')

    const uncommitted = data.uncommitted || { count: 0, date: null }
    if (uncommitted.count > 0 && settings.showUncommittedChanges !== false) {
      const tr = el('tr', 'row uncommitted')
      tr.dataset.hash = 'uncommitted'
      rowSelectionClasses(tr, 'uncommitted')
      const graphTd = el('td', 'col-graph')
      graphTd.appendChild(infoIconSvg(graphWidth))
      tr.appendChild(graphTd)
      const descTd = el('td', 'col-desc')
      const descSpan = el('span', 'desc-text')
      appendHighlighted(descSpan, `Uncommitted Changes (${uncommitted.count})`)
      descTd.appendChild(descSpan)
      tr.appendChild(descTd)
      const dateTd = el('td', 'col-date')
      appendHighlighted(dateTd, uncommitted.date ? UI.formatDate(uncommitted.date, settings.dateFormat) : '')
      tr.appendChild(dateTd)
      tr.appendChild(el('td', 'col-author', '*'))
      tr.appendChild(el('td', 'col-commit', '*'))
      tr.addEventListener('click', (event) => handleRowClick('uncommitted', event))
      tr.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        event.stopPropagation()
        openUncommittedMenu(event)
      })
      commitBody.appendChild(tr)
      if (detailMatches('uncommitted')) {
        commitBody.appendChild(
          renderInlineDetailRow('uncommitted', graphWidth, (visible[0] && visible[0].inputSwimlanes) || [])
        )
      }
    }

    for (const commit of visible) {
      const tr = el(
        'tr',
        'row commit' + (commit.muted ? ' muted' : '') + (commit.kind === 'HEAD' ? ' current' : '')
      )
      tr.dataset.hash = commit.hash
      tr.tabIndex = 0
      rowSelectionClasses(tr, commit.hash)
      tr.title = commit.hash

      const graphTd = el('td', 'col-graph')
      graphTd.appendChild(buildRowGraphSvg(commit, graphWidth))
      attachGraphTooltip(graphTd, commit)
      tr.appendChild(graphTd)

      const descTd = el('td', 'col-desc')
      const descCell = el('div', 'desc-cell')
      const descRefs = el('div', 'desc-refs')
      const visibleRefs = (commit.refs || []).filter((ref) => UI.refVisible(ref, showRemote))
      const folded = UI.foldRefs(visibleRefs, MAX_VISIBLE_REFS)
      for (const ref of folded.visible) {
        descRefs.appendChild(createRefPill(ref, commit, true))
      }
      if (folded.hidden.length > 0) {
        const more = el('span', 'git-ref-more', '+' + folded.hidden.length)
        more.title = 'More refs: ' + folded.hidden.map((ref) => ref.name).join(', ')
        more.setAttribute(
          'aria-label',
          folded.hidden.length + ' more refs: ' + folded.hidden.map((ref) => ref.name).join(', ')
        )
        descRefs.appendChild(more)
      }
      descCell.appendChild(descRefs)
      const prefix = UI.commitTypePrefix(commit)
      const descSpan = el('span', 'desc-text desc-subject')
      appendHighlighted(descSpan, prefix + UI.emojify(commit.subject))
      descSpan.title = prefix + UI.emojify(commit.subject)
      descCell.appendChild(descSpan)
      descTd.appendChild(descCell)
      tr.appendChild(descTd)

      const dateMs =
        settings.dateType === 'Commit Date' && typeof commit.commitDate === 'number'
          ? commit.commitDate
          : commit.authorDate
      const dateText = UI.formatDate(dateMs, settings.dateFormat)
      const dateTd = el('td', 'col-date')
      appendHighlighted(dateTd, dateText)
      dateTd.title = dateText
      tr.appendChild(dateTd)

      const authorTd = el('td', 'col-author')
      appendHighlighted(authorTd, commit.author)
      authorTd.title = commit.author
      tr.appendChild(authorTd)

      const commitTd = el('td', 'col-commit')
      appendHighlighted(commitTd, shortHash(commit.hash))
      commitTd.title = commit.hash
      tr.appendChild(commitTd)

      const activate = (event) => handleRowClick(commit.hash, event)
      tr.addEventListener('click', activate)
      tr.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          activate(event)
        }
      })
      tr.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        event.stopPropagation()
        openCommitMenu(commit, event)
      })
      commitBody.appendChild(tr)
      if (detailMatches(commit.hash)) {
        commitBody.appendChild(renderInlineDetailRow(commit.hash, graphWidth, commit.outputSwimlanes || []))
      }
    }

    if (!(uncommitted.count > 0) && detailMatches('uncommitted')) {
      commitBody.appendChild(
        renderInlineDetailRow('uncommitted', graphWidth, (visible[0] && visible[0].inputSwimlanes) || [])
      )
    }

    if (data.truncated) {
      const tr = el('tr', 'load-more-row')
      const td = el('td')
      td.colSpan = 5
      const btn = el('button', 'btn load-more', 'Load More Commits')
      btn.type = 'button'
      btn.addEventListener('click', () => {
        limit += settings.loadMoreCommits || MORE_STEP
        void refreshAll()
      })
      td.appendChild(btn)
      tr.appendChild(td)
      commitBody.appendChild(tr)
    }

    if (!visible.length && !(uncommitted.count > 0)) {
      addMessageRow('No commits found.')
    }
    finalizeFind()
    updateCompareBar()
  }

  function updateCompareBar() {
    if (compare) {
      compareBar.hidden = false
      compareLabelEl.textContent =
        'Compare ' +
        compareLabel(compare.from) +
        ' ↔ ' +
        compareLabel(compare.to) +
        ' (click another commit with Ctrl/Cmd to change)'
    } else {
      compareBar.hidden = true
      compareLabelEl.textContent = ''
    }
  }

  function compareLabel(target) {
    return target === 'uncommitted' ? 'Uncommitted Changes' : shortHash(target)
  }

  /* ---------- find widget ---------- */

  function openFind() {
    findOpen = true
    findBar.hidden = false
    if (findCaseBtn) findCaseBtn.setAttribute('aria-pressed', String(findCaseSensitive))
    if (findRegexBtn) findRegexBtn.setAttribute('aria-pressed', String(findRegex))
    findInput.focus()
    if (findInput.select) findInput.select()
  }

  function closeFind() {
    findOpen = false
    findQuery = ''
    findInput.value = ''
    findBar.hidden = true
    findIndex = 0
    findMarks = []
    findCaseSensitive = false
    findRegex = false
    if (findCaseBtn) findCaseBtn.setAttribute('aria-pressed', 'false')
    if (findRegexBtn) findRegexBtn.setAttribute('aria-pressed', 'false')
    render()
  }

  function finalizeFind() {
    findMarks = Array.from(commitBody.querySelectorAll('mark.find-match'))
    if (findIndex >= findMarks.length) findIndex = 0
    updateFindDisplay(false)
  }

  function updateFindDisplay(scroll) {
    const total = findMarks.length
    findCountEl.textContent = total ? `${findIndex + 1} of ${total}` : '0 of 0'
    findMarks.forEach((mark, index) => {
      mark.classList.toggle('current', index === findIndex)
    })
    if (scroll && total > 0) {
      const current = findMarks[findIndex]
      if (current && current.scrollIntoView) current.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  }

  function stepFind(delta) {
    if (!findMarks.length) {
      updateFindDisplay(false)
      return
    }
    findIndex = (findIndex + delta + findMarks.length) % findMarks.length
    updateFindDisplay(true)
  }

  /* ---------- selection & details ---------- */

  function detailTarget() {
    if (!detail) return null
    if (detail.kind === 'commit') return detail.hash
    if (detail.kind === 'uncommitted' || detail.kind === 'compare') {
      return detail.kind === 'uncommitted' ? 'uncommitted' : detail.to || null
    }
    return null
  }

  function detailMatches(target) {
    return Boolean(detail) && detailTarget() === target
  }

  function handleRowClick(target, event) {
    if ((event.ctrlKey || event.metaKey) && selected && selected !== target) {
      startCompare(selected, target)
      return
    }
    selected = target
    compare = null
    if (detailMatches(target)) {
      closeDetail()
      renderTable()
      return
    }
    renderTable()
    if (target === 'uncommitted') {
      void openUncommittedDetail()
    } else {
      void openCommitDetail(target)
    }
  }

  function startCompare(from, to) {
    if (!from || !to || from === to) return
    selected = from
    compare = { from, to }
    void openCompare(from, to)
  }

  function closeDetail() {
    detail = null
    detailToken += 1
  }

  function clearCompare() {
    compare = null
    closeDetail()
    renderTable()
  }

  function refColorFor(ref) {
    if (ref.type === 'tag') return '#e8a33d'
    if (ref.type === 'stash') return '#8957e5'
    if (ref.type === 'remote') return renderColor(ref.color || '#d9008f')
    return renderColor(ref.color || '#0085d9')
  }

  function createRefPill(ref, commit, interactive) {
    const pill = el('span', 'git-ref ref-' + ref.type)
    const currentBranch = data ? data.branch : null
    if (currentBranch && ref.name === currentBranch && (ref.type === 'head' || ref.type === 'branch')) {
      pill.classList.add('active')
    }
    pill.dataset.ref = ref.name
    pill.dataset.refType = ref.type
    pill.style.setProperty('--ref-color', refColorFor(ref))
    pill.title = ref.type + ': ' + ref.name
    const icon = el('span', 'ref-icon')
    icon.innerHTML = ref.type === 'tag' ? GIT_GRAPH_ICONS.tag : GIT_GRAPH_ICONS.branch
    pill.appendChild(icon)
    const nameSpan = el('span', 'ref-name')
    appendHighlighted(nameSpan, ref.name)
    pill.appendChild(nameSpan)
    if (interactive) {
      pill.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        event.stopPropagation()
        openRefMenu(ref, commit, event)
      })
      pill.addEventListener('click', (event) => event.stopPropagation())
      if (ref.type === 'branch' || ref.type === 'head') {
        pill.addEventListener('dblclick', (event) => {
          event.stopPropagation()
          if (ref.name === currentBranch) return
          void runOp({ action: 'checkout-branch', branch: ref.name }, 'Checked out ' + ref.name)
        })
      }
    }
    return pill
  }

  function appendRefPills(container, refs) {
    const visible = (refs || []).filter((ref) => UI.refVisible(ref, showRemote))
    const folded = UI.foldRefs(visible, MAX_VISIBLE_REFS)
    for (const ref of folded.visible) {
      container.appendChild(createRefPill(ref, null, false))
    }
    if (folded.hidden.length > 0) {
      const more = el('span', 'git-ref-more', '+' + folded.hidden.length)
      more.title = folded.hidden.map((ref) => ref.name).join(', ')
      container.appendChild(more)
    }
  }

  function appendEmail(container, email) {
    if (!email) return
    const link = el('a', 'mailto-link', email)
    link.href = 'mailto:' + encodeURIComponent(email)
    link.title = 'Email ' + email
    link.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void openExternal('mailto:' + email)
    })
    container.appendChild(link)
  }

  function formatFullCommitDate(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return ''
    const date = new Date(ms)
    if (Number.isNaN(date.getTime())) return ''
    // mhutchie main.ts uses Date#toString(): weekday, date, time, GMT offset and zone.
    return date.toString()
  }

  function appendPerson(container, name, email) {
    const person = String(name || '')
    container.appendChild(el('span', 'detail-person-name', person))
    if (email) {
      if (person) container.appendChild(document.createTextNode(' <'))
      appendEmail(container, email)
      if (person) container.appendChild(document.createTextNode('>'))
    }
  }

  function appendLinkedText(container, text) {
    const parts = UI.linkifyIssues(text, settings.issueLink)
    for (const part of parts) {
      if (part.type === 'link') {
        const link = el('a', '', part.text)
        link.href = part.url
        link.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          void openExternal(part.url)
        })
        container.appendChild(link)
      } else {
        appendUrlLinks(container, part.text)
      }
    }
  }

  function appendUrlLinks(container, text) {
    const re = /https?:\/\/[^\s<>"']+/g
    let last = 0
    let match
    while ((match = re.exec(text)) !== null) {
      if (match.index > last) container.appendChild(document.createTextNode(text.slice(last, match.index)))
      const raw = match[0]
      const url = raw.replace(/[.,;:!?)]+$/, '')
      const link = el('a', '', url)
      link.href = url
      link.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        void openExternal(url)
      })
      container.appendChild(link)
      if (url.length < raw.length) container.appendChild(document.createTextNode(raw.slice(url.length)))
      last = match.index + raw.length
    }
    if (last < text.length) container.appendChild(document.createTextNode(text.slice(last)))
  }

  // Inline SVG icons from mhutchie/vscode-git-graph v1.4.6 (MIT) web/main.ts svgIcons.
  const GIT_GRAPH_ICONS = {
    copy:
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M4 2h6.5L14 5.5V14H4V2zm1.5 1.5v9h7V6h-2.5V3.5H5.5zM2 5h1.5v8.5H10V15H2V5z"/></svg>',
    eye:
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M8 3C4.6 3 1.8 5 1 8c.8 3 3.6 5 7 5s6.2-2 7-5c-.8-3-3.6-5-7-5zm0 8.5A3.5 3.5 0 1 1 8 4.5a3.5 3.5 0 0 1 0 7zM8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/></svg>',
    external:
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M9 2h5v5h-1.5V4.56L7.28 9.78 6.22 8.72l5.22-5.22H9V2zM3 4h4v1.5H4.5v6h6V10H12v3.5H3V4z"/></svg>',    alert:
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M8.893 1.5c-.183-.31-.52-.5-.887-.5s-.703.19-.886.5L.138 13.499a.98.98 0 0 0 0 1.001c.193.31.53.501.886.501h13.964c.367 0 .704-.19.877-.5a1.03 1.03 0 0 0 .01-1.002L8.893 1.5zm.133 11.497H6.987v-2.003h2.039v2.003zm0-3.004H6.987V5.987h2.039v4.006z"/></svg>',
    branch:
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="16" viewBox="0 0 10 16"><path fill-rule="evenodd" d="M10 5c0-1.11-.89-2-2-2a1.993 1.993 0 0 0-1 3.72v.3c-.02.52-.23.98-.63 1.38-.4.4-.86.61-1.38.63-.83.02-1.48.16-2 .45V4.72a1.993 1.993 0 0 0-1-3.72C.88 1 0 1.89 0 3a2 2 0 0 0 1 1.72v6.56c-.59.35-1 .99-1 1.72 0 1.11.89 2 2 2 1.11 0 2-.89 2-2 0-.53-.2-1-.53-1.36.09-.06.48-.41.59-.47.25-.11.56-.17.94-.17 1.05-.05 1.95-.45 2.75-1.25S8.95 7.77 9 6.73h-.02C9.59 6.37 10 5.73 10 5zM2 1.8c.66 0 1.2.55 1.2 1.2 0 .65-.55 1.2-1.2 1.2C1.35 4.2.8 3.65.8 3c0-.65.55-1.2 1.2-1.2zm0 12.41c-.66 0-1.2-.55-1.2-1.2 0-.65.55-1.2 1.2-1.2.65 0 1.2.55 1.2 1.2 0 .65-.55 1.2-1.2 1.2zm6-8c-.66 0-1.2-.55-1.2-1.2 0-.65.55-1.2 1.2-1.2.65 0 1.2.55 1.2 1.2 0 .65-.55 1.2-1.2 1.2z"/></svg>',
    close:
      '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="16" viewBox="0 0 12 16"><path fill-rule="evenodd" d="M7.48 8l3.75 3.75-1.48 1.48L6 9.48l-3.75 3.75-1.48-1.48L4.52 8 .77 4.25l1.48-1.48L6 6.52l3.75-3.75 1.48 1.48L7.48 8z"/></svg>',
    tag:
      '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="16" viewBox="0 0 15 16"><path fill-rule="evenodd" d="M7.73 1.73C7.26 1.26 6.62 1 5.96 1H3.5C2.13 1 1 2.13 1 3.5v2.47c0 .66.27 1.3.73 1.77l6.06 6.06c.39.39 1.02.39 1.41 0l4.59-4.59a.996.996 0 0 0 0-1.41L7.73 1.73zM2.38 7.09c-.31-.3-.47-.7-.47-1.13V3.5c0-.88.72-1.59 1.59-1.59h2.47c.42 0 .83.16 1.13.47l6.14 6.13-4.73 4.73-6.13-6.15zM3.01 3h2v2H3V3h.01z"/></svg>',
    openFolder:
      '<svg xmlns="http://www.w3.org/2000/svg" class="openFolderIcon" viewBox="0 0 30 30"><path d="M 5 4 C 3.895 4 3 4.895 3 6 L 3 9 L 3 11 L 22 11 L 27 11 L 27 8 C 27 6.895 26.105 6 25 6 L 12.199219 6 L 11.582031 4.9707031 C 11.221031 4.3687031 10.570187 4 9.8671875 4 L 5 4 z M 2.5019531 13 C 1.4929531 13 0.77040625 13.977406 1.0664062 14.941406 L 4.0351562 24.587891 C 4.2941563 25.426891 5.0692656 26 5.9472656 26 L 15 26 L 24.052734 26 C 24.930734 26 25.705844 25.426891 25.964844 24.587891 L 28.933594 14.941406 C 29.229594 13.977406 28.507047 13 27.498047 13 L 15 13 L 2.5019531 13 z"/></svg>',
    closedFolder:
      '<svg xmlns="http://www.w3.org/2000/svg" class="closedFolderIcon" viewBox="0 0 30 30"><path d="M 4 3 C 2.895 3 2 3.895 2 5 L 2 8 L 13 8 L 28 8 L 28 7 C 28 5.895 27.105 5 26 5 L 11.199219 5 L 10.582031 3.9707031 C 10.221031 3.3687031 9.5701875 3 8.8671875 3 L 4 3 z M 3 10 C 2.448 10 2 10.448 2 11 L 2 23 C 2 24.105 2.895 25 4 25 L 26 25 C 27.105 25 28 24.105 28 23 L 28 11 C 28 10.448 27.552 10 27 10 L 3 10 z"/></svg>',
    file:
      '<svg xmlns="http://www.w3.org/2000/svg" class="fileIcon" viewBox="0 0 30 30"><path d="M24.707,8.793l-6.5-6.5C18.019,2.105,17.765,2,17.5,2H7C5.895,2,5,2.895,5,4v22c0,1.105,0.895,2,2,2h16c1.105,0,2-0.895,2-2 V9.5C25,9.235,24.895,8.981,24.707,8.793z M18,10c-0.552,0-1-0.448-1-1V3.904L23.096,10H18z"/></svg>',
    loading:
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="32" viewBox="0 0 12 16"><path fill-rule="evenodd" d="M10.24 7.4a4.15 4.15 0 0 1-1.2 3.6 4.346 4.346 0 0 1-5.41.54L4.8 10.4.5 9.8l.6 4.2 1.31-1.26c2.36 1.74 5.7 1.57 7.84-.54a5.876 5.876 0 0 0 1.74-4.46l-1.75-.34zM2.96 5a4.346 4.346 0 0 1 5.41-.54L7.2 5.6l4.3.6-.6-4.2-1.31 1.26c-2.36-1.74-5.7-1.57-7.85.54C.5 5.03-.06 6.65.01 8.26l1.75.35A4.17 4.17 0 0 1 2.96 5z"/></svg>'
  }

  function iconSvg(kind) {
    if (kind === 'folder') {
      return '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2 4.5A1.5 1.5 0 013.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0114 6v5.5a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 11.5z"/></svg>'
    }
    if (kind === 'file') {
      return '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M4 1.5h5l3 3V14.5H4z"/><path d="M9 1.5v3h3"/></svg>'
    }
    return GIT_GRAPH_ICONS[kind] || ''
  }

  function fileKind(name) {
    const ext = String(name || '')
      .toLowerCase()
      .split('.')
      .pop()
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp'].indexOf(ext) !== -1) return 'image'
    if (['csv', 'tsv'].indexOf(ext) !== -1) return 'csv'
    if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'cpp', 'cc', 'c', 'h', 'hpp', 'java', 'go', 'rs', 'cs', 'json', 'yml', 'yaml', 'md', 'html', 'css', 'sql', 'sh', 'ps1'].indexOf(ext) !== -1) {
      return 'code'
    }
    return 'file'
  }

  function patchSectionsByPath(patch) {
    const map = new Map()
    for (const section of UI.parsePatchSections(patch || '')) {
      map.set(section.path, section)
      if (section.oldPath) map.set(section.oldPath, section)
    }
    return map
  }

  function effectiveFileStats(file, patchMap) {
    const section = patchMap.get(file.path) || (file.oldPath ? patchMap.get(file.oldPath) : null)
    return {
      additions: typeof file.additions === 'number' ? file.additions : section ? section.additions : 0,
      deletions: typeof file.deletions === 'number' ? file.deletions : section ? section.deletions : 0
    }
  }

  function openFileDiff(file, kind) {
    const payload = {
      workspaceId: activeRepo ? activeRepo.workspaceId : undefined,
      repoKey: activeRepo ? activeRepo.repoKey : repoKey(),
      repoName: activeRepo ? activeRepo.repoName : undefined,
      path: repoPath(),
      file: file.path,
      staged: false,
      hostId: hostId()
    }
    if (kind && kind.type === 'commit') {
      payload.base = kind.parent || null
      payload.commit = kind.hash
    } else if (kind && kind.type === 'compare' && !kind.uncommitted) {
      payload.base = kind.from
      payload.commit = kind.to
    }
    return orca.plugin
      .request('sc.openDiff', payload)
      .then((result) => {
        if (result && result.opened) {
          if (isRemote() && !result.bridged && !result.visible) {
            toast(
              'Opened diff in editor: ' + file.path + ' — tab opened in this remote worktree; switch to the worktree to view it',
              false,
              true
            )
          } else {
            toast('Opened diff in editor: ' + file.path)
          }
        } else {
          toast('Cannot open diff: ' + ((result && result.reason) || 'unknown error'), true, true)
        }
      })
      .catch((error) => toast('Cannot open diff: ' + toStringError(error), true, true))
  }

  function changedFileRow(file, depth, options) {
    const status = file.status || 'M'
    const row = el('div', 'file-row changed-file-row status-' + status)
    row.dataset.path = file.path
    row.setAttribute('role', 'button')
    row.tabIndex = 0
    row.setAttribute('aria-label', 'Open diff for ' + file.path)
    row.style.paddingLeft = (depth * 16 + 8) + 'px'
    const icon = el('span', 'tree-icon file-icon file-kind-' + fileKind(file.path))
    icon.innerHTML = iconSvg('file')
    row.appendChild(icon)
    const pathSpan = el('span', 'file-path')
    const baseName = file.path.replace(/\\/g, '/').split('/').pop() || file.path
    if (file.oldPath && file.oldPath !== file.path) {
      const oldBase = file.oldPath.replace(/\\/g, '/').split('/').pop() || file.oldPath
      pathSpan.appendChild(el('span', 'file-old-path', oldBase + ' → '))
    }
    pathSpan.appendChild(document.createTextNode(baseName))
    pathSpan.title = file.oldPath && file.oldPath !== file.path ? file.oldPath + ' → ' + file.path : file.path
    row.appendChild(pathSpan)
    const stats = effectiveFileStats(file, options.patchMap)
    const statEl = el('span', 'file-stats')
    statEl.appendChild(document.createTextNode('('))
    statEl.appendChild(el('span', 'file-add', '+' + stats.additions))
    statEl.appendChild(document.createTextNode('|'))
    statEl.appendChild(el('span', 'file-del', '-' + stats.deletions))
    statEl.appendChild(document.createTextNode(')'))
    row.appendChild(statEl)
    const actions = el('div', 'file-actions')
    if (options.review) {
      const viewed = Boolean(options.viewed)
      const toggle = el('button', 'viewed-toggle action-icon' + (viewed ? ' on' : ''))
      toggle.type = 'button'
      toggle.title = viewed ? 'Mark unviewed' : 'Mark Viewed'
      toggle.setAttribute('aria-label', toggle.title)
      toggle.innerHTML = GIT_GRAPH_ICONS.eye
      toggle.addEventListener('click', (event) => {
        event.stopPropagation()
        options.onToggleViewed(file)
      })
      actions.appendChild(toggle)
    }
    const copyBtn = el('button', 'file-action file-copy-btn action-icon')
    copyBtn.type = 'button'
    copyBtn.title = 'Copy Path'
    copyBtn.setAttribute('aria-label', 'Copy Path')
    copyBtn.innerHTML = GIT_GRAPH_ICONS.copy
    copyBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      void copyText(file.path, 'File path copied')
    })
    actions.appendChild(copyBtn)
    if (options.workspaceId) {
      const openBtn = el('button', 'file-action file-open-btn action-icon')
      openBtn.type = 'button'
      openBtn.title = 'Open current version of this file in Orca'
      openBtn.setAttribute('aria-label', 'Open File')
      openBtn.innerHTML = GIT_GRAPH_ICONS.external
      openBtn.addEventListener('click', (event) => {
        event.stopPropagation()
        void orca.plugin
          .request('file.open', { workspaceId: options.workspaceId, path: file.path })
          .then((result) => {
            if (!result.opened) toast(result.reason || 'Cannot open file', true, true)
          })
          .catch((error) => toast(toStringError(error), true, true))
      })
      actions.appendChild(openBtn)
    }
    row.appendChild(actions)
    row.title = 'Open Diff: ' + file.path + ' (' + UI.statusLabel(status) + ')'
    row.addEventListener('click', () => void openFileDiff(file, options.diffKind))
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        void openFileDiff(file, options.diffKind)
      }
    })
    return row
  }
  function changedFilesTree(files, options) {
    const wrap = el('div', 'file-tree changed-files-tree')
    if (!files || !files.length) return wrap
    const patchMap = patchSectionsByPath(options.patch)
    const fileByPath = new Map(files.map((file) => [file.path, file]))
    const tree = UI.buildFileTree(
      files.map((file) => ({
        path: file.path,
        code: file.status || 'M',
        label: UI.statusLabel(file.status || 'M')
      }))
    )
    const rowOptions = { ...options, patchMap, fileByPath }
    const renderNode = (node, depth, dirPrefix) => {
      for (const [name, dir] of node.dirs) {
        const dirPath = dirPrefix ? dirPrefix + '/' + name : name
        const key = options.detailKey + ':' + dirPath
        const collapsed = collapsedDirs.has(key)
        const dirRow = el('div', 'tree-row dir changed-dir-row')
        dirRow.dataset.path = dirPath
        dirRow.style.paddingLeft = (depth * 16 + 8) + 'px'
        dirRow.appendChild(el('span', 'tree-chev', collapsed ? '▸' : '▾'))
        const folderIcon = el('span', 'tree-icon folder-icon')
        folderIcon.innerHTML = iconSvg(collapsed ? 'closedFolder' : 'openFolder')
        dirRow.appendChild(folderIcon)
        dirRow.appendChild(el('span', 'tree-name', name))
        dirRow.title = dirPath
        dirRow.addEventListener('click', (event) => {
          event.stopPropagation()
          if (collapsedDirs.has(key)) collapsedDirs.delete(key)
          else collapsedDirs.add(key)
          options.rerender()
        })
        wrap.appendChild(dirRow)
        if (!collapsed) renderNode(dir, depth + 1, dirPath)
      }
      for (const item of node.files) {
        const file = fileByPath.get(item.path)
        if (file) wrap.appendChild(changedFileRow(file, depth, rowOptions))
      }
    }
    renderNode(tree, 0, '')
    return wrap
  }

  function metaRow(label, content) {
    const row = el('div', 'inline-meta-row')
    row.appendChild(el('span', 'inline-meta-label', label + ':'))
    const value = el('div', 'inline-meta-value')
    if (typeof content === 'string') value.textContent = content
    else if (content) value.appendChild(content)
    row.appendChild(value)
    return row
  }

  function renderInlineCommitDetail(container, commitDetail, hash) {
    const wrap = el('div', 'inline-detail-body')
    const summary = el('div', 'inline-detail-summary')
    const filesPane = el('div', 'inline-detail-files')
    const meta = el('div', 'inline-detail-meta')
    const hashLine = el('div', 'detail-hash-row')
    hashLine.appendChild(el('span', 'detail-hash', commitDetail.hash))
    const copyBtn = el('button', 'small-btn hash-copy', 'Copy')
    copyBtn.type = 'button'
    copyBtn.title = 'Copy full commit hash'
    copyBtn.setAttribute('aria-label', 'Copy full commit hash')
    copyBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      void copyText(commitDetail.hash, 'Commit hash copied')
    })
    hashLine.appendChild(copyBtn)
    meta.appendChild(metaRow('Commit', hashLine))
    const parentWrap = el('div', 'inline-parents')
    if (commitDetail.parents && commitDetail.parents.length) {
      commitDetail.parents.forEach((parentHash, index) => {
        if (index > 0) parentWrap.appendChild(document.createTextNode(', '))
        const entry = el('span', 'parent-entry')
        const link = el('button', 'link-button parent-link', parentHash)
        link.type = 'button'
        link.title = 'Open commit ' + parentHash
        link.addEventListener('click', (event) => {
          event.stopPropagation()
          selected = parentHash
          compare = null
          void openCommitDetail(parentHash)
        })
        entry.appendChild(link)
        const copyParent = el('button', 'action-icon parent-copy')
        copyParent.type = 'button'
        copyParent.title = 'Copy parent hash'
        copyParent.setAttribute('aria-label', 'Copy parent hash')
        copyParent.innerHTML = GIT_GRAPH_ICONS.copy
        copyParent.addEventListener('click', (event) => {
          event.stopPropagation()
          void copyText(parentHash, 'Parent hash copied')
        })
        entry.appendChild(copyParent)
        parentWrap.appendChild(entry)
      })
    } else {
      parentWrap.appendChild(document.createTextNode('(root commit)'))
    }
    meta.appendChild(metaRow('Parents', parentWrap))
    const authorLine = el('div', '')
    appendPerson(authorLine, commitDetail.author || '', commitDetail.authorEmail)
    meta.appendChild(metaRow('Author', authorLine))
    const committerLine = el('div', '')
    const committerName = commitDetail.committer || commitDetail.author || ''
    const committerEmail = commitDetail.committerEmail || commitDetail.authorEmail
    appendPerson(committerLine, committerName, committerEmail)
    meta.appendChild(metaRow('Committer', committerLine))
    const dateLine = el('div', '')
    dateLine.appendChild(document.createTextNode(formatFullCommitDate(commitDetail.authorDate)))
    if (
      typeof commitDetail.commitDate === 'number' &&
      commitDetail.commitDate !== commitDetail.authorDate
    ) {
      dateLine.appendChild(
        document.createTextNode(' (Committed ' + formatFullCommitDate(commitDetail.commitDate) + ')')
      )
    }
    meta.appendChild(metaRow('Date', dateLine))
    if (commitDetail.refs && commitDetail.refs.length) {
      const refLine = el('div', 'detail-refs')
      appendRefPills(refLine, commitDetail.refs)
      meta.appendChild(metaRow('Refs', refLine))
    }
    summary.appendChild(meta)
    const message = el('div', 'detail-message-body')
    message.appendChild(
      el('div', 'inline-detail-subject', UI.emojify(UI.commitTypePrefix(commitDetail) + commitDetail.subject))
    )
    if (commitDetail.body) {
      const bodyEl = el('div', 'inline-detail-message-text')
      appendLinkedText(bodyEl, UI.emojify(commitDetail.body))
      message.appendChild(bodyEl)
    }
    summary.appendChild(message)
    const files = commitDetail.files || []
    const reviewedCount = files.filter((file) => reviewState[file.path]).length
    summary.appendChild(
      el(
        'div',
        'detail-stats',
        `${commitDetail.stats.files} files changed, +${commitDetail.stats.insertions} −${commitDetail.stats.deletions}` +
          (files.length ? ` · ${reviewedCount} of ${files.length} viewed` : '')
      )
    )
    if (files.length) {
      filesPane.appendChild(el('div', 'detail-section-title', 'Files Changed (' + files.length + ')'))
      filesPane.appendChild(
        changedFilesTree(files, {
          detailKey: 'commit:' + hash,
          patch: commitDetail.patch,
          review: true,
          workspaceId: activeRepo ? activeRepo.workspaceId : null,
          diffKind: {
            type: 'commit',
            hash,
            parent: commitDetail.parents && commitDetail.parents.length ? commitDetail.parents[0] : null
          },
          viewed: false,
          onToggleViewed: (file) => {
            if (reviewState[file.path]) delete reviewState[file.path]
            else reviewState[file.path] = Date.now()
            void saveReviewState(hash).then(() => {
              if (detail && detail.kind === 'commit' && detail.hash === hash) renderTable()
            })
          },
          rerender: () => {
            if (detail && detail.kind === 'commit' && detail.hash === hash) renderTable()
          }
        })
      )
    } else {
      filesPane.appendChild(el('div', 'detail-empty', 'No files changed.'))
    }
    wrap.appendChild(summary)
    wrap.appendChild(filesPane)
    container.appendChild(wrap)
  }

  function renderInlineCompareDetail(container, result, fixedTitle, detailKind) {
    const wrap = el('div', 'inline-detail-body')
    const summary = el('div', 'inline-detail-summary')
    const filesPane = el('div', 'inline-detail-files')
    const title =
      fixedTitle ||
      'Compare ' +
        (result.from === 'uncommitted' ? 'Uncommitted Changes' : shortHash(result.from)) +
        ' ↔ ' +
        (result.to === 'uncommitted' ? 'Uncommitted Changes' : shortHash(result.to))
    summary.appendChild(el('div', 'inline-detail-title', title))
    const files = result.files || []
    summary.appendChild(
      el(
        'div',
        'detail-stats',
        `${result.stats.files} files changed, +${result.stats.insertions} −${result.stats.deletions}`
      )
    )
    if (!files.length) {
      filesPane.appendChild(el('div', 'detail-empty', 'No changes between these revisions.'))
    } else {
      filesPane.appendChild(el('div', 'detail-section-title', 'Files Changed (' + files.length + ')'))
      const diffKind =
        detailKind && detailKind.type === 'compare'
          ? detailKind
          : {
              type: 'compare',
              from: result.from,
              to: result.to,
              uncommitted: result.to === 'uncommitted' || result.from === 'uncommitted'
            }
      filesPane.appendChild(
        changedFilesTree(files, {
          detailKey: 'compare:' + result.from + ':' + result.to,
          patch: result.patch,
          review: false,
          workspaceId: activeRepo ? activeRepo.workspaceId : null,
          diffKind,
          rerender: () => renderTable()
        })
      )
    }
    wrap.appendChild(summary)
    wrap.appendChild(filesPane)
    container.appendChild(wrap)
  }

  function renderInlineDetailRow(target, graphWidth, continuationLanes) {
    const tr = el('tr', 'inline-detail-row')
    tr.dataset.target = target
    const graphTd = el('td', 'col-graph inline-detail-graph')
    graphTd.appendChild(buildDetailContinuationSvg(continuationLanes || [], graphWidth))
    tr.appendChild(graphTd)
    const td = el('td', 'inline-detail-cell')
    td.colSpan = 4
    const box = el('div', 'inline-detail')
    const closeBtn = el('button', 'inline-detail-close')
    closeBtn.type = 'button'
    closeBtn.title = 'Close commit details'
    closeBtn.setAttribute('aria-label', 'Close commit details')
    closeBtn.innerHTML = GIT_GRAPH_ICONS.close
    closeBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      closeDetail()
      renderTable()
    })
    box.appendChild(closeBtn)
    if (!detail) {
      td.appendChild(box)
      tr.appendChild(td)
      return tr
    }
    if (detail.loading) {
      box.appendChild(
        el(
          'div',
          'inline-detail-loading',
          detail.kind === 'commit' ? 'Loading commit details…' : 'Loading changes…'
        )
      )
    } else if (detail.error) {
      box.appendChild(el('div', 'detail-empty', detail.error))
    } else if (detail.kind === 'commit' && detail.data) {
      renderInlineCommitDetail(box, detail.data, detail.hash)
    } else if ((detail.kind === 'uncommitted' || detail.kind === 'compare') && detail.data) {
      renderInlineCompareDetail(
        box,
        detail.data,
        detail.kind === 'uncommitted' ? 'Uncommitted Changes' : null,
        detail.kind === 'uncommitted'
          ? { type: 'uncommitted' }
          : {
              type: 'compare',
              from: detail.data.from,
              to: detail.data.to,
              uncommitted: detail.data.to === 'uncommitted' || detail.data.from === 'uncommitted'
            }
      )
    }
    td.appendChild(box)
    tr.appendChild(td)
    if (settings.autoCenterCommitDetailsView !== false) {
      const focusRow = tr
      setTimeout(() => {
        if (focusRow.scrollIntoView) focusRow.scrollIntoView({ block: 'nearest' })
      }, 0)
    }
    return tr
  }

  async function openCommitDetail(hash, options) {
    if (!options || !options.keepSelection) {
      selected = hash
      compare = null
    }
    const token = ++detailToken
    detail = { kind: 'commit', hash, loading: true }
    renderTable()
    try {
      const [commitDetail] = await Promise.all([
        orca.plugin.request('graph.detail', {
          path: repoPath(),
          hash,
          workspaceId: activeRepo ? activeRepo.workspaceId : undefined,
          hostId: hostId()
        }),
        loadReviewState(hash)
      ])
      if (token !== detailToken) return
      detail = { kind: 'commit', hash, data: commitDetail, parent: commitDetail.parents?.[0] ?? null }
      renderTable()
    } catch (error) {
      if (token !== detailToken) return
      detail = { kind: 'commit', hash, error: toStringError(error) }
      renderTable()
    }
  }

  async function openUncommittedDetail() {
    const headCommit = data && data.commits ? data.commits.find((commit) => commit.kind === 'HEAD') : null
    const headHash = headCommit ? headCommit.hash : data && data.commits && data.commits.length ? data.commits[0].hash : null
    if (!headHash) {
      detail = { kind: 'uncommitted', error: 'There are no commits yet, so there is no diff against HEAD.' }
      renderTable()
      return
    }
    const token = ++detailToken
    detail = { kind: 'uncommitted', hash: headHash, loading: true }
    renderTable()
    try {
      const result = await orca.plugin.request('graph.compare', {
        path: repoPath(),
        from: headHash,
        to: 'uncommitted',
        workspaceId: activeRepo ? activeRepo.workspaceId : undefined,
        hostId: hostId()
      })
      if (token !== detailToken) return
      detail = { kind: 'uncommitted', hash: headHash, data: result }
      renderTable()
    } catch (error) {
      if (token !== detailToken) return
      detail = { kind: 'uncommitted', hash: headHash, error: toStringError(error) }
      renderTable()
    }
  }

  async function openCompare(from, to) {
    const token = ++detailToken
    detail = { kind: 'compare', from, to, loading: true }
    renderTable()
    try {
      const result = await orca.plugin.request('graph.compare', {
        path: repoPath(),
        from,
        to,
        workspaceId: activeRepo ? activeRepo.workspaceId : undefined,
        hostId: hostId()
      })
      if (token !== detailToken) return
      detail = { kind: 'compare', from: result.from, to: result.to, data: result }
      renderTable()
    } catch (error) {
      if (token !== detailToken) return
      detail = { kind: 'compare', from, to, error: toStringError(error) }
      renderTable()
    }
  }
  /* ---------- menus ---------- */

  function closeMenu() {
    menuLayer.hidden = true
    menuLayer.textContent = ''
  }

  function buildMenu(items) {
    const menu = el('div', 'menu')
    menu.setAttribute('role', 'menu')
    for (const item of items) {
      if (!item) continue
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
    return menu
  }

  function openMenuAt(x, y, items) {
    closeMenu()
    menuLayer.hidden = false
    menuLayer.textContent = ''
    const menu = buildMenu(items)
    menuLayer.appendChild(menu)
    const pos = UI.menuPosition(
      { left: x, top: y },
      { width: menu.offsetWidth, height: menu.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight }
    )
    menu.style.left = pos.left + 'px'
    menu.style.top = pos.top + 'px'
  }

  function openMenu(anchor, items) {
    const rect = anchor.getBoundingClientRect()
    closeMenu()
    menuLayer.hidden = false
    menuLayer.textContent = ''
    const menu = buildMenu(items)
    menuLayer.appendChild(menu)
    const mw = menu.offsetWidth
    const mh = menu.offsetHeight
    const left = Math.max(4, Math.min(rect.left, window.innerWidth - mw - 6))
    let top = rect.bottom + 2
    if (top + mh > window.innerHeight - 6) top = Math.max(4, rect.top - mh - 2)
    menu.style.left = left + 'px'
    menu.style.top = top + 'px'
  }

  menuLayer.addEventListener('mousedown', (event) => {
    if (event.target === menuLayer) closeMenu()
  })

  UI.installPopupDismiss({
    isOpen: () => !menuLayer.hidden,
    close: () => {
      closeMenu()
      if (tipTimer) clearTimeout(tipTimer)
      tipHash = null
      tooltipEl.hidden = true
    }
  })

  /* ---------- modals ---------- */

  function showModal(opts) {
    modalRoot.textContent = ''
    const backdrop = el('div', 'modal-backdrop')
    const modal = el('div', 'modal' + (opts.small ? ' small' : ''))
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-label', opts.title)
    modal.appendChild(el('div', 'modal-title', opts.title))
    const body = el('div', 'modal-body')
    modal.appendChild(body)
    const actions = el('div', 'modal-actions')
    modal.appendChild(actions)
    backdrop.appendChild(modal)
    modalRoot.appendChild(backdrop)
    let done = false
    const close = (value) => {
      if (done) return
      done = true
      modalRoot.textContent = ''
      activeModal = null
      if (opts.onClose) opts.onClose(value)
    }
    activeModal = { cancel: () => close(undefined) }
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) close(undefined)
    })
    for (const btnDef of opts.buttons || []) {
      const btn = el('button', 'dialog-btn' + (btnDef.kind ? ' ' + btnDef.kind : ''), btnDef.label)
      btn.type = 'button'
      btn.addEventListener('click', () => btnDef.onClick && btnDef.onClick(close))
      actions.appendChild(btn)
    }
    opts.render(body, close)
    return close
  }

  function modalPromise(opts) {
    return new Promise((resolve) => {
      showModal({ ...opts, onClose: (value) => resolve(value) })
    })
  }

  function confirmDialog(title, message, confirmLabel) {
    return modalPromise({
      title,
      small: true,
      render: (body) => {
        body.appendChild(el('div', 'modal-message', message))
      },
      buttons: [
        { label: 'Cancel', onClick: (close) => close(false) },
        { label: confirmLabel || 'Confirm', kind: 'danger', onClick: (close) => close(true) }
      ]
    })
  }

  function promptDialog(title, fields, confirmLabel) {
    return modalPromise({
      title,
      small: true,
      render: (body) => {
        for (const field of fields) {
          if (field.checkbox) {
            const label = el('label', 'field-check')
            const input = document.createElement('input')
            input.type = 'checkbox'
            input.name = field.name
            input.checked = field.checked !== false
            label.appendChild(input)
            label.appendChild(document.createTextNode(field.label))
            body.appendChild(label)
            continue
          }
          const label = el('label', 'field-label')
          label.appendChild(el('span', '', field.label))
          const input = el('input', 'field-input')
          input.type = 'text'
          input.name = field.name
          input.placeholder = field.placeholder || ''
          input.value = field.value || ''
          input.dataset.required = field.required ? '1' : ''
          if (field.validateRef) {
            input.dataset.validateRef = '1'
            const hint = el('span', 'field-hint ref-validation-hint', '')
            const validate = () => {
              const value = input.value.trim()
              const invalid = value.length > 0 && !UI.validateRefName(value)
              input.classList.toggle('invalid', invalid)
              hint.textContent = invalid
                ? 'Invalid ref name (no spaces, .., ~, ^, :, ?, *, [, @{, /, leading - or trailing . / .lock).'
                : ''
              input.setCustomValidity(invalid ? 'Invalid ref name' : '')
            }
            input.addEventListener('input', validate)
            input.addEventListener('keyup', validate)
            field._hint = hint
          }
          input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              const primary = modalRoot.querySelector('.dialog-btn.primary')
              if (primary) primary.click()
            }
          })
          label.appendChild(input)
          if (field.hint) label.appendChild(el('span', 'field-hint', field.hint))
          if (field._hint) label.appendChild(field._hint)
          body.appendChild(label)
        }
        setTimeout(() => {
          const first = body.querySelector('input:not([type="checkbox"])')
          if (first) first.focus()
        }, 0)
      },
      buttons: [
        { label: 'Cancel', onClick: (close) => close(null) },
        {
          label: confirmLabel || 'OK',
          kind: 'primary',
          onClick: (close) => {
            const values = {}
            let valid = true
            for (const input of modalRoot.querySelectorAll('input')) {
              if (input.type === 'checkbox') {
                values[input.name] = input.checked
                continue
              }
              if (input.dataset.required && !input.value.trim()) {
                input.focus()
                valid = false
                break
              }
              if (input.dataset.validateRef && input.value.trim() && !UI.validateRefName(input.value.trim())) {
                input.focus()
                input.classList.add('invalid')
                valid = false
                break
              }
              values[input.name] = input.value
            }
            if (valid) close(values)
          }
        }
      ]
    })
  }

  function closeModal() {
    if (activeModal && activeModal.cancel) activeModal.cancel()
    else modalRoot.textContent = ''
  }

  function openInfoModal(title, lines) {
    showModal({
      title,
      small: true,
      render: (body) => {
        for (const line of lines) {
          if (typeof line === 'string') body.appendChild(el('div', 'modal-message', line))
          else body.appendChild(line)
        }
      },
      buttons: [{ label: 'Close', onClick: (close) => close() }]
    })
  }

  /* ---------- git operations ---------- */

  async function runOp(input, successText) {
    try {
        const result = await orca.plugin.request('git.op', {
          path: repoPath(),
          workspaceId: activeRepo ? activeRepo.workspaceId : undefined,
          hostId: hostId(),
          ...input
        })
      if (result.ok) {
        toast(successText || input.action + ' done')
        await reloadWithDetail()
        return true
      }
      toast(result.reason || input.action + ' failed', true)
      return false
    } catch (error) {
      toast(toStringError(error), true)
      return false
    }
  }

  async function confirmThen(title, message, confirmLabel, input, successText) {
    const ok = await confirmDialog(title, message, confirmLabel)
    if (!ok) return
    await runOp(input, successText)
  }

  async function promptCreateBranch(atHash) {
    const values = await promptDialog(
      'Create Branch',
      [{ name: 'name', label: 'Branch name', placeholder: 'feature/my-branch', required: true, validateRef: true }],
      'Create Branch'
    )
    if (!values || !values.name.trim()) return
    const name = values.name.trim()
    const ok = await runOp({ action: 'create-branch', name, at: atHash }, 'Created branch ' + name)
    if (ok) toast('Created branch ' + name)
  }

  async function promptAddTag(atHash) {
    const values = await promptDialog(
      'Add Tag',
      [
        { name: 'name', label: 'Tag name', placeholder: 'v1.0.0', required: true, validateRef: true },
        { name: 'message', label: 'Tag message (optional, creates an annotated tag)', placeholder: 'Release 1.0.0' }
      ],
      'Add Tag'
    )
    if (!values || !values.name.trim()) return
    const name = values.name.trim()
    await runOp(
      {
        action: 'add-tag',
        name,
        at: atHash,
        message: values.message && values.message.trim() ? values.message.trim() : undefined
      },
      'Added tag ' + name
    )
  }

  async function promptRenameBranch(oldName) {
    const values = await promptDialog(
      'Rename Branch',
      [{ name: 'name', label: 'New branch name', value: oldName, required: true, validateRef: true }],
      'Rename Branch'
    )
    if (!values || !values.name.trim() || values.name.trim() === oldName) return
    await runOp({ action: 'rename-branch', oldName, newName: values.name.trim() }, 'Renamed branch')
  }

  async function promptResetBranch(to) {
    const current = data && data.branch ? data.branch : ''
    const values = await promptDialog(
      'Reset Branch to Commit',
      [{ name: 'branch', label: 'Branch to move', value: current, placeholder: 'main', required: true }],
      'Reset Branch'
    )
    if (!values || !values.branch.trim()) return
    await runOp(
      { action: 'reset-branch', branch: values.branch.trim(), to },
      'Reset ' + values.branch.trim() + ' to ' + shortHash(to)
    )
  }

  async function promptPushTag(name) {
    const values = await promptDialog(
      'Push Tag',
      [{ name: 'remote', label: 'Remote', value: 'origin', required: true }],
      'Push Tag'
    )
    if (!values || !values.remote.trim()) return
    await runOp({ action: 'push-tag', name, remote: values.remote.trim() }, 'Pushed tag ' + name)
  }

  async function promptStash() {
    const values = await promptDialog(
      'Stash Uncommitted Changes',
      [
        { name: 'message', label: 'Stash message', placeholder: 'On ' + (data && data.branch ? data.branch : 'HEAD') + ': …' },
        { name: 'includeUntracked', label: 'Include untracked files', checkbox: true, checked: true }
      ],
      'Stash Changes'
    )
    if (!values) return
    await runOp(
      {
        action: 'stash',
        message: values.message && values.message.trim() ? values.message.trim() : undefined,
        includeUntracked: Boolean(values.includeUntracked)
      },
      'Stashed changes'
    )
  }

  async function showTagDetail(name) {
    try {
        const detailData = await orca.plugin.request('git.tagDetail', {
          path: repoPath(),
          name,
          workspaceId: activeRepo ? activeRepo.workspaceId : undefined,
          hostId: hostId()
        })
      const lines = [
        'Tag: ' + detailData.name,
        'Target: ' + detailData.target,
        'Tagger: ' + (detailData.tagger || '(lightweight tag)'),
        detailData.date ? 'Date: ' + UI.formatDate(detailData.date, settings.dateFormat) : '',
        detailData.message || '(no tag message)'
      ].filter(Boolean)
      openInfoModal('Tag Details', lines)
    } catch (error) {
      toast(toStringError(error), true)
    }
  }

  function openRefMenu(ref, commit, event) {
    const items = []
    if (ref.type === 'tag') {
      items.push(
        { label: 'View Tag Details', action: () => void showTagDetail(ref.name) },
        { label: 'Push Tag...', action: () => void promptPushTag(ref.name) },
        {
          label: 'Delete Tag',
          danger: true,
          action: () =>
            void confirmThen(
              'Delete Tag',
              `Delete tag ${ref.name}?`,
              'Delete Tag',
              { action: 'delete-tag', name: ref.name },
              'Deleted tag ' + ref.name
            )
        },
        { separator: true },
        { label: 'Copy Tag Name', action: () => void copyText(ref.name, 'Tag name copied') },
        { label: 'Add Tag at Commit...', action: () => void promptAddTag(commit.hash) }
      )
    } else if (ref.type === 'stash') {
      items.push(
        { label: 'Apply Stash', action: () => void runOp({ action: 'stash-apply', ref: ref.name }) },
        { label: 'Pop Stash', action: () => void runOp({ action: 'stash-pop', ref: ref.name }) },
        {
          label: 'Create Branch From Stash...',
          action: () => {
            void (async () => {
              const values = await promptDialog(
                'Create Branch From Stash',
                [{ name: 'name', label: 'Branch name', placeholder: 'feature/from-stash', required: true, validateRef: true }],
                'Create Branch'
              )
              if (!values || !values.name.trim()) return
              await runOp(
                { action: 'stash-branch', ref: ref.name, name: values.name.trim() },
                'Created branch ' + values.name.trim()
              )
            })()
          }
        },
        {
          label: 'Drop Stash',
          danger: true,
          action: () =>
            void confirmThen(
              'Drop Stash',
              `Drop ${ref.name}? This cannot be undone.`,
              'Drop Stash',
              { action: 'stash-drop', ref: ref.name },
              'Dropped ' + ref.name
            )
        },
        { separator: true },
        { label: 'Copy Stash Name', action: () => void copyText(ref.name, 'Stash name copied') }
      )
    } else {
      const isRemoteRef = ref.type === 'remote'
      const isLocalBranch = (ref.type === 'branch' || ref.type === 'head') && ref.name !== 'HEAD'
      const currentBranch = data ? data.branch : null
      const refForOp = ref.type === 'remote' ? ref.name : ref.name
      items.push(
        {
          label: 'Checkout Branch',
          action: () => void runOp({ action: 'checkout-branch', branch: ref.name }, 'Checked out ' + ref.name)
        },
        { label: 'Create Branch...', action: () => void promptCreateBranch(commit.hash) },
        { separator: true },
        {
          label: 'Delete Branch',
          danger: true,
          disabled: !isLocalBranch || ref.name === currentBranch || ref.name === 'HEAD',
          action: () =>
            void confirmThen(
              'Delete Branch',
              `Delete branch ${ref.name}?`,
              'Delete Branch',
              { action: 'delete-branch', name: ref.name },
              'Deleted branch ' + ref.name
            )
        },
        { label: 'Fetch', action: () => void runOp({ action: 'fetch' }, 'Fetched') },
        {
          label: 'Merge into Current Branch',
          action: () => void runOp({ action: 'merge', ref: refForOp }, 'Merged ' + ref.name)
        },
        { label: 'Pull', action: () => void runOp({ action: 'pull' }, 'Pulled') },
        {
          label: 'Push',
          disabled: isRemoteRef,
          action: () =>
            void runOp(
              { action: 'push', ...(isLocalBranch ? { branch: ref.name } : {}) },
              'Pushed'
            )
        },
        {
          label: 'Rebase Current Branch onto ' + ref.name,
          action: () => void runOp({ action: 'rebase', ref: refForOp }, 'Rebased onto ' + ref.name)
        },
        { separator: true },
        {
          label: 'Rename Branch...',
          disabled: !isLocalBranch,
          action: () => void promptRenameBranch(ref.name)
        },
        {
          label: 'Reset Branch to Commit...',
          action: () => void promptResetBranch(commit.hash)
        },
        { separator: true },
        { label: 'Copy Branch Name', action: () => void copyText(ref.name, 'Branch name copied') }
      )
    }
    openMenuAt(event.clientX, event.clientY, items)
  }

  function openCommitMenu(commit, event) {
    const hash = commit.hash
    openMenuAt(event.clientX, event.clientY, [
      { label: 'Checkout Commit', action: () => void runOp({ action: 'checkout-commit', hash }, 'Checked out ' + shortHash(hash)) },
      { label: 'Cherry Pick Commit', action: () => void runOp({ action: 'cherry-pick', hash }, 'Cherry-picked ' + shortHash(hash)) },
      {
        label: 'Drop Commit',
        danger: true,
        action: () =>
          void confirmThen(
            'Drop Commit',
            `Drop commit ${shortHash(hash)} "${commit.subject}"?`,
            'Drop Commit',
            { action: 'drop-commit', hash },
            'Dropped commit ' + shortHash(hash)
          )
      },
      { label: 'Merge Commit into Current Branch', action: () => void runOp({ action: 'merge', ref: hash }, 'Merged ' + shortHash(hash)) },
      { label: 'Rebase Current Branch onto Commit', action: () => void runOp({ action: 'rebase', ref: hash }, 'Rebased') },
      { label: 'Revert Commit', action: () => void runOp({ action: 'revert', hash }, 'Reverted ' + shortHash(hash)) },
      { label: 'Reset Branch to This Commit...', action: () => void promptResetBranch(hash) },
      { separator: true },
      { label: 'Create Branch at Commit...', action: () => void promptCreateBranch(hash) },
      { label: 'Add Tag at Commit...', action: () => void promptAddTag(hash) },
      { separator: true },
      { label: 'Copy Commit Hash', action: () => void copyText(hash, 'Commit hash copied') },
      { label: 'Copy Commit Message', action: () => void copyText(commit.subject, 'Commit message copied') },
      {
        label: 'Compare with Selected Commit',
        disabled: !selected || selected === hash || selected === 'uncommitted',
        action: () => startCompare(selected, hash)
      },
      {
        label: 'Compare with Uncommitted Changes',
        disabled: !data || !data.uncommitted || data.uncommitted.count === 0,
        action: () => startCompare(hash, 'uncommitted')
      }
    ])
  }

  function openUncommittedMenu(event) {
    openMenuAt(event.clientX, event.clientY, [
      { label: 'Compare with HEAD', action: () => { selected = 'uncommitted'; compare = null; renderTable(); void openUncommittedDetail() } },
      {
        label: 'Compare with Selected Commit',
        disabled: !selected || selected === 'uncommitted',
        action: () => startCompare(selected, 'uncommitted')
      },
      { separator: true },
      { label: 'Stash Changes...', action: () => void promptStash() },
      {
        label: 'Stash Staged Changes',
        action: () => void runOp({ action: 'stash', stagedOnly: true, message: 'Staged changes' }, 'Stashed staged changes')
      },
      {
        label: 'Clean Untracked Files',
        danger: true,
        action: () =>
          void confirmThen(
            'Clean Untracked Files',
            'Remove all untracked files? This cannot be undone.',
            'Clean',
            { action: 'clean' },
            'Removed untracked files'
          )
      },
      {
        label: 'Reset Hard (Discard All Changes)',
        danger: true,
        action: () =>
          void confirmThen(
            'Reset Hard',
            'Discard all staged and unstaged changes? This cannot be undone.',
            'Reset Hard',
            { action: 'reset-hard' },
            'Reset working tree'
          )
      }
    ])
  }

  /* ---------- branches dropdown / repo dropdown ---------- */

  function openRepoMenu() {
    const items = []
    if (activeRepo) {
      items.push({
        label: activeRepo.repoName + ' (current)',
        disabled: true,
        action: () => {}
      })
      items.push({ separator: true })
    }
    for (const wt of workspaces) {
      const isCurrent = activeRepo && wt.repoKey === activeRepo.repoKey && wt.path === activeRepo.path
      if (isCurrent) continue
      items.push({
        label: wt.label,
        action: () => {
          void switchRepo(wt)
        }
      })
    }
    if (!workspaces.length) {
      items.push({ label: 'No other repositories', disabled: true, action: () => {} })
    }
    openMenu(repoSelectBtn, items)
  }

  async function switchRepo(target) {
    activeRepo = {
      repoKey: target.repoKey,
      repoName: target.repoName,
      workspaceId: target.workspaceId,
      hostId: target.hostId,
      path: target.path,
      branch: target.branch
    }
    limit = INITIAL_LIMIT
    selected = null
    compare = null
    closeDetail()
    await loadRepoUiState()
    limit = settings.initialLoadCommits
    await refreshAll()
  }

  function openBranchesPanel() {
    closeMenu()
    menuLayer.hidden = false
    menuLayer.textContent = ''
    const panel = el('div', 'branches-panel')
    const filterInput = el('input', 'branch-filter-input')
    filterInput.type = 'search'
    filterInput.placeholder = 'Filter branches...'
    filterInput.setAttribute('aria-label', 'Filter branches')
    panel.appendChild(filterInput)
    const allRow = el('div', 'branch-row')
    const allCheck = el('span', 'check', branchFilter.mode === 'all' ? '✓' : '')
    allRow.appendChild(allCheck)
    allRow.appendChild(el('span', '', 'Show All'))
    allRow.addEventListener('click', () => {
      branchFilter = { mode: 'all', patterns: [], selected: [] }
      void saveBranchFilter()
      render()
      syncPanel()
    })
    panel.appendChild(allRow)

    const globRow = el('div', 'branch-row glob-row')
    const globInput = el('input', 'search-input')
    globInput.type = 'text'
    globInput.placeholder = 'Custom glob, e.g. dev/*, feature/*'
    globInput.value = (branchFilter.patterns || []).join(', ')
    const applyBtn = el('button', 'small-btn', 'Apply')
    applyBtn.type = 'button'
    applyBtn.addEventListener('click', () => {
      const patterns = globInput.value
        .split(/[\s,]+/)
        .map((p) => p.trim())
        .filter(Boolean)
      branchFilter = { mode: patterns.length ? 'glob' : 'all', patterns, selected: [] }
      void saveBranchFilter()
      render()
      syncPanel()
    })
    globRow.appendChild(globInput)
    globRow.appendChild(applyBtn)
    panel.appendChild(globRow)

    const list = el('div', 'branch-list')
    panel.appendChild(list)
    const branchRows = []
    const candidates = branches.filter((b) => b.type !== 'tag' && (b.type !== 'remote' || showRemote))
    if (!candidates.length) list.appendChild(el('div', 'empty', 'No branches yet'))
    for (const branch of candidates) {
      const row = el('div', 'branch-row')
      row.dataset.branch = branch.name
      const check = el('span', 'check', '')
      row.appendChild(check)
      row.appendChild(el('span', '', branch.name))
      row.appendChild(el('span', 'kind', branch.type === 'remote' ? 'remote' : branch.current ? 'current' : 'local'))
      row.addEventListener('click', () => {
        const selection = new Set(branchFilter.selected || [])
        if (selection.has(branch.name)) selection.delete(branch.name)
        else selection.add(branch.name)
        branchFilter = {
          mode: selection.size ? 'selected' : 'all',
          patterns: branchFilter.patterns || [],
          selected: Array.from(selection)
        }
        void saveBranchFilter()
        render()
        syncPanel()
      })
      branchRows.push({ branch, check, row })
      list.appendChild(row)
    }
    filterInput.addEventListener('input', () => {
      const query = filterInput.value.trim().toLowerCase()
      for (const item of branchRows) {
        const label = (item.branch.name + ' ' + (item.branch.type || '')).toLowerCase()
        item.row.hidden = Boolean(query) && label.indexOf(query) === -1
      }
    })

    function syncPanel() {
      allCheck.textContent = branchFilter.mode === 'all' ? '✓' : ''
      for (const item of branchRows) {
        const selectedSet = new Set(branchFilter.selected || [])
        item.check.textContent =
          branchFilter.mode === 'selected' && selectedSet.has(item.branch.name) ? '✓' : ''
      }
    }
    syncPanel()
    menuLayer.appendChild(panel)
    const rect = branchesSelectBtn.getBoundingClientRect()
    const pw = panel.offsetWidth
    const ph = panel.offsetHeight
    let left = Math.max(4, Math.min(rect.left, window.innerWidth - pw - 6))
    let top = rect.bottom + 2
    if (top + ph > window.innerHeight - 6) top = Math.max(4, window.innerHeight - ph - 6)
    panel.style.left = left + 'px'
    panel.style.top = top + 'px'
  }

  /* ---------- settings widget ---------- */

  async function reloadRemotes() {
    try {
        const result = await orca.plugin.request('git.remotes', {
          path: repoPath(),
          workspaceId: activeRepo ? activeRepo.workspaceId : undefined,
          hostId: hostId()
        })
      remotes = result.remotes || []
    } catch (error) {
      remotes = []
    }
  }

  async function reloadRemoteConfig() {
    try {
      remoteConfigSnapshot = await orca.plugin.request('remote.config')
    } catch (error) {
      remoteConfigSnapshot = {
        mode: 'helper',
        hosts: [],
        saved: false,
        error: error && error.message ? error.message : String(error)
      }
    }
  }

  async function loadUserDetails(force) {
    if (userDetailsState.loading || (userDetailsState.loaded && !force)) return
    userDetailsState.loading = true
    userDetailsState.error = ''
    try {
      const result = await orca.plugin.request('git.userDetails', {
        path: repoPath(),
        workspaceId: activeRepo ? activeRepo.workspaceId : undefined,
        hostId: hostId(),
        scope: userDetailsState.scope || 'local'
      })
      if (result && result.ok) {
        userDetailsState.userName = result.userName || ''
        userDetailsState.userEmail = result.userEmail || ''
        if (result.scope === 'global' || result.scope === 'local') userDetailsState.scope = result.scope
        userDetailsState.error = ''
      } else {
        userDetailsState.error = (result && result.reason) || 'Unable to read Git user details'
      }
      userDetailsState.loaded = true
    } catch (error) {
      userDetailsState.error = toStringError(error)
      userDetailsState.loaded = true
    } finally {
      userDetailsState.loading = false
    }
  }

  async function saveUserDetails(userName, userEmail, scope) {
    userDetailsState.saving = true
    userDetailsState.error = ''
    userDetailsState.status = ''
    try {
      const result = await orca.plugin.request('git.userDetails', {
        path: repoPath(),
        workspaceId: activeRepo ? activeRepo.workspaceId : undefined,
        hostId: hostId(),
        scope: scope === 'global' ? 'global' : 'local',
        userName,
        userEmail,
        save: true
      })
      if (result && result.ok) {
        userDetailsState.scope = scope === 'global' ? 'global' : 'local'
        userDetailsState.userName = result.userName !== undefined ? result.userName : userName
        userDetailsState.userEmail = result.userEmail !== undefined ? result.userEmail : userEmail
        userDetailsState.status = 'Saved Git user details (' + userDetailsState.scope + ')'
      } else {
        userDetailsState.error = (result && result.reason) || 'Unable to save Git user details'
      }
    } catch (error) {
      userDetailsState.error = toStringError(error)
    } finally {
      userDetailsState.saving = false
    }
  }

  function renderUserDetailsTab(body, rebuild) {
    const section = el('div', 'settings-section user-details-form')
    section.appendChild(el('h3', '', 'User Details'))
    section.appendChild(
      el(
        'div',
        'field-hint',
        'View or edit git user.name and user.email used by commits. Choose repository-local or global Git config.'
      )
    )
    if (!userDetailsState.loaded && !userDetailsState.loading) {
      void loadUserDetails(true).then(rebuild)
      section.appendChild(el('div', 'field-hint', 'Loading Git user details…'))
    }
    const nameLabel = el('label', 'field-label')
    nameLabel.appendChild(el('span', '', 'User Name'))
    const nameInput = el('input', 'field-input user-name-input')
    nameInput.type = 'text'
    nameInput.placeholder = 'Git user.name'
    nameInput.value = userDetailsState.userName
    nameInput.setAttribute('aria-label', 'Git user name')
    nameLabel.appendChild(nameInput)
    section.appendChild(nameLabel)

    const emailLabel = el('label', 'field-label')
    emailLabel.appendChild(el('span', '', 'User Email'))
    const emailInput = el('input', 'field-input user-email-input')
    emailInput.type = 'email'
    emailInput.placeholder = 'Git user.email'
    emailInput.value = userDetailsState.userEmail
    emailInput.setAttribute('aria-label', 'Git user email')
    emailLabel.appendChild(emailInput)
    section.appendChild(emailLabel)

    const scopeLabel = el('label', 'field-label')
    scopeLabel.appendChild(el('span', '', 'Config Scope'))
    const scopeSelect = el('select', 'field-input user-scope-select')
    scopeSelect.setAttribute('aria-label', 'Git config scope')
    for (const [value, label] of [
      ['local', 'Repository (git config --local)'],
      ['global', 'Global (git config --global)']
    ]) {
      const opt = el('option', '', label)
      opt.value = value
      scopeSelect.appendChild(opt)
    }
    scopeSelect.value = userDetailsState.scope === 'global' ? 'global' : 'local'
    scopeSelect.addEventListener('change', () => {
      userDetailsState.scope = scopeSelect.value === 'global' ? 'global' : 'local'
      userDetailsState.loaded = false
      userDetailsState.error = ''
      userDetailsState.status = ''
      void loadUserDetails(true).then(rebuild)
    })
    scopeLabel.appendChild(scopeSelect)
    section.appendChild(scopeLabel)

    const actions = el('div', 'user-details-actions')
    const saveBtn = el('button', 'small-btn user-details-save', 'Save User Details')
    saveBtn.type = 'button'
    saveBtn.disabled = userDetailsState.saving
    saveBtn.addEventListener('click', () => {
      void saveUserDetails(
        nameInput.value.trim(),
        emailInput.value.trim(),
        scopeSelect.value === 'global' ? 'global' : 'local'
      ).then(rebuild)
    })
    actions.appendChild(saveBtn)
    const reloadBtn = el('button', 'small-btn user-details-reload', 'Reload')
    reloadBtn.type = 'button'
    reloadBtn.addEventListener('click', () => {
      userDetailsState.loaded = false
      userDetailsState.error = ''
      userDetailsState.status = ''
      void loadUserDetails(true).then(rebuild)
    })
    actions.appendChild(reloadBtn)
    section.appendChild(actions)
    if (userDetailsState.error) {
      const err = el('div', 'dialog-error', userDetailsState.error)
      err.setAttribute('role', 'alert')
      section.appendChild(err)
    }
    if (userDetailsState.status) section.appendChild(el('div', 'dialog-status', userDetailsState.status))
    body.appendChild(section)
  }

  function openSettingsModal() {
    let bodyRef = null
    let closeRef = null
    settingsActiveTab = 'general'
    userDetailsState = {
      loaded: false,
      loading: false,
      saving: false,
      userName: '',
      userEmail: '',
      scope: 'local',
      error: '',
      status: ''
    }
    const rebuild = () => renderSettingsBody(bodyRef, closeRef, rebuild)
    showModal({
      title: 'Repository Settings',
      render: (body, close) => {
        bodyRef = body
        closeRef = close
        rebuild()
        void reloadRemotes().then(rebuild)
        void reloadRemoteConfig().then(rebuild)
      },
      buttons: [{ label: 'Close', onClick: (close) => close() }]
    })
  }

  function renderSettingsBody(body, close, rebuild) {
    body.textContent = ''

    const tabs = el('div', 'settings-tabs')
    for (const [key, label] of [
      ['general', 'General'],
      ['user-details', 'User Details']
    ]) {
      const tab = el('button', 'settings-tab' + (settingsActiveTab === key ? ' active' : ''), label)
      tab.type = 'button'
      tab.setAttribute('aria-pressed', String(settingsActiveTab === key))
      tab.addEventListener('click', () => {
        settingsActiveTab = key
        rebuild()
      })
      tabs.appendChild(tab)
    }
    body.appendChild(tabs)
    if (settingsActiveTab === 'user-details') {
      renderUserDetailsTab(body, rebuild)
      return
    }

    const remoteSection = el('div', 'settings-section')
    remoteSection.appendChild(el('h3', '', 'Remotes'))
    if (!remotes.length) remoteSection.appendChild(el('div', 'field-hint', 'No remotes configured.'))
    for (const remote of remotes) {
      const row = el('div', 'remote-row')
      row.appendChild(el('span', 'remote-name', remote.name))
      row.appendChild(el('span', 'remote-url', remote.url))
      const fetchBtn = el('button', 'small-btn', 'Fetch')
      fetchBtn.type = 'button'
      fetchBtn.addEventListener('click', () => {
        void runOp({ action: 'fetch', remote: remote.name }, 'Fetched ' + remote.name)
      })
      const pruneBtn = el('button', 'small-btn', 'Prune')
      pruneBtn.type = 'button'
      pruneBtn.addEventListener('click', () => {
        void runOp({ action: 'prune-remote', name: remote.name }, 'Pruned ' + remote.name)
      })
      const editBtn = el('button', 'small-btn', 'Edit')
      editBtn.type = 'button'
      editBtn.addEventListener('click', () => {
        void (async () => {
          const values = await promptDialog(
            'Edit Remote',
            [{ name: 'url', label: 'Remote URL', value: remote.url, required: true }],
            'Save'
          )
          if (!values || !values.url.trim()) return
          if (await runOp({ action: 'set-remote-url', name: remote.name, url: values.url.trim() }, 'Updated remote ' + remote.name)) {
            await reloadRemotes()
            rebuild()
          }
        })()
      })
      const renameBtn = el('button', 'small-btn', 'Rename')
      renameBtn.type = 'button'
      renameBtn.addEventListener('click', () => {
        void (async () => {
          const values = await promptDialog(
            'Rename Remote',
            [{ name: 'name', label: 'New remote name', value: remote.name, required: true }],
            'Rename'
          )
          if (!values || !values.name.trim() || values.name.trim() === remote.name) return
          if (await runOp({ action: 'rename-remote', oldName: remote.name, newName: values.name.trim() }, 'Renamed remote')) {
            await reloadRemotes()
            rebuild()
          }
        })()
      })
      row.appendChild(renameBtn)
      const removeBtn = el('button', 'small-btn danger', 'Remove')
      removeBtn.type = 'button'
      removeBtn.addEventListener('click', () => {
        void (async () => {
          const ok = await confirmDialog('Remove Remote', `Remove remote ${remote.name}?`, 'Remove Remote')
          if (!ok) return
          if (await runOp({ action: 'remove-remote', name: remote.name }, 'Removed remote ' + remote.name)) {
            await reloadRemotes()
            rebuild()
          }
        })()
      })
      row.appendChild(fetchBtn)
      row.appendChild(pruneBtn)
      row.appendChild(editBtn)
      row.appendChild(removeBtn)
      remoteSection.appendChild(row)
    }
    const form = el('div', 'remote-form')
    const nameInput = el('input', 'field-input')
    nameInput.type = 'text'
    nameInput.placeholder = 'Remote name'
    nameInput.setAttribute('aria-label', 'Remote name')
    const urlInput = el('input', 'field-input')
    urlInput.type = 'text'
    urlInput.placeholder = 'Remote URL'
    urlInput.setAttribute('aria-label', 'Remote URL')
    const addBtn = el('button', 'small-btn', 'Add Remote')
    addBtn.type = 'button'
    addBtn.addEventListener('click', () => {
      const name = nameInput.value.trim()
      const url = urlInput.value.trim()
      if (!name || !url) {
        toast('Remote name and URL are required', true)
        return
      }
      void (async () => {
        if (await runOp({ action: 'add-remote', name, url }, 'Added remote ' + name)) {
          await reloadRemotes()
          rebuild()
        }
      })()
    })
    form.appendChild(nameInput)
    form.appendChild(urlInput)
    form.appendChild(addBtn)
    remoteSection.appendChild(form)
    body.appendChild(remoteSection)

    const remoteExecSection = el('div', 'settings-section')
    remoteExecSection.appendChild(el('h3', '', 'Remote Execution'))
    const snap = remoteConfigSnapshot
    if (!snap) {
      remoteExecSection.appendChild(el('div', 'field-hint', 'Loading remote mapping…'))
    } else {
      remoteExecSection.appendChild(
        el(
          'div',
          'field-hint',
          'Mode: ' + String(snap.mode || 'helper') + ' · mappings: ' + String((snap.hosts && snap.hosts.length) || 0)
        )
      )
      if (snap.error) remoteExecSection.appendChild(el('div', 'dialog-error', String(snap.error)))
      const modeRow = el('div', 'remote-form')
      const modeSelect = el('select', 'field-input')
      modeSelect.setAttribute('aria-label', 'Remote execution mode')
      for (const value of ['helper', 'standard']) {
        const opt = el('option', '', value)
        opt.value = value
        modeSelect.appendChild(opt)
      }
      modeSelect.value = snap.mode === 'standard' ? 'standard' : 'helper'
      modeRow.appendChild(modeSelect)
      const saveModeBtn = el('button', 'small-btn', 'Save Mode')
      saveModeBtn.type = 'button'
      saveModeBtn.addEventListener('click', () => {
        void (async () => {
          try {
            const result = await orca.plugin.request('remote.config', {
              mode: modeSelect.value,
              hosts: snap.hosts || []
            })
            if (result && result.saved) toast('Saved remote execution mode: ' + String(result.mode))
            else toast((result && result.error) || 'Save failed', true)
          } catch (error) {
            toast(toStringError(error), true)
          }
          await reloadRemoteConfig()
          rebuild()
        })()
      })
      modeRow.appendChild(saveModeBtn)
      const clearMappingBtn = el('button', 'small-btn danger', 'Clear Mappings')
      clearMappingBtn.type = 'button'
      clearMappingBtn.addEventListener('click', () => {
        void (async () => {
          try {
            const result = await orca.plugin.request('remote.config', { reset: true })
            if (result && result.saved) toast('Cleared remote mappings')
            else toast((result && result.error) || 'Clear failed', true)
          } catch (error) {
            toast(toStringError(error), true)
          }
          await reloadRemoteConfig()
          rebuild()
        })()
      })
      modeRow.appendChild(clearMappingBtn)
      remoteExecSection.appendChild(modeRow)
    }
    remoteExecSection.appendChild(
      el(
        'div',
        'field-hint',
        'Edit SSH host mappings (tempRemoteHosts) in the Source Control panel: Views and More Actions… → Remote Mapping Settings…'
      )
    )

    const issueSection = el('div', 'settings-section')
    issueSection.appendChild(el('h3', '', 'Issue Linking'))
    const issueCheck = el('label', 'field-check')
    const issueEnabled = document.createElement('input')
    issueEnabled.type = 'checkbox'
    issueEnabled.checked = settings.issueLink.enabled
    issueEnabled.addEventListener('change', () => {
      settings.issueLink.enabled = issueEnabled.checked
      void saveSettings()
      if (detail && detail.kind === 'commit') void openCommitDetail(detail.hash, { keepSelection: true })
    })
    issueCheck.appendChild(issueEnabled)
    issueCheck.appendChild(document.createTextNode('Enable Issue Linking'))
    issueSection.appendChild(issueCheck)
    const issueTemplate = el('input', 'field-input')
    issueTemplate.type = 'text'
    issueTemplate.value = settings.issueLink.template
    issueTemplate.placeholder = 'https://github.com/{owner}/{repo}/issues/{issue}'
    issueTemplate.setAttribute('aria-label', 'Issue link template')
    issueTemplate.addEventListener('change', () => {
      settings.issueLink.template = issueTemplate.value
      void saveSettings()
    })
    issueSection.appendChild(issueTemplate)
    issueSection.appendChild(
      el('div', 'field-hint', 'Issue numbers like #123 in commit details become links to this URL template.')
    )
    body.appendChild(issueSection)

    const prSection = el('div', 'settings-section')
    prSection.appendChild(el('h3', '', 'Pull Request Creation'))
    const prCheck = el('label', 'field-check')
    const prEnabled = document.createElement('input')
    prEnabled.type = 'checkbox'
    prEnabled.checked = settings.pr.enabled
    prEnabled.addEventListener('change', () => {
      settings.pr.enabled = prEnabled.checked
      void saveSettings()
    })
    prCheck.appendChild(prEnabled)
    prCheck.appendChild(document.createTextNode('Enable Pull Request Creation'))
    prSection.appendChild(prCheck)
    const prTemplate = el('input', 'field-input')
    prTemplate.type = 'text'
    prTemplate.value = settings.pr.template
    prTemplate.placeholder = 'https://github.com/{owner}/{repo}/compare/{base}...{branch}?expand=1'
    prTemplate.setAttribute('aria-label', 'Pull request URL template')
    prTemplate.addEventListener('change', () => {
      settings.pr.template = prTemplate.value
      void saveSettings()
    })
    prSection.appendChild(prTemplate)
    const prBaseRow = el('div', 'remote-form')
    prBaseRow.appendChild(el('span', 'field-hint', 'Base branch:'))
    const prBase = el('input', 'field-input')
    prBase.type = 'text'
    prBase.value = settings.pr.baseBranch
    prBase.placeholder = 'main'
    prBase.setAttribute('aria-label', 'Base branch')
    prBase.addEventListener('change', () => {
      settings.pr.baseBranch = prBase.value
      void saveSettings()
    })
    prBaseRow.appendChild(prBase)
    const prOpen = el('button', 'small-btn', 'Open PR Page')
    prOpen.type = 'button'
    prOpen.addEventListener('click', () => {
      const url = UI.buildPrUrl(settings.pr, data && data.branch ? data.branch : '', settings.pr.baseBranch)
      if (!url) toast('Enable PR Creation and set a template first', true)
      else void openExternal(url)
    })
    prBaseRow.appendChild(prOpen)
    prSection.appendChild(prBaseRow)
    body.appendChild(prSection)

    const columnsSection = el('div', 'settings-section')
    columnsSection.appendChild(el('h3', '', 'Columns'))
    for (const col of UI.DEFAULT_COLUMNS) {
      if (!col.hideable) continue
      const label = el('label', 'field-check')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = !columnState.hidden[col.key]
      input.addEventListener('change', () => {
        columnState.hidden[col.key] = !input.checked
        void saveColumns()
        applyColumnState()
      })
      label.appendChild(input)
      label.appendChild(document.createTextNode('Show ' + col.label + ' column'))
      columnsSection.appendChild(label)
    }
    const resetCols = el('button', 'small-btn', 'Reset Columns')
    resetCols.type = 'button'
    resetCols.addEventListener('click', () => {
      columnState = UI.defaultColumnState()
      void saveColumns()
      applyColumnState()
      rebuild()
    })
    columnsSection.appendChild(resetCols)
    body.appendChild(columnsSection)

    const paletteSection = el('div', 'settings-section')
    paletteSection.appendChild(el('h3', '', 'Graph Style & Colors'))
    const paletteSelect = el('select', 'field-input')
    paletteSelect.setAttribute('aria-label', 'Graph palette')
    const defaultOpt = el('option', '', 'Default palette')
    defaultOpt.value = 'default'
    const customOpt = el('option', '', 'Custom palette')
    customOpt.value = 'custom'
    paletteSelect.appendChild(defaultOpt)
    paletteSelect.appendChild(customOpt)
    paletteSelect.value = settings.palette ? 'custom' : 'default'
    paletteSelect.addEventListener('change', () => {
      if (paletteSelect.value === 'custom') {
        settings.palette = settings.palette || UI.DEFAULT_PALETTE.slice()
      } else {
        settings.palette = null
      }
      void saveSettings()
      render()
      rebuild()
    })
    paletteSection.appendChild(paletteSelect)
    if (settings.palette) {
      const grid = el('div', 'palette-grid')
      for (let i = 0; i < 8; i++) {
        const item = el('label', 'palette-item')
        const colorInput = document.createElement('input')
        colorInput.type = 'color'
        colorInput.value = settings.palette[i] || UI.DEFAULT_PALETTE[i]
        colorInput.addEventListener('input', () => {
          if (!settings.palette) settings.palette = UI.DEFAULT_PALETTE.slice()
          settings.palette[i] = colorInput.value
          void saveSettings()
          renderTable()
        })
        item.appendChild(colorInput)
        item.appendChild(document.createTextNode(String(i + 1)))
        grid.appendChild(item)
      }
      paletteSection.appendChild(grid)
    }
    body.appendChild(paletteSection)

    body.appendChild(remoteExecSection)

    const generalSection = el('div', 'settings-section')
    generalSection.appendChild(el('h3', '', 'General'))
    const addSelectRow = (labelText, key, options, onChange) => {
      const label = el('label', 'field-label')
      label.appendChild(el('span', '', labelText))
      const select = el('select', 'field-input general-' + key)
      select.setAttribute('aria-label', labelText)
      for (const [value, text] of options) {
        const opt = el('option', '', text)
        opt.value = value
        select.appendChild(opt)
      }
      select.value = settings[key]
      select.addEventListener('change', () => {
        settings[key] = select.value
        void saveSettings()
        if (onChange) onChange()
      })
      label.appendChild(select)
      generalSection.appendChild(label)
    }
    const addNumberRow = (labelText, key, min, max) => {
      const label = el('label', 'field-label')
      label.appendChild(el('span', '', labelText))
      const input = el('input', 'field-input general-' + key)
      input.type = 'number'
      input.min = String(min)
      input.max = String(max)
      input.value = String(settings[key])
      input.setAttribute('aria-label', labelText)
      input.addEventListener('change', () => {
        const value = Number(input.value)
        if (!Number.isFinite(value)) return
        settings[key] = Math.max(min, Math.min(max, Math.round(value)))
        input.value = String(settings[key])
        void saveSettings()
      })
      label.appendChild(input)
      generalSection.appendChild(label)
    }
    const addCheckRow = (labelText, key, onChange) => {
      const label = el('label', 'field-check')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = Boolean(settings[key])
      input.addEventListener('change', () => {
        settings[key] = input.checked
        void saveSettings()
        if (onChange) onChange()
      })
      label.appendChild(input)
      label.appendChild(document.createTextNode(labelText))
      generalSection.appendChild(label)
    }
    const grid = el('div', 'settings-grid')
    const gridSelect = (labelText, key, options, onChange) => {
      const before = generalSection.children.length
      addSelectRow(labelText, key, options, onChange)
      const added = generalSection.children[generalSection.children.length - 1]
      generalSection.removeChild(added)
      grid.appendChild(added)
      void before
    }
    const gridNumber = (labelText, key, min, max) => {
      addNumberRow(labelText, key, min, max)
      const added = generalSection.children[generalSection.children.length - 1]
      generalSection.removeChild(added)
      grid.appendChild(added)
    }
    gridSelect(
      'Date format',
      'dateFormat',
      [
        ['Date & Time', 'Date & Time (25 Dec 2026 16:31)'],
        ['Date Only', 'Date Only (25 Dec 2026)'],
        ['Relative', 'Relative (5 minutes ago)']
      ],
      () => render()
    )
    gridSelect(
      'Date type',
      'dateType',
      [
        ['Author Date', 'Author Date'],
        ['Commit Date', 'Commit Date']
      ],
      () => render()
    )
    gridSelect('Graph style', 'graphStyle', [
      ['rounded', 'Rounded'],
      ['angular', 'Angular']
    ])
    gridSelect('Tab icon colour theme', 'tabIconColourTheme', [
      ['colour', 'Colour'],
      ['grey', 'Grey']
    ])
    gridNumber('Initial load commits', 'initialLoadCommits', 10, 5000)
    gridNumber('Load more commits', 'loadMoreCommits', 10, 5000)
    gridNumber('Max depth of repo search', 'maxDepthOfRepoSearch', 0, 10)
    generalSection.appendChild(grid)
    addCheckRow('Show uncommitted changes', 'showUncommittedChanges', () => render())
    addCheckRow('Show current branch by default', 'showCurrentBranchByDefault')
    addCheckRow('Auto-center commit details view', 'autoCenterCommitDetailsView')
    addCheckRow('Fetch avatars (stored preference; no network requests in Orca)', 'fetchAvatars')
    addCheckRow('Show status bar item', 'showStatusBarItem')
    body.appendChild(generalSection)

    const exportSection = el('div', 'settings-section')
    exportSection.appendChild(el('h3', '', 'Export Configuration'))
    const exportBtn = el('button', 'small-btn', 'Export Config')
    exportBtn.type = 'button'
    exportBtn.addEventListener('click', () => {
      void exportConfig()
    })
    exportSection.appendChild(exportBtn)
    body.appendChild(exportSection)
  }

  async function exportConfig() {
    const config = {
      repoKey: repoKey(),
      repoName: activeRepo ? activeRepo.repoName : '',
      exportedAt: new Date().toISOString(),
      settings,
      columns: columnState,
      branchFilter
    }
    const json = JSON.stringify(config, null, 2)
    try {
      if (orca.files && orca.files.saveAs) {
        const result = await orca.files.saveAs({
          suggestedName: (activeRepo ? activeRepo.repoName : 'repo') + '-git-graph-config.json',
          mimeType: 'application/json',
          data: json
        })
        toast(result.status === 'saved' ? 'Configuration exported' : 'Export cancelled')
        return
      }
    } catch (error) {
      /* fall back to clipboard */
    }
    await copyText(json, 'Configuration copied to clipboard')
  }

  /* ---------- keyboard shortcuts ---------- */

  function locateHead() {
    const row = commitBody.querySelector('tr.row.current') || commitBody.querySelector('tr.row.commit')
    if (!row) {
      toast('No HEAD commit in view')
      return
    }
    row.scrollIntoView({ block: 'center' })
    row.classList.remove('located')
    void row.offsetWidth
    row.classList.add('located')
    setTimeout(() => row.classList.remove('located'), 1300)
    toast('Located HEAD')
  }

  function bindKeyboard() {
    document.addEventListener('keydown', (event) => {
      const mod = event.ctrlKey || event.metaKey
      const key = event.key
      const target = event.target
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (mod && key.toLowerCase() === 'f') {
        event.preventDefault()
        openFind()
        return
      }
      if (key === 'Escape') {
        if (!menuLayer.hidden) {
          closeMenu()
          event.preventDefault()
          return
        }
        if (modalRoot.firstChild) {
          closeModal()
          event.preventDefault()
          return
        }
        if (findOpen) {
          closeFind()
          event.preventDefault()
          return
        }
        return
      }
      if (typing || !menuLayer.hidden || modalRoot.firstChild) return
      if (mod && key.toLowerCase() === 'r') {
        event.preventDefault()
        void refreshAll()
        return
      }
      if (mod || event.altKey) return
      if (key === 'h' || key === 'H') {
        event.preventDefault()
        locateHead()
        return
      }
      if (key === 'r' || key === 'R') {
        event.preventDefault()
        void refreshAll()
        return
      }
      if (key === 'S' || (event.shiftKey && key.toLowerCase() === 's')) {
        event.preventDefault()
        void runOp({ action: 'stash', stagedOnly: true, message: 'Staged changes' }, 'Stashed staged changes')
        return
      }
      if (key === 's' || key === 'S') {
        event.preventDefault()
        void promptStash()
        return
      }
    })
  }

  /* ---------- column resizing ---------- */

  function bindColumnResizers() {
    tableHead.querySelectorAll('.col-resizer').forEach((resizer) => {
      resizer.addEventListener('mousedown', (event) => {
        event.preventDefault()
        event.stopPropagation()
        const col = resizer.dataset.col
        const th = resizer.parentElement
        if (!th) return
        const startX = event.clientX
        const startWidth = th.getBoundingClientRect().width || columnState.widths[col] || 120
        const onMove = (moveEvent) => {
          columnState.widths[col] = UI.nextColumnWidth(startWidth, moveEvent.clientX - startX, col)
          applyColumnState()
        }
        const onUp = () => {
          document.removeEventListener('mousemove', onMove)
          document.removeEventListener('mouseup', onUp)
          void saveColumns()
        }
        document.addEventListener('mousemove', onMove)
        document.addEventListener('mouseup', onUp)
      })
    })
    tableHead.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      const items = [{ title: 'Columns' }]
      for (const col of UI.DEFAULT_COLUMNS) {
        if (!col.hideable) continue
        items.push({
          label: (columnState.hidden[col.key] ? 'Show ' : 'Hide ') + col.label + ' Column',
          action: () => {
            columnState.hidden[col.key] = !columnState.hidden[col.key]
            void saveColumns()
            applyColumnState()
          }
        })
      }
      items.push({ separator: true })
      items.push({
        label: 'Reset Columns',
        action: () => {
          columnState = UI.defaultColumnState()
          void saveColumns()
          applyColumnState()
        }
      })
      openMenuAt(event.clientX, event.clientY, items)
    })
  }

  /* ---------- event bindings & startup ---------- */

  function bindEvents() {
    repoSelectBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      openRepoMenu()
    })
    branchesSelectBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      openBranchesPanel()
    })
    showRemoteEl.addEventListener('change', () => {
      showRemote = showRemoteEl.checked
      closeMenu()
      render()
    })
    document.getElementById('find-btn').addEventListener('click', () => {
      if (findBar.hidden) openFind()
      else closeFind()
    })
    findInput.addEventListener('input', () => {
      findQuery = findInput.value
      findIndex = 0
      render()
      updateFindDisplay(true)
    })
    findInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        stepFind(event.shiftKey ? -1 : 1)
      }
    })
    if (findCaseBtn) {
      findCaseBtn.addEventListener('click', () => {
        findCaseSensitive = !findCaseSensitive
        findCaseBtn.setAttribute('aria-pressed', String(findCaseSensitive))
        findIndex = 0
        render()
        updateFindDisplay(true)
      })
    }
    if (findRegexBtn) {
      findRegexBtn.addEventListener('click', () => {
        findRegex = !findRegex
        findRegexBtn.setAttribute('aria-pressed', String(findRegex))
        findIndex = 0
        render()
        updateFindDisplay(true)
      })
    }
    document.getElementById('find-prev').addEventListener('click', () => stepFind(-1))
    document.getElementById('find-next').addEventListener('click', () => stepFind(1))
    document.getElementById('find-close').addEventListener('click', () => closeFind())
    document.getElementById('compare-close').addEventListener('click', () => clearCompare())
    document.getElementById('terminal-btn').addEventListener('click', () => {
      void (async () => {
        if (!activeRepo || !activeRepo.workspaceId) {
          toast('No workspace is associated with this graph', true)
          return
        }
        try {
          const result = await orca.plugin.request('graph.terminal', { workspaceId: activeRepo.workspaceId })
          if (result.ok) toast('Opened terminal')
          else toast(result.reason || 'Cannot open terminal', true)
        } catch (error) {
          toast(toStringError(error), true)
        }
      })()
    })
    document.getElementById('settings-btn').addEventListener('click', () => openSettingsModal())
    document.getElementById('fetch-btn').addEventListener('click', () => {
      void runOp({ action: 'fetch' }, 'Fetched remotes')
    })
    document.getElementById('refresh-btn').addEventListener('click', () => {
      void refreshAll()
    })
    bindColumnResizers()
    bindKeyboard()
  }

  async function init() {
    bindEvents()
    await loadMeta()
    if (!activeRepo || !activeRepo.path) {
      render()
      return
    }
    updateControlBar()
    renderTable()
    await loadRepoUiState()
    limit = settings.initialLoadCommits
    await Promise.all([loadWorkspaces(), loadGraph(), loadBranches()])
    if (!hasStoredBranchFilter && settings.showCurrentBranchByDefault && data && data.branch) {
      branchFilter = { mode: 'selected', patterns: [], selected: [data.branch] }
    }
    updateControlBar()
    render()
  }

  orca.plugin.on('meta.changed', () => {
    void refreshAll()
  })
  orca.document.onDidChange(() => {
    void loadMeta().then(() => {
      if (activeRepo) {
        void loadRepoUiState().then(() => refreshAll())
      }
    })
  })
  void init().catch(showFatal)
  } catch (error) {
    showFatal(error)
  }
})()
