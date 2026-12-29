// Typed NDJSON JSON-RPC protocol shared by the helper engine, the SSH stdio
// transport and tests. Pure contract: no Node built-ins, no Orca imports.

import type {
  BranchInfo,
  CommitDetail,
  CompareResult,
  GitOpInput,
  GitOpResult,
  GraphData,
  GraphRef,
  RemoteInfo,
  ScActionResult,
  ScCommitOutput,
  ScData,
  ScFileDiff,
  StashEntry,
  TagDetail
} from '../model'

export const HELPER_PROTOCOL_VERSION = 2
export const HELPER_VERSION = '0.4.0'

/** JSON-RPC method used for chunk frames before a chunked response. */
export const HELPER_CHUNK_METHOD = 'orca/chunk'

/** Hard protocol caps (payloads above these are truncated or refused). */
export const HELPER_DEFAULT_CHUNK_BYTES = 32 * 1024
export const HELPER_MAX_FRAME_BYTES = 16 * 1024 * 1024
export const HELPER_MAX_REQUEST_BYTES = 64 * 1024
export const HELPER_MAX_PATCH_BYTES = 2 * 1024 * 1024
export const HELPER_MAX_FILE_TEXT_BYTES = 1024 * 1024
export const HELPER_MAX_RESPONSE_BYTES = 8 * 1024 * 1024
export const HELPER_MAX_LOG_LIMIT = 5000
export const HELPER_MAX_LOG_OFFSET = 100000
export const HELPER_MAX_PATH_LENGTH = 4096
export const HELPER_MAX_REF_LENGTH = 1024

export type RemoteHelperErrorCode =
  | 'unauthorized'
  | 'forbidden_path'
  | 'not_a_repo'
  | 'not_found'
  | 'git_failed'
  | 'timeout'
  | 'too_large'
  | 'disconnected'
  | 'unsupported_version'
  | 'cancelled'
  | 'conflict'
  | 'locked'
  | 'uncertain'

export const REMOTE_HELPER_ERROR_CODES: readonly RemoteHelperErrorCode[] = [
  'unauthorized',
  'forbidden_path',
  'not_a_repo',
  'not_found',
  'git_failed',
  'timeout',
  'too_large',
  'disconnected',
  'unsupported_version',
  'cancelled',
  'conflict',
  'locked',
  'uncertain'
]

export function isRemoteHelperErrorCode(value: unknown): value is RemoteHelperErrorCode {
  return typeof value === 'string' && (REMOTE_HELPER_ERROR_CODES as readonly string[]).includes(value)
}

export class RemoteHelperError extends Error {
  readonly code: RemoteHelperErrorCode
  readonly retryable: boolean
  readonly detail?: string

  constructor(code: RemoteHelperErrorCode, message: string, options: { retryable?: boolean; detail?: string } = {}) {
    super(message)
    this.name = 'RemoteHelperError'
    this.code = code
    this.retryable = options.retryable ?? (code === 'disconnected' || code === 'timeout')
    this.detail = options.detail
  }
}

export function isRemoteHelperError(value: unknown): value is RemoteHelperError {
  return value instanceof RemoteHelperError || (typeof value === 'object' && value !== null && (value as { name?: string }).name === 'RemoteHelperError' && isRemoteHelperErrorCode((value as { code?: unknown }).code))
}

export function remoteHelperError(code: RemoteHelperErrorCode, message: string, detail?: string): RemoteHelperError {
  return new RemoteHelperError(code, message, { detail })
}

/** JSON-RPC error object carried in the `error` field of a response. */
export interface HelperRpcError {
  code: number
  message: string
  data?: { code?: RemoteHelperErrorCode; detail?: string }
}

export interface HelperRpcRequest {
  jsonrpc: '2.0'
  id: string | number
  method: string
  params?: unknown
}

export interface HelperRpcSuccess {
  jsonrpc: '2.0'
  id: string | number
  result: unknown
}

export interface HelperRpcFailure {
  jsonrpc: '2.0'
  id: string | number | null
  error: HelperRpcError
}

export type HelperRpcResponse = HelperRpcSuccess | HelperRpcFailure

export interface HelperChunkNotification {
  jsonrpc: '2.0'
  method: typeof HELPER_CHUNK_METHOD
  params: {
    id: string | number
    seq: number
    total: number
    data: string
  }
}

/** Final normal response used when the result was streamed as chunk frames. */
export interface HelperChunkedResult {
  __orcaChunked: true
  total: number
  bytes: number
}

export interface HelperHelloParams {
  protocolVersion: number
  client?: string
  clientVersion?: string
}

export interface HelperHelloResult {
  protocolVersion: number
  helperVersion: string
  nodeVersion: string
  platform: string
  capabilities: {
    readOnly: false
    ops: string[]
    writeOps: string[]
  }
}

