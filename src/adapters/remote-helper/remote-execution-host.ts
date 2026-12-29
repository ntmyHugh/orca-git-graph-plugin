// Remote execution host adapter: maps typed plugin operations onto helper
// JSON-RPC methods over the persistent SSH stdio transport.

import {
  RemoteHelperError,
  type HelperDiffDocumentParams,
  type HelperFileStatResult,
  type HelperGitOpInput,
  type HelperGraphDocumentParams,
  type HelperRepoDiscoverParams,
  type HelperRepoDiscoverResult,
  type HelperRepoRef,
  type HelperStatusBatchParams,
  type HelperStatusBatchResult,
  type HelperWrittenDocument
} from '../../core/helper-protocol'
import {
  remoteRepoKey,
  type TempRemoteHostConfig,
  type WorkspaceRef
} from '../../core/remote-config'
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
} from '../../model'
import type { RemoteHelperTransport, TransportRequestOptions } from './ssh-stdio-transport'

export interface RemoteCallOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

export interface RemoteHelperClient {
  readonly mapping: TempRemoteHostConfig
  readonly workspace: WorkspaceRef
  resolveRepo(repoPath?: string): Promise<HelperRepoRef>
  canonicalRepoKey(): Promise<string>
  discoverRepos?(
    input?: HelperRepoDiscoverParams,
    options?: RemoteCallOptions
  ): Promise<HelperRepoDiscoverResult>
  statusBatch?(
    input: HelperStatusBatchParams,
    options?: RemoteCallOptions
  ): Promise<HelperStatusBatchResult>
  scData(
    repoName?: string,
    options?: RemoteCallOptions,
    page?: { offset?: number; limit?: number; maxBytes?: number }
  ): Promise<ScData>
  graphData(input: { limit?: number; repoName?: string }, options?: RemoteCallOptions): Promise<GraphData>
  commitDetail(hash: string, options?: RemoteCallOptions): Promise<CommitDetail>
  compare(from: string, to: string, options?: RemoteCallOptions): Promise<CompareResult>
  refsContaining(hash: string, options?: RemoteCallOptions): Promise<GraphRef[]>
  fileDiff(
    file: string,
    staged: boolean,
    diffOptions?: { base?: string | null; commit?: string },
    options?: RemoteCallOptions
  ): Promise<ScFileDiff>
  branches(options?: RemoteCallOptions): Promise<BranchInfo[]>
  remotes(options?: RemoteCallOptions): Promise<RemoteInfo[]>
  tagDetail(name: string, options?: RemoteCallOptions): Promise<TagDetail>
  stashes(options?: RemoteCallOptions): Promise<StashEntry[]>
  fileStat(file: string, options?: RemoteCallOptions): Promise<HelperFileStatResult>
  commitSc(
    input: {
      message: string
      mode: 'all' | 'staged'
      expectedHead?: string | null
      statusDigest?: string
    },
    options?: RemoteCallOptions
  ): Promise<ScCommitOutput>
  stageSc(files?: string[], options?: RemoteCallOptions): Promise<ScActionResult>
  unstageSc(files?: string[], options?: RemoteCallOptions): Promise<ScActionResult>
  discardSc(files?: string[], options?: RemoteCallOptions): Promise<ScActionResult>
  checkoutSc(ref: string, options?: RemoteCallOptions): Promise<ScActionResult>
  syncSc(options?: RemoteCallOptions): Promise<ScActionResult>
  gitOp(input: HelperGitOpInput, options?: RemoteCallOptions): Promise<GitOpResult>
  writeGraphDocument(
    input: Omit<HelperGraphDocumentParams, 'repoPath'>,
    options?: RemoteCallOptions
  ): Promise<HelperWrittenDocument>
  writeDiffDocument(
    input: Omit<HelperDiffDocumentParams, 'repoPath'>,
    options?: RemoteCallOptions
  ): Promise<HelperWrittenDocument>
  close(): Promise<void>
}

