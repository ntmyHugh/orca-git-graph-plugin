import type { OrcaWorkerApi } from 'orca/worker'
import {
  filterWorkspacesForScope,
  groupWorkspaces,
  isLocalHostId,
  remoteHostNotice,
  shortBranch,
  type GitOpInput,
  type GitUserDetailsInput,
  type GitUserDetailsOutput,
  type GraphArchiveChunkInput,
  type GraphArchiveChunkOutput,
  type GraphArchiveCleanupInput,
  type GraphArchiveCleanupOutput,
  type GraphArchiveInput,
  type GraphArchiveOutput,
  type GraphData,
  type GraphOpenInput,
  type GraphOpenOutput,
  type GraphOpenSourceControlOutput,
  type GraphTerminalOutput,
  type HostId,
  type MetaWorkspacesInput,
  type MetaWorkspacesOutput,
  type ProjectRow,
  type RepoSummary,
  type ScCommitInput,
  type ScCommitOutput,
  type ScData,
  type ScDiffInput,
  type ScOpenDiffInput,
  type ScOpenDiffOutput,
  type PreviewConfig,
  type PreviewConfigOutput,
  type PreviewConfigUpdate,
  type WorktreeEntry,
  type WorkspaceRow
} from './model'
import {
  DEFAULT_LIMIT,
  GRAPH_DATA_MAX_BYTES,
  METADATA_VERSION,
  SC_DATA_DEFAULT_LIMIT,
  SC_DATA_MAX_BYTES,
  SC_DATA_MAX_LIMIT,
  RemoteConfigError,
  capCommitDetailForResponse,
  capCompareForResponse,
  capFileDiffForResponse,
  capGraphDataPayload,
  capScDataPage,
  choiceSummary,
  classifyDiscoveredRepos,
  commitChanges,
  compareCommits,
  createLocalExecutionHost,
  capFileDiff,
  discardChanges,
  discoverLocalNestedRepos,
  graphDataWithError,
  hasLocalPath,
  isBotHomePath,
  isSafeScopeRootPath,
  localIsDirectory,
  localRealpath,
  loadCommitDetail,
  loadFileDiff,
  loadGraphData,
  loadScData,
  loadTagDetail,
  listBranches,
  listRemotes,
  normalizeSessionPath,
  nonLocalHostId,
  parsePorcelainV2,
  parseRemoteWorkspaceId,
  parseSessionScopeSettings,
  refsContainingCommit,
  remoteEnvironmentId,
  remoteRepoKey,
  remoteUnsupportedMessage,
  relativePosixPath,
  resolveSession,
  runGitOp,
  scDataWithError,
  scDataTotalChanges,
  selectTempRemoteHost,
  selectTempRemoteHostByPath,
  sessionPathEquals,
  sessionPathInside,
  spawnLocalProcess,
  stageFiles,
  unstageFiles,
  writeDiffDocument,
  writeGraphDocument,
  type ExecutionHost,
  type DiscoveredRepoRecord,
  type HelperRepoStatus,
  type LocalNestedRepo,
  type RepoGroupRecord,
  type ResolvedSession,
  type SessionChoiceSummary,
  type SessionInventoryHost,
  type SessionInventoryWorktree,
  type SessionMappingInfo,
  type SessionScopeSettings,
  type TempRemoteHostConfig,
  type WorkspaceRef
} from './core'
import {
  RemoteRouter,
  formatRemoteError,
  type RemoteHelperClient,
  type RemoteReadResolution,
  type SessionInventorySnapshot,
  type RemoteWorkerDeps
} from './worker-remote'
import type { HelperGitOpInput } from './core/helper-protocol'
import * as nodeFs from 'node:fs'
import * as nodeOs from 'node:os'
import * as nodePath from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Remote network git ops (fetch/pull/push/sync) can take much longer than the
 * default 20s helper request timeout. The updated helper bounds network writes
 * at 90s (configurable) and reports a structured `uncertain` result; wait past
 * that bound so the worker returns the helper's structured message, while the
 * panel's plugin.request timeout (120s max) remains above this.
 */
const REMOTE_NETWORK_OP_TIMEOUT_MS = 105000
const REMOTE_SC_DIFF_TIMEOUT_MS = 15000
const REMOTE_NETWORK_OPS = new Set(['fetch', 'pull', 'push', 'sync'])