export interface HelperRepoRef {
  /** Canonical (realpath) requested workspace root. */
  workspaceRoot: string
  /** Canonical toplevel of the worktree (`git rev-parse --show-toplevel`). */
  toplevel: string
  /** Canonical common git dir (`git rev-parse --git-common-dir` resolved). */
  commonGitDir: string
  /**
   * Canonical repository identity used for repoKey: the common git dir when
   * available, otherwise the toplevel (bare repository). Never hostId/workspaceId.
   */
  canonicalRepoRoot: string
  isBare: boolean
}

export interface HelperResolveParams {
  path: string
}

export interface HelperRepoDiscoverParams {
  /** Absolute roots inside allow-roots; defaults to every helper allow-root. */
  roots?: string[]
  /** Directory depth bound from each root (0..4, default 4). */
  maxDepth?: number
  /** Hard cap on returned repositories (<= 200, default 200). */
  limit?: number
  /** Extra known worktree/repo paths inside allow-roots to include (for example Orca worktrees). */
  knownPaths?: string[]
  /** Skip the helper discovery cache. */
  fresh?: boolean
}

export interface HelperRepoDiscoveryEntry {
  /** Canonical worktree toplevel path. */
  path: string
  name: string
  /** Canonical absolute git dir of this worktree. */
  gitDir: string
  /** Canonical common git dir (repository identity for repoKey). */
  commonGitDir: string
  canonicalRepoRoot: string
  isBare: boolean
  isLinkedWorktree: boolean
  isSubmodule: boolean
  /** Requested discovery root (or known path) that yielded this repository. */
  scopeRoot: string
  lastCommitAt: number | null
  lastRefCommitAt: number | null
  lastActivityAt: number | null
}

export interface HelperRepoDiscoverResult {
  roots: string[]
  repos: HelperRepoDiscoveryEntry[]
  scanned: number
  skipped: number
  truncated: boolean
  durationMs: number
  generatedAt: number
}

export interface HelperStatusBatchParams {
  /** Absolute repository/worktree roots inside allow-roots. */
  roots: string[]
  /** Parallel git status workers (1..6, default 6). */
  concurrency?: number
  /** Per-repository git timeout in ms (1000..15000, default 5000). */
  timeoutMs?: number
  /** `all` (default) expands untracked files so counts match sc.data; `normal` collapses directories. */
  untracked?: 'normal' | 'all'
  /** Skip the helper status cache. */
  fresh?: boolean
}

export interface HelperRepoStatus {
  path: string
  branch: string | null
  head: string | null
  detached: boolean
  upstream: string | null
  ahead: number
  behind: number
  staged: number
  unstaged: number
  untracked: number
  conflicted: number
  /** Unique changed paths (matches sc.data changes length). */
  total: number
  error?: string
}

export interface HelperStatusBatchResult {
  results: HelperRepoStatus[]
  truncated: boolean
  durationMs: number
  generatedAt: number
}

export interface HelperScDataParams {
  repoPath: string
  repoKey?: string
  repoName?: string
  /** Zero-based change offset (pagination for huge worktrees). */
  offset?: number
  /** Maximum changes in this page (clamped by the helper). */
  limit?: number
  /** Soft response byte budget (clamped under the Orca plugin 1 MB limit). */
  maxBytes?: number
}

export interface HelperGraphLogParams {
  repoPath: string
  repoKey?: string
  repoName?: string
  limit?: number
  offset?: number
  /** Soft cap for the whole serialized result before truncation. */
  maxBytes?: number
}

export interface HelperCommitDetailParams {
  repoPath: string
  hash: string
  maxBytes?: number
}

export interface HelperCompareParams {
  repoPath: string
  from: string
  to: string
  maxBytes?: number
}

export interface HelperRefsContainingParams {
  repoPath: string
  hash: string
}

export interface HelperFileDiffParams {
  repoPath: string
  file: string
  staged?: boolean
  base?: string | null
  commit?: string
  maxBytes?: number
}

export interface HelperRepoParams {
  repoPath: string
}

export interface HelperTagDetailParams {
  repoPath: string
  name: string
}

export interface HelperFileStatParams {
  repoPath: string
  file: string
}

export interface HelperFileStatResult {
  exists: boolean
  isFile: boolean
  size: number | null
}

/** Distributive omit so the GitOpInput discriminated union keeps its action fields. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

export type HelperGitOpInput = DistributiveOmit<GitOpInput, 'path' | 'workspaceId' | 'hostId'>

export interface HelperScCommitParams {
  repoPath: string
  message: string
  mode: 'all' | 'staged'
  expectedHead?: string | null
  statusDigest?: string
}

export interface HelperScFilesParams {
  repoPath: string
  files?: string[]
}

export interface HelperScCheckoutParams {
  repoPath: string
  ref: string
}

export interface HelperScSyncParams {
  repoPath: string
}

export interface HelperGitOpParams {
  repoPath: string
  op: HelperGitOpInput
}

export interface HelperGraphDocumentParams {
  repoPath: string
  workspaceId: string
  repoKey: string
  repoName: string
  hostId: string | null
  path: string
  branch: string | null
  /** Reuse one stable preview .orcg descriptor instead of per-repo path. */
  reuseTab?: boolean
  /** Optional owning/bridge workspace root where the preview descriptor is written (payload path stays target repo). */
  metadataRoot?: string
  expectedEtag?: string | null
}

