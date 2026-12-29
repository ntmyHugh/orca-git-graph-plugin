// Orca adapter shim for the P3 Git Graph web UI.
// Replaces acquireVsCodeApi()/postMessage/getState/setState from mhutchie
// v1.4.6 with window.orca plugin requests, storage, document metadata and
// worker events. The data layer stays in our existing worker/core/helper:
// meta.workspaces, graph.data/detail/compare/refsContaining/terminal,
// git.branches/op/remotes/tagDetail/userDetails, sc.openDiff, file.open,
// remote.config. Diff opens stay in sc.openDiff (existing Monaco Git Diff tab).
// No code from mhutchie >= 1.5.0 is used; see THIRD_PARTY_NOTICES.md.

import type {
  BranchInfo,
  CommitDetail,
  CompareResult,
  GitOpAction,
  GitOpResult,
  GitUserDetailsInput,
  GitUserDetailsOutput,
  GraphData,
  GraphMeta,
  GraphRef,
  GraphTarget,
  GitArchiveChunkResponse,
  GitArchiveInput,
  GitArchiveMetadataResponse,
  GitArchiveOutput,
  MhutchieCommitDetails,
  MhutchieCommitNode,
  PreviewConfig,
  PreviewConfigOutput,
  PreviewConfigUpdate,
  RemoteDeployHelperInput,
  RemoteDeployHelperOutput,
  RemoteConfigSnapshot,
  RemoteInfo,
  ScOpenDiffInput,
  ScOpenDiffOutput,
  TagDetail,
  WorkspacesResult
} from './types'
import { toMhutchieCommits } from './helpers'

export const GRAPH_ARCHIVE_MAX_BYTES = 24 * 1024 * 1024
export const GRAPH_ARCHIVE_CHUNK_BYTES = 384 * 1024
export const GRAPH_ARCHIVE_CREATE_TIMEOUT_MS = 60000
export const GRAPH_ARCHIVE_CHUNK_TIMEOUT_MS = 15000
export const GRAPH_ARCHIVE_CLEANUP_TIMEOUT_MS = 5000

export interface OrcaFrameLike {
  document?: {
    get?: () => Promise<{ content?: { kind?: string; text?: string } }>
    onDidChange?: (handler: (document?: unknown) => void) => { dispose?: () => void } | void
  }
  plugin?: {
    request?: (name: string, input?: unknown) => Promise<unknown>
    on?: (event: string, handler: (payload: unknown) => void) => { dispose?: () => void } | void
  }
  storage?: {
    get?: (key: string) => Promise<unknown>
    set?: (key: string, value: unknown) => Promise<unknown>
  }
  shell?: {
    openExternal?: (url: string) => Promise<{ opened: boolean; reason?: string }>
  }
  files?: {
    saveAs?: (options: {
      suggestedName?: string
      mimeType?: string
      data: string | ArrayBuffer
    }) => Promise<{ status: 'saved' | 'cancelled' }>
  }
  host?: {
    call?: (method: string, params?: unknown) => Promise<unknown>
    has?: (method: string) => boolean
  }
  on?: (event: string, handler: (payload: unknown) => void) => { dispose?: () => void } | void
  [key: string]: unknown
}

export interface GraphNextAdapter {
  getMeta(): Promise<GraphMeta | null>
  getPreviewConfig(): Promise<PreviewConfig>
  setPreviewConfig(update: PreviewConfigUpdate): Promise<PreviewConfigOutput>
  getWorkspaces(input?: { repoKey?: string; workspaceId?: string }): Promise<WorkspacesResult>
  getGraphData(target: GraphTarget, limit: number): Promise<GraphData>
  getCommitDetail(target: GraphTarget, hash: string): Promise<CommitDetail>
  compare(target: GraphTarget, from: string, to: string): Promise<CompareResult>
  refsContaining(target: GraphTarget, hash: string): Promise<GraphRef[]>
  getBranches(target: GraphTarget): Promise<BranchInfo[]>
  getRemotes(target: GraphTarget): Promise<RemoteInfo[]>
  getTagDetail(target: GraphTarget, name: string): Promise<TagDetail>
  gitOp(target: GraphTarget, input: GitOpAction): Promise<GitOpResult>
  userDetails(target: GraphTarget, input: GitUserDetailsInput): Promise<GitUserDetailsOutput>
  openDiff(payload: ScOpenDiffInput): Promise<ScOpenDiffOutput>
  openFile(workspaceId: string, path: string): Promise<{ opened: boolean; reason?: string }>
  openTerminal(workspaceId: string): Promise<{ ok: boolean; terminalId?: string; reason?: string }>
  getRemoteConfig(update?: Record<string, unknown>): Promise<RemoteConfigSnapshot>
  deployHelper(input: RemoteDeployHelperInput): Promise<RemoteDeployHelperOutput>
  storageGet(key: string): Promise<unknown>
  storageSet(key: string, value: unknown): Promise<void>
  copyText(text: string): Promise<boolean>
  openExternal(url: string): Promise<{ opened: boolean; reason?: string }>
  saveAs(options: {
    suggestedName?: string
    mimeType?: string
    data: string | ArrayBuffer
  }): Promise<{ status: 'saved' | 'cancelled' }>
  openSourceControl(): Promise<{ ok: boolean; reason?: string }>
  createArchive(input: GitArchiveInput): Promise<GitArchiveOutput>
  onMetaChanged(handler: () => void): () => void
  onGraphUpdated(handler: () => void): () => void
  onDocumentChanged(handler: () => void): () => void
  loadState(): Promise<unknown>
  getState(): unknown
  setState(state: unknown): void
  dispose(): void
}