function assertRepoRef(value: unknown): HelperRepoRef {
  if (!value || typeof value !== 'object') {
    throw new RemoteHelperError('git_failed', 'Helper returned an invalid repo.resolve result')
  }
  const ref = value as Partial<HelperRepoRef>
  if (
    typeof ref.workspaceRoot !== 'string' ||
    typeof ref.toplevel !== 'string' ||
    typeof ref.commonGitDir !== 'string' ||
    typeof ref.canonicalRepoRoot !== 'string' ||
    typeof ref.isBare !== 'boolean' ||
    !ref.canonicalRepoRoot.startsWith('/')
  ) {
    throw new RemoteHelperError('git_failed', 'Helper returned an invalid repo.resolve result')
  }
  return ref as HelperRepoRef
}

function assertObject<T>(value: unknown, label: string): T {
  if (!value || typeof value !== 'object') {
    throw new RemoteHelperError('git_failed', `Helper returned an invalid ${label} result`)
  }
  return value as T
}

export class SshRemoteHelperClient implements RemoteHelperClient {
  readonly mapping: TempRemoteHostConfig
  readonly workspace: WorkspaceRef
  private readonly transport: RemoteHelperTransport
  private readonly repoCache = new Map<string, Promise<HelperRepoRef>>()

  constructor(mapping: TempRemoteHostConfig, workspace: WorkspaceRef, transport: RemoteHelperTransport) {
    this.mapping = mapping
    this.workspace = workspace
    this.transport = transport
  }

  async resolveRepo(repoPath: string = this.workspace.rootPath): Promise<HelperRepoRef> {
    const cached = this.repoCache.get(repoPath)
    if (cached) return await cached
    const promise = this.transport
      .request<HelperRepoRef>('repo.resolve', { path: repoPath }, { retry: true })
      .then(assertRepoRef)
    this.repoCache.set(repoPath, promise)
    try {
      return await promise
    } catch (error) {
      this.repoCache.delete(repoPath)
      throw error
    }
  }

  async canonicalRepoKey(): Promise<string> {
    const repo = await this.resolveRepo()
    return remoteRepoKey(this.mapping.hostKey, repo.canonicalRepoRoot)
  }

  async discoverRepos(
    input: HelperRepoDiscoverParams = {},
    options?: RemoteCallOptions
  ): Promise<HelperRepoDiscoverResult> {
    const result = assertObject<HelperRepoDiscoverResult>(
      await this.transport.request(
        'repo.discover',
        { ...input },
        this.requestOptions({ timeoutMs: 9000, ...options })
      ),
      'repo.discover'
    )
    if (!Array.isArray(result.repos) || !Array.isArray(result.roots)) {
      throw new RemoteHelperError('git_failed', 'Helper returned an invalid repo.discover result')
    }
    return result
  }

  async statusBatch(
    input: HelperStatusBatchParams,
    options?: RemoteCallOptions
  ): Promise<HelperStatusBatchResult> {
    const result = assertObject<HelperStatusBatchResult>(
      await this.transport.request(
        'status.batch',
        { ...input },
        this.requestOptions({ timeoutMs: 12000, ...options })
      ),
      'status.batch'
    )
    if (!Array.isArray(result.results)) {
      throw new RemoteHelperError('git_failed', 'Helper returned an invalid status.batch result')
    }
    return result
  }

