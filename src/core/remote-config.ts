// Remote mapping / feature-gate configuration layer (pure, no Node imports).
// Persisted in the plugin's own settings, never in workspace metadata.

import { isLocalHostId, type HostId } from '../model'

export type RemoteExecutionMode = 'helper' | 'standard'
export type RemoteTransportKind = 'ssh-stdio'
export type SshAuthMethod = 'agent' | 'key' | 'password'
export type SshConnectionMode = 'alias' | 'host'

export const REMOTE_MODE_SETTING_KEY = 'remoteExecution.mode'
export const TEMP_REMOTE_HOSTS_SETTING_KEY = 'tempRemoteHosts'
export const DEFAULT_REMOTE_EXECUTION_MODE: RemoteExecutionMode = 'helper'
export const SUPPORTED_REMOTE_TRANSPORT: RemoteTransportKind = 'ssh-stdio'
export const SSH_PASSWORD_SECRET_PREFIX = 'remoteHelper.ssh.password.'
export const SSH_KEY_PASSPHRASE_SECRET_PREFIX = 'remoteHelper.ssh.keyPassphrase.'

/** Secret keys are namespaced by mapping hostKey; raw values are never stored in settings. */
export function sshPasswordSecretKey(hostKey: string): string {
  return `${SSH_PASSWORD_SECRET_PREFIX}${hostKey}`
}

export function sshKeyPassphraseSecretKey(hostKey: string): string {
  return `${SSH_KEY_PASSPHRASE_SECRET_PREFIX}${hostKey}`
}

export interface TempRemoteHostConfig {
  /** Stable UUID identifying this temporary mapping. */
  hostKey: string
  /** Orca hostId to match (for example `runtime:<uuid>` or `ssh:...`). */
  matchHostId: string
  /** Absolute remote POSIX path prefix whose workspaces are routed to this mapping. */
  pathPrefix: string
  transport: RemoteTransportKind
  /** SSH alias from ~/.ssh/config (alias/legacy mode). Mutually exclusive with sshHost. */
  sshTarget?: string
  /** Explicit SSH host/IP (host/port/user mode). Mutually exclusive with sshTarget. */
  sshHost?: string
  /** Explicit SSH port (1..65535; default 22). */
  sshPort?: number
  /** Explicit SSH user name (optional; may come from ssh config/OS default). */
  sshUser?: string
  /** SSH authentication method (default agent: ssh-agent or ~/.ssh/config keys). */
  authMethod?: SshAuthMethod
  /** Local absolute path to a private key used with -i + IdentitiesOnly=yes for key auth. */
  keyPath?: string
  /** Derived snapshot flags; never persisted as secrets. */
  hasPassword?: boolean
  hasKeyPassphrase?: boolean
  /** Remote Node executable path; blank means auto-detect during helper deploy. */
  nodePath?: string
  /** Remote helper entrypoint; blank means default $HOME/.local/share/orca-git-graph/... during deploy. */
  helperPath?: string
  /** Automatically verify/deploy the remote helper from Remote Mapping Settings Save (default true). */
  autoDeployHelper?: boolean
  allowRoots: string[]
  createdAt: number
}

export interface RemoteExecutionConfig {
  mode: RemoteExecutionMode
  hosts: TempRemoteHostConfig[]
  /** Validation errors; non-empty means the mapping config is invalid/disabled. */
  errors: string[]
}

export interface RemoteConfigUpdate {
  mode?: string
  hosts?: unknown
  reset?: boolean
}

export interface RemoteConfigSnapshot {
  mode: RemoteExecutionMode
  hosts: TempRemoteHostConfig[]
  saved: boolean
  error?: string
}

export interface WorkspaceRef {
  hostKey: string
  workspaceId: string
  /** Remote workspace root path (canonicalized by the helper when it resolves the repo). */
  rootPath: string
}

export type RemoteConfigErrorCode =
  | 'invalid_config'
  | 'unmatched_mapping'
  | 'multiple_mappings'
  | 'standard_mode'
  | 'missing_workspace_path'

export class RemoteConfigError extends Error {
  readonly code: RemoteConfigErrorCode

  constructor(code: RemoteConfigErrorCode, message: string) {
    super(message)
    this.name = 'RemoteConfigError'
    this.code = code
  }
}