export function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message)
  }
  return String(error)
}

function isRemoteHost(hostId: string | null | undefined): boolean {
  return Boolean(hostId && hostId !== 'local' && hostId !== 'null')
}

/** Converts meta.workspaces output into the graph-next repo/worktree picker list. */
export function mapWorkspacesResult(result: unknown): WorkspacesResult {
  const raw = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>
  const repos = Array.isArray(raw.repos) ? raw.repos : []
  const targets: GraphTarget[] = []
  const seen = new Set<string>()
  for (const repoValue of repos) {
    if (!repoValue || typeof repoValue !== 'object') continue
    const repo = repoValue as Record<string, unknown>
    const repoKey = String(repo.key || '')
    const repoName = String(repo.name || repoKey || 'repository')
    const hostId = (repo.hostId as string | null | undefined) ?? null
    const worktrees = Array.isArray(repo.worktrees) ? repo.worktrees : []
    const entries = worktrees.length > 0 ? worktrees : repo.main ? [repo.main] : []
    for (const wtValue of entries) {
      if (!wtValue || typeof wtValue !== 'object') continue
      const wt = wtValue as Record<string, unknown>
      const workspaceId = String(wt.id || '')
      const path = String(wt.path || repo.path || '')
      if (!path && !workspaceId) continue
      const idKey = workspaceId + '|' + path + '|' + repoKey
      if (seen.has(idKey)) continue
      seen.add(idKey)
      const wtHost = (wt.hostId as string | null | undefined) ?? hostId
      const name = String(wt.name || '')
      const isMain = Boolean(wt.isMain)
      targets.push({
        repoKey: String(wt.repoKey || repoKey),
        repoName,
        workspaceId,
        hostId: wtHost ?? null,
        path,
        branch: wt.branch === null || wt.branch === undefined ? null : String(wt.branch),
        label: repoName + (isMain || !name ? '' : ' / ' + name),
        isMain,
        isRemote: isRemoteHost(wtHost)
      })
    }
  }
  return {
    targets,
    ...(raw.notice ? { notice: String(raw.notice) } : {}),
    ...(raw.sessionHint ? { sessionHint: String(raw.sessionHint) } : {}),
    ...(raw.scopeLabel ? { scopeLabel: String(raw.scopeLabel) } : {}),
    ...(raw.remoteHostId ? { remoteHostId: String(raw.remoteHostId) } : {}),
    focusedWorkspaceId:
      raw.focusedWorkspaceId === null || raw.focusedWorkspaceId === undefined
        ? null
        : String(raw.focusedWorkspaceId)
  }
}

export function targetFromMeta(meta: GraphMeta | null | undefined): GraphTarget | null {
  if (!meta || (!meta.path && !meta.repoKey && !meta.workspaceId)) return null
  const repoKey = String(meta.repoKey || meta.path || 'repo')
  const repoName = String(meta.repoName || repoKey)
  const hostId = (meta.hostId as string | null | undefined) ?? null
  const path = String(meta.path || '')
  const target: GraphTarget = {
    repoKey,
    repoName,
    workspaceId: String(meta.workspaceId || ''),
    hostId,
    path,
    branch: meta.branch === undefined || meta.branch === null ? null : String(meta.branch),
    label: repoName,
    isMain: true,
    isRemote: isRemoteHost(hostId)
  }
  return target.path || target.workspaceId ? target : null
}

export function mapBranchesResponse(result: unknown): { branches: BranchInfo[]; head: string | null } {
  const raw = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>
  const list = Array.isArray(raw.branches) ? raw.branches : []
  const branches: BranchInfo[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    if (!value.name) continue
    const type = value.type === 'remote' || value.type === 'tag' ? value.type : 'local'
    branches.push({
      name: String(value.name),
      type,
      ...(value.current ? { current: true } : {})
    })
  }
  const current = branches.find((branch) => branch.current)
  return { branches, head: current ? current.name : null }
}

export function headHashFromGraphData(data: GraphData | null | undefined): string | null {
  if (!data || !Array.isArray(data.commits)) return null
  const commit = data.commits.find(
    (item) => item.kind === 'HEAD' || (item.refs || []).some((ref) => ref.type === 'head')
  )
  return commit ? commit.hash : data.commits[0] ? data.commits[0].hash : null
}

