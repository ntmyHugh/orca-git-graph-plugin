// Git Graph web UI (P3): mhutchie v1.4.6 web frontend (MIT) as the real base,
// re-wired to our Orca adapter (worker/core/helper data layer) and extended
// with the 1.30-level capabilities required by the owner (Find, Settings tabs,
// Branch multi-select/glob, colored typed ref pills, inline details two-column
// file tree, compare, Code Review, emoji, shortcuts, remote/session flows).
// Portions adapted from mhutchie/vscode-git-graph v1.4.6 (MIT), commit
// e56379d616f8b0b8ee075497948131c31639f6b1; see THIRD_PARTY_NOTICES.md.

import type {
  BranchFilter,
  BranchInfo,
  ColumnState,
  CommitDetail,
  CompareResult,
  ContextMenuElement,
  ContextMenuItem,
  DetailState,
  DisplayCommit,
  ExpandedCommit,
  GitArchiveInput,
  GitOpAction,
  GitRef,
  GitTarget,
  GraphData,
  GraphMeta,
  GraphRef,
  GraphTarget,
  MhutchieCommitDetails,
  RemoteConfigHost,
  RemoteConfigSnapshot,
  RemoteDeployHelperOutput,
  RemoteInfo,
  PreviewConfig,
  ScOpenDiffInput,
  SettingsState,
  TagDetail,
  UserDetailsState
} from './types'
import {
  DEFAULT_COLUMNS,
  DEFAULT_PALETTE,
  INITIAL_LOAD_COMMITS,
  MAX_VISIBLE_REFS,
  MORE_STEP,
  REVIEW_MAX_AGE_DAYS,
  alterGitFileTree,
  buildPrUrl,
  clampColumnWidth,
  commitTypePrefix,
  defaultColumnState,
  defaultSettings,
  displayCommitFromGraph,
  effectiveFileStats,
  emojify,
  escapeHtml,
  filterCommitsByBranches,
  findMatches,
  foldRefs,
  formatCommitDate,
  formatFullCommitDate,
  generateGitFileTree,
  linkifyIssues,
  normalizeBranchFilter,
  normalizeColumnState,
  normalizeSettings,
  patchSectionsByPath,
  pruneReviewState,
  refColorFor,
  refVisible,
  shortHash,
  sortedTreeKeys,
  statusLabel,
  validateRefName,
  type GitTreeFolder,
  type GitTreeFile
} from './helpers'
import { GIT_GRAPH_ICONS, iconSvg } from './icons'
import { Graph, type GraphConfig } from './graph'
import { BranchDropdown, Dropdown } from './dropdown'
import { errorMessage, headHashFromGraphData, targetFromMeta, type GraphNextAdapter } from './adapter'
import { applyGraphPalette, applyThemeScheme, detectColorScheme } from './theme'

export interface GraphNextAppOptions {
  initialState?: unknown
  now?: () => number
}

interface WebViewStateLike {
  currentRepo?: unknown
  showRemoteBranches?: unknown
  maxCommits?: unknown
  branchFilter?: unknown
}

interface SettingsModalState {
  activeTab: 'general' | 'user-details'
  body: HTMLElement | null
  close: ((value?: unknown) => void) | null
  rebuild: (() => void) | null
  userDetails: UserDetailsState
}

function targetKey(target: GraphTarget): string {
  return target.repoKey + '|' + target.workspaceId + '|' + target.path
}

function isRemoteTarget(target: GraphTarget | null | undefined): boolean {
  const host = target ? target.hostId : null
  return Boolean(host && host !== 'local' && host !== 'null')
}

function basenameOfPath(value: string): string {
  const parts = String(value || '').replace(/\\/g, '/').split('/').filter(Boolean)
  return parts.length ? parts[parts.length - 1] : String(value || '')
}

function cloneFilter(filter: BranchFilter): BranchFilter {
  return {
    mode: filter.mode === 'selected' || filter.mode === 'glob' ? filter.mode : 'all',
    patterns: (filter.patterns || []).slice(),
    selected: (filter.selected || []).slice()
  }
}

function flagsAt(target: unknown): { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean } {
  const event = target as unknown as MouseEvent | KeyboardEvent | null
  return {
    ctrlKey: Boolean(event && event.ctrlKey),
    metaKey: Boolean(event && event.metaKey),
    shiftKey: Boolean(event && event.shiftKey)
  }
}

export class GraphNextApp {
  public readonly win: Window
  public readonly doc: Document
  public readonly adapter: GraphNextAdapter
  private readonly options: GraphNextAppOptions
  private readonly now: () => number

  private graph: Graph
  private config: GraphConfig
  private repoDropdown: Dropdown
  private branchDropdown: BranchDropdown

  private meta: GraphMeta | null = null
  private activeRepo: GraphTarget | null = null
  private workspaces: GraphTarget[] = []
  private data: GraphData | null = null
  private branches: BranchInfo[] = []
  private remotes: RemoteInfo[] = []
  private remoteConfigSnapshot: RemoteConfigSnapshot | null = null

  private limit = INITIAL_LOAD_COMMITS
  private selected: string | null = null
  private compare: { from: string; to: string } | null = null
  private detail: DetailState | null = null
  private detailToken = 0
  private detailTargetKeyValue: string | null = null
  private collapsedDirs = new Set<string>()
  private expandedCommit: ExpandedCommit | null = null
  private centerOnDetailOpen = false
  private reviewState: Record<string, number> = {}
  private refsContainingCache = new Map<string, GraphRef[]>()
  private lastRows: DisplayCommit[] = []

  private columnState: ColumnState = defaultColumnState()
  private branchFilter: BranchFilter = { mode: 'all', patterns: [], selected: [] }
  private hasStoredBranchFilter = false
  private settings: SettingsState = defaultSettings()
  private previewConfig: PreviewConfig = { reuseDiffTab: true, reuseGraphTab: true }
  private showRemote = true

  private findOpen = false
  private findQuery = ''
  private findCaseSensitive = false
  private findRegex = false
  private findMarks: HTMLElement[] = []
  private findIndex = 0

  private toastTimer: ReturnType<typeof setTimeout> | null = null
  private tipTimer: ReturnType<typeof setTimeout> | null = null
  private tipHash: string | null = null

  private pendingDialog: { resolve: (result: 'action' | 'dismiss') => void } | null = null
  private dialogSource: HTMLElement | null = null
  private modals: { backdrop: HTMLElement; cancel: () => void }[] = []
  private settingsModal: SettingsModalState = {
    activeTab: 'general',
    body: null,
    close: null,
    rebuild: null,
    userDetails: {
      loaded: false,
      loading: false,
      saving: false,
      userName: '',
      userEmail: '',
      scope: 'local',
      error: '',
      status: ''
    }
  }

  private refreshInFlight: Promise<void> | null = null
  private refreshQueued = false
  private loadingMore = false
  private refreshListeners: (() => void)[] = []
  private popupDismissInstalled = false
  private currentAutoGraphWidth = 64
  private currentGraphColWidth = 64
  private naturalGraphWidth = 0
  private draftArchiveRef: string | null = null
  private mounted = false
  private statusMessage = ''

  constructor(win: Window, adapter: GraphNextAdapter, options: GraphNextAppOptions = {}) {
    this.win = win
    this.doc = win.document
    this.adapter = adapter
    this.options = options
    this.now = options.now || (() => Date.now())
    this.config = {
      graphColours: DEFAULT_PALETTE.slice(),
      graphStyle: 'rounded',
      grid: { x: 16, y: 24, offsetX: 8, offsetY: 12, expandY: 250 }
    }
    this.graph = new Graph(this.doc, 'commitGraph', this.config)
    this.repoDropdown = new Dropdown(this.doc, this.win, 'repoSelect', 'Repos', (value) => {
      const target = this.findTargetByKey(value)
      if (target) void this.switchRepo(target)
    })
    this.branchDropdown = new BranchDropdown(this.doc, this.win, 'branchSelect', {
      onChange: (filter) => {
        this.branchFilter = normalizeBranchFilter(filter)
        void this.saveBranchFilter()
        this.saveWebviewState()
        this.updateControlBar()
        this.renderTable()
      }
    })
  }

  private byId<T extends HTMLElement = HTMLElement>(id: string): T {
    const node = this.doc.getElementById(id)
    if (!node) throw new Error('Missing UI element #' + id)
    return node as T
  }

  private el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = this.doc.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  public async mount(): Promise<void> {
    if (this.mounted) return
    this.mounted = true
    this.bindEvents()
    this.installTheme()
    await this.init()
    const reloadDescriptor = (): void => {
      void this.loadMeta().then(() => {
        if (this.activeRepo) {
          void this.loadRepoUiState().then(() => this.refreshAll())
        } else {
          this.render()
        }
      })
    }
    const offMeta = this.adapter.onMetaChanged(() => {
      void this.refreshAll()
    })
    const offDoc = this.adapter.onDocumentChanged(reloadDescriptor)
    const offGraph =
      typeof this.adapter.onGraphUpdated === 'function'
        ? this.adapter.onGraphUpdated(reloadDescriptor)
        : () => {}
    this.refreshListeners.push(offMeta, offDoc, offGraph)
  }

  private installTheme(): void {
    const frame = (this.win as unknown as { orca?: { on?: (event: string, handler: (payload: unknown) => void) => unknown } }).orca
    applyThemeScheme(this.doc, detectColorScheme(this.doc, this.win))
    try {
      if (frame && typeof frame.on === 'function') {
        frame.on('theme', (payload) => {
          const scheme =
            payload && typeof payload === 'object' && (payload as { colorScheme?: string }).colorScheme === 'dark'
              ? 'dark'
              : payload && typeof payload === 'object' && (payload as { colorScheme?: string }).colorScheme === 'light'
                ? 'light'
                : detectColorScheme(this.doc, this.win)
          applyThemeScheme(this.doc, scheme)
        })
      }
    } catch {
      /* best effort */
    }
  }

  public dispose(): void {
    for (const off of this.refreshListeners.splice(0)) {
      try {
        off()
      } catch {
        /* best effort */
      }
    }
    this.adapter.dispose()
  }

  private installPopupDismiss(): void {
    if (this.popupDismissInstalled) return
    this.popupDismissInstalled = true
    const dismiss = (): void => {
      if (this.isContextMenuOpen()) this.hideContextMenu()
      this.hideTooltip()
    }
    this.win.addEventListener('blur', dismiss)
    this.win.addEventListener('pagehide', dismiss)
    this.doc.addEventListener('visibilitychange', () => {
      if (this.doc.hidden) dismiss()
    })
    this.doc.addEventListener(
      'mousedown',
      (event) => {
        const target = event.target as Node | null
        if (target && this.isContextMenuOpen()) {
          const menu = this.byId('contextMenu')
          if (!menu.contains(target)) this.hideContextMenu()
        }
      },
      true
    )
    this.doc.addEventListener('click', () => {
      if (this.isContextMenuOpen()) this.hideContextMenu()
    })
  }

  /* ------------------------------------------------------------------ */
  /* Storage / state                                                     */
  /* ------------------------------------------------------------------ */

  private repoKey(): string {
    return this.activeRepo ? this.activeRepo.repoKey : this.meta && this.meta.repoKey ? String(this.meta.repoKey) : 'repo'
  }

  private repoPath(): string {
    return this.activeRepo ? this.activeRepo.path : this.meta && this.meta.path ? String(this.meta.path) : ''
  }

  private hostId(): string | null {
    return this.activeRepo ? this.activeRepo.hostId : this.meta ? ((this.meta.hostId as string | null | undefined) ?? null) : null
  }

  private isRemote(): boolean {
    return isRemoteTarget(this.activeRepo)
  }

  private async storeGet(key: string): Promise<unknown> {
    try {
      return await this.adapter.storageGet(key)
    } catch {
      return null
    }
  }

  private async storeSet(key: string, value: unknown): Promise<void> {
    try {
      await this.adapter.storageSet(key, value)
    } catch {
      /* storage is best effort */
    }
  }

  private async loadRepoUiState(): Promise<void> {
    const key = this.repoKey()
    this.columnState = normalizeColumnState(await this.storeGet('columns:' + key))
    const rawFilter = await this.storeGet('branchFilter:' + key)
    this.hasStoredBranchFilter = rawFilter !== null && rawFilter !== undefined && rawFilter !== ''
    this.branchFilter = normalizeBranchFilter(rawFilter)
    this.settings = normalizeSettings(await this.storeGet('repoSettings:' + key))
    this.limit = this.settings.initialLoadCommits
    this.applySettings()
  }

  private applySettings(): void {
    this.config.graphStyle = this.settings.graphStyle === 'angular' ? 'angular' : 'rounded'
    this.config.graphColours = this.settings.palette ? this.settings.palette.slice() : DEFAULT_PALETTE.slice()
    applyGraphPalette(this.doc, this.settings.palette)
  }

  private async saveColumns(): Promise<void> {
    await this.storeSet('columns:' + this.repoKey(), this.columnState)
  }

  private async saveBranchFilter(): Promise<void> {
    await this.storeSet('branchFilter:' + this.repoKey(), this.branchFilter)
  }

  private async saveSettings(): Promise<void> {
    await this.storeSet('repoSettings:' + this.repoKey(), this.settings)
  }

  private async reviewKey(hash: string): Promise<string> {
    return 'review:' + this.repoKey() + ':' + hash
  }

  private async loadReviewState(hash: string): Promise<Record<string, number>> {
    const raw = await this.storeGet(await this.reviewKey(hash))
    this.reviewState = pruneReviewState(raw, this.now(), REVIEW_MAX_AGE_DAYS)
    return this.reviewState
  }

  private async saveReviewState(hash: string): Promise<void> {
    await this.storeSet(await this.reviewKey(hash), this.reviewState)
  }

  private saveWebviewState(): void {
    const state: WebViewStateLike = {
      currentRepo: this.activeRepo ? targetKey(this.activeRepo) : null,
      showRemoteBranches: this.showRemote,
      maxCommits: this.limit,
      branchFilter: cloneFilter(this.branchFilter)
    }
    try {
      this.adapter.setState(state)
    } catch {
      /* best effort */
    }
  }

  private toast(message: string, isError = false, sticky = false): void {
    const toastEl = this.doc.getElementById('toast')
    if (!toastEl) return
    toastEl.hidden = false
    toastEl.className = 'toast' + (isError ? ' error' : '') + (sticky ? ' sticky' : '')
    toastEl.setAttribute('data-sticky', sticky ? 'true' : 'false')
    toastEl.textContent = message
    if (this.toastTimer) clearTimeout(this.toastTimer)
    this.toastTimer = null
    toastEl.onclick = () => {
      toastEl.hidden = true
      if (this.toastTimer) clearTimeout(this.toastTimer)
      this.toastTimer = null
    }
    if (!sticky) {
      this.toastTimer = setTimeout(() => {
        toastEl.hidden = true
        this.toastTimer = null
      }, 3200)
    }
  }

  private async copyText(text: string, successMessage = 'Copied to clipboard'): Promise<void> {
    try {
      const ok = await this.adapter.copyText(text)
      if (ok) this.toast(successMessage)
      else this.toast('Copy failed: clipboard is unavailable', true, true)
    } catch (error) {
      this.toast('Copy failed: ' + errorMessage(error), true, true)
    }
  }

  private async openExternal(url: string): Promise<void> {
    try {
      const result = await this.adapter.openExternal(url)
      if (result && result.opened === false) {
        this.toast('Could not open link: ' + (result.reason || 'cancelled'), true, true)
      }
    } catch (error) {
      this.toast('Could not open link: ' + errorMessage(error), true, true)
    }
  }

  /* ------------------------------------------------------------------ */
  /* Data loading                                                        */
  /* ------------------------------------------------------------------ */

  private async init(): Promise<void> {
    const saved = (this.options.initialState !== undefined
      ? this.options.initialState
      : await this.safeLoadState()) as WebViewStateLike | null
    if (saved && typeof saved === 'object') {
      if (saved.showRemoteBranches === false) this.showRemote = false
    }
    await this.loadMeta()
    await this.loadPreviewConfig()
    this.applySettings()
    if (!this.activeRepo || !this.activeRepo.path) {
      this.updateControlBar()
      this.renderTable()
      return
    }
    await this.loadRepoUiState()
    if (!this.hasStoredBranchFilter && saved && saved.branchFilter) {
      this.branchFilter = normalizeBranchFilter(saved.branchFilter)
      this.hasStoredBranchFilter = true
    }
    this.limit = this.settings.initialLoadCommits
    // Paint the last successful response (if any) before the worker/helper
    // round-trip, then refresh silently below. This keeps the editor responsive
    // on large or remote repositories and lets offline/cold frames show data.
    await this.loadCachedState()
    this.updateControlBar()
    this.renderTable()
    await Promise.all([this.loadWorkspaces(), this.loadGraph(), this.loadBranches()])
    if (!this.hasStoredBranchFilter && this.settings.showCurrentBranchByDefault && this.data?.branch) {
      this.branchFilter = { mode: 'selected', patterns: [], selected: [this.data.branch] }
    }
    this.updateControlBar()
    this.render()
  }

  private cacheBase(): string {
    const repo = this.activeRepo
    return (
      'graphNext.cache:' +
      (repo ? repo.repoKey : '') +
      '|' +
      (repo ? repo.path : '') +
      '|' +
      (repo ? repo.workspaceId : '')
    )
  }

  private async loadCachedState(): Promise<void> {
    if (!this.activeRepo || !this.activeRepo.path) return
    const base = this.cacheBase()
    try {
      const [wsRaw, branchesRaw, graphRaw] = await Promise.all([
        this.storeGet(base + ':workspaces'),
        this.storeGet(base + ':branches'),
        this.storeGet(base + ':graph')
      ])
      if (wsRaw && typeof wsRaw === 'object' && Array.isArray((wsRaw as { targets?: unknown }).targets)) {
        const targets = (wsRaw as { targets: GraphTarget[] }).targets
        if (targets.every((target) => target && typeof target === 'object' && typeof target.path === 'string')) {
          this.workspaces = targets
        }
      }
      if (Array.isArray(branchesRaw)) {
        this.branches = branchesRaw.filter(
          (branch): branch is BranchInfo =>
            Boolean(branch && typeof branch === 'object' && typeof (branch as BranchInfo).name === 'string')
        )
      }
      if (graphRaw && typeof graphRaw === 'object') {
        const cached = graphRaw as GraphData
        if (Array.isArray(cached.commits) && !cached.error) {
          this.data = cached
          if (cached.branch && this.activeRepo) this.activeRepo.branch = cached.branch
        }
      }
    } catch {
      /* cache is best effort */
    }
  }

  private async cacheStatePart(suffix: string, value: unknown): Promise<void> {
    if (!this.activeRepo || !this.activeRepo.path) return
    try {
      if (suffix === ':graph') {
        const size = JSON.stringify(value).length
        if (size > 1_500_000) return
      }
      await this.storeSet(this.cacheBase() + suffix, value)
    } catch {
      /* best effort */
    }
  }

  private async safeLoadState(): Promise<unknown> {
    try {
      return await this.adapter.loadState()
    } catch {
      return null
    }
  }

  public async loadMeta(): Promise<void> {
    try {
      const meta = await this.adapter.getMeta()
      this.meta = meta || null
      this.activeRepo = targetFromMeta(meta)
    } catch {
      this.meta = null
      this.activeRepo = null
    }
  }

  public async loadPreviewConfig(): Promise<void> {
    if (typeof this.adapter.getPreviewConfig !== 'function') return
    try {
      const config = await this.adapter.getPreviewConfig()
      this.previewConfig = {
        reuseDiffTab: config?.reuseDiffTab !== false,
        reuseGraphTab: config?.reuseGraphTab !== false
      }
    } catch {
      this.previewConfig = { reuseDiffTab: true, reuseGraphTab: true }
    }
  }

  private async savePreviewToggle(key: keyof PreviewConfig, checked: boolean): Promise<void> {
    this.previewConfig = { ...this.previewConfig, [key]: checked }
    try {
      if (typeof this.adapter.setPreviewConfig !== 'function') return
      const result = await this.adapter.setPreviewConfig({ [key]: checked })
      this.previewConfig = {
        reuseDiffTab: result?.reuseDiffTab !== false,
        reuseGraphTab: result?.reuseGraphTab !== false
      }
      if (result?.saved === false || result?.error) {
        this.toast('Preview setting failed: ' + (result?.error || 'unknown error'), true, true)
      }
    } catch (error) {
      this.toast('Preview setting failed: ' + errorMessage(error), true, true)
    }
  }

  private async loadWorkspaces(): Promise<void> {
    try {
      const result = await this.adapter.getWorkspaces({
        repoKey: this.activeRepo && this.activeRepo.repoKey ? this.activeRepo.repoKey : undefined,
        workspaceId: this.activeRepo && this.activeRepo.workspaceId ? this.activeRepo.workspaceId : undefined
      })
      if (result.notice) this.toast(result.notice, true, true)
      else if (result.sessionHint && result.targets.length === 0) this.toast(result.sessionHint, true, true)
      this.workspaces = result.targets || []
      if (this.workspaces.length > 0) await this.cacheStatePart(':workspaces', { targets: this.workspaces })
    } catch (error) {
      this.workspaces = []
      this.toast(errorMessage(error), true, true)
    }
  }

