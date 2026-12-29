// Helper NDJSON JSON-RPC server: hello handshake, typed read/write ops,
// per-repository write serialization, chunked responses, size caps/truncation
// flags and structured errors.

import * as path from 'node:path'
import {
  HELPER_CHUNK_METHOD,
  HELPER_DEFAULT_CHUNK_BYTES,
  HELPER_MAX_FILE_TEXT_BYTES,
  HELPER_MAX_LOG_LIMIT,
  HELPER_MAX_LOG_OFFSET,
  HELPER_MAX_PATCH_BYTES,
  HELPER_MAX_RESPONSE_BYTES,
  HELPER_PROTOCOL_VERSION,
  HELPER_VERSION,
  HELPER_WRITE_OPS,
  RemoteHelperError,
  helperOpNames,
  isHelperWriteMethod,
  isJsonRpcId,
  type HelperChunkedResult,
  type HelperChunkNotification,
  type HelperHelloResult,
  type HelperRepoDiscoverParams,
  type HelperRepoDiscoverResult,
  type HelperRepoStatus,
  type HelperRpcError,
  type HelperRpcRequest,
  type HelperRpcResponse,
  type HelperStatusBatchParams,
  type HelperStatusBatchResult,
  type HelperWrittenDocument,
  type RemoteHelperErrorCode
} from '../../../core/helper-protocol'
import {
  MetadataConflictError,
  etagOf,
  isMetadataConflictError,
  writeDiffDocumentCore,
  writeGraphDocumentCore
} from '../../../core/metadata-core'
import type { GitOpInput } from '../../../model'
import type { HelperGitOptions, HelperWorkspace } from './git-backend'
import {
  HelperGitBackend,
  assertPlainObject,
  classifyWriteFailure,
  validateBranchText,
  validateCommitish,
  validateEtag,
  validateFileList,
  validateGitOp,
  validateMessage,
  validateOptionalBoolean,
  validateRepoRelativePath,
  validateTagName,
  validateText
} from './git-backend'
import {
  readBranches,
  readCommitDetail,
  readCompare,
  readFileDiff,
  readGraphData,
  readRefsContaining,
  readRemotes,
  SC_DATA_DEFAULT_LIMIT,
  SC_DATA_MAX_BYTES,
  SC_DATA_MAX_LIMIT,
  readScData,
  readStashes,
  readTagDetail,
  type ReadBackend
} from '../../../core/read-ops'
import {
  checkoutScCore,
  commitScCore,
  discardScCore,
  runGitOpCore,
  stageScCore,
  syncScCore,
  unstageScCore
} from '../../../core/write-ops'
import type {
  BranchInfo,
  CommitDetail,
  CompareResult,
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
} from '../../../model'

export interface HelperServerOptions extends HelperGitOptions {
  chunkBytes?: number
  maxFileTextBytes?: number
  maxPatchBytes?: number
  maxResponseBytes?: number
  /** Discovery cache TTL in ms (default 15000; 0 disables caching). */
  discoveryCacheTtlMs?: number
  /** Status batch cache TTL in ms (default 15000; 0 disables caching). */
  statusCacheTtlMs?: number
}

function clampBytes(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback
  return Math.max(256, Math.min(Math.floor(value), max))
}

function capText(value: string | null, maxBytes: number): { value: string | null; truncated: boolean } {
  if (value === null) return { value: null, truncated: false }
  const buffer = Buffer.from(value, 'utf8')
  if (buffer.length <= maxBytes) return { value, truncated: false }
  return { value: buffer.subarray(0, maxBytes).toString('utf8'), truncated: true }
}

function errorResponse(
  id: string | number | null,
  code: RemoteHelperErrorCode,
  message: string,
  rpcCode = -32000
): HelperRpcResponse {
  const error: HelperRpcError = { code: rpcCode, message, data: { code } }
  return { jsonrpc: '2.0', id, error }
}

function classifyReadError(error: unknown): RemoteHelperError {
  if (error instanceof RemoteHelperError) return error
  if (isMetadataConflictError(error)) {
    return new RemoteHelperError('conflict', error.message)
  }
  const message = error instanceof Error ? error.message : String(error)
  if (/not a valid object name|unknown revision|bad revision|bad object|does not exist|not found/i.test(message)) {
    return new RemoteHelperError('not_found', message)
  }
  if (/timed out/i.test(message)) return new RemoteHelperError('timeout', message)
  return new RemoteHelperError('git_failed', message || 'git read operation failed')
}