export function mapGraphDataToMhutchie(
  data: GraphData,
  options: { includeUncommitted?: boolean } = {}
): {
  commits: MhutchieCommitNode[]
  commitHead: string | null
  moreCommitsAvailable: boolean
} {
  const headHash = headHashFromGraphData(data)
  const includeUncommitted = options.includeUncommitted !== false
  const commits = toMhutchieCommits(
    data.commits || [],
    includeUncommitted && data.uncommitted && data.uncommitted.count > 0
      ? { count: data.uncommitted.count, date: data.uncommitted.date, headHash }
      : undefined
  )
  return { commits, commitHead: headHash, moreCommitsAvailable: Boolean(data.truncated) }
}

export function mapCommitDetailToMhutchie(detail: CommitDetail): MhutchieCommitDetails {
  const dateMs = detail.authorDate || detail.commitDate || 0
  return {
    hash: detail.hash,
    parents: detail.parents || [],
    author: detail.author || '',
    email: detail.authorEmail || '',
    date: Math.round(dateMs / 1000),
    committer: detail.committer || detail.author || '',
    body: detail.body || '',
    fileChanges: (detail.files || []).map((file) => ({
      oldFilePath: file.oldPath || file.path,
      newFilePath: file.path,
      type: file.status || 'M',
      additions: typeof file.additions === 'number' ? file.additions : null,
      deletions: typeof file.deletions === 'number' ? file.deletions : null
    }))
  }
}

export function mapOpStatus(result: GitOpResult | { ok?: boolean; reason?: string } | null | undefined): string | null {
  if (!result) return 'No response from worker'
  return result.ok ? null : result.reason || 'Operation failed'
}

function shortBase(path: string): string {
  const clean = String(path || '').replace(/\\/g, '/').replace(/\/+$/, '')
  const parts = clean.split('/')
  return parts[parts.length - 1] || clean || 'repo'
}

function asString(value: unknown): string {
  return value === undefined || value === null ? '' : String(value)
}

export class OrcaAdapter implements GraphNextAdapter {
  private frame: OrcaFrameLike
  private win: Window | undefined
  private state: unknown = null
  private listeners: { dispose?: () => void }[] = []

  constructor(frame: OrcaFrameLike | null | undefined, win?: Window) {
    this.frame = (frame || {}) as OrcaFrameLike
    this.win = win
  }

  private async request<T>(name: string, input?: unknown): Promise<T> {
    if (!this.frame.plugin || typeof this.frame.plugin.request !== 'function') {
      throw new Error('Orca plugin bridge is unavailable (window.orca.plugin.request)')
    }
    return (await this.frame.plugin.request(name, input)) as T
  }

  public async getMeta(): Promise<GraphMeta | null> {
    try {
      if (!this.frame.document || typeof this.frame.document.get !== 'function') return null
      const doc = await this.frame.document.get()
      const text = doc && doc.content && doc.content.kind === 'text' ? asString(doc.content.text) : ''
      if (!text.trim()) return null
      const parsed = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      return parsed as GraphMeta
    } catch {
      return null
    }
  }

  public async getPreviewConfig(): Promise<PreviewConfig> {
    try {
      const result = await this.request<Partial<PreviewConfig>>('preview.config')
      return {
        reuseDiffTab: result?.reuseDiffTab !== false,
        reuseGraphTab: result?.reuseGraphTab !== false
      }
    } catch {
      return { reuseDiffTab: true, reuseGraphTab: true }
    }
  }

  public async setPreviewConfig(update: PreviewConfigUpdate): Promise<PreviewConfigOutput> {
    try {
      const result = await this.request<PreviewConfigOutput>('preview.config', update)
      return {
        reuseDiffTab: result?.reuseDiffTab !== false,
        reuseGraphTab: result?.reuseGraphTab !== false,
        ...(result?.saved === false ? { saved: false } : { saved: true }),
        ...(typeof result?.error === 'string' && result.error ? { error: result.error } : {})
      }
    } catch (error) {
      return {
        reuseDiffTab: update.reuseDiffTab !== false,
        reuseGraphTab: update.reuseGraphTab !== false,
        saved: false,
        error: errorMessage(error)
      }
    }
  }

  public async getWorkspaces(input?: { repoKey?: string; workspaceId?: string }): Promise<WorkspacesResult> {
    const result = await this.request('meta.workspaces', {
      ...(input && input.repoKey ? { repoKey: input.repoKey } : {}),
      ...(input && input.workspaceId ? { workspaceId: input.workspaceId } : {})
    })
    return mapWorkspacesResult(result)
  }