  private requestOptions(options?: RemoteCallOptions): TransportRequestOptions {
    return {
      retry: true,
      ...(options?.signal ? { signal: options.signal } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    }
  }

  /** Writes never auto-retry; the transport also enforces this by method name. */
  private writeRequestOptions(options?: RemoteCallOptions): TransportRequestOptions {
    return {
      retry: false,
      ...(options?.signal ? { signal: options.signal } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    }
  }

  async scData(
    repoName?: string,
    options?: RemoteCallOptions,
    page: { offset?: number; limit?: number; maxBytes?: number } = {}
  ): Promise<ScData> {
    const repo = await this.resolveRepo()
    const repoKey = remoteRepoKey(this.mapping.hostKey, repo.canonicalRepoRoot)
    const result = await this.transport.request<ScData>(
      'sc.data',
      {
        repoPath: this.workspace.rootPath,
        repoKey,
        ...(repoName ? { repoName } : {}),
        ...(page.offset !== undefined ? { offset: page.offset } : {}),
        ...(page.limit !== undefined ? { limit: page.limit } : {}),
        ...(page.maxBytes !== undefined ? { maxBytes: page.maxBytes } : {})
      },
      this.requestOptions(options)
    )
    return { ...assertObject<ScData>(result, 'sc.data'), repoKey }
  }

  async graphData(
    input: { limit?: number; repoName?: string },
    options?: RemoteCallOptions
  ): Promise<GraphData> {
    const repo = await this.resolveRepo()
    const repoKey = remoteRepoKey(this.mapping.hostKey, repo.canonicalRepoRoot)
    const result = await this.transport.request<GraphData>(
      'graph.log',
      {
        repoPath: this.workspace.rootPath,
        repoKey,
        ...(input.repoName ? { repoName: input.repoName } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {})
      },
      this.requestOptions(options)
    )
    return { ...assertObject<GraphData>(result, 'graph.log'), repoKey }
  }

  async commitDetail(hash: string, options?: RemoteCallOptions): Promise<CommitDetail> {
    return assertObject<CommitDetail>(
      await this.transport.request(
        'graph.commitDetail',
        { repoPath: this.workspace.rootPath, hash },
        this.requestOptions(options)
      ),
      'graph.commitDetail'
    )
  }

  async compare(from: string, to: string, options?: RemoteCallOptions): Promise<CompareResult> {
    return assertObject<CompareResult>(
      await this.transport.request(
        'graph.compare',
        { repoPath: this.workspace.rootPath, from, to },
        this.requestOptions(options)
      ),
      'graph.compare'
    )
  }

  async refsContaining(hash: string, options?: RemoteCallOptions): Promise<GraphRef[]> {
    const result = assertObject<{ refs: GraphRef[] }>(
      await this.transport.request(
        'graph.refsContaining',
        { repoPath: this.workspace.rootPath, hash },
        this.requestOptions(options)
      ),
      'graph.refsContaining'
    )
    return Array.isArray(result.refs) ? result.refs : []
  }

  async fileDiff(
    file: string,
    staged: boolean,
    diffOptions?: { base?: string | null; commit?: string },
    options?: RemoteCallOptions
  ): Promise<ScFileDiff> {
    const params: Record<string, unknown> = {
      repoPath: this.workspace.rootPath,
      file,
      staged
    }
    if (diffOptions && diffOptions.commit) {
      params.base = diffOptions.base ?? null
      params.commit = diffOptions.commit
    }
    return assertObject<ScFileDiff>(
      await this.transport.request(
        'diff.file',
        params,
        this.requestOptions(options)
      ),
      'diff.file'
    )
  }

  async branches(options?: RemoteCallOptions): Promise<BranchInfo[]> {
    const result = assertObject<{ branches: BranchInfo[] }>(
      await this.transport.request(
        'refs.branches',
        { repoPath: this.workspace.rootPath },
        this.requestOptions(options)
      ),
      'refs.branches'
    )
    return Array.isArray(result.branches) ? result.branches : []
  }

  async remotes(options?: RemoteCallOptions): Promise<RemoteInfo[]> {
    const result = assertObject<{ remotes: RemoteInfo[] }>(
      await this.transport.request(
        'remotes.list',
        { repoPath: this.workspace.rootPath },
        this.requestOptions(options)
      ),
      'remotes.list'
    )
    return Array.isArray(result.remotes) ? result.remotes : []
  }

  async tagDetail(name: string, options?: RemoteCallOptions): Promise<TagDetail> {
    return assertObject<TagDetail>(
      await this.transport.request(
        'tags.detail',
        { repoPath: this.workspace.rootPath, name },
        this.requestOptions(options)
      ),
      'tags.detail'
    )
  }

  async stashes(options?: RemoteCallOptions): Promise<StashEntry[]> {
    const result = assertObject<{ stashes: StashEntry[] }>(
      await this.transport.request(
        'stashes.list',
        { repoPath: this.workspace.rootPath },
        this.requestOptions(options)
      ),
      'stashes.list'
    )
    return Array.isArray(result.stashes) ? result.stashes : []
  }

  async fileStat(file: string, options?: RemoteCallOptions): Promise<HelperFileStatResult> {
    return assertObject<HelperFileStatResult>(
      await this.transport.request(
        'file.stat',
        { repoPath: this.workspace.rootPath, file },
        this.requestOptions(options)
      ),
      'file.stat'
    )
  }

  async commitSc(
    input: {
      message: string
      mode: 'all' | 'staged'
      expectedHead?: string | null
      statusDigest?: string
    },
    options?: RemoteCallOptions
  ): Promise<ScCommitOutput> {
    return assertObject<ScCommitOutput>(
      await this.transport.request(
        'sc.commit',
        {
          repoPath: this.workspace.rootPath,
          message: input.message,
          mode: input.mode,
          ...(input.expectedHead !== undefined ? { expectedHead: input.expectedHead } : {}),
          ...(input.statusDigest !== undefined ? { statusDigest: input.statusDigest } : {})
        },
        this.writeRequestOptions(options)
      ),
      'sc.commit'
    )
  }

  async stageSc(files?: string[], options?: RemoteCallOptions): Promise<ScActionResult> {
    return assertObject<ScActionResult>(
      await this.transport.request(
        'sc.stage',
        { repoPath: this.workspace.rootPath, ...(files !== undefined ? { files } : {}) },
        this.writeRequestOptions(options)
      ),
      'sc.stage'
    )
  }

  async unstageSc(files?: string[], options?: RemoteCallOptions): Promise<ScActionResult> {
    return assertObject<ScActionResult>(
      await this.transport.request(
        'sc.unstage',
        { repoPath: this.workspace.rootPath, ...(files !== undefined ? { files } : {}) },
        this.writeRequestOptions(options)
      ),
      'sc.unstage'
    )
  }

  async discardSc(files?: string[], options?: RemoteCallOptions): Promise<ScActionResult> {
    return assertObject<ScActionResult>(
      await this.transport.request(
        'sc.discard',
        { repoPath: this.workspace.rootPath, ...(files !== undefined ? { files } : {}) },
        this.writeRequestOptions(options)
      ),
      'sc.discard'
    )
  }

  async checkoutSc(ref: string, options?: RemoteCallOptions): Promise<ScActionResult> {
    return assertObject<ScActionResult>(
      await this.transport.request(
        'sc.checkout',
        { repoPath: this.workspace.rootPath, ref },
        this.writeRequestOptions(options)
      ),
      'sc.checkout'
    )
  }

  async syncSc(options?: RemoteCallOptions): Promise<ScActionResult> {
    return assertObject<ScActionResult>(
      await this.transport.request(
        'sc.sync',
        { repoPath: this.workspace.rootPath },
        this.writeRequestOptions(options)
      ),
      'sc.sync'
    )
  }

  async gitOp(input: HelperGitOpInput, options?: RemoteCallOptions): Promise<GitOpResult> {
    return assertObject<GitOpResult>(
      await this.transport.request(
        'git.op',
        { repoPath: this.workspace.rootPath, op: input },
        this.writeRequestOptions(options)
      ),
      'git.op'
    )
  }

  async writeGraphDocument(
    input: Omit<HelperGraphDocumentParams, 'repoPath'>,
    options?: RemoteCallOptions
  ): Promise<HelperWrittenDocument> {
    return assertObject<HelperWrittenDocument>(
      await this.transport.request(
        'metadata.writeGraph',
        { repoPath: this.workspace.rootPath, ...input },
        this.writeRequestOptions(options)
      ),
      'metadata.writeGraph'
    )
  }

  async writeDiffDocument(
    input: Omit<HelperDiffDocumentParams, 'repoPath'>,
    options?: RemoteCallOptions
  ): Promise<HelperWrittenDocument> {
    return assertObject<HelperWrittenDocument>(
      await this.transport.request(
        'metadata.writeDiff',
        { repoPath: this.workspace.rootPath, ...input },
        this.writeRequestOptions(options)
      ),
      'metadata.writeDiff'
    )
  }

  async close(): Promise<void> {
    await this.transport.close()
  }
}
