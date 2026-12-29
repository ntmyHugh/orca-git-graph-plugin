// Shared data model and pure helpers for the Git Graph plugin.
// No host or Node imports here so the helpers can be unit tested directly.

import type { SessionChoiceSummary } from './core/session-scope'

export type HostId = string | null

export interface ProjectRow {
  id: string
  name: string
  kind: 'git' | 'folder'
  hostId: HostId
  path: string
  hidden?: boolean
}

export interface WorkspaceStatus {
  state: string
  unread: boolean
  terminalCount: number
  lastActivityAt: number | null
}

export interface WorkspaceRow {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  branch: string | null
  hostId: HostId
  status?: WorkspaceStatus
}

export interface WorktreeEntry {
  id: string
  name: string
  path: string
  branch: string | null
  isMain: boolean
  isActive: boolean
  hostId: HostId
  state: string | null
  repoKey: string
  /** Remote discovery metadata (optional, additive). */
  dirtyCount?: number
  counts?: {
    staged: number
    unstaged: number
    untracked: number
    conflicted: number
    total: number
  }
  lastActivityAt?: number | null
  workspaceKnown?: boolean
  remoteDiscovered?: boolean
  relevance?: string
  autoExpand?: boolean
  isLinkedWorktree?: boolean
  isSubmodule?: boolean
}

export interface RepoSummary {
  key: string
  projectId: string
  name: string
  hostId: HostId
  path: string
  main: WorktreeEntry | null
  worktrees: WorktreeEntry[]
  hostLabel?: string
  totalChanges?: number
  branchSummary?: string
  relevance?: string
}

export type GraphRefType = 'head' | 'branch' | 'remote' | 'tag' | 'stash'

export interface GraphRef {
  name: string
  type: GraphRefType
  color: string
  /** Original ref name (refs/heads/x, refs/remotes/origin/x, refs/tags/x). */
  fullName?: string
}

export interface SwimlaneNode {
  id: string
  color: string
}

export interface GraphCommit {
  hash: string
  parents: string[]
  subject: string
  author: string
  authorEmail: string
  committer?: string
  committerEmail?: string
  authorDate: number
  commitDate: number
  refs: GraphRef[]
  lane: number
  inputSwimlanes: SwimlaneNode[]
  outputSwimlanes: SwimlaneNode[]
  kind: 'HEAD' | 'node'
  muted: boolean
}

export interface GraphData {
  repoKey: string
  repoName: string
  path: string
  branch: string | null
  detached: boolean
  commits: GraphCommit[]
  truncated: boolean
  uncommitted: { count: number; date: number | null }
  error?: string
}

export interface ChangeItem {
  path: string
  index: string
  worktree: string
  origPath?: string
}

export interface ScChangeCounts {
  staged: number
  unstaged: number
  untracked: number
  conflicted: number
  total: number
}

export interface ScData {
  repoKey: string
  path: string
  branch: string | null
  detached: boolean
  head: string | null
  changes: ChangeItem[]
  upstream?: string | null
  ahead?: number
  behind?: number
  repoName?: string
  error?: string
  /** Full number of pending changes in the repo (may exceed changes.length when paginated/truncated). */
  totalChanges?: number
  counts?: ScChangeCounts
  truncated?: boolean
  offset?: number
  limit?: number
  nextOffset?: number | null
}

export interface ChangedFile {
  path: string
  oldPath?: string
  /** Single letter: A, M, D, R, C, T, U. */
  status: string
  additions?: number
  deletions?: number
}

export interface CommitStats {
  files: number
  insertions: number
  deletions: number
}

export interface CommitDetail {
  hash: string
  parents: string[]
  subject: string
  body: string
  author: string
  authorEmail: string
  committer?: string
  committerEmail?: string
  authorDate: number
  commitDate: number
  refs: GraphRef[]
  files: ChangedFile[]
  patch: string
  stats: CommitStats
  /** Helper responses may cap very large patches; absent/false for local reads. */
  patchTruncated?: boolean
  filesTruncated?: boolean
}

export interface CompareResult {
  from: string
  to: string
  files: ChangedFile[]
  patch: string
  stats: CommitStats
  patchTruncated?: boolean
  filesTruncated?: boolean
}

export interface BranchInfo {
  name: string
  type: 'local' | 'remote' | 'tag'
  current?: boolean
}

export interface RemoteInfo {
  name: string
  url: string
  pushUrl?: string
}

export interface TagDetail {
  name: string
  target: string
  message: string
  tagger?: string
  date?: number | null
}