  public async getGraphData(target: GraphTarget, limit: number): Promise<GraphData> {
    return await this.request<GraphData>('graph.data', {
      repoKey: target.repoKey,
      repoName: target.repoName,
      path: target.path,
      workspaceId: target.workspaceId || undefined,
      hostId: target.hostId ?? undefined,
      limit
    })
  }

  public async getCommitDetail(target: GraphTarget, hash: string): Promise<CommitDetail> {
    return await this.request<CommitDetail>('graph.detail', {
      path: target.path,
      hash,
      workspaceId: target.workspaceId || undefined,
      hostId: target.hostId ?? undefined
    })
  }

  public async compare(target: GraphTarget, from: string, to: string): Promise<CompareResult> {
    return await this.request<CompareResult>('graph.compare', {
      path: target.path,
      from,
      to,
      workspaceId: target.workspaceId || undefined,
      hostId: target.hostId ?? undefined
    })
  }

  public async refsContaining(target: GraphTarget, hash: string): Promise<GraphRef[]> {
    const result = await this.request<{ refs?: GraphRef[] }>('graph.refsContaining', {
      path: target.path,
      hash,
      workspaceId: target.workspaceId || undefined,
      hostId: target.hostId ?? undefined
    })
    const refs = result && result.refs
    return Array.isArray(refs) ? refs : []
  }

  public async getBranches(target: GraphTarget): Promise<BranchInfo[]> {
    const result = await this.request('git.branches', {
      path: target.path,
      workspaceId: target.workspaceId || undefined,
      hostId: target.hostId ?? undefined
    })
    return mapBranchesResponse(result).branches
  }

  public async getRemotes(target: GraphTarget): Promise<RemoteInfo[]> {
    const result = await this.request<{ remotes?: RemoteInfo[] }>('git.remotes', {
      path: target.path,
      workspaceId: target.workspaceId || undefined,
      hostId: target.hostId ?? undefined
    })
    const remotes = result && result.remotes
    return Array.isArray(remotes) ? remotes : []
  }

  public async getTagDetail(target: GraphTarget, name: string): Promise<TagDetail> {
    return await this.request<TagDetail>('git.tagDetail', {
      path: target.path,
      name,
      workspaceId: target.workspaceId || undefined,
      hostId: target.hostId ?? undefined
    })
  }

  public async gitOp(target: GraphTarget, input: GitOpAction): Promise<GitOpResult> {
    return await this.request<GitOpResult>('git.op', {
      path: target.path,
      workspaceId: target.workspaceId || undefined,
      hostId: target.hostId ?? undefined,
      ...input
    })
  }

  public async userDetails(target: GraphTarget, input: GitUserDetailsInput): Promise<GitUserDetailsOutput> {
    const payload: GitUserDetailsInput = {
      ...input,
      path: input.path || target.path,
      workspaceId: input.workspaceId ?? (target.workspaceId || undefined),
      hostId: input.hostId ?? (target.hostId ?? undefined)
    }
    return await this.request<GitUserDetailsOutput>('git.userDetails', payload)
  }

  public async openDiff(payload: ScOpenDiffInput): Promise<ScOpenDiffOutput> {
    return await this.request<ScOpenDiffOutput>('sc.openDiff', payload)
  }

  public async openFile(workspaceId: string, path: string): Promise<{ opened: boolean; reason?: string }> {
    return await this.request<{ opened: boolean; reason?: string }>('file.open', { workspaceId, path })
  }

  public async openTerminal(workspaceId: string): Promise<{ ok: boolean; terminalId?: string; reason?: string }> {
    return await this.request('graph.terminal', { workspaceId })
  }

  public async getRemoteConfig(update?: Record<string, unknown>): Promise<RemoteConfigSnapshot> {
    const result = await this.request<Partial<RemoteConfigSnapshot>>('remote.config', update)
    const raw = (result || {}) as Record<string, unknown>
    return {
      mode: raw.mode === 'standard' ? 'standard' : 'helper',
      hosts: Array.isArray(raw.hosts) ? (raw.hosts as RemoteConfigSnapshot['hosts']) : [],
      saved: Boolean(raw.saved),
      ...(raw.error ? { error: String(raw.error) } : {})
    }
  }

  public async deployHelper(input: RemoteDeployHelperInput): Promise<RemoteDeployHelperOutput> {
    try {
      const result = await this.request<RemoteDeployHelperOutput>('remote.deployHelper', input)
      if (result && typeof result === 'object' && typeof result.ok === 'boolean') return result
      return { ok: false, code: 'invalid_response', error: 'Worker returned an invalid deployHelper response' }
    } catch (error) {
      return { ok: false, code: 'request_failed', error: errorMessage(error) }
    }
  }

  public async storageGet(key: string): Promise<unknown> {
    try {
      if (this.frame.storage && typeof this.frame.storage.get === 'function') {
        const value = await this.frame.storage.get(key)
        if (value && typeof value === 'object' && 'value' in (value as Record<string, unknown>)) {
          return (value as { value?: unknown }).value
        }
        return value
      }
    } catch {
      /* storage is best effort */
    }
    return null
  }

