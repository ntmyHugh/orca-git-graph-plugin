// Worker composition root for remote helper routing. The only plugin runtime
// module that imports src/adapters/remote-helper; core/UI never see SSH/helper.

import type { OrcaWorkerApi } from 'orca/worker'
import {
  createRemoteHelperFactory,
  deployHelperViaSsh,
  type DeployHelperOptions,
  type DeployHelperResult,
  type RemoteHelperClient,
  type RemoteHelperFactory,
  type SshCredentialSecrets
} from './adapters/remote-helper'
import {
  createOrcaFileDiffInvoker,
  createOrcaCliProbe,
  type OrcaCliRunner,
  type OrcaCliProbe,
  type OrcaFileDiffInvoker,
  type OrcaFileDiffResult,
  type OrcaWorktreeRow
} from './adapters/session-inventory/orca-cli'
import {
  REMOTE_MODE_SETTING_KEY,
  TEMP_REMOTE_HOSTS_SETTING_KEY,
  RemoteConfigError,
  isRemoteConfigError,
  parseRemoteExecutionConfig,
  remoteEnvironmentId,
  selectTempRemoteHost,
  selectTempRemoteHostByPath,
  sshKeyPassphraseSecretKey,
  sshPasswordSecretKey,
  workspaceRefFor,
  type RemoteConfigSnapshot,
  type RemoteConfigUpdate,
  type RemoteExecutionConfig,
  type TempRemoteHostConfig,
  type WorkspaceRef
} from './core'
import {
  RemoteHelperError,
  isRemoteHelperError,
  type HelperRepoDiscoverResult,
  type HelperRepoRef,
  type HelperStatusBatchResult
} from './core/helper-protocol'
import type {
  SessionInventoryAgent,
  SessionInventoryChat,
  SessionInventoryHost,
  SessionInventoryWorkItem,
  SessionInventoryWorktree
} from './core/session-scope'
import {
  isLocalHostId,
  type HostId,
  type RemoteDeployHelperInput,
  type RemoteDeployHelperOutput
} from './model'

export interface RemoteWorkerDeps {
  /** Test hook: injected factory (counts/records createClient calls). */
  remoteFactory?: RemoteHelperFactory
  /** Test hook: injected read-only CLI probe for session scope inventory. */
  cliProbe?: OrcaCliProbe
  /** Test hook: injected `orca` CLI runner used by native `orca file diff` opening. */
  fileDiffRunner?: OrcaCliRunner
  /** Test hook: clock used by session inventory caching. */
  now?: () => number
  /** Test hook: replace SSH helper deployment (default deployHelperViaSsh). */
  remoteDeployRunner?: (options: DeployHelperOptions) => Promise<DeployHelperResult>
  /** Test hook: override the local dist/helper bundle root. */
  helperBundleRoot?: string
}

export type { RemoteHelperClient, RemoteHelperFactory } from './adapters/remote-helper'

export type RemoteReadResolution =
  | {
      kind: 'legacy'
      hostId: string
      message: string
    }
  | {
      kind: 'error'
      error: Error
    }
  | {
      kind: 'helper'
      mapping: TempRemoteHostConfig
      workspace: WorkspaceRef
      client: RemoteHelperClient
    }