export interface SyncStage {
  name: 'fetch' | 'pull' | 'push'
  /** True when the stage was not needed (for example push when nothing is ahead). */
  skipped?: boolean
  durationMs?: number
  detail?: string
}

export interface SyncSummary {
  upstream?: string | null
  ahead?: number
  behind?: number
  head?: string | null
  stages?: SyncStage[]
  /** True when the working tree/HEAD changed (fast-forward pull), so Changes must refresh. */
  workingTreeChanged?: boolean
  durationMs?: number
}

export interface GitOpResult extends SyncSummary {
  ok: boolean
  reason?: string
  output?: string
  /** Structured helper codes (conflict, locked) may be forwarded for explicit UI display. */
  code?: string
}

export interface GitUserDetailsInput {
  path: string
  workspaceId?: string
  hostId?: HostId
  scope?: 'local' | 'global'
  userName?: string
  userEmail?: string
  save?: boolean
}

export interface GitUserDetailsOutput {
  ok: boolean
  userName?: string
  userEmail?: string
  scope?: 'local' | 'global'
  reason?: string
}

export interface GraphOpenInput {
  workspaceId: string
  repoKey: string
  repoName: string
  hostId: HostId
  path: string
  branch: string | null
}

export interface GraphOpenOutput {
  opened: boolean
  path?: string
  reason?: string
  /** True when the descriptor was bridged into a local visible workspace instead of the remote workspace's hidden tab state. */
  bridged?: boolean
  /** Local workspace that received editor.open when bridged. */
  bridgeWorkspaceId?: string
  /** True when the editor tab is visible in the current Orca window. */
  visible?: boolean
}

export interface PreviewConfig {
  /** Reuse one stable preview Diff tab; false opens a unique descriptor/tab per diff click. */
  reuseDiffTab: boolean
  /** Reuse one stable preview Git Graph tab; false uses per-repo .orcg tabs. */
  reuseGraphTab: boolean
}

export interface PreviewConfigUpdate {
  reuseDiffTab?: boolean
  reuseGraphTab?: boolean
}

export interface PreviewConfigOutput extends PreviewConfig {
  saved?: boolean
  error?: string
}

export interface RemoteDeployHelperInput {
  /** Mapping hostKey (from tempRemoteHosts) to deploy through. */
  hostKey: string
  /** Optional helperPath override; defaults to saved mapping or $HOME/.local/share/orca-git-graph/... */
  helperPath?: string
  /** Optional nodePath override; blank auto-detects Node.js >=20 on the remote host. */
  nodePath?: string
  /** Skip upload when the existing helper already matches the local bundle hashes/version. */
  ifNeeded?: boolean
  /** Persist resolved helperPath/nodePath back into the mapping; default true when either was blank. */
  persist?: boolean
}

export interface RemoteDeployHelperOutput {
  ok: boolean
  helperPath?: string
  nodePath?: string
  helperVersion?: string
  files?: number
  bytes?: number
  backup?: string
  autoDetectedNode?: boolean
  skipped?: boolean
  persisted?: boolean
  code?: string
  error?: string
}
export interface GraphDataInput {
  repoKey: string
  repoName?: string
  path: string
  workspaceId?: string
  hostId?: HostId
  limit?: number
}

export type GraphArchiveFormat = 'zip' | 'tar'

export type GraphArchiveErrorCode =
  | 'invalid_format'
  | 'invalid_ref'
  | 'invalid_path'
  | 'unsupported_remote'
  | 'remote_error'
  | 'too_large'
  | 'git_failed'
  | 'not_found'
  | 'invalid_chunk'
  | 'expired'

export interface GraphArchiveInput {
  path: string
  workspaceId?: string
  hostId?: HostId
  repoKey?: string
  repoName?: string
  /** Commit hash, branch, tag or HEAD. Resolved with `rev-parse --verify <ref>^{commit}`. */
  ref: string
  format?: GraphArchiveFormat
}

/** Metadata for a locally created archive; bytes are fetched via graph.archiveChunk. */
export interface GraphArchiveOutput {
  ok: boolean
  archiveId?: string
  bytes?: number
  fileName?: string
  mimeType?: string
  commit?: string
  format?: GraphArchiveFormat
  code?: GraphArchiveErrorCode
  reason?: string
}

export interface GraphArchiveChunkInput {
  archiveId: string
  offset: number
  /** Maximum 384 KiB per chunk (Orca plugin.request responses are capped at 1 MiB). */
  length: number
}