export interface HelperDiffDocumentParams {
  repoPath: string
  workspaceId: string
  repoKey?: string
  repoName?: string
  hostId?: string | null
  path: string
  file: string
  staged?: boolean
  base?: string | null
  commit?: string
  /** Reuse preview.orcdiff (default true); false writes a unique per-target descriptor. */
  reuseTab?: boolean
  /** Optional owning/bridge workspace root where the preview descriptor is written (payload path stays target repo). */
  metadataRoot?: string
  expectedEtag?: string | null
}

export interface HelperWrittenDocument {
  /** Workspace-relative metadata path using forward slashes. */
  relFile: string
  /** Remote absolute path inside the workspace `.orca-git-graph/` allowlist. */
  file: string
  /** Content etag used for CAS checks. */
  etag: string
  payload: Record<string, unknown>
}

export interface HelperMethodMap {
  hello: { params: HelperHelloParams; result: HelperHelloResult }
  'repo.resolve': { params: HelperResolveParams; result: HelperRepoRef }
  'repo.discover': { params: HelperRepoDiscoverParams; result: HelperRepoDiscoverResult }
  'status.batch': { params: HelperStatusBatchParams; result: HelperStatusBatchResult }
  'sc.data': { params: HelperScDataParams; result: ScData }
  'graph.log': { params: HelperGraphLogParams; result: GraphData }
  'graph.commitDetail': { params: HelperCommitDetailParams; result: CommitDetail }
  'graph.compare': { params: HelperCompareParams; result: CompareResult }
  'graph.refsContaining': { params: HelperRefsContainingParams; result: { refs: GraphRef[] } }
  'diff.file': { params: HelperFileDiffParams; result: ScFileDiff }
  'refs.branches': { params: HelperRepoParams; result: { branches: BranchInfo[] } }
  'remotes.list': { params: HelperRepoParams; result: { remotes: RemoteInfo[] } }
  'tags.detail': { params: HelperTagDetailParams; result: TagDetail }
  'stashes.list': { params: HelperRepoParams; result: { stashes: StashEntry[] } }
  'file.stat': { params: HelperFileStatParams; result: HelperFileStatResult }
  'sc.commit': { params: HelperScCommitParams; result: ScCommitOutput }
  'sc.stage': { params: HelperScFilesParams; result: ScActionResult }
  'sc.unstage': { params: HelperScFilesParams; result: ScActionResult }
  'sc.discard': { params: HelperScFilesParams; result: ScActionResult }
  'sc.checkout': { params: HelperScCheckoutParams; result: ScActionResult }
  'sc.sync': { params: HelperScSyncParams; result: ScActionResult }
  'git.op': { params: HelperGitOpParams; result: GitOpResult }
  'metadata.writeGraph': { params: HelperGraphDocumentParams; result: HelperWrittenDocument }
  'metadata.writeDiff': { params: HelperDiffDocumentParams; result: HelperWrittenDocument }
}

export type HelperMethod = keyof HelperMethodMap

export const HELPER_READ_OPS: readonly HelperMethod[] = [
  'repo.resolve',
  'repo.discover',
  'status.batch',
  'sc.data',
  'graph.log',
  'graph.commitDetail',
  'graph.compare',
  'graph.refsContaining',
  'diff.file',
  'refs.branches',
  'remotes.list',
  'tags.detail',
  'stashes.list',
  'file.stat'
]

export const HELPER_WRITE_OPS: readonly HelperMethod[] = [
  'sc.commit',
  'sc.stage',
  'sc.unstage',
  'sc.discard',
  'sc.checkout',
  'sc.sync',
  'git.op',
  'metadata.writeGraph',
  'metadata.writeDiff'
]

export const HELPER_ALL_OPS: readonly HelperMethod[] = [...HELPER_READ_OPS, ...HELPER_WRITE_OPS]

export function isHelperWriteMethod(method: string): boolean {
  return (HELPER_WRITE_OPS as readonly string[]).includes(method)
}

export function helperOpNames(): string[] {
  return HELPER_ALL_OPS.map(String)
}

export function isJsonRpcId(value: unknown): value is string | number {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
}

export function isChunkNotification(value: unknown): value is HelperChunkNotification {
  if (!value || typeof value !== 'object') return false
  const frame = value as { method?: unknown; params?: unknown }
  if (frame.method !== HELPER_CHUNK_METHOD) return false
  const params = frame.params as { id?: unknown; seq?: unknown; total?: unknown; data?: unknown } | undefined
  return Boolean(
    params &&
      isJsonRpcId(params.id) &&
      typeof params.seq === 'number' &&
      typeof params.total === 'number' &&
      typeof params.data === 'string'
  )
}