function discoveryCacheKey(params: HelperRepoDiscoverParams): string {
  const roots = Array.isArray(params.roots) ? params.roots.map((root) => path.resolve(String(root))).sort() : null
  const knownPaths = Array.isArray(params.knownPaths)
    ? params.knownPaths.map((known) => path.resolve(String(known))).sort()
    : []
  return JSON.stringify({
    roots,
    knownPaths,
    maxDepth: typeof params.maxDepth === 'number' ? Math.max(0, Math.min(4, Math.floor(params.maxDepth))) : 4,
    limit: typeof params.limit === 'number' ? Math.max(1, Math.min(200, Math.floor(params.limit))) : 200
  })
}

export class HelperServer {
  private readonly backend: HelperGitBackend
  private readonly chunkBytes: number
  private readonly maxFileTextBytes: number
  private readonly maxPatchBytes: number
  private readonly maxResponseBytes: number
  private readonly discoveryCacheTtlMs: number
  private readonly statusCacheTtlMs: number
  private helloed = false
  private readonly writeQueues = new Map<string, Promise<void>>()
  private readonly discoveryCache = new Map<
    string,
    { expiresAt: number; value: HelperRepoDiscoverResult }
  >()
  private readonly statusCache = new Map<string, { expiresAt: number; value: HelperRepoStatus }>()
  private readEpoch = 0

  constructor(options: HelperServerOptions) {
    this.backend = new HelperGitBackend(options)
    this.chunkBytes = Math.max(256, Math.floor(options.chunkBytes ?? HELPER_DEFAULT_CHUNK_BYTES))
    this.maxFileTextBytes = Math.max(256, Math.floor(options.maxFileTextBytes ?? HELPER_MAX_FILE_TEXT_BYTES))
    this.maxPatchBytes = Math.max(256, Math.floor(options.maxPatchBytes ?? HELPER_MAX_PATCH_BYTES))
    this.maxResponseBytes = Math.max(1024, Math.floor(options.maxResponseBytes ?? HELPER_MAX_RESPONSE_BYTES))
    this.discoveryCacheTtlMs = Math.max(0, Math.floor(options.discoveryCacheTtlMs ?? 15000))
    this.statusCacheTtlMs = Math.max(0, Math.floor(options.statusCacheTtlMs ?? 15000))
  }

  helloResult(): HelperHelloResult {
    return {
      protocolVersion: HELPER_PROTOCOL_VERSION,
      helperVersion: HELPER_VERSION,
      nodeVersion: process.version,
      platform: process.platform,
      capabilities: {
        readOnly: false,
        ops: helperOpNames(),
        writeOps: HELPER_WRITE_OPS.map(String)
      }
    }
  }