export interface GraphArchiveChunkOutput {
  ok: boolean
  archiveId?: string
  offset?: number
  bytes?: number
  total?: number
  chunkBase64?: string
  eof?: boolean
  code?: GraphArchiveErrorCode
  reason?: string
}

export interface GraphArchiveCleanupInput {
  archiveId: string
}

export interface GraphArchiveCleanupOutput {
  ok: boolean
  cleaned?: boolean
  reason?: string
}

export interface GraphOpenSourceControlInput {
  workspaceId?: string
  hostId?: HostId
}

export interface GraphOpenSourceControlOutput {
  ok: boolean
  action?: string
  reason?: string
  code?: string
}

export interface ScDataInput {
  workspaceId: string
  repoKey: string
  path: string
  hostId?: HostId
  repoName?: string
  offset?: number
  limit?: number
  maxBytes?: number
}

export interface ScCommitInput {
  workspaceId: string
  path: string
  message: string
  mode: 'all' | 'staged'
  hostId?: HostId
  /** Amend the current HEAD commit instead of creating a new commit (local hosts). */
  amend?: boolean
  /** Optional optimistic concurrency guards: HEAD hash before the commit. */
  expectedHead?: string | null
  /** Optional optimistic concurrency guard: digest of `git status --porcelain=v1 -z -uall`. */
  statusDigest?: string
}

export interface ScCommitOutput {
  committed: boolean
  hash?: string
  reason?: string
  code?: string
}

export interface ScFilesInput {
  workspaceId: string
  path: string
  files?: string[]
  hostId?: HostId
}

export interface ScActionResult extends SyncSummary {
  ok: boolean
  reason?: string
  code?: string
  output?: string
}

export interface ScDiffInput {
  workspaceId: string
  path: string
  file: string
  /** true for a file clicked under Staged Changes (HEAD -> index), false for Changes (index -> worktree). */
  staged?: boolean
  /** Optional commit-diff base revision (parent); null means empty tree (root commit). */
  base?: string | null
  /** Optional commit-diff target revision; when set, the diff is base -> commit for this file. */
  commit?: string
  hostId?: HostId
}

export interface ScFileDiff {
  path: string
  oldPath?: string
  staged: boolean
  /** Status code shown in the file tree: U, M, A, D, R, C, T. */
  status: string
  oldText: string | null
  newText: string | null
  patch: string
  binary?: boolean
  error?: string
  /** Present when a remote helper capped a large patch/file text. */
  truncated?: boolean
  patchTruncated?: boolean
  oldTextTruncated?: boolean
  newTextTruncated?: boolean
}
export interface ScOpenDiffInput {
  workspaceId: string
  repoKey?: string
  repoName?: string
  path: string
  file: string
  staged?: boolean
  base?: string | null
  commit?: string
  hostId?: HostId
}

export interface ScOpenDiffOutput {
  opened: boolean
  path?: string
  reason?: string
  /** True when the diff was opened in Orca's native diff tab through `orca file diff`. */
  native?: boolean
  /** True when the descriptor was bridged into a local visible workspace instead of the remote workspace's hidden tab state. */
  bridged?: boolean
  /** Local workspace that received editor.open when bridged. */
  bridgeWorkspaceId?: string
  /** True when the editor tab is visible in the current Orca window. */
  visible?: boolean
}

export interface ScCheckoutInput {
  workspaceId: string
  path: string
  ref: string
  hostId?: HostId
}

export interface ScSyncInput {
  workspaceId: string
  path: string
  hostId?: HostId
}

export interface GraphDetailInput {
  path: string
  hash: string
  workspaceId?: string
  hostId?: HostId
}

export interface GraphCompareInput {
  path: string
  from: string
  /** A commit hash, or 'uncommitted' for the working tree. */
  to: string
  workspaceId?: string
  hostId?: HostId
}

export interface GraphRefsContainingInput {
  path: string
  hash: string
  workspaceId?: string
  hostId?: HostId
}

export interface GitBranchesInput {
  path: string
  workspaceId?: string
  hostId?: HostId
}

export interface GitRemotesInput {
  path: string
  workspaceId?: string
  hostId?: HostId
}

export interface GitTagDetailInput {
  path: string
  name: string
  workspaceId?: string
  hostId?: HostId
}

export interface GraphTerminalInput {
  workspaceId: string
}

export interface GraphTerminalOutput {
  ok: boolean
  terminalId?: string
  reason?: string
}

export interface OpenFileInput {
  workspaceId: string
  path: string
}