export function formatRemoteError(error: unknown): string {
  if (isRemoteConfigError(error)) {
    return `Remote helper config error (${error.code}): ${error.message}`
  }
  if (isRemoteHelperError(error)) {
    return `Remote helper error (${error.code}): ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}

export function isRemoteRouteError(error: unknown): boolean {
  return isRemoteConfigError(error) || isRemoteHelperError(error)
}

export interface SessionInventorySnapshot {
  inventories: SessionInventoryHost[]
  environments: { id: string; name: string }[]
  errors: string[]
  cliAvailable: boolean
  generatedAt: number
  truncated?: boolean
}

export interface RemoteDiscoveryBatch {
  discovery?: HelperRepoDiscoverResult
  status?: HelperStatusBatchResult
  error?: string
}

interface HostSecretOps {
  index: number
  hostKey: string
  password?: string
  keyPassphrase?: string
  clearPassword: boolean
  clearKeyPassphrase: boolean
}

const SECRET_MAX_LENGTH = 4096

function validateSecretInput(
  value: unknown,
  label: string
): { value?: string; error?: string } {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'string') return { error: `${label}: must be a string` }
  if (value.length === 0) return {}
  if (value.length > SECRET_MAX_LENGTH || /[\0\r\n]/.test(value)) {
    return { error: `${label}: must be at most ${SECRET_MAX_LENGTH} characters without control characters` }
  }
  return { value }
}

function redactSecretValues(message: string, secrets: Array<string | undefined>): string {
  let out = message
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      out = out.split(secret).join('[redacted]')
    }
  }
  return out
}

/**
 * Extracts write-only SSH credential inputs (`password`, `keyPassphrase`,
 * `clearPassword`, `clearKeyPassphrase`) from host update objects and returns
 * sanitized host objects that are safe to persist in tempRemoteHosts JSON.
 */
function extractHostSecretInput(rawHosts: unknown): {
  hosts: unknown
  ops: HostSecretOps[]
  errors: string[]
} {
  let parsed: unknown = rawHosts
  if (typeof rawHosts === 'string') {
    const trimmed = rawHosts.trim()
    if (!trimmed) return { hosts: rawHosts, ops: [], errors: [] }
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return { hosts: rawHosts, ops: [], errors: [] }
    }
  }
  if (!Array.isArray(parsed)) return { hosts: rawHosts, ops: [], errors: [] }
  const ops: HostSecretOps[] = []
  const errors: string[] = []
  const hosts = parsed.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const copy: Record<string, unknown> = { ...(item as Record<string, unknown>) }
    const prefix = `tempRemoteHosts[${index}]`
    const hostKey = typeof copy.hostKey === 'string' ? copy.hostKey.trim() : ''
    const takeField = (field: string): unknown => {
      if (!Object.prototype.hasOwnProperty.call(copy, field)) return undefined
      const value = copy[field]
      delete copy[field]
      return value
    }
    const passwordRaw = takeField('password')
    const passphraseRaw = takeField('keyPassphrase')
    const clearPasswordRaw = takeField('clearPassword')
    const clearPassphraseRaw = takeField('clearKeyPassphrase')
    delete copy.hasPassword
    delete copy.hasKeyPassphrase
    const password = validateSecretInput(passwordRaw, `${prefix}.password`)
    if (password.error) errors.push(password.error)
    const passphrase = validateSecretInput(passphraseRaw, `${prefix}.keyPassphrase`)
    if (passphrase.error) errors.push(passphrase.error)
    if (clearPasswordRaw !== undefined && typeof clearPasswordRaw !== 'boolean') {
      errors.push(`${prefix}.clearPassword: must be a boolean`)
    }
    if (clearPassphraseRaw !== undefined && typeof clearPassphraseRaw !== 'boolean') {
      errors.push(`${prefix}.clearKeyPassphrase: must be a boolean`)
    }
    const clearPassword = clearPasswordRaw === true
    const clearKeyPassphrase = clearPassphraseRaw === true
    const hasSecretInput =
      Boolean(password.value) || Boolean(passphrase.value) || clearPassword || clearKeyPassphrase
    if (hasSecretInput && !hostKey) {
      errors.push(`${prefix}.hostKey: required when setting or clearing SSH credentials`)
    }
    if (hostKey && hasSecretInput) {
      ops.push({
        index,
        hostKey,
        ...(clearPassword ? {} : password.value ? { password: password.value } : {}),
        ...(clearKeyPassphrase ? {} : passphrase.value ? { keyPassphrase: passphrase.value } : {}),
        clearPassword,
        clearKeyPassphrase
      })
    }
    return copy
  })
  return { hosts, ops, errors }
}

function sameRemotePath(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = (a ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const right = (b ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return Boolean(left) && left === right
}

function toSessionInventoryWorktree(row: OrcaWorktreeRow, hostKey: string): SessionInventoryWorktree {
  return {
    hostKey,
    worktreeId: row.worktreeId,
    path: row.path,
    repo: row.repo ?? null,
    repoId: row.repoId ?? null,
    displayName: row.displayName ?? null,
    branch: row.branch ?? null,
    workspaceKind: row.workspaceKind ?? null,
    bot: row.bot ?? null,
    botHome: row.botHome === true,
    botOwnerOriginChatId: row.botOwnerOriginChatId ?? null,
    lineageParentKey: row.lineageParentKey ?? null,
    lastActivityAt: row.lastActivityAt ?? null,
    hasAttachedPty: row.hasAttachedPty === true,
    liveTerminalCount: row.liveTerminalCount ?? 0,
    lastOutputAt: row.lastOutputAt ?? null,
    status: row.status ?? null,
    sidebarStatus: row.sidebarStatus ?? null,
    agents: (row.agents ?? []).map((agent) => ({
      orcaSessionId: agent.orcaSessionId ?? null,
      state: agent.state ?? null,
      updatedAt: agent.updatedAt ?? null
    }))
  }
}

export class RemoteRouter {
  private readonly orca: OrcaWorkerApi
  private readonly deps: RemoteWorkerDeps
  private factory: RemoteHelperFactory | null = null
  private factoryCreated = false
  private cliProbe: OrcaCliProbe | null = null
  private fileDiffInvoker: OrcaFileDiffInvoker | null = null
  private inventoryCache: { key: string; expiresAt: number; snapshot: SessionInventorySnapshot } | null =
    null
  private readonly inventoryTtlMs = 5000

  constructor(orca: OrcaWorkerApi, deps: RemoteWorkerDeps = {}) {
    this.orca = orca
    this.deps = deps
  }

  /** True once any helper factory (injected or default) has been constructed. */
  get factoryConstructed(): boolean {
    return this.factoryCreated
  }

  private getFactory(): RemoteHelperFactory {
    if (!this.factory) {
      this.factoryCreated = true
      this.factory = this.deps.remoteFactory ?? createRemoteHelperFactory()
    }
    return this.factory
  }

  private getSecretsApi(): {
    get(key: string): Promise<string | null>
    set(key: string, value: string): Promise<void>
    delete(key: string): Promise<void>
  } | null {
    const candidate = (this.orca as unknown as {
      secrets?: Partial<{
        get(key: string): Promise<string | null>
        set(key: string, value: string): Promise<void>
        delete(key: string): Promise<void>
      }>
    }).secrets
    if (
      !candidate ||
      typeof candidate.get !== 'function' ||
      typeof candidate.set !== 'function' ||
      typeof candidate.delete !== 'function'
    ) {
      return null
    }
    return candidate as {
      get(key: string): Promise<string | null>
      set(key: string, value: string): Promise<void>
      delete(key: string): Promise<void>
    }
  }

  private async secretExists(key: string): Promise<boolean> {
    const api = this.getSecretsApi()
    if (!api) return false
    try {
      const value = await api.get(key)
      return typeof value === 'string' && value.length > 0
    } catch {
      return false
    }
  }

  private async snapshotConfig(
    config: Pick<RemoteExecutionConfig, 'mode' | 'hosts'>,
    extra: { saved?: boolean; error?: string } = {}
  ): Promise<RemoteConfigSnapshot> {
    const hosts: TempRemoteHostConfig[] = []
    for (const host of config.hosts) {
      hosts.push({
        ...host,
        hasPassword: await this.secretExists(sshPasswordSecretKey(host.hostKey)),
        hasKeyPassphrase: await this.secretExists(sshKeyPassphraseSecretKey(host.hostKey))
      })
    }
    return {
      mode: config.mode,
      hosts,
      saved: extra.saved === true,
      ...(extra.error ? { error: extra.error } : {})
    }
  }

  /**
   * Loads SSH credentials from the plugin secrets API only at transport
   * creation time. Secret values never enter TempRemoteHostConfig, settings
   * JSON, UI snapshots, error messages or logs.
   */
  private async readMappingSecrets(mapping: TempRemoteHostConfig): Promise<SshCredentialSecrets> {
    const auth = mapping.authMethod ?? 'agent'
    if (auth !== 'password' && auth !== 'key') return {}
    const api = this.getSecretsApi()
    if (!api) {
      if (auth === 'password') {
        throw new RemoteConfigError(
          'invalid_config',
          `SSH password authentication for mapping ${mapping.hostKey} requires the Orca secrets API (secrets:own), which is unavailable`
        )
      }
      return {}
    }
    if (auth === 'password') {
      let value: string | null
      try {
        value = await api.get(sshPasswordSecretKey(mapping.hostKey))
      } catch (error) {
        throw new RemoteConfigError(
          'invalid_config',
          `Unable to read stored SSH password secret for mapping ${mapping.hostKey}${
            error instanceof Error && error.name ? ` (${error.name})` : ''
          }`
        )
      }
      if (typeof value !== 'string' || value.length === 0) {
        throw new RemoteConfigError(
          'invalid_config',
          `SSH password authentication requires a saved password for mapping ${mapping.hostKey}; open Remote Mapping Settings and enter it`
        )
      }
      return { password: value }
    }
    try {
      const passphrase = await api.get(sshKeyPassphraseSecretKey(mapping.hostKey))
      return typeof passphrase === 'string' && passphrase.length > 0
        ? { keyPassphrase: passphrase }
        : {}
    } catch {
      // A key without a stored passphrase uses BatchMode=yes/default ssh behavior.
      return {}
    }
  }

  async loadConfig(): Promise<RemoteExecutionConfig> {
    let raw: Record<string, unknown> = {}
    try {
      const values = await this.orca.settings.get()
      if (values && typeof values === 'object' && !Array.isArray(values)) {
        raw = values as Record<string, unknown>
      }
    } catch (error) {
      return {
        mode: 'helper',
        hosts: [],
        errors: [`settings.get failed: ${error instanceof Error ? error.message : String(error)}`]
      }
    }
    return parseRemoteExecutionConfig(raw)
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private getCliProbe(): OrcaCliProbe {
    if (!this.cliProbe) {
      this.cliProbe = this.deps.cliProbe ?? createOrcaCliProbe()
    }
    return this.cliProbe
  }

  private getFileDiffInvoker(): OrcaFileDiffInvoker {
    if (!this.fileDiffInvoker) {
      this.fileDiffInvoker = createOrcaFileDiffInvoker(
        this.deps.fileDiffRunner ? { runner: this.deps.fileDiffRunner } : {}
      )
    }
    return this.fileDiffInvoker
  }

  /**
   * Closes cached helper transports and clears discovery caches so mapping
   * changes (pathPrefix/allowRoots/helper path/etc.) take effect immediately
   * without requiring a plugin restart.
   */
  private async resetRuntimeState(): Promise<void> {
    this.inventoryCache = null
    try {
      this.cliProbe?.invalidate()
    } catch {
      /* best effort */
    }
    const factory = this.factory
    this.factory = null
    this.factoryCreated = false
    if (factory) {
      try {
        await factory.dispose()
      } catch {
        /* best effort; config was already persisted */
      }
    }
  }

  /**
   * Try the official `orca file diff` CLI for a working-tree file.
   * Local worktrees use `--worktree path:<root>`; mapped remote worktrees use
   * `--worktree id:<workspaceId> --environment <mapped environment id>`.
   * Returns ok:false (callers fall back to the metadata/bridge flow) when
   * unavailable, unsupported, or the selector cannot be resolved.
   */
  async openNativeFileDiff(input: {
    workspaceId: string
    rootPath: string
    file: string
    staged: boolean
    hostId?: HostId
    focus: boolean
  }): Promise<OrcaFileDiffResult> {
    const host = input.hostId && !isLocalHostId(input.hostId) ? input.hostId : undefined
    let environmentSelector: string | undefined
    let worktreeSelector: string
    if (host) {
      const config = await this.loadConfig()
      if (config.errors.length > 0) {
        return { ok: false, error: config.errors.join('; '), code: 'invalid_config' }
      }
      if (config.mode !== 'helper' || config.hosts.length === 0) {
        return { ok: false, error: 'Remote helper mode/mapping is not enabled', code: 'no_mapping' }
      }
      let mapping: TempRemoteHostConfig
      try {
        mapping = selectTempRemoteHost(config, { hostId: host, path: input.rootPath })
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          code: 'no_mapping'
        }
      }
      const envId = remoteEnvironmentId(mapping.matchHostId)
      if (!envId) {
        return { ok: false, error: 'Remote mapping has no paired environment', code: 'no_environment' }
      }
      environmentSelector = envId
      if (!input.workspaceId || input.workspaceId.startsWith('remote-worktree:')) {
        return { ok: false, error: 'Remote worktree is not registered with Orca', code: 'unregistered' }
      }
      worktreeSelector = input.workspaceId.startsWith('id:')
        ? input.workspaceId
        : `id:${input.workspaceId}`
    } else {
      const root = (input.rootPath || '').replace(/\\/g, '/').replace(/\/+$/, '')
      if (!root) return { ok: false, error: 'Missing local worktree path', code: 'no_worktree' }
      worktreeSelector = `path:${root}`
    }
    const file = (input.file || '').replace(/\\/g, '/')
    if (!file) return { ok: false, error: 'Missing file path', code: 'no_file' }
    return await this.getFileDiffInvoker()({
      path: file,
      worktreeSelector,
      staged: input.staged,
      focus: input.focus,
      ...(environmentSelector ? { environmentSelector } : {})
    })
  }

  /** True when the optional V1 CLI probe can be used (test-injected or desktop sibling CLI). */
  isSessionInventoryAvailable(): boolean {
    return this.getCliProbe().available()
  }

  /**
   * Optional read-only V1 CLI inventory for session scope resolution. Issues
   * fixed commands in parallel with timeout/JSON validation; failures return an
   * empty snapshot and errors for graceful T2/T3 fallback.
   */
  async collectSessionInventories(
    config: RemoteExecutionConfig,
    options: { fresh?: boolean } = {}
  ): Promise<SessionInventorySnapshot> {
    const cacheKey =
      config.mode +
      '|' +
      config.hosts
        .map((host) => `${host.hostKey}:${host.matchHostId}:${host.pathPrefix}`)
        .join('|')
    const now = this.now()
    if (
      !options.fresh &&
      this.inventoryCache &&
      this.inventoryCache.key === cacheKey &&
      this.inventoryCache.expiresAt > now
    ) {
      return this.inventoryCache.snapshot
    }
    const probe = this.getCliProbe()
    if (!probe.available()) {
      const snapshot: SessionInventorySnapshot = {
        inventories: [],
        environments: [],
        errors: [],
        cliAvailable: false,
        generatedAt: now
      }
      if (this.inventoryTtlMs > 0) {
        this.inventoryCache = { key: cacheKey, expiresAt: now + this.inventoryTtlMs, snapshot }
      }
      return snapshot
    }
    if (options.fresh) probe.invalidate()
    const errors: string[] = []
    const envResult = await probe.environments()
    if (!envResult.ok && envResult.error) errors.push(`environment list: ${envResult.error}`)
    const environments = envResult.ok ? envResult.items : []

    const loadHost = async (
      hostKey: string,
      hostId: string | null,
      hostLabel: string,
      environmentSelector: string | undefined,
      environmentId: string | null
    ): Promise<SessionInventoryHost> => {
      const [worktreeResult, agentResult] = await Promise.all([
        probe.worktreePs(environmentSelector),
        probe.agentList(environmentSelector)
      ])
      if (!worktreeResult.ok && worktreeResult.error) {
        errors.push(`${hostLabel} worktree ps: ${worktreeResult.error}`)
      }
      if (!agentResult.ok && agentResult.error) {
        errors.push(`${hostLabel} agent list: ${agentResult.error}`)
      }
      const rows = worktreeResult.ok ? worktreeResult.items : []
      const worktrees: SessionInventoryWorktree[] = rows.map((row) =>
        toSessionInventoryWorktree(row, hostKey)
      )
      const botNames = new Set<string>()
      for (const row of rows) {
        const bot = (row.bot ?? '').trim()
        if (bot) botNames.add(bot)
      }
      const botList = [...botNames].sort((a, b) => a.localeCompare(b))
      const [chatResults, workResults] = await Promise.all([
        Promise.all(botList.map((bot) => probe.botChats(bot, environmentSelector))),
        Promise.all(botList.map((bot) => probe.botWorkList(bot, environmentSelector)))
      ])
      const chatsByBot: Record<string, SessionInventoryChat[]> = {}
      const workItemsByBot: Record<string, SessionInventoryWorkItem[]> = {}
      for (let i = 0; i < botList.length; i++) {
        const bot = botList[i]
        const chatResult = chatResults[i]
        if (!chatResult.ok && chatResult.error) {
          errors.push(`${hostLabel} bot chats (${bot}): ${chatResult.error}`)
        }
        chatsByBot[bot] = chatResult.ok
          ? chatResult.items.map((chat) => ({
              id: chat.id,
              title: chat.title,
              lastActivityAt: chat.lastActivityAt ?? null,
              home: chat.home === true,
              closed: chat.closed === true,
              lastAsked: chat.lastAsked ?? null,
              lastTurnState: chat.lastTurnState ?? null
            }))
          : []
        const workResult = workResults[i]
        if (!workResult.ok && workResult.error) {
          errors.push(`${hostLabel} bot work (${bot}): ${workResult.error}`)
        }
        workItemsByBot[bot] = workResult.ok
          ? workResult.items.map((item) => ({
              id: item.id ?? null,
              title: item.title ?? null,
              state: item.state ?? null,
              workspace: item.workspace ?? null,
              sourceTitle: item.sourceTitle ?? null,
              startedAt: item.startedAt ?? null
            }))
          : []
      }
      const agents: SessionInventoryAgent[] = (agentResult.ok ? agentResult.items : []).map(
        (agent) => ({
          orcaSessionId: agent.orcaSessionId ?? null,
          state: agent.state ?? null,
          worktreeId: agent.worktreeId ?? null,
          workspace: agent.workspace ?? null,
          repo: agent.repo ?? null,
          title: agent.title ?? null,
          updatedAt: agent.updatedAt ?? null
        })
      )
      return {
        hostKey,
        hostId,
        hostLabel,
        environmentId,
        worktrees,
        chatsByBot,
        workItemsByBot,
        agents,
        errors: errors.slice()
      }
    }

    const tasks: Promise<SessionInventoryHost>[] = [
      loadHost('local', 'local', 'Local', undefined, null)
    ]
    for (const mapping of config.hosts) {
      const envId = remoteEnvironmentId(mapping.matchHostId)
      if (!envId) continue
      const hostLabel = environments.find((env) => env.id === envId)?.name ?? mapping.matchHostId
      tasks.push(loadHost(mapping.hostKey, mapping.matchHostId, hostLabel, envId, envId))
    }
    const inventories = await Promise.all(tasks)
    const snapshot: SessionInventorySnapshot = {
      inventories,
      environments,
      errors,
      cliAvailable: true,
      generatedAt: now
    }
    if (this.inventoryTtlMs > 0) {
      this.inventoryCache = { key: cacheKey, expiresAt: now + this.inventoryTtlMs, snapshot }
    }
    return snapshot
  }

  /** True when the workspace id/path pair is a registered worktree on the mapped remote host. */
  async isKnownRemoteWorkspace(input: {
    hostId: HostId
    path: string
    workspaceId: string
  }): Promise<boolean> {
    const host = input.hostId && !isLocalHostId(input.hostId) ? input.hostId : ''
    if (!host) return false
    const config = await this.loadConfig()
    if (config.errors.length > 0 || config.mode !== 'helper' || config.hosts.length === 0) return false
    let mapping: TempRemoteHostConfig
    try {
      mapping = selectTempRemoteHost(config, { hostId: host, path: input.path })
    } catch {
      return false
    }
    const envId = remoteEnvironmentId(mapping.matchHostId)
    if (!envId) return false
    const probe = this.getCliProbe()
    if (!probe.available()) return false
    const result = await probe.worktreePs(envId)
    if (!result.ok) return false
    return result.items.some(
      (row) =>
        row.worktreeId === input.workspaceId &&
        sameRemotePath(row.path, input.path)
    )
  }

  /** Runs the typed read-only helper discovery + batched status RPCs for one mapping. */
  async discoverRemoteRepos(
    mapping: TempRemoteHostConfig,
    input: {
      roots: string[]
      knownPaths?: string[]
      fresh?: boolean
      maxDepth?: number
      limit?: number
      timeoutMs?: number
    }
  ): Promise<RemoteDiscoveryBatch> {
    if (input.roots.length === 0) return {}
    const factory = this.getFactory()
    let secrets: SshCredentialSecrets
    try {
      secrets = await this.readMappingSecrets(mapping)
    } catch (error) {
      return { error: formatRemoteError(error) }
    }
    const client = factory.createDiscoveryClient
      ? factory.createDiscoveryClient(mapping, secrets)
      : null
    if (!client || typeof client.discoverRepos !== 'function') {
      return {
        error:
          'Remote helper does not support repo.discover; deploy helper 0.3.0 or newer to enable session repo discovery'
      }
    }
    let discovery: HelperRepoDiscoverResult
    try {
      discovery = await client.discoverRepos(
        {
          roots: input.roots,
          ...(input.knownPaths && input.knownPaths.length > 0 ? { knownPaths: input.knownPaths } : {}),
          maxDepth: Math.max(0, Math.min(4, Math.floor(input.maxDepth ?? 4))),
          limit: Math.max(1, Math.min(200, Math.floor(input.limit ?? 200))),
          ...(input.fresh ? { fresh: true } : {})
        },
        { timeoutMs: input.timeoutMs ?? 9000 }
      )
    } catch (error) {
      const message = formatRemoteError(error)
      return {
        error: /Method not found|not support/i.test(message)
          ? `Remote helper 0.3.0+ is required for repo.discover (${message})`
          : message
      }
    }
    if (discovery.repos.length === 0) return { discovery }
    if (typeof client.statusBatch !== 'function') {
      return { discovery, error: 'Remote helper does not support status.batch' }
    }
    try {
      const status = await client.statusBatch(
        {
          roots: discovery.repos.map((repo) => repo.path),
          concurrency: 6,
          timeoutMs: 5000,
          untracked: 'all',
          ...(input.fresh ? { fresh: true } : {})
        },
        { timeoutMs: 12000 }
      )
      return { discovery, status }
    } catch (error) {
      return { discovery, error: formatRemoteError(error) }
    }
  }

  async saveConfig(input: RemoteConfigUpdate | undefined): Promise<RemoteConfigSnapshot> {
    const current = await this.loadConfig()
    if (!input || (!input.mode && input.hosts === undefined && !input.reset)) {
      return await this.snapshotConfig(current, {
        saved: false,
        ...(current.errors.length > 0 ? { error: current.errors.join('; ') } : {})
      })
    }
    const secretsApi = this.getSecretsApi()
    if (input.reset) {
      if (secretsApi) {
        for (const host of current.hosts) {
          try {
            await secretsApi.delete(sshPasswordSecretKey(host.hostKey))
          } catch {
            /* best effort when clearing mappings */
          }
          try {
            await secretsApi.delete(sshKeyPassphraseSecretKey(host.hostKey))
          } catch {
            /* best effort when clearing mappings */
          }
        }
      }
      await this.orca.settings.set(REMOTE_MODE_SETTING_KEY, 'helper')
      await this.orca.settings.set(TEMP_REMOTE_HOSTS_SETTING_KEY, '[]')
      await this.resetRuntimeState()
      return { mode: 'helper', hosts: [], saved: true }
    }
    const nextMode = input.mode !== undefined ? input.mode : current.mode
    const nextHostsRaw =
      input.hosts !== undefined
        ? input.hosts
        : current.errors.length > 0
          ? []
          : current.hosts
    const extracted = extractHostSecretInput(nextHostsRaw)
    if (extracted.errors.length > 0) {
      return await this.snapshotConfig(current, {
        saved: false,
        error: extracted.errors.join('; ')
      })
    }
    const next = parseRemoteExecutionConfig({
      [REMOTE_MODE_SETTING_KEY]: nextMode,
      [TEMP_REMOTE_HOSTS_SETTING_KEY]:
        typeof extracted.hosts === 'string' ? extracted.hosts : JSON.stringify(extracted.hosts)
    })
    if (next.errors.length > 0) {
      return {
        mode: next.mode,
        hosts: next.hosts,
        saved: false,
        error: next.errors.join('; ')
      }
    }
    const nextHostKeys = new Set(next.hosts.map((host) => host.hostKey))
    const opsByKey = new Map(extracted.ops.map((op) => [op.hostKey, op]))
    const hasSecretWrites = extracted.ops.some(
      (op) => nextHostKeys.has(op.hostKey) && Boolean(op.password || op.keyPassphrase)
    )
    if (hasSecretWrites && !secretsApi) {
      return await this.snapshotConfig(current, {
        saved: false,
        error:
          'Orca secrets API (secrets:own) is unavailable: cannot store SSH password/key passphrase securely; no plaintext secret was saved'
      })
    }
    for (let index = 0; index < next.hosts.length; index++) {
      const host = next.hosts[index]
      if ((host.authMethod ?? 'agent') !== 'password') continue
      const op = opsByKey.get(host.hostKey)
      let hasPassword = false
      if (op) {
        if (op.clearPassword) hasPassword = false
        else if (op.password) hasPassword = true
        else hasPassword = await this.secretExists(sshPasswordSecretKey(host.hostKey))
      } else {
        hasPassword = await this.secretExists(sshPasswordSecretKey(host.hostKey))
      }
      if (!hasPassword) {
        return await this.snapshotConfig(next, {
          saved: false,
          error: `tempRemoteHosts[${index}].password: password authentication requires a saved password for mapping ${host.hostKey}`
        })
      }
    }
    for (const op of extracted.ops) {
      if (!nextHostKeys.has(op.hostKey)) continue
      try {
        if (op.clearPassword) {
          if (secretsApi) await secretsApi.delete(sshPasswordSecretKey(op.hostKey))
        } else if (op.password && secretsApi) {
          await secretsApi.set(sshPasswordSecretKey(op.hostKey), op.password)
        }
        if (op.clearKeyPassphrase) {
          if (secretsApi) await secretsApi.delete(sshKeyPassphraseSecretKey(op.hostKey))
        } else if (op.keyPassphrase && secretsApi) {
          await secretsApi.set(sshKeyPassphraseSecretKey(op.hostKey), op.keyPassphrase)
        }
      } catch (error) {
        return await this.snapshotConfig(current, {
          saved: false,
          error: `Unable to update SSH credentials in Orca secrets: ${redactSecretValues(
            error instanceof Error ? error.message : String(error),
            [op.password, op.keyPassphrase]
          )}`
        })
      }
    }
    if (secretsApi) {
      for (const host of current.hosts) {
        if (nextHostKeys.has(host.hostKey)) continue
        try {
          await secretsApi.delete(sshPasswordSecretKey(host.hostKey))
        } catch {
          /* best effort */
        }
        try {
          await secretsApi.delete(sshKeyPassphraseSecretKey(host.hostKey))
        } catch {
          /* best effort */
        }
      }
    }
    await this.orca.settings.set(REMOTE_MODE_SETTING_KEY, next.mode)
    await this.orca.settings.set(TEMP_REMOTE_HOSTS_SETTING_KEY, JSON.stringify(next.hosts))
    await this.resetRuntimeState()
    return await this.snapshotConfig(next, { saved: true })
  }

  async createRemoteClient(
    mapping: TempRemoteHostConfig,
    workspace: WorkspaceRef
  ): Promise<RemoteHelperClient> {
    const secrets = await this.readMappingSecrets(mapping)
    return this.getFactory().createClient(mapping, workspace, secrets)
  }

  /**
   * Deploys the bundled remote helper over the mapping's SSH connection/auth.
   * Secrets are resolved only in memory and redacted from errors; resolved
   * helperPath/nodePath are persisted through the normal config save path when
   * requested or when either was blank.
   */
  async deployHelper(input: RemoteDeployHelperInput): Promise<RemoteDeployHelperOutput> {
    const hostKey = typeof input?.hostKey === 'string' ? input.hostKey.trim() : ''
    if (!hostKey) {
      return { ok: false, code: 'invalid_params', error: 'hostKey is required' }
    }
    const current = await this.loadConfig()
    if (current.errors.length > 0) {
      return { ok: false, code: 'invalid_config', error: current.errors.join('; ') }
    }
    if (current.mode === 'standard') {
      return {
        ok: false,
        code: 'standard_mode',
        error:
          'remoteExecution.mode is "standard": the local SSH helper adapter is disabled; helper deployment requires helper mode'
      }
    }
    const mapping = current.hosts.find(
      (host) => host.hostKey.toLowerCase() === hostKey.toLowerCase()
    )
    if (!mapping) {
      return {
        ok: false,
        code: 'unmatched_mapping',
        error: `No tempRemoteHosts mapping is configured for hostKey ${hostKey}`
      }
    }
    let secrets: SshCredentialSecrets
    try {
      secrets = await this.readMappingSecrets(mapping)
    } catch (error) {
      return {
        ok: false,
        code: isRemoteConfigError(error) ? error.code : 'invalid_config',
        error: formatRemoteError(error)
      }
    }
    const secretValues = [secrets.password, secrets.keyPassphrase]
    const redact = (message: string): string => redactSecretValues(message, secretValues)
    const runner = this.deps.remoteDeployRunner ?? deployHelperViaSsh
    const deployOptions: DeployHelperOptions = {
      mapping,
      secrets,
      ...(input.helperPath !== undefined ? { helperPath: input.helperPath } : {}),
      ...(input.nodePath !== undefined ? { nodePath: input.nodePath } : {}),
      ifNeeded: input.ifNeeded === true,
      ...(this.deps.helperBundleRoot ? { bundleRoot: this.deps.helperBundleRoot } : {})
    }
    let result: DeployHelperResult
    try {
      result = await runner(deployOptions)
    } catch (error) {
      return {
        ok: false,
        code: 'deploy_failed',
        error: redact(formatRemoteError(error))
      }
    }
    if (!result.ok) {
      const failure: RemoteDeployHelperOutput = {
        ok: false,
        ...(result.helperPath ? { helperPath: result.helperPath } : {}),
        ...(result.nodePath ? { nodePath: result.nodePath } : {}),
        ...(result.helperVersion ? { helperVersion: result.helperVersion } : {}),
        ...(result.files !== undefined ? { files: result.files } : {}),
        ...(result.bytes !== undefined ? { bytes: result.bytes } : {}),
        ...(result.backup ? { backup: result.backup } : {}),
        ...(result.autoDetectedNode !== undefined
          ? { autoDetectedNode: result.autoDetectedNode }
          : {}),
        ...(result.code ? { code: result.code } : {}),
        ...(result.error ? { error: redact(result.error) } : {})
      }
      return failure
    }
    const shouldPersist =
      input.persist === true ||
      (input.persist !== false && (!mapping.helperPath?.trim() || !mapping.nodePath?.trim()))
    let persisted = false
    if (shouldPersist && result.helperPath && result.nodePath) {
      const latest = await this.loadConfig()
      if (latest.errors.length === 0) {
        let found = false
        const updatedHosts = latest.hosts.map((host) => {
          if (host.hostKey.toLowerCase() !== hostKey.toLowerCase()) return host
          found = true
          return {
            ...host,
            helperPath: result.helperPath!,
            nodePath: result.nodePath!
          }
        })
        if (found) {
          const saved = await this.saveConfig({ mode: latest.mode, hosts: updatedHosts })
          if (!saved.saved) {
            return {
              ok: false,
              code: 'persist_failed',
              error: redact(
                `Helper deployed but failed to persist helperPath/nodePath: ${saved.error ?? 'config save failed'}`
              ),
              ...(result.helperPath ? { helperPath: result.helperPath } : {}),
              ...(result.nodePath ? { nodePath: result.nodePath } : {}),
              ...(result.helperVersion ? { helperVersion: result.helperVersion } : {}),
              ...(result.files !== undefined ? { files: result.files } : {}),
              ...(result.bytes !== undefined ? { bytes: result.bytes } : {}),
              ...(result.backup ? { backup: result.backup } : {}),
              ...(result.autoDetectedNode !== undefined
                ? { autoDetectedNode: result.autoDetectedNode }
                : {}),
              persisted: false
            }
          }
          persisted = true
        }
      }
    }
    const output: RemoteDeployHelperOutput = {
      ok: true,
      ...(result.helperPath ? { helperPath: result.helperPath } : {}),
      ...(result.nodePath ? { nodePath: result.nodePath } : {}),
      ...(result.helperVersion ? { helperVersion: result.helperVersion } : {}),
      ...(result.files !== undefined ? { files: result.files } : {}),
      ...(result.bytes !== undefined ? { bytes: result.bytes } : {}),
      ...(result.backup ? { backup: result.backup } : {}),
      ...(result.autoDetectedNode !== undefined
        ? { autoDetectedNode: result.autoDetectedNode }
        : {}),
      ...(result.skipped ? { skipped: true } : {}),
      ...(persisted ? { persisted: true } : {})
    }
    return output
  }

  /**
   * Resolves a non-local hostId/path read request:
   * - no configured mappings + helper mode => legacy remote prompt/error;
   * - standard mode / invalid config => explicit error, factory untouched;
   * - matched mapping => helper client (factory constructed only here).
   */
  async resolveReadTarget(input: {
    hostId: HostId
    path: string
    workspaceId?: string
  }): Promise<RemoteReadResolution> {
    const host = input.hostId && !isLocalHostId(input.hostId) ? input.hostId : ''
    if (!host) return { kind: 'error', error: new Error('Not a remote host') }
    const config = await this.loadConfig()
    if (config.errors.length > 0) {
      return {
        kind: 'error',
        error: new RemoteConfigError('invalid_config', config.errors.join('; '))
      }
    }
    if (config.mode === 'standard') {
      return {
        kind: 'error',
        error: new RemoteConfigError(
          'standard_mode',
          `remoteExecution.mode is "standard": the local SSH helper adapter is disabled; install and enable git-graph on ${host} through the service-hosted plugin`
        )
      }
    }
    if (config.hosts.length === 0) {
      return { kind: 'legacy', hostId: host, message: '' }
    }
    try {
      const mapping = selectTempRemoteHost(config, { hostId: host, path: input.path })
      const workspace = workspaceRefFor(mapping, input.workspaceId ?? '', input.path)
      const client = await this.createRemoteClient(mapping, workspace)
      return { kind: 'helper', mapping, workspace, client }
    } catch (error) {
      return {
        kind: 'error',
        error: isRemoteConfigError(error)
          ? error
          : new Error(error instanceof Error ? error.message : String(error))
      }
    }
  }

  /** Writes use the same feature gate/mapping resolution as reads (no retry differences here). */
  async resolveWriteTarget(input: {
    hostId: HostId
    path: string
    workspaceId?: string
  }): Promise<RemoteReadResolution> {
    return await this.resolveReadTarget(input)
  }

  /** Resolves a mapped remote workspace (used by meta.workspaces and file.open). */
  async resolveMappedWorkspace(input: {
    hostId?: HostId
    path: string
    workspaceId: string
  }): Promise<{
    mapping: TempRemoteHostConfig
    workspace: WorkspaceRef
    client: RemoteHelperClient
    repo: HelperRepoRef
  }> {
    const config = await this.loadConfig()
    if (config.errors.length > 0) {
      throw new RemoteConfigError('invalid_config', config.errors.join('; '))
    }
    if (config.mode === 'standard') {
      throw new RemoteConfigError(
        'standard_mode',
        'remoteExecution.mode is "standard": the local SSH helper adapter is disabled'
      )
    }
    if (config.hosts.length === 0) {
      throw new RemoteConfigError(
        'unmatched_mapping',
        'No tempRemoteHosts mapping is configured (remoteExecution.mode=helper)'
      )
    }
    const hasHost = Boolean(input.hostId && !isLocalHostId(input.hostId))
    const mapping = hasHost
      ? selectTempRemoteHost(config, { hostId: input.hostId, path: input.path })
      : selectTempRemoteHostByPath(config, input.path)
    const workspace = workspaceRefFor(mapping, input.workspaceId, input.path)
    const client = await this.createRemoteClient(mapping, workspace)
    const repo = await client.resolveRepo()
    return { mapping, workspace, client, repo }
  }

  async dispose(): Promise<void> {
    await this.resetRuntimeState()
  }
}

export { RemoteHelperError }