export function isRemoteConfigError(value: unknown): value is RemoteConfigError {
  return (
    value instanceof RemoteConfigError ||
    (typeof value === 'object' &&
      value !== null &&
      (value as { name?: string }).name === 'RemoteConfigError' &&
      typeof (value as { code?: unknown }).code === 'string')
  )
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SSH_TARGET_RE = /^[A-Za-z0-9][A-Za-z0-9._@:\-[\]]*$/
const SSH_HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])$/
const SSH_USER_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/
const POSIX_ABS_LOCAL_RE = /^\/[^\0\r\n]*$/
const WINDOWS_ABS_LOCAL_RE = /^[A-Za-z]:[\\/][^\0\r\n]*$/
const UNC_ABS_LOCAL_RE = /^\\\\[^\\\0\r\n]+\\[^\\\0\r\n]+/

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

export interface ValidatedSshConnection {
  sshTarget?: string
  sshHost?: string
  sshPort: number
  sshUser?: string
  authMethod: SshAuthMethod
  keyPath?: string
}

export interface SshConnectionValidation {
  value?: ValidatedSshConnection
  errors: string[]
}

/** Validates local absolute private-key paths (POSIX, Windows drive, or UNC). */
export function validateLocalKeyPath(value: unknown, label = 'keyPath'): { path?: string; error?: string } {
  if (typeof value !== 'string') return { error: `${label}: must be an absolute local path string` }
  const trimmed = value.trim()
  if (!trimmed) return { error: `${label}: must be a non-empty absolute local path` }
  if (trimmed.length > 4096) return { error: `${label}: path is too long` }
  if (trimmed.startsWith('-')) return { error: `${label}: must not start with "-" (option injection)` }
  if (hasControlChars(trimmed)) return { error: `${label}: path contains control characters` }
  const absolute =
    POSIX_ABS_LOCAL_RE.test(trimmed) ||
    WINDOWS_ABS_LOCAL_RE.test(trimmed) ||
    UNC_ABS_LOCAL_RE.test(trimmed)
  if (!absolute) return { error: `${label}: must be an absolute local path (for example ~ expanded to /home/user/.ssh/id_ed25519 or C:\\Users\\you\\.ssh\\id_ed25519)` }
  if (trimmed.split(/[\\/]+/).some((segment) => segment === '..')) {
    return { error: `${label}: path traversal ("..") is not allowed` }
  }
  return { path: trimmed }
}

/**
 * Validates SSH connection fields shared by settings parsing and transport argv
 * construction. Backward compatible: legacy sshTarget-only mappings become
 * alias/agent with default port 22; explicit host mode requires sshHost.
 */