  public async storageSet(key: string, value: unknown): Promise<void> {
    try {
      if (this.frame.storage && typeof this.frame.storage.set === 'function') {
        await this.frame.storage.set(key, value)
      }
    } catch {
      /* storage is best effort */
    }
  }

  public async copyText(text: string): Promise<boolean> {
    try {
      const nav = this.win ? this.win.navigator : typeof navigator !== 'undefined' ? navigator : undefined
      const clipboard = nav && (nav as Navigator).clipboard
      if (clipboard && typeof clipboard.writeText === 'function') {
        await clipboard.writeText(text)
        return true
      }
      const doc = this.win ? this.win.document : typeof document !== 'undefined' ? document : undefined
      if (doc && doc.body) {
        const area = doc.createElement('textarea')
        area.value = text
        area.style.position = 'fixed'
        area.style.opacity = '0'
        doc.body.appendChild(area)
        area.select()
        const ok = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false
        area.remove()
        return Boolean(ok)
      }
    } catch {
      /* fall through */
    }
    return false
  }

  public async openExternal(url: string): Promise<{ opened: boolean; reason?: string }> {
    try {
      if (this.frame.shell && typeof this.frame.shell.openExternal === 'function') {
        return await this.frame.shell.openExternal(url)
      }
      if (this.frame.host && typeof this.frame.host.call === 'function') {
        const result = (await this.frame.host.call('shell.openExternal', { url })) as {
          opened?: boolean
          reason?: string
        }
        if (result && typeof result.opened === 'boolean') {
          return { opened: result.opened, ...(result.reason ? { reason: result.reason } : {}) }
        }
      }
      if (this.win && typeof this.win.open === 'function') {
        this.win.open(url, '_blank', 'noopener,noreferrer')
        return { opened: true }
      }
    } catch (error) {
      return { opened: false, reason: errorMessage(error) }
    }
    return { opened: false, reason: 'No external-link handler available' }
  }

  public async saveAs(options: {
    suggestedName?: string
    mimeType?: string
    data: string | ArrayBuffer
  }): Promise<{ status: 'saved' | 'cancelled' }> {
    if (this.frame.files && typeof this.frame.files.saveAs === 'function') {
      return await this.frame.files.saveAs(options)
    }
    if (this.frame.host && typeof this.frame.host.call === 'function') {
      const result = (await this.frame.host.call('files.saveAs', options)) as { status?: string }
      if (result && (result.status === 'saved' || result.status === 'cancelled')) {
        return { status: result.status }
      }
    }
    throw new Error('Save dialog unavailable in this frame')
  }