  public async loadGraph(): Promise<void> {
    if (!this.activeRepo || !this.activeRepo.path) {
      this.data = null
      return
    }
    try {
      const result = await this.adapter.getGraphData(this.activeRepo, this.limit)
      this.data = result
      if (result && result.branch) this.activeRepo.branch = result.branch
      if (result && !result.error) await this.cacheStatePart(':graph', result)
    } catch (error) {
      this.data = {
        repoKey: this.activeRepo.repoKey,
        repoName: this.activeRepo.repoName,
        path: this.activeRepo.path,
        branch: null,
        detached: false,
        commits: [],
        truncated: false,
        uncommitted: { count: 0, date: null },
        error: errorMessage(error)
      }
    }
  }

  private async loadBranches(): Promise<void> {
    if (!this.activeRepo || !this.activeRepo.path) {
      this.branches = []
      return
    }
    try {
      this.branches = await this.adapter.getBranches(this.activeRepo)
      await this.cacheStatePart(':branches', this.branches)
    } catch (error) {
      this.branches = []
      this.toast(errorMessage(error), true, true)
    }
  }

  public refreshAll(): Promise<void> {
    if (this.refreshInFlight) {
      this.refreshQueued = true
      return this.refreshInFlight
    }
    const run = (async () => {
      if (!this.activeRepo || !this.activeRepo.path) {
        this.renderTable()
        return
      }
      await Promise.all([this.loadGraph(), this.loadBranches()])
      this.refsContainingCache.clear()
      this.updateControlBar()
      this.renderTable()
    })().catch((error) => {
      this.toast(errorMessage(error), true, true)
    })
    this.refreshInFlight = run
    void run.then(() => {
      if (this.refreshInFlight !== run) return
      this.refreshInFlight = null
      if (this.refreshQueued) {
        this.refreshQueued = false
        void this.refreshAll()
      }
    })
    return run
  }

  private async reloadWithDetail(): Promise<void> {
    const prev = this.detail
    await this.refreshAll()
    if (!prev) return
    if (prev.kind === 'commit' && prev.hash) {
      const exists = this.getDisplayRows().some((row) => row.target === prev.hash)
      if (exists || (this.data && this.data.truncated)) await this.openCommitDetail(prev.hash, { keepSelection: true })
      else this.closeDetailSilently()
    } else if (prev.kind === 'uncommitted') {
      await this.openUncommittedDetail({ keepSelection: true })
    } else if (prev.kind === 'compare' && prev.from && prev.to) {
      await this.openCompare(prev.from, prev.to)
    }
  }

  private closeDetailSilently(): void {
    this.detail = null
    this.expandedCommit = null
    this.detailTargetKeyValue = null
    this.detailToken++
  }

  /* ------------------------------------------------------------------ */
  /* Control bar / dropdowns                                             */
  /* ------------------------------------------------------------------ */

  private findTargetByKey(key: string): GraphTarget | null {
    if (this.activeRepo && targetKey(this.activeRepo) === key) return this.activeRepo
    return this.workspaces.find((target) => targetKey(target) === key) || null
  }

  private repoOptions(): GraphTarget[] {
    const list = this.workspaces.slice()
    if (this.activeRepo && !list.some((target) => targetKey(target) === targetKey(this.activeRepo as GraphTarget))) {
      list.unshift(this.activeRepo)
    }
    return list
  }

  private getBranchesForUi(): BranchInfo[] {
    const list = this.branches.map((branch) => ({ ...branch }))
    const current = this.data ? this.data.branch : this.activeRepo ? this.activeRepo.branch : null
    if (current) {
      const found = list.find((branch) => branch.name === current && branch.type !== 'remote')
      if (found) found.current = true
      else if (!list.some((branch) => branch.name === current)) {
        list.unshift({ name: current, type: 'local', current: true })
      }
    }
    return list
  }

  private updateControlBar(): void {
    const targets = this.repoOptions()
    const repoSelect = this.byId('repoSelect')
    const repoControl = this.byId('repoControl')
    const options = targets.map((target) => ({ name: target.label, value: targetKey(target) }))
    const activeKey = this.activeRepo ? targetKey(this.activeRepo) : ''
    this.repoDropdown.setOptions(options, activeKey)
    repoControl.style.display = options.length > 1 ? 'inline' : 'none'
    if (!repoSelect) return

    const branches = this.getBranchesForUi()
    this.branchDropdown.setBranches(branches, this.branchFilter, this.showRemote)
    const showRemoteEl = this.byId<HTMLInputElement>('showRemoteBranchesCheckbox')
    showRemoteEl.checked = this.showRemote
    const badge = this.byId('remoteBadge')
    if (this.isRemote()) {
      badge.hidden = false
      badge.textContent = 'Remote helper (SSH)'
      badge.title = 'Remote helper (SSH) — ' + String(this.hostId() || '')
      badge.setAttribute('data-host', String(this.hostId() || ''))
    } else {
      badge.hidden = true
      badge.textContent = ''
      badge.title = ''
      badge.removeAttribute('data-host')
    }
    const refreshBtn = this.doc.getElementById('refreshBtn')
    if (refreshBtn) refreshBtn.setAttribute('aria-busy', this.refreshInFlight ? 'true' : 'false')
  }

  private async switchRepo(target: GraphTarget): Promise<void> {
    if (this.activeRepo && targetKey(this.activeRepo) === targetKey(target)) return
    this.hideDialog()
    this.hideContextMenu()
    this.activeRepo = { ...target }
    this.closeDetailSilently()
    this.selected = null
    this.compare = null
    this.collapsedDirs.clear()
    await this.loadRepoUiState()
    this.limit = this.settings.initialLoadCommits
    await this.loadCachedState()
    this.updateControlBar()
    this.renderTable()
    await Promise.all([this.loadGraph(), this.loadBranches()])
    if (!this.hasStoredBranchFilter && this.settings.showCurrentBranchByDefault && this.data?.branch) {
      this.branchFilter = { mode: 'selected', patterns: [], selected: [this.data.branch] }
    }
    this.updateControlBar()
    this.render()
    this.saveWebviewState()
  }

  private render(): void {
    this.updateControlBar()
    this.renderTable()
  }

  /* ------------------------------------------------------------------ */
  /* Rows / graph / table                                                */
  /* ------------------------------------------------------------------ */

  private getHeadHash(): string | null {
    return headHashFromGraphData(this.data)
  }

  private getDisplayRows(): DisplayCommit[] {
    if (!this.data) return []
    const commits = filterCommitsByBranches(this.data.commits || [], this.branchFilter, this.showRemote)
    const rows: DisplayCommit[] = []
    const uncommitted = this.data.uncommitted || { count: 0, date: null }
    const headHash = this.getHeadHash()
    if (uncommitted.count > 0 && this.settings.showUncommittedChanges !== false) {
      rows.push({
        target: 'uncommitted',
        graphHash: '*',
        parentHashes: headHash ? [headHash] : [],
        author: '*',
        email: '',
        authorDate: uncommitted.date || this.now(),
        commitDate: uncommitted.date || this.now(),
        subject: 'Uncommitted Changes (' + uncommitted.count + ')',
        refs: [],
        kind: 'node',
        muted: false,
        isUncommitted: true,
        uncommittedCount: uncommitted.count
      })
    }
    for (const commit of commits) rows.push(displayCommitFromGraph(commit))
    return rows
  }

  private highlightHtml(text: unknown): string {
    const value = String(text === undefined || text === null ? '' : text)
    const query = this.findOpen && this.findQuery ? this.findQuery.trim() : ''
    if (!query) return escapeHtml(value)
    const matches = findMatches(value, query, {
      caseSensitive: this.findCaseSensitive,
      regex: this.findRegex
    })
    if (!matches.length) return escapeHtml(value)
    let html = ''
    let last = 0
    for (const match of matches) {
      if (match.start > last) html += escapeHtml(value.slice(last, match.start))
      html += '<mark class="find-match">' + escapeHtml(value.slice(match.start, match.end)) + '</mark>'
      last = match.end
    }
    if (last < value.length) html += escapeHtml(value.slice(last))
    return html
  }

  private createRefPillHtml(ref: GitRef, currentBranch: string | null): string {
    const active = ref.type === 'head' || (currentBranch !== null && ref.name === currentBranch && ref.type === 'branch')
    const color = refColorFor(ref, this.settings.palette)
    const icon = ref.type === 'tag' ? GIT_GRAPH_ICONS.tag : GIT_GRAPH_ICONS.branch
    const label = ref.type === 'head' ? 'HEAD' : ref.type
    return (
      '<span class="gitRef ref-' +
      escapeHtml(ref.type) +
      ' ' +
      escapeHtml(ref.type) +
      (active ? ' active ref-active' : '') +
      '" data-name="' +
      escapeHtml(ref.name) +
      '" data-ref-type="' +
      escapeHtml(ref.type) +
      '" style="--ref-color:' +
      escapeHtml(color) +
      '" title="' +
      escapeHtml(label + ': ' + ref.name) +
      '" aria-label="' +
      escapeHtml(label + ': ' + ref.name) +
      '">' +
      '<span class="ref-icon">' +
      icon +
      '</span><span class="ref-name">' +
      this.highlightHtml(ref.name) +
      '</span></span>'
    )
  }

  private refsHtml(refs: GitRef[]): string {
    const currentBranch = this.data ? this.data.branch : null
    const visible = (refs || []).filter((ref) => refVisible(ref, this.showRemote))
    const folded = foldRefs(visible, MAX_VISIBLE_REFS)
    let html = ''
    for (const ref of folded.visible) html += this.createRefPillHtml(ref, currentBranch)
    if (folded.hidden.length > 0) {
      const names = folded.hidden.map((ref) => ref.name).join(', ')
      html +=
        '<span class="git-ref-more" title="More refs: ' +
        escapeHtml(names) +
        '" aria-label="' +
        escapeHtml(folded.hidden.length + ' more refs: ' + names) +
        '">+' +
        folded.hidden.length +
        '</span>'
    }
    return html
  }

  private visibleColumnCount(): number {
    let count = 1 // description always visible
    for (const key of ['date', 'author', 'commit'] as const) {
      if (!this.columnState.hidden[key]) count++
    }
    return count
  }

  private detailTargetKey(detail: DetailState | null = this.detail): string | null {
    if (!detail) return null
    if (detail.kind === 'commit') return detail.hash || null
    if (detail.kind === 'uncommitted') return 'uncommitted'
    if (detail.kind === 'compare') return detail.to || detail.from || null
    return null
  }

  private detailKeyForFiles(): string {
    const detail = this.detail
    if (!detail) return 'none'
    if (detail.kind === 'commit') return 'commit:' + (detail.hash || '')
    if (detail.kind === 'uncommitted') return 'uncommitted:' + (detail.from || '')
    return 'compare:' + (detail.from || '') + ':' + (detail.to || '')
  }

  private compareLabel(target: string): string {
    return target === 'uncommitted' ? 'Uncommitted Changes' : shortHash(target)
  }

  private isContextMenuOpen(): boolean {
    const menu = this.doc.getElementById('contextMenu')
    return Boolean(menu && menu.classList.contains('active'))
  }

  private hideContextMenu(): void {
    const menu = this.doc.getElementById('contextMenu')
    if (!menu) return
    menu.className = ''
    menu.innerHTML = ''
    menu.style.left = '0px'
    menu.style.top = '0px'
    if (this.contextMenuSource) {
      this.contextMenuSource.classList.remove('contextMenuActive')
      this.contextMenuSource = null
    }
  }

  private contextMenuSource: HTMLElement | null = null