  /** Parses and handles one NDJSON request line; returns NDJSON lines to write. */
  async handleLine(line: string): Promise<string[]> {
    if (typeof line !== 'string' || line.trim().length === 0) return []
    if (Buffer.byteLength(line, 'utf8') > 64 * 1024) {
      return [JSON.stringify(errorResponse(null, 'too_large', 'Request line exceeds size cap', -32600))]
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (error) {
      return [
        JSON.stringify(
          errorResponse(
            null,
            'git_failed',
            `Parse error: ${error instanceof Error ? error.message : String(error)}`,
            -32700
          )
        )
      ]
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [JSON.stringify(errorResponse(null, 'git_failed', 'Invalid JSON-RPC request', -32600))]
    }
    const raw = parsed as Partial<HelperRpcRequest>
    const id = isJsonRpcId(raw.id) ? raw.id : null
    if (raw.id === undefined) return [] // JSON-RPC notification: no response
    if (raw.jsonrpc !== '2.0' || typeof raw.method !== 'string') {
      return [JSON.stringify(errorResponse(id, 'git_failed', 'Invalid JSON-RPC request', -32600))]
    }
    const request: HelperRpcRequest = {
      jsonrpc: '2.0',
      id: id as string | number,
      method: raw.method,
      params: raw.params
    }
    try {
      const result = await this.dispatch(request.method, request.params)
      return this.encodeSuccess(request.id, result)
    } catch (error) {
      const helperError = classifyReadError(error)
      return [
        JSON.stringify(
          errorResponse(
            request.id,
            helperError.code,
            helperError.message,
            helperError.code === 'unsupported_version' ? -32001 : -32000
          )
        )
      ]
    }
  }

  private async dispatch(method: string, rawParams: unknown): Promise<unknown> {
    if (method === 'hello') {
      const params = rawParams === undefined || rawParams === null ? {} : assertPlainObject(rawParams, 'hello params')
      if (params.protocolVersion !== HELPER_PROTOCOL_VERSION) {
        throw new RemoteHelperError(
          'unsupported_version',
          `Unsupported helper protocol version: ${String(params.protocolVersion)} (expected ${HELPER_PROTOCOL_VERSION})`
        )
      }
      this.helloed = true
      return this.helloResult()
    }
    if (!this.helloed) {
      throw new RemoteHelperError('unauthorized', 'hello handshake is required before any operation')
    }
    if (method === 'repo.resolve') {
      const params = assertPlainObject(rawParams, 'repo.resolve params')
      const workspace = await this.backend.resolveWorkspace(params.path)
      return this.backend.toRepoRef(workspace)
    }
    if (method === 'repo.discover') {
      const params = assertPlainObject(rawParams, 'repo.discover params') as HelperRepoDiscoverParams
      if (params.fresh === true) this.discoveryCache.clear()
      const key = discoveryCacheKey(params)
      const cached = this.discoveryCache.get(key)
      if (this.discoveryCacheTtlMs > 0 && cached && cached.expiresAt > Date.now()) {
        return { ...cached.value, durationMs: 0 }
      }
      const epoch = this.readEpoch
      const discovered = await this.backend.discoverRepos(params)
      if (this.discoveryCacheTtlMs > 0 && this.readEpoch === epoch) {
        this.discoveryCache.set(key, {
          expiresAt: Date.now() + this.discoveryCacheTtlMs,
          value: discovered
        })
      }
      return discovered
    }
    if (method === 'status.batch') {
      const params = assertPlainObject(rawParams, 'status.batch params') as unknown as HelperStatusBatchParams
      return await this.statusBatchCached(params)
    }
    if (!helperOpNames().includes(method)) {
      // No generic shell/exec RPC: only the typed operations exist.
      throw new RemoteHelperError('git_failed', `Method not found: ${method}`)
    }
    const params = assertPlainObject(rawParams, `${method} params`)
    if (isHelperWriteMethod(method)) this.invalidateReadCaches()
    try {
      return await this.dispatchReadOrWrite(method, params)
    } finally {
      if (isHelperWriteMethod(method)) this.invalidateReadCaches()
    }
  }

  private async dispatchReadOrWrite(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'sc.data':
        return await this.scData(params)
      case 'graph.log':
        return await this.graphLog(params)
      case 'graph.commitDetail':
        return await this.commitDetail(params)
      case 'graph.compare':
        return await this.compare(params)
      case 'graph.refsContaining':
        return await this.refsContaining(params)
      case 'diff.file':
        return await this.fileDiff(params)
      case 'refs.branches':
        return await this.branches(params)
      case 'remotes.list':
        return await this.remotes(params)
      case 'tags.detail':
        return await this.tagDetail(params)
      case 'stashes.list':
        return await this.stashes(params)
      case 'file.stat':
        return await this.fileStat(params)
      case 'sc.commit':
        return await this.scCommit(params)
      case 'sc.stage':
        return await this.scStage(params)
      case 'sc.unstage':
        return await this.scUnstage(params)
      case 'sc.discard':
        return await this.scDiscard(params)
      case 'sc.checkout':
        return await this.scCheckout(params)
      case 'sc.sync':
        return await this.scSync(params)
      case 'git.op':
        return await this.gitOp(params)
      case 'metadata.writeGraph':
        return await this.metadataWriteGraph(params)
      case 'metadata.writeDiff':
        return await this.metadataWriteDiff(params)
      default:
        throw new RemoteHelperError('git_failed', `Method not found: ${method}`)
    }
  }

  private invalidateReadCaches(): void {
    this.readEpoch++
    this.discoveryCache.clear()
    this.statusCache.clear()
  }