  public async openSourceControl(): Promise<{ ok: boolean; reason?: string }> {
    try {
      const result = await this.request<{ ok?: boolean; reason?: string }>('graph.openSourceControl', undefined)
      if (result && typeof result.ok === 'boolean') {
        return { ok: result.ok, ...(result.reason ? { reason: result.reason } : {}) }
      }
      return { ok: false, reason: 'Worker returned an invalid openSourceControl response' }
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
  }

  private withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(label + ' timed out after ' + timeoutMs + 'ms'))
      }, timeoutMs)
      const timerRef = timer as unknown as { unref?: () => void }
      if (timerRef && typeof timerRef.unref === 'function') timerRef.unref()
      promise.then(
        (value) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(value)
        },
        (error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          reject(error)
        }
      )
    })
  }

  private decodeBase64(value: string): Uint8Array {
    let atobFn: ((input: string) => string) | null = null
    if (this.win && typeof this.win.atob === 'function') atobFn = this.win.atob.bind(this.win)
    else if (typeof atob === 'function') atobFn = atob
    if (!atobFn) throw new Error('Base64 decoder is unavailable in this frame')
    const raw = atobFn(value)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    return bytes
  }

  public async createArchive(input: GitArchiveInput): Promise<GitArchiveOutput> {
    let archiveId: string | null = null
    try {
      const meta = await this.withTimeout(
        this.request<GitArchiveMetadataResponse>('graph.archive', input),
        GRAPH_ARCHIVE_CREATE_TIMEOUT_MS,
        'Create archive'
      )
      if (!meta || typeof meta.ok !== 'boolean') {
        return { ok: false, code: 'invalid_response', reason: 'Worker returned an invalid archive response' }
      }
      if (!meta.ok) {
        return {
          ok: false,
          ...(meta.code ? { code: meta.code } : {}),
          reason: meta.reason || 'Create Archive failed'
        }
      }
      if (!meta.archiveId || typeof meta.archiveId !== 'string') {
        return { ok: false, code: 'invalid_response', reason: 'Worker returned no archive session' }
      }
      archiveId = meta.archiveId
      const total = Number(meta.bytes)
      if (!Number.isInteger(total) || total < 0) {
        return { ok: false, code: 'invalid_response', reason: 'Worker returned an invalid archive size' }
      }
      if (total > GRAPH_ARCHIVE_MAX_BYTES) {
        return {
          ok: false,
          code: 'too_large',
          reason: `Archive is ${total} bytes; the maximum supported size is ${GRAPH_ARCHIVE_MAX_BYTES} bytes`
        }
      }
      const chunks: Uint8Array[] = []
      let offset = 0
      let guard = 0
      const maxChunks = Math.ceil(total / GRAPH_ARCHIVE_CHUNK_BYTES) + 2
      while (offset < total) {
        if (++guard > maxChunks) throw new Error('Archive chunk stream exceeded expected chunk count')
        const length = Math.min(GRAPH_ARCHIVE_CHUNK_BYTES, total - offset)
        const chunk = await this.withTimeout(
          this.request<GitArchiveChunkResponse>('graph.archiveChunk', {
            archiveId: meta.archiveId,
            offset,
            length
          }),
          GRAPH_ARCHIVE_CHUNK_TIMEOUT_MS,
          'Archive chunk at offset ' + offset
        )
        if (!chunk || typeof chunk.ok !== 'boolean') {
          throw new Error('Worker returned an invalid archive chunk response')
        }
        if (!chunk.ok) {
          return {
            ok: false,
            ...(chunk.code ? { code: chunk.code } : {}),
            reason: chunk.reason || 'Archive chunk request failed'
          }
        }
        if (typeof chunk.chunkBase64 !== 'string') {
          throw new Error('Archive chunk is missing base64 data')
        }
        const bytes = this.decodeBase64(chunk.chunkBase64)
        if (bytes.length === 0) throw new Error('Archive chunk was empty at offset ' + offset)
        if (offset + bytes.length > total) throw new Error('Archive chunk exceeds declared archive size')
        chunks.push(bytes)
        offset += bytes.length
        if (chunk.eof && offset < total) {
          throw new Error('Archive chunk stream ended before the declared archive size')
        }
      }
      const data = new Uint8Array(total)
      let position = 0
      for (const chunk of chunks) {
        data.set(chunk, position)
        position += chunk.length
      }
      if (position !== total) throw new Error('Archive size mismatch while assembling chunks')
      let saved: { status: 'saved' | 'cancelled' }
      try {
        const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
        saved = await this.saveAs({
          ...(meta.fileName ? { suggestedName: meta.fileName } : {}),
          ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
          data: buffer
        })
      } catch (error) {
        return { ok: false, code: 'save_unavailable', reason: errorMessage(error) }
      }
      if (saved && saved.status === 'cancelled') {
        return { ok: false, code: 'cancelled', reason: 'Archive save cancelled' }
      }
      return {
        ok: true,
        ...(meta.fileName ? { path: meta.fileName, fileName: meta.fileName } : {}),
        bytes: data.length,
        ...(meta.commit ? { commit: meta.commit } : {}),
        ...(meta.format ? { format: meta.format } : {})
      }
    } catch (error) {
      return { ok: false, code: 'request_failed', reason: errorMessage(error) }
    } finally {
      if (archiveId) {
        try {
          await this.withTimeout(
            this.request('graph.archiveCleanup', { archiveId }),
            GRAPH_ARCHIVE_CLEANUP_TIMEOUT_MS,
            'Archive cleanup'
          )
        } catch {
          /* worker TTL cleanup remains as fallback */
        }
      }
    }
  }

  public onMetaChanged(handler: () => void): () => void {
    try {
      if (this.frame.plugin && typeof this.frame.plugin.on === 'function') {
        const disposable = this.frame.plugin.on('meta.changed', () => handler())
        if (disposable && typeof disposable.dispose === 'function') {
          this.listeners.push(disposable)
          return () => disposable.dispose?.()
        }
        return () => {}
      }
    } catch {
      /* best effort */
    }
    return () => {}
  }

  public onGraphUpdated(handler: () => void): () => void {
    try {
      if (this.frame.plugin && typeof this.frame.plugin.on === 'function') {
        const disposable = this.frame.plugin.on('graph.updated', () => handler())
        if (disposable && typeof disposable.dispose === 'function') {
          this.listeners.push(disposable)
          return () => disposable.dispose?.()
        }
        return () => {}
      }
    } catch {
      /* best effort */
    }
    return () => {}
  }

  public onDocumentChanged(handler: () => void): () => void {
    try {
      if (this.frame.document && typeof this.frame.document.onDidChange === 'function') {
        const disposable = this.frame.document.onDidChange(() => handler())
        if (disposable && typeof disposable.dispose === 'function') {
          this.listeners.push(disposable)
          return () => disposable.dispose?.()
        }
        return () => {}
      }
    } catch {
      /* best effort */
    }
    return () => {}
  }

  public async loadState(): Promise<unknown> {
    const stored = await this.storageGet('graphNext.webviewState')
    this.state = stored && typeof stored === 'object' ? stored : null
    return this.state
  }

  public getState(): unknown {
    return this.state
  }

  public setState(state: unknown): void {
    this.state = state
    void this.storageSet('graphNext.webviewState', state)
  }

  public dispose(): void {
    for (const listener of this.listeners.splice(0)) {
      try {
        listener.dispose?.()
      } catch {
        /* best effort */
      }
    }
  }
}