export type GitOpInput = { path: string; workspaceId?: string; hostId?: HostId } & (
  | { action: 'checkout-branch'; branch: string }
  | { action: 'create-branch'; name: string; at?: string; checkout?: boolean }
  | { action: 'delete-branch'; name: string; force?: boolean }
  | { action: 'rename-branch'; oldName: string; newName: string }
  | { action: 'reset-branch'; branch: string; to: string }
  | { action: 'checkout-commit'; hash: string }
  | { action: 'cherry-pick'; hash: string }
  | { action: 'revert'; hash: string }
  | { action: 'drop-commit'; hash: string }
  | { action: 'merge'; ref: string }
  | { action: 'rebase'; ref: string }
  | { action: 'fetch'; remote?: string; prune?: boolean }
  | { action: 'pull'; remote?: string; branch?: string }
  | { action: 'push'; remote?: string; branch?: string; setUpstream?: boolean; force?: boolean }
  | { action: 'sync' }
  | { action: 'add-tag'; name: string; at?: string; message?: string }
  | { action: 'delete-tag'; name: string }
  | { action: 'push-tag'; name: string; remote?: string }
  | { action: 'stash'; message?: string; includeUntracked?: boolean; stagedOnly?: boolean }
  | { action: 'stash-apply'; ref: string }
  | { action: 'stash-pop'; ref: string }
  | { action: 'stash-drop'; ref: string }
  | { action: 'stash-branch'; ref: string; name: string }
  | { action: 'clean' }
  | { action: 'reset-hard' }
  | { action: 'add-remote'; name: string; url: string }
  | { action: 'remove-remote'; name: string }
  | { action: 'rename-remote'; oldName: string; newName: string }
  | { action: 'set-remote-url'; name: string; url: string }
  | { action: 'prune-remote'; name: string }
)

export function repoKeyOf(hostId: HostId, projectId: string): string {
  return `${hostId ?? ''}::${projectId}`
}

export function shortBranch(branch: string | null): string | null {
  if (!branch) return null
  return branch.replace(/^refs\/heads\//, '')
}

function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '')
}

export function groupWorkspaces(
  workspaces: WorkspaceRow[],
  projects: ProjectRow[],
  focusedWorkspaceId?: string
): RepoSummary[] {
  const projectById = new Map<string, ProjectRow>()
  for (const p of projects) projectById.set(p.id, p)
  const repos = new Map<string, RepoSummary>()
  for (const w of workspaces) {
    if (w.kind !== 'worktree') continue
    const pid = w.projectId
    if (!pid) continue
    const proj = projectById.get(pid)
    if (!proj || proj.kind !== 'git') continue
    const key = repoKeyOf(w.hostId, pid)
    let repo = repos.get(key)
    if (!repo) {
      repo = {
        key,
        projectId: pid,
        name: proj.name,
        hostId: w.hostId,
        path: proj.path,
        main: null,
        worktrees: []
      }
      repos.set(key, repo)
    }
    const isMain = normPath(w.path) === normPath(proj.path)
    const entry: WorktreeEntry = {
      id: w.id,
      name: w.name,
      path: w.path,
      branch: shortBranch(w.branch),
      isMain,
      isActive: w.id === focusedWorkspaceId,
      hostId: w.hostId,
      state: w.status?.state ?? null,
      repoKey: key
    }
    if (isMain) repo.main = entry
    repo.worktrees.push(entry)
  }
  const list = [...repos.values()]
  list.sort((a, b) => a.name.localeCompare(b.name))
  for (const repo of list) {
    repo.worktrees.sort((a, b) => {
      if (a.isMain !== b.isMain) return a.isMain ? -1 : 1
      return a.name.localeCompare(b.name)
    })
  }
  return list
}

/** Rough O(n) lane assignment kept for callers that do not use the VSCode layout. */
export function assignLanes(commits: GraphCommit[]): GraphCommit[] {
  const lanes: string[] = []
  for (const commit of commits) {
    let idx = lanes.indexOf(commit.hash)
    if (idx === -1) {
      idx = lanes.length
      lanes.push(commit.hash)
    }
    commit.lane = idx
    const parents = commit.parents
    if (parents.length === 0) {
      lanes.splice(idx, 1)
    } else {
      lanes[idx] = parents[0]
      for (let i = 1; i < parents.length; i++) {
        if (!lanes.includes(parents[i])) lanes.push(parents[i])
      }
    }
  }
  return commits
}

/**
 * Parses `git status --porcelain=v1 -z` output.
 * Rename/copy entries carry the new path first, then the original path as the next NUL field.
 */