  private showContextMenu(
    event: { clientX: number; clientY: number; pageX?: number; pageY?: number; preventDefault?: () => void },
    items: ContextMenuElement[],
    sourceElem: HTMLElement | null
  ): void {
    const menu = this.byId('contextMenu')
    let html = ''
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item === null) {
        html += '<li class="contextMenuDivider" role="separator"></li>'
        continue
      }
      if (item.header) {
        html += '<li class="contextMenuHeader" role="presentation">' + escapeHtml(item.title) + '</li>'
        continue
      }
      const classes = ['contextMenuItem']
      if (item.disabled) classes.push('disabled')
      if (item.danger) classes.push('danger')
      html +=
        '<li class="' +
        classes.join(' ') +
        '" data-index="' +
        i +
        '" role="menuitem"' +
        (item.disabled ? ' aria-disabled="true"' : '') +
        '>' +
        escapeHtml(item.title) +
        (item.keybinding ? '<span class="contextMenuKeybinding">' + escapeHtml(item.keybinding) + '</span>' : '') +
        '</li>'
    }
    this.hideContextMenu()
    menu.style.opacity = '0'
    menu.className = 'active'
    menu.setAttribute('role', 'menu')
    menu.innerHTML = html
    const bounds = menu.getBoundingClientRect()
    const pageX = event.pageX !== undefined ? event.pageX : event.clientX + (this.win.scrollX || 0)
    const pageY = event.pageY !== undefined ? event.pageY : event.clientY + (this.win.scrollY || 0)
    const viewport = { width: this.win.innerWidth || 1024, height: this.win.innerHeight || 768 }
    const width = bounds.width || 220
    const height = bounds.height || items.length * 26
    const left = pageX + width < viewport.width ? pageX - 2 : Math.max(4, pageX - width + 2)
    const top = pageY + height < viewport.height ? pageY - 2 : Math.max(4, pageY - height + 2)
    menu.style.left = left + 'px'
    menu.style.top = top + 'px'
    menu.style.opacity = '1'
    menu.onclick = (clickEvent) => {
      const target = clickEvent.target as HTMLElement | null
      const itemEl = target && target.closest ? (target.closest('.contextMenuItem') as HTMLElement | null) : null
      if (!itemEl || itemEl.classList.contains('disabled')) return
      clickEvent.stopPropagation()
      const index = parseInt(itemEl.dataset.index || '-1', 10)
      const item = items[index]
      this.hideContextMenu()
      if (item && item.onClick) item.onClick()
    }
    this.contextMenuSource = sourceElem
    if (sourceElem) sourceElem.classList.add('contextMenuActive')
  }

  private setTooltipPosition(x: number, y: number): void {
    const tooltip = this.byId('tooltip')
    const w = tooltip.offsetWidth || 260
    const h = tooltip.offsetHeight || 60
    let left = x + 14
    let top = y + 14
    if (left + w > (this.win.innerWidth || 1024) - 6) left = Math.max(4, x - w - 10)
    if (top + h > (this.win.innerHeight || 768) - 6) top = Math.max(4, y - h - 10)
    tooltip.style.left = left + 'px'
    tooltip.style.top = top + 'px'
  }

  private hideTooltip(): void {
    if (this.tipTimer) clearTimeout(this.tipTimer)
    this.tipTimer = null
    this.tipHash = null
    const tooltip = this.doc.getElementById('tooltip')
    if (tooltip) tooltip.hidden = true
  }

  private attachRowTooltip(cell: HTMLElement, row: DisplayCommit): void {
    cell.addEventListener('mouseenter', (event) => {
      if (this.tipTimer) clearTimeout(this.tipTimer)
      const x = (event as MouseEvent).clientX || 0
      const y = (event as MouseEvent).clientY || 0
      this.tipTimer = setTimeout(() => {
        void this.showGraphTooltip(row, x, y)
      }, 180)
    })
    cell.addEventListener('mousemove', (event) => {
      const tooltip = this.doc.getElementById('tooltip')
      if (tooltip && !tooltip.hidden) this.setTooltipPosition((event as MouseEvent).clientX || 0, (event as MouseEvent).clientY || 0)
    })
    cell.addEventListener('mouseleave', () => this.hideTooltip())
  }

  private async showGraphTooltip(row: DisplayCommit, x: number, y: number): Promise<void> {
    const tooltip = this.byId('tooltip')
    this.tipHash = row.target
    tooltip.hidden = false
    tooltip.textContent = ''
    tooltip.appendChild(this.el('div', 'tooltip-title', shortHash(row.target) + ' · ' + emojify(row.subject)))
    tooltip.appendChild(this.el('div', 'tooltip-row', row.isUncommitted ? 'Working tree changes' : 'Loading references…'))
    this.setTooltipPosition(x, y)
    if (row.isUncommitted) return
    let refs = this.refsContainingCache.get(row.target)
    if (!refs) {
      try {
        if (this.activeRepo) refs = await this.adapter.refsContaining(this.activeRepo, row.target)
        else refs = []
        this.refsContainingCache.set(row.target, refs || [])
      } catch {
        refs = []
      }
    }
    if (this.tipHash !== row.target) return
    tooltip.textContent = ''
    tooltip.appendChild(this.el('div', 'tooltip-title', shortHash(row.target) + ' · ' + emojify(row.subject)))
    const groups: [string, string][] = [
      ['head', 'HEAD'],
      ['branch', 'Branches'],
      ['remote', 'Remote branches'],
      ['tag', 'Tags'],
      ['stash', 'Stashes']
    ]
    let any = false
    for (const [type, label] of groups) {
      const names = (refs || []).filter((ref) => ref.type === type).map((ref) => ref.name)
      if (!names.length) continue
      any = true
      const rowEl = this.el('div', 'tooltip-row')
      if (type === 'head') {
        rowEl.appendChild(this.el('span', 'tooltip-label', 'HEAD'))
      } else {
        rowEl.appendChild(this.el('span', 'tooltip-label', label + ': '))
        rowEl.appendChild(this.doc.createTextNode(names.join(', ')))
      }
      tooltip.appendChild(rowEl)
    }
    if (!any) tooltip.appendChild(this.el('div', 'tooltip-row', 'Not contained in any branch or tag'))
    this.setTooltipPosition(x, y)
  }

  private renderTable(): void {
    const wrapper = this.byId('commitTable')
    const graphEl = this.byId('commitGraph')
    const footerEl = this.byId('footer')
    this.lastRows = []

    if (!this.meta || !this.activeRepo || !this.activeRepo.path) {
      this.graph.clear()
      wrapper.innerHTML = '<table class="empty-table"><tbody><tr class="empty-row"><td class="empty">This graph file has no repository target.</td></tr></tbody></table>'
      footerEl.innerHTML = ''
      this.updateCompareBar()
      this.finalizeFind()
      return
    }
    if (!this.data) {
      this.graph.clear()
      wrapper.innerHTML = '<table class="empty-table"><tbody><tr class="empty-row"><td class="empty">Loading…</td></tr></tbody></table>'
      footerEl.innerHTML = ''
      this.updateCompareBar()
      this.finalizeFind()
      return
    }
    if (this.data.error) {
      this.graph.clear()
      wrapper.innerHTML = '<table class="empty-table"><tbody><tr class="empty-row"><td class="empty error">' + escapeHtml(this.data.error) + '</td></tr></tbody></table>'
      footerEl.innerHTML = ''
      this.updateCompareBar()
      this.finalizeFind()
      return
    }

    const rows = this.getDisplayRows()
    this.lastRows = rows
    const headHash = this.getHeadHash()
    const graphCommits = rows.map((row) => ({
      hash: row.graphHash,
      parentHashes: row.parentHashes,
      author: row.author,
      email: row.email,
      date: Math.round((row.commitDate || row.authorDate || 0) / 1000),
      message: row.subject,
      refs: row.refs.map((ref) => ({ name: ref.name, type: ref.type }))
    }))
    const lookup: Record<string, number> = {}
    for (let i = 0; i < graphCommits.length; i++) lookup[graphCommits[i].hash] = i
    this.graph.loadCommits(graphCommits, headHash, lookup)
    this.naturalGraphWidth = this.graph.getWidth()
    this.currentAutoGraphWidth = Math.max(this.naturalGraphWidth + 16, 64)
    this.currentGraphColWidth = this.columnState.graphWidth ?? this.currentAutoGraphWidth
    wrapper.style.setProperty('--graph-width', this.currentGraphColWidth + 'px')
    wrapper.className = 'fixedLayout'

    const columns: { key: string; label: string; className: string; width: string; id?: string }[] = [
      {
        key: 'graph',
        label: 'Graph',
        className: 'tableColHeader col-graph',
        width: this.currentGraphColWidth + 'px',
        id: 'tableHeaderGraphCol'
      },
      { key: 'desc', label: 'Description', className: 'tableColHeader col-desc', width: '' },
      {
        key: 'date',
        label: 'Date',
        className: 'tableColHeader col-date',
        width: this.columnState.widths.date ? this.columnState.widths.date + 'px' : ''
      },
      {
        key: 'author',
        label: 'Author',
        className: 'tableColHeader col-author',
        width: this.columnState.widths.author ? this.columnState.widths.author + 'px' : ''
      },
      {
        key: 'commit',
        label: 'Commit',
        className: 'tableColHeader col-commit',
        width: this.columnState.widths.commit ? this.columnState.widths.commit + 'px' : ''
      }
    ]
    let headerCells = ''
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i]
      const resizers =
        (i > 0 ? '<span class="resizeCol left" data-col="' + (i - 1) + '"></span>' : '') +
        (i < columns.length - 1 ? '<span class="resizeCol right" data-col="' + i + '"></span>' : '')
      headerCells +=
        '<th' +
        (col.id ? ' id="' + col.id + '"' : '') +
        ' class="' +
        col.className +
        '" data-col="' +
        col.key +
        '"' +
        (col.width ? ' style="width:' + col.width + '"' : '') +
        '>' +
        escapeHtml(col.label) +
        resizers +
        '</th>'
    }
    let bodyHtml = ''
    const currentHash = rows.length > 0 && rows[0].isUncommitted ? '*' : headHash
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const graphColor = this.graph.getVertexColour(i)
      const dateMs = this.settings.dateType === 'Commit Date' ? row.commitDate : row.authorDate
      const dateInfo = formatCommitDate(dateMs, this.settings.dateFormat, this.now())
      const prefix = commitTypePrefix({ parents: row.parentHashes, subject: row.subject })
      const subject = prefix + emojify(row.subject)
      const isCurrentDesc = row.graphHash === currentHash
      const descHtml = isCurrentDesc
        ? '<b class="desc-subject">' + this.highlightHtml(subject) + '</b>'
        : '<span class="desc-subject">' + this.highlightHtml(subject) + '</span>'
      const refsHtml = row.refs.length ? '<span class="desc-refs">' + this.refsHtml(row.refs) + '</span>' : ''
      const dot =
        row.graphHash === headHash && !row.isUncommitted
          ? '<span class="commitHeadDot" data-color="' + graphColor + '"></span>'
          : ''
      const selectionClasses =
        (this.selected === row.target ? ' selected' : '') +
        (this.compare && this.compare.from === row.target ? ' compare-from' : '') +
        (this.compare && this.compare.to === row.target ? ' compare-to' : '') +
        (this.detailTargetKeyValue === row.target ? ' commitDetailsOpen' : '')
      const rowClass = row.isUncommitted
        ? 'unsavedChanges row uncommitted' + selectionClasses
        : 'commit row' +
          (row.muted ? ' muted' : '') +
          (row.kind === 'HEAD' ? ' current' : '') +
          selectionClasses
      const titleAttr = row.isUncommitted ? 'Uncommitted Changes' : row.target
      bodyHtml +=
        '<tr class="' +
        rowClass +
        '" data-hash="' +
        escapeHtml(row.target) +
        '" data-id="' +
        i +
        '" data-color="' +
        graphColor +
        '" data-graph-hash="' +
        escapeHtml(row.graphHash) +
        '" tabindex="0" title="' +
        escapeHtml(titleAttr) +
        '">' +
        '<td class="col-graph"></td>' +
        '<td class="col-desc" title="' +
        escapeHtml(subject) +
        '"><div class="desc-cell">' +
        dot +
        refsHtml +
        descHtml +
        '</div></td>' +
        '<td class="col-date" title="' +
        escapeHtml(dateInfo.title) +
        '">' +
        this.highlightHtml(dateInfo.value) +
        '</td>' +
        '<td class="col-author" title="' +
        escapeHtml(row.author + ' <' + row.email + '>') +
        '">' +
        this.highlightHtml(row.author) +
        '</td>' +
        '<td class="col-commit" title="' +
        escapeHtml(row.target) +
        '">' +
        this.highlightHtml(shortHash(row.target)) +
        '</td>' +
        '</tr>'
    }
    if (rows.length === 0) {
      bodyHtml += '<tr class="empty-row"><td class="empty" colspan="5">No commits found.</td></tr>'
    }
    wrapper.innerHTML = '<table><tbody>' + '<tr id="tableColHeaders">' + headerCells + '</tr>' + bodyHtml + '</tbody></table>'
    this.applyColumnClasses()
    this.bindTableEvents(rows)
    this.renderFooter()
    this.renderDetailRow(rows)
    this.renderGraph()
    this.finalizeFind()
    this.updateCompareBar()
  }

  private applyColumnClasses(): void {
    const wrapper = this.byId('commitTable')
    for (const key of ['date', 'author', 'commit']) {
      wrapper.classList.toggle('hide-' + key, Boolean(this.columnState.hidden[key]))
    }
  }

  private renderFooter(): void {
    const footer = this.byId('footer')
    footer.innerHTML = ''
    if (this.data && this.data.truncated) {
      const button = this.el('div', 'roundedBtn', this.loadingMore ? 'Loading ...' : 'Load More Commits')
      button.id = 'loadMoreCommitsBtn'
      button.setAttribute('role', 'button')
      button.tabIndex = 0
      if (this.loadingMore) button.setAttribute('aria-disabled', 'true')
      const loadMore = (): void => {
        if (this.loadingMore) return
        this.loadingMore = true
        this.limit += this.settings.loadMoreCommits || MORE_STEP
        this.closeDetailSilently()
        this.renderFooter()
        this.saveWebviewState()
        void this.refreshAll().then(() => {
          this.loadingMore = false
          this.renderFooter()
        })
      }
      button.addEventListener('click', loadMore)
      button.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          loadMore()
        }
      })
      footer.appendChild(button)
    }
  }

  private bindTableEvents(rows: DisplayCommit[]): void {
    const wrapper = this.byId('commitTable')
    const header = wrapper.querySelector('#tableColHeaders')
    if (header) {
      header.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        event.stopPropagation()
        this.openColumnsMenu(event as MouseEvent)
      })
    }
    this.bindColumnResize(header as HTMLElement | null)

    const rowEls = wrapper.querySelectorAll('tr.commit, tr.unsavedChanges')
    rowEls.forEach((node) => {
      const rowEl = node as HTMLElement
      const target = rowEl.dataset.hash || ''
      const row = rows.find((item) => item.target === target)
      if (!row) return
      const isInteractive = (event: Event): boolean => {
        const t = event.target as HTMLElement | null
        return Boolean(t && t.closest && t.closest('button, a, .gitRef'))
      }
      rowEl.addEventListener('click', (event) => {
        if (isInteractive(event)) return
        this.handleRowClick(target, event as MouseEvent)
      })
      rowEl.addEventListener('keydown', (event) => {
        const key = (event as KeyboardEvent).key
        if (key === 'Enter' || key === ' ') {
          if (isInteractive(event)) return
          event.preventDefault()
          this.handleRowClick(target, event as unknown as MouseEvent)
        }
      })
      rowEl.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (row.isUncommitted) this.openUncommittedMenu(event as MouseEvent, rowEl)
        else this.openCommitMenu(row, event as MouseEvent, rowEl)
      })
      const graphCell = rowEl.querySelector('td.col-graph') as HTMLElement | null
      if (graphCell) this.attachRowTooltip(graphCell, row)
    })

    const refEls = wrapper.querySelectorAll('.gitRef')
    refEls.forEach((node) => {
      const refEl = node as HTMLElement
      const rowEl = refEl.closest('tr') as HTMLElement | null
      const target = rowEl ? rowEl.dataset.hash || '' : ''
      const row = rows.find((item) => item.target === target)
      if (!row) return
      const name = refEl.dataset.name || ''
      const type = refEl.dataset.refType || ''
      const ref = row.refs.find((item) => item.name === name && item.type === type)
      if (!ref) return
      refEl.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        event.stopPropagation()
        this.openRefMenu(ref, row, event as MouseEvent, refEl)
      })
      refEl.addEventListener('click', (event) => event.stopPropagation())
      refEl.addEventListener('dblclick', (event) => {
        event.stopPropagation()
        if (ref.type === 'tag' || ref.type === 'stash') return
        void this.checkoutRef(ref, row)
      })
    })
  }

  private bindColumnResize(header: HTMLElement | null): void {
    if (!header) return
    const wrapper = this.byId('commitTable')
    header.querySelectorAll('.resizeCol').forEach((node) => {
      node.addEventListener('mousedown', (event) => {
        const mouse = event as MouseEvent
        mouse.preventDefault()
        mouse.stopPropagation()
        const col = parseInt((node as HTMLElement).dataset.col || '-1', 10)
        if (!Number.isFinite(col) || col < 0) return
        const startX = mouse.clientX
        const startWidths = {
          graph: this.currentGraphColWidth,
          date: this.columnState.widths.date || 150,
          author: this.columnState.widths.author || 90,
          commit: this.columnState.widths.commit || 86
        }
        let moved = false
        header.classList.add('resizing')
        const onMove = (moveEvent: MouseEvent): void => {
          const delta = moveEvent.clientX - startX
          if (delta === 0) return
          moved = true
          if (col === 0) {
            const next = Math.max(40, Math.min(1200, Math.round(startWidths.graph + delta)))
            this.columnState.graphWidth = next
            this.currentGraphColWidth = next
            wrapper.style.setProperty('--graph-width', next + 'px')
            const th = header.querySelector('th[data-col="graph"]') as HTMLElement | null
            if (th) th.style.width = next + 'px'
            this.graph.limitMaxWidth(next)
            this.renderGraph()
          } else if (col === 1) {
            const next = clampColumnWidth('date', startWidths.date - delta)
            this.columnState.widths.date = next
            this.applyHeaderWidth('date', next)
          } else if (col === 2) {
            let dx = delta
            if (startWidths.date + dx < 90) dx = 90 - startWidths.date
            if (startWidths.author - dx < 60) dx = startWidths.author - 60
            const dateWidth = clampColumnWidth('date', startWidths.date + dx)
            const authorWidth = clampColumnWidth('author', startWidths.author - dx)
            this.columnState.widths.date = dateWidth
            this.columnState.widths.author = authorWidth
            this.applyHeaderWidth('date', dateWidth)
            this.applyHeaderWidth('author', authorWidth)
          } else if (col === 3) {
            let dx = delta
            if (startWidths.author + dx < 60) dx = 60 - startWidths.author
            if (startWidths.commit - dx < 60) dx = startWidths.commit - 60
            const authorWidth = clampColumnWidth('author', startWidths.author + dx)
            const commitWidth = clampColumnWidth('commit', startWidths.commit - dx)
            this.columnState.widths.author = authorWidth
            this.columnState.widths.commit = commitWidth
            this.applyHeaderWidth('author', authorWidth)
            this.applyHeaderWidth('commit', commitWidth)
          }
        }
        const onUp = (): void => {
          header.classList.remove('resizing')
          this.doc.removeEventListener('mousemove', onMove)
          this.doc.removeEventListener('mouseup', onUp)
          if (moved) void this.saveColumns()
        }
        this.doc.addEventListener('mousemove', onMove)
        this.doc.addEventListener('mouseup', onUp)
      })
    })
  }

  private applyHeaderWidth(key: string, width: number): void {
    const header = this.byId('commitTable').querySelector('th[data-col="' + key + '"]') as HTMLElement | null
    if (header) header.style.width = width + 'px'
  }

  private syncHeaderWidths(): void {
    const header = this.byId('commitTable').querySelector('#tableColHeaders')
    if (!header) return
    const graphTh = header.querySelector('th[data-col="graph"]') as HTMLElement | null
    if (graphTh) graphTh.style.width = this.currentGraphColWidth + 'px'
    for (const key of ['date', 'author', 'commit'] as const) {
      const th = header.querySelector('th[data-col="' + key + '"]') as HTMLElement | null
      if (th) th.style.width = this.columnState.widths[key] ? this.columnState.widths[key] + 'px' : ''
    }
    const wrapper = this.byId('commitTable')
    wrapper.style.setProperty('--graph-width', this.currentGraphColWidth + 'px')
  }

  private renderGraph(): void {
    const wrapper = this.byId('commitTable')
    const header = wrapper.querySelector('#tableColHeaders') as HTMLElement | null
    const table = wrapper.querySelector('table') as HTMLElement | null
    if (!header || !table) return
    const headerHeight = header.clientHeight + 1 || 32
    const detailEl = this.doc.getElementById('commitDetails')
    let expandY = 250
    if (detailEl) expandY = detailEl.getBoundingClientRect().height || 250
    this.config.grid.expandY = expandY
    const rowsCount = this.lastRows.length
    let rowHeight = 24
    if (rowsCount > 0) {
      const tableHeight = table.clientHeight || 0
      const measured = (tableHeight - headerHeight - (detailEl ? expandY : 0)) / rowsCount
      if (measured > 8 && measured < 80) rowHeight = measured
    }
    this.config.grid.y = rowHeight
    this.config.grid.offsetY = headerHeight + rowHeight / 2
    if (rowsCount === 0) {
      this.graph.clear()
      return
    }
    const expanded = detailEl && this.expandedCommit ? { id: this.expandedCommit.id } : null
    this.graph.render(expanded)
  }

  /* ------------------------------------------------------------------ */
  /* Table interactions                                                  */
  /* ------------------------------------------------------------------ */

  private updateCompareBar(): void {
    const bar = this.doc.getElementById('compareBar')
    const label = this.doc.getElementById('compareLabel')
    if (!bar || !label) return
    if (this.compare) {
      bar.hidden = false
      label.textContent =
        'Compare ' +
        this.compareLabel(this.compare.from) +
        ' ↔ ' +
        this.compareLabel(this.compare.to) +
        ' (click another commit with Ctrl/Cmd to change)'
    } else {
      bar.hidden = true
      label.textContent = ''
    }
  }

  private handleRowClick(target: string, event: MouseEvent): void {
    const flags = flagsAt(event)
    if ((flags.ctrlKey || flags.metaKey) && this.selected && this.selected !== target) {
      this.startCompare(this.selected, target)
      return
    }
    this.selected = target
    this.compare = null
    if (this.detailTargetKey() === target) {
      this.closeDetailSilently()
      this.renderTable()
      return
    }
    this.detailTargetKeyValue = target
    this.renderTable()
    if (target === 'uncommitted') void this.openUncommittedDetail()
    else void this.openCommitDetail(target)
  }

  private startCompare(from: string, to: string): void {
    if (!from || !to || from === to) return
    this.selected = from
    this.compare = { from, to }
    void this.openCompare(from, to)
  }

  private clearCompare(): void {
    this.compare = null
    this.closeDetailSilently()
    this.renderTable()
  }

  private async openCommitDetail(hash: string, options: { keepSelection?: boolean } = {}): Promise<void> {
    if (!this.activeRepo) return
    if (!options.keepSelection) {
      this.selected = hash
      this.compare = null
    }
    const token = ++this.detailToken
    this.detailTargetKeyValue = hash
    this.detail = { kind: 'commit', hash, loading: true }
    this.centerOnDetailOpen = true
    this.renderTable()
    try {
      const [detail, review] = await Promise.all([
        this.adapter.getCommitDetail(this.activeRepo, hash),
        this.loadReviewState(hash)
      ])
      if (token !== this.detailToken) return
      this.reviewState = review
      this.detail = { kind: 'commit', hash, data: detail, parent: detail.parents && detail.parents[0] ? detail.parents[0] : null }
      this.centerOnDetailOpen = true
      this.renderTable()
    } catch (error) {
      if (token !== this.detailToken) return
      this.detail = { kind: 'commit', hash, error: errorMessage(error) }
      this.centerOnDetailOpen = false
      this.renderTable()
    }
  }

  private async openUncommittedDetail(options: { keepSelection?: boolean } = {}): Promise<void> {
    if (!this.activeRepo) return
    const headHash = this.getHeadHash()
    if (!options.keepSelection) {
      this.selected = 'uncommitted'
      this.compare = null
    }
    if (!headHash) {
      this.detailTargetKeyValue = 'uncommitted'
      this.detail = { kind: 'uncommitted', error: 'There are no commits yet, so there is no diff against HEAD.' }
      this.centerOnDetailOpen = false
      this.renderTable()
      return
    }
    const token = ++this.detailToken
    this.detailTargetKeyValue = 'uncommitted'
    this.detail = { kind: 'uncommitted', hash: headHash, from: headHash, to: 'uncommitted', loading: true }
    this.centerOnDetailOpen = true
    this.renderTable()
    try {
      const result = await this.adapter.compare(this.activeRepo, headHash, 'uncommitted')
      if (token !== this.detailToken) return
      this.detail = { kind: 'uncommitted', hash: headHash, from: headHash, to: 'uncommitted', data: result }
      this.centerOnDetailOpen = true
      this.renderTable()
    } catch (error) {
      if (token !== this.detailToken) return
      this.detail = { kind: 'uncommitted', hash: headHash, from: headHash, to: 'uncommitted', error: errorMessage(error) }
      this.centerOnDetailOpen = false
      this.renderTable()
    }
  }

  private async openCompare(from: string, to: string): Promise<void> {
    if (!this.activeRepo) return
    const token = ++this.detailToken
    this.detailTargetKeyValue = to
    this.detail = { kind: 'compare', from, to, loading: true }
    this.centerOnDetailOpen = true
    this.renderTable()
    try {
      const result = await this.adapter.compare(this.activeRepo, from, to)
      if (token !== this.detailToken) return
      this.detail = { kind: 'compare', from: result.from || from, to: result.to || to, data: result }
      this.centerOnDetailOpen = true
      this.renderTable()
    } catch (error) {
      if (token !== this.detailToken) return
      this.detail = { kind: 'compare', from, to, error: errorMessage(error) }
      this.centerOnDetailOpen = false
      this.renderTable()
    }
  }

  /* ------------------------------------------------------------------ */
  /* Detail row + file tree                                              */
  /* ------------------------------------------------------------------ */

  private renderDetailRow(rows: DisplayCommit[]): void {
    const detail = this.detail
    const target = this.detailTargetKey(detail)
    this.detailTargetKeyValue = target
    if (!detail || !target) {
      this.expandedCommit = null
      return
    }
    const rowIndex = rows.findIndex((row) => row.target === target)
    const wrapper = this.byId('commitTable')
    const rowEls = wrapper.querySelectorAll('tr.commit, tr.unsavedChanges')
    const rowEl = rowIndex >= 0 && rowEls[rowIndex] ? (rowEls[rowIndex] as HTMLElement) : null
    if (!rowEl || rowIndex < 0) {
      this.expandedCommit = null
      this.renderGraph()
      return
    }
    const row = rows[rowIndex]
    const tr = this.buildDetailRow(row, rowIndex)
    const parent = rowEl.parentNode
    if (parent) parent.insertBefore(tr, rowEl.nextSibling)
    rowEl.classList.add('commitDetailsOpen')
    this.expandedCommit = {
      id: rowIndex,
      hash: row.graphHash,
      srcElem: rowEl,
      commitDetails: detail.data || null,
      fileTree: null
    }
    this.renderGraph()
    if (this.centerOnDetailOpen) {
      this.centerOnDetailOpen = false
      this.centerDetailView(tr)
    }
  }

  private centerDetailView(tr: HTMLElement): void {
    const expandY = this.config.grid.expandY || 250
    try {
      if (this.settings.autoCenterCommitDetailsView !== false) {
        const targetY = tr.offsetTop + 177 - (this.win.innerHeight || 768) / 2
        if (typeof this.win.scrollTo === 'function') this.win.scrollTo(0, Math.max(0, targetY))
      } else if (tr.offsetTop + 8 < (this.win.scrollY || 0)) {
        if (typeof this.win.scrollTo === 'function') this.win.scrollTo(0, tr.offsetTop + 8)
      } else if (tr.offsetTop + expandY - (this.win.innerHeight || 768) + 48 > (this.win.scrollY || 0)) {
        if (typeof this.win.scrollTo === 'function') {
          this.win.scrollTo(0, Math.max(0, tr.offsetTop + expandY - (this.win.innerHeight || 768) + 48))
        }
      }
    } catch {
      /* best effort (jsdom has no layout) */
    }
  }

  private buildDetailRow(row: DisplayCommit, rowIndex: number): HTMLTableRowElement {
    const detail = this.detail
    const tr = this.doc.createElement('tr') as HTMLTableRowElement
    tr.id = 'commitDetails'
    tr.dataset.target = row.target
    tr.dataset.rowId = String(rowIndex)
    const graphTd = this.doc.createElement('td')
    graphTd.className = 'commitDetailsGraphCell'
    tr.appendChild(graphTd)
    const td = this.doc.createElement('td')
    td.className = 'commitDetailsCell'
    td.colSpan = this.visibleColumnCount()
    tr.appendChild(td)

    const closeBtn = this.doc.createElement('button')
    closeBtn.type = 'button'
    closeBtn.id = 'commitDetailsClose'
    closeBtn.title = 'Close commit details'
    closeBtn.setAttribute('aria-label', 'Close commit details')
    closeBtn.innerHTML = GIT_GRAPH_ICONS.close
    closeBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      this.closeDetailSilently()
      this.renderTable()
    })
    td.appendChild(closeBtn)

    const summary = this.doc.createElement('div')
    summary.id = 'commitDetailsSummary'
    const filesPane = this.doc.createElement('div')
    filesPane.id = 'commitDetailsFiles'
    td.appendChild(summary)
    td.appendChild(filesPane)

    if (!detail) return tr
    if (detail.loading) {
      summary.appendChild(
        this.el('div', 'inline-detail-loading', detail.kind === 'commit' ? 'Loading commit details…' : 'Loading changes…')
      )
      return tr
    }
    if (detail.error) {
      summary.appendChild(this.el('div', 'detail-empty detail-error', detail.error))
      return tr
    }
    const activeDetail = detail
    if (detail.kind === 'commit' && detail.data) {
      this.renderCommitSummary(summary, detail.data as CommitDetail, detail.hash || row.target)
      this.renderFileTreePane(filesPane, detail.data as CommitDetail, activeDetail)
    } else if ((detail.kind === 'uncommitted' || detail.kind === 'compare') && detail.data) {
      this.renderCompareSummary(summary, detail.data as CompareResult, activeDetail, row)
      this.renderCompareFileTreePane(filesPane, detail.data as CompareResult, activeDetail)
    }
    return tr
  }

  private metaRow(label: string, content: string | Node): HTMLElement {
    const row = this.el('div', 'inline-meta-row')
    row.appendChild(this.el('span', 'inline-meta-label', label + ':'))
    const value = this.el('div', 'inline-meta-value')
    if (typeof content === 'string') value.textContent = content
    else value.appendChild(content)
    row.appendChild(value)
    return row
  }

  private appendEmail(container: HTMLElement, email: string): void {
    if (!email) return
    const link = this.el('a', 'mailto-link', email)
    link.href = 'mailto:' + encodeURIComponent(email)
    link.title = 'Email ' + email
    link.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void this.openExternal('mailto:' + email)
    })
    container.appendChild(link)
  }

  private appendPerson(container: HTMLElement, name: string, email?: string): void {
    const person = String(name || '')
    container.appendChild(this.el('span', 'detail-person-name', person))
    if (email) {
      if (person) container.appendChild(this.doc.createTextNode(' <'))
      this.appendEmail(container, email)
      if (person) container.appendChild(this.doc.createTextNode('>'))
    }
  }

  private appendUrlLinks(container: HTMLElement, text: string): void {
    const re = /https?:\/\/[^\s<>"']+/g
    let last = 0
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      if (match.index > last) container.appendChild(this.doc.createTextNode(text.slice(last, match.index)))
      const raw = match[0]
      const url = raw.replace(/[.,;:!?)]+$/, '')
      const link = this.el('a', '', url)
      link.href = url
      link.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        void this.openExternal(url)
      })
      container.appendChild(link)
      if (url.length < raw.length) container.appendChild(this.doc.createTextNode(raw.slice(url.length)))
      last = match.index + raw.length
    }
    if (last < text.length) container.appendChild(this.doc.createTextNode(text.slice(last)))
  }

  private appendLinkedText(container: HTMLElement, text: string): void {
    const parts = linkifyIssues(text, this.settings.issueLink)
    for (const part of parts) {
      if (part.type === 'link' && part.url) {
        const link = this.el('a', '', part.text)
        link.href = part.url
        link.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          void this.openExternal(part.url as string)
        })
        container.appendChild(link)
      } else {
        this.appendUrlLinks(container, part.text)
      }
    }
  }

  private appendRefPillsDom(container: HTMLElement, refs: GitRef[]): void {
    const currentBranch = this.data ? this.data.branch : null
    const visible = (refs || []).filter((ref) => refVisible(ref, this.showRemote))
    const folded = foldRefs(visible, MAX_VISIBLE_REFS)
    for (const ref of folded.visible) {
      const active =
        ref.type === 'head' || (currentBranch !== null && ref.name === currentBranch && ref.type === 'branch')
      const pill = this.el('span', 'gitRef ref-' + ref.type + ' ' + ref.type + (active ? ' active ref-active' : ''))
      pill.dataset.ref = ref.name
      pill.dataset.refType = ref.type
      pill.style.setProperty('--ref-color', refColorFor(ref, this.settings.palette))
      pill.title = (ref.type === 'head' ? 'HEAD' : ref.type) + ': ' + ref.name
      const icon = this.el('span', 'ref-icon')
      icon.innerHTML = ref.type === 'tag' ? GIT_GRAPH_ICONS.tag : GIT_GRAPH_ICONS.branch
      pill.appendChild(icon)
      pill.appendChild(this.el('span', 'ref-name', ref.name))
      container.appendChild(pill)
    }
    if (folded.hidden.length > 0) {
      const more = this.el('span', 'git-ref-more', '+' + folded.hidden.length)
      more.title = folded.hidden.map((ref) => ref.name).join(', ')
      container.appendChild(more)
    }
  }

  private renderCommitSummary(summary: HTMLElement, data: CommitDetail, hash: string): void {
    const meta = this.el('div', 'inline-detail-meta')
    const hashLine = this.el('div', 'detail-hash-row')
    hashLine.appendChild(this.el('span', 'detail-hash', data.hash || hash))
    const copyBtn = this.el('button', 'small-btn hash-copy', 'Copy')
    copyBtn.type = 'button'
    copyBtn.title = 'Copy full commit hash'
    copyBtn.setAttribute('aria-label', 'Copy full commit hash')
    copyBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      void this.copyText(data.hash || hash, 'Commit hash copied')
    })
    hashLine.appendChild(copyBtn)
    meta.appendChild(this.metaRow('Commit', hashLine))

    const parentWrap = this.el('div', 'inline-parents')
    if (data.parents && data.parents.length) {
      data.parents.forEach((parentHash, index) => {
        if (index > 0) parentWrap.appendChild(this.doc.createTextNode(', '))
        const entry = this.el('span', 'parent-entry')
        const link = this.el('button', 'link-button parent-link', parentHash)
        link.type = 'button'
        link.title = 'Open commit ' + parentHash
        link.addEventListener('click', (event) => {
          event.stopPropagation()
          this.selected = parentHash
          this.compare = null
          void this.openCommitDetail(parentHash)
        })
        entry.appendChild(link)
        const copyParent = this.el('button', 'action-icon parent-copy')
        copyParent.type = 'button'
        copyParent.title = 'Copy parent hash'
        copyParent.setAttribute('aria-label', 'Copy parent hash')
        copyParent.innerHTML = GIT_GRAPH_ICONS.copy
        copyParent.addEventListener('click', (event) => {
          event.stopPropagation()
          void this.copyText(parentHash, 'Parent hash copied')
        })
        entry.appendChild(copyParent)
        parentWrap.appendChild(entry)
      })
    } else {
      parentWrap.appendChild(this.doc.createTextNode('(root commit)'))
    }
    meta.appendChild(this.metaRow('Parents', parentWrap))

    const authorLine = this.el('div', '')
    this.appendPerson(authorLine, data.author || '', data.authorEmail)
    meta.appendChild(this.metaRow('Author', authorLine))

    const committerLine = this.el('div', '')
    this.appendPerson(committerLine, data.committer || data.author || '', data.committerEmail || data.authorEmail)
    meta.appendChild(this.metaRow('Committer', committerLine))

    const dateLine = this.el('div', '')
    dateLine.appendChild(this.doc.createTextNode(formatFullCommitDate(data.authorDate)))
    if (typeof data.commitDate === 'number' && data.commitDate !== data.authorDate) {
      dateLine.appendChild(this.doc.createTextNode(' (Committed ' + formatFullCommitDate(data.commitDate) + ')'))
    }
    meta.appendChild(this.metaRow('Date', dateLine))

    if (data.refs && data.refs.length) {
      const refLine = this.el('div', 'detail-refs')
      this.appendRefPillsDom(refLine, data.refs)
      meta.appendChild(this.metaRow('Refs', refLine))
    }
    summary.appendChild(meta)

    const subjectText = emojify(commitTypePrefix({ parents: data.parents, subject: data.subject }) + (data.subject || ''))
    summary.appendChild(this.el('div', 'inline-detail-subject', subjectText))
    if (data.body) {
      const bodyEl = this.el('div', 'inline-detail-message-text')
      this.appendLinkedText(bodyEl, emojify(data.body))
      summary.appendChild(bodyEl)
    }

    const files = data.files || []
    const stats = data.stats || {
      files: files.length,
      insertions: files.reduce((sum, file) => sum + (file.additions || 0), 0),
      deletions: files.reduce((sum, file) => sum + (file.deletions || 0), 0)
    }
    const reviewedCount = files.filter((file) => this.reviewState[file.path]).length
    summary.appendChild(
      this.el(
        'div',
        'detail-stats',
        stats.files + ' files changed, +' + stats.insertions + ' −' + stats.deletions +
          (files.length ? ' · ' + reviewedCount + ' of ' + files.length + ' viewed' : '')
      )
    )
    if (data.patchTruncated) {
      summary.appendChild(
        this.el('div', 'detail-notice truncation', 'Patch was truncated because this commit is large; the file list and stats may be incomplete.')
      )
    }
    if (data.filesTruncated) {
      summary.appendChild(this.el('div', 'detail-notice truncation', 'The file list was truncated because this commit is large.'))
    }
  }

  private renderCompareSummary(
    summary: HTMLElement,
    result: CompareResult,
    detail: DetailState,
    row: DisplayCommit
  ): void {
    const title =
      detail.kind === 'uncommitted'
        ? 'Uncommitted Changes'
        : 'Compare ' + this.compareLabel(result.from) + ' ↔ ' + this.compareLabel(result.to)
    summary.appendChild(this.el('div', 'inline-detail-title', title))
    const stats = result.stats || {
      files: (result.files || []).length,
      insertions: (result.files || []).reduce((sum, file) => sum + (file.additions || 0), 0),
      deletions: (result.files || []).reduce((sum, file) => sum + (file.deletions || 0), 0)
    }
    summary.appendChild(
      this.el('div', 'detail-stats', stats.files + ' files changed, +' + stats.insertions + ' −' + stats.deletions)
    )
    if (detail.kind === 'uncommitted' || result.to === 'uncommitted' || result.from === 'uncommitted') {
      summary.appendChild(
        this.el('div', 'field-hint', 'Working tree changes' + (row.uncommittedCount ? ' (' + row.uncommittedCount + ' pending)' : ''))
      )
    }
    if (result.patchTruncated) {
      summary.appendChild(this.el('div', 'detail-notice truncation', 'Patch was truncated because this diff is large.'))
    }
    if (result.filesTruncated) {
      summary.appendChild(this.el('div', 'detail-notice truncation', 'The file list was truncated because this diff is large.'))
    }
  }

  private renderFileTreePane(filesPane: HTMLElement, detail: CommitDetail, state: DetailState): void {
    const files = detail.files || []
    const hash = state.hash || detail.hash
    const parent = detail.parents && detail.parents.length ? detail.parents[0] : null
    const diffKind = { type: 'commit' as const, hash, parent }
    const header = this.el('div', 'detail-section-title', 'Files Changed (' + files.length + ')')
    filesPane.appendChild(header)
    if (!files.length) {
      filesPane.appendChild(this.el('div', 'detail-empty', 'No files changed.'))
      return
    }
    const tree = this.buildFileTreeDom(files, {
      detailKey: 'commit:' + hash,
      patch: detail.patch || '',
      review: true,
      hash,
      workspaceId: this.activeRepo ? this.activeRepo.workspaceId : null,
      diffKind
    })
    filesPane.appendChild(tree)
  }

  private renderCompareFileTreePane(filesPane: HTMLElement, result: CompareResult, state: DetailState): void {
    const files = result.files || []
    const uncommitted = state.kind === 'uncommitted' || result.to === 'uncommitted' || result.from === 'uncommitted'
    const diffKind = uncommitted
      ? ({ type: 'uncommitted' as const, from: result.from, to: result.to })
      : ({ type: 'compare' as const, from: result.from, to: result.to, uncommitted: false })
    if (!files.length) {
      filesPane.appendChild(this.el('div', 'detail-empty', 'No changes between these revisions.'))
      return
    }
    filesPane.appendChild(this.el('div', 'detail-section-title', 'Files Changed (' + files.length + ')'))
    const tree = this.buildFileTreeDom(files, {
      detailKey: 'compare:' + result.from + ':' + result.to,
      patch: result.patch || '',
      review: false,
      hash: '',
      workspaceId: this.activeRepo ? this.activeRepo.workspaceId : null,
      diffKind
    })
    filesPane.appendChild(tree)
  }

  private buildFileTreeDom(
    files: CommitDetail['files'],
    options: {
      detailKey: string
      patch: string
      review: boolean
      hash: string
      workspaceId: string | null
      diffKind:
        | { type: 'commit'; hash: string; parent: string | null }
        | { type: 'uncommitted'; from?: string; to?: string }
        | { type: 'compare'; from: string; to: string; uncommitted: boolean }
    }
  ): HTMLElement {
    const fileByPath = new Map<string, CommitDetail['files'][number]>()
    const normalized = files.map((file) => {
      const path = file.path || file.oldPath || ''
      const copy = { ...file, path }
      fileByPath.set(path, copy)
      return copy
    })
    const tree = generateGitFileTree(normalized)
    const patchMap = patchSectionsByPath(options.patch || '')
    const root = this.el('ul', 'gitFolderContents')
    this.renderTreeFolderContents(root, tree, normalized, {
      ...options,
      patchMap
    })
    return root
  }

  private renderTreeFolderContents(
    ul: HTMLElement,
    folder: GitTreeFolder,
    files: CommitDetail['files'],
    options: {
      detailKey: string
      patch: string
      patchMap: Map<string, { additions: number; deletions: number }>
      review: boolean
      hash: string
      workspaceId: string | null
      diffKind:
        | { type: 'commit'; hash: string; parent: string | null }
        | { type: 'uncommitted'; from?: string; to?: string }
        | { type: 'compare'; from: string; to: string; uncommitted: boolean }
    }
  ): void {
    for (const key of sortedTreeKeys(folder)) {
      const item = folder.contents[key]
      if (item.type === 'folder') {
        const folderPath = item.folderPath
        const collapseKey = options.detailKey + ':' + folderPath
        const open = !this.collapsedDirs.has(collapseKey)
        const li = this.el('li', open ? '' : 'closed')
        const folderSpan = this.el('span', 'gitFolder')
        folderSpan.dataset.folderpath = encodeURIComponent(folderPath)
        const icon = this.el('span', 'gitFolderIcon')
        icon.innerHTML = open ? GIT_GRAPH_ICONS.openFolder : GIT_GRAPH_ICONS.closedFolder
        folderSpan.appendChild(icon)
        folderSpan.appendChild(this.el('span', 'gitFolderName', item.name))
        li.appendChild(folderSpan)
        const childUl = this.el('ul', 'gitFolderContents' + (open ? '' : ' hidden'))
        this.renderTreeFolderContents(childUl, item, files, options)
        li.appendChild(childUl)
        folderSpan.addEventListener('click', (event) => {
          event.stopPropagation()
          const nowOpen = li.classList.contains('closed')
          if (nowOpen) this.collapsedDirs.delete(collapseKey)
          else this.collapsedDirs.add(collapseKey)
          li.classList.toggle('closed', !nowOpen)
          childUl.classList.toggle('hidden', !nowOpen)
          icon.innerHTML = nowOpen ? GIT_GRAPH_ICONS.openFolder : GIT_GRAPH_ICONS.closedFolder
        })
        ul.appendChild(li)
      } else {
        const treeFile = item as GitTreeFile
        const file = files[treeFile.index]
        if (!file) continue
        ul.appendChild(this.buildFileRowLi(file, options))
      }
    }
  }

  private buildFileRowLi(
    file: CommitDetail['files'][number],
    options: {
      patchMap: Map<string, { additions: number; deletions: number }>
      review: boolean
      hash: string
      workspaceId: string | null
      diffKind:
        | { type: 'commit'; hash: string; parent: string | null }
        | { type: 'uncommitted'; from?: string; to?: string }
        | { type: 'compare'; from: string; to: string; uncommitted: boolean }
    }
  ): HTMLLIElement {
    const status = file.status || 'M'
    const label = statusLabel(status)
    const stats = effectiveFileStats(file, options.patchMap)
    const li = this.el('li', 'gitFile ' + status + ' status-' + status + ' gitDiffPossible')
    li.dataset.path = file.path
    li.dataset.newfilepath = encodeURIComponent(file.path)
    li.dataset.oldfilepath = encodeURIComponent(file.oldPath || file.path)
    li.dataset.type = status
    li.tabIndex = 0
    li.setAttribute('role', 'button')
    li.setAttribute('aria-label', 'Open diff for ' + file.path + ' (' + label + ')')
    li.title = 'Open Diff: ' + file.path + ' (' + label + ')'

    const icon = this.el('span', 'gitFileIcon')
    icon.innerHTML = GIT_GRAPH_ICONS.file
    li.appendChild(icon)

    const nameSpan = this.el('span', 'gitFileName')
    const baseName = file.path.replace(/\\/g, '/').split('/').pop() || file.path
    if (file.oldPath && file.oldPath !== file.path) {
      const oldBase = file.oldPath.replace(/\\/g, '/').split('/').pop() || file.oldPath
      nameSpan.appendChild(this.el('span', 'file-old-path', oldBase + ' → '))
    }
    nameSpan.appendChild(this.doc.createTextNode(baseName))
    li.appendChild(nameSpan)

    if (status === 'R' && file.oldPath && file.oldPath !== file.path) {
      const rename = this.el('span', 'gitFileRename', 'R')
      rename.title = file.oldPath + ' was renamed to ' + file.path
      li.appendChild(rename)
    }

    const badge = this.el('span', 'file-status status-' + status, status)
    badge.title = label
    li.appendChild(badge)

    const diffStats = this.el('span', 'gitFileAddDel')
    diffStats.appendChild(this.doc.createTextNode('('))
    const add = this.el('span', 'gitFileAdditions', '+' + stats.additions)
    add.title = stats.additions + ' addition' + (stats.additions !== 1 ? 's' : '')
    const del = this.el('span', 'gitFileDeletions', '-' + stats.deletions)
    del.title = stats.deletions + ' deletion' + (stats.deletions !== 1 ? 's' : '')
    diffStats.appendChild(add)
    diffStats.appendChild(this.doc.createTextNode('|'))
    diffStats.appendChild(del)
    diffStats.appendChild(this.doc.createTextNode(')'))
    li.appendChild(diffStats)

    const actions = this.el('div', 'file-actions')
    if (options.review) {
      const viewed = Boolean(this.reviewState[file.path])
      const toggle = this.el('button', 'viewed-toggle action-icon' + (viewed ? ' on' : ''))
      toggle.type = 'button'
      toggle.title = viewed ? 'Mark unviewed' : 'Mark Viewed'
      toggle.setAttribute('aria-label', toggle.title)
      toggle.setAttribute('aria-pressed', viewed ? 'true' : 'false')
      toggle.innerHTML = GIT_GRAPH_ICONS.eye
      toggle.addEventListener('click', (event) => {
        event.stopPropagation()
        void this.toggleReviewed(file.path, options.hash)
      })
      actions.appendChild(toggle)
    }
    const copyBtn = this.el('button', 'file-action file-copy-btn action-icon')
    copyBtn.type = 'button'
    copyBtn.title = 'Copy Path'
    copyBtn.setAttribute('aria-label', 'Copy Path')
    copyBtn.innerHTML = GIT_GRAPH_ICONS.copy
    copyBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      void this.copyText(file.path, 'File path copied')
    })
    actions.appendChild(copyBtn)
    if (options.workspaceId) {
      const openBtn = this.el('button', 'file-action file-open-btn action-icon')
      openBtn.type = 'button'
      openBtn.title = 'Open current version of this file in Orca'
      openBtn.setAttribute('aria-label', 'Open File')
      openBtn.innerHTML = GIT_GRAPH_ICONS.external
      openBtn.addEventListener('click', (event) => {
        event.stopPropagation()
        void this.openCurrentFile(file.path, options.workspaceId as string)
      })
      actions.appendChild(openBtn)
    }
    li.appendChild(actions)

    const openDiff = (): void => {
      void this.openFileDiff(file, options.diffKind)
    }
    li.addEventListener('click', (event) => {
      if ((event.target as HTMLElement | null)?.closest('button')) return
      openDiff()
    })
    li.addEventListener('keydown', (event) => {
      const key = (event as KeyboardEvent).key
      if (key === 'Enter' || key === ' ') {
        event.preventDefault()
        if ((event.target as HTMLElement | null)?.closest('button')) return
        openDiff()
      }
    })
    return li
  }

  private async toggleReviewed(path: string, hash: string): Promise<void> {
    if (!hash) return
    if (this.reviewState[path]) delete this.reviewState[path]
    else this.reviewState[path] = this.now()
    await this.saveReviewState(hash)
    this.centerOnDetailOpen = false
    this.renderTable()
  }

  private async openCurrentFile(filePath: string, workspaceId: string): Promise<void> {
    try {
      const result = await this.adapter.openFile(workspaceId, filePath)
      if (!result || !result.opened) this.toast((result && result.reason) || 'Cannot open file', true, true)
    } catch (error) {
      this.toast(errorMessage(error), true, true)
    }
  }

  private async openFileDiff(
    file: CommitDetail['files'][number],
    kind:
      | { type: 'commit'; hash: string; parent: string | null }
      | { type: 'uncommitted'; from?: string; to?: string }
      | { type: 'compare'; from: string; to: string; uncommitted: boolean }
  ): Promise<void> {
    if (!this.activeRepo) return
    const payload: ScOpenDiffInput = {
      workspaceId: this.activeRepo.workspaceId,
      repoKey: this.activeRepo.repoKey,
      repoName: this.activeRepo.repoName,
      path: this.activeRepo.path,
      file: file.path,
      staged: false,
      hostId: this.activeRepo.hostId ?? undefined
    }
    if (kind.type === 'commit') {
      payload.base = kind.parent || null
      payload.commit = kind.hash
    } else if (kind.type === 'compare' && !kind.uncommitted) {
      payload.base = kind.from
      payload.commit = kind.to
    }
    try {
      const result = await this.adapter.openDiff(payload)
      if (result && result.opened) {
        if (this.isRemote() && !result.bridged && !result.visible) {
          this.toast(
            'Opened diff in editor: ' + file.path + ' — tab opened in this remote worktree; switch to the worktree to view it',
            false,
            true
          )
        } else {
          this.toast('Opened diff in editor: ' + file.path)
        }
      } else {
        this.toast('Cannot open diff: ' + ((result && result.reason) || 'unknown error'), true, true)
      }
    } catch (error) {
      this.toast('Cannot open diff: ' + errorMessage(error), true, true)
    }
  }

  /* ------------------------------------------------------------------ */
  /* Find widget                                                         */
  /* ------------------------------------------------------------------ */

  private openFind(): void {
    this.findOpen = true
    const bar = this.byId('findBar')
    bar.hidden = false
    const caseBtn = this.doc.getElementById('findCase')
    const regexBtn = this.doc.getElementById('findRegex')
    if (caseBtn) caseBtn.setAttribute('aria-pressed', String(this.findCaseSensitive))
    if (regexBtn) regexBtn.setAttribute('aria-pressed', String(this.findRegex))
    const input = this.byId<HTMLInputElement>('findInput')
    input.focus()
    if (typeof input.select === 'function') input.select()
  }

  private closeFind(): void {
    this.findOpen = false
    this.findQuery = ''
    this.findCaseSensitive = false
    this.findRegex = false
    const bar = this.byId('findBar')
    bar.hidden = true
    const input = this.byId<HTMLInputElement>('findInput')
    input.value = ''
    const caseBtn = this.doc.getElementById('findCase')
    const regexBtn = this.doc.getElementById('findRegex')
    if (caseBtn) caseBtn.setAttribute('aria-pressed', 'false')
    if (regexBtn) regexBtn.setAttribute('aria-pressed', 'false')
    this.findIndex = 0
    this.findMarks = []
    this.renderTable()
  }

  private finalizeFind(): void {
    this.findMarks = Array.from(this.byId('commitTable').querySelectorAll('mark.find-match')) as HTMLElement[]
    if (this.findIndex >= this.findMarks.length) this.findIndex = 0
    this.updateFindDisplay(false)
  }

  private updateFindDisplay(scroll: boolean): void {
    const count = this.doc.getElementById('findCount')
    const total = this.findMarks.length
    if (count) count.textContent = total ? this.findIndex + 1 + ' of ' + total : '0 of 0'
    this.findMarks.forEach((mark, index) => {
      mark.classList.toggle('current', index === this.findIndex)
    })
    if (scroll && total > 0) {
      const current = this.findMarks[this.findIndex]
      if (current && typeof current.scrollIntoView === 'function') {
        try {
          current.scrollIntoView({ block: 'center', inline: 'nearest' })
        } catch {
          /* jsdom */
        }
      }
    }
  }

  private stepFind(delta: number): void {
    if (!this.findMarks.length) {
      this.updateFindDisplay(false)
      return
    }
    this.findIndex = (this.findIndex + delta + this.findMarks.length) % this.findMarks.length
    this.updateFindDisplay(true)
  }

  /* ------------------------------------------------------------------ */
  /* Menus                                                               */
  /* ------------------------------------------------------------------ */

  private openCommitMenu(commit: DisplayCommit, event: MouseEvent, sourceElem?: HTMLElement | null): void {
    const hash = commit.target
    const archive = (): void => void this.promptArchive(hash)
    const items: ContextMenuElement[] = [
      {
        title: 'Checkout Commit',
        onClick: () => void this.runOp({ action: 'checkout-commit', hash }, 'Checked out ' + shortHash(hash))
      },
      {
        title: 'Cherry Pick Commit',
        onClick: () => void this.runOp({ action: 'cherry-pick', hash }, 'Cherry-picked ' + shortHash(hash))
      },
      {
        title: 'Drop Commit',
        danger: true,
        onClick: () =>
          void this.confirmThen(
            'Drop Commit',
            'Drop commit ' + shortHash(hash) + ' "' + escapeHtml(commit.subject) + '"?',
            'Drop Commit',
            { action: 'drop-commit', hash },
            'Dropped commit ' + shortHash(hash)
          )
      },
      {
        title: 'Merge Commit into Current Branch',
        onClick: () => void this.runOp({ action: 'merge', ref: hash }, 'Merged ' + shortHash(hash))
      },
      {
        title: 'Rebase Current Branch onto Commit',
        onClick: () => void this.runOp({ action: 'rebase', ref: hash }, 'Rebased')
      },
      {
        title: 'Revert Commit',
        onClick: () => void this.runOp({ action: 'revert', hash }, 'Reverted ' + shortHash(hash))
      },
      { title: 'Reset Branch to This Commit…', onClick: () => void this.promptResetBranch(hash) },
      null,
      { title: 'Create Branch at Commit…', onClick: () => void this.promptCreateBranch(hash) },
      { title: 'Add Tag at Commit…', onClick: () => void this.promptAddTag(hash) },
      { title: 'Create Archive…', onClick: archive },
      null,
      { title: 'Copy Commit Hash', onClick: () => void this.copyText(hash, 'Commit hash copied') },
      { title: 'Copy Commit Message', onClick: () => void this.copyText(commit.subject, 'Commit message copied') },
      null,
      {
        title: 'Compare with Selected Commit',
        disabled: !this.selected || this.selected === hash || this.selected === 'uncommitted',
        onClick: () => {
          if (this.selected && this.selected !== hash) this.startCompare(this.selected, hash)
        }
      },
      {
        title: 'Compare with Uncommitted Changes',
        disabled: !this.data || !this.data.uncommitted || this.data.uncommitted.count === 0,
        onClick: () => {
          if (this.data && this.data.uncommitted && this.data.uncommitted.count > 0) this.startCompare(hash, 'uncommitted')
        }
      },
      {
        title: 'Unselect',
        disabled: !this.selected && !this.compare && !this.detail,
        onClick: () => {
          this.selected = null
          this.compare = null
          this.closeDetailSilently()
          this.renderTable()
        }
      },
      null,
      { title: 'Open Source Control View', onClick: () => this.openSourceControlView() }
    ]
    this.showContextMenu(event, items, sourceElem || null)
  }

  private openRefMenu(ref: GitRef, commit: DisplayCommit, event: MouseEvent, sourceElem?: HTMLElement | null): void {
    const items: ContextMenuElement[] = []
    const hash = commit.target === 'uncommitted' ? this.getHeadHash() || '' : commit.target
    if (ref.type === 'tag') {
      items.push(
        { title: 'View Tag Details', onClick: () => void this.showTagDetail(ref.name) },
        { title: 'Push Tag…', onClick: () => void this.promptPushTag(ref.name) },
        {
          title: 'Delete Tag',
          danger: true,
          onClick: () =>
            void this.confirmThen(
              'Delete Tag',
              'Delete tag ' + escapeHtml(ref.name) + '?',
              'Delete Tag',
              { action: 'delete-tag', name: ref.name },
              'Deleted tag ' + ref.name
            )
        },
        null,
        { title: 'Copy Tag Name', onClick: () => void this.copyText(ref.name, 'Tag name copied') },
        { title: 'Add Tag at Commit…', onClick: () => void this.promptAddTag(hash) },
        { title: 'Create Archive…', onClick: () => void this.promptArchive(hash) },
        null,
        { title: 'Open Source Control View', onClick: () => this.openSourceControlView() }
      )
    } else if (ref.type === 'stash') {
      items.push(
        { title: 'Apply Stash', onClick: () => void this.runOp({ action: 'stash-apply', ref: ref.name }) },
        { title: 'Pop Stash', onClick: () => void this.runOp({ action: 'stash-pop', ref: ref.name }) },
        { title: 'Create Branch From Stash…', onClick: () => void this.promptStashBranch(ref.name) },
        {
          title: 'Drop Stash',
          danger: true,
          onClick: () =>
            void this.confirmThen(
              'Drop Stash',
              'Drop ' + escapeHtml(ref.name) + '? This cannot be undone.',
              'Drop Stash',
              { action: 'stash-drop', ref: ref.name },
              'Dropped ' + ref.name
            )
        },
        null,
        { title: 'Copy Stash Name', onClick: () => void this.copyText(ref.name, 'Stash name copied') },
        null,
        { title: 'Open Source Control View', onClick: () => this.openSourceControlView() }
      )
    } else {
      const isRemoteRef = ref.type === 'remote'
      const isLocalBranch = (ref.type === 'branch' || ref.type === 'head') && ref.name !== 'HEAD'
      const currentBranch = this.data ? this.data.branch : null
      items.push(
        { title: 'Checkout Branch', onClick: () => void this.checkoutRef(ref, commit) },
        { title: 'Create Branch…', onClick: () => void this.promptCreateBranch(hash) },
        null,
        {
          title: 'Delete Branch',
          danger: true,
          disabled: !isLocalBranch || ref.name === currentBranch || ref.name === 'HEAD',
          onClick: () =>
            void this.confirmThen(
              'Delete Branch',
              'Delete branch ' + escapeHtml(ref.name) + '?',
              'Delete Branch',
              { action: 'delete-branch', name: ref.name },
              'Deleted branch ' + ref.name
            )
        },
        { title: 'Fetch', onClick: () => void this.runOp({ action: 'fetch' }, 'Fetched') },
        { title: 'Merge into Current Branch', onClick: () => void this.runOp({ action: 'merge', ref: ref.name }, 'Merged ' + ref.name) },
        { title: 'Pull', onClick: () => void this.runOp({ action: 'pull' }, 'Pulled') },
        {
          title: 'Push',
          disabled: isRemoteRef,
          onClick: () =>
            void this.runOp({ action: 'push', ...(isLocalBranch ? { branch: ref.name } : {}) }, 'Pushed')
        },
        { title: 'Rebase Current Branch onto ' + ref.name, onClick: () => void this.runOp({ action: 'rebase', ref: ref.name }, 'Rebased onto ' + ref.name) },
        null,
        {
          title: 'Rename Branch…',
          disabled: !isLocalBranch,
          onClick: () => void this.promptRenameBranch(ref.name)
        },
        { title: 'Reset Branch to Commit…', onClick: () => void this.promptResetBranch(hash) },
        { title: 'Create Archive…', onClick: () => void this.promptArchive(hash) },
        null,
        { title: 'Copy Branch Name', onClick: () => void this.copyText(ref.name, 'Branch name copied') },
        null,
        { title: 'Open Source Control View', onClick: () => this.openSourceControlView() }
      )
    }
    this.showContextMenu(event, items, sourceElem || null)
  }

  private openUncommittedMenu(event: MouseEvent, sourceElem?: HTMLElement | null): void {
    const headHash = this.getHeadHash()
    this.showContextMenu(
      event,
      [
        {
          title: 'Compare with HEAD',
          disabled: !headHash,
          onClick: () => {
            if (!headHash) return
            this.selected = 'uncommitted'
            this.compare = null
            this.detailTargetKeyValue = 'uncommitted'
            this.renderTable()
            void this.openUncommittedDetail()
          }
        },
        {
          title: 'Compare with Selected Commit',
          disabled: !this.selected || this.selected === 'uncommitted',
          onClick: () => {
            if (this.selected && this.selected !== 'uncommitted') this.startCompare(this.selected, 'uncommitted')
          }
        },
        null,
        { title: 'Stash Changes…', onClick: () => void this.promptStash() },
        {
          title: 'Stash Staged Changes',
          onClick: () => void this.runOp({ action: 'stash', stagedOnly: true, message: 'Staged changes' }, 'Stashed staged changes')
        },
        {
          title: 'Clean Untracked Files',
          danger: true,
          onClick: () =>
            void this.confirmThen(
              'Clean Untracked Files',
              'Remove all untracked files? This cannot be undone.',
              'Clean',
              { action: 'clean' },
              'Removed untracked files'
            )
        },
        {
          title: 'Reset Hard (Discard All Changes)',
          danger: true,
          onClick: () =>
            void this.confirmThen(
              'Reset Hard',
              'Discard all staged and unstaged changes? This cannot be undone.',
              'Reset Hard',
              { action: 'reset-hard' },
              'Reset working tree'
            )
        },
        null,
        {
          title: 'Unselect',
          disabled: !this.selected && !this.compare && !this.detail,
          onClick: () => {
            this.selected = null
            this.compare = null
            this.closeDetailSilently()
            this.renderTable()
          }
        },
        null,
        { title: 'Open Source Control View', onClick: () => this.openSourceControlView() }
      ],
      sourceElem || null
    )
  }

  private openColumnsMenu(event: MouseEvent): void {
    const items: ContextMenuElement[] = [{ title: 'Columns', header: true }]
    for (const col of DEFAULT_COLUMNS) {
      if (!col.hideable) continue
      items.push({
        title: (this.columnState.hidden[col.key] ? 'Show ' : 'Hide ') + col.label + ' Column',
        onClick: () => {
          this.columnState.hidden[col.key] = !this.columnState.hidden[col.key]
          void this.saveColumns()
          this.renderTable()
        }
      })
    }
    items.push(null)
    items.push({
      title: 'Reset Columns',
      onClick: () => {
        this.columnState = defaultColumnState()
        void this.saveColumns()
        this.renderTable()
      }
    })
    items.push(null)
    items.push({ title: 'Open Source Control View', onClick: () => this.openSourceControlView() })
    this.showContextMenu(event, items, null)
  }

  private openSourceControlView(): void {
    void this.adapter.openSourceControl().then((result) => {
      if (!result.ok) {
        this.toast('Cannot open Source Control view: ' + (result.reason || 'unavailable'), true, true)
      }
    })
  }

  /* ------------------------------------------------------------------ */
  /* Dialogs (mhutchie v1.4.6 #dialog DOM + validation)                  */
  /* ------------------------------------------------------------------ */

  private clearDialogDom(): void {
    const dialog = this.doc.getElementById('dialog')
    const backing = this.doc.getElementById('dialogBacking')
    if (backing) backing.className = ''
    if (dialog) {
      dialog.className = ''
      dialog.innerHTML = ''
    }
    if (this.dialogSource) {
      this.dialogSource.classList.remove('dialogActive')
      this.dialogSource = null
    }
  }

  private resolveDialog(result: 'action' | 'dismiss'): void {
    const pending = this.pendingDialog
    this.pendingDialog = null
    this.clearDialogDom()
    if (pending) pending.resolve(result)
  }

  private beginDialog(
    html: string,
    actionName: string | null,
    dismissName: string,
    sourceElem: HTMLElement | null = null,
    wireDefaultAction = true
  ): { dialog: HTMLElement; actionBtn: HTMLElement | null; dismissBtn: HTMLElement; done: Promise<'action' | 'dismiss'> } {
    if (this.pendingDialog) this.resolveDialog('dismiss')
    this.clearDialogDom()
    const dialog = this.byId('dialog')
    const backing = this.byId('dialogBacking')
    backing.className = 'active'
    dialog.className = 'active'
    dialog.innerHTML =
      html +
      '<br>' +
      (actionName !== null ? '<div id="dialogAction" class="roundedBtn">' + actionName + '</div>' : '') +
      '<div id="dialogDismiss" class="roundedBtn">' + dismissName + '</div>'
    const actionBtn = dialog.querySelector('#dialogAction') as HTMLElement | null
    const dismissBtn = dialog.querySelector('#dialogDismiss') as HTMLElement
    let resolveFn!: (result: 'action' | 'dismiss') => void
    const done = new Promise<'action' | 'dismiss'>((resolve) => {
      resolveFn = resolve
    })
    this.pendingDialog = { resolve: resolveFn }
    this.dialogSource = sourceElem
    if (sourceElem) sourceElem.classList.add('dialogActive')
    dismissBtn.addEventListener('click', () => this.resolveDialog('dismiss'))
    if (wireDefaultAction && actionBtn) {
      actionBtn.addEventListener('click', () => this.resolveDialog('action'))
    }
    return { dialog, actionBtn, dismissBtn, done }
  }

  private hideDialog(): void {
    this.resolveDialog('dismiss')
  }

  private dismissDialogOrHide(): void {
    if (this.pendingDialog) this.resolveDialog('dismiss')
    else this.clearDialogDom()
  }

  private showDialog(
    html: string,
    actionName: string | null,
    dismissName: string,
    actioned: (() => void) | null,
    sourceElem: HTMLElement | null
  ): void {
    const { actionBtn } = this.beginDialog(html, actionName, dismissName, sourceElem, false)
    if (actionBtn) {
      actionBtn.addEventListener('click', () => {
        if (actioned) actioned()
        this.resolveDialog('action')
      })
    }
  }

  private showConfirmationDialog(messageHtml: string, confirmed: () => void, sourceElem: HTMLElement | null): void {
    this.showDialog(
      messageHtml,
      'Yes',
      'No',
      () => {
        confirmed()
      },
      sourceElem
    )
  }

  private showRefInputDialog(
    messageHtml: string,
    defaultValue: string,
    actionName: string,
    actioned: (value: string) => void,
    sourceElem: HTMLElement | null
  ): void {
    void this.showFormDialogAsync(messageHtml, [{ type: 'text-ref', name: '', default: defaultValue }], actionName, sourceElem).then(
      (values) => {
        if (values) actioned(values[0])
      }
    )
  }

  private async showFormDialogAsync(
    messageHtml: string,
    inputs: {
      type: 'text' | 'text-ref' | 'select' | 'checkbox'
      name: string
      default?: string
      placeholder?: string | null
      options?: { name: string; value: string }[]
      value?: boolean
    }[],
    actionName: string,
    sourceElem: HTMLElement | null = null
  ): Promise<string[] | null> {
    const multiElementForm = inputs.length > 1
    let textRefInput = -1
    let html = messageHtml + '<br><table class="dialogForm ' + (multiElementForm ? 'multi' : 'single') + '">'
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i]
      html += '<tr>' + (multiElementForm ? '<td>' + input.name + '</td>' : '') + '<td>'
      if (input.type === 'select') {
        html += '<select id="dialogInput' + i + '">'
        for (const option of input.options || []) {
          html +=
            '<option value="' +
            escapeHtml(option.value) +
            '"' +
            (option.value === input.default ? ' selected' : '') +
            '>' +
            escapeHtml(option.name) +
            '</option>'
        }
        html += '</select>'
      } else if (input.type === 'checkbox') {
        html +=
          '<span class="dialogFormCheckbox"><label><input id="dialogInput' +
          i +
          '" type="checkbox"' +
          (input.value ? ' checked' : '') +
          '/>' +
          (multiElementForm ? '' : escapeHtml(input.name)) +
          '</label></span>'
      } else {
        html +=
          '<input id="dialogInput' +
          i +
          '" type="text" value="' +
          escapeHtml(input.default || '') +
          '"' +
          (input.type === 'text' && input.placeholder !== null && input.placeholder !== undefined
            ? ' placeholder="' + escapeHtml(input.placeholder) + '"'
            : '') +
          '/>'
        if (input.type === 'text-ref') textRefInput = i
      }
      html += '</td></tr>'
    }
    html += '</table>'
    const { dialog, actionBtn, done } = this.beginDialog(html, actionName, 'Cancel', sourceElem, false)
    const collect = (): string[] => {
      const values: string[] = []
      for (let i = 0; i < inputs.length; i++) {
        const input = inputs[i]
        const elem = this.doc.getElementById('dialogInput' + i) as HTMLInputElement | HTMLSelectElement | null
        if (!elem) {
          values.push('')
          continue
        }
        if (input.type === 'select') values.push((elem as HTMLSelectElement).value)
        else if (input.type === 'checkbox') values.push((elem as HTMLInputElement).checked ? 'checked' : 'unchecked')
        else values.push((elem as HTMLInputElement).value)
      }
      return values
    }
    if (actionBtn) {
      actionBtn.addEventListener('click', () => {
        if (dialog.className === 'active noInput' || dialog.className === 'active inputInvalid') return
        const values = collect()
        formValues = values
        this.resolveDialog('action')
      })
    }
    let formValues: string[] | null = null
    if (textRefInput > -1) {
      const dialogInput = this.doc.getElementById('dialogInput' + textRefInput) as HTMLInputElement | null
      if (dialogInput && actionBtn) {
        if (dialogInput.value === '') dialog.className = 'active noInput'
        dialogInput.focus()
        const validate = (): void => {
          const noInput = dialogInput.value === ''
          const invalidInput = dialogInput.value.length > 0 && !validateRefName(dialogInput.value)
          const newClassName = 'active' + (noInput ? ' noInput' : invalidInput ? ' inputInvalid' : '')
          if (dialog.className !== newClassName) {
            dialog.className = newClassName
            actionBtn.title = invalidInput ? 'Unable to ' + actionName + ', one or more invalid characters entered.' : ''
          }
        }
        dialogInput.addEventListener('keyup', validate)
        dialogInput.addEventListener('input', validate)
        dialogInput.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            actionBtn.click()
          }
        })
      }
    }
    const result = await done
    const finalValues = result === 'action' ? formValues || collect() : null
    return finalValues
  }

  private showErrorDialog(message: string, reason: string | null, sourceElem: HTMLElement | null = null): void {
    this.showDialog(
      GIT_GRAPH_ICONS.alert +
        'Error: ' +
        escapeHtml(message) +
        (reason !== null ? '<br><span class="errorReason">' + escapeHtml(reason).split('\n').join('<br>') + '</span>' : ''),
      null,
      'Dismiss',
      null,
      sourceElem
    )
  }

  private showActionRunningDialog(command: string): void {
    this.showDialog('<span id="actionRunning">' + GIT_GRAPH_ICONS.loading + escapeHtml(command) + ' ...</span>', null, 'Dismiss', null, null)
  }

  private async confirmDialog(title: string, message: string, confirmLabel = 'Yes'): Promise<boolean> {
    const html = '<b>' + escapeHtml(title) + '</b><br>' + message
    const { done } = this.beginDialog(html, escapeHtml(confirmLabel), 'Cancel', null, true)
    return (await done) === 'action'
  }

  private openInfoModal(title: string, lines: (string | Node)[]): void {
    this.showModal({
      title,
      small: true,
      render: (body) => {
        for (const line of lines) {
          if (typeof line === 'string') body.appendChild(this.el('div', 'modal-message', line))
          else body.appendChild(line)
        }
      },
      buttons: [{ label: 'Close', onClick: (close) => close() }]
    })
  }

  private showModal(options: {
    title: string
    small?: boolean
    render: (body: HTMLElement, close: (value?: unknown) => void) => void
    buttons?: { label: string; kind?: string; onClick?: (close: (value?: unknown) => void) => void }[]
    onClose?: (value?: unknown) => void
  }): (value?: unknown) => void {
    const root = this.byId('modalRoot')
    const backdrop = this.el('div', 'modal-backdrop')
    const modal = this.el('div', 'modal' + (options.small ? ' small' : ''))
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-label', options.title)
    modal.appendChild(this.el('div', 'modal-title', options.title))
    const body = this.el('div', 'modal-body')
    modal.appendChild(body)
    const actions = this.el('div', 'modal-actions')
    modal.appendChild(actions)
    backdrop.appendChild(modal)
    root.appendChild(backdrop)
    let done = false
    const close = (value?: unknown): void => {
      if (done) return
      done = true
      if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop)
      const idx = this.modals.findIndex((entry) => entry.backdrop === backdrop)
      if (idx !== -1) this.modals.splice(idx, 1)
      if (options.onClose) options.onClose(value)
    }
    const entry = { backdrop, cancel: () => close(undefined) }
    this.modals.push(entry)
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) close(undefined)
    })
    for (const btnDef of options.buttons || []) {
      const btn = this.el('button', 'dialog-btn' + (btnDef.kind ? ' ' + btnDef.kind : ''), btnDef.label)
      btn.type = 'button'
      btn.addEventListener('click', () => {
        if (btnDef.onClick) btnDef.onClick(close)
        else close()
      })
      actions.appendChild(btn)
    }
    try {
      options.render(body, close)
    } catch (error) {
      body.appendChild(this.el('div', 'dialog-error', errorMessage(error)))
    }
    return close
  }

  private closeModal(): void {
    const top = this.modals[this.modals.length - 1]
    if (top) top.cancel()
  }

  /* ------------------------------------------------------------------ */
  /* Git operations                                                      */
  /* ------------------------------------------------------------------ */

  private async runOp(input: GitOpAction, successText?: string): Promise<boolean> {
    if (!this.activeRepo) return false
    try {
      const result = await this.adapter.gitOp(this.activeRepo, input)
      if (result && result.ok) {
        this.toast(successText || input.action + ' done')
        await this.reloadWithDetail()
        return true
      }
      this.toast((result && result.reason) || input.action + ' failed', true, true)
      return false
    } catch (error) {
      this.toast(errorMessage(error), true, true)
      return false
    }
  }

  private async confirmThen(
    title: string,
    message: string,
    confirmLabel: string,
    input: GitOpAction,
    successText?: string
  ): Promise<void> {
    const ok = await this.confirmDialog(title, message, confirmLabel)
    if (!ok) return
    await this.runOp(input, successText)
  }

  private async promptCreateBranch(atHash: string): Promise<void> {
    const values = await this.showFormDialogAsync(
      'Enter the name of the branch you would like to create from commit <b><i>' + shortHash(atHash) + '</i></b>:',
      [{ type: 'text-ref', name: '', default: '' }],
      'Create Branch'
    )
    if (!values || !values[0] || !values[0].trim()) return
    const name = values[0].trim()
    if (!validateRefName(name)) return
    await this.runOp({ action: 'create-branch', name, at: atHash }, 'Created branch ' + name)
  }

  private async promptAddTag(atHash: string): Promise<void> {
    const values = await this.showFormDialogAsync(
      'Add tag to commit <b><i>' + shortHash(atHash) + '</i></b>:',
      [
        { type: 'text-ref', name: 'Name: ', default: '' },
        {
          type: 'select',
          name: 'Type: ',
          default: 'annotated',
          options: [
            { name: 'Annotated', value: 'annotated' },
            { name: 'Lightweight', value: 'lightweight' }
          ]
        },
        { type: 'text', name: 'Message: ', default: '', placeholder: 'Optional' }
      ],
      'Add Tag'
    )
    if (!values || !values[0] || !values[0].trim()) return
    const name = values[0].trim()
    if (!validateRefName(name)) return
    const lightweight = values[1] === 'lightweight'
    await this.runOp(
      {
        action: 'add-tag',
        name,
        at: atHash,
        ...(lightweight ? {} : { message: values[2] || '' })
      },
      'Added tag ' + name
    )
  }

  private async promptRenameBranch(oldName: string): Promise<void> {
    const values = await this.showFormDialogAsync(
      'Enter the new name for branch <b><i>' + escapeHtml(oldName) + '</i></b>:',
      [{ type: 'text-ref', name: '', default: oldName }],
      'Rename Branch'
    )
    if (!values || !values[0] || !values[0].trim() || values[0].trim() === oldName) return
    const name = values[0].trim()
    if (!validateRefName(name)) return
    await this.runOp({ action: 'rename-branch', oldName, newName: name }, 'Renamed branch')
  }

  private async promptResetBranch(to: string): Promise<void> {
    const current = this.data && this.data.branch ? this.data.branch : ''
    const values = await this.showFormDialogAsync(
      'Reset branch to commit <b><i>' + shortHash(to) + '</i></b>:',
      [{ type: 'text-ref', name: '', default: current }],
      'Reset Branch'
    )
    if (!values || !values[0] || !values[0].trim()) return
    const branch = values[0].trim()
    if (!validateRefName(branch)) return
    await this.runOp({ action: 'reset-branch', branch, to }, 'Reset ' + branch + ' to ' + shortHash(to))
  }

  private async promptPushTag(name: string): Promise<void> {
    const values = await this.showFormDialogAsync(
      'Push tag <b><i>' + escapeHtml(name) + '</i></b> to remote:',
      [{ type: 'text', name: '', default: 'origin', placeholder: 'Remote' }],
      'Push Tag'
    )
    if (!values) return
    const remote = (values[0] || '').trim()
    if (!remote) return
    await this.runOp({ action: 'push-tag', name, remote }, 'Pushed tag ' + name)
  }

  private async promptStash(): Promise<void> {
    const branch = this.data && this.data.branch ? this.data.branch : 'HEAD'
    const values = await this.showFormDialogAsync(
      'Stash uncommitted changes on <b><i>' + escapeHtml(branch) + '</i></b>:',
      [
        { type: 'text', name: '', default: '', placeholder: 'Stash message (optional)' },
        { type: 'checkbox', name: 'Include untracked files', value: true }
      ],
      'Stash Changes'
    )
    if (!values) return
    const message = (values[0] || '').trim()
    await this.runOp(
      { action: 'stash', ...(message ? { message } : {}), includeUntracked: values[1] === 'checked' },
      'Stashed changes'
    )
  }

  private async promptStashBranch(ref: string): Promise<void> {
    const values = await this.showFormDialogAsync(
      'Create a branch from <b><i>' + escapeHtml(ref) + '</i></b>:',
      [{ type: 'text-ref', name: '', default: '' }],
      'Create Branch'
    )
    if (!values || !values[0] || !values[0].trim()) return
    const name = values[0].trim()
    if (!validateRefName(name)) return
    await this.runOp({ action: 'stash-branch', ref, name }, 'Created branch ' + name)
  }

  private async promptArchive(ref: string): Promise<void> {
    this.draftArchiveRef = ref
    const values = await this.showFormDialogAsync(
      'Create archive for <b><i>' + shortHash(ref) + '</i></b>:',
      [
        {
          type: 'select',
          name: 'Format: ',
          default: 'zip',
          options: [
            { name: 'zip', value: 'zip' },
            { name: 'tar', value: 'tar' }
          ]
        }
      ],
      'Create Archive'
    )
    if (!values) return
    if (!this.activeRepo) return
    const format = values[0] === 'tar' ? 'tar' : 'zip'
    const input: GitArchiveInput = {
      path: this.repoPath(),
      workspaceId: this.activeRepo.workspaceId,
      hostId: this.hostId(),
      repoKey: this.activeRepo.repoKey,
      repoName: this.activeRepo.repoName,
      ref,
      format
    }
    const result = await this.adapter.createArchive(input)
    if (result && result.ok) {
      const size = typeof result.bytes === 'number' ? ' (' + result.bytes + ' bytes)' : ''
      this.toast('Created archive' + (result.path ? ': ' + result.path : '') + size)
    } else if (result && result.code === 'cancelled') {
      this.toast('Archive save cancelled')
    } else {
      this.showErrorDialog(
        'Unable to Create Archive',
        (result && result.reason) || 'Worker handler graph.archive is unavailable',
        null
      )
    }
  }

  private async checkoutRef(ref: GitRef, commit: DisplayCommit): Promise<void> {
    const currentBranch = this.data ? this.data.branch : null
    if (ref.type === 'remote') {
      const parts = ref.name.split('/')
      const suggested = parts[parts.length - 1] || ref.name
      const values = await this.showFormDialogAsync(
        'Enter the name of the new branch you would like to create when checking out <b><i>' +
          escapeHtml(ref.name) +
          '</i></b>:',
        [{ type: 'text-ref', name: '', default: suggested }],
        'Checkout Branch'
      )
      if (!values || !values[0] || !values[0].trim()) return
      const name = values[0].trim()
      if (!validateRefName(name)) return
      await this.runOp({ action: 'create-branch', name, at: ref.name, checkout: true }, 'Checked out ' + name)
      return
    }
    if (ref.type === 'tag' || ref.type === 'stash') return
    if (currentBranch && ref.name === currentBranch) return
    if (!commit.isUncommitted || commit.target === 'uncommitted') {
      await this.runOp({ action: 'checkout-branch', branch: ref.name }, 'Checked out ' + ref.name)
    }
  }

  private async showTagDetail(name: string): Promise<void> {
    if (!this.activeRepo) return
    try {
      const detail: TagDetail = await this.adapter.getTagDetail(this.activeRepo, name)
      const lines = [
        'Tag: ' + detail.name,
        'Target: ' + detail.target,
        'Tagger: ' + (detail.tagger || '(lightweight tag)'),
        detail.date ? 'Date: ' + formatFullCommitDate(detail.date) : '',
        detail.message || '(no tag message)'
      ].filter(Boolean)
      this.openInfoModal('Tag Details', lines)
    } catch (error) {
      this.toast(errorMessage(error), true, true)
    }
  }

  /* ------------------------------------------------------------------ */
  /* Settings / remotes / user details / remote mapping                 */
  /* ------------------------------------------------------------------ */

  private async reloadRemotes(): Promise<void> {
    if (!this.activeRepo) {
      this.remotes = []
      return
    }
    try {
      this.remotes = await this.adapter.getRemotes(this.activeRepo)
    } catch (error) {
      this.remotes = []
      this.toast(errorMessage(error), true, true)
    }
  }

  private async reloadRemoteConfig(): Promise<void> {
    try {
      this.remoteConfigSnapshot = await this.adapter.getRemoteConfig()
    } catch (error) {
      this.remoteConfigSnapshot = {
        mode: 'helper',
        hosts: [],
        saved: false,
        error: errorMessage(error)
      }
    }
  }

  private async loadUserDetails(force: boolean): Promise<void> {
    const state = this.settingsModal.userDetails
    if (!this.activeRepo || state.loading || (state.loaded && !force)) return
    state.loading = true
    state.error = ''
    try {
      const result = await this.adapter.userDetails(this.activeRepo, {
        path: this.repoPath(),
        workspaceId: this.activeRepo.workspaceId,
        hostId: this.hostId(),
        scope: state.scope || 'local'
      })
      if (result && result.ok) {
        state.userName = result.userName || ''
        state.userEmail = result.userEmail || ''
        if (result.scope === 'global' || result.scope === 'local') state.scope = result.scope
        state.error = ''
      } else {
        state.error = (result && result.reason) || 'Unable to read Git user details'
      }
      state.loaded = true
    } catch (error) {
      state.error = errorMessage(error)
      state.loaded = true
    } finally {
      state.loading = false
    }
  }

  private async saveUserDetails(userName: string, userEmail: string, scope: 'local' | 'global'): Promise<void> {
    const state = this.settingsModal.userDetails
    if (!this.activeRepo) return
    state.saving = true
    state.error = ''
    state.status = ''
    try {
      const result = await this.adapter.userDetails(this.activeRepo, {
        path: this.repoPath(),
        workspaceId: this.activeRepo.workspaceId,
        hostId: this.hostId(),
        scope,
        userName,
        userEmail,
        save: true
      })
      if (result && result.ok) {
        state.scope = scope
        state.userName = result.userName !== undefined ? result.userName : userName
        state.userEmail = result.userEmail !== undefined ? result.userEmail : userEmail
        state.status = 'Saved Git user details (' + scope + ')'
      } else {
        state.error = (result && result.reason) || 'Unable to save Git user details'
      }
    } catch (error) {
      state.error = errorMessage(error)
    } finally {
      state.saving = false
    }
  }

  private renderUserDetailsTab(body: HTMLElement, rebuild: () => void): void {
    const state = this.settingsModal.userDetails
    const section = this.el('div', 'settings-section user-details-form')
    section.appendChild(this.el('h3', '', 'User Details'))
    section.appendChild(
      this.el(
        'div',
        'field-hint',
        'View or edit git user.name and user.email used by commits. Choose repository-local or global Git config.'
      )
    )
    if (!state.loaded && !state.loading) {
      void this.loadUserDetails(true).then(rebuild)
      section.appendChild(this.el('div', 'field-hint', 'Loading Git user details…'))
    }
    const nameLabel = this.el('label', 'field-label')
    nameLabel.appendChild(this.el('span', '', 'User Name'))
    const nameInput = this.el('input', 'field-input user-name-input')
    nameInput.type = 'text'
    nameInput.placeholder = 'Git user.name'
    nameInput.value = state.userName
    nameInput.setAttribute('aria-label', 'Git user name')
    nameLabel.appendChild(nameInput)
    section.appendChild(nameLabel)

    const emailLabel = this.el('label', 'field-label')
    emailLabel.appendChild(this.el('span', '', 'User Email'))
    const emailInput = this.el('input', 'field-input user-email-input')
    emailInput.type = 'email'
    emailInput.placeholder = 'Git user.email'
    emailInput.value = state.userEmail
    emailInput.setAttribute('aria-label', 'Git user email')
    emailLabel.appendChild(emailInput)
    section.appendChild(emailLabel)

    const scopeLabel = this.el('label', 'field-label')
    scopeLabel.appendChild(this.el('span', '', 'Config Scope'))
    const scopeSelect = this.el('select', 'field-input user-scope-select')
    scopeSelect.setAttribute('aria-label', 'Git config scope')
    for (const [value, label] of [
      ['local', 'Repository (git config --local)'],
      ['global', 'Global (git config --global)']
    ]) {
      const option = this.el('option', '', label)
      option.value = value
      scopeSelect.appendChild(option)
    }
    scopeSelect.value = state.scope === 'global' ? 'global' : 'local'
    scopeSelect.addEventListener('change', () => {
      state.scope = scopeSelect.value === 'global' ? 'global' : 'local'
      state.loaded = false
      state.error = ''
      state.status = ''
      void this.loadUserDetails(true).then(rebuild)
    })
    scopeLabel.appendChild(scopeSelect)
    section.appendChild(scopeLabel)

    const actions = this.el('div', 'user-details-actions')
    const saveBtn = this.el('button', 'small-btn user-details-save', 'Save User Details')
    saveBtn.type = 'button'
    saveBtn.disabled = state.saving
    saveBtn.addEventListener('click', () => {
      void this.saveUserDetails(
        nameInput.value.trim(),
        emailInput.value.trim(),
        scopeSelect.value === 'global' ? 'global' : 'local'
      ).then(rebuild)
    })
    actions.appendChild(saveBtn)
    const reloadBtn = this.el('button', 'small-btn user-details-reload', 'Reload')
    reloadBtn.type = 'button'
    reloadBtn.addEventListener('click', () => {
      state.loaded = false
      state.error = ''
      state.status = ''
      void this.loadUserDetails(true).then(rebuild)
    })
    actions.appendChild(reloadBtn)
    section.appendChild(actions)
    if (state.error) {
      const err = this.el('div', 'dialog-error', state.error)
      err.setAttribute('role', 'alert')
      section.appendChild(err)
    }
    if (state.status) section.appendChild(this.el('div', 'dialog-status', state.status))
    body.appendChild(section)
  }

  private openSettingsModal(): void {
    this.settingsModal.activeTab = 'general'
    this.settingsModal.body = null
    this.settingsModal.close = null
    this.settingsModal.rebuild = null
    this.settingsModal.userDetails = {
      loaded: false,
      loading: false,
      saving: false,
      userName: '',
      userEmail: '',
      scope: 'local',
      error: '',
      status: ''
    }
    this.showModal({
      title: 'Repository Settings',
      render: (body, close) => {
        this.settingsModal.body = body
        this.settingsModal.close = close
        const rebuild = (): void => {
          if (this.settingsModal.body) this.renderSettingsBody(this.settingsModal.body, close, rebuild)
        }
        this.settingsModal.rebuild = rebuild
        rebuild()
        void this.reloadRemotes().then(rebuild)
        void this.reloadRemoteConfig().then(rebuild)
        void this.loadPreviewConfig().then(rebuild)
      },
      buttons: [{ label: 'Close', onClick: (close) => close() }]
    })
  }

  private renderSettingsBody(body: HTMLElement, _close: (value?: unknown) => void, rebuild: () => void): void {
    body.textContent = ''
    const tabs = this.el('div', 'settings-tabs')
    for (const [key, label] of [
      ['general', 'General'],
      ['user-details', 'User Details']
    ] as const) {
      const tab = this.el('button', 'settings-tab' + (this.settingsModal.activeTab === key ? ' active' : ''), label)
      tab.type = 'button'
      tab.setAttribute('aria-pressed', String(this.settingsModal.activeTab === key))
      tab.addEventListener('click', () => {
        this.settingsModal.activeTab = key
        rebuild()
      })
      tabs.appendChild(tab)
    }
    body.appendChild(tabs)
    if (this.settingsModal.activeTab === 'user-details') {
      this.renderUserDetailsTab(body, rebuild)
      return
    }

    // General section (configuration previously in VSCode git-graph.* settings).
    const generalSection = this.el('div', 'settings-section')
    generalSection.appendChild(this.el('h3', '', 'General'))
    const grid = this.el('div', 'settings-grid')
    const makeSelect = (labelText: string, key: string, options: [string, string][], onChange?: () => void): HTMLElement => {
      const label = this.el('label', 'field-label')
      label.appendChild(this.el('span', '', labelText))
      const select = this.el('select', 'field-input general-' + key)
      select.setAttribute('aria-label', labelText)
      for (const [value, text] of options) {
        const option = this.el('option', '', text)
        option.value = value
        select.appendChild(option)
      }
      select.value = String((this.settings as unknown as Record<string, unknown>)[key])
      select.addEventListener('change', () => {
        ;(this.settings as unknown as Record<string, unknown>)[key] = select.value
        void this.saveSettings()
        if (onChange) onChange()
      })
      label.appendChild(select)
      return label
    }
    const makeNumber = (labelText: string, key: string, min: number, max: number): HTMLElement => {
      const label = this.el('label', 'field-label')
      label.appendChild(this.el('span', '', labelText))
      const input = this.el('input', 'field-input general-' + key)
      input.type = 'number'
      input.min = String(min)
      input.max = String(max)
      input.value = String((this.settings as unknown as Record<string, unknown>)[key])
      input.setAttribute('aria-label', labelText)
      input.addEventListener('change', () => {
        const value = Number(input.value)
        if (!Number.isFinite(value)) return
        ;(this.settings as unknown as Record<string, unknown>)[key] = Math.max(min, Math.min(max, Math.round(value)))
        input.value = String((this.settings as unknown as Record<string, unknown>)[key])
        void this.saveSettings()
      })
      label.appendChild(input)
      return label
    }
    grid.appendChild(
      makeSelect(
        'Date format',
        'dateFormat',
        [
          ['Date & Time', 'Date & Time (25 Dec 2026 16:31)'],
          ['Date Only', 'Date Only (25 Dec 2026)'],
          ['Relative', 'Relative (5 minutes ago)']
        ],
        () => this.renderTable()
      )
    )
    grid.appendChild(
      makeSelect(
        'Date type',
        'dateType',
        [
          ['Author Date', 'Author Date'],
          ['Commit Date', 'Commit Date']
        ],
        () => this.renderTable()
      )
    )
    grid.appendChild(
      makeSelect(
        'Graph style',
        'graphStyle',
        [
          ['rounded', 'Rounded'],
          ['angular', 'Angular']
        ],
        () => {
          this.applySettings()
          this.renderTable()
        }
      )
    )
    grid.appendChild(
      makeSelect('Tab icon colour theme', 'tabIconColourTheme', [
        ['colour', 'Colour'],
        ['grey', 'Grey']
      ])
    )
    grid.appendChild(makeNumber('Initial load commits', 'initialLoadCommits', 10, 5000))
    grid.appendChild(makeNumber('Load more commits', 'loadMoreCommits', 10, 5000))
    grid.appendChild(makeNumber('Max depth of repo search', 'maxDepthOfRepoSearch', 0, 10))
    generalSection.appendChild(grid)

    const addCheck = (labelText: string, key: keyof SettingsState, onChange?: () => void): void => {
      const label = this.el('label', 'field-check')
      const input = this.el('input')
      input.type = 'checkbox'
      input.className = 'general-' + key
      input.checked = Boolean(this.settings[key])
      input.addEventListener('change', () => {
        ;(this.settings as unknown as Record<string, unknown>)[key] = input.checked
        void this.saveSettings()
        if (onChange) onChange()
      })
      label.appendChild(input)
      label.appendChild(this.doc.createTextNode(labelText))
      generalSection.appendChild(label)
    }
    addCheck('Show uncommitted changes', 'showUncommittedChanges', () => this.renderTable())
    addCheck('Show current branch by default', 'showCurrentBranchByDefault')
    addCheck('Auto-center commit details view', 'autoCenterCommitDetailsView')
    addCheck('Fetch avatars (stored preference; no network requests in Orca)', 'fetchAvatars')
    addCheck('Show status bar item', 'showStatusBarItem')
    const addPreviewCheck = (labelText: string, key: keyof PreviewConfig): void => {
      const label = this.el('label', 'field-check preview-setting')
      const input = this.el('input')
      input.type = 'checkbox'
      input.className = 'preview-' + key
      input.checked = Boolean(this.previewConfig[key])
      input.setAttribute('aria-label', labelText)
      input.addEventListener('change', () => {
        void this.savePreviewToggle(key, input.checked)
      })
      label.appendChild(input)
      label.appendChild(this.doc.createTextNode(labelText))
      generalSection.appendChild(label)
    }
    addPreviewCheck('Reuse one preview Diff tab', 'reuseDiffTab')
    addPreviewCheck('Reuse one preview Git Graph tab', 'reuseGraphTab')
    generalSection.appendChild(
      this.el(
        'div',
        'field-hint preview-settings-hint',
        'Applies immediately to subsequent diff and View Git Graph opens; stored in Orca plugin settings.'
      )
    )
    body.appendChild(generalSection)

    // Remotes
    const remoteSection = this.el('div', 'settings-section')
    remoteSection.appendChild(this.el('h3', '', 'Remotes'))
    if (!this.remotes.length) remoteSection.appendChild(this.el('div', 'field-hint', 'No remotes configured.'))
    for (const remote of this.remotes) {
      const row = this.el('div', 'remote-row')
      row.appendChild(this.el('span', 'remote-name', remote.name))
      row.appendChild(this.el('span', 'remote-url', remote.url))
      const fetchBtn = this.el('button', 'small-btn', 'Fetch')
      fetchBtn.type = 'button'
      fetchBtn.addEventListener('click', () => void this.runOp({ action: 'fetch', remote: remote.name }, 'Fetched ' + remote.name))
      const pruneBtn = this.el('button', 'small-btn', 'Prune')
      pruneBtn.type = 'button'
      pruneBtn.addEventListener('click', () => void this.runOp({ action: 'prune-remote', name: remote.name }, 'Pruned ' + remote.name))
      const editBtn = this.el('button', 'small-btn', 'Edit')
      editBtn.type = 'button'
      editBtn.addEventListener('click', () => {
        void (async () => {
          const values = await this.showFormDialogAsync(
            'Edit remote <b><i>' + escapeHtml(remote.name) + '</i></b> URL:',
            [{ type: 'text', name: '', default: remote.url, placeholder: 'Remote URL' }],
            'Save'
          )
          if (!values || !values[0] || !values[0].trim()) return
          if (await this.runOp({ action: 'set-remote-url', name: remote.name, url: values[0].trim() }, 'Updated remote ' + remote.name)) {
            await this.reloadRemotes()
            rebuild()
          }
        })()
      })
      const renameBtn = this.el('button', 'small-btn', 'Rename')
      renameBtn.type = 'button'
      renameBtn.addEventListener('click', () => {
        void (async () => {
          const values = await this.showFormDialogAsync(
            'Rename remote <b><i>' + escapeHtml(remote.name) + '</i></b>:',
            [{ type: 'text', name: '', default: remote.name, placeholder: 'New remote name' }],
            'Rename'
          )
          if (!values || !values[0] || !values[0].trim() || values[0].trim() === remote.name) return
          if (await this.runOp({ action: 'rename-remote', oldName: remote.name, newName: values[0].trim() }, 'Renamed remote')) {
            await this.reloadRemotes()
            rebuild()
          }
        })()
      })
      const removeBtn = this.el('button', 'small-btn danger', 'Remove')
      removeBtn.type = 'button'
      removeBtn.addEventListener('click', () => {
        void (async () => {
          const ok = await this.confirmDialog('Remove Remote', 'Remove remote ' + escapeHtml(remote.name) + '?', 'Remove Remote')
          if (!ok) return
          if (await this.runOp({ action: 'remove-remote', name: remote.name }, 'Removed remote ' + remote.name)) {
            await this.reloadRemotes()
            rebuild()
          }
        })()
      })
      row.appendChild(renameBtn)
      row.appendChild(fetchBtn)
      row.appendChild(pruneBtn)
      row.appendChild(editBtn)
      row.appendChild(removeBtn)
      remoteSection.appendChild(row)
    }
    const remoteForm = this.el('div', 'remote-form')
    const remoteNameInput = this.el('input', 'field-input')
    remoteNameInput.type = 'text'
    remoteNameInput.placeholder = 'Remote name'
    remoteNameInput.setAttribute('aria-label', 'Remote name')
    const remoteUrlInput = this.el('input', 'field-input')
    remoteUrlInput.type = 'text'
    remoteUrlInput.placeholder = 'Remote URL'
    remoteUrlInput.setAttribute('aria-label', 'Remote URL')
    const addRemoteBtn = this.el('button', 'small-btn', 'Add Remote')
    addRemoteBtn.type = 'button'
    addRemoteBtn.addEventListener('click', () => {
      const name = remoteNameInput.value.trim()
      const url = remoteUrlInput.value.trim()
      if (!name || !url) {
        this.toast('Remote name and URL are required', true, true)
        return
      }
      void (async () => {
        if (await this.runOp({ action: 'add-remote', name, url }, 'Added remote ' + name)) {
          await this.reloadRemotes()
          rebuild()
        }
      })()
    })
    remoteForm.appendChild(remoteNameInput)
    remoteForm.appendChild(remoteUrlInput)
    remoteForm.appendChild(addRemoteBtn)
    remoteSection.appendChild(remoteForm)
    body.appendChild(remoteSection)

    // Issue Linking
    const issueSection = this.el('div', 'settings-section')
    issueSection.appendChild(this.el('h3', '', 'Issue Linking'))
    const issueCheck = this.el('label', 'field-check')
    const issueEnabled = this.el('input')
    issueEnabled.type = 'checkbox'
    issueEnabled.checked = this.settings.issueLink.enabled
    issueEnabled.addEventListener('change', () => {
      this.settings.issueLink.enabled = issueEnabled.checked
      void this.saveSettings()
      if (this.detail && this.detail.kind === 'commit' && this.detail.hash) {
        void this.openCommitDetail(this.detail.hash, { keepSelection: true })
      }
    })
    issueCheck.appendChild(issueEnabled)
    issueCheck.appendChild(this.doc.createTextNode('Enable Issue Linking'))
    issueSection.appendChild(issueCheck)
    const issueTemplate = this.el('input', 'field-input')
    issueTemplate.type = 'text'
    issueTemplate.value = this.settings.issueLink.template
    issueTemplate.placeholder = 'https://github.com/{owner}/{repo}/issues/{issue}'
    issueTemplate.setAttribute('aria-label', 'Issue link template')
    issueTemplate.addEventListener('change', () => {
      this.settings.issueLink.template = issueTemplate.value
      void this.saveSettings()
    })
    issueSection.appendChild(issueTemplate)
    issueSection.appendChild(this.el('div', 'field-hint', 'Issue numbers like #123 in commit details become links to this URL template.'))
    body.appendChild(issueSection)

    // PR Creation
    const prSection = this.el('div', 'settings-section')
    prSection.appendChild(this.el('h3', '', 'Pull Request Creation'))
    const prCheck = this.el('label', 'field-check')
    const prEnabled = this.el('input')
    prEnabled.type = 'checkbox'
    prEnabled.checked = this.settings.pr.enabled
    prEnabled.addEventListener('change', () => {
      this.settings.pr.enabled = prEnabled.checked
      void this.saveSettings()
    })
    prCheck.appendChild(prEnabled)
    prCheck.appendChild(this.doc.createTextNode('Enable Pull Request Creation'))
    prSection.appendChild(prCheck)
    const prTemplate = this.el('input', 'field-input')
    prTemplate.type = 'text'
    prTemplate.value = this.settings.pr.template
    prTemplate.placeholder = 'https://github.com/{owner}/{repo}/compare/{base}...{branch}?expand=1'
    prTemplate.setAttribute('aria-label', 'Pull request URL template')
    prTemplate.addEventListener('change', () => {
      this.settings.pr.template = prTemplate.value
      void this.saveSettings()
    })
    prSection.appendChild(prTemplate)
    const prBaseRow = this.el('div', 'remote-form')
    prBaseRow.appendChild(this.el('span', 'field-hint', 'Base branch:'))
    const prBase = this.el('input', 'field-input')
    prBase.type = 'text'
    prBase.value = this.settings.pr.baseBranch
    prBase.placeholder = 'main'
    prBase.setAttribute('aria-label', 'Base branch')
    prBase.addEventListener('change', () => {
      this.settings.pr.baseBranch = prBase.value
      void this.saveSettings()
    })
    prBaseRow.appendChild(prBase)
    const prOpen = this.el('button', 'small-btn', 'Open PR Page')
    prOpen.type = 'button'
    prOpen.addEventListener('click', () => {
      const url = buildPrUrl(this.settings.pr, this.data && this.data.branch ? this.data.branch : '', this.settings.pr.baseBranch)
      if (!url) this.toast('Enable PR Creation and set a template first', true, true)
      else void this.openExternal(url)
    })
    prBaseRow.appendChild(prOpen)
    prSection.appendChild(prBaseRow)
    body.appendChild(prSection)

    // Columns
    const columnsSection = this.el('div', 'settings-section')
    columnsSection.appendChild(this.el('h3', '', 'Columns'))
    for (const col of DEFAULT_COLUMNS) {
      if (!col.hideable) continue
      const label = this.el('label', 'field-check')
      const input = this.el('input')
      input.type = 'checkbox'
      input.checked = !this.columnState.hidden[col.key]
      input.dataset.column = col.key
      input.addEventListener('change', () => {
        this.columnState.hidden[col.key] = !input.checked
        void this.saveColumns()
        this.renderTable()
      })
      label.appendChild(input)
      label.appendChild(this.doc.createTextNode('Show ' + col.label + ' column'))
      columnsSection.appendChild(label)
    }
    const resetCols = this.el('button', 'small-btn', 'Reset Columns')
    resetCols.type = 'button'
    resetCols.addEventListener('click', () => {
      this.columnState = defaultColumnState()
      void this.saveColumns()
      this.renderTable()
      rebuild()
    })
    columnsSection.appendChild(resetCols)
    body.appendChild(columnsSection)

    // Graph Style & Colors
    const paletteSection = this.el('div', 'settings-section')
    paletteSection.appendChild(this.el('h3', '', 'Graph Style & Colors'))
    const paletteSelect = this.el('select', 'field-input')
    paletteSelect.setAttribute('aria-label', 'Graph palette')
    const defaultOpt = this.el('option', '', 'Default palette')
    defaultOpt.value = 'default'
    const customOpt = this.el('option', '', 'Custom palette')
    customOpt.value = 'custom'
    paletteSelect.appendChild(defaultOpt)
    paletteSelect.appendChild(customOpt)
    paletteSelect.value = this.settings.palette ? 'custom' : 'default'
    paletteSelect.addEventListener('change', () => {
      if (paletteSelect.value === 'custom') this.settings.palette = this.settings.palette || DEFAULT_PALETTE.slice()
      else this.settings.palette = null
      void this.saveSettings()
      this.applySettings()
      this.renderTable()
      rebuild()
    })
    paletteSection.appendChild(paletteSelect)
    if (this.settings.palette) {
      const gridEl = this.el('div', 'palette-grid')
      for (let i = 0; i < DEFAULT_PALETTE.length; i++) {
        const item = this.el('label', 'palette-item')
        const colorInput = this.el('input')
        colorInput.type = 'color'
        colorInput.value = this.settings.palette[i] || DEFAULT_PALETTE[i]
        colorInput.addEventListener('input', () => {
          if (!this.settings.palette) this.settings.palette = DEFAULT_PALETTE.slice()
          this.settings.palette[i] = colorInput.value
          void this.saveSettings()
          this.applySettings()
          this.renderTable()
        })
        item.appendChild(colorInput)
        item.appendChild(this.doc.createTextNode(String(i + 1)))
        gridEl.appendChild(item)
      }
      paletteSection.appendChild(gridEl)
    }
    body.appendChild(paletteSection)

    // Remote Execution
    const remoteExecSection = this.el('div', 'settings-section')
    remoteExecSection.appendChild(this.el('h3', '', 'Remote Execution'))
    const snap = this.remoteConfigSnapshot
    if (!snap) {
      remoteExecSection.appendChild(this.el('div', 'field-hint', 'Loading remote mapping…'))
    } else {
      remoteExecSection.appendChild(
        this.el(
          'div',
          'field-hint',
          'Mode: ' + String(snap.mode || 'helper') + ' · mappings: ' + String((snap.hosts && snap.hosts.length) || 0)
        )
      )
      if (snap.error) remoteExecSection.appendChild(this.el('div', 'dialog-error', String(snap.error)))
      const modeRow = this.el('div', 'remote-form')
      const modeSelect = this.el('select', 'field-input')
      modeSelect.setAttribute('aria-label', 'Remote execution mode')
      for (const value of ['helper', 'standard']) {
        const option = this.el('option', '', value)
        option.value = value
        modeSelect.appendChild(option)
      }
      modeSelect.value = snap.mode === 'standard' ? 'standard' : 'helper'
      modeRow.appendChild(modeSelect)
      const saveModeBtn = this.el('button', 'small-btn', 'Save Mode')
      saveModeBtn.type = 'button'
      saveModeBtn.addEventListener('click', () => {
        void (async () => {
          try {
            const result = await this.adapter.getRemoteConfig({ mode: modeSelect.value, hosts: snap.hosts || [] })
            if (result && result.saved) this.toast('Saved remote execution mode: ' + String(result.mode))
            else this.toast((result && result.error) || 'Save failed', true, true)
          } catch (error) {
            this.toast(errorMessage(error), true, true)
          }
          await this.reloadRemoteConfig()
          rebuild()
        })()
      })
      modeRow.appendChild(saveModeBtn)
      const editMappingBtn = this.el('button', 'small-btn remote-mapping-edit', 'Edit Remote Mappings…')
      editMappingBtn.type = 'button'
      editMappingBtn.addEventListener('click', () => {
        void this.openRemoteMappingDialog()
      })
      modeRow.appendChild(editMappingBtn)
      const clearMappingBtn = this.el('button', 'small-btn danger', 'Clear Mappings')
      clearMappingBtn.type = 'button'
      clearMappingBtn.addEventListener('click', () => {
        void (async () => {
          try {
            const result = await this.adapter.getRemoteConfig({ reset: true })
            if (result && result.saved) this.toast('Cleared remote mappings')
            else this.toast((result && result.error) || 'Clear failed', true, true)
          } catch (error) {
            this.toast(errorMessage(error), true, true)
          }
          await this.reloadRemoteConfig()
          rebuild()
        })()
      })
      modeRow.appendChild(clearMappingBtn)
      remoteExecSection.appendChild(modeRow)
    }
    remoteExecSection.appendChild(
      this.el(
        'div',
        'field-hint',
        'Edit SSH host mappings (tempRemoteHosts) here or in the Source Control panel. Mapping settings are stored in plugin settings, never workspace metadata.'
      )
    )
    body.appendChild(remoteExecSection)

    // Export
    const exportSection = this.el('div', 'settings-section')
    exportSection.appendChild(this.el('h3', '', 'Export Configuration'))
    const exportBtn = this.el('button', 'small-btn', 'Export Config')
    exportBtn.type = 'button'
    exportBtn.addEventListener('click', () => {
      void this.exportConfig()
    })
    exportSection.appendChild(exportBtn)
    body.appendChild(exportSection)
  }

  private async exportConfig(): Promise<void> {
    const config = {
      repoKey: this.repoKey(),
      repoName: this.activeRepo ? this.activeRepo.repoName : '',
      exportedAt: new Date(this.now()).toISOString(),
      settings: this.settings,
      columns: this.columnState,
      branchFilter: this.branchFilter
    }
    const json = JSON.stringify(config, null, 2)
    try {
      const result = await this.adapter.saveAs({
        suggestedName: (this.activeRepo ? this.activeRepo.repoName : 'repo') + '-git-graph-config.json',
        mimeType: 'application/json',
        data: json
      })
      this.toast(result && result.status === 'saved' ? 'Configuration exported' : 'Export cancelled')
      return
    } catch {
      /* fall back to clipboard */
    }
    await this.copyText(json, 'Configuration copied to clipboard')
  }

  private randomUuid(): string {
    try {
      const cryptoObj = this.win.crypto
      if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID()
    } catch {
      /* fall through */
    }
    const template = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'
    return template.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0
      const v = c === 'x' ? r : (r & 0x3) | 0x8
      return v.toString(16)
    })
  }

  private async openRemoteMappingDialog(): Promise<void> {
    let snapshot: RemoteConfigSnapshot | null = null
    try {
      snapshot = await this.adapter.getRemoteConfig()
    } catch (error) {
      snapshot = { mode: 'helper', hosts: [], saved: false, error: errorMessage(error) }
    }
    const hostToUi = (host: any) => ({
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
      mode: snapshot && snapshot.mode === 'standard' ? ('standard' as const) : ('helper' as const),
      hosts: Array.isArray(snapshot && snapshot.hosts)
        ? snapshot.hosts.map(hostToUi)
        : ([] as (Omit<RemoteConfigHost, 'allowRoots'> & { allowRoots: string })[]),
      status: '',
      error: snapshot && snapshot.error ? String(snapshot.error) : '',
      deployStatus: {} as Record<string, { kind: 'deploying' | 'success' | 'error'; message: string }>
    }
    let bodyEl: HTMLElement | null = null
    const readHosts = (): RemoteConfigHost[] => {
      if (!bodyEl) return []
      const cards = bodyEl.querySelectorAll('.mapping-host')
      const out: RemoteConfigHost[] = []
      cards.forEach((card) => {
        const val = (selector: string): string => {
          const node = card.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement | null
          return node ? String(node.value || '') : ''
        }
        out.push({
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
          authMethod: (val('.mapping-auth-method') || 'agent') as RemoteConfigHost['authMethod'],
          keyPath: val('.mapping-auth-method') === 'key' ? val('.mapping-key-path').trim() : '',
          nodePath: val('.mapping-node-path').trim(),
          helperPath: val('.mapping-helper-path').trim(),
          autoDeployHelper: Boolean(
            (card.querySelector('.mapping-auto-deploy-helper') as HTMLInputElement | null)?.checked
          ),
          allowRoots: val('.mapping-allow-roots')
            .split(/[\n,]+/)
            .map((item) => item.trim())
            .filter(Boolean),
          createdAt: Number(val('.mapping-created-at'))
        })
        const cardEl = card as HTMLElement
        const clearPwd = Boolean((card.querySelector('.mapping-clear-password') as HTMLInputElement | null)?.checked)
        const clearPass = Boolean(
          (card.querySelector('.mapping-clear-key-passphrase') as HTMLInputElement | null)?.checked
        )
        if (clearPwd) (out[out.length - 1] as any).clearPassword = true
        else {
          const pwd = val('.mapping-password')
          if (pwd) (out[out.length - 1] as any).password = pwd
        }
        if (clearPass) (out[out.length - 1] as any).clearKeyPassphrase = true
        else {
          const pass = val('.mapping-key-passphrase')
          if (pass) (out[out.length - 1] as any).keyPassphrase = pass
        }
        ;(out[out.length - 1] as any).hasPassword = cardEl.dataset.hasPassword === '1'
        ;(out[out.length - 1] as any).hasKeyPassphrase = cardEl.dataset.hasKeyPassphrase === '1'
      })
      return out
    }
    const saveCurrentMapping = async (
      hosts: RemoteConfigHost[],
      mode: 'helper' | 'standard'
    ): Promise<{ ok: boolean; error?: string }> => {
      try {
        const result = await this.adapter.getRemoteConfig({
          mode,
          hosts: hosts.map(({ hasPassword, hasKeyPassphrase, ...host }) => host)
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
          this.remoteConfigSnapshot = result
          return { ok: true }
        }
        state.status = ''
        state.error = (result && result.error) || 'Save failed'
        return { ok: false, error: state.error }
      } catch (error) {
        state.status = ''
        state.error = errorMessage(error)
        return { ok: false, error: state.error }
      }
    }
    const formatDeploySuccess = (result: RemoteDeployHelperOutput): string => {
      const parts = [
        `Helper ${result.skipped ? 'already up to date' : 'deployed'}${
          result.helperVersion ? ` (v${result.helperVersion})` : ''
        }`
      ]
      if (result.files !== undefined) parts.push(`${result.files} files`)
      if (result.bytes !== undefined) parts.push(`${result.bytes} bytes`)
      if (result.autoDetectedNode && result.nodePath) parts.push(`Node auto-detected: ${result.nodePath}`)
      if (result.persisted) parts.push('saved to mapping')
      if (result.backup) parts.push(`backup: ${result.backup}`)
      return parts.join(' · ')
    }
    const deployHost = async (
      host: {
        hostKey: string
        sshHost?: string
        sshTarget?: string
        helperPath?: string
        nodePath?: string
      },
      options: { ifNeeded?: boolean } = {}
    ): Promise<RemoteDeployHelperOutput> => {
      const hostKey = host.hostKey
      if (!hostKey) {
        return { ok: false, error: 'hostKey is required' }
      }
      state.deployStatus[hostKey] = {
        kind: 'deploying',
        message: `Deploying helper to ${host.sshHost || host.sshTarget || hostKey}…`
      }
      render()
      let result: RemoteDeployHelperOutput
      try {
        result = await this.adapter.deployHelper({
          hostKey,
          ...(host.helperPath ? { helperPath: host.helperPath } : {}),
          ...(host.nodePath ? { nodePath: host.nodePath } : {}),
          ...(options.ifNeeded ? { ifNeeded: true } : {})
        })
      } catch (error) {
        result = { ok: false, error: errorMessage(error) }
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
          message: `Helper deploy failed: ${result?.error || 'unknown error'}`
        }
      }
      render()
      return result
    }
    const render = (): void => {
      if (!bodyEl) return
      bodyEl.textContent = ''
      bodyEl.appendChild(
        this.el(
          'div',
          'field-hint',
          'Remote helper mapping is stored in plugin settings (never workspace metadata). helper routes matched remote workspaces through the SSH stdio helper; standard disables the local helper for the service-hosted plugin.'
        )
      )
      const modeLabel = this.el('label', 'field-label')
      modeLabel.appendChild(this.el('span', '', 'Execution mode (remoteExecution.mode)'))
      const modeSelect = this.el('select', 'field-input mapping-mode')
      modeSelect.setAttribute('aria-label', 'Remote execution mode')
      const optHelper = this.el('option', '', 'helper (SSH stdio helper)')
      optHelper.value = 'helper'
      const optStandard = this.el('option', '', 'standard (service-hosted plugin)')
      optStandard.value = 'standard'
      modeSelect.appendChild(optHelper)
      modeSelect.appendChild(optStandard)
      modeSelect.value = state.mode
      modeSelect.addEventListener('change', () => {
        state.mode = modeSelect.value === 'standard' ? 'standard' : 'helper'
      })
      modeLabel.appendChild(modeSelect)
      bodyEl.appendChild(modeLabel)

      const list = this.el('div', 'mapping-hosts')
      state.hosts.forEach((host, index) => {
        const card = this.el('div', 'mapping-host')
        card.dataset.index = String(index)
        card.dataset.hasPassword = host.hasPassword ? '1' : '0'
        card.dataset.hasKeyPassphrase = host.hasKeyPassphrase ? '1' : '0'
        card.appendChild(this.el('div', 'mapping-host-title', 'Mapping ' + String(index + 1)))
        const addField = (
          labelText: string,
          selector: string,
          value: string | number | undefined,
          placeholder: string,
          type?: string
        ): HTMLInputElement | HTMLTextAreaElement => {
          const label = this.el('label', 'field-label')
          label.appendChild(this.el('span', '', labelText))
          const input = this.el(type === 'textarea' ? 'textarea' : 'input', 'field-input ' + selector) as HTMLInputElement | HTMLTextAreaElement
          if (type === 'textarea') {
            ;(input as HTMLTextAreaElement).rows = 2
          } else {
            ;(input as HTMLInputElement).type = type || 'text'
          }
          input.placeholder = placeholder || ''
          input.value = value === undefined || value === null ? '' : String(value)
          label.appendChild(input)
          card.appendChild(label)
          return input
        }
        addField('hostKey (UUID)', 'mapping-host-key', host.hostKey, 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx')
        addField('matchHostId', 'mapping-match-host-id', host.matchHostId, 'runtime:...')
        addField('pathPrefix', 'mapping-path-prefix', host.pathPrefix, '/home/...')
        const transportLabel = this.el('label', 'field-label')
        transportLabel.appendChild(this.el('span', '', 'transport'))
        const transportSelect = this.el('select', 'field-input mapping-transport')
        const sshOption = this.el('option', '', 'ssh-stdio')
        sshOption.value = 'ssh-stdio'
        transportSelect.appendChild(sshOption)
        transportSelect.value = 'ssh-stdio'
        transportSelect.disabled = true
        transportLabel.appendChild(transportSelect)
        card.appendChild(transportLabel)
        card.appendChild(this.el('div', 'mapping-section-title', 'SSH connection'))
        const addSelect = (
          labelText: string,
          selector: string,
          value: string,
          options: [string, string][]
        ): { label: HTMLElement; select: HTMLSelectElement } => {
          const label = this.el('label', 'field-label')
          label.appendChild(this.el('span', '', labelText))
          const select = this.el('select', 'field-input ' + selector)
          select.setAttribute('aria-label', labelText)
          for (const [optionValue, optionLabel] of options) {
            const option = this.el('option', '', optionLabel)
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
        const aliasField = addField('SSH alias (sshTarget)', 'mapping-ssh-target', host.sshTarget, 'remote-server')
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
        const userField = addField('SSH user (sshUser)', 'mapping-ssh-user', host.sshUser, 'dev')
        const authField = addSelect(
          'SSH authentication (authMethod)',
          'mapping-auth-method',
          host.authMethod || 'agent',
          [
            ['agent', 'Agent / SSH config'],
            ['key', 'Private key'],
            ['password', 'Password']
          ]
        )
        const keyPathField = addField(
          'Private key path (keyPath)',
          'mapping-key-path',
          host.keyPath,
          'C:\\Users\\you\\.ssh\\id_ed25519 or /home/you/.ssh/id_ed25519'
        )
        card.appendChild(
          this.el(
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
        const clearPassphraseLabel = this.el('label', 'field-check mapping-clear-passphrase-label')
        const clearPassphrase = this.el('input')
        clearPassphrase.type = 'checkbox'
        clearPassphrase.className = 'mapping-clear-key-passphrase'
        clearPassphrase.setAttribute('aria-label', 'Clear saved key passphrase')
        clearPassphraseLabel.appendChild(clearPassphrase)
        clearPassphraseLabel.appendChild(this.doc.createTextNode('Clear saved key passphrase'))
        card.appendChild(clearPassphraseLabel)
        if (host.hasKeyPassphrase) {
          card.appendChild(
            this.el(
              'div',
              'field-hint mapping-key-passphrase-hint',
              '已保存，留空保持不变 — saved passphrase is never shown in the UI.'
            )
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
        const clearPasswordLabel = this.el('label', 'field-check mapping-clear-password-label')
        const clearPassword = this.el('input')
        clearPassword.type = 'checkbox'
        clearPassword.className = 'mapping-clear-password'
        clearPassword.setAttribute('aria-label', 'Clear saved password')
        clearPasswordLabel.appendChild(clearPassword)
        clearPasswordLabel.appendChild(this.doc.createTextNode('Clear saved password'))
        card.appendChild(clearPasswordLabel)
        card.appendChild(
          this.el(
            'div',
            'field-hint mapping-password-hint',
            host.hasPassword
              ? '已保存，留空保持不变 — saved password is never shown; check Clear to remove it.'
              : 'Write-only; stored only in Orca plugin secrets (never tempRemoteHosts/settings/metadata or returned to frames).'
          )
        )
        const syncSshFields = (): void => {
          const toggleField = (input: HTMLElement | null, visible: boolean): void => {
            const label = input ? (input.closest('.field-label') as HTMLElement | null) : null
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
          this.el(
            'div',
            'field-hint mapping-ssh-security-hint',
            'SSH host keys are verified with known_hosts/StrictHostKeyChecking. Password/passphrase auth uses SSH_ASKPASS with a temporary local helper (OpenSSH 8.4+, Windows OpenSSH 8.6+).'
          )
        )
        addField('nodePath', 'mapping-node-path', host.nodePath, '/path/to/node')
        addField('helperPath', 'mapping-helper-path', host.helperPath, '/path/to/helper/main.js')
        const autoDeployLabel = this.el('label', 'field-check mapping-auto-deploy-helper-label')
        const autoDeployCheckbox = this.el('input')
        autoDeployCheckbox.type = 'checkbox'
        autoDeployCheckbox.className = 'mapping-auto-deploy-helper'
        autoDeployCheckbox.checked = host.autoDeployHelper !== false
        autoDeployCheckbox.setAttribute('aria-label', 'Auto-deploy helper when missing/outdated')
        autoDeployLabel.appendChild(autoDeployCheckbox)
        autoDeployLabel.appendChild(this.doc.createTextNode('Auto-deploy helper when missing/outdated'))
        card.appendChild(autoDeployLabel)
        card.appendChild(
          this.el(
            'div',
            'field-hint mapping-auto-deploy-hint',
            'On Save, verifies/deploys the bundled helper when missing or outdated using this SSH connection (POSIX remote, git, Node.js >=20); resolved helperPath/nodePath are saved back when blank.'
          )
        )
        const deployBtn = this.el('button', 'small-btn mapping-deploy-helper', 'Deploy helper')
        deployBtn.type = 'button'
        const currentDeployStatus = state.deployStatus[host.hostKey]
        deployBtn.disabled = currentDeployStatus?.kind === 'deploying'
        deployBtn.addEventListener('click', () => {
          void (async () => {
            const hostKey = host.hostKey
            const modeSelectEl = bodyEl && (bodyEl.querySelector('.mapping-mode') as HTMLSelectElement | null)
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
            render()
            const saved = await saveCurrentMapping(
              hosts,
              modeValue === 'standard' ? 'standard' : 'helper'
            )
            if (!saved.ok) {
              state.deployStatus[hostKey] = {
                kind: 'error',
                message: `Helper deploy failed: ${saved.error || 'save failed'}`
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
        const deployStatusEl = this.el(
          'div',
          'mapping-deploy-status' +
            (currentDeployStatus ? ` is-${currentDeployStatus.kind}` : ''),
          currentDeployStatus ? currentDeployStatus.message : ''
        )
        deployStatusEl.setAttribute(
          'role',
          currentDeployStatus?.kind === 'error' ? 'alert' : 'status'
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
          this.el(
            'div',
            'field-hint mapping-allow-roots-hint',
            'Orca-managed remote worktrees live under <home>/orca/workspaces. Add that root explicitly and widen pathPrefix to cover it; allowRoots stays bounded and explicit.'
          )
        )
        addField('createdAt (epoch ms)', 'mapping-created-at', host.createdAt, '1798363000000', 'number')
        const removeBtn = this.el('button', 'small-btn danger mapping-remove-host', 'Remove Host')
        removeBtn.type = 'button'
        removeBtn.addEventListener('click', () => {
          state.hosts = readHosts().map((item) => ({ ...item, allowRoots: item.allowRoots.join('\n') }))
          state.hosts.splice(index, 1)
          render()
        })
        card.appendChild(removeBtn)
        list.appendChild(card)
      })
      if (!state.hosts.length) {
        list.appendChild(this.el('div', 'field-hint mapping-empty', 'No tempRemoteHosts mappings configured (remote helper is opt-in).'))
      }
      bodyEl.appendChild(list)
      const actions = this.el('div', 'remote-form')
      const addBtn = this.el('button', 'small-btn mapping-add-host', 'Add Host')
      addBtn.type = 'button'
      addBtn.addEventListener('click', () => {
        state.hosts = readHosts().map((item) => ({ ...item, allowRoots: item.allowRoots.join('\n') }))
        state.hosts.push({
          hostKey: this.randomUuid(),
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
          createdAt: this.now(),
          hasPassword: false,
          hasKeyPassphrase: false
        })
        state.status = ''
        state.error = ''
        render()
      })
      actions.appendChild(addBtn)
      if (state.error) {
        const err = this.el('div', 'dialog-error', state.error)
        err.setAttribute('role', 'alert')
        bodyEl.appendChild(err)
        actions.appendChild(err)
      }
      if (state.status) actions.appendChild(this.el('div', 'dialog-status', state.status))
      bodyEl.appendChild(actions)
    }
    const applySnapshot = (result: RemoteConfigSnapshot): void => {
      if (!result || !result.saved) return
      state.mode = result.mode === 'standard' ? 'standard' : 'helper'
      state.hosts = Array.isArray(result.hosts)
        ? result.hosts.map(hostToUi)
        : []
    }
    this.showModal({
      title: 'Remote Mapping Settings',
      render: (body) => {
        bodyEl = body
        render()
      },
      buttons: [
        { label: 'Cancel', onClick: (close) => close(null) },
        {
          label: 'Clear',
          onClick: (close) => {
            void (async () => {
              try {
                const result = await this.adapter.getRemoteConfig({ reset: true })
                if (result && result.saved) {
                  state.mode = 'helper'
                  state.hosts = []
                  state.deployStatus = {}
                  state.status = 'Remote mapping cleared'
                  state.error = ''
                  applySnapshot(result)
                } else {
                  state.status = ''
                  state.error = (result && result.error) || 'Clear failed'
                }
              } catch (error) {
                state.status = ''
                state.error = errorMessage(error)
              }
              render()
            })()
          }
        },
        {
          label: 'Save',
          onClick: (close) => {
            void (async () => {
              const modeSelectEl = bodyEl && (bodyEl.querySelector('.mapping-mode') as HTMLSelectElement | null)
              const modeValue = modeSelectEl ? modeSelectEl.value : state.mode
              state.mode = modeValue === 'standard' ? 'standard' : 'helper'
              const saved = await saveCurrentMapping(readHosts(), state.mode)
              if (saved.ok && state.mode === 'helper') {
                const autoHosts = state.hosts.filter((host) => host.autoDeployHelper !== false)
                if (autoHosts.length > 0) {
                  for (const host of autoHosts) {
                    state.deployStatus[host.hostKey] = {
                      kind: 'deploying',
                      message: `Auto-deploying helper to ${host.sshHost || host.sshTarget || host.hostKey}…`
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
      onClose: () => {
        if (this.settingsModal.body && this.settingsModal.rebuild) this.settingsModal.rebuild()
      }
    })
  }

  /* ------------------------------------------------------------------ */
  /* Keyboard shortcuts / locate HEAD / event bindings                   */
  /* ------------------------------------------------------------------ */

  private locateHead(): void {
    const wrapper = this.byId('commitTable')
    const row =
      (wrapper.querySelector('tr.commit.current') as HTMLElement | null) ||
      (wrapper.querySelector('tr.commit') as HTMLElement | null)
    if (!row) {
      this.toast('No HEAD commit in view')
      return
    }
    if (typeof row.scrollIntoView === 'function') {
      try {
        row.scrollIntoView({ block: 'center' })
      } catch {
        /* jsdom */
      }
    }
    row.classList.remove('located')
    void (row as unknown as { offsetWidth?: number }).offsetWidth
    row.classList.add('located')
    setTimeout(() => row.classList.remove('located'), 1300)
    this.toast('Located HEAD')
  }

  private bindEvents(): void {
    this.installPopupDismiss()
    const showRemoteEl = this.byId<HTMLInputElement>('showRemoteBranchesCheckbox')
    showRemoteEl.addEventListener('change', () => {
      this.showRemote = showRemoteEl.checked
      this.branchDropdown.setShowRemote(this.showRemote)
      this.saveWebviewState()
      this.renderTable()
    })
    const findBtn = this.doc.getElementById('findBtn')
    if (findBtn) {
      findBtn.addEventListener('click', () => {
        if (this.findOpen) this.closeFind()
        else this.openFind()
      })
    }
    const findInput = this.byId<HTMLInputElement>('findInput')
    findInput.addEventListener('input', () => {
      this.findQuery = findInput.value
      this.findIndex = 0
      this.renderTable()
      this.updateFindDisplay(true)
    })
    findInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        this.stepFind(event.shiftKey ? -1 : 1)
      }
    })
    const findCase = this.doc.getElementById('findCase')
    if (findCase) {
      findCase.addEventListener('click', () => {
        this.findCaseSensitive = !this.findCaseSensitive
        findCase.setAttribute('aria-pressed', String(this.findCaseSensitive))
        this.findIndex = 0
        this.renderTable()
        this.updateFindDisplay(true)
      })
    }
    const findRegex = this.doc.getElementById('findRegex')
    if (findRegex) {
      findRegex.addEventListener('click', () => {
        this.findRegex = !this.findRegex
        findRegex.setAttribute('aria-pressed', String(this.findRegex))
        this.findIndex = 0
        this.renderTable()
        this.updateFindDisplay(true)
      })
    }
    const findPrev = this.doc.getElementById('findPrev')
    if (findPrev) findPrev.addEventListener('click', () => this.stepFind(-1))
    const findNext = this.doc.getElementById('findNext')
    if (findNext) findNext.addEventListener('click', () => this.stepFind(1))
    const findClose = this.doc.getElementById('findClose')
    if (findClose) findClose.addEventListener('click', () => this.closeFind())
    const compareClose = this.doc.getElementById('compareClose')
    if (compareClose) compareClose.addEventListener('click', () => this.clearCompare())
    const terminalBtn = this.doc.getElementById('terminalBtn')
    if (terminalBtn) {
      terminalBtn.addEventListener('click', () => {
        void (async () => {
          if (!this.activeRepo || !this.activeRepo.workspaceId) {
            this.toast('No workspace is associated with this graph', true, true)
            return
          }
          try {
            const result = await this.adapter.openTerminal(this.activeRepo.workspaceId)
            if (result && result.ok) this.toast('Opened terminal')
            else this.toast((result && result.reason) || 'Cannot open terminal', true, true)
          } catch (error) {
            this.toast(errorMessage(error), true, true)
          }
        })()
      })
    }
    const settingsBtn = this.doc.getElementById('settingsBtn')
    if (settingsBtn) settingsBtn.addEventListener('click', () => this.openSettingsModal())
    const fetchBtn = this.doc.getElementById('fetchBtn')
    if (fetchBtn) fetchBtn.addEventListener('click', () => void this.runOp({ action: 'fetch' }, 'Fetched remotes'))
    const refreshBtn = this.doc.getElementById('refreshBtn')
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        void this.refreshAll()
      })
    }
    this.doc.addEventListener('keydown', (event) => {
      this.handleKeydown(event as KeyboardEvent)
    })
    this.win.addEventListener('resize', () => {
      this.renderGraph()
    })
  }

  private handleKeydown(event: KeyboardEvent): void {
    const mod = event.ctrlKey || event.metaKey
    const key = event.key
    const target = event.target as HTMLElement | null
    const typing = Boolean(
      target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          (target as HTMLElement).isContentEditable)
    )
    if (mod && key.toLowerCase() === 'f') {
      event.preventDefault()
      this.openFind()
      return
    }
    if (key === 'Escape') {
      if (this.isContextMenuOpen()) {
        this.hideContextMenu()
        event.preventDefault()
        return
      }
      if (this.pendingDialog || this.byId('dialog').classList.contains('active')) {
        this.dismissDialogOrHide()
        event.preventDefault()
        return
      }
      if (this.modals.length) {
        this.closeModal()
        event.preventDefault()
        return
      }
      if (this.findOpen) {
        this.closeFind()
        event.preventDefault()
        return
      }
      this.hideTooltip()
      return
    }
    if (typing || this.isContextMenuOpen() || this.pendingDialog || this.modals.length) return
    if (mod && key.toLowerCase() === 'r') {
      event.preventDefault()
      void this.refreshAll()
      return
    }
    if (mod || event.altKey) return
    if (key === 'h' || key === 'H') {
      if (event.shiftKey) return
      event.preventDefault()
      this.locateHead()
      return
    }
    if (key === 'r' || key === 'R') {
      if (event.shiftKey) return
      event.preventDefault()
      void this.refreshAll()
      return
    }
    if (key === 'S' || (event.shiftKey && key.toLowerCase() === 's')) {
      event.preventDefault()
      void this.runOp({ action: 'stash', stagedOnly: true, message: 'Staged changes' }, 'Stashed staged changes')
      return
    }
    if (key === 's' || key === 'S') {
      event.preventDefault()
      void this.promptStash()
    }
  }

  /** Test/inspection helpers (read-only snapshots). */
  public getDebugState(): Record<string, unknown> {
    return {
      activeRepo: this.activeRepo,
      branchFilter: cloneFilter(this.branchFilter),
      selected: this.selected,
      compare: this.compare,
      detail: this.detail ? { kind: this.detail.kind, hash: this.detail.hash, from: this.detail.from, to: this.detail.to, loading: Boolean(this.detail.loading), error: this.detail.error } : null,
      rows: this.lastRows.map((row) => ({ target: row.target, graphHash: row.graphHash, subject: row.subject })),
      graphWidth: this.naturalGraphWidth,
      graphColumnWidth: this.currentGraphColWidth,
      expandedRowId: this.expandedCommit ? this.expandedCommit.id : null,
      status: this.statusMessage
    }
  }

  public getGraphConfig(): GraphConfig {
    return this.config
  }

  public getSettingsSnapshot(): SettingsState {
    return this.settings
  }
}
