// Shared types for the P3 graph-next mhutchie v1.4.6 web UI port + Orca adapter.
// Adapted from mhutchie/vscode-git-graph v1.4.6 (MIT), commit
// e56379d616f8b0b8ee075497948131c31639f6b1; see THIRD_PARTY_NOTICES.md.

import type {
  BranchInfo,
  CommitDetail,
  CompareResult,
  GitOpInput,
  GitOpResult,
  GitUserDetailsInput,
  GitUserDetailsOutput,
  GraphCommit,
  GraphData,
  GraphRef,
  PreviewConfig,
  PreviewConfigOutput,
  PreviewConfigUpdate,
  RemoteDeployHelperInput,
  RemoteDeployHelperOutput,
  RemoteInfo,
  ScOpenDiffInput,
  ScOpenDiffOutput,
  TagDetail
} from '../model'

export type {
  BranchInfo,
  CommitDetail,
  CompareResult,
  GitOpInput,
  GitOpResult,
  GitUserDetailsInput,
  GitUserDetailsOutput,
  GraphCommit,
  GraphData,
  GraphRef,
  PreviewConfig,
  PreviewConfigOutput,
  PreviewConfigUpdate,
  RemoteDeployHelperInput,
  RemoteDeployHelperOutput,
  RemoteInfo,
  ScOpenDiffInput,
  ScOpenDiffOutput,
  TagDetail
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
/** Action-only git.op payload; the adapter adds path/workspaceId/hostId from the active target. */
export type GitOpAction = DistributiveOmit<GitOpInput, 'path' | 'workspaceId' | 'hostId'>
export type GitRef = GraphRef
export type GitTarget = GraphTarget

export interface GraphMeta {
  repoKey?: string
  repoName?: string
  workspaceId?: string
  hostId?: string | null
  path?: string
  branch?: string | null
  [key: string]: unknown
}

export interface GraphTarget {
  repoKey: string
  repoName: string
  workspaceId: string
  hostId: string | null
  path: string
  branch: string | null
  label: string
  isMain?: boolean
  isRemote?: boolean
}

export interface WorkspacesResult {
  targets: GraphTarget[]
  notice?: string
  scopeLabel?: string
  sessionHint?: string
  remoteHostId?: string
  focusedWorkspaceId?: string | null
}

export interface RemoteConfigHost {
  hostKey: string
  matchHostId: string
  pathPrefix: string
  transport: string
  sshTarget?: string
  sshHost?: string
  sshPort?: number
  sshUser?: string
  authMethod?: 'agent' | 'key' | 'password'
  keyPath?: string
  hasPassword?: boolean
  hasKeyPassphrase?: boolean
  nodePath?: string
  helperPath?: string
  autoDeployHelper?: boolean
  allowRoots: string[]
  createdAt: number
}

export interface RemoteConfigSnapshot {
  mode: 'helper' | 'standard'
  hosts: RemoteConfigHost[]
  saved: boolean
  error?: string
}

export interface BranchFilter {
  mode: 'all' | 'selected' | 'glob'
  patterns: string[]
  selected: string[]
}

export interface ColumnState {
  widths: Record<string, number>
  hidden: Record<string, boolean>
  /** Optional explicit graph column width; null/unset = auto fit to the lanes. */
  graphWidth?: number | null
}

export interface SettingsState {
  dateFormat: 'Date & Time' | 'Date Only' | 'Relative'
  dateType: 'Author Date' | 'Commit Date'
  graphStyle: 'rounded' | 'angular'
  initialLoadCommits: number
  loadMoreCommits: number
  showCurrentBranchByDefault: boolean
  showUncommittedChanges: boolean
  autoCenterCommitDetailsView: boolean
  fetchAvatars: boolean
  maxDepthOfRepoSearch: number
  showStatusBarItem: boolean
  tabIconColourTheme: 'colour' | 'grey'
  issueLink: { enabled: boolean; template: string }
  pr: { enabled: boolean; template: string; baseBranch: string }
  palette: string[] | null
}

/** A commit row as rendered by the mhutchie table/graph. */
export interface DisplayCommit {
  /** Stable UI target key: commit hash or 'uncommitted'. */
  target: string
  /** Hash used by the mhutchie Graph vertex lookup ('*' for uncommitted). */
  graphHash: string
  parentHashes: string[]
  author: string
  email: string
  authorDate: number
  commitDate: number
  subject: string
  refs: GraphRef[]
  kind: 'HEAD' | 'node'
  muted: boolean
  isUncommitted: boolean
  uncommittedCount?: number
}

/** mhutchie v1.4.6 GitCommitNode-compatible shape (used by Graph + shim). */
export interface MhutchieCommitNode {
  hash: string
  parentHashes: string[]
  author: string
  email: string
  /** Seconds since epoch (mhutchie v1.4.6 date model). */
  date: number
  message: string
  refs: { hash?: string; name: string; type: string }[]
}

export interface MhutchieCommitDetails {
  hash: string
  parents: string[]
  author: string
  email: string
  /** Seconds since epoch. */
  date: number
  committer: string
  body: string
  fileChanges: {
    oldFilePath: string
    newFilePath: string
    type: string
    additions: number | null
    deletions: number | null
  }[]
}

export interface ContextMenuItem {
  title: string
  onClick?: () => void
  disabled?: boolean
  danger?: boolean
  separator?: boolean
  keybinding?: string
  /** Renders a non-clickable group header (e.g. "Columns"). */
  header?: boolean
}

export type ContextMenuElement = ContextMenuItem | null

export interface DetailState {
  kind: 'commit' | 'uncommitted' | 'compare'
  hash?: string
  from?: string
  to?: string
  loading?: boolean
  error?: string
  data?: CommitDetail | CompareResult
  parent?: string | null
}

export interface ExpandedCommit {
  id: number
  hash: string
  srcElem: HTMLElement | null
  commitDetails: unknown | null
  fileTree: unknown | null
}

export interface UserDetailsState {
  loaded: boolean
  loading: boolean
  saving: boolean
  userName: string
  userEmail: string
  scope: 'local' | 'global'
  error: string
  status: string
}

export interface GitArchiveInput {
  path: string
  workspaceId?: string
  hostId?: string | null
  repoKey?: string
  repoName?: string
  ref: string
  format?: 'zip' | 'tar'
}

export interface GitArchiveOutput {
  ok: boolean
  path?: string
  fileName?: string
  bytes?: number
  commit?: string
  format?: 'zip' | 'tar'
  code?: string
  reason?: string
}

export interface GitArchiveChunkResponse {
  ok: boolean
  archiveId?: string
  offset?: number
  bytes?: number
  total?: number
  chunkBase64?: string
  eof?: boolean
  code?: string
  reason?: string
}

export interface GitArchiveMetadataResponse {
  ok: boolean
  archiveId?: string
  bytes?: number
  fileName?: string
  mimeType?: string
  commit?: string
  format?: 'zip' | 'tar'
  code?: string
  reason?: string
}