export function parsePorcelainStatus(raw: string): ChangeItem[] {
  const items: ChangeItem[] = []
  const parts = raw.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (!entry || entry.length < 3) continue
    const index = entry[0] ?? ' '
    const worktree = entry[1] ?? ' '
    const path = entry.slice(3)
    if (!path) continue
    const item: ChangeItem = { path, index, worktree }
    if (index === 'R' || index === 'C' || worktree === 'R' || worktree === 'C') {
      const orig = parts[i + 1]
      if (orig) {
        item.origPath = orig
        i++
      }
    }
    items.push(item)
  }
  return items
}

const STATUS_LABELS: Record<string, string> = {
  U: 'Untracked',
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type Changed',
  '?': 'Untracked'
}

export function statusLabel(code: string): string {
  return STATUS_LABELS[code] ?? 'Modified'
}

/** Badge shown in the Source Control file tree. */
export function statusBadge(item: ChangeItem, staged: boolean): { code: string; label: string } {
  if (item.index === '?' || item.worktree === '?') return { code: 'U', label: 'Untracked' }
  const raw = staged ? item.index : item.worktree
  const letter = (raw || 'M').trim() || 'M'
  return { code: letter, label: statusLabel(letter) }
}

export function splitChanges(changes: ChangeItem[]): { staged: ChangeItem[]; unstaged: ChangeItem[] } {
  const staged: ChangeItem[] = []
  const unstaged: ChangeItem[] = []
  for (const change of changes) {
    const isUntracked = change.index === '?' || change.worktree === '?'
    if (isUntracked) {
      unstaged.push(change)
      continue
    }
    if (change.index !== ' ' && change.index !== '!') staged.push(change)
    if (change.worktree !== ' ' && change.worktree !== '!') unstaged.push(change)
  }
  return { staged, unstaged }
}

/** `git rev-list --left-right --count HEAD...@{upstream}` prints `<ahead>\t<behind>`. */
export function parseAheadBehind(raw: string): { ahead: number; behind: number } {
  const parts = raw.trim().split(/\s+/)
  const ahead = Number(parts[0] ?? '0')
  const behind = Number(parts[1] ?? '0')
  return {
    ahead: Number.isFinite(ahead) && ahead > 0 ? ahead : 0,
    behind: Number.isFinite(behind) && behind > 0 ? behind : 0
  }
}

const REF_ORDER: Record<GraphRefType, number> = { head: 0, branch: 1, remote: 2, tag: 3, stash: 4 }

export function compareGraphRefs(a: GraphRef, b: GraphRef): number {
  const order = REF_ORDER[a.type] - REF_ORDER[b.type]
  if (order !== 0) return order
  return a.name.localeCompare(b.name)
}

export function sortGraphRefs(refs: GraphRef[]): GraphRef[] {
  return [...refs].sort(compareGraphRefs)
}

/** Parses `git for-each-ref` with `%(objectname) %(refname) %(*objectname) %(*objecttype)` lines. */
export function collectRefs(raw: string, colorFor: (name: string) => string): Map<string, GraphRef[]> {
  const map = new Map<string, GraphRef[]>()
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = trimmed.split(' ')
    const objectname = parts[0]
    const refname = parts[1]
    const deref = parts[2] ?? ''
    const derefType = parts[3] ?? ''
    if (!objectname || !refname) continue
    if (refname === 'refs/remotes/origin/HEAD' || refname.endsWith('/HEAD')) {
      if (refname.startsWith('refs/remotes/')) continue
    }
    let kind: { type: GraphRefType; name: string; fullName: string } | null = null
    if (refname.startsWith('refs/heads/')) {
      kind = { type: 'branch', name: refname.slice('refs/heads/'.length), fullName: refname }
    } else if (refname.startsWith('refs/remotes/')) {
      kind = { type: 'remote', name: refname.slice('refs/remotes/'.length), fullName: refname }
    } else if (refname.startsWith('refs/tags/')) {
      kind = { type: 'tag', name: refname.slice('refs/tags/'.length), fullName: refname }
    } else if (refname === 'refs/stash') {
      kind = { type: 'stash', name: 'stash@{0}', fullName: refname }
    }
    if (!kind) continue
    // Annotated tags: the dereferenced commit is the ref's peeled object name.
    let hash = objectname
    if (kind.type === 'tag') {
      if (derefType === 'commit' && deref) hash = deref
      else if (deref && derefType !== 'tag') hash = deref
    }
    const list = map.get(hash) ?? []
    list.push({ name: kind.name, type: kind.type, color: colorFor(kind.name), fullName: kind.fullName })
    map.set(hash, list)
  }
  return map
}