export function validateSshConnectionConfig(entry: Record<string, unknown>): SshConnectionValidation {
  const errors: string[] = []
  const rawTarget = typeof entry.sshTarget === 'string' ? entry.sshTarget.trim() : ''
  const rawHost = typeof entry.sshHost === 'string' ? entry.sshHost.trim() : ''
  const rawUser = typeof entry.sshUser === 'string' ? entry.sshUser.trim() : ''
  const rawAuth =
    typeof entry.authMethod === 'string' && entry.authMethod.trim()
      ? entry.authMethod.trim()
      : entry.authMethod === undefined || entry.authMethod === null || entry.authMethod === ''
        ? 'agent'
        : String(entry.authMethod)
  let authMethod: SshAuthMethod = 'agent'
  if (rawAuth === 'agent' || rawAuth === 'key' || rawAuth === 'password') authMethod = rawAuth
  else errors.push('authMethod: must be "agent", "key" or "password"')

  if (rawTarget && rawHost) {
    errors.push('sshTarget/sshHost: specify either an SSH alias (sshTarget) or an explicit host (sshHost), not both')
  } else if (!rawTarget && !rawHost) {
    errors.push('sshTarget or sshHost: required (use an SSH alias or explicit host/port/user)')
  }

  if (rawTarget) {
    if (rawTarget.startsWith('-')) {
      errors.push('sshTarget: must not start with "-" (option injection)')
    } else if (rawTarget.length > 512 || hasControlChars(rawTarget) || !SSH_TARGET_RE.test(rawTarget)) {
      errors.push('sshTarget: contains unsupported characters')
    }
  }
  if (rawHost) {
    if (rawHost.startsWith('-')) {
      errors.push('sshHost: must not start with "-" (option injection)')
    } else if (rawHost.length > 255 || hasControlChars(rawHost) || !SSH_HOST_RE.test(rawHost)) {
      errors.push('sshHost: must be a hostname, IPv4 address or bracketed IPv6 address (no spaces/control/option injection)')
    }
  }
  if (entry.sshUser !== undefined && entry.sshUser !== null && entry.sshUser !== '') {
    if (typeof entry.sshUser !== 'string') {
      errors.push('sshUser: must be a string')
    } else if (rawUser.length > 128 || hasControlChars(rawUser) || !SSH_USER_RE.test(rawUser)) {
      errors.push('sshUser: contains unsupported characters or starts with "-"')
    }
  }
  let sshPort = 22
  const rawPort = entry.sshPort
  if (rawPort !== undefined && rawPort !== null && rawPort !== '') {
    const numeric =
      typeof rawPort === 'number'
        ? rawPort
        : typeof rawPort === 'string' && /^\d{1,5}$/.test(rawPort.trim())
          ? Number(rawPort.trim())
          : NaN
    if (!Number.isInteger(numeric) || numeric < 1 || numeric > 65535) {
      errors.push('sshPort: must be an integer between 1 and 65535')
    } else {
      sshPort = numeric
    }
  }
  let keyPath: string | undefined
  const rawKeyPath = entry.keyPath
  if (rawKeyPath !== undefined && rawKeyPath !== null && rawKeyPath !== '') {
    const checked = validateLocalKeyPath(rawKeyPath)
    if (checked.error) errors.push(checked.error)
    else keyPath = checked.path
  }
  if (errors.length > 0) return { errors }
  return {
    value: {
      ...(rawTarget ? { sshTarget: rawTarget } : {}),
      ...(rawHost ? { sshHost: rawHost } : {}),
      sshPort,
      ...(rawUser ? { sshUser: rawUser } : {}),
      authMethod,
      ...(keyPath ? { keyPath } : {})
    },
    errors: []
  }
}

export function sshConnectionMode(host: Pick<TempRemoteHostConfig, 'sshTarget' | 'sshHost'>): SshConnectionMode {
  return host.sshHost && !host.sshTarget ? 'host' : 'alias'
}

/** Normalizes a remote POSIX path and rejects traversal/NUL/control chars. */
export function normalizeRemotePath(value: unknown, label: string): { path?: string; error?: string } {
  if (typeof value !== 'string' || value.length === 0) return { error: `${label}: must be a non-empty string` }
  if (value.length > 4096) return { error: `${label}: path is too long` }
  if (hasControlChars(value)) return { error: `${label}: path contains control characters` }
  if (!value.startsWith('/')) return { error: `${label}: must be an absolute POSIX path` }
  if (value.includes('\\')) return { error: `${label}: must use forward slashes` }
  const segments = value.split('/')
  const normalized: string[] = []
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') return { error: `${label}: path traversal ("..") is not allowed` }
    normalized.push(segment)
  }
  return { path: normalized.length === 0 ? '/' : `/${normalized.join('/')}` }
}

function validateAbsolutePath(value: unknown, label: string): string | null {
  const result = normalizeRemotePath(value, label)
  return result.path ?? result.error ?? `${label}: invalid path`
}

function isPathError(value: unknown, label: string): boolean {
  return normalizeRemotePath(value, label).path === undefined
}

export function normalizePosixPath(value: string): string {
  if (!value) return value
  const normalized = normalizeRemotePath(value, 'path').path
  if (normalized) return normalized
  const stripped = value.replace(/\/+$/, '')
  return stripped || '/'
}

export function pathInsidePrefix(childPath: string, prefix: string): boolean {
  const child = normalizePosixPath(childPath)
  const parent = normalizePosixPath(prefix)
  if (!child.startsWith('/') || !parent.startsWith('/')) return false
  if (parent === '/') return true
  return child === parent || child.startsWith(`${parent}/`)
}

/**
 * Returns the bounded Orca-managed worktree root (`<home>/orca/workspaces`)
 * for a remote workspace path, or null when the path is not under one.
 * Used only for guidance/tests; allowRoots stays explicit in mapping config.
 */