export function createOrcaAdapter(frame: OrcaFrameLike | null | undefined, win?: Window): OrcaAdapter {
  return new OrcaAdapter(frame, win)
}

export interface VsCodeApiShimOptions {
  onMessage?: (message: Record<string, unknown>) => void
}

export interface VsCodeApiShim {
  postMessage(message: Record<string, unknown>): Promise<Record<string, unknown> | null>
  getState(): unknown
  setState(state: unknown): void
}

/**
 * AcquireVsCodeApi-compatible shim: maps mhutchie v1.4.6 postMessage requests
 * onto the Orca adapter and our worker handlers. Exposed for tests/compat.
 */
export function createVsCodeApiShim(adapter: GraphNextAdapter, options: VsCodeApiShimOptions = {}): VsCodeApiShim {
  const knownTargets: GraphTarget[] = []
  let meta: GraphMeta | null = null

  const resolveTarget = async (repo: string): Promise<GraphTarget> => {
    if (knownTargets.length === 0) {
      try {
        const result = await adapter.getWorkspaces()
        knownTargets.push(...result.targets)
      } catch {
        /* ignore */
      }
    }
    if (meta === null) meta = await adapter.getMeta()
    const match = knownTargets.find(
      (target) => target.path === repo || target.repoKey === repo || target.workspaceId === repo
    )
    if (match) return match
    const path = repo || (meta && meta.path) || ''
    const metaTarget = path === (meta && meta.path) ? targetFromMeta(meta) : null
    if (metaTarget) return metaTarget
    return {
      repoKey: repo || path || 'repo',
      repoName: shortBase(path || repo),
      workspaceId: '',
      hostId: null,
      path,
      branch: null,
      label: shortBase(path || repo)
    }
  }

  const respond = async (message: Record<string, unknown>): Promise<Record<string, unknown> | null> => {
    const command = asString(message.command)
    switch (command) {
      case 'loadRepos': {
        const result = await adapter.getWorkspaces()
        knownTargets.length = 0
        knownTargets.push(...result.targets)
        meta = await adapter.getMeta()
        const repos: Record<string, unknown> = {}
        for (const target of result.targets) {
          repos[target.path] = { columnWidths: null, repoKey: target.repoKey, workspaceId: target.workspaceId }
        }
        return {
          command: 'loadRepos',
          repos,
          lastActiveRepo: meta && meta.path ? meta.path : result.targets[0]?.path ?? null
        }
      }
      case 'loadBranches': {
        const target = await resolveTarget(asString(message.repo))
        try {
          const branches = await adapter.getBranches(target)
          const head = branches.find((branch) => branch.current)?.name ?? null
          return {
            command: 'loadBranches',
            branches: branches.map((branch) => (branch.type === 'remote' ? 'remotes/' + branch.name : branch.name)),
            head,
            hard: Boolean(message.hard),
            isRepo: true
          }
        } catch (error) {
          return {
            command: 'loadBranches',
            branches: [],
            head: null,
            hard: Boolean(message.hard),
            isRepo: false,
            error: errorMessage(error)
          }
        }
      }
      case 'loadCommits': {
        const target = await resolveTarget(asString(message.repo))
        const limit = Number(message.maxCommits) > 0 ? Math.floor(Number(message.maxCommits)) : 300
        const data = await adapter.getGraphData(target, limit)
        const mapped = mapGraphDataToMhutchie(data)
        return {
          command: 'loadCommits',
          commits: mapped.commits,
          head: mapped.commitHead,
          moreCommitsAvailable: mapped.moreCommitsAvailable,
          hard: Boolean(message.hard)
        }
      }
      case 'commitDetails': {
        const target = await resolveTarget(asString(message.repo))
        try {
          const detail = await adapter.getCommitDetail(target, asString(message.commitHash))
          return { command: 'commitDetails', commitDetails: mapCommitDetailToMhutchie(detail) }
        } catch {
          return { command: 'commitDetails', commitDetails: null }
        }
      }
      case 'viewDiff': {
        const target = await resolveTarget(asString(message.repo))
        const commitHash = asString(message.commitHash)
        const type = asString(message.type) || 'M'
        let base: string | null = null
        try {
          const detail = await adapter.getCommitDetail(target, commitHash)
          base = detail.parents && detail.parents.length > 0 ? detail.parents[0] : null
        } catch {
          base = null
        }
        const newFilePath = asString(message.newFilePath)
        const oldFilePath = asString(message.oldFilePath)
        const file = newFilePath || oldFilePath
        const result = await adapter.openDiff({
          workspaceId: target.workspaceId,
          repoKey: target.repoKey,
          repoName: target.repoName,
          path: target.path,
          file,
          staged: false,
          base: type === 'A' ? null : base,
          commit: commitHash,
          hostId: target.hostId ?? undefined
        })
        return { command: 'viewDiff', success: Boolean(result && result.opened) }
      }
      case 'addTag': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, {
          action: 'add-tag',
          name: asString(message.tagName),
          at: asString(message.commitHash),
          ...(message.lightweight ? {} : { message: asString(message.message) })
        })
        return { command: 'addTag', status: mapOpStatus(result) }
      }
      case 'checkoutBranch': {
        const target = await resolveTarget(asString(message.repo))
        const remoteBranch = asString(message.remoteBranch)
        const branchName = asString(message.branchName)
        const result = remoteBranch
          ? await adapter.gitOp(target, {
              action: 'create-branch',
              name: branchName,
              at: remoteBranch,
              checkout: true
            })
          : await adapter.gitOp(target, { action: 'checkout-branch', branch: branchName })
        return { command: 'checkoutBranch', status: mapOpStatus(result) }
      }
      case 'checkoutCommit': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, {
          action: 'checkout-commit',
          hash: asString(message.commitHash)
        })
        return { command: 'checkoutCommit', status: mapOpStatus(result) }
      }
      case 'cherrypickCommit': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, {
          action: 'cherry-pick',
          hash: asString(message.commitHash)
        })
        return { command: 'cherrypickCommit', status: mapOpStatus(result) }
      }
      case 'copyToClipboard': {
        const success = await adapter.copyText(asString(message.data))
        return { command: 'copyToClipboard', type: asString(message.type), success }
      }
      case 'createBranch': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, {
          action: 'create-branch',
          name: asString(message.branchName),
          at: asString(message.commitHash)
        })
        return { command: 'createBranch', status: mapOpStatus(result) }
      }
      case 'deleteBranch': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, {
          action: 'delete-branch',
          name: asString(message.branchName),
          force: Boolean(message.forceDelete)
        })
        return { command: 'deleteBranch', status: mapOpStatus(result) }
      }
      case 'deleteTag': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, { action: 'delete-tag', name: asString(message.tagName) })
        return { command: 'deleteTag', status: mapOpStatus(result) }
      }
      case 'mergeBranch': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, {
          action: 'merge',
          ref: asString(message.branchName)
        })
        return { command: 'mergeBranch', status: mapOpStatus(result) }
      }
      case 'mergeCommit': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, {
          action: 'merge',
          ref: asString(message.commitHash)
        })
        return { command: 'mergeCommit', status: mapOpStatus(result) }
      }
      case 'pushTag': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, {
          action: 'push-tag',
          name: asString(message.tagName),
          ...(message.remote ? { remote: asString(message.remote) } : {})
        })
        return { command: 'pushTag', status: mapOpStatus(result) }
      }
      case 'renameBranch': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, {
          action: 'rename-branch',
          oldName: asString(message.oldName),
          newName: asString(message.newName)
        })
        return { command: 'renameBranch', status: mapOpStatus(result) }
      }
      case 'resetToCommit': {
        const target = await resolveTarget(asString(message.repo))
        let branch = asString(message.branchName)
        if (!branch) {
          try {
            const data = await adapter.getGraphData(target, 1)
            branch = data.branch || ''
          } catch {
            branch = ''
          }
        }
        const result = await adapter.gitOp(target, {
          action: 'reset-branch',
          branch,
          to: asString(message.commitHash)
        })
        return { command: 'resetToCommit', status: mapOpStatus(result) }
      }
      case 'revertCommit': {
        const target = await resolveTarget(asString(message.repo))
        const result = await adapter.gitOp(target, {
          action: 'revert',
          hash: asString(message.commitHash)
        })
        return { command: 'revertCommit', status: mapOpStatus(result) }
      }
      case 'saveRepoState': {
        await adapter.storageSet('graphNext.repoState:' + asString(message.repo), message.state)
        return null
      }
      case 'fetchAvatar':
        // Orca never sends author emails to external avatar services; stored preference only.
        return null
      default:
        return { command, error: 'Unsupported request: ' + command }
    }
  }

  const shim: VsCodeApiShim = {
    postMessage(message: Record<string, unknown>): Promise<Record<string, unknown> | null> {
      return respond(message)
        .then((response) => {
          if (response && options.onMessage) options.onMessage(response)
          return response
        })
        .catch((error) => {
          const response = { command: asString(message.command), error: errorMessage(error) }
          if (options.onMessage) options.onMessage(response)
          return response
        })
    },
    getState(): unknown {
      return adapter.getState()
    },
    setState(state: unknown): void {
      adapter.setState(state)
    }
  }
  return shim
}