export interface StashEntry {
  name: string
  hash: string
  subject: string
  date: number | null
}

/** Parses `git stash list --format=%H%x00%gd%x00%s%x00%ct` output. */
export function parseStashList(raw: string): StashEntry[] {
  const out: StashEntry[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    const fields = line.split('\0')
    const hash = fields[0] ?? ''
    const name = fields[1] ?? ''
    if (!hash || !name) continue
    const ct = Number(fields[3] ?? '0')
    out.push({
      hash,
      name,
      subject: fields[2] ?? '',
      date: ct > 0 ? ct * 1000 : null
    })
  }
  return out
}

/** Parses `git diff --name-status -z` output. */
export function parseNameStatusZ(raw: string): ChangedFile[] {
  const files: ChangedFile[] = []
  const parts = raw.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const statusToken = parts[i]
    if (!statusToken) continue
    const status = statusToken[0] ?? 'M'
    if (status === 'R' || status === 'C') {
      const oldPath = parts[i + 1]
      const newPath = parts[i + 2]
      if (!oldPath || !newPath) break
      files.push({ status, oldPath, path: newPath })
      i += 2
    } else {
      const filePath = parts[i + 1]
      if (!filePath) break
      files.push({ status, path: filePath })
      i += 1
    }
  }
  return files
}