export function orcaWorktreeRootForPath(value: unknown): string | null {
  const normalized = normalizeRemotePath(value, 'workspace path').path
  if (!normalized || normalized === '/') return null
  const parts = normalized.split('/').filter(Boolean)
  // Require at least two home-ish segments before `orca` (for example
  // /home/<user>/orca/workspaces or /home/<user>/orca/workspaces),
  // so `/orca/workspaces/...` is never treated as a user's Orca root.
  for (let i = 2; i + 1 < parts.length; i++) {
    if (parts[i] === 'orca' && parts[i + 1] === 'workspaces') {
      return '/' + parts.slice(0, i + 2).join('/')
    }
  }
  return null
}

function parseHostsArray(raw: unknown, errors: string[]): TempRemoteHostConfig[] {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return []
    try {
      parsed = JSON.parse(trimmed)
    } catch (error) {
      errors.push(`tempRemoteHosts: invalid JSON (${error instanceof Error ? error.message : String(error)})`)
      return []
    }
  }
  if (parsed === undefined || parsed === null) return []
  if (!Array.isArray(parsed)) {
    errors.push('tempRemoteHosts: must be an array (or a JSON string containing one)')
    return []
  }
  if (parsed.length > 64) {
    errors.push('tempRemoteHosts: at most 64 mappings are supported')
    return []
  }
  const hosts: TempRemoteHostConfig[] = []
  const seenKeys = new Set<string>()
  parsed.forEach((item, index) => {
    const prefix = `tempRemoteHosts[${index}]`
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${prefix}: must be an object`)
      return
    }
    const entry = item as Record<string, unknown>
    let ok = true
    const fail = (message: string) => {
      errors.push(`${prefix}.${message}`)
      ok = false
    }

    const hostKey = typeof entry.hostKey === 'string' ? entry.hostKey.trim() : ''
    if (!UUID_RE.test(hostKey)) fail('hostKey: must be a stable UUID')
    else if (seenKeys.has(hostKey.toLowerCase())) fail('hostKey: duplicate hostKey')
    else seenKeys.add(hostKey.toLowerCase())

    const matchHostId = typeof entry.matchHostId === 'string' ? entry.matchHostId.trim() : ''
    if (!matchHostId) fail('matchHostId: required')
    else if (hasControlChars(matchHostId) || matchHostId.length > 512) fail('matchHostId: invalid')
    else if (isLocalHostId(matchHostId)) fail('matchHostId: must be a remote hostId (not local)')

    const prefixResult = normalizeRemotePath(entry.pathPrefix, 'pathPrefix')
    if (prefixResult.error) fail(prefixResult.error.replace(/^pathPrefix:\s*/, ''))

    const transport = entry.transport
    if (transport !== SUPPORTED_REMOTE_TRANSPORT) {
      fail(`transport: must be "${SUPPORTED_REMOTE_TRANSPORT}"`)
    }
    // Secrets are stored only through the plugin secrets API. Reject any raw
    // credential accidentally persisted in tempRemoteHosts settings JSON.
    for (const secretField of ['password', 'keyPassphrase', 'passphrase']) {
      if (Object.prototype.hasOwnProperty.call(entry, secretField)) {
        fail(`${secretField}: secrets must be stored via the plugin secrets API, never in tempRemoteHosts JSON`)
      }
    }
    const sshValidation = validateSshConnectionConfig(entry)
    if (sshValidation.errors.length > 0) {
      for (const error of sshValidation.errors) fail(error)
    }

    const rawNodePath = entry.nodePath === undefined || entry.nodePath === null ? '' : entry.nodePath
    let nodePath = ''
    if (rawNodePath !== '') {
      const nodePathResult = normalizeRemotePath(rawNodePath, 'nodePath')
      if (nodePathResult.error || !nodePathResult.path) {
        fail((nodePathResult.error ?? 'nodePath: invalid').replace(/^nodePath:\s*/, ''))
      } else {
        nodePath = nodePathResult.path
      }
    }
    const rawHelperPath = entry.helperPath === undefined || entry.helperPath === null ? '' : entry.helperPath
    let helperPath = ''
    if (rawHelperPath !== '') {
      const helperPathResult = normalizeRemotePath(rawHelperPath, 'helperPath')
      if (helperPathResult.error || !helperPathResult.path) {
        fail((helperPathResult.error ?? 'helperPath: invalid').replace(/^helperPath:\s*/, ''))
      } else {
        helperPath = helperPathResult.path
      }
    }
    let autoDeployHelper = true
    if (entry.autoDeployHelper !== undefined && entry.autoDeployHelper !== null) {
      if (typeof entry.autoDeployHelper !== 'boolean') {
        fail('autoDeployHelper: must be a boolean')
      } else {
        autoDeployHelper = entry.autoDeployHelper
      }
    }

    let allowRoots: string[] = []
    if (!Array.isArray(entry.allowRoots) || entry.allowRoots.length === 0) {
      fail('allowRoots: must be a non-empty array of absolute paths')
    } else if (entry.allowRoots.length > 64) {
      fail('allowRoots: at most 64 roots are supported')
    } else {
      const roots: string[] = []
      entry.allowRoots.forEach((root, rootIndex) => {
        const result = normalizeRemotePath(root, `allowRoots[${rootIndex}]`)
        if (result.error) fail(result.error.replace(/^allowRoots\[\d+\]:\s*/, `allowRoots[${rootIndex}]: `))
        else if (result.path) roots.push(result.path)
      })
      allowRoots = [...new Set(roots)]
    }

    const createdAt = entry.createdAt
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || createdAt < 0) {
      fail('createdAt: must be a finite non-negative number (epoch ms)')
    }

    if (!ok) return
    hosts.push({
      hostKey,
      matchHostId,
      pathPrefix: prefixResult.path as string,
      transport: SUPPORTED_REMOTE_TRANSPORT,
      ...(sshValidation.value?.sshTarget ? { sshTarget: sshValidation.value.sshTarget } : {}),
      ...(sshValidation.value?.sshHost ? { sshHost: sshValidation.value.sshHost } : {}),
      sshPort: sshValidation.value?.sshPort ?? 22,
      ...(sshValidation.value?.sshUser ? { sshUser: sshValidation.value.sshUser } : {}),
      authMethod: sshValidation.value?.authMethod ?? 'agent',
      ...(sshValidation.value?.keyPath ? { keyPath: sshValidation.value.keyPath } : {}),
      nodePath: nodePath as string,
      helperPath: helperPath as string,
      autoDeployHelper,
      allowRoots,
      createdAt: createdAt as number
    })
  })
  return hosts
}

/** Parses plugin settings (keys `remoteExecution.mode` and `tempRemoteHosts`). */
export function parseRemoteExecutionConfig(
  raw: Record<string, unknown> | null | undefined
): RemoteExecutionConfig {
  const source = raw ?? {}
  const errors: string[] = []
  let modeValue: unknown = source[REMOTE_MODE_SETTING_KEY]
  if (modeValue === undefined || modeValue === null || modeValue === '') {
    const nested = source.remoteExecution
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      modeValue = (nested as Record<string, unknown>).mode
    }
  }
  if (typeof modeValue === 'string' && modeValue.trim()) modeValue = modeValue.trim()
  let mode: RemoteExecutionMode = DEFAULT_REMOTE_EXECUTION_MODE
  if (modeValue === undefined || modeValue === null || modeValue === '') {
    mode = DEFAULT_REMOTE_EXECUTION_MODE
  } else if (modeValue === 'helper' || modeValue === 'standard') {
    mode = modeValue
  } else {
    errors.push(`remoteExecution.mode: must be "helper" or "standard"`)
  }
  const hosts = parseHostsArray(source[TEMP_REMOTE_HOSTS_SETTING_KEY], errors)
  return { mode, hosts, errors }
}

export function createEmptyRemoteConfig(): RemoteExecutionConfig {
  return { mode: DEFAULT_REMOTE_EXECUTION_MODE, hosts: [], errors: [] }
}

export function remoteConfigError(config: RemoteExecutionConfig): string | null {
  return config.errors.length > 0 ? config.errors.join('; ') : null
}

export interface RemoteSelectionTarget {
  hostId?: HostId
  path: string
  /** When true, a hostId is required to match (default true). */
  requireHostId?: boolean
}

/**
 * Selects the single mapping that owns a remote workspace. Explicit errors for
 * invalid config, standard mode, unmatched and multiple matches.
 */
export function selectTempRemoteHost(
  config: RemoteExecutionConfig,
  target: RemoteSelectionTarget
): TempRemoteHostConfig {
  if (config.errors.length > 0) {
    throw new RemoteConfigError('invalid_config', `Invalid remote helper config: ${config.errors.join('; ')}`)
  }
  if (config.mode === 'standard') {
    throw new RemoteConfigError(
      'standard_mode',
      `remoteExecution.mode is "standard": the local SSH helper adapter is disabled; install and enable git-graph on ${
        target.hostId && !isLocalHostId(target.hostId) ? target.hostId : 'the remote host'
      } through the service-hosted plugin`
    )
  }
  if (!target.path) {
    throw new RemoteConfigError('missing_workspace_path', 'Remote workspace path is required for helper selection')
  }
  const normalized = normalizeRemotePath(target.path, 'workspace path')
  if (normalized.error) {
    throw new RemoteConfigError('invalid_config', normalized.error)
  }
  const path = normalized.path as string
  const requireHostId = target.requireHostId !== false
  const matches = config.hosts.filter((host) => {
    if (requireHostId && target.hostId) {
      if (host.matchHostId !== target.hostId) return false
    } else if (requireHostId && !target.hostId) {
      return false
    }
    return pathInsidePrefix(path, host.pathPrefix)
  })
  if (matches.length === 0) {
    const orcaRoot = orcaWorktreeRootForPath(path)
    const guidance = orcaRoot
      ? `; Orca-managed worktree root ${orcaRoot} is outside the mapping: widen pathPrefix to cover it and add ${orcaRoot} to allowRoots (keep allowRoots explicit and bounded)`
      : '; for Orca-managed worktrees under <home>/orca/workspaces, widen pathPrefix to cover <home> and add <home>/orca/workspaces to allowRoots (keep allowRoots explicit and bounded)'
    throw new RemoteConfigError(
      'unmatched_mapping',
      `No tempRemoteHosts mapping matches ${target.hostId && !isLocalHostId(target.hostId) ? `${target.hostId} ` : ''}${path}; add an opt-in ssh-stdio mapping (remoteExecution.mode=helper, tempRemoteHosts) to enable the remote helper${guidance}`
    )
  }
  if (matches.length > 1) {
    throw new RemoteConfigError(
      'multiple_mappings',
      `Multiple tempRemoteHosts mappings match ${target.hostId && !isLocalHostId(target.hostId) ? `${target.hostId} ` : ''}${path}: ${matches
        .map((host) => host.hostKey)
        .join(', ')}; make the pathPrefix entries non-overlapping`
    )
  }
  return matches[0]
}

/** Matches any mapping by path prefix only (used for focused readContext synthetic rows). */
export function selectTempRemoteHostByPath(config: RemoteExecutionConfig, path: string): TempRemoteHostConfig {
  return selectTempRemoteHost(config, { hostId: undefined, path, requireHostId: false })
}

export function workspaceRefFor(
  mapping: TempRemoteHostConfig,
  workspaceId: string,
  rootPath: string
): WorkspaceRef {
  return {
    hostKey: mapping.hostKey,
    workspaceId,
    rootPath: normalizePosixPath(rootPath)
  }
}

/**
 * Canonical repoKey derived from the owning host's realpath repository root
 * (helper `repo.resolve` common git dir/toplevel), never from hostId/workspaceId.
 */
export function remoteRepoKey(hostKey: string, canonicalRepoRoot: string): string {
  return `${hostKey}::${normalizePosixPath(canonicalRepoRoot)}`
}

/** Maps a `runtime:<environmentId>` Orca hostId to the paired environment id used by the CLI. */
export function remoteEnvironmentId(matchHostId: string | null | undefined): string | null {
  if (typeof matchHostId !== 'string') return null
  const prefix = 'runtime:'
  if (!matchHostId.startsWith(prefix)) return null
  const id = matchHostId.slice(prefix.length).trim()
  return id || null
}

export interface ParsedRemoteWorkspaceId {
  repoId: string
  path: string
}

/**
 * Extracts the remote path from the worktree id format `<repoId>::/abs/path`
 * observed in `workspace.readContext` for focused remote workspaces.
 */
export function parseRemoteWorkspaceId(workspaceId: string): ParsedRemoteWorkspaceId | null {
  if (!workspaceId || hasControlChars(workspaceId)) return null
  const sep = workspaceId.indexOf('::/')
  if (sep <= 0) return null
  const repoId = workspaceId.slice(0, sep)
  const path = workspaceId.slice(sep + 2)
  const normalized = normalizeRemotePath(path, 'workspace path')
  if (normalized.error || !normalized.path) return null
  return { repoId, path: normalized.path }
}