async function mapLimit<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const runners = new Array(Math.max(1, Math.min(concurrency, items.length))).fill(0).map(async () => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      results[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return results
}

function localHost(
  hostId: HostId | undefined,
  workspaceId: string | undefined,
  workspacePath: string
): ExecutionHost {
  return createLocalExecutionHost({
    hostId: hostId ?? null,
    workspaceId: workspaceId ?? '',
    workspacePath
  })
}

export default function activate(orca: OrcaWorkerApi, deps: RemoteWorkerDeps = {}): void {
  const remoteRouter = new RemoteRouter(orca, deps)

  function pathBasename(value: string): string {
    const trimmed = value.replace(/\/+$/, '')
    const index = trimmed.lastIndexOf('/')
    return index >= 0 ? trimmed.slice(index + 1) : trimmed
  }

  function standardModeMessage(host: string): string {
    return `remoteExecution.mode is "standard": the local SSH helper adapter is disabled; install and enable git-graph on ${host} through the service-hosted plugin`
  }

  const NESTED_LOCAL_PREFIX = 'nested-local:'

  function toPosixPath(value: string): string {
    return value.replace(/\\/g, '/')
  }

  function makeNestedLocalId(parentWorkspaceId: string, nestedPath: string): string {
    return (
      NESTED_LOCAL_PREFIX +
      Buffer.from(parentWorkspaceId, 'utf8').toString('base64url') +
      ':' +
      Buffer.from(nestedPath, 'utf8').toString('base64url')
    )
  }

  function parseNestedLocalId(
    workspaceId: string
  ): { parentWorkspaceId: string; nestedPath: string } | null {
    if (!workspaceId || !workspaceId.startsWith(NESTED_LOCAL_PREFIX)) return null
    const rest = workspaceId.slice(NESTED_LOCAL_PREFIX.length)
    const sep = rest.indexOf(':')
    if (sep <= 0) return null
    try {
      return {
        parentWorkspaceId: Buffer.from(rest.slice(0, sep), 'base64url').toString('utf8'),
        nestedPath: Buffer.from(rest.slice(sep + 1), 'base64url').toString('utf8')
      }
    } catch {
      return null
    }
  }

  interface LocalWorktreeStatus {
    path: string
    branch: string | null
    head: string | null
    total: number
    staged: number
    unstaged: number
    untracked: number
    conflicted: number
    error?: string
  }

  const localStatusCache = new Map<string, { expiresAt: number; value: LocalWorktreeStatus }>()
  const LOCAL_STATUS_TTL_MS = 15000

  async function scanLocalWorktreeStatus(
    row: WorkspaceRow,
    force = false
  ): Promise<LocalWorktreeStatus | null> {
    if (row.kind !== 'worktree' || !hasLocalPath(row.path)) return null
    const key = row.path
    const now = Date.now()
    if (!force) {
      const cached = localStatusCache.get(key)
      if (cached && cached.expiresAt > now) return cached.value
    }
    let status: LocalWorktreeStatus
    try {
      const host = localHost(row.hostId, row.id, row.path)
      const result = await host.run(
        'git',
        [
          '--no-optional-locks',
          '-C',
          host.canonicalWorkspacePath,
          'status',
          '--porcelain=v2',
          '-z',
          '--branch',
          '--untracked-files=all'
        ],
        {
          timeoutMs: 1500,
          maxBytes: 8 * 1024 * 1024,
          env: { GIT_OPTIONAL_LOCKS: '0' }
        }
      )
      if (result.code !== 0) {
        status = {
          path: row.path,
          branch: null,
          head: null,
          total: 0,
          staged: 0,
          unstaged: 0,
          untracked: 0,
          conflicted: 0,
          error: result.code === null ? 'timeout' : (result.stderr || result.stdout).trim() || 'git status failed'
        }
      } else {
        const parsed = parsePorcelainV2(result.stdout)
        status = {
          path: row.path,
          branch: parsed.branch,
          head: parsed.head,
          total: parsed.total,
          staged: parsed.staged,
          unstaged: parsed.unstaged,
          untracked: parsed.untracked,
          conflicted: parsed.conflicted
        }
      }
    } catch (error) {
      status = {
        path: row.path,
        branch: null,
        head: null,
        total: 0,
        staged: 0,
        unstaged: 0,
        untracked: 0,
        conflicted: 0,
        error: errorMessage(error)
      }
    }
    const ttl = status.error ? 2000 : LOCAL_STATUS_TTL_MS
    localStatusCache.set(key, { expiresAt: Date.now() + ttl, value: status })
    return status
  }

  function countsFromLocalStatus(status: LocalWorktreeStatus | null | undefined): WorktreeEntry['counts'] | undefined {
    if (!status || status.error) return undefined
    return {
      staged: status.staged,
      unstaged: status.unstaged,
      untracked: status.untracked,
      conflicted: status.conflicted,
      total: status.total
    }
  }

  function sessionScopeLabel(resolved: ResolvedSession): string {
    const who = resolved.groupName
      ? `群聊 · ${resolved.groupName}`
      : resolved.botName
        ? `${resolved.botName}${resolved.chatTitle ? ` · ${resolved.chatTitle}` : ''}`
        : resolved.source === 'selected'
          ? '所选作用域'
          : '当前会话'
    const host = resolved.hostLabel ? ` · ${resolved.hostLabel}` : ''
    return `会话 · ${who}${host}`
  }

  function attachCountsToLocalRepos(
    repos: RepoSummary[],
    statusByPath: Map<string, LocalWorktreeStatus>,
    relevance?: string
  ): RepoSummary[] {
    for (const repo of repos) {
      let total = 0
      for (const wt of repo.worktrees) {
        const status = statusByPath.get(wt.path)
        if (status && !status.error) {
          wt.dirtyCount = status.total
          wt.counts = countsFromLocalStatus(status) as NonNullable<WorktreeEntry['counts']>
          total += status.total
        }
        if (relevance) wt.relevance = relevance
      }
      repo.totalChanges = total
    }
    return repos
  }

  async function buildLocalSessionResult(
    resolved: ResolvedSession,
    snapshot: SessionInventorySnapshot,
    input: MetaWorkspacesInput | undefined,
    localWorkspaces: WorkspaceRow[],
    localProjects: ProjectRow[],
    focusedWorkspaceId: string | undefined
  ): Promise<MetaWorkspacesOutput | null> {
    const projectById = new Map(localProjects.map((project) => [project.id, project]))
    const gitWorktrees = localWorkspaces.filter(
      (workspace) =>
        workspace.kind === 'worktree' &&
        workspace.projectId &&
        projectById.get(workspace.projectId)?.kind === 'git' &&
        hasLocalPath(workspace.path)
    )
    if (gitWorktrees.length === 0) return null
    const requestedPaths = [
      ...resolved.activeWorktrees,
      ...resolved.baseWorkspaces,
      ...resolved.scopeRoots
    ].filter(Boolean)
    const selectedIds = new Set(resolved.activeWorktreeIds)
    let selected = gitWorktrees.filter(
      (workspace) =>
        selectedIds.has(workspace.id) ||
        requestedPaths.some(
          (value) =>
            sessionPathEquals(workspace.path, value) || sessionPathInside(workspace.path, value)
        )
    )
    if (selected.length === 0) return null
    const projectIds = new Set(selected.map((workspace) => workspace.projectId).filter(Boolean))
    const expanded = gitWorktrees.filter(
      (workspace) => workspace.projectId && projectIds.has(workspace.projectId)
    )
    selected = expanded
    const force = Boolean(input?.refresh)
    const statuses = await mapLimit(gitWorktrees, 4, (workspace) =>
      scanLocalWorktreeStatus(workspace, force)
    )
    const statusByPath = new Map<string, LocalWorktreeStatus>()
    for (const status of statuses) {
      if (status) statusByPath.set(status.path, status)
    }
    let effectiveFocusedId: string | undefined
    if (focusedWorkspaceId && selected.some((workspace) => workspace.id === focusedWorkspaceId)) {
      effectiveFocusedId = focusedWorkspaceId
    } else {
      const working = selected.find(
        (workspace) =>
          workspace.status &&
          (workspace.status.state === 'working' || workspace.status.state === 'permission')
      )
      if (working) effectiveFocusedId = working.id
      else {
        let latest = 0
        for (const workspace of selected) {
          const activity = workspace.status?.lastActivityAt
          if (typeof activity === 'number' && Number.isFinite(activity) && activity > latest) {
            latest = activity
            effectiveFocusedId = workspace.id
          }
        }
      }
      if (!effectiveFocusedId && selected.length > 0) effectiveFocusedId = selected[0].id
    }
    const selectedIdsExpanded = new Set(selected.map((workspace) => workspace.id))
    const mainRepos = attachCountsToLocalRepos(
      groupWorkspaces(selected, localProjects, effectiveFocusedId),
      statusByPath,
      resolved.key ? 'session' : 'focused'
    )
    // Nested repositories inside a focused/active workspace (for example sample-repo/sample-sdk)
    // belong to the same Source Control scope, even when Orca has no separate workspace row for them.
    const knownWorkspacePaths = new Set(
      [...gitWorktrees, ...selected].map((workspace) =>
        normalizeSessionPath(workspace.path).toLowerCase()
      )
    )
    const nestedCandidates: Array<{
      parent: WorkspaceRow
      nested: LocalNestedRepo
      syntheticId: string
      repoKey: string
    }> = []
    const seenNested = new Set<string>()
    for (const workspace of selected) {
      const nestedList = discoverLocalNestedRepos(workspace.path, 2)
      for (const nested of nestedList) {
        const key = normalizeSessionPath(nested.path).toLowerCase()
        if (knownWorkspacePaths.has(key) || seenNested.has(key)) continue
        seenNested.add(key)
        nestedCandidates.push({
          parent: workspace,
          nested,
          syntheticId: makeNestedLocalId(workspace.id, nested.path),
          repoKey: `${workspace.hostId ?? 'local'}::nested:${normalizeSessionPath(nested.path)}`
        })
      }
    }
    if (nestedCandidates.length > 0) {
      const nestedStatuses = await mapLimit(nestedCandidates, 4, async (candidate) => {
        try {
          return await scanLocalWorktreeStatus(
            {
              id: candidate.syntheticId,
              kind: 'worktree',
              name: candidate.nested.relativePath,
              project: null,
              projectId: null,
              path: candidate.nested.path,
              branch: null,
              hostId: candidate.parent.hostId
            },
            force
          )
        } catch {
          return null
        }
      })
      const nestedByParent = new Map<string, RepoSummary[]>()
      nestedCandidates.forEach((candidate, index) => {
        const status = nestedStatuses[index]
        const counts = countsFromLocalStatus(status)
        const dirtyTotal = status && !status.error ? status.total : 0
        const entry: WorktreeEntry = {
          id: candidate.syntheticId,
          name: candidate.nested.relativePath,
          path: normalizeSessionPath(candidate.nested.path),
          branch: shortBranch(status?.branch ?? null),
          isMain: true,
          isActive: false,
          hostId: candidate.parent.hostId,
          state: null,
          repoKey: candidate.repoKey,
          dirtyCount: dirtyTotal,
          ...(counts ? { counts } : {}),
          lastActivityAt: status ? Date.now() : null,
          workspaceKnown: true,
          remoteDiscovered: true,
          relevance: 'nested',
          autoExpand: dirtyTotal > 0,
          isSubmodule: candidate.nested.isSubmodule
        }
        const repo: RepoSummary = {
          key: candidate.repoKey,
          projectId: candidate.repoKey,
          name: candidate.nested.relativePath,
          hostId: candidate.parent.hostId,
          path: normalizeSessionPath(candidate.nested.path),
          main: entry,
          worktrees: [entry],
          totalChanges: dirtyTotal,
          branchSummary: entry.branch || (status && status.head ? status.head.slice(0, 8) : ''),
          relevance: 'nested'
        }
        const list = nestedByParent.get(candidate.parent.id) ?? []
        list.push(repo)
        nestedByParent.set(candidate.parent.id, list)
      })
      if (nestedByParent.size > 0) {
        const expandedRepos: RepoSummary[] = []
        const added = new Set<RepoSummary>()
        for (const repo of mainRepos) {
          expandedRepos.push(repo)
          for (const wt of repo.worktrees) {
            const children = nestedByParent.get(wt.id)
            if (children) {
              for (const child of children) {
                if (added.has(child)) continue
                added.add(child)
                expandedRepos.push(child)
              }
            }
          }
        }
        for (const list of nestedByParent.values()) {
          for (const child of list) {
            if (!added.has(child)) {
              added.add(child)
              expandedRepos.push(child)
            }
          }
        }
        mainRepos.splice(0, mainRepos.length, ...expandedRepos)
      }
    }
    const otherDirtyRows = gitWorktrees.filter((workspace) => {
      if (selectedIdsExpanded.has(workspace.id)) return false
      const status = statusByPath.get(workspace.path)
      return Boolean(status && !status.error && status.total > 0)
    })
    const otherDirtyRepos = attachCountsToLocalRepos(
      groupWorkspaces(otherDirtyRows, localProjects),
      statusByPath,
      'other'
    )
    for (const repo of otherDirtyRepos) {
      for (const wt of repo.worktrees) wt.autoExpand = false
    }
    return {
      repos: mainRepos,
      focusedWorkspaceId: effectiveFocusedId ?? null,
      scope: 'session',
      scopeLabel: sessionScopeLabel(resolved),
      selectedSessionKey: resolved.key ?? null,
      sessionChoices: resolved.choices.map(choiceSummary),
      ...(resolved.hint ? { sessionHint: resolved.hint } : {}),
      otherDirtyRepos,
      otherDirtyCount: otherDirtyRepos.length,
      ...(snapshot.errors.length > 0 ? {} : {})
    }
  }

  function syntheticRemoteWorktreeId(hostKey: string, path: string): string {
    return `remote-worktree:${hostKey}::${normalizeSessionPath(path)}`
  }

  function buildRemoteRepoSummary(
    group: RepoGroupRecord,
    mapping: TempRemoteHostConfig,
    hostLabel: string
  ): RepoSummary {
    const worktrees: WorktreeEntry[] = group.worktrees.map((record) => {
      const id = record.orcaWorkspaceId || syntheticRemoteWorktreeId(mapping.hostKey, record.path)
      const workspaceKnown = Boolean(record.orcaWorkspaceId) || record.workspaceKnown === true
      const isMain = record.path === group.path
      const counts = {
        staged: record.staged || 0,
        unstaged: record.unstaged || 0,
        untracked: record.untracked || 0,
        conflicted: record.conflicted || 0,
        total: record.total || 0
      }
      return {
        id,
        name:
          record.orcaDisplayName ||
          shortBranch(record.branch) ||
          normalizeSessionPath(record.path).split('/').filter(Boolean).pop() ||
          record.name,
        path: record.path,
        branch: shortBranch(record.branch),
        isMain,
        isActive: record.focused === true,
        hostId: mapping.matchHostId,
        state: null,
        repoKey: group.key,
        dirtyCount: counts.total,
        counts,
        lastActivityAt: record.lastActivityAt ?? null,
        workspaceKnown,
        remoteDiscovered: true,
        relevance: group.relevance,
        autoExpand:
          isMain &&
          group.relevance !== 'other' &&
          counts.total > 0 &&
          !record.focused,
        isLinkedWorktree: record.isLinkedWorktree,
        isSubmodule: record.isSubmodule
      }
    })
    const main = worktrees.find((entry) => entry.isMain) ?? worktrees[0] ?? null
    return {
      key: group.key,
      projectId: main?.id ? group.key : group.key,
      name: group.name,
      hostId: mapping.matchHostId,
      path: group.path,
      main,
      worktrees,
      hostLabel,
      totalChanges: group.totalChanges,
      branchSummary: group.branchSummary,
      relevance: group.relevance
    }
  }

  function buildRemotePlaceholderWorktree(
    row: SessionInventoryWorktree,
    mapping: TempRemoteHostConfig,
    repoKey: string,
    isMain: boolean,
    relevance: string
  ): WorktreeEntry {
    const rowPath = normalizeSessionPath(row.path)
    const branch = shortBranch(row.branch ?? null)
    return {
      id: row.worktreeId,
      name:
        row.displayName ||
        branch ||
        row.repo ||
        rowPath.split('/').filter(Boolean).pop() ||
        'worktree',
      path: rowPath,
      branch,
      isMain,
      isActive: false,
      hostId: mapping.matchHostId,
      state: null,
      repoKey,
      dirtyCount: 0,
      counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 },
      lastActivityAt: row.lastActivityAt ?? null,
      workspaceKnown: true,
      remoteDiscovered: false,
      relevance,
      autoExpand: false,
      isLinkedWorktree: !isMain
    }
  }

  function ensureRemotePlaceholderRepo(
    repos: RepoSummary[],
    row: SessionInventoryWorktree,
    mapping: TempRemoteHostConfig,
    hostLabel: string,
    relevance: string
  ): void {
    if (!row || !row.path) return
    const rowPath = normalizeSessionPath(row.path)
    if (isBotHomePath(rowPath)) return
    for (const repo of repos) {
      if (repo.worktrees.some((wt) => sessionPathEquals(wt.path, rowPath) || wt.id === row.worktreeId)) {
        return
      }
    }
    const repoName =
      row.repo ||
      row.displayName ||
      rowPath.split('/').filter(Boolean).pop() ||
      'repo'
    const existing = repos.find(
      (repo) => repo.name.toLowerCase() === repoName.toLowerCase()
    )
    if (existing) {
      existing.worktrees.push(
        buildRemotePlaceholderWorktree(row, mapping, existing.key, false, relevance)
      )
      return
    }
    const repoKey = `${mapping.hostKey}::${normalizeSessionPath(rowPath)}`
    const worktree = buildRemotePlaceholderWorktree(row, mapping, repoKey, true, relevance)
    repos.push({
      key: repoKey,
      projectId: repoKey,
      name: repoName,
      hostId: mapping.matchHostId,
      path: rowPath,
      main: worktree,
      worktrees: [worktree],
      hostLabel,
      totalChanges: 0,
      branchSummary: worktree.branch || row.displayName || '',
      relevance
    })
  }

  function buildRemotePlaceholderRepos(
    rows: SessionInventoryWorktree[],
    mapping: TempRemoteHostConfig,
    hostLabel: string,
    relevance = 'active'
  ): RepoSummary[] {
    const repos: RepoSummary[] = []
    for (const row of rows) ensureRemotePlaceholderRepo(repos, row, mapping, hostLabel, relevance)
    return repos
  }
  async function remoteReadTarget(input: {
    hostId?: HostId
    path: string
    workspaceId?: string
  }): Promise<RemoteReadResolution | null> {
    if (isLocalHostId(input.hostId)) return null
    return await remoteRouter.resolveReadTarget({
      hostId: input.hostId ?? null,
      path: input.path,
      workspaceId: input.workspaceId
    })
  }

  function remoteFailureReason(remote: RemoteReadResolution): string | null {
    if (remote.kind === 'legacy') return remoteUnsupportedMessage(remote.hostId)
    if (remote.kind === 'error') return formatRemoteError(remote.error)
    return null
  }

  function toHelperGitOpInput(input: GitOpInput): HelperGitOpInput {
    const { path: _path, workspaceId: _workspaceId, hostId: _hostId, ...op } = input
    return op as HelperGitOpInput
  }

  type RemoteDocumentTarget =
    | { kind: 'helper'; client: RemoteHelperClient }
    | { kind: 'legacy'; reason: string }
    | { kind: 'error'; reason: string }

  async function resolveRemoteDocumentTarget(input: {
    hostId?: HostId
    path: string
    workspaceId: string
  }): Promise<RemoteDocumentTarget> {
    const config = await remoteRouter.loadConfig()
    if (config.errors.length > 0) {
      return {
        kind: 'error',
        reason: formatRemoteError(new RemoteConfigError('invalid_config', config.errors.join('; ')))
      }
    }
    if (config.mode === 'standard') {
      return { kind: 'error', reason: standardModeMessage(input.hostId ?? 'the remote host') }
    }
    if (config.hosts.length === 0) {
      return { kind: 'legacy', reason: remoteHostNotice(input.hostId ?? 'remote') }
    }
    try {
      const resolved = await remoteRouter.resolveMappedWorkspace({
        hostId: input.hostId ?? null,
        path: input.path,
        workspaceId: input.workspaceId
      })
      return { kind: 'helper', client: resolved.client }
    } catch (error) {
      return { kind: 'error', reason: formatRemoteError(error) }
    }
  }

  function remoteFileRelPath(file: string, rootPath: string): string | null {
    if (!file || /[\x00-\x1f\x7f]/.test(file)) return null
    let value = file.replace(/\\/g, '/')
    const root = rootPath.replace(/\/+$/, '')
    if (value.startsWith('/')) {
      if (!value.startsWith(root + '/')) return null
      value = value.slice(root.length + 1)
    }
    const segments = value.split('/')
    if (segments.length === 0 || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
      return null
    }
    return segments.join('/')
  }

  interface FocusedWorkspaceContext {
    workspaceId?: string
    displayName?: string
    branch?: string
  }

  async function readFocusedWorkspaceContext(): Promise<FocusedWorkspaceContext> {
    try {
      const context = await orca.host.call('workspace.readContext')
      return {
        workspaceId: typeof context?.workspaceId === 'string' ? context.workspaceId : undefined,
        displayName: typeof context?.displayName === 'string' ? context.displayName : undefined,
        branch: typeof context?.branch === 'string' ? context.branch : undefined
      }
    } catch {
      return {}
    }
  }

  async function readFocusedWorkspaceId(): Promise<string | undefined> {
    return (await readFocusedWorkspaceContext()).workspaceId
  }

  function focusContextKey(context: FocusedWorkspaceContext | null | undefined): string {
    if (!context) return 'none'
    const workspaceId = typeof context.workspaceId === 'string' ? context.workspaceId : ''
    const displayName = typeof context.displayName === 'string' ? context.displayName : ''
    const branch = typeof context.branch === 'string' ? context.branch : ''
    if (!workspaceId && !displayName && !branch) return 'none'
    return `${workspaceId}|${displayName}|${branch}`
  }

  const PREVIEW_SETTING_KEYS = {
    reuseDiffTab: 'preview.reuseDiffTab',
    reuseGraphTab: 'preview.reuseGraphTab'
  } as const

  function parsePreviewConfig(values: unknown): PreviewConfig {
    const record =
      values && typeof values === 'object' && !Array.isArray(values)
        ? (values as Record<string, unknown>)
        : {}
    const boolIn = (value: unknown, fallback: boolean): boolean => {
      if (typeof value === 'boolean') return value
      if (value === 'false' || value === 0 || value === '0') return false
      if (value === 'true' || value === 1 || value === '1') return true
      return fallback
    }
    return {
      reuseDiffTab: boolIn(record[PREVIEW_SETTING_KEYS.reuseDiffTab], true),
      reuseGraphTab: boolIn(record[PREVIEW_SETTING_KEYS.reuseGraphTab], true)
    }
  }

  async function readPreviewConfig(): Promise<PreviewConfig> {
    try {
      return parsePreviewConfig(await orca.settings.get())
    } catch {
      return parsePreviewConfig(null)
    }
  }

  async function writePreviewConfig(
    input: PreviewConfigUpdate | undefined
  ): Promise<PreviewConfigOutput> {
    const current = await readPreviewConfig()
    if (!input || typeof input !== 'object') return current
    const updates: Array<[string, boolean]> = []
    if (typeof input.reuseDiffTab === 'boolean') {
      updates.push([PREVIEW_SETTING_KEYS.reuseDiffTab, input.reuseDiffTab])
    }
    if (typeof input.reuseGraphTab === 'boolean') {
      updates.push([PREVIEW_SETTING_KEYS.reuseGraphTab, input.reuseGraphTab])
    }
    if (updates.length === 0) return current
    try {
      for (const [key, value] of updates) {
        await orca.settings.set(key, value)
      }
      try {
        orca.panels.post('meta.changed', {})
      } catch {
        /* best effort: refresh open panels so they see the new preview toggles */
      }
      return { ...(await readPreviewConfig()), saved: true }
    } catch (error) {
      return { ...current, saved: false, error: errorMessage(error) }
    }
  }

  /** Returns the POSIX relative path of a remote repo nested inside a focused remote workspace root. */
  function remotePathRelative(parentRoot: string, childRoot: string): string | null {
    const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '')
    const parent = normalize(parentRoot)
    const child = normalize(childRoot)
    if (!parent.startsWith('/') || !child.startsWith('/')) return null
    if (child === parent) return ''
    if (!child.startsWith(parent + '/')) return null
    const rel = child.slice(parent.length + 1)
    const segments = rel.split('/')
    if (segments.length === 0 || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
      return null
    }
    return rel
  }

  type RemoteOpenPlan =
    | { mode: 'direct' }
    | { mode: 'bridge' }
    | { mode: 'blocked'; reason: string }

  /**
   * Decides how a remote Graph/Diff tab should be opened. A focused remote
   * workspace can open its own remote descriptor directly (its tab state is the
   * current view). Any other confirmed registered remote workspace must be
   * bridged into a local workspace so the tab is visible in the current Orca
   * window; `workspace.open` is unsupported for remote workspace ids, and
   * `editor.open` into an unfocused remote workspace creates a hidden tab.
   */
  async function planRemoteOpen(
    workspaceId: string,
    rootPath: string,
    hostId: HostId | undefined
  ): Promise<RemoteOpenPlan> {
    if (workspaceId.startsWith('remote-worktree:')) {
      // Discovered synthetic worktrees are not registered in Orca, so there is
      // no remote workspace tab state to write to. Bridge the Graph/Diff
      // descriptor into a local visible workspace instead; the editors fetch
      // data through the helper by hostId/path (synthetic workspaceId is fine).
      return { mode: 'bridge' }
    }
    const focusedWorkspaceId = await readFocusedWorkspaceId()
    if (focusedWorkspaceId === workspaceId) return { mode: 'direct' }
    const host = nonLocalHostId(hostId)
    if (host) {
      const known = await remoteRouter.isKnownRemoteWorkspace({
        hostId: host,
        path: rootPath,
        workspaceId
      })
      if (known) return { mode: 'bridge' }
    }
    return {
      mode: 'blocked',
      reason: `Remote workspace is not focused and was not confirmed as a registered remote workspace in this Orca window (workspace.open is unsupported for remote workspaces); focus ${workspaceId} in Orca or register its project and retry`
    }
  }

  interface BridgeHost {
    workspaceId: string
    localPath: string
    isBotHome: boolean
    needsOpen: boolean
  }

  interface FocusedRemoteHost {
    workspaceId: string
    remotePath: string
    /** Target repo path relative to the focused remote workspace root ('' when equal). */
    relFromHost: string
    /** Helper client scoped to the focused remote workspace root (used for preview descriptor verification/opening). */
    client?: RemoteHelperClient
  }

  function bridgeHostFromRow(row: WorkspaceRow, needsOpen: boolean): BridgeHost {
    return {
      workspaceId: row.id,
      localPath: localRealpath(row.path) ?? row.path,
      isBotHome: isBotHomePath(row.path),
      needsOpen
    }
  }

  /**
   * When the focused workspace is a remote project/view and the target remote
   * repo lives under that focused workspace root (including nested repos /
   * submodules), keep the descriptor inside the target repo but open it via
   * the focused remote workspace's relative path. This avoids jumping to a
   * local bot home/workspace and places the tab in the current project tab strip.
   */
  async function resolveFocusedRemoteHost(
    workspaceId: string,
    rootPath: string,
    hostId: HostId | undefined
  ): Promise<FocusedRemoteHost | null> {
    const focusedWorkspaceId = await readFocusedWorkspaceId()
    if (!focusedWorkspaceId || focusedWorkspaceId === workspaceId) return null
    const parsed = parseRemoteWorkspaceId(focusedWorkspaceId)
    if (!parsed) return null
    const relFromHost = remotePathRelative(parsed.path, rootPath)
    if (relFromHost === null) return null
    const host = nonLocalHostId(hostId)
    if (!host) return null
    const focusedTarget = await resolveRemoteDocumentTarget({
      hostId: host,
      path: parsed.path,
      workspaceId: focusedWorkspaceId
    })
    if (focusedTarget.kind !== 'helper') return null
    return { workspaceId: focusedWorkspaceId, remotePath: parsed.path, relFromHost, client: focusedTarget.client }
  }

  function botHomeMatchingFocusedContext(
    localRows: WorkspaceRow[],
    context: FocusedWorkspaceContext
  ): WorkspaceRow | undefined {
    const displayName = (context.displayName ?? '').trim()
    if (!displayName) return undefined
    return localRows.find((row) => {
      if (!isBotHomePath(row.path)) return false
      const basename = row.path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() ?? ''
      return row.name === displayName || basename === displayName
    })
  }

  const pluginWorkspaceRoot = (() => {
    try {
      if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url) {
        const root = nodePath.dirname(nodePath.dirname(fileURLToPath(import.meta.url)))
        return toPosixPath(localRealpath(root) ?? root).replace(/\/+$/, '').toLowerCase()
      }
    } catch {
      /* source location is optional in some test harnesses */
    }
    return ''
  })()
  const pluginWorkspaceName = (() => {
    if (!pluginWorkspaceRoot) return ''
    try {
      const parsed = JSON.parse(nodeFs.readFileSync(nodePath.join(pluginWorkspaceRoot, 'package.json'), 'utf8')) as {
        name?: unknown
      }
      return typeof parsed.name === 'string' ? parsed.name.trim() : ''
    } catch {
      return ''
    }
  })()

  function workspaceLooksLikePluginRepo(row: WorkspaceRow): boolean {
    const rowPath = toPosixPath(localRealpath(row.path) ?? row.path).replace(/\/+$/, '').toLowerCase()
    if (pluginWorkspaceRoot && rowPath) {
      if (
        rowPath === pluginWorkspaceRoot ||
        rowPath.startsWith(pluginWorkspaceRoot + '/') ||
        pluginWorkspaceRoot.startsWith(rowPath + '/')
      ) {
        return true
      }
    }
    if (!pluginWorkspaceName) return false
    const hints = [row.project, row.name, nodePath.basename(row.path.replace(/\\/g, '/'))]
    return hints.some((hint) => typeof hint === 'string' && hint.toLowerCase() === pluginWorkspaceName)
  }

  function isBusyLocalWorkspace(row: WorkspaceRow): boolean {
    const state = row.status?.state
    if (state === 'working' || state === 'permission') return true
    return typeof row.status?.terminalCount === 'number' && row.status.terminalCount > 0
  }

  /**
   * Picks the local workspace that hosts a bridged remote Graph/Diff descriptor
   * when the focused workspace cannot host it remotely.
   * - Focused local workspace wins (never switch workspaces).
   * - A bot home is used only when it is the explicitly focused workspace or
   *   when the focused bot-chat context's display name matches that bot home
   *   (never an unrelated/most-recent bot home such as bot-2/architectBot).
   * - For remote/project focus or other contexts, pick a non-bot local
   *   workspace, preferring one matching the focused remote project name, then
   *   by recent activity.
   */
  async function resolveBridgeHost(): Promise<
    { ok: true; host: BridgeHost } | { ok: false; reason: string }
  > {
    try {
      const listed = await orca.host.call('workspace.list', { includeStatus: true })
      const localRows = listed.workspaces.filter(
        (row) =>
          isLocalHostId(row.hostId) &&
          hasLocalPath(row.path) &&
          localIsDirectory(row.path)
      )
      const context = await readFocusedWorkspaceContext()
      const focusedWorkspaceId = context.workspaceId
      const focusedLocal = focusedWorkspaceId
        ? localRows.find((row) => row.id === focusedWorkspaceId)
        : undefined
      if (focusedLocal) return { ok: true, host: bridgeHostFromRow(focusedLocal, false) }
      const focusedRemote = focusedWorkspaceId ? parseRemoteWorkspaceId(focusedWorkspaceId) : null
      const remoteFocus = Boolean(
        focusedRemote ||
          (focusedWorkspaceId &&
            (focusedWorkspaceId.startsWith('remote-worktree:') || focusedWorkspaceId.includes('::/')))
      )
      if (!remoteFocus) {
        const activeBotHome = botHomeMatchingFocusedContext(localRows, context)
        if (activeBotHome) return { ok: true, host: bridgeHostFromRow(activeBotHome, true) }
      }
      const nonBotRows = localRows.filter((row) => !isBotHomePath(row.path))
      // Never hijack the window into the plugin's own development workspace
      // (or an arbitrarily busy local workspace); a dormant neutral workspace
      // is a safer bridge host than the most recently active one.
      const nonPluginRows = nonBotRows.filter((row) => !workspaceLooksLikePluginRepo(row))
      const idleRows = nonPluginRows.filter((row) => !isBusyLocalWorkspace(row))
      const hostPool = idleRows.length > 0 ? idleRows : nonPluginRows
      const ranked = [...hostPool].sort((left, right) => {
        const leftTime = left.status?.lastActivityAt ?? 0
        const rightTime = right.status?.lastActivityAt ?? 0
        if (leftTime !== rightTime) return leftTime - rightTime
        return left.path.localeCompare(right.path)
      })
      const projectHint = focusedRemote
        ? (focusedRemote.path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() ?? '')
        : ''
      const matchingProject = projectHint
        ? ranked.find((row) => {
            const basename = row.path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() ?? ''
            return basename === projectHint || row.project === projectHint || row.name === projectHint
          })
        : undefined
      const chosen = matchingProject ?? ranked[0]
      if (!chosen) {
        return {
          ok: false,
          reason:
            'No appropriate neutral local workspace is available to host the remote Graph/Diff tab in the current window; focus a local workspace first.'
        }
      }
      return { ok: true, host: bridgeHostFromRow(chosen, true) }
    } catch (error) {
      return {
        ok: false,
        reason: 'Cannot resolve a local workspace for the remote editor tab: ' + errorMessage(error)
      }
    }
  }

  /** Best-effort cleanup of stale bridge descriptors in a bot-home scratch folder. */
  function pruneStaleBridgeDescriptors(workspacePath: string, keepFile: string): void {
    try {
      const root = nodePath.join(workspacePath, '.orca-git-graph')
      if (!nodeFs.existsSync(root)) return
      const keep = nodePath.resolve(keepFile)
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
      const visit = (dir: string): void => {
        let entries: nodeFs.Dirent[]
        try {
          entries = nodeFs.readdirSync(dir, { withFileTypes: true })
        } catch {
          return
        }
        for (const entry of entries) {
          const full = nodePath.join(dir, entry.name)
          if (entry.isDirectory()) {
            visit(full)
            continue
          }
          if (nodePath.resolve(full) === keep) continue
          if (!/\.(?:orcg|orcdiff)$/i.test(entry.name)) continue
          try {
            if (nodeFs.statSync(full).mtimeMs < cutoff) nodeFs.rmSync(full, { force: true })
          } catch {
            /* best effort */
          }
        }
      }
      visit(root)
    } catch {
      /* best effort */
    }
  }

  async function revealBridgeTab(
    host: BridgeHost,
    relFile: string,
    activate = true
  ): Promise<{ ok: boolean; reason?: string }> {
    if (host.needsOpen) {
      try {
        await orca.host.call('workspace.open', { workspaceId: host.workspaceId })
      } catch (error) {
        return {
          ok: false,
          reason:
            'Cannot show local bridge workspace in Orca: ' + errorMessage(error)
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return await openEditorTabAndFocus(host.workspaceId, relFile, activate)
  }

  /**
   * Opens the editor tab and explicitly re-opens it once it exists so Orca's
   * openFile selection path activates/focuses that tab. `editor.open` alone can
   * leave a new tab in the background while remote runtime layouts sync (and
   * must also focus an already-open diff tab on re-click).
   *
   * Diff clicks always pass the stable preview descriptor path. Built-in Orca
   * Source Control (Orca 1.4.323) can pass `openDiff(..., { preview: true,
   * targetGroupId })`: a plain click replaces the preview (`isPreview`) tab in
   * the target/active group, while Ctrl/Cmd/Shift/Alt calls
   * `createEmptySplitGroup(..., 'right')` and opens a permanent tab there. The
   * renderer's `openDiff` store replaces/finds preview tabs only in the target
   * group (`OPn`/`nJ`), so a preview tab moved to another split group keeps its
   * old content while a new preview tab opens in the active group.
   *
   * Our supported surface is host `editor.open({ workspaceId, path })` and CLI
   * `orca file diff`: both dispatch through renderer `onOpenFileFromMobile` /
   * `onOpenDiffFromMobile`, which call `openFile`/`openDiff` without `preview`
   * or `targetGroupId` (CLI has no preview flag; `editor.open` has no preview
   * parameter), so those tabs are permanent. Orca's `openFile` still targets
   * the active editor group: if the reused preview tab moved to another split
   * group, Orca opens a new tab for the same path in the active group instead
   * of focusing the moved tab, and focus stays in the current group. The host
   * API (and `orca window list`) exposes no editor tab-to-group mapping, so
   * the moved tab still watches the shared preview descriptor and sees the
   * update — the closest approximation available without undocumented calls.
   */
  async function openEditorTabAndFocus(
    workspaceId: string,
    relativePath: string,
    activate = true
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    try {
      await orca.host.call('editor.open', { workspaceId, path: relativePath })
      if (activate) {
        // Second call targets the now-existing tab so Orca's openFile selection
        // activates/focuses it (including re-clicks of an existing diff tab).
        await orca.host.call('editor.open', { workspaceId, path: relativePath })
      }
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        reason: 'Cannot open editor tab: ' + (error instanceof Error ? error.message : String(error))
      }
    }
  }
  async function finishRemoteMetadataOpen(
    workspaceId: string,
    relFile: string,
    remotePath: string,
    client: RemoteHelperClient,
    activate = true
  ): Promise<{ opened: boolean; path?: string; reason?: string; visible?: boolean }> {
    try {
      const stat = await client.fileStat(relFile)
      if (!stat.exists || !stat.isFile) {
        return { opened: false, reason: `Remote metadata file does not exist: ${relFile}` }
      }
    } catch (error) {
      return { opened: false, reason: formatRemoteError(error) }
    }
    const focused = await openEditorTabAndFocus(workspaceId, relFile, activate)
    if (!focused.ok) return { opened: false, reason: focused.reason }
    return { opened: true, path: remotePath, visible: true }
  }

  /** Verifies a remotely written descriptor and opens it via the focused remote workspace. */
  async function finishFocusedRemoteMetadataOpen(
    focusedHost: FocusedRemoteHost,
    client: RemoteHelperClient,
    relFile: string,
    remoteFile: string,
    activate: boolean,
    fromFocusedRoot = false
  ): Promise<{ opened: boolean; path?: string; reason?: string; bridged?: boolean; bridgeWorkspaceId?: string; visible?: boolean }> {
    const verificationClient = fromFocusedRoot && focusedHost.client ? focusedHost.client : client
    try {
      const stat = await verificationClient.fileStat(relFile)
      if (!stat.exists || !stat.isFile) {
        return { opened: false, reason: `Remote metadata file does not exist: ${relFile}` }
      }
    } catch (error) {
      return { opened: false, reason: formatRemoteError(error) }
    }
    const relFromFocused = fromFocusedRoot || !focusedHost.relFromHost
      ? relFile
      : focusedHost.relFromHost
      ? `${focusedHost.relFromHost}/${relFile}`
      : relFile
    const opened = await openEditorTabAndFocus(focusedHost.workspaceId, relFromFocused, activate)
    if (!opened.ok) return { opened: false, reason: opened.reason }
    return {
      opened: true,
      path: remoteFile,
      bridged: true,
      bridgeWorkspaceId: focusedHost.workspaceId,
      visible: true
    }
  }

  async function openRemoteGraph(
    input: GraphOpenInput,
    host: string | undefined,
    rootPath: string
  ): Promise<GraphOpenOutput> {
    const previewConfig = await readPreviewConfig()
    const reuseGraphTab = previewConfig.reuseGraphTab
    const target = await resolveRemoteDocumentTarget({
      hostId: host as HostId,
      path: rootPath,
      workspaceId: input.workspaceId
    })
    if (target.kind !== 'helper') return { opened: false, reason: target.reason }
    const plan = await planRemoteOpen(input.workspaceId, rootPath, host ?? input.hostId)
    if (plan.mode === 'blocked') return { opened: false, reason: plan.reason }
    if (plan.mode === 'bridge') {
      const focusedRemoteHost = await resolveFocusedRemoteHost(
        input.workspaceId,
        rootPath,
        (host ?? input.hostId) as HostId | undefined
      )
      if (focusedRemoteHost) {
        try {
          const written = await target.client.writeGraphDocument({
            workspaceId: input.workspaceId,
            repoKey: input.repoKey,
            repoName: input.repoName,
            hostId: (host ?? input.hostId ?? 'local') as HostId,
            path: rootPath,
            branch: input.branch,
            reuseTab: reuseGraphTab,
            ...(reuseGraphTab ? { metadataRoot: focusedRemoteHost.remotePath } : {})
          })
          return await finishFocusedRemoteMetadataOpen(
            focusedRemoteHost,
            target.client,
            written.relFile,
            written.file,
            false,
            reuseGraphTab
          )
        } catch (error) {
          return { opened: false, reason: formatRemoteError(error) }
        }
      }
      const bridge = await resolveBridgeHost()
      if (!bridge.ok) return { opened: false, reason: bridge.reason }
      try {
        const bridgeLocalHost = localHost('local', bridge.host.workspaceId, bridge.host.localPath)
        const written = await writeGraphDocument(bridgeLocalHost, {
          workspaceId: input.workspaceId,
          repoKey: input.repoKey,
          repoName: input.repoName,
          hostId: (host ?? input.hostId ?? 'local') as HostId,
          path: rootPath,
          branch: input.branch,
          reuseTab: reuseGraphTab,
          repoRoot: rootPath
        })
        if (bridge.host.isBotHome) {
          pruneStaleBridgeDescriptors(bridge.host.localPath, written.file)
        }
        const revealed = await revealBridgeTab(bridge.host, written.relFile, false)
        if (!revealed.ok) return { opened: false, reason: revealed.reason }
        return {
          opened: true,
          path: written.file,
          bridged: true,
          bridgeWorkspaceId: bridge.host.workspaceId,
          visible: true
        }
      } catch (error) {
        return { opened: false, reason: errorMessage(error) }
      }
    }
    let written: Awaited<ReturnType<RemoteHelperClient['writeGraphDocument']>>
    try {
      written = await target.client.writeGraphDocument({
        workspaceId: input.workspaceId,
        repoKey: input.repoKey,
        repoName: input.repoName,
        hostId: host ?? input.hostId ?? null,
        path: rootPath,
        branch: input.branch,
        reuseTab: reuseGraphTab
      })
    } catch (error) {
      return { opened: false, reason: formatRemoteError(error) }
    }
    return await finishRemoteMetadataOpen(input.workspaceId, written.relFile, written.file, target.client, false)
  }

  async function openRemoteDiff(
    input: ScOpenDiffInput,
    host: string | undefined,
    rootPath: string
  ): Promise<ScOpenDiffOutput> {
    const previewConfig = await readPreviewConfig()
    const reuseDiffTab = previewConfig.reuseDiffTab
    const target = await resolveRemoteDocumentTarget({
      hostId: host as HostId,
      path: rootPath,
      workspaceId: input.workspaceId
    })
    if (target.kind !== 'helper') return { opened: false, reason: target.reason }
    const plan = await planRemoteOpen(input.workspaceId, rootPath, host ?? input.hostId)
    if (plan.mode === 'blocked') return { opened: false, reason: plan.reason }
    if (plan.mode === 'bridge') {
      const focusedRemoteHost = await resolveFocusedRemoteHost(
        input.workspaceId,
        rootPath,
        (host ?? input.hostId) as HostId | undefined
      )
      if (focusedRemoteHost) {
        try {
          const written = await target.client.writeDiffDocument({
            workspaceId: input.workspaceId,
            ...(input.repoKey !== undefined ? { repoKey: input.repoKey } : {}),
            ...(input.repoName !== undefined ? { repoName: input.repoName } : {}),
            ...(host !== undefined || input.hostId !== undefined
              ? { hostId: (host ?? input.hostId) as HostId }
              : {}),
            path: rootPath,
            file: input.file,
            staged: Boolean(input.staged),
            ...(input.commit
              ? { base: input.base ?? null, commit: input.commit }
              : input.base !== undefined
                ? { base: input.base }
                : {}),
            reuseTab: reuseDiffTab,
            ...(reuseDiffTab ? { metadataRoot: focusedRemoteHost.remotePath } : {})
          })
          return await finishFocusedRemoteMetadataOpen(
            focusedRemoteHost,
            target.client,
            written.relFile,
            written.file,
            true,
            reuseDiffTab
          )
        } catch (error) {
          return { opened: false, reason: formatRemoteError(error) }
        }
      }
      const bridge = await resolveBridgeHost()
      if (!bridge.ok) return { opened: false, reason: bridge.reason }
      try {
        const bridgeLocalHost = localHost('local', bridge.host.workspaceId, bridge.host.localPath)
        const written = await writeDiffDocument(bridgeLocalHost, {
          workspaceId: input.workspaceId,
          ...(input.repoKey !== undefined ? { repoKey: input.repoKey } : {}),
          ...(input.repoName !== undefined ? { repoName: input.repoName } : {}),
          ...(host !== undefined || input.hostId !== undefined
            ? { hostId: (host ?? input.hostId) as HostId }
            : {}),
          path: rootPath,
          file: input.file,
          staged: Boolean(input.staged),
          ...(input.commit
            ? { base: input.base ?? null, commit: input.commit }
            : input.base !== undefined
              ? { base: input.base }
              : {}),
          reuseTab: reuseDiffTab,
          repoRoot: rootPath
        })
        if (bridge.host.isBotHome) {
          pruneStaleBridgeDescriptors(bridge.host.localPath, written.file)
        }
        const revealed = await revealBridgeTab(bridge.host, written.relFile)
        if (!revealed.ok) return { opened: false, reason: revealed.reason }
        return {
          opened: true,
          path: written.file,
          bridged: true,
          bridgeWorkspaceId: bridge.host.workspaceId,
          visible: true
        }
      } catch (error) {
        return { opened: false, reason: errorMessage(error) }
      }
    }
    let written: Awaited<ReturnType<RemoteHelperClient['writeDiffDocument']>>
    try {
      written = await target.client.writeDiffDocument({
        workspaceId: input.workspaceId,
        ...(input.repoKey !== undefined ? { repoKey: input.repoKey } : {}),
        ...(input.repoName !== undefined ? { repoName: input.repoName } : {}),
        ...(host !== undefined || input.hostId !== undefined ? { hostId: host ?? input.hostId ?? null } : {}),
        path: rootPath,
        file: input.file,
        staged: Boolean(input.staged),
        ...(input.commit
          ? { base: input.base ?? null, commit: input.commit }
          : input.base !== undefined
            ? { base: input.base }
            : {}),
        reuseTab: reuseDiffTab
      })
    } catch (error) {
      return { opened: false, reason: formatRemoteError(error) }
    }
    return await finishRemoteMetadataOpen(input.workspaceId, written.relFile, written.file, target.client)
  }

  async function openRemoteFile(
    workspaceId: string,
    relativeOrAbsolutePath: string,
    hostId: string | undefined,
    rootPath: string
  ): Promise<{ opened: boolean; reason?: string }> {
    const config = await remoteRouter.loadConfig()
    if (config.errors.length > 0) {
      return {
        opened: false,
        reason: formatRemoteError(new RemoteConfigError('invalid_config', config.errors.join('; ')))
      }
    }
    if (config.mode === 'standard') {
      return { opened: false, reason: standardModeMessage(hostId ?? 'the remote host') }
    }
    if (config.hosts.length === 0) {
      return { opened: false, reason: remoteHostNotice(hostId ?? 'remote') }
    }
    const rel = remoteFileRelPath(relativeOrAbsolutePath, rootPath)
    if (!rel) return { opened: false, reason: `Invalid remote file path: ${relativeOrAbsolutePath}` }
    if (workspaceId.startsWith('remote-worktree:')) {
      return {
        opened: false,
        reason: `Remote repository is not registered as an Orca workspace in this window (discovered worktree ${workspaceId}); Open File regular file tabs are not supported for unregistered remote repositories. Use the Git Graph/Diff bridge tabs for repository data or register/focus its project in Orca first (workspace.open is unsupported for remote workspaces)`
      }
    }
    let resolved: Awaited<ReturnType<RemoteRouter['resolveMappedWorkspace']>>
    try {
      resolved = await remoteRouter.resolveMappedWorkspace({
        hostId: hostId ?? null,
        path: rootPath,
        workspaceId
      })
    } catch (error) {
      return { opened: false, reason: formatRemoteError(error) }
    }
    try {
      const stat = await resolved.client.fileStat(rel)
      if (!stat.exists || !stat.isFile) {
        return { opened: false, reason: `Remote file does not exist: ${rel}` }
      }
    } catch (error) {
      return { opened: false, reason: formatRemoteError(error) }
    }
    const plan = await planRemoteOpen(workspaceId, rootPath, hostId ?? resolved.mapping.matchHostId)
    if (plan.mode === 'blocked') return { opened: false, reason: plan.reason }
    if (plan.mode === 'bridge') {
      return {
        opened: false,
        reason:
          'Remote workspace is not focused; Open File cannot show a regular file tab in the current window without switching workspaces. Use the Git Diff tab (Changes or commit file) to view this file here, or focus the remote worktree first.'
      }
    }
    try {
      await orca.host.call('editor.open', { workspaceId, path: rel })
    } catch (error) {
      return {
        opened: false,
        reason: 'Cannot open editor tab: ' + (error instanceof Error ? error.message : String(error))
      }
    }
    return { opened: true }
  }

  async function fetchRepos(input?: MetaWorkspacesInput): Promise<MetaWorkspacesOutput> {
    const [workspaces, projects] = await Promise.all([
      orca.host.call('workspace.list', { includeStatus: true }),
      orca.host.call('project.list')
    ])
    let focusedWorkspaceId: string | undefined
    let focusedContext: { branch?: string; displayName?: string } | null = null
    try {
      const context = await orca.host.call('workspace.readContext')
      focusedWorkspaceId = context?.workspaceId
      focusedContext = context ? { branch: context.branch, displayName: context.displayName } : null
    } catch {
      focusedWorkspaceId = undefined
    }

    const allWorkspaces = workspaces.workspaces
    const buildLocalResult = (): MetaWorkspacesOutput => {
      const localWorkspaces = allWorkspaces.filter(
        (workspace) => isLocalHostId(workspace.hostId) && hasLocalPath(workspace.path)
      )
      const localProjects = projects.projects.filter((project) => isLocalHostId(project.hostId))
      const scoped = filterWorkspacesForScope(localWorkspaces, localProjects, {
        focusedWorkspaceId,
        workspaceId: input?.workspaceId,
        projectId: input?.projectId,
        hostId: input?.hostId,
        repoKey: input?.repoKey,
        scope: input?.scope === 'all' ? 'all' : input?.scope === 'current' ? 'current' : undefined
      })
      let effectiveFocusedId = focusedWorkspaceId
      const focusedInScope = Boolean(
        effectiveFocusedId && scoped.workspaces.some((workspace) => workspace.id === effectiveFocusedId)
      )
      if (!focusedInScope) {
        let working = scoped.workspaces.find(
          (workspace) =>
            workspace.status &&
            (workspace.status.state === 'working' || workspace.status.state === 'permission')
        )
        if (!working) {
          let latestActivity = 0
          for (const workspace of scoped.workspaces) {
            const activity = workspace.status?.lastActivityAt
            if (typeof activity !== 'number' || !Number.isFinite(activity)) continue
            if (activity > latestActivity) {
              latestActivity = activity
              working = workspace
            }
          }
        }
        if (working) effectiveFocusedId = working.id
      }
      const repos = groupWorkspaces(scoped.workspaces, scoped.projects, effectiveFocusedId)
      return { repos, focusedWorkspaceId: effectiveFocusedId ?? null, scope: scoped.mode }
    }

    const focusedRow0 = focusedWorkspaceId
      ? allWorkspaces.find((workspace) => workspace.id === focusedWorkspaceId)
      : undefined
    const focusedLocalPath =
      focusedRow0 && isLocalHostId(focusedRow0.hostId) && hasLocalPath(focusedRow0.path)
        ? focusedRow0.path
        : undefined
    const localWorkspacesForSession = allWorkspaces.filter(
      (workspace) => isLocalHostId(workspace.hostId) && hasLocalPath(workspace.path)
    )
    const localProjectsForSession = projects.projects.filter((project) => isLocalHostId(project.hostId))
    const cliAvailable = remoteRouter.isSessionInventoryAvailable()
    const explicitSession =
      input?.scope === 'session' ||
      input?.scope === 'modified' ||
      input?.sessionKey !== undefined
    const sessionEligible =
      input?.scope !== 'current' &&
      input?.scope !== 'all' &&
      (explicitSession ||
        cliAvailable ||
        Boolean(deps.cliProbe) ||
        (focusedLocalPath ? isBotHomePath(focusedLocalPath) : false) ||
        (Boolean(focusedWorkspaceId) && !focusedRow0))

    if (sessionEligible) {
      const config = await remoteRouter.loadConfig()
      if (config.errors.length === 0) {
        let rawSettings: Record<string, unknown> = {}
        try {
          const values = await orca.settings.get()
          if (values && typeof values === 'object' && !Array.isArray(values)) {
            rawSettings = values as Record<string, unknown>
          }
        } catch {
          rawSettings = {}
        }
        const sessionSettings = parseSessionScopeSettings(rawSettings)
        const snapshot = await remoteRouter.collectSessionInventories(config, {
          fresh: Boolean(input?.refresh)
        })
        if (snapshot.cliAvailable || explicitSession || Boolean(deps.cliProbe)) {
          const envNameById = new Map(snapshot.environments.map((env) => [env.id, env.name]))
          const mappings: SessionMappingInfo[] = config.hosts.map((host) => {
            const envId = remoteEnvironmentId(host.matchHostId)
            return {
              hostKey: host.hostKey,
              hostId: host.matchHostId,
              hostLabel: envId ? envNameById.get(envId) ?? host.matchHostId : host.matchHostId,
              environmentId: envId,
              pathPrefix: host.pathPrefix,
              allowRoots: host.allowRoots
            }
          })
          const extraScopeRoots = [...sessionSettings.extraRoots]
          let selectedKey = input?.sessionKey
          let scopeRootError: string | null = null
          if (input?.scopeRoot) {
            const normalizedRoot = normalizeSessionPath(input.scopeRoot)
            if (!isSafeScopeRootPath(normalizedRoot)) {
              scopeRootError = '作用域根无效：必须是 allowRoots 内的绝对 POSIX 路径（不能是 /、/home 或 .orca 内部路径）'
            } else {
              const matching = mappings.find(
                (mapping) =>
                  sessionPathInside(normalizedRoot, mapping.pathPrefix) &&
                  mapping.allowRoots.some((allowed) => sessionPathInside(normalizedRoot, allowed))
              )
              if (matching) {
                extraScopeRoots.push({ hostKey: matching.hostKey, path: normalizedRoot })
                selectedKey = `root:${matching.hostKey}:${normalizedRoot}`
              } else {
                scopeRootError = '作用域根不在已配置的远程映射 pathPrefix/allowRoots 内'
              }
            }
          }
          const localWorkspaceRowsForResolution = localWorkspacesForSession.map((workspace) => ({
            ...workspace,
            lastActivityAt:
              typeof workspace.status?.lastActivityAt === 'number'
                ? workspace.status.lastActivityAt
                : null
          }))
          const resolved = resolveSession({
            now: Date.now(),
            focusedWorkspaceId: focusedWorkspaceId ?? null,
            focusedLocalPath,
            localWorkspaceRows: localWorkspaceRowsForResolution,
            localProjects: localProjectsForSession,
            mappings,
            inventories: snapshot.inventories,
            selectedKey,
            extraScopeRoots
          })
          const sessionChoices: SessionChoiceSummary[] = resolved.choices.map(choiceSummary)
          if (scopeRootError) {
            return {
              repos: [],
              focusedWorkspaceId: focusedWorkspaceId ?? null,
              scope: 'session',
              scopeLabel: '会话 · 自定义作用域根',
              selectedSessionKey: null,
              sessionChoices,
              sessionHint: scopeRootError
            }
          }
          if (resolved.hostKey === 'local') {
            const localResult = await buildLocalSessionResult(
              resolved,
              snapshot,
              input,
              localWorkspacesForSession,
              localProjectsForSession,
              focusedWorkspaceId
            )
            if (localResult) {
              localResult.sessionChoices = sessionChoices
              return localResult
            }
            if (resolved.groupName) {
              return {
                repos: [],
                focusedWorkspaceId: focusedWorkspaceId ?? null,
                scope: 'session',
                scopeLabel: sessionScopeLabel(resolved),
                selectedSessionKey: resolved.key ?? null,
                sessionChoices,
                sessionHint:
                  resolved.hint ??
                  `群聊「${resolved.groupName}」暂无关联代码工作区；成员创建或关联 worktree 后会显示`,
                otherDirtyRepos: [],
                otherDirtyCount: 0,
                otherRecentRepos: [],
                otherRecentCount: 0
              }
            }
            if (explicitSession) {
              return {
                repos: [],
                focusedWorkspaceId: focusedWorkspaceId ?? null,
                scope: 'session',
                scopeLabel: sessionScopeLabel(resolved),
                selectedSessionKey: resolved.key ?? null,
                sessionChoices,
                sessionHint:
                  resolved.hint ??
                  (focusedLocalPath && isBotHomePath(focusedLocalPath)
                    ? '当前会话尚无未提交修改'
                    : '当前会话没有可展示的工作区')
              }
            }
            const legacy = buildLocalResult()
            return {
              ...legacy,
              sessionChoices,
              selectedSessionKey: resolved.key ?? null,
              ...(resolved.hint ? { sessionHint: resolved.hint } : {})
            }
          }
          if (resolved.hostKey) {
            const mapping = config.hosts.find((host) => host.hostKey === resolved.hostKey)
            const mappingInfo = mappings.find((entry) => entry.hostKey === resolved.hostKey)
            if (!mapping || !mappingInfo) {
              if (resolved.groupName) {
                return {
                  repos: [],
                  focusedWorkspaceId: focusedWorkspaceId ?? null,
                  scope: 'session',
                  scopeLabel: sessionScopeLabel(resolved),
                  selectedSessionKey: resolved.key ?? null,
                  sessionChoices,
                  sessionHint: `群聊「${resolved.groupName}」暂时无法解析远程映射`,
                  otherDirtyRepos: [],
                  otherDirtyCount: 0,
                  otherRecentRepos: [],
                  otherRecentCount: 0
                }
              }
              const legacy = buildLocalResult()
              return {
                ...legacy,
                sessionChoices,
                selectedSessionKey: resolved.key ?? null,
                ...(resolved.hint ? { sessionHint: resolved.hint } : {})
              }
            }
            if (config.mode === 'standard') {
              return {
                repos: [],
                focusedWorkspaceId: focusedWorkspaceId ?? null,
                scope: 'remote-host',
                remoteHostId: mapping.matchHostId,
                notice: standardModeMessage(mapping.matchHostId),
                scopeLabel: sessionScopeLabel(resolved),
                selectedSessionKey: resolved.key ?? null,
                sessionChoices
              }
            }
            const hostInventoryEarly = snapshot.inventories.find(
              (host) => host.hostKey === mapping.hostKey
            )
            const inventoryRowsEarly = hostInventoryEarly?.worktrees ?? []
            const hostLabel = mappingInfo.hostLabel ?? mapping.matchHostId
            const roots = resolved.scopeRoots.filter(
              (root) =>
                isSafeScopeRootPath(root) &&
                sessionPathInside(root, mapping.pathPrefix) &&
                mapping.allowRoots.some((allowed) => sessionPathInside(root, allowed))
            )
            const isGroupSession = Boolean(resolved.groupName)
            const selectedGroupRows = isGroupSession
              ? inventoryRowsEarly.filter(
                  (row) =>
                    Boolean(row.path) &&
                    !row.botHome &&
                    !isBotHomePath(row.path) &&
                    (resolved.activeWorktreeIds.includes(row.worktreeId) ||
                      resolved.activeWorktrees.some((path) => sessionPathEquals(path, row.path)))
                )
              : []
            if (roots.length === 0) {
              if (resolved.groupName) {
                const placeholderRepos = buildRemotePlaceholderRepos(
                  selectedGroupRows,
                  mapping,
                  hostLabel,
                  'active'
                )
                return {
                  repos: placeholderRepos,
                  focusedWorkspaceId: resolved.groupHomeWorktreeId ?? focusedWorkspaceId ?? null,
                  scope: 'session',
                  scopeLabel: sessionScopeLabel(resolved),
                  selectedSessionKey: resolved.key ?? null,
                  sessionChoices,
                  ...(placeholderRepos.length === 0
                    ? {
                        sessionHint: `群聊「${resolved.groupName}」暂无关联代码工作区；成员创建或关联 worktree 后会显示`
                      }
                    : {}),
                  otherDirtyRepos: [],
                  otherDirtyCount: 0,
                  otherRecentRepos: [],
                  otherRecentCount: 0
                }
              }
              const focusedParsedFallback = focusedWorkspaceId
                ? parseRemoteWorkspaceId(focusedWorkspaceId)
                : null
              const candidatePaths = [
                focusedParsedFallback?.path,
                ...resolved.baseWorkspaces,
                ...resolved.activeWorktrees,
                focusedLocalPath
              ].filter((path): path is string => Boolean(path))
              let focusedInventoryRow = inventoryRowsEarly.find(
                (row) => Boolean(focusedWorkspaceId) && row.worktreeId === focusedWorkspaceId
              )
              if (!focusedInventoryRow) {
                focusedInventoryRow = inventoryRowsEarly.find(
                  (row) =>
                    !row.botHome &&
                    Boolean(row.path) &&
                    candidatePaths.some((path) => sessionPathEquals(row.path, path))
                )
              }
              if (focusedInventoryRow && focusedInventoryRow.path && !focusedInventoryRow.botHome) {
                const rowPath = normalizeSessionPath(focusedInventoryRow.path)
                const repoName =
                  focusedInventoryRow.repo ||
                  focusedInventoryRow.displayName ||
                  rowPath.split('/').filter(Boolean).pop() ||
                  'repo'
                const rowBranch = shortBranch(focusedInventoryRow.branch ?? null)
                const rowWorktreeName =
                  focusedInventoryRow.displayName || rowBranch || repoName
                const rowRepoKey = `${mapping.hostKey}::${rowPath}`
                const worktree: WorktreeEntry = {
                  id: focusedInventoryRow.worktreeId,
                  name: rowWorktreeName,
                  path: rowPath,
                  branch: rowBranch,
                  isMain: true,
                  isActive: true,
                  hostId: mapping.matchHostId,
                  state: null,
                  repoKey: rowRepoKey,
                  dirtyCount: 0,
                  counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 },
                  lastActivityAt: focusedInventoryRow.lastActivityAt ?? null,
                  workspaceKnown: true,
                  remoteDiscovered: false,
                  relevance: 'focused',
                  autoExpand: false
                }
                const focusedRepo: RepoSummary = {
                  key: rowRepoKey,
                  projectId: rowRepoKey,
                  name: repoName,
                  hostId: mapping.matchHostId,
                  path: rowPath,
                  main: worktree,
                  worktrees: [worktree],
                  hostLabel,
                  totalChanges: 0,
                  branchSummary: rowBranch || focusedInventoryRow.displayName || '',
                  relevance: 'focused'
                }
                return {
                  repos: [focusedRepo],
                  focusedWorkspaceId: focusedInventoryRow.worktreeId,
                  scope: 'session',
                  scopeLabel: sessionScopeLabel(resolved),
                  selectedSessionKey: resolved.key ?? null,
                  sessionChoices,
                  otherDirtyRepos: [],
                  otherDirtyCount: 0,
                  otherRecentRepos: [],
                  otherRecentCount: 0
                }
              }
              return {
                repos: [],
                focusedWorkspaceId: focusedWorkspaceId ?? null,
                scope: 'session',
                scopeLabel: sessionScopeLabel(resolved),
                selectedSessionKey: resolved.key ?? null,
                sessionChoices,
                sessionHint:
                  resolved.hint ??
                  '未识别到会话工作区：请选择会话/作用域根，或在插件设置 sessionScope.extraRoots 中配置远程 scope root'
              }
            }
            const focusedParsed = focusedWorkspaceId
              ? parseRemoteWorkspaceId(focusedWorkspaceId)
              : null
            const focusedPaths = [focusedParsed?.path, focusedLocalPath].filter(
              (path): path is string => Boolean(path)
            )
            const knownPaths = [
              ...resolved.activeWorktrees,
              ...resolved.baseWorkspaces,
              ...focusedPaths
            ].filter(
              (path) =>
                isSafeScopeRootPath(path) &&
                sessionPathInside(path, mapping.pathPrefix) &&
                mapping.allowRoots.some((allowed) => sessionPathInside(path, allowed))
            )
            const started = Date.now()
            const batch = await remoteRouter.discoverRemoteRepos(mapping, {
              roots,
              knownPaths: [...new Set(knownPaths.map((path) => normalizeSessionPath(path)))],
              fresh: Boolean(input?.refresh),
              maxDepth: 4,
              limit: 200,
              timeoutMs: 9000
            })
            const durationMs = Date.now() - started
            if (batch.error && !batch.discovery) {
              if (resolved.groupName) {
                return {
                  repos: buildRemotePlaceholderRepos(selectedGroupRows, mapping, hostLabel, 'active'),
                  focusedWorkspaceId: resolved.groupHomeWorktreeId ?? focusedWorkspaceId ?? null,
                  scope: 'session',
                  scopeLabel: sessionScopeLabel(resolved),
                  selectedSessionKey: resolved.key ?? null,
                  sessionChoices,
                  sessionHint: batch.error,
                  notice: batch.error,
                  otherDirtyRepos: [],
                  otherDirtyCount: 0,
                  otherRecentRepos: [],
                  otherRecentCount: 0
                }
              }
              return {
                repos: [],
                focusedWorkspaceId: focusedWorkspaceId ?? null,
                scope: 'session',
                scopeLabel: sessionScopeLabel(resolved),
                selectedSessionKey: resolved.key ?? null,
                sessionChoices,
                sessionHint: batch.error,
                notice: batch.error,
                remoteDiscovery: {
                  mappings: [
                    {
                      hostKey: mapping.hostKey,
                      hostLabel,
                      roots,
                      discovered: 0,
                      truncated: false,
                      durationMs,
                      error: batch.error
                    }
                  ],
                  durationMs
                }
              }
            }
            const hostInventory = hostInventoryEarly
            const inventoryRows = hostInventory?.worktrees ?? []
            const rowByPath = new Map<string, (typeof inventoryRows)[number]>()
            for (const row of inventoryRows) {
              if (row.path) rowByPath.set(normalizeSessionPath(row.path).toLowerCase(), row)
            }
            const statusByPath = new Map<string, HelperRepoStatus>()
            for (const status of batch.status?.results ?? []) {
              statusByPath.set(normalizeSessionPath(status.path), status)
            }
            const groupPathKeys = new Set(
              selectedGroupRows.map((row) => normalizeSessionPath(row.path).toLowerCase())
            )
            const groupCanonicalKeys = isGroupSession ? new Set<string>() : null
            if (groupCanonicalKeys) {
              for (const entry of batch.discovery?.repos ?? []) {
                if (groupPathKeys.has(normalizeSessionPath(entry.path).toLowerCase())) {
                  groupCanonicalKeys.add(normalizeSessionPath(entry.canonicalRepoRoot).toLowerCase())
                }
              }
            }
            const records: DiscoveredRepoRecord[] = []
            for (const entry of batch.discovery?.repos ?? []) {
              const normalizedPath = normalizeSessionPath(entry.path)
              if (groupCanonicalKeys) {
                const entryCanonical = normalizeSessionPath(entry.canonicalRepoRoot).toLowerCase()
                if (
                  !groupPathKeys.has(normalizedPath.toLowerCase()) &&
                  !groupCanonicalKeys.has(entryCanonical)
                ) {
                  continue
                }
              }
              const status = statusByPath.get(normalizedPath)
              const row = rowByPath.get(normalizedPath.toLowerCase())
              const isFocused = focusedPaths.some((path) => sessionPathEquals(path, normalizedPath))
              const isActive = resolved.activeWorktrees.some((path) =>
                sessionPathEquals(path, normalizedPath)
              )
              const knownFocusedId = Boolean(
                focusedWorkspaceId &&
                  focusedParsed &&
                  sessionPathEquals(focusedParsed.path, normalizedPath) &&
                  focusedWorkspaceId.includes('::/')
              )
              const rowPathMatches = Boolean(row && !row.botHome && sessionPathEquals(row.path, normalizedPath))
              records.push({
                hostKey: mapping.hostKey,
                hostId: mapping.matchHostId,
                path: normalizedPath,
                canonicalRepoRoot: normalizeSessionPath(entry.canonicalRepoRoot),
                commonGitDir: normalizeSessionPath(entry.commonGitDir),
                name: entry.name,
                isLinkedWorktree: entry.isLinkedWorktree,
                isSubmodule: entry.isSubmodule,
                branch: status?.branch ?? null,
                head: status?.head ?? null,
                detached: status?.detached ?? false,
                upstream: status?.upstream ?? null,
                ahead: status?.ahead ?? 0,
                behind: status?.behind ?? 0,
                staged: status?.staged ?? 0,
                unstaged: status?.unstaged ?? 0,
                untracked: status?.untracked ?? 0,
                conflicted: status?.conflicted ?? 0,
                total: status?.total ?? 0,
                ...(status?.error ? { error: status.error } : {}),
                lastCommitAt: entry.lastCommitAt,
                lastRefCommitAt: entry.lastRefCommitAt,
                lastActivityAt: entry.lastActivityAt,
                scopeRoot: normalizeSessionPath(entry.scopeRoot),
                orcaWorkspaceId: rowPathMatches ? row?.worktreeId ?? null : null,
                orcaDisplayName: rowPathMatches ? row?.displayName ?? null : null,
                orcaRepoName: rowPathMatches ? row?.repo ?? null : null,
                orcaLastActivityAt: rowPathMatches ? row?.lastActivityAt ?? null : null,
                workspaceKnown: rowPathMatches || knownFocusedId,
                focused: isFocused,
                active: isActive
              })
            }
            const classification = classifyDiscoveredRepos(records, {
              now: Date.now(),
              windowMs: sessionSettings.windowMs,
              maxRepos: sessionSettings.maxRepos,
              focusedPaths,
              activePaths: resolved.activeWorktrees
            })
            const mainRepos = classification.main.map((group) =>
              buildRemoteRepoSummary(group, mapping, hostLabel)
            )
            if (isGroupSession) {
              for (const row of selectedGroupRows) {
                ensureRemotePlaceholderRepo(mainRepos, row, mapping, hostLabel, 'active')
              }
            }
            const otherDirtyRepos = classification.otherDirty.map((group) => {
              const repo = buildRemoteRepoSummary(group, mapping, hostLabel)
              for (const wt of repo.worktrees) {
                wt.autoExpand = false
                wt.relevance = 'other'
              }
              return repo
            })
            const otherRecentRepos = classification.otherRecent.map((group) => {
              const repo = buildRemoteRepoSummary(group, mapping, hostLabel)
              for (const wt of repo.worktrees) {
                wt.autoExpand = false
                wt.relevance = 'recent'
              }
              return repo
            })
            const activeWorktreeId =
              mainRepos
                .flatMap((repo) => repo.worktrees)
                .find((worktree) => worktree.isActive)?.id ?? null
            const hints: string[] = []
            if (resolved.hint) hints.push(resolved.hint)
            if (batch.error) hints.push(batch.error)
            return {
              repos: mainRepos,
              focusedWorkspaceId: isGroupSession
                ? resolved.groupHomeWorktreeId ?? activeWorktreeId ?? focusedWorkspaceId ?? null
                : activeWorktreeId ?? focusedWorkspaceId ?? null,
              scope: 'session',
              scopeLabel: sessionScopeLabel(resolved),
              selectedSessionKey: resolved.key ?? null,
              sessionChoices,
              ...(hints.length > 0 ? { sessionHint: hints.join('；') } : {}),
              remoteDiscovery: {
                mappings: [
                  {
                    hostKey: mapping.hostKey,
                    hostLabel,
                    roots,
                    discovered: batch.discovery?.repos.length ?? 0,
                    truncated: Boolean(batch.discovery?.truncated || classification.truncated),
                    durationMs,
                    ...(batch.error ? { error: batch.error } : {})
                  }
                ],
                durationMs
              },
              otherDirtyRepos,
              otherDirtyCount: otherDirtyRepos.length,
              otherRecentRepos,
              otherRecentCount: otherRecentRepos.length
            }
          }
          if (explicitSession) {
            const legacy = buildLocalResult()
            return {
              ...legacy,
              sessionChoices,
              selectedSessionKey: resolved.key ?? null,
              sessionHint:
                resolved.hint ??
                '未识别到会话工作区：请选择会话/作用域根，或在插件设置 sessionScope.extraRoots 中配置远程 scope root'
            }
          }
        }
      }
    }

    const explicitRemoteHost = (() => {
      if (!input) return null
      if (input.workspaceId) {
        const row = allWorkspaces.find((workspace) => workspace.id === input.workspaceId)
        const host = nonLocalHostId(row ? row.hostId : input.hostId)
        if (host) return host
      }
      if (input.hostId) {
        const host = nonLocalHostId(input.hostId)
        if (host) return host
      }
      if (input.repoKey) {
        const sep = input.repoKey.indexOf('::')
        const host = sep >= 0 ? input.repoKey.slice(0, sep) : ''
        if (host && !isLocalHostId(host)) return host
      }
      return null
    })()
    const hasExplicitTarget = Boolean(input?.workspaceId || input?.projectId || input?.repoKey)
    const focusedRow = focusedWorkspaceId
      ? allWorkspaces.find((workspace) => workspace.id === focusedWorkspaceId)
      : undefined
    let remoteHost = explicitRemoteHost
    if (!remoteHost && !hasExplicitTarget && focusedWorkspaceId) {
      remoteHost = nonLocalHostId(focusedRow?.hostId)
    }
    const focusedSynthetic =
      focusedWorkspaceId && !focusedRow ? parseRemoteWorkspaceId(focusedWorkspaceId) : null
    const explicitRow = input?.workspaceId
      ? allWorkspaces.find((workspace) => workspace.id === input.workspaceId)
      : undefined
    const explicitSynthetic =
      input?.workspaceId && !explicitRow ? parseRemoteWorkspaceId(input.workspaceId) : null
    const explicitHostInput = input?.hostId ? nonLocalHostId(input.hostId) : null
    const remoteRowsInList = allWorkspaces.filter((workspace) => Boolean(nonLocalHostId(workspace.hostId)))
    const needsRemoteConfig = Boolean(
      remoteHost ||
        explicitHostInput ||
        remoteRowsInList.length > 0 ||
        focusedSynthetic ||
        explicitSynthetic
    )

    if (!needsRemoteConfig) return buildLocalResult()

    const config = await remoteRouter.loadConfig()
    if (config.errors.length > 0) {
      const noticeHost = remoteHost ?? explicitHostInput ?? 'remote'
      if (remoteHost || focusedSynthetic || explicitSynthetic || explicitHostInput) {
        return {
          repos: [],
          focusedWorkspaceId: focusedWorkspaceId ?? null,
          scope: 'remote-host',
          remoteHostId: noticeHost,
          notice: formatRemoteError(new RemoteConfigError('invalid_config', config.errors.join('; ')))
        }
      }
      return buildLocalResult()
    }
    if (config.mode === 'standard') {
      const noticeHost = remoteHost ?? explicitHostInput ?? 'remote'
      if (remoteHost || focusedSynthetic || explicitSynthetic || explicitHostInput) {
        return {
          repos: [],
          focusedWorkspaceId: focusedWorkspaceId ?? null,
          scope: 'remote-host',
          remoteHostId: noticeHost,
          notice: standardModeMessage(noticeHost)
        }
      }
      return buildLocalResult()
    }
    if (config.hosts.length === 0) {
      if (remoteHost) {
        return {
          repos: [],
          focusedWorkspaceId: focusedWorkspaceId ?? null,
          scope: 'remote-host',
          remoteHostId: remoteHost,
          notice: remoteHostNotice(remoteHost)
        }
      }
      if (focusedSynthetic || explicitSynthetic) {
        const noticeHost = explicitHostInput ?? 'remote'
        return {
          repos: [],
          focusedWorkspaceId: input?.workspaceId ?? focusedWorkspaceId ?? null,
          scope: 'remote-host',
          remoteHostId: noticeHost,
          notice:
            remoteHostNotice(noticeHost) +
            '；未配置 tempRemoteHosts 映射（remoteExecution.mode=helper, tempRemoteHosts），无法启用只读远程 helper'
        }
      }
      return buildLocalResult()
    }

    type RemoteCandidate = {
      row: WorkspaceRow
      mapping: TempRemoteHostConfig
      synthetic: boolean
    }
    const remoteCandidates: RemoteCandidate[] = []
    let targetError: string | null = null
    const isTargetId = (id: string) => id === focusedWorkspaceId || id === input?.workspaceId
    for (const row of remoteRowsInList) {
      if (row.kind !== 'worktree') continue
      const host = nonLocalHostId(row.hostId)
      if (!host) continue
      try {
        const mapping = selectTempRemoteHost(config, { hostId: host, path: row.path })
        remoteCandidates.push({ row, mapping, synthetic: false })
      } catch (error) {
        if (isTargetId(row.id)) targetError = formatRemoteError(error)
      }
    }
    const addSynthetic = (workspaceId: string): void => {
      if (remoteCandidates.some((candidate) => candidate.row.id === workspaceId)) return
      const parsed = parseRemoteWorkspaceId(workspaceId)
      if (!parsed) return
      try {
        const mapping = selectTempRemoteHostByPath(config, parsed.path)
        const branch =
          workspaceId === focusedWorkspaceId && focusedContext?.branch
            ? focusedContext.branch
            : null
        const row: WorkspaceRow = {
          id: workspaceId,
          kind: 'worktree',
          name: shortBranch(branch) ?? pathBasename(parsed.path),
          project: pathBasename(parsed.path),
          projectId: parsed.repoId,
          path: parsed.path,
          branch,
          hostId: mapping.matchHostId
        }
        remoteCandidates.push({ row, mapping, synthetic: true })
      } catch (error) {
        if (isTargetId(workspaceId)) targetError = formatRemoteError(error)
      }
    }
    if (focusedWorkspaceId) addSynthetic(focusedWorkspaceId)
    if (input?.workspaceId && input.workspaceId !== focusedWorkspaceId) addSynthetic(input.workspaceId)

    const focusedIsRemote = Boolean(
      nonLocalHostId(focusedRow?.hostId) || (focusedSynthetic && !focusedRow)
    )
    const explicitIsRemote = Boolean(
      explicitRemoteHost ||
        explicitHostInput ||
        (explicitSynthetic && !explicitRow)
    )
    const focusedCandidate = focusedWorkspaceId
      ? remoteCandidates.find((candidate) => candidate.row.id === focusedWorkspaceId)
      : undefined
    const explicitCandidate = input?.workspaceId
      ? remoteCandidates.find((candidate) => candidate.row.id === input.workspaceId)
      : undefined

    const resolvedRepos = new Map<string, RepoSummary>()
    let targetResolveError: string | null = null
    for (const candidate of remoteCandidates) {
      let resolved: { repoKey: string; toplevel: string }
      try {
        const helper = await remoteRouter.resolveMappedWorkspace({
          hostId: candidate.row.hostId,
          path: candidate.row.path,
          workspaceId: candidate.row.id
        })
        resolved = {
          repoKey: remoteRepoKey(helper.mapping.hostKey, helper.repo.canonicalRepoRoot),
          toplevel: helper.repo.toplevel
        }
      } catch (error) {
        if (isTargetId(candidate.row.id)) targetResolveError = formatRemoteError(error)
        continue
      }
      const repoName = candidate.row.project || pathBasename(candidate.row.path)
      let repo = resolvedRepos.get(resolved.repoKey)
      if (!repo) {
        repo = {
          key: resolved.repoKey,
          projectId: candidate.row.projectId ?? resolved.repoKey,
          name: repoName,
          hostId: candidate.mapping.matchHostId,
          path: candidate.row.path,
          main: null,
          worktrees: []
        }
        resolvedRepos.set(resolved.repoKey, repo)
      }
      const isMain = repo.worktrees.length === 0
      const entry: WorktreeEntry = {
        id: candidate.row.id,
        name: candidate.row.name,
        path: candidate.row.path,
        branch: shortBranch(candidate.row.branch),
        isMain,
        isActive: candidate.row.id === focusedWorkspaceId,
        hostId: candidate.mapping.matchHostId,
        state: candidate.row.status?.state ?? null,
        repoKey: resolved.repoKey
      }
      repo.worktrees.push(entry)
      if (isMain) repo.main = entry
    }
    const remoteRepos = [...resolvedRepos.values()].sort((a, b) => a.name.localeCompare(b.name))

    if (focusedIsRemote) {
      const focusedRepos = remoteRepos.filter((repo) =>
        repo.worktrees.some((worktree) => worktree.id === focusedWorkspaceId)
      )
      if (focusedRepos.length === 0) {
        const noticeHost = remoteHost ?? focusedRow?.hostId ?? focusedCandidate?.mapping.matchHostId ?? 'remote'
        const notice =
          targetResolveError ??
          targetError ??
          formatRemoteError(
            new RemoteConfigError(
              'unmatched_mapping',
              `No tempRemoteHosts mapping matches focused remote workspace ${focusedWorkspaceId ?? ''}`
            )
          )
        return {
          repos: [],
          focusedWorkspaceId: focusedWorkspaceId ?? null,
          scope: 'remote-host',
          remoteHostId: noticeHost,
          notice
        }
      }
      return { repos: focusedRepos, focusedWorkspaceId: focusedWorkspaceId ?? null, scope: 'project' }
    }

    if (explicitIsRemote) {
      let filtered = remoteRepos
      if (input?.workspaceId) {
        filtered = remoteRepos.filter((repo) =>
          repo.worktrees.some((worktree) => worktree.id === input.workspaceId)
        )
      } else if (input?.repoKey) {
        filtered = remoteRepos.filter(
          (repo) =>
            repo.key === input.repoKey ||
            repo.projectId === input.repoKey ||
            Boolean(repo.projectId && input.repoKey?.endsWith(`::${repo.projectId}`))
        )
      } else if (input?.projectId) {
        filtered = remoteRepos.filter((repo) => repo.projectId === input.projectId)
      } else if (explicitHostInput) {
        filtered = remoteRepos.filter((repo) => repo.hostId === explicitHostInput)
      }
      if (filtered.length === 0 && (input?.workspaceId || explicitCandidate || explicitRow)) {
        const noticeHost = remoteHost ?? explicitHostInput ?? explicitRow?.hostId ?? 'remote'
        return {
          repos: [],
          focusedWorkspaceId: input?.workspaceId ?? focusedWorkspaceId ?? null,
          scope: 'remote-host',
          remoteHostId: noticeHost,
          notice:
            targetResolveError ??
            targetError ??
            formatRemoteError(
              new RemoteConfigError(
                'unmatched_mapping',
                `No tempRemoteHosts mapping matches remote target ${input?.workspaceId ?? input?.repoKey ?? ''}`
              )
            )
        }
      }
      if (filtered.length === 0) {
        // Explicit remote repoKey/hostId with configured mappings but nothing matched.
        const host = remoteHost ?? explicitHostInput ?? 'remote'
        return {
          repos: [],
          focusedWorkspaceId: input?.workspaceId ?? focusedWorkspaceId ?? null,
          scope: 'remote-host',
          remoteHostId: host,
          notice:
            targetResolveError ??
            targetError ??
            formatRemoteError(
              new RemoteConfigError(
                'unmatched_mapping',
                `No tempRemoteHosts mapping matches remote target ${input?.workspaceId ?? input?.repoKey ?? input?.hostId ?? ''}`
              )
            )
        }
      }
      return {
        repos: filtered,
        focusedWorkspaceId: input?.workspaceId ?? focusedWorkspaceId ?? null,
        scope: 'explicit'
      }
    }

    const local = buildLocalResult()
    if (remoteRepos.length === 0) return local
    return {
      repos: [...local.repos, ...remoteRepos],
      focusedWorkspaceId: local.focusedWorkspaceId,
      scope: local.repos.length > 0 ? local.scope : 'explicit'
    }
  }

  async function revealInEditor(
    workspaceId: string,
    relativePath: string,
    activate = true
  ): Promise<{ ok: boolean; reason?: string }> {
    let focusedWorkspaceId: string | undefined
    try {
      const context = await orca.host.call('workspace.readContext')
      focusedWorkspaceId = context?.workspaceId
    } catch {
      focusedWorkspaceId = undefined
    }
    if (focusedWorkspaceId !== workspaceId) {
      try {
        await orca.host.call('workspace.open', { workspaceId })
      } catch (error) {
        return {
          ok: false,
          reason:
            'Cannot show workspace in Orca: ' +
            (error instanceof Error ? error.message : String(error))
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    return await openEditorTabAndFocus(workspaceId, relativePath, activate)

  }

  async function resolveLocalWorkspaceRow(workspaceId: string) {
    const listed = await orca.host.call('workspace.list')
    const row = listed.workspaces.find((workspace) => workspace.id === workspaceId)
    if (!row) return { reason: 'workspace not found' }
    const remoteHost = nonLocalHostId(row.hostId)
    if (remoteHost) return { reason: remoteHostNotice(remoteHost), remoteHost, remotePath: row.path }
    if (!hasLocalPath(row.path)) return { reason: 'workspace path is not available on this host' }
    return { row }
  }

  async function resolveNestedLocalTarget(workspaceId: string) {
    const parsed = parseNestedLocalId(workspaceId)
    if (!parsed) return null
    const listed = await orca.host.call('workspace.list')
    const row = listed.workspaces.find((workspace) => workspace.id === parsed.parentWorkspaceId)
    if (!row) return null
    const remoteHost = nonLocalHostId(row.hostId)
    if (remoteHost) return null
    const parentReal = localRealpath(row.path)
    const nestedReal = localRealpath(parsed.nestedPath)
    if (!parentReal || !nestedReal) return null
    const parentPosix = toPosixPath(parentReal).replace(/\/+$/, '')
    const nestedPosix = toPosixPath(nestedReal)
    if (!nestedPosix.startsWith(parentPosix + '/')) return null
    if (!localIsDirectory(nestedReal)) return null
    const relFromParent = relativePosixPath(parentReal, nestedReal)
    if (!relFromParent) return null
    return { row, nestedPath: nestedReal, relFromParent }
  }

  async function openGraph(input: GraphOpenInput): Promise<GraphOpenOutput> {
    const previewConfig = await readPreviewConfig()
    const reuseGraphTab = previewConfig.reuseGraphTab
    const remoteInputHost = nonLocalHostId(input.hostId)
    if (remoteInputHost) {
      return await openRemoteGraph(input, remoteInputHost, input.path)
    }
    const resolved = await resolveLocalWorkspaceRow(input.workspaceId)
    if (!resolved.row && resolved.remoteHost) {
      return await openRemoteGraph(input, resolved.remoteHost, input.path || resolved.remotePath || '')
    }
    if (!resolved.row) {
      const nested = await resolveNestedLocalTarget(input.workspaceId)
      if (!nested) return { opened: false, reason: resolved.reason }
      try {
        const host = createLocalExecutionHost({
          hostId: nested.row.hostId ?? 'local',
          workspaceId: reuseGraphTab ? nested.row.id : input.workspaceId,
          workspacePath: reuseGraphTab ? nested.row.path : nested.nestedPath
        })
        const written = await writeGraphDocument(host, {
          workspaceId: input.workspaceId,
          repoKey: input.repoKey,
          repoName: input.repoName,
          hostId: input.hostId,
          path: input.path,
          branch: input.branch,
          reuseTab: reuseGraphTab
        })
        const revealed = await revealInEditor(
          nested.row.id,
          reuseGraphTab ? written.relFile : nested.relFromParent + '/' + written.relFile,
          false
        )
        if (!revealed.ok) return { opened: false, reason: revealed.reason }
        return { opened: true, path: written.file }
      } catch (error) {
        return { opened: false, reason: errorMessage(error) }
      }
    }
    const row = resolved.row
    try {
      const host = createLocalExecutionHost({
        hostId: row.hostId ?? 'local',
        workspaceId: row.id,
        workspacePath: row.path
      })
      const written = await writeGraphDocument(host, {
        workspaceId: input.workspaceId,
        repoKey: input.repoKey,
        repoName: input.repoName,
        hostId: input.hostId,
        path: input.path,
        branch: input.branch,
        reuseTab: reuseGraphTab
      })
      const revealed = await revealInEditor(row.id, written.relFile, false)
      if (!revealed.ok) return { opened: false, reason: revealed.reason }
      return { opened: true, path: written.file }
    } catch (error) {
      return { opened: false, reason: errorMessage(error) }
    }
  }

  async function openDiffEditor(input: ScOpenDiffInput): Promise<ScOpenDiffOutput> {
    const remoteInputHost = nonLocalHostId(input.hostId)
    if (remoteInputHost) {
      return await openRemoteDiff(input, remoteInputHost, input.path)
    }
    const resolved = await resolveLocalWorkspaceRow(input.workspaceId)
    if (!resolved.row && resolved.remoteHost) {
      return await openRemoteDiff(input, resolved.remoteHost, input.path || resolved.remotePath || '')
    }
    const previewConfig = await readPreviewConfig()
    const reuseDiffTab = previewConfig.reuseDiffTab
    if (!resolved.row) {
      const nested = await resolveNestedLocalTarget(input.workspaceId)
      if (!nested) return { opened: false, reason: resolved.reason }
      try {
        // Reuse places the preview descriptor in the owning (parent) workspace
        // root; disabling reuse writes a unique per-target descriptor inside
        // the nested repo, matching the old separate-tab behavior.
        const host = createLocalExecutionHost({
          hostId: nested.row.hostId ?? 'local',
          workspaceId: reuseDiffTab ? nested.row.id : input.workspaceId,
          workspacePath: reuseDiffTab ? nested.row.path : nested.nestedPath
        })
        const written = await writeDiffDocument(host, {
          workspaceId: input.workspaceId,
          repoKey: input.repoKey,
          repoName: input.repoName,
          hostId: input.hostId,
          path: input.path,
          file: input.file,
          staged: Boolean(input.staged),
          ...(input.commit
            ? { base: input.base ?? null, commit: input.commit }
            : input.base !== undefined
              ? { base: input.base }
              : {}),
          reuseTab: reuseDiffTab
        })
        const revealed = await revealInEditor(
          nested.row.id,
          reuseDiffTab ? written.relFile : nested.relFromParent + '/' + written.relFile
        )
        if (!revealed.ok) return { opened: false, reason: revealed.reason }
        return { opened: true, path: written.file }
      } catch (error) {
        return { opened: false, reason: errorMessage(error) }
      }
    }
    const row = resolved.row
    try {
      const host = createLocalExecutionHost({
        hostId: row.hostId ?? 'local',
        workspaceId: row.id,
        workspacePath: row.path
      })
      const written = await writeDiffDocument(host, {
        workspaceId: input.workspaceId,
        repoKey: input.repoKey,
        repoName: input.repoName,
        hostId: input.hostId,
        path: input.path,
        file: input.file,
        staged: Boolean(input.staged),
        ...(input.commit
          ? { base: input.base ?? null, commit: input.commit }
          : input.base !== undefined
            ? { base: input.base }
            : {}),
        reuseTab: reuseDiffTab
      })
      const revealed = await revealInEditor(row.id, written.relFile)
      if (!revealed.ok) return { opened: false, reason: revealed.reason }
      return { opened: true, path: written.file }
    } catch (error) {
      return { opened: false, reason: errorMessage(error) }
    }
  }

  // Serialize diff descriptor writes + tab focus + refresh events so rapid
  // concurrent clicks cannot interleave on the stable preview descriptor or
  // deliver diff.updated out of order.
  let diffOpenChain: Promise<void> = Promise.resolve()
  function enqueueDiffOpen<T>(task: () => Promise<T>): Promise<T> {
    const next = diffOpenChain.then(task, task)
    diffOpenChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  let graphOpenChain: Promise<void> = Promise.resolve()
  function enqueueGraphOpen<T>(task: () => Promise<T>): Promise<T> {
    const next = graphOpenChain.then(task, task)
    graphOpenChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  const statusScopeKeys = new Set<string>()
  let statusScopeInitialized = false
  const statusSummaryCounts = new Map<string, number>()
  const updateStatusScopeFromResult = (result: MetaWorkspacesOutput) => {
    statusScopeKeys.clear()
    statusSummaryCounts.clear()
    for (const repo of result.repos || []) {
      statusScopeKeys.add(repo.key)
      let count = typeof repo.totalChanges === 'number' ? repo.totalChanges : 0
      if (typeof repo.totalChanges !== 'number') {
        for (const wt of repo.worktrees || []) {
          if (typeof wt.dirtyCount === 'number') count += wt.dirtyCount
          else if (wt.counts && typeof wt.counts.total === 'number') count += wt.counts.total
        }
      }
      statusSummaryCounts.set(repo.key, count)
    }
    for (const key of [...pendingByRepo.keys()]) {
      if (!statusScopeKeys.has(key)) pendingByRepo.delete(key)
    }
    statusScopeInitialized = true
    scheduleStatusBar()
  }

  orca.panels.handle('meta.workspaces', async (input) => {
    const result = await fetchRepos(input)
    updateStatusScopeFromResult(result)
    return result
  })

  orca.panels.handle('remote.config', async (input) => remoteRouter.saveConfig(input))
  orca.panels.handle('remote.deployHelper', async (input) =>
    remoteRouter.deployHelper(input)
  )
  orca.panels.handle('preview.config', async (input: PreviewConfigUpdate | undefined) =>
    writePreviewConfig(input)
  )

  orca.panels.handle('git.version', async () => {
    const result = await spawnLocalProcess('git', ['--version'], {})
    return { version: result.stdout.trim(), schemaVersion: METADATA_VERSION }
  })

  orca.panels.handle('graph.open', async (input) =>
    enqueueGraphOpen(async () => {
      const result = await openGraph(input)
      if (result.opened) {
        try {
          orca.panels.post('graph.updated', {
            workspaceId: input.workspaceId,
            repoKey: input.repoKey,
            repoName: input.repoName,
            path: input.path,
            hostId: input.hostId ?? null
          })
        } catch {
          /* best effort */
        }
      }
      return result
    })
  )

  const pendingByRepo = new Map<string, number>()
  let statusTimer: ReturnType<typeof setTimeout> | undefined
  function formatPendingCount(total: number): string {
    if (!Number.isFinite(total) || total <= 0) return '0'
    const n = Math.floor(total)
    if (n > 9_999_999) return `${Math.floor(n / 1_000_000)}M+`
    return String(n)
  }

  function scheduleStatusBar() {
    if (statusTimer) clearTimeout(statusTimer)
    statusTimer = setTimeout(() => {
      statusTimer = undefined
      let total = 0
      if (statusScopeInitialized) {
        for (const key of statusScopeKeys) {
          total += pendingByRepo.has(key)
            ? pendingByRepo.get(key) || 0
            : statusSummaryCounts.get(key) || 0
        }
      } else {
        total = [...pendingByRepo.values()].reduce((sum, count) => sum + count, 0)
      }
      const pendingCount = formatPendingCount(total)
      const text = total > 0 ? `Source Control (${pendingCount})` : 'Source Control'
      try {
        Promise.resolve(
          orca.host.call('statusBar.update', {
            id: 'source-control',
            text,
            tooltip: total > 0 ? `Source Control — ${pendingCount} pending changes in current scope` : 'Source Control'
          })
        ).catch(() => {})
      } catch {
        /* status bar is best effort */
      }
    }, 30)
    const timer = statusTimer as unknown as { unref?: () => void }
    if (timer && typeof timer.unref === 'function') timer.unref()
  }
  const recordPending = (repoKey: string, count: number) => {
    if (statusScopeInitialized && !statusScopeKeys.has(repoKey)) return
    pendingByRepo.set(repoKey, count)
    scheduleStatusBar()
  }

  const GRAPH_ARCHIVE_MAX_BYTES = 24 * 1024 * 1024
  const GRAPH_ARCHIVE_CHUNK_BYTES = 384 * 1024
  const GRAPH_ARCHIVE_TTL_MS = 10 * 60 * 1000
  const GRAPH_ARCHIVE_MAX_ACTIVE = 8
  const GRAPH_ARCHIVE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/@{}^~+:-]*$/

  interface ActiveGraphArchive {
    archiveId: string
    dir: string
    filePath: string
    bytes: number
    fileName: string
    mimeType: string
    commit: string
    format: 'zip' | 'tar'
    expiresAt: number
    timer: ReturnType<typeof setTimeout> | null
  }

  const graphArchives = new Map<string, ActiveGraphArchive>()

  function removeGraphArchive(archiveId: string): boolean {
    const entry = graphArchives.get(archiveId)
    if (!entry) return false
    graphArchives.delete(archiveId)
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    try {
      nodeFs.rmSync(entry.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      /* TTL cleanup is best effort */
    }
    return true
  }

  function scheduleGraphArchiveExpiry(entry: ActiveGraphArchive): void {
    if (entry.timer) clearTimeout(entry.timer)
    entry.expiresAt = Date.now() + GRAPH_ARCHIVE_TTL_MS
    entry.timer = setTimeout(() => {
      if (graphArchives.get(entry.archiveId) === entry) removeGraphArchive(entry.archiveId)
    }, GRAPH_ARCHIVE_TTL_MS)
    const timer = entry.timer as unknown as { unref?: () => void }
    if (timer && typeof timer.unref === 'function') timer.unref()
  }

  function evictOldestGraphArchives(): void {
    while (graphArchives.size >= GRAPH_ARCHIVE_MAX_ACTIVE) {
      const oldest = graphArchives.keys().next().value as string | undefined
      if (!oldest) break
      removeGraphArchive(oldest)
    }
  }

  async function createGraphArchive(input: GraphArchiveInput): Promise<GraphArchiveOutput> {
    const rawFormat = input.format === undefined ? 'zip' : input.format
    if (rawFormat !== 'zip' && rawFormat !== 'tar') {
      return { ok: false, code: 'invalid_format', reason: 'Archive format must be zip or tar' }
    }
    const format: 'zip' | 'tar' = rawFormat
    const ref = typeof input.ref === 'string' ? input.ref.trim() : ''
    if (
      !ref ||
      ref.length > 256 ||
      ref.startsWith('-') ||
      /[\x00-\x20\x7f]/.test(ref) ||
      ref.includes('..') ||
      !GRAPH_ARCHIVE_REF_RE.test(ref)
    ) {
      return {
        ok: false,
        code: 'invalid_ref',
        reason: 'Invalid archive ref: use a commit hash, branch, tag or HEAD without whitespace or leading dashes'
      }
    }
    try {
      const remote = await remoteReadTarget({
        hostId: input.hostId,
        path: input.path,
        workspaceId: input.workspaceId
      })
      if (remote) {
        if (remote.kind === 'helper') {
          return {
            ok: false,
            code: 'unsupported_remote',
            reason:
              'Create Archive is not supported for remote repositories with helper 0.4.0 yet; run git archive --format=zip|tar on the remote host'
          }
        }
        return {
          ok: false,
          code: 'remote_error',
          reason: remoteFailureReason(remote) || 'Remote archive is unavailable for this host'
        }
      }
    } catch (error) {
      return { ok: false, code: 'remote_error', reason: errorMessage(error) }
    }

    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      return { ok: false, code: 'invalid_path', reason: errorMessage(error) }
    }
    let commit = ''
    try {
      const resolved = await host.git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
      commit = resolved.code === 0 ? resolved.stdout.trim() : ''
      if (resolved.code !== 0 || !/^[0-9a-f]{40,64}$/i.test(commit)) {
        return { ok: false, code: 'invalid_ref', reason: `Ref is not a commit in this repository: ${ref}` }
      }
      commit = commit.toLowerCase()
    } catch (error) {
      return { ok: false, code: 'git_failed', reason: errorMessage(error) }
    }

    const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'orca-git-graph-archive-'))
    const safeBase =
      String(input.repoName || nodePath.basename(input.path) || 'repo')
        .replace(/[^A-Za-z0-9._-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 64) || 'repo'
    const fileName = `${safeBase}-${commit.slice(0, 8)}.${format}`
    const filePath = nodePath.join(dir, fileName)
    let stored = false
    try {
      const archived = await host.git(['archive', `--format=${format}`, `--output=${filePath}`, commit])
      if (archived.code !== 0) {
        return {
          ok: false,
          code: 'git_failed',
          reason: (archived.stderr || archived.stdout).trim() || 'git archive failed'
        }
      }
      let stat: nodeFs.Stats
      try {
        stat = nodeFs.statSync(filePath)
      } catch {
        return { ok: false, code: 'git_failed', reason: 'git archive produced no output file' }
      }
      if (!stat.isFile()) {
        return { ok: false, code: 'git_failed', reason: 'git archive output is not a file' }
      }
      if (stat.size > GRAPH_ARCHIVE_MAX_BYTES) {
        return {
          ok: false,
          code: 'too_large',
          reason: `Archive is ${stat.size} bytes; the maximum supported size is ${GRAPH_ARCHIVE_MAX_BYTES} bytes`
        }
      }
      evictOldestGraphArchives()
      const archiveId = randomUUID()
      const entry: ActiveGraphArchive = {
        archiveId,
        dir,
        filePath,
        bytes: stat.size,
        fileName,
        mimeType: format === 'zip' ? 'application/zip' : 'application/x-tar',
        commit,
        format,
        expiresAt: Date.now() + GRAPH_ARCHIVE_TTL_MS,
        timer: null
      }
      graphArchives.set(archiveId, entry)
      scheduleGraphArchiveExpiry(entry)
      stored = true
      return {
        ok: true,
        archiveId,
        bytes: stat.size,
        fileName,
        mimeType: entry.mimeType,
        commit,
        format
      }
    } catch (error) {
      return { ok: false, code: 'git_failed', reason: errorMessage(error) }
    } finally {
      if (!stored) {
        try {
          nodeFs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        } catch {
          /* best effort */
        }
      }
    }
  }

  orca.panels.handle('graph.archive', async (input) => createGraphArchive(input))

  orca.panels.handle('graph.archiveChunk', async (input: GraphArchiveChunkInput): Promise<GraphArchiveChunkOutput> => {
    const archiveId = typeof input.archiveId === 'string' ? input.archiveId : ''
    const entry = graphArchives.get(archiveId)
    if (!entry) {
      return { ok: false, code: 'not_found', reason: 'Archive session was not found or already expired' }
    }
    if (Date.now() > entry.expiresAt) {
      removeGraphArchive(archiveId)
      return { ok: false, code: 'expired', reason: 'Archive session expired' }
    }
    const offset = input.offset
    const length = input.length
    if (
      !Number.isInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(length) ||
      length < 1 ||
      length > GRAPH_ARCHIVE_CHUNK_BYTES
    ) {
      return {
        ok: false,
        code: 'invalid_chunk',
        reason: `Chunk offset/length is invalid (length must be 1..${GRAPH_ARCHIVE_CHUNK_BYTES})`
      }
    }
    if (offset >= entry.bytes) {
      return {
        ok: true,
        archiveId,
        offset,
        bytes: 0,
        total: entry.bytes,
        chunkBase64: '',
        eof: true
      }
    }
    const actual = Math.min(length, entry.bytes - offset, GRAPH_ARCHIVE_CHUNK_BYTES)
    let fd: number | null = null
    try {
      fd = nodeFs.openSync(entry.filePath, 'r')
      const buffer = Buffer.alloc(actual)
      const read = nodeFs.readSync(fd, buffer, 0, actual, offset)
      if (read !== actual) {
        return { ok: false, code: 'git_failed', reason: 'Archive file was truncated while reading' }
      }
      scheduleGraphArchiveExpiry(entry)
      return {
        ok: true,
        archiveId,
        offset,
        bytes: read,
        total: entry.bytes,
        chunkBase64: buffer.toString('base64'),
        eof: offset + read >= entry.bytes
      }
    } catch (error) {
      return { ok: false, code: 'not_found', reason: errorMessage(error) }
    } finally {
      if (fd !== null) {
        try {
          nodeFs.closeSync(fd)
        } catch {
          /* best effort */
        }
      }
    }
  })

  orca.panels.handle(
    'graph.archiveCleanup',
    async (input: GraphArchiveCleanupInput): Promise<GraphArchiveCleanupOutput> => {
      const archiveId = typeof input.archiveId === 'string' ? input.archiveId : ''
      return { ok: true, cleaned: removeGraphArchive(archiveId) }
    }
  )

  orca.panels.handle('graph.openSourceControl', async (): Promise<GraphOpenSourceControlOutput> => {
    try {
      await orca.host.call('commands.run', { action: 'sidebar.sourceControl.toggle' })
      return { ok: true, action: 'sidebar.sourceControl.toggle' }
    } catch (error) {
      return { ok: false, code: 'unavailable', reason: errorMessage(error) }
    }
  })

  orca.panels.handle('graph.data', async (input) => {
    const repoName = input.repoName ?? input.repoKey
    const rawLimit = typeof input.limit === 'number' && Number.isFinite(input.limit) ? Math.floor(input.limit) : DEFAULT_LIMIT
    const limit = Math.max(1, Math.min(rawLimit, 1000))
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      if (remote.kind === 'legacy') {
        recordPending(input.repoKey, 0)
        return graphDataWithError(
          input.repoKey,
          repoName,
          input.path,
          remoteUnsupportedMessage(remote.hostId)
        )
      }
      if (remote.kind === 'error') {
        recordPending(input.repoKey, 0)
        return graphDataWithError(input.repoKey, repoName, input.path, formatRemoteError(remote.error))
      }
      try {
        const raw = await remote.client.graphData({ limit, repoName })
        const result = capGraphDataPayload(raw, GRAPH_DATA_MAX_BYTES)
        recordPending(result.repoKey, result.uncommitted.count)
        return result
      } catch (error) {
        recordPending(input.repoKey, 0)
        return graphDataWithError(input.repoKey, repoName, input.path, formatRemoteError(error))
      }
    }
    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      const result: GraphData = graphDataWithError(
        input.repoKey,
        repoName,
        input.path,
        errorMessage(error)
      )
      recordPending(input.repoKey, 0)
      return result
    }
    const raw = await loadGraphData(host, input.repoKey, repoName, limit)
    const result = capGraphDataPayload(raw, GRAPH_DATA_MAX_BYTES)
    recordPending(input.repoKey, result.uncommitted.count)
    return result
  })

  orca.panels.handle('graph.detail', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      if (remote.kind === 'legacy') throw new Error(remoteUnsupportedMessage(remote.hostId))
      if (remote.kind === 'error') throw new Error(formatRemoteError(remote.error))
      try {
        const detail = await remote.client.commitDetail(input.hash)
        return capCommitDetailForResponse(detail)
      } catch (error) {
        throw new Error(formatRemoteError(error))
      }
    }
    const detail = await loadCommitDetail(localHost(input.hostId, input.workspaceId, input.path), input.hash)
    return capCommitDetailForResponse(detail)
  })

  orca.panels.handle('graph.compare', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      if (remote.kind === 'legacy') throw new Error(remoteUnsupportedMessage(remote.hostId))
      if (remote.kind === 'error') throw new Error(formatRemoteError(remote.error))
      try {
        const compare = await remote.client.compare(input.from, input.to)
        return capCompareForResponse(compare)
      } catch (error) {
        throw new Error(formatRemoteError(error))
      }
    }
    const compare = await compareCommits(
      localHost(input.hostId, input.workspaceId, input.path),
      input.from,
      input.to
    )
    return capCompareForResponse(compare)
  })

  orca.panels.handle('graph.refsContaining', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      if (remote.kind === 'legacy') throw new Error(remoteUnsupportedMessage(remote.hostId))
      if (remote.kind === 'error') throw new Error(formatRemoteError(remote.error))
      try {
        return { refs: await remote.client.refsContaining(input.hash) }
      } catch (error) {
        throw new Error(formatRemoteError(error))
      }
    }
    return {
      refs: await refsContainingCommit(
        localHost(input.hostId, input.workspaceId, input.path),
        input.hash
      )
    }
  })

  orca.panels.handle('graph.terminal', async (input): Promise<GraphTerminalOutput> => {
    try {
      const result = await orca.host.call('terminal.create', { workspaceId: input.workspaceId })
      return { ok: true, terminalId: result.terminalId }
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
  })

  orca.panels.handle('git.branches', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      if (remote.kind === 'legacy') throw new Error(remoteUnsupportedMessage(remote.hostId))
      if (remote.kind === 'error') throw new Error(formatRemoteError(remote.error))
      try {
        return { branches: await remote.client.branches() }
      } catch (error) {
        throw new Error(formatRemoteError(error))
      }
    }
    return {
      branches: await listBranches(localHost(input.hostId, input.workspaceId, input.path))
    }
  })

  orca.panels.handle('git.op', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      const reason = remoteFailureReason(remote)
      if (reason) return { ok: false, reason }
      if (remote.kind !== 'helper') return { ok: false, reason: 'Remote helper resolution failed' }
      try {
        const op = toHelperGitOpInput(input)
        return await remote.client.gitOp(
          op,
          REMOTE_NETWORK_OPS.has(op.action)
            ? { timeoutMs: REMOTE_NETWORK_OP_TIMEOUT_MS }
            : undefined
        )
      } catch (error) {
        return { ok: false, reason: formatRemoteError(error) }
      }
    }
    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
    return runGitOp(host, input)
  })

  orca.panels.handle('git.remotes', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      if (remote.kind === 'legacy') throw new Error(remoteUnsupportedMessage(remote.hostId))
      if (remote.kind === 'error') throw new Error(formatRemoteError(remote.error))
      try {
        return { remotes: await remote.client.remotes() }
      } catch (error) {
        throw new Error(formatRemoteError(error))
      }
    }
    return {
      remotes: await listRemotes(localHost(input.hostId, input.workspaceId, input.path))
    }
  })

  orca.panels.handle('git.tagDetail', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      if (remote.kind === 'legacy') throw new Error(remoteUnsupportedMessage(remote.hostId))
      if (remote.kind === 'error') throw new Error(formatRemoteError(remote.error))
      try {
        return await remote.client.tagDetail(input.name)
      } catch (error) {
        throw new Error(formatRemoteError(error))
      }
    }
    return await loadTagDetail(
      localHost(input.hostId, input.workspaceId, input.path),
      input.name
    )
  })

  orca.panels.handle('git.userDetails', async (input: GitUserDetailsInput): Promise<GitUserDetailsOutput> => {
    const scope = input.scope === 'global' ? 'global' : 'local'
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      const reason = remoteFailureReason(remote)
      if (reason) return { ok: false, reason }
      return {
        ok: false,
        reason:
          'Remote helper 0.4.0 does not expose Git user.name/user.email config; edit it with git config on the remote host or switch remoteExecution.mode to standard with a service-hosted plugin.'
      }
    }
    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
    const scopeFlag = scope === 'global' ? '--global' : '--local'
    const cleanValue = (value: string | undefined): string | null | undefined => {
      if (value === undefined) return undefined
      const trimmed = String(value).trim()
      if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
      if (trimmed.startsWith('-')) return null
      if (trimmed.length > 512) return null
      return trimmed
    }
    const userName = cleanValue(input.userName)
    const userEmail = cleanValue(input.userEmail)
    if (userName === null || userEmail === null) {
      return { ok: false, reason: 'Invalid Git user detail value' }
    }
    if (input.save) {
      try {
        for (const [key, value] of [
          ['user.name', userName],
          ['user.email', userEmail]
        ] as Array<[string, string | undefined]>) {
          if (value === undefined) continue
          if (!value) {
            await host.git(['config', scopeFlag, '--unset-all', key])
          } else {
            const set = await host.git(['config', scopeFlag, '--replace-all', key, value])
            if (set.code !== 0) {
              return {
                ok: false,
                reason: (set.stderr || set.stdout).trim() || 'git config failed'
              }
            }
          }
        }
      } catch (error) {
        return { ok: false, reason: errorMessage(error) }
      }
    }
    try {
      const readName = await host.git(['config', scopeFlag, '--get', 'user.name'])
      const readEmail = await host.git(['config', scopeFlag, '--get', 'user.email'])
      return {
        ok: true,
        userName: readName.code === 0 ? readName.stdout.trim() : '',
        userEmail: readEmail.code === 0 ? readEmail.stdout.trim() : '',
        scope
      }
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
  })

  orca.panels.handle('file.open', async (input) => {
    const resolved = await resolveLocalWorkspaceRow(input.workspaceId)
    if (!resolved.row) {
      const nested = await resolveNestedLocalTarget(input.workspaceId)
      if (nested) {
        const rel = toPosixPath(input.path).replace(/^\/+/, '')
        if (!rel || rel.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
          return { opened: false, reason: 'Invalid nested file path' }
        }
        const result = await revealInEditor(nested.row.id, nested.relFromParent + '/' + rel, false)
        return result.ok ? { opened: true } : { opened: false, reason: result.reason }
      }
      const rowHost = resolved.remoteHost ?? null
      const parsed = parseRemoteWorkspaceId(input.workspaceId)
      if (rowHost || parsed) {
        const host = rowHost ?? undefined
        const rootPath = resolved.remotePath ?? parsed?.path ?? input.path
        return await openRemoteFile(input.workspaceId, input.path, host, rootPath)
      }
      return { opened: false, reason: resolved.reason }
    }
    const rowHost = nonLocalHostId(resolved.row.hostId)
    if (rowHost) {
      return await openRemoteFile(input.workspaceId, input.path, rowHost, resolved.row.path)
    }
    const result = await revealInEditor(resolved.row.id, input.path, false)
    return result.ok ? { opened: true } : { opened: false, reason: result.reason }
  })

  orca.panels.handle('sc.data', async (input) => {
    const rawOffset = typeof input.offset === 'number' && Number.isFinite(input.offset) ? Math.floor(input.offset) : 0
    const offset = Math.max(0, Math.min(rawOffset, 1_000_000_000))
    const rawLimit = typeof input.limit === 'number' && Number.isFinite(input.limit) ? Math.floor(input.limit) : SC_DATA_DEFAULT_LIMIT
    const limit = Math.max(1, Math.min(rawLimit, SC_DATA_MAX_LIMIT))
    const rawMaxBytes =
      typeof input.maxBytes === 'number' && Number.isFinite(input.maxBytes)
        ? Math.floor(input.maxBytes)
        : SC_DATA_MAX_BYTES
    const maxBytes = Math.max(1024, Math.min(rawMaxBytes, SC_DATA_MAX_BYTES))
    const pageOptions = { offset, limit, maxBytes }
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      if (remote.kind === 'legacy') {
        recordPending(input.repoKey, 0)
        return scDataWithError(input.repoKey, input.path, input.repoName, remoteUnsupportedMessage(remote.hostId))
      }
      if (remote.kind === 'error') {
        recordPending(input.repoKey, 0)
        return scDataWithError(input.repoKey, input.path, input.repoName, formatRemoteError(remote.error))
      }
      try {
        const raw = await remote.client.scData(input.repoName, undefined, pageOptions)
        const result = capScDataPage(raw, pageOptions)
        recordPending(result.repoKey || input.repoKey, scDataTotalChanges(result))
        return result
      } catch (error) {
        recordPending(input.repoKey, 0)
        return scDataWithError(input.repoKey, input.path, input.repoName, formatRemoteError(error))
      }
    }
    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      const result: ScData = scDataWithError(
        input.repoKey,
        input.path,
        input.repoName,
        errorMessage(error)
      )
      recordPending(input.repoKey, 0)
      return result
    }
    const raw = await loadScData(host, input.repoKey, input.repoName, pageOptions)
    const result = capScDataPage(raw, pageOptions)
    recordPending(result.repoKey || input.repoKey, scDataTotalChanges(result))
    return result
  })

  orca.panels.handle('sc.commit', async (input: ScCommitInput): Promise<ScCommitOutput> => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      const reason = remoteFailureReason(remote)
      if (reason) return { committed: false, reason }
      if (remote.kind !== 'helper') return { committed: false, reason: 'Remote helper resolution failed' }
      if (input.amend) {
        return {
          committed: false,
          reason:
            'Amend is not supported by the remote helper 0.4.0 yet; run git commit --amend on the remote host or use the service-hosted plugin.'
        }
      }
      try {
        return await remote.client.commitSc({
          message: input.message,
          mode: input.mode,
          ...(input.expectedHead !== undefined ? { expectedHead: input.expectedHead } : {}),
          ...(input.statusDigest !== undefined ? { statusDigest: input.statusDigest } : {})
        })
      } catch (error) {
        return { committed: false, reason: formatRemoteError(error) }
      }
    }
    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      return { committed: false, reason: errorMessage(error) }
    }
    return commitChanges(host, input)
  })

  orca.panels.handle('sc.stage', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      const reason = remoteFailureReason(remote)
      if (reason) return { ok: false, reason }
      if (remote.kind !== 'helper') return { ok: false, reason: 'Remote helper resolution failed' }
      try {
        return await remote.client.stageSc(input.files)
      } catch (error) {
        return { ok: false, reason: formatRemoteError(error) }
      }
    }
    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
    return stageFiles(host, input.files)
  })

  orca.panels.handle('sc.unstage', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      const reason = remoteFailureReason(remote)
      if (reason) return { ok: false, reason }
      if (remote.kind !== 'helper') return { ok: false, reason: 'Remote helper resolution failed' }
      try {
        return await remote.client.unstageSc(input.files)
      } catch (error) {
        return { ok: false, reason: formatRemoteError(error) }
      }
    }
    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
    return unstageFiles(host, input.files)
  })

  orca.panels.handle('sc.discard', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      const reason = remoteFailureReason(remote)
      if (reason) return { ok: false, reason }
      if (remote.kind !== 'helper') return { ok: false, reason: 'Remote helper resolution failed' }
      try {
        return await remote.client.discardSc(input.files && input.files.length > 0 ? input.files : undefined)
      } catch (error) {
        return { ok: false, reason: formatRemoteError(error) }
      }
    }
    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
    return discardChanges(host, input.files && input.files.length > 0 ? input.files : [])
  })

  orca.panels.handle('sc.diff', async (input: ScDiffInput) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      if (remote.kind === 'legacy') throw new Error(remoteUnsupportedMessage(remote.hostId))
      if (remote.kind === 'error') throw new Error(formatRemoteError(remote.error))
      try {
        const diff = await remote.client.fileDiff(
          input.file,
          Boolean(input.staged),
          input.commit ? { base: input.base ?? null, commit: input.commit } : undefined,
          { timeoutMs: REMOTE_SC_DIFF_TIMEOUT_MS }
        )
        return capFileDiffForResponse(diff)
      } catch (error) {
        throw new Error(formatRemoteError(error))
      }
    }
    const diff = await loadFileDiff(
      localHost(input.hostId, input.workspaceId, input.path),
      input.file,
      Boolean(input.staged),
      input.commit ? { base: input.base ?? null, commit: input.commit } : undefined
    )
    return capFileDiffForResponse(capFileDiff(diff))
  })

  orca.panels.handle('sc.openDiff', async (input: ScOpenDiffInput) => {
    return await enqueueDiffOpen(async () => {
      const result = await openDiffEditor(input)
      if (result.opened) {
        try {
          // Re-clicking a stale/open diff tab recreates the descriptor above; tell
          // the open diff editor frame to reload metadata and request fresh diff data.
          orca.panels.post('diff.updated', {
            workspaceId: input.workspaceId,
            path: input.path,
            file: input.file,
            staged: Boolean(input.staged)
          })
        } catch {
          /* best effort */
        }
      }
      return result
    })
  })

  orca.panels.handle('sc.checkout', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      const reason = remoteFailureReason(remote)
      if (reason) return { ok: false, reason }
      if (remote.kind !== 'helper') return { ok: false, reason: 'Remote helper resolution failed' }
      try {
        return await remote.client.checkoutSc(input.ref)
      } catch (error) {
        return { ok: false, reason: formatRemoteError(error) }
      }
    }
    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
    const result = await runGitOp(host, {
      path: input.path,
      action: 'checkout-branch',
      branch: input.ref
    })
    return { ok: result.ok, reason: result.reason }
  })

  orca.panels.handle('sc.sync', async (input) => {
    const remote = await remoteReadTarget({
      hostId: input.hostId,
      path: input.path,
      workspaceId: input.workspaceId
    })
    if (remote) {
      const reason = remoteFailureReason(remote)
      if (reason) return { ok: false, reason }
      if (remote.kind !== 'helper') return { ok: false, reason: 'Remote helper resolution failed' }
      try {
        return await remote.client.syncSc({ timeoutMs: REMOTE_NETWORK_OP_TIMEOUT_MS })
      } catch (error) {
        return { ok: false, reason: formatRemoteError(error) }
      }
    }
    let host: ExecutionHost
    try {
      host = localHost(input.hostId, input.workspaceId, input.path)
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
    const result = await runGitOp(host, { path: input.path, action: 'sync' })
    return result
  })

  orca.commands.register('git-graph.open', async () => {
    const context = await orca.host.call('workspace.readContext')
    if (!context?.workspaceId) return 'No focused workspace'
    const listed = await orca.host.call('workspace.list')
    const row = listed.workspaces.find((workspace) => workspace.id === context.workspaceId)
    if (!row || !row.projectId) {
      const parsed = parseRemoteWorkspaceId(context.workspaceId)
      if (parsed) {
        const config = await remoteRouter.loadConfig()
        if (config.errors.length === 0 && config.mode === 'helper') {
          try {
            const mapping = selectTempRemoteHostByPath(config, parsed.path)
            const result = await openGraph({
              workspaceId: context.workspaceId,
              repoKey: parsed.repoId,
              repoName: pathBasename(parsed.path),
              hostId: mapping.matchHostId,
              path: parsed.path,
              branch: shortBranch(context.branch ?? null)
            })
            return result.opened
              ? `Opened Git Graph (${result.path ?? ''})`
              : `Cannot open Git Graph: ${result.reason ?? 'unknown'}`
          } catch (error) {
            return `Cannot open Git Graph: ${formatRemoteError(error)}`
          }
        }
      }
      return 'Focused workspace is not a git worktree'
    }
    const projects = await orca.host.call('project.list')
    const project = projects.projects.find((item) => item.id === row.projectId)
    const result = await openGraph({
      workspaceId: row.id,
      repoKey: `${row.hostId ?? ''}::${row.projectId}`,
      repoName: project?.name ?? row.project ?? row.name,
      hostId: row.hostId,
      path: row.path,
      branch: shortBranch(row.branch)
    })
    return result.opened
      ? `Opened Git Graph (${result.path ?? ''})`
      : `Cannot open Git Graph: ${result.reason ?? 'unknown'}`
  })

  let postTimer: ReturnType<typeof setTimeout> | undefined
  let pendingFollow = false
  let pendingContextKey: string | undefined
  const notify = (follow: boolean, contextKey?: string) => {
    if (follow) pendingFollow = true
    if (contextKey) pendingContextKey = contextKey
    if (postTimer) return
    postTimer = setTimeout(() => {
      postTimer = undefined
      const followNow = pendingFollow
      const contextKeyNow = pendingContextKey
      pendingFollow = false
      pendingContextKey = undefined
      orca.panels.post(
        'meta.changed',
        followNow ? { follow: true, ...(contextKeyNow ? { contextKey: contextKeyNow } : {}) } : {}
      )
    }, 150)
    const timer = postTimer as unknown as { unref?: () => void }
    if (timer && typeof timer.unref === 'function') timer.unref()
  }
  function workspaceChangedContext(payload: unknown): FocusedWorkspaceContext | null | undefined {
    if (!payload || typeof payload !== 'object') return undefined
    const record = payload as Record<string, unknown>
    let raw: unknown
    if ('context' in record) raw = record.context
    else if ('workspaceId' in record || 'displayName' in record || 'branch' in record) raw = record
    else return undefined
    if (raw === null) return null
    if (!raw || typeof raw !== 'object') return undefined
    const entry = raw as Record<string, unknown>
    return {
      workspaceId: typeof entry.workspaceId === 'string' ? entry.workspaceId : undefined,
      displayName: typeof entry.displayName === 'string' ? entry.displayName : undefined,
      branch: typeof entry.branch === 'string' ? entry.branch : undefined
    }
  }
  let lastFocusedContextKey: string | undefined
  void readFocusedWorkspaceContext().then((context) => {
    if (lastFocusedContextKey === undefined) lastFocusedContextKey = focusContextKey(context)
  })
  orca.events.on('workspace.created', () => notify(false))
  orca.events.on('workspace.removed', () => notify(false))
  orca.events.on('workspace.changed', (payload) => {
    const context = workspaceChangedContext(payload)
    if (context !== undefined) {
      const key = focusContextKey(context)
      if (key === lastFocusedContextKey) return
      lastFocusedContextKey = key
      notify(true, key)
      return
    }
    void readFocusedWorkspaceContext().then((current) => {
      const key = focusContextKey(current)
      if (key === lastFocusedContextKey) return
      lastFocusedContextKey = key
      notify(true, key)
    })
  })
  orca.events.on('agent.status.changed', () => notify(false))
}