/** Parses `git remote -v` output into unique remotes. */
export function parseRemotes(raw: string): RemoteInfo[] {
  const byName = new Map<string, RemoteInfo>()
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = /^(\S+)\t(.+?)\s+\((fetch|push)\)$/.exec(trimmed)
    if (!match) continue
    const name = match[1]
    const url = match[2]
    const kind = match[3]
    let info = byName.get(name)
    if (!info) {
      info = { name, url }
      byName.set(name, info)
    }
    if (kind === 'fetch') info.url = url
    else if (url !== info.url) info.pushUrl = url
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Parses `git for-each-ref --format=%(refname)` output into branch/tag choices. */
export function parseBranchRefs(raw: string, currentBranch: string | null): BranchInfo[] {
  const locals: BranchInfo[] = []
  const remotes: BranchInfo[] = []
  const tags: BranchInfo[] = []
  for (const line of raw.split('\n')) {
    const ref = line.trim()
    if (!ref) continue
    if (ref.startsWith('refs/heads/')) {
      const name = ref.slice('refs/heads/'.length)
      locals.push({ name, type: 'local', current: name === currentBranch })
    } else if (ref.startsWith('refs/remotes/')) {
      const name = ref.slice('refs/remotes/'.length)
      if (name.endsWith('/HEAD')) continue
      remotes.push({ name, type: 'remote' })
    } else if (ref.startsWith('refs/tags/')) {
      tags.push({ name: ref.slice('refs/tags/'.length), type: 'tag' })
    }
  }
  locals.sort((a, b) => a.name.localeCompare(b.name))
  remotes.sort((a, b) => a.name.localeCompare(b.name))
  tags.sort((a, b) => a.name.localeCompare(b.name))
  return [...locals, ...remotes, ...tags]
}

/** Common GitHub-style emoji shortcodes used in commit messages. */
export const EMOJI_SHORTCODES: Record<string, string> = {
  '+1': '👍',
  '-1': '👎',
  alien: '👽',
  art: '🎨',
  bug: '🐛',
  bulb: '💡',
  chart: '📊',
  check: '✅',
  'checkered_flag': '🏁',
  construction: '🚧',
  fire: '🔥',
  gear: '⚙️',
  globe: '🌐',
  guard: '💂',
  heart: '❤️',
  heavy_check_mark: '✔️',
  hourglass: '⌛',
  information_source: 'ℹ️',
  key: '🔑',
  lock: '🔒',
  mag: '🔍',
  memo: '📝',
  package: '📦',
  pencil: '📝',
  pushpin: '📌',
  recycle: '♻️',
  rocket: '🚀',
  rotating_light: '🚨',
  shield: '🛡️',
  sparkles: '✨',
  star: '⭐',
  tada: '🎉',
  test_tube: '🧪',
  trash: '🗑️',
  triangular_flag_on_post: '🚩',
  warning: '⚠️',
  wrench: '🔧',
  x: '❌',
  zap: '⚡',
  arrow_up: '⬆️',
  arrow_down: '⬇️',
  arrow_left: '⬅️',
  arrow_right: '➡️',
  boom: '💥',
  clap: '👏',
  eyes: '👀',
  facepalm: '🤦',
  construction_worker: '👷',
  green_heart: '💚',
  broken_heart: '💔',
  white_check_mark: '✅',
  heavy_plus_sign: '➕',
  heavy_minus_sign: '➖',
  book: '📖',
  books: '📚',
  clipboard: '📋',
  computer: '💻',
  floppy_disk: '💾',
  hammer: '🔨',
  link: '🔗',
  loudspeaker: '📢',
  new: '🆕',
  question: '❓',
  speech_balloon: '💬',
  stopwatch: '⏱️',
  sunglasses: '😎',
  trophy: '🏆',
  twisted_rightwards_arrows: '🔀',
  rewind: '⏪',
  fast_forward: '⏩',
  headphones: '🎧',
  sunny: '☀️',
  rainbow: '🌈',
  coffee: '☕',
  cookie: '🍪',
  muscle: '💪',
  pray: '🙏',
  thumbsup: '👍',
  thumbsdown: '👎'
}

export function emojify(text: string): string {
  if (!text || text.indexOf(':') === -1) return text
  return text.replace(/:([a-z0-9_+-]+):/gi, (full, code: string) => {
    const emoji = EMOJI_SHORTCODES[code] ?? EMOJI_SHORTCODES[code.toLowerCase()]
    return emoji ?? full
  })
}

/** Short label for commit type: merge commits get 🔀, reverts get ⏪. */
export function commitTypePrefix(commit: { parents: string[]; subject: string }): string {
  const subject = commit.subject.trim()
  if (commit.parents.length > 1) return subject.startsWith('🔀') ? '' : '🔀 '
  if (/^revert(\(|:|\s|$)/i.test(subject) || /^Revert "/.test(subject) || /^revert\b/i.test(subject)) {
    return subject.startsWith('⏪') ? '' : '⏪ '
  }
  return ''
}

export function formatShortHash(hash: string, length = 8): string {
  return hash.slice(0, length)
}

export type RepoScopeMode =
  | 'explicit'
  | 'project'
  | 'folder'
  | 'working'
  | 'recent'
  | 'remote-host'
  | 'all'
  | 'none'
  | 'session'
  | 'modified'

export interface RemoteDiscoveryMappingSummary {
  hostKey: string
  hostLabel: string
  roots: string[]
  discovered: number
  truncated: boolean
  durationMs: number
  error?: string
}

export interface RemoteDiscoverySummary {
  mappings: RemoteDiscoveryMappingSummary[]
  durationMs: number
}

export interface MetaWorkspacesOutput {
  repos: RepoSummary[]
  focusedWorkspaceId: string | null
  scope?: RepoScopeMode
  remoteHostId?: string
  notice?: string
  /** Session scope UI surface (optional, additive). */
  scopeLabel?: string
  selectedSessionKey?: string | null
  sessionChoices?: SessionChoiceSummary[]
  sessionHint?: string
  remoteDiscovery?: RemoteDiscoverySummary
  otherDirtyRepos?: RepoSummary[]
  otherDirtyCount?: number
  otherRecentRepos?: RepoSummary[]
  otherRecentCount?: number
}

export function isLocalHostId(hostId: HostId | undefined): boolean {
  return !hostId || hostId === 'local' || hostId === 'null'
}

export function remoteHostNotice(hostId: HostId): string {
  const host = hostId && hostId !== 'null' ? hostId : 'remote'
  return `此工作区由 ${host} 托管，请在 ${host} 的 Orca 安装并启用 git-graph（当前 Orca 版本暂不支持跨主机插件 UI）`
}

export interface MetaWorkspacesInput {
  workspaceId?: string
  projectId?: string
  hostId?: HostId
  repoKey?: string
  scope?: 'current' | 'all' | 'session' | 'modified'
  sessionKey?: string
  scopeRoot?: string
  refresh?: boolean
}

export interface ScopedWorkspaces {
  workspaces: WorkspaceRow[]
  projects: ProjectRow[]
  mode: RepoScopeMode
}

function normHostId(hostId: HostId | undefined): string {
  if (!hostId || hostId === 'null') return ''
  return hostId
}

function normComparePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function pathInside(child: string, parent: string): boolean {
  const childPath = normComparePath(child)
  const parentPath = normComparePath(parent)
  if (!childPath || !parentPath) return false
  return childPath === parentPath || childPath.startsWith(parentPath + '/')
}

/**
 * Scopes the full workspace list to the current Orca context:
 * - explicit repoKey / projectId / workspaceId
 * - the focused workspace's git project and all of its worktrees (main pinned first later)
 * - git projects contained inside a focused folder workspace
 * - otherwise git worktrees with active workers ("worker-related worktrees")
 */
export function filterWorkspacesForScope(
  workspaces: WorkspaceRow[],
  projects: ProjectRow[],
  options: WorkspaceScopeInput = {}
): ScopedWorkspaces {
  const projectById = new Map<string, ProjectRow>()
  for (const project of projects) projectById.set(project.id, project)
  const gitWorktrees = workspaces.filter(
    (workspace) =>
      workspace.kind === 'worktree' &&
      workspace.projectId &&
      projectById.get(workspace.projectId)?.kind === 'git'
  )
  const gitProjects = projects.filter((project) => project.kind === 'git')

  const projectKey = (workspace: WorkspaceRow): string =>
    `${normHostId(workspace.hostId)}::${workspace.projectId ?? ''}`

  const selectByKeys = (keys: Set<string>, mode: RepoScopeMode): ScopedWorkspaces => {
    if (keys.size === 0) return { workspaces: [], projects: [], mode: 'none' }
    const selected = gitWorktrees.filter((workspace) => keys.has(projectKey(workspace)))
    if (selected.length === 0) return { workspaces: [], projects: [], mode: 'none' }
    const projectIds = new Set(selected.map((workspace) => workspace.projectId))
    return {
      workspaces: selected,
      projects: projects.filter((project) => projectIds.has(project.id)),
      mode
    }
  }

  if (options.scope === 'all') {
    return { workspaces: gitWorktrees, projects: gitProjects, mode: 'all' }
  }

  if (options.repoKey) {
    const sep = options.repoKey.indexOf('::')
    const host = sep >= 0 ? options.repoKey.slice(0, sep) : ''
    const projectId = sep >= 0 ? options.repoKey.slice(sep + 2) : options.repoKey
    return selectByKeys(new Set([`${normHostId(host)}::${projectId}`]), 'explicit')
  }

  if (options.projectId) {
    const keys = new Set<string>()
    for (const workspace of gitWorktrees) {
      if (workspace.projectId !== options.projectId) continue
      if (options.hostId !== undefined && normHostId(workspace.hostId) !== normHostId(options.hostId)) {
        continue
      }
      keys.add(projectKey(workspace))
    }
    return selectByKeys(keys, 'explicit')
  }

  const targetId = options.workspaceId || options.focusedWorkspaceId || undefined
  if (targetId) {
    const row = workspaces.find((workspace) => workspace.id === targetId)
    if (row) {
      if (row.kind === 'worktree' && row.projectId) {
        const scoped = selectByKeys(new Set([`${normHostId(row.hostId)}::${row.projectId}`]), 'project')
        if (scoped.workspaces.length > 0) return scoped
      } else if (row.kind === 'folder' && row.path) {
        const keys = new Set<string>()
        for (const workspace of gitWorktrees) {
          if (pathInside(workspace.path, row.path)) {
            keys.add(projectKey(workspace))
            continue
          }
          const project = workspace.projectId ? projectById.get(workspace.projectId) : undefined
          if (project && pathInside(project.path, row.path)) keys.add(projectKey(workspace))
        }
        const scoped = selectByKeys(keys, 'folder')
        if (scoped.workspaces.length > 0) return scoped
      }
    }
  }

  const workingKeys = new Set<string>()
  for (const workspace of gitWorktrees) {
    const state = workspace.status?.state
    if (state === 'working' || state === 'permission') workingKeys.add(projectKey(workspace))
  }
  if (workingKeys.size > 0) {
    const scoped = selectByKeys(workingKeys, 'working')
    if (scoped.workspaces.length > 0) return scoped
  }

  // Owner often works in a bot/chat folder workspace while workers are idle
  // between turns. In that case keep the most recently active git project so
  // Source Control still shows the relevant worker repo instead of an empty list.
  let recent: WorkspaceRow | null = null
  let recentActivity = 0
  for (const workspace of gitWorktrees) {
    const activity = workspace.status?.lastActivityAt
    if (typeof activity !== 'number' || !Number.isFinite(activity)) continue
    if (activity > recentActivity) {
      recent = workspace
      recentActivity = activity
    }
  }
  if (recent && recentActivity > 0) {
    const scoped = selectByKeys(new Set([projectKey(recent)]), 'recent')
    if (scoped.workspaces.length > 0) return scoped
  }

  return { workspaces: [], projects: [], mode: 'none' }
}

export type WorkspaceScopeInput = Omit<MetaWorkspacesInput, 'scope'> & {
  focusedWorkspaceId?: string | null
  scope?: 'current' | 'all'
}