  private async statusBatchCached(params: HelperStatusBatchParams): Promise<HelperStatusBatchResult> {
    const started = Date.now()
    if (params.fresh === true) this.statusCache.clear()
    const rawRoots = (params as { roots?: unknown }).roots
    if (!Array.isArray(rawRoots)) {
      throw new RemoteHelperError('git_failed', 'status.batch roots must be an array')
    }
    if (rawRoots.length > 200) {
      throw new RemoteHelperError('git_failed', 'status.batch roots: at most 200 roots are supported')
    }
    // Validate roots even when a cached result could be reused.
    const roots: string[] = []
    for (let i = 0; i < rawRoots.length; i++) {
      const value = rawRoots[i]
      if (typeof value !== 'string' || value.length === 0) {
        throw new RemoteHelperError('forbidden_path', `status.batch roots[${i}]: must be a non-empty path`)
      }
      roots.push(this.backend.validateAllowedDirectory(value, `roots[${i}]`))
    }
    const untracked = (params as { untracked?: unknown }).untracked === 'normal' ? 'normal' : 'all'
    const unique = [...new Set(roots)]
    const now = Date.now()
    const resultsByRoot = new Map<string, HelperRepoStatus>()
    const missing: string[] = []
    for (const root of unique) {
      const cached =
        this.statusCacheTtlMs > 0 ? this.statusCache.get(`${root}\u0000${untracked}`) : undefined
      if (cached && cached.expiresAt > now) {
        resultsByRoot.set(root, cached.value)
      } else {
        missing.push(root)
      }
    }
    let truncated = false
    if (missing.length > 0) {
      const epoch = this.readEpoch
      const batch = await this.backend.statusBatch({
        ...(params as Omit<HelperStatusBatchParams, 'roots'>),
        roots: missing,
        untracked
      })
      truncated = batch.truncated
      for (const status of batch.results) {
        resultsByRoot.set(status.path, status)
        if (this.statusCacheTtlMs > 0 && status.error !== 'timeout' && this.readEpoch === epoch) {
          this.statusCache.set(`${status.path}\u0000${untracked}`, {
            expiresAt: Date.now() + this.statusCacheTtlMs,
            value: status
          })
        }
      }
    }
    const results = unique.map(
      (root) =>
        resultsByRoot.get(root) ?? {
          path: root,
          branch: null,
          head: null,
          detached: false,
          upstream: null,
          ahead: 0,
          behind: 0,
          staged: 0,
          unstaged: 0,
          untracked: 0,
          conflicted: 0,
          total: 0,
          error: 'missing result'
        }
    )
    return {
      results,
      truncated,
      durationMs: Date.now() - started,
      generatedAt: Date.now()
    }
  }

  private async withRepo<T>(
    params: Record<string, unknown>,
    fn: (backend: ReadBackend, canonicalRepoRoot: string, toplevel: string) => Promise<T>
  ): Promise<T> {
    const workspace = await this.backend.resolveWorkspace(params.repoPath ?? params.path)
    const readBackend = this.backend.createReadBackend(workspace)
    return fn(readBackend, workspace.canonicalRepoRoot, workspace.toplevel)
  }

  /** Serializes write operations per canonical repository root (in-process lock + git's own index.lock). */
  private async withWriteRepo<T>(
    params: Record<string, unknown>,
    fn: (workspace: HelperWorkspace) => Promise<T>
  ): Promise<T> {
    const workspace = await this.backend.resolveWorkspace(params.repoPath ?? params.path)
    const key = workspace.canonicalRepoRoot
    const previous = this.writeQueues.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => gate)
    this.writeQueues.set(key, tail)
    await previous
    try {
      return await fn(workspace)
    } finally {
      release()
      if (this.writeQueues.get(key) === tail) this.writeQueues.delete(key)
    }
  }

  private assertWriteResult<T extends { ok?: boolean; committed?: boolean; reason?: string }>(result: T): T {
    const code = classifyWriteFailure(result)
    if (code === 'locked' || code === 'conflict') {
      throw new RemoteHelperError(code, result.reason || `git write failed (${code})`)
    }
    return result
  }

  private async scData(params: Record<string, unknown>): Promise<ScData> {
    try {
      const rawOffset = params.offset
      const offset =
        typeof rawOffset === 'number' && Number.isFinite(rawOffset) && rawOffset > 0
          ? Math.min(Math.floor(rawOffset), 1_000_000_000)
          : 0
      const rawLimit = params.limit
      const limit =
        typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit >= 1
          ? Math.max(1, Math.min(Math.floor(rawLimit), SC_DATA_MAX_LIMIT))
          : SC_DATA_DEFAULT_LIMIT
      const maxBytes = clampBytes(params.maxBytes, SC_DATA_MAX_BYTES, SC_DATA_MAX_BYTES)
      return await this.withRepo(params, async (backend, canonicalRepoRoot) => {
        const repoKey =
          typeof params.repoKey === 'string' && params.repoKey ? params.repoKey : canonicalRepoRoot
        const repoName = typeof params.repoName === 'string' ? params.repoName : undefined
        return await readScData(backend, repoKey, repoName, { offset, limit, maxBytes })
      })
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  private async graphLog(params: Record<string, unknown>): Promise<GraphData> {
    try {
      const limitRaw = params.limit ?? 100
      if (typeof limitRaw !== 'number' || !Number.isFinite(limitRaw) || !Number.isInteger(limitRaw) || limitRaw < 1) {
        throw new RemoteHelperError('git_failed', 'graph.log limit must be a positive integer')
      }
      if (limitRaw > HELPER_MAX_LOG_LIMIT) {
        throw new RemoteHelperError('too_large', `graph.log limit exceeds ${HELPER_MAX_LOG_LIMIT}`)
      }
      const offsetRaw = params.offset ?? 0
      if (
        typeof offsetRaw !== 'number' ||
        !Number.isFinite(offsetRaw) ||
        !Number.isInteger(offsetRaw) ||
        offsetRaw < 0
      ) {
        throw new RemoteHelperError('git_failed', 'graph.log offset must be a non-negative integer')
      }
      if (offsetRaw > HELPER_MAX_LOG_OFFSET) {
        throw new RemoteHelperError('too_large', `graph.log offset exceeds ${HELPER_MAX_LOG_OFFSET}`)
      }
      const maxBytes =
        typeof params.maxBytes === 'number' && Number.isFinite(params.maxBytes) && params.maxBytes > 0
          ? Math.floor(params.maxBytes)
          : undefined
      return await this.withRepo(params, async (backend, canonicalRepoRoot, toplevel) => {
        const repoKey =
          typeof params.repoKey === 'string' && params.repoKey ? params.repoKey : canonicalRepoRoot
        const repoName =
          typeof params.repoName === 'string' && params.repoName ? params.repoName : path.basename(toplevel)
        const data = await readGraphData(backend, repoKey, repoName, limitRaw, offsetRaw)
        if (maxBytes) {
          let serialized = JSON.stringify(data)
          while (Buffer.byteLength(serialized, 'utf8') > maxBytes && data.commits.length > 0) {
            data.commits = data.commits.slice(0, Math.max(0, Math.floor(data.commits.length / 2)))
            data.truncated = true
            serialized = JSON.stringify(data)
          }
        }
        return data
      })
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  private async commitDetail(params: Record<string, unknown>): Promise<CommitDetail> {
    try {
      const hash = validateCommitish(params.hash, 'hash')
      const maxBytes = clampBytes(params.maxBytes, this.maxPatchBytes, this.maxPatchBytes)
      return await this.withRepo(params, async (backend) => {
        const detail = await readCommitDetail(backend, hash)
        const capped = capText(detail.patch, maxBytes)
        if (capped.truncated) {
          detail.patch = capped.value ?? ''
          detail.patchTruncated = true
        }
        return detail
      })
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  private async compare(params: Record<string, unknown>): Promise<CompareResult> {
    try {
      const from = validateCommitish(params.from, 'from', true)
      const to = validateCommitish(params.to, 'to', true)
      const maxBytes = clampBytes(params.maxBytes, this.maxPatchBytes, this.maxPatchBytes)
      return await this.withRepo(params, async (backend) => {
        const result = await readCompare(backend, from, to)
        const capped = capText(result.patch, maxBytes)
        if (capped.truncated) {
          result.patch = capped.value ?? ''
          result.patchTruncated = true
        }
        return result
      })
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  private async refsContaining(params: Record<string, unknown>): Promise<{ refs: GraphRef[] }> {
    try {
      const hash = validateCommitish(params.hash, 'hash')
      return await this.withRepo(params, async (backend) => ({
        refs: await readRefsContaining(backend, hash)
      }))
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  private async fileDiff(params: Record<string, unknown>): Promise<ScFileDiff> {
    try {
      const file = validateRepoRelativePath(params.file)
      const staged = params.staged === true
      const base =
        params.base === undefined || params.base === null
          ? null
          : validateCommitish(params.base, 'base')
      const commit =
        params.commit === undefined || params.commit === null
          ? undefined
          : validateCommitish(params.commit, 'commit')
      const maxBytes = clampBytes(params.maxBytes, this.maxFileTextBytes, this.maxPatchBytes)
      return await this.withRepo(params, async (backend) => {
        const diff = await readFileDiff(
          backend,
          file,
          staged,
          commit ? { base, commit } : undefined
        )
        const patch = capText(diff.patch, maxBytes)
        const oldText = capText(diff.oldText, maxBytes)
        const newText = capText(diff.newText, maxBytes)
        if (patch.truncated) diff.patchTruncated = true
        if (oldText.truncated) diff.oldTextTruncated = true
        if (newText.truncated) diff.newTextTruncated = true
        if (patch.truncated || oldText.truncated || newText.truncated) diff.truncated = true
        diff.patch = patch.value ?? ''
        diff.oldText = oldText.value
        diff.newText = newText.value
        return diff
      })
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  private async branches(params: Record<string, unknown>): Promise<{ branches: BranchInfo[] }> {
    try {
      return await this.withRepo(params, async (backend) => ({
        branches: await readBranches(backend)
      }))
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  private async remotes(params: Record<string, unknown>): Promise<{ remotes: RemoteInfo[] }> {
    try {
      return await this.withRepo(params, async (backend) => ({
        remotes: await readRemotes(backend)
      }))
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  private async tagDetail(params: Record<string, unknown>): Promise<TagDetail> {
    try {
      const name = validateTagName(params.name)
      return await this.withRepo(params, async (backend) => {
        try {
          return await readTagDetail(backend, name)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          throw new RemoteHelperError(
            /not found/i.test(message) ? 'not_found' : 'git_failed',
            message || `Cannot read tag ${name}`
          )
        }
      })
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  private async stashes(params: Record<string, unknown>): Promise<{ stashes: StashEntry[] }> {
    try {
      return await this.withRepo(params, async (backend) => ({
        stashes: await readStashes(backend)
      }))
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  private async fileStat(params: Record<string, unknown>): Promise<{
    exists: boolean
    isFile: boolean
    size: number | null
  }> {
    try {
      const file = validateRepoRelativePath(params.file)
      const workspace = await this.backend.resolveWorkspace(params.repoPath ?? params.path)
      return this.backend.statRepoFile(workspace, file)
    } catch (error) {
      throw classifyReadError(error)
    }
  }

  // ---- Phase 2 typed write operations ----

  private async scCommit(params: Record<string, unknown>): Promise<ScCommitOutput> {
    if (typeof params.message !== 'string') {
      throw new RemoteHelperError('forbidden_path', 'commit message must be a string')
    }
    const message = validateMessage(params.message, 'commit message')
    const mode = params.mode
    if (mode !== 'all' && mode !== 'staged') {
      throw new RemoteHelperError('forbidden_path', 'commit mode must be "all" or "staged"')
    }
    let expectedHead: string | null | undefined
    if (params.expectedHead !== undefined) {
      expectedHead = params.expectedHead === null ? null : validateCommitish(params.expectedHead, 'expectedHead')
    }
    let statusDigest: string | undefined
    if (params.statusDigest !== undefined) {
      statusDigest = validateText(params.statusDigest, 'statusDigest', 128)
    }
    return await this.withWriteRepo(params, async (workspace) => {
      const backend = this.backend.createWriteBackend(workspace)
      const result = await commitScCore(backend, {
        workspaceId: '',
        path: workspace.workspaceRoot,
        message,
        mode,
        ...(expectedHead !== undefined ? { expectedHead } : {}),
        ...(statusDigest !== undefined ? { statusDigest } : {})
      })
      if (!result.committed && result.code === 'conflict') {
        throw new RemoteHelperError('conflict', result.reason || 'commit conflict')
      }
      return this.assertWriteResult(result)
    })
  }

  private async scStage(params: Record<string, unknown>): Promise<ScActionResult> {
    const files = validateFileList(params.files)
    return await this.withWriteRepo(params, async (workspace) => {
      const backend = this.backend.createWriteBackend(workspace)
      return this.assertWriteResult(await stageScCore(backend, files))
    })
  }

  private async scUnstage(params: Record<string, unknown>): Promise<ScActionResult> {
    const files = validateFileList(params.files)
    return await this.withWriteRepo(params, async (workspace) => {
      const backend = this.backend.createWriteBackend(workspace)
      return this.assertWriteResult(await unstageScCore(backend, files.length > 0 ? files : undefined))
    })
  }

  private async scDiscard(params: Record<string, unknown>): Promise<ScActionResult> {
    const files = validateFileList(params.files)
    return await this.withWriteRepo(params, async (workspace) => {
      const backend = this.backend.createWriteBackend(workspace)
      return this.assertWriteResult(await discardScCore(backend, files))
    })
  }

  private async scCheckout(params: Record<string, unknown>): Promise<ScActionResult> {
    const ref = validateCommitish(params.ref, 'ref')
    return await this.withWriteRepo(params, async (workspace) => {
      const backend = this.backend.createWriteBackend(workspace)
      return this.assertWriteResult(await checkoutScCore(backend, ref))
    })
  }

  private async scSync(params: Record<string, unknown>): Promise<ScActionResult> {
    return await this.withWriteRepo(params, async (workspace) => {
      const backend = this.backend.createWriteBackend(workspace)
      return this.assertWriteResult(await syncScCore(backend))
    })
  }

  private async gitOp(params: Record<string, unknown>): Promise<GitOpResult> {
    const op = validateGitOp(params.op)
    return await this.withWriteRepo(params, async (workspace) => {
      const backend = this.backend.createWriteBackend(workspace)
      const input = { ...op, path: workspace.workspaceRoot } as GitOpInput
      return this.assertWriteResult(await runGitOpCore(backend, input))
    })
  }

  private async metadataWriteGraph(params: Record<string, unknown>): Promise<HelperWrittenDocument> {
    const workspaceId = validateText(params.workspaceId, 'workspaceId', 512)
    const repoKey = validateText(params.repoKey, 'repoKey', 2048)
    const repoName = validateText(params.repoName, 'repoName', 1024, true)
    const hostId = params.hostId === null || params.hostId === undefined ? null : validateText(params.hostId, 'hostId', 512)
    const branch = validateBranchText(params.branch)
    const expectedEtag = validateEtag(params.expectedEtag)
    const reuseTab = validateOptionalBoolean(params.reuseTab, 'reuseTab') === true
    const metadataRoot = typeof params.metadataRoot === 'string' ? params.metadataRoot : undefined
    if (params.path !== undefined) validateText(params.path, 'path', 4096)
    return await this.withWriteRepo(params, async (workspace) => {
      let metadataWorkspace = workspace
      if (metadataRoot) {
        try {
          metadataWorkspace = await this.backend.resolveWorkspace(metadataRoot)
        } catch {
          metadataWorkspace = workspace
        }
      }
      const backend = this.backend.createMetadataBackend(metadataWorkspace)
      try {
        const written = await writeGraphDocumentCore(
          backend,
          {
            workspaceId,
            repoKey,
            repoName,
            hostId,
            path: workspace.workspaceRoot,
            branch,
            reuseTab,
            repoRoot: workspace.toplevel
          },
          { expectedEtag }
        )
        return {
          relFile: written.relFile,
          file: written.file,
          etag: written.etag ?? etagOf(JSON.stringify(written.payload)),
          payload: written.payload
        }
      } catch (error) {
        if (error instanceof MetadataConflictError || isMetadataConflictError(error)) {
          throw new RemoteHelperError('conflict', error.message)
        }
        throw error
      }
    })
  }

  private async metadataWriteDiff(params: Record<string, unknown>): Promise<HelperWrittenDocument> {
    const workspaceId = validateText(params.workspaceId, 'workspaceId', 512)
    const file = validateRepoRelativePath(params.file)
    const staged = validateOptionalBoolean(params.staged, 'staged') ?? false
    const base =
      params.base === undefined || params.base === null
        ? undefined
        : validateCommitish(params.base, 'base')
    const commit =
      params.commit === undefined || params.commit === null
        ? undefined
        : validateCommitish(params.commit, 'commit')
    const repoKey =
      params.repoKey === undefined || params.repoKey === null
        ? undefined
        : validateText(params.repoKey, 'repoKey', 2048)
    const repoName =
      params.repoName === undefined || params.repoName === null
        ? undefined
        : validateText(params.repoName, 'repoName', 1024, true)
    const hostId =
      params.hostId === undefined
        ? undefined
        : params.hostId === null
          ? null
          : validateText(params.hostId, 'hostId', 512)
    const expectedEtag = validateEtag(params.expectedEtag)
    const reuseTab = validateOptionalBoolean(params.reuseTab, 'reuseTab')
    const metadataRoot = typeof params.metadataRoot === 'string' ? params.metadataRoot : undefined
    if (params.path !== undefined) validateText(params.path, 'path', 4096)
    return await this.withWriteRepo(params, async (workspace) => {
      let metadataWorkspace = workspace
      if (metadataRoot) {
        try {
          metadataWorkspace = await this.backend.resolveWorkspace(metadataRoot)
        } catch {
          metadataWorkspace = workspace
        }
      }
      const backend = this.backend.createMetadataBackend(metadataWorkspace)
      try {
        const written = await writeDiffDocumentCore(
          backend,
          {
            workspaceId,
            ...(repoKey !== undefined ? { repoKey } : {}),
            ...(repoName !== undefined ? { repoName } : {}),
            ...(hostId !== undefined ? { hostId } : {}),
            path: workspace.workspaceRoot,
            file,
            staged,
            ...(base !== undefined ? { base } : {}),
            ...(commit !== undefined ? { commit } : {}),
            ...(reuseTab !== undefined ? { reuseTab } : {}),
            repoRoot: workspace.toplevel
          },
          { expectedEtag }
        )
        return {
          relFile: written.relFile,
          file: written.file,
          etag: written.etag ?? etagOf(JSON.stringify(written.payload)),
          payload: written.payload
        }
      } catch (error) {
        if (error instanceof MetadataConflictError || isMetadataConflictError(error)) {
          throw new RemoteHelperError('conflict', error.message)
        }
        throw error
      }
    })
  }

  private encodeSuccess(id: string | number, result: unknown): string[] {
    let serialized: string
    try {
      serialized = JSON.stringify(result)
    } catch (error) {
      return [
        JSON.stringify(
          errorResponse(
            id,
            'git_failed',
            `Result is not JSON serializable: ${error instanceof Error ? error.message : String(error)}`
          )
        )
      ]
    }
    const bytes = Buffer.byteLength(serialized, 'utf8')
    if (bytes > this.maxResponseBytes) {
      return [
        JSON.stringify(errorResponse(id, 'too_large', `Result exceeds response cap (${bytes} > ${this.maxResponseBytes})`))
      ]
    }
    const direct: HelperRpcResponse = { jsonrpc: '2.0', id, result }
    if (bytes <= this.chunkBytes) return [JSON.stringify(direct)]
    const base64 = Buffer.from(serialized, 'utf8').toString('base64')
    const total = Math.ceil(base64.length / this.chunkBytes)
    const lines: string[] = []
    for (let seq = 0; seq < total; seq++) {
      const frame: HelperChunkNotification = {
        jsonrpc: '2.0',
        method: HELPER_CHUNK_METHOD,
        params: {
          id,
          seq,
          total,
          data: base64.slice(seq * this.chunkBytes, (seq + 1) * this.chunkBytes)
        }
      }
      lines.push(JSON.stringify(frame))
    }
    const chunked: HelperChunkedResult = { __orcaChunked: true, total, bytes }
    lines.push(JSON.stringify({ jsonrpc: '2.0', id, result: chunked } satisfies HelperRpcResponse))
    return lines
  }
}

export function createHelperServer(options: HelperServerOptions): HelperServer {
  return new HelperServer(options)
}
