// Persistent SSH stdio transport for the remote helper: fixed ssh argv, one
// JSON-RPC NDJSON child per workspace, stderr isolated, per-workspace
// serialization, timeout/cancel (kill child), reconnect with backoff for reads.

import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  HELPER_CHUNK_METHOD,
  HELPER_MAX_FRAME_BYTES,
  HELPER_PROTOCOL_VERSION,
  HELPER_VERSION,
  RemoteHelperError,
  isChunkNotification,
  isHelperWriteMethod,
  isJsonRpcId,
  isRemoteHelperErrorCode,
  type HelperChunkedResult,
  type HelperHelloResult,
  type HelperRpcError,
  type HelperRpcResponse
} from '../../core/helper-protocol'
import {
  RemoteConfigError,
  type SshAuthMethod,
  type TempRemoteHostConfig,
  sshConnectionMode,
  validateSshConnectionConfig
} from '../../core/remote-config'

export interface TransportChild {
  stdin: { write(chunk: string): boolean; end?(): void }
  stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown }
  stderr: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown }
  on(event: 'error' | 'close' | 'exit', listener: (...args: unknown[]) => void): unknown
  kill(signal?: string): boolean
  pid?: number
}

export type SpawnTransportChild = (
  command: string,
  args: string[],
  options: { stdio: ['pipe', 'pipe', 'pipe']; shell: false; windowsHide: boolean; env: NodeJS.ProcessEnv }
) => TransportChild

export interface SshStdioTransportOptions {
  /** SSH alias from ~/.ssh/config (alias/legacy mode). */
  sshTarget?: string
  /** Explicit SSH host/IP (host/port/user mode). */
  sshHost?: string
  /** Explicit SSH port (default 22). */
  sshPort?: number
  /** Explicit SSH user (optional). */
  sshUser?: string
  /** SSH authentication method (default agent). */
  authMethod?: SshAuthMethod
  /** Local absolute private-key path for authMethod=key. */
  keyPath?: string
  /** Runtime-only secrets resolved from the plugin secrets API; never serialized or logged. */
  password?: string
  keyPassphrase?: string
  nodePath: string
  helperPath: string
  allowRoots: string[]
  sshBinary?: string
  spawnImpl?: SpawnTransportChild
  /** IPv4 first (`-4`), retrying once without `-4` on family errors (default true). */
  ipv4?: boolean
  /**
   * OpenSSH ControlMaster/ControlPersist multiplexing. Defaults to true for
   * buildSshArgs and for transport on POSIX; the transport automatically
   * disables it on native Windows OpenSSH (no AF_UNIX ControlMaster support).
   */
  controlMaster?: boolean
  controlPath?: string
  /** Platform override for tests (default process.platform). */
  platform?: NodeJS.Platform
  /** Test hook: directory for temporary askpass script/secret files. */
  askpassTmpDir?: string
  /** Test hook: Node executable used by the Windows askpass .cmd wrapper. */
  askpassNodePath?: string
  requestTimeoutMs?: number
  connectTimeoutSec?: number
  maxRetries?: number
  retryBackoffMs?: number
  sleep?: (ms: number) => Promise<void>
  maxFrameBytes?: number
  env?: NodeJS.ProcessEnv
  /** Maximum concurrent read RPCs sent over the shared helper transport (default 4). */
  maxConcurrentReads?: number
}

export interface SshCredentialSecrets {
  password?: string
  keyPassphrase?: string
}

export interface TransportRequestOptions {
  signal?: AbortSignal
  timeoutMs?: number
  /** Retry on `disconnected` (default true for non-hello reads). */
  retry?: boolean
}

export interface RemoteHelperTransport {
  request<T = unknown>(method: string, params?: unknown, options?: TransportRequestOptions): Promise<T>
  hello?(): Promise<HelperHelloResult>
  close(): Promise<void>
  readonly lastStderr?: string
}

const POSIX_ABS_RE = /^\/[^\0\r\n]*$/

/** POSIX single-quote escaping for arguments passed through ssh's remote shell. */
export function shellQuotePosix(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function validatePosixRemotePath(value: string, label: string): string | null {
  if (
    typeof value !== 'string' ||
    !POSIX_ABS_RE.test(value) ||
    /[\x00-\x1f\x7f]/.test(value) ||
    value.length > 4096 ||
    value.split('/').some((segment) => segment === '..')
  ) {
    return `${label} must be an absolute POSIX path without traversal/control characters`
  }
  return null
}

export function validateTransportTarget(config: {
  sshTarget?: string
  sshHost?: string
  sshPort?: number
  sshUser?: string
  authMethod?: SshAuthMethod
  keyPath?: string
  nodePath: string
  helperPath: string
  allowRoots: string[]
}): void {
  const fail = (message: string): never => {
    throw new RemoteConfigError('invalid_config', message)
  }
  const hasControl = (value: string) => /[\x00-\x1f\x7f]/.test(value)
  const sshValidation = validateSshConnectionConfig(config as unknown as Record<string, unknown>)
  if (sshValidation.errors.length > 0) fail(sshValidation.errors[0])
  const checkPath = (value: string, label: string) => {
    const error = validatePosixRemotePath(value, label)
    if (error) fail(error)
  }
  checkPath(config.nodePath, 'nodePath')
  checkPath(config.helperPath, 'helperPath')
  if (!Array.isArray(config.allowRoots) || config.allowRoots.length === 0) {
    fail('allowRoots must be a non-empty array')
  }
  for (const root of config.allowRoots) checkPath(root, 'allowRoots')
}

export function buildSshArgs(
  config: Pick<
    SshStdioTransportOptions,
    | 'sshTarget'
    | 'sshHost'
    | 'sshPort'
    | 'sshUser'
    | 'authMethod'
    | 'keyPath'
    | 'nodePath'
    | 'helperPath'
    | 'allowRoots'
    | 'connectTimeoutSec'
    | 'ipv4'
    | 'controlMaster'
    | 'controlPath'
  > & { askpass?: boolean }
): string[] {
  validateTransportTarget(config)
  const args = buildSshConnectionArgs(config)
  const remoteArgv = [
    config.nodePath,
    config.helperPath,
    '--stdio',
    ...config.allowRoots.flatMap((root) => ['--allow-root', root])
  ]
  const remoteCommand = remoteArgv.map(shellQuotePosix).join(' ')
  args.push(remoteCommand)
  return args
}

export interface SshConnectionArgConfig {
  sshTarget?: string
  sshHost?: string
  sshPort?: number
  sshUser?: string
  authMethod?: SshAuthMethod
  keyPath?: string
  askpass?: boolean
  ipv4?: boolean
  controlMaster?: boolean
  controlPath?: string
  connectTimeoutSec?: number
}

/**
 * Builds the option/destination portion of an OpenSSH command line shared by
 * the helper stdio transport and deploy/test SSH command execution.
 */
export function buildSshConnectionArgs(config: SshConnectionArgConfig): string[] {
  const ssh = validateSshConnectionConfig(config as unknown as Record<string, unknown>).value!
  const authMethod = ssh.authMethod
  const useAskpass = config.askpass === true || authMethod === 'password'
  const connectTimeout = config.connectTimeoutSec ?? 10
  const args: string[] = ['-T']
  if (config.ipv4 !== false) args.push('-4')
  if (config.controlMaster !== false) {
    const controlPath = config.controlPath ?? path.join(os.tmpdir(), 'orca-git-graph-ssh-%C')
    args.push(
      '-o',
      'ControlMaster=auto',
      '-o',
      `ControlPath=${controlPath}`,
      '-o',
      'ControlPersist=120'
    )
  }
  const explicitHost = sshConnectionMode(ssh) === 'host'
  if (explicitHost) args.push('-p', String(ssh.sshPort))
  if (authMethod === 'password') {
    args.push('-o', 'PreferredAuthentications=password,keyboard-interactive')
  } else {
    if (ssh.keyPath) args.push('-i', ssh.keyPath, '-o', 'IdentitiesOnly=yes')
    if (!useAskpass) args.push('-o', 'BatchMode=yes')
  }
  args.push('-o', `ConnectTimeout=${connectTimeout}`, '--')
  const destination = explicitHost
    ? `${ssh.sshUser ? `${ssh.sshUser}@` : ''}${ssh.sshHost}`
    : ssh.sshTarget!
  args.push(destination)
  return args
}

export function buildSshCommandArgs(
  config: SshConnectionArgConfig,
  remoteCommand: string
): string[] {
  return [...buildSshConnectionArgs(config), remoteCommand]
}

interface PendingRequest {
  id: number
  method: string
  write: boolean
  resolve: (value: unknown) => void
  reject: (error: RemoteHelperError) => void
  timer: ReturnType<typeof setTimeout>
  abortCleanup?: () => void
  chunks: Map<number, string>
  chunkTotal?: number
}

export interface AskpassBundle {
  dir: string
  scriptPath: string
  executablePath: string
  secretFile: string
}

export interface SshAskpassOptions {
  platform?: NodeJS.Platform
  askpassTmpDir?: string
  askpassNodePath?: string
}

export function createSshAskpassBundle(secret: string, options: SshAskpassOptions = {}): AskpassBundle {
  const platform = options.platform ?? process.platform
  const root = options.askpassTmpDir ?? os.tmpdir()
  const dir = fs.mkdtempSync(path.join(root, 'orca-git-graph-askpass-'))
  const chmod = (target: string, mode: number): void => {
    try {
      fs.chmodSync(target, mode)
    } catch {
      /* Windows may not enforce POSIX modes; best effort */
    }
  }
  try {
    chmod(dir, 0o700)
    const secretFile = path.join(dir, 'secret')
    fs.writeFileSync(secretFile, secret, { encoding: 'utf8', mode: 0o600 })
    chmod(secretFile, 0o600)
    const scriptPath = path.join(dir, 'askpass.cjs')
    const body = [
      "const fs = require('node:fs');",
      "let secret = '';",
      "try { secret = fs.readFileSync(process.env.ORCA_GIT_GRAPH_ASKPASS_SECRET_FILE || '', 'utf8'); } catch {}",
      "secret = secret.replace(/\\r?\\n$/, '');",
      "process.stdout.write(secret + '\\n');"
    ].join('\n') + '\n'
    const shebang = platform === 'win32' ? '' : '#!/usr/bin/env node\n'
    fs.writeFileSync(scriptPath, shebang + body, {
      encoding: 'utf8',
      mode: platform === 'win32' ? 0o600 : 0o700
    })
    chmod(scriptPath, platform === 'win32' ? 0o600 : 0o700)
    let executablePath = scriptPath
    if (platform === 'win32') {
      const nodePath = (options.askpassNodePath ?? process.execPath).replace(/%/g, '%%')
      const wrapper = path.join(dir, 'askpass.cmd')
      const scriptCmd = scriptPath.replace(/%/g, '%%')
      const secretCmd = secretFile.replace(/%/g, '%%')
      fs.writeFileSync(
        wrapper,
        `@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\nset "ORCA_GIT_GRAPH_ASKPASS_SECRET_FILE=${secretCmd}"\r\n"${nodePath.replace(/"/g, '""')}" "${scriptCmd}" %*\r\n`,
        'ascii'
      )
      executablePath = wrapper
    }
    return { dir, scriptPath, executablePath, secretFile }
  } catch (error) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
    throw error
  }
}

export function cleanupSshAskpassBundle(bundle: AskpassBundle | null): void {
  if (!bundle) return
  try {
    fs.rmSync(bundle.dir, { recursive: true, force: true })
  } catch {
    /* best effort */
  }
}

export function buildSshAskpassEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
  askpass: AskpassBundle | null
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(baseEnv ?? process.env) }
  if (askpass) {
    env.SSH_ASKPASS = askpass.executablePath
    env.SSH_ASKPASS_REQUIRE = 'force'
    env.ORCA_GIT_GRAPH_ASKPASS_SECRET_FILE = askpass.secretFile
    if (!env.DISPLAY) env.DISPLAY = 'orca-git-graph:0'
  } else {
    delete env.SSH_ASKPASS
    delete env.SSH_ASKPASS_REQUIRE
    delete env.ORCA_GIT_GRAPH_ASKPASS_SECRET_FILE
  }
  return env
}

export function redactSshSecrets(text: string, secrets: Array<string | undefined>): string {
  let result = text
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      result = result.split(secret).join('[redacted]')
    }
  }
  return result
}

function validateSecretValue(value: string, label: string): void {
  if (typeof value !== 'string' || value.length === 0) {
    throw new RemoteConfigError('invalid_config', `SSH ${label} secret must be a non-empty string`)
  }
  if (value.length > 4096 || /[\0\r\n]/.test(value)) {
    throw new RemoteConfigError('invalid_config', `SSH ${label} secret must be at most 4096 characters without control characters`)
  }
}

export class SshStdioTransport implements RemoteHelperTransport {
  private readonly options: SshStdioTransportOptions
  private readonly spawnImpl: SpawnTransportChild
  private readonly requestTimeoutMs: number
  private readonly maxRetries: number
  private readonly retryBackoffMs: number
  private readonly sleepFn: (ms: number) => Promise<void>
  private readonly maxFrameBytes: number
  private child: TransportChild | null = null
  private stdoutBuffer = ''
  private stderrBuffer = ''
  private ready: Promise<HelperHelloResult> | null = null
  private helloed = false
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private writeTail: Promise<unknown> = Promise.resolve()
  private readonly readQueue: Array<() => void> = []
  private activeReads = 0
  private readonly maxConcurrentReads: number
  private disposed = false
  private readonly platform: NodeJS.Platform
  private readonly authMethod: SshAuthMethod
  private ipv4Enabled: boolean
  private controlMasterEnabled: boolean
  private readonly controlPath: string
  private ipv4FallbackUsed = false
  private controlMasterFallbackUsed = false
  private askpass: AskpassBundle | null = null

  constructor(options: SshStdioTransportOptions) {
    validateTransportTarget(options)
    this.options = { ...options }
    this.platform = options.platform ?? process.platform
    const ssh = validateSshConnectionConfig(options as unknown as Record<string, unknown>).value!
    this.authMethod = ssh.authMethod
    this.ipv4Enabled = options.ipv4 !== false
    this.controlMasterEnabled = options.controlMaster ?? this.platform !== 'win32'
    this.controlPath = options.controlPath ?? path.join(os.tmpdir(), 'orca-git-graph-ssh-%C')
    if (this.authMethod === 'password') {
      if (!options.password) {
        throw new RemoteConfigError(
          'invalid_config',
          'SSH password authentication requires a saved password secret for this mapping (set it in Remote Mapping Settings or re-enter it)'
        )
      }
      validateSecretValue(options.password, 'password')
    } else if (this.authMethod === 'key' && options.keyPassphrase) {
      validateSecretValue(options.keyPassphrase, 'key passphrase')
    }
    if (options.spawnImpl) {
      this.spawnImpl = options.spawnImpl
    } else {
      this.spawnImpl = (command, args, spawnOptions) =>
        nodeSpawn(command, args, spawnOptions) as ChildProcess as unknown as TransportChild
    }
    this.requestTimeoutMs = options.requestTimeoutMs ?? 20000
    this.maxRetries = options.maxRetries ?? 2
    this.retryBackoffMs = options.retryBackoffMs ?? 200
    this.sleepFn = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.maxFrameBytes = options.maxFrameBytes ?? HELPER_MAX_FRAME_BYTES
    this.maxConcurrentReads = Math.max(1, Math.floor(options.maxConcurrentReads ?? 4))
  }

  get lastStderr(): string {
    return this.redactSecrets(this.stderrBuffer)
  }

  async hello(): Promise<HelperHelloResult> {
    if (this.disposed) throw new RemoteHelperError('disconnected', 'Transport is closed')
    if (this.child && this.helloed && this.ready) return await this.ready
    return await this.ensureReady()
  }

  async request<T = unknown>(
    method: string,
    params?: unknown,
    options: TransportRequestOptions = {}
  ): Promise<T> {
    if (this.disposed) throw new RemoteHelperError('disconnected', 'Transport is closed')
    const isWrite = isHelperWriteMethod(method)
    const retry = !isWrite && options.retry !== false && method !== 'hello'
    const task = async (): Promise<T> => {
      if (this.disposed) throw new RemoteHelperError('disconnected', 'Transport is closed')
      let attempt = 0
      const maxAttempts = retry ? this.maxRetries + 1 : 1
      for (;;) {
        try {
          if (method === 'hello') return (await this.ensureReady()) as T
          if (method !== 'hello') await this.ensureReady()
          return (await this.sendOnCurrentChild(method, params, options)) as T
        } catch (error) {
          const helperError = this.toHelperError(error)
          if (
            retry &&
            helperError.code === 'disconnected' &&
            attempt < maxAttempts - 1 &&
            !options.signal?.aborted &&
            !this.disposed
          ) {
            attempt++
            this.resetConnection()
            await this.sleepFn(this.retryBackoffMs * 2 ** (attempt - 1))
            continue
          }
          throw helperError
        }
      }
    }
    if (isWrite) {
      // Git writes are serialized with each other; reads do not wait for writes.
      const run = this.writeTail.then(task, task)
      this.writeTail = run.then(
        () => undefined,
        () => undefined
      )
      return await run
    }
    // Reads can run concurrently so an interactive sync fetch/pull/push is not
    // blocked behind queued discovery/status/diff requests (and vice versa).
    if (this.activeReads >= this.maxConcurrentReads) {
      await new Promise<void>((resolve) => this.readQueue.push(resolve))
    }
    this.activeReads++
    try {
      return await task()
    } finally {
      this.activeReads--
      const next = this.readQueue.shift()
      if (next) next()
    }
  }

  private toHelperError(error: unknown): RemoteHelperError {
    if (error instanceof RemoteHelperError) return error
    return new RemoteHelperError('git_failed', this.redactSecrets(error instanceof Error ? error.message : String(error)))
  }

  private redactSecrets(text: string): string {
    return redactSshSecrets(text, [this.options.password, this.options.keyPassphrase])
  }

  private resetConnection(): void {
    const child = this.child
    this.child = null
    this.ready = null
    this.helloed = false
    this.stdoutBuffer = ''
    this.cleanupAskpass()
    if (child) {
      try {
        child.kill('SIGKILL')
      } catch {
        /* already dead */
      }
    }
  }

  private async ensureReady(): Promise<HelperHelloResult> {
    if (this.disposed) throw new RemoteHelperError('disconnected', 'Transport is closed')
    if (this.child && this.helloed && this.ready) return await this.ready
    if (this.ready) return await this.ready
    const promise = this.openAndHello()
    this.ready = promise
    try {
      return await promise
    } catch (error) {
      if (this.ready === promise) this.ready = null
      throw error
    }
  }

  private async openAndHello(): Promise<HelperHelloResult> {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.disposed) throw new RemoteHelperError('disconnected', 'Transport is closed')
      await this.spawnChild()
      try {
        const raw = await this.sendOnCurrentChild(
          'hello',
          {
            protocolVersion: HELPER_PROTOCOL_VERSION,
            client: 'orca-git-graph',
            clientVersion: HELPER_VERSION
          },
          { timeoutMs: this.requestTimeoutMs, retry: false }
        )
        const hello = raw as Partial<HelperHelloResult> | null
        if (!hello || hello.protocolVersion !== HELPER_PROTOCOL_VERSION) {
          this.killCurrentChild('unsupported_version')
          throw new RemoteHelperError(
            'unsupported_version',
            `Helper protocol mismatch: got ${String(hello?.protocolVersion)}, expected ${HELPER_PROTOCOL_VERSION}`
          )
        }
        this.helloed = true
        // SSH authentication is complete; remove the temporary askpass
        // script/secret immediately rather than keeping it for the session.
        this.cleanupAskpass()
        return hello as HelperHelloResult
      } catch (error) {
        const stderr = this.stderrBuffer
        const helperError = this.toHelperError(error)
        if (this.tryConnectionFallback(stderr)) {
          this.resetConnection()
          this.cleanupAskpass()
          continue
        }
        this.resetConnection()
        this.cleanupAskpass()
        throw this.withAuthHint(helperError)
      }
    }
    throw new RemoteHelperError('disconnected', 'SSH connection failed after fallback attempts')
  }

  private tryConnectionFallback(stderr: string): boolean {
    if (
      this.controlMasterEnabled &&
      !this.controlMasterFallbackUsed &&
      /ControlMaster|ControlPath|ControlPersist|getsockname|Not a socket|mux|multiplex/i.test(stderr)
    ) {
      this.controlMasterFallbackUsed = true
      this.controlMasterEnabled = false
      return true
    }
    if (
      this.ipv4Enabled &&
      !this.ipv4FallbackUsed &&
      /Address family|Network is unreachable|No route to host|Cannot assign requested address|ai_family/i.test(stderr)
    ) {
      this.ipv4FallbackUsed = true
      this.ipv4Enabled = false
      return true
    }
    return false
  }

  private withAuthHint(error: RemoteHelperError): RemoteHelperError {
    const redactedMessage = this.redactSecrets(error.message)
    if (this.authMethod !== 'password' && !(this.authMethod === 'key' && this.options.keyPassphrase)) {
      return new RemoteHelperError(error.code, redactedMessage, {
        retryable: error.retryable,
        detail: error.detail
      })
    }
    if (redactedMessage.includes('SSH_ASKPASS_REQUIRE=force support')) {
      return new RemoteHelperError(error.code, redactedMessage, {
        retryable: error.retryable,
        detail: error.detail
      })
    }
    if (!/askpass|Permission denied|passphrase|tty|CreateProcessW|posix_spawn|No such file/i.test(redactedMessage)) {
      return new RemoteHelperError(error.code, redactedMessage, {
        retryable: error.retryable,
        detail: error.detail
      })
    }
    return new RemoteHelperError(
      error.code,
      `${redactedMessage} (SSH password/key-passphrase auth requires OpenSSH SSH_ASKPASS_REQUIRE=force support: OpenSSH 8.4+, Windows OpenSSH 8.6+; use Agent/SSH config or a private key without passphrase if unsupported)`,
      { retryable: error.retryable, detail: error.detail }
    )
  }

  private needsAskpass(): boolean {
    return (
      this.authMethod === 'password' ||
      (this.authMethod === 'key' && typeof this.options.keyPassphrase === 'string' && this.options.keyPassphrase.length > 0)
    )
  }

  private createAskpassBundle(secret: string): AskpassBundle {
    return createSshAskpassBundle(secret, {
      platform: this.platform,
      askpassTmpDir: this.options.askpassTmpDir,
      askpassNodePath: this.options.askpassNodePath
    })
  }

  private cleanupAskpass(): void {
    const askpass = this.askpass
    this.askpass = null
    cleanupSshAskpassBundle(askpass)
  }

  private buildChildEnv(askpass: AskpassBundle | null): NodeJS.ProcessEnv {
    return buildSshAskpassEnv(this.options.env, askpass)
  }

  private async spawnChild(): Promise<void> {
    this.cleanupAskpass()
    let askpass: AskpassBundle | null = null
    if (this.needsAskpass()) {
      const secret = this.authMethod === 'password' ? this.options.password! : this.options.keyPassphrase!
      askpass = this.createAskpassBundle(secret)
      this.askpass = askpass
    }
    const args = buildSshArgs({
      sshTarget: this.options.sshTarget,
      sshHost: this.options.sshHost,
      sshPort: this.options.sshPort,
      sshUser: this.options.sshUser,
      authMethod: this.authMethod,
      keyPath: this.options.keyPath,
      askpass: askpass !== null,
      ipv4: this.ipv4Enabled,
      controlMaster: this.controlMasterEnabled,
      controlPath: this.controlPath,
      nodePath: this.options.nodePath,
      helperPath: this.options.helperPath,
      allowRoots: this.options.allowRoots,
      connectTimeoutSec: this.options.connectTimeoutSec
    })
    const command = this.options.sshBinary ?? 'ssh'
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
    this.helloed = false
    let child: TransportChild
    try {
      child = this.spawnImpl(command, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        env: this.buildChildEnv(askpass)
      })
    } catch (error) {
      this.cleanupAskpass()
      throw error
    }
    this.child = child
    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return
      this.onStdoutChunk(chunk)
    })
    child.stderr.on('data', (chunk) => {
      if (this.child !== child) return
      this.stderrBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      if (this.stderrBuffer.length > 8192) this.stderrBuffer = this.stderrBuffer.slice(-8192)
    })
    child.on('error', (error) => {
      if (this.child !== child) return
      const message = this.redactSecrets(error instanceof Error ? error.message : String(error))
      this.handleDisconnect(child, `ssh transport error: ${message}`)
    })
    child.on('close', (code) => {
      if (this.child !== child) return
      const stderr = this.redactSecrets(this.stderrBuffer.trim())
      this.handleDisconnect(
        child,
        this.withAuthHint(
          new RemoteHelperError(
            'disconnected',
            `helper connection closed (code ${String(code)})${stderr ? `: ${stderr.slice(-512)}` : ''}`
          )
        ).message
      )
    })
  }

  private killCurrentChild(reason: string): void {
    const child = this.child
    this.child = null
    this.ready = null
    this.helloed = false
    this.cleanupAskpass()
    if (child) {
      try {
        child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
    }
    this.rejectAllPending('disconnected', reason)
  }

  private handleDisconnect(child: TransportChild, reason: string): void {
    if (this.child !== child) return
    this.child = null
    this.ready = null
    this.helloed = false
    this.stdoutBuffer = ''
    this.cleanupAskpass()
    this.rejectAllPending('disconnected', reason)
  }

  private rejectAllPending(code: 'disconnected' | 'cancelled' | 'timeout', message: string): void {
    const entries = [...this.pending.values()]
    this.pending.clear()
    for (const pending of entries) {
      clearTimeout(pending.timer)
      if (pending.abortCleanup) pending.abortCleanup()
      if (pending.write) {
        pending.reject(
          new RemoteHelperError(
            'uncertain',
            `Remote helper write "${pending.method}" was interrupted (${message}); it may still complete — refresh to verify`,
            { retryable: false, detail: 'uncertain' }
          )
        )
      } else {
        pending.reject(new RemoteHelperError(code, message, { retryable: code === 'disconnected' }))
      }
    }
  }

  private onStdoutChunk(chunk: Buffer | string): void {
    this.stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    for (;;) {
      const newline = this.stdoutBuffer.indexOf('\n')
      if (newline === -1) {
        if (this.stdoutBuffer.length > this.maxFrameBytes) {
          const reason = `helper frame exceeded ${this.maxFrameBytes} bytes`
          const entries = [...this.pending.values()]
          this.pending.clear()
          for (const entry of entries) {
            clearTimeout(entry.timer)
            if (entry.abortCleanup) entry.abortCleanup()
            entry.reject(new RemoteHelperError('too_large', reason))
          }
          this.killCurrentChild(reason)
        }
        return
      }
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, '')
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      if (line.length > this.maxFrameBytes) {
        const reason = `helper frame exceeded ${this.maxFrameBytes} bytes`
        const entries = [...this.pending.values()]
        this.pending.clear()
        for (const entry of entries) {
          clearTimeout(entry.timer)
          if (entry.abortCleanup) entry.abortCleanup()
          entry.reject(new RemoteHelperError('too_large', reason))
        }
        this.killCurrentChild(reason)
        return
      }
      if (!line.trim()) continue
      this.handleFrameLine(line)
    }
  }

  private handleFrameLine(line: string): void {
    let frame: unknown
    try {
      frame = JSON.parse(line)
    } catch {
      // Never parse stderr/protocol garbage as a response; treat as disconnect.
      this.killCurrentChild('helper wrote invalid JSON to stdout')
      return
    }
    if (isChunkNotification(frame)) {
      const pending = this.pending.get(Number(frame.params.id))
      if (!pending) return
      pending.chunkTotal = frame.params.total
      pending.chunks.set(frame.params.seq, frame.params.data)
      return
    }
    if (!frame || typeof frame !== 'object') return
    const response = frame as Partial<HelperRpcResponse> & { id?: unknown; result?: unknown; error?: HelperRpcError }
    if (!isJsonRpcId(response.id)) return
    if ((response as { method?: unknown }).method === HELPER_CHUNK_METHOD) return
    const pending = this.pending.get(Number(response.id))
    if (!pending) return
    this.pending.delete(Number(response.id))
    clearTimeout(pending.timer)
    if (pending.abortCleanup) pending.abortCleanup()
    if (response.error) {
      pending.reject(this.mapRpcError(response.error))
      return
    }
    const result = response.result
    if (
      result &&
      typeof result === 'object' &&
      (result as Partial<HelperChunkedResult>).__orcaChunked === true
    ) {
      const marker = result as HelperChunkedResult
      if (pending.chunkTotal !== undefined && pending.chunkTotal !== marker.total) {
        pending.reject(new RemoteHelperError('git_failed', 'Chunk frame count mismatch'))
        return
      }
      if (pending.chunks.size !== marker.total) {
        pending.reject(new RemoteHelperError('git_failed', 'Missing chunk frames'))
        return
      }
      let joined = ''
      for (let seq = 0; seq < marker.total; seq++) {
        const part = pending.chunks.get(seq)
        if (part === undefined) {
          pending.reject(new RemoteHelperError('git_failed', `Missing chunk frame ${seq}`))
          return
        }
        joined += part
      }
      try {
        const decoded = Buffer.from(joined, 'base64').toString('utf8')
        pending.resolve(JSON.parse(decoded))
      } catch (error) {
        pending.reject(
          new RemoteHelperError(
            'git_failed',
            `Invalid chunked payload: ${error instanceof Error ? error.message : String(error)}`
          )
        )
      }
      return
    }
    pending.resolve(result)
  }

  private mapRpcError(error: HelperRpcError): RemoteHelperError {
    const code = isRemoteHelperErrorCode(error.data?.code)
      ? error.data.code
      : error.code === -32001
        ? 'unsupported_version'
        : 'git_failed'
    return new RemoteHelperError(code, error.message || 'Remote helper error', {
      detail: error.data?.detail,
      retryable: code === 'disconnected' || code === 'timeout'
    })
  }

  private async sendOnCurrentChild(
    method: string,
    params: unknown,
    options: TransportRequestOptions
  ): Promise<unknown> {
    if (this.disposed) throw new RemoteHelperError('disconnected', 'Transport is closed')
    if (options.signal?.aborted) {
      this.killCurrentChild('request cancelled')
      throw new RemoteHelperError('cancelled', 'Remote helper request was cancelled')
    }
    const child = this.child
    if (!child) {
      throw new RemoteHelperError('disconnected', 'Helper process is not running', { retryable: true })
    }
    const id = this.nextId++
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs
    const isWrite = isHelperWriteMethod(method)
    return await new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest = {
        id,
        method,
        write: isWrite,
        resolve,
        reject,
        timer: setTimeout(() => {
          if (!this.pending.has(id)) return
          this.pending.delete(id)
          if (pending.abortCleanup) pending.abortCleanup()
          if (pending.write) {
            // Never kill a dispatched write: it may already have mutated the remote repo.
            reject(
              new RemoteHelperError(
                'uncertain',
                `Remote helper write "${method}" timed out after ${timeoutMs}ms; it may still complete — refresh to verify`,
                { retryable: false, detail: 'uncertain' }
              )
            )
            return
          }
          this.killCurrentChild(`helper request timed out after ${timeoutMs}ms`)
          reject(
            new RemoteHelperError('timeout', `Remote helper request "${method}" timed out after ${timeoutMs}ms`, {
              retryable: true
            })
          )
        }, timeoutMs),
        chunks: new Map()
      }
      if (options.signal) {
        const onAbort = () => {
          if (!this.pending.has(id)) return
          this.pending.delete(id)
          clearTimeout(pending.timer)
          if (pending.write) {
            // Do not kill a dispatched write; report uncertainty and let the caller refresh.
            reject(
              new RemoteHelperError(
                'uncertain',
                `Remote helper write "${method}" was cancelled after dispatch; it may still complete on the remote host — refresh to verify`,
                { retryable: false, detail: 'uncertain' }
              )
            )
            return
          }
          this.killCurrentChild('request cancelled')
          reject(new RemoteHelperError('cancelled', `Remote helper request "${method}" was cancelled`))
        }
        options.signal.addEventListener('abort', onAbort, { once: true })
        pending.abortCleanup = () => options.signal?.removeEventListener('abort', onAbort)
      }
      this.pending.set(id, pending)
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} }) + '\n')
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(pending.timer)
        if (pending.abortCleanup) pending.abortCleanup()
        this.handleDisconnect(child, `failed to write to helper stdin: ${error instanceof Error ? error.message : String(error)}`)
        reject(new RemoteHelperError('disconnected', 'Failed to write to helper stdin', { retryable: true }))
      }
    })
  }

  async close(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.cleanupAskpass()
    const child = this.child
    this.child = null
    this.ready = null
    this.helloed = false
    this.rejectAllPending('disconnected', 'Transport closed')
    for (const resolve of this.readQueue.splice(0)) resolve()
    if (child) {
      try {
        child.stdin.end?.()
      } catch {
        /* ignore */
      }
      try {
        child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
    }
  }
}

export function createSshStdioTransport(options: SshStdioTransportOptions): SshStdioTransport {
  return new SshStdioTransport(options)
}

export interface SshCommandConnectionOptions extends SshConnectionArgConfig {
  password?: string
  keyPassphrase?: string
  sshBinary?: string
  spawnImpl?: SpawnTransportChild
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  askpassTmpDir?: string
  askpassNodePath?: string
}

export interface SshCommandOptions {
  stdin?: string
  timeoutMs?: number
  maxOutputBytes?: number
}

export interface SshCommandResult {
  code: number | null
  stdout: string
  stderr: string
}

/**
 * Runs a bounded, fixed remote command over SSH using the same auth argv,
 * askpass, IPv4 and ControlMaster behavior as the stdio helper transport.
 * Secrets are only written to askpass temp files (never argv/stdin/env values)
 * and are redacted from stderr/stdout/errors.
 */
export async function runSshCommand(
  connection: SshCommandConnectionOptions,
  remoteCommand: string,
  options: SshCommandOptions = {}
): Promise<SshCommandResult> {
  const sshValidation = validateSshConnectionConfig(connection as unknown as Record<string, unknown>)
  if (sshValidation.errors.length > 0) {
    throw new RemoteConfigError('invalid_config', sshValidation.errors[0])
  }
  const ssh = sshValidation.value!
  const authMethod = ssh.authMethod
  const platform = connection.platform ?? process.platform
  if (authMethod === 'password') {
    if (!connection.password) {
      throw new RemoteConfigError(
        'invalid_config',
        'SSH password authentication requires a saved password secret for this mapping'
      )
    }
    validateSecretValue(connection.password, 'password')
  } else if (authMethod === 'key' && connection.keyPassphrase) {
    validateSecretValue(connection.keyPassphrase, 'key passphrase')
  }
  const needsAskpass =
    authMethod === 'password' ||
    (authMethod === 'key' && typeof connection.keyPassphrase === 'string' && connection.keyPassphrase.length > 0)
  const secretValues = [connection.password, connection.keyPassphrase]
  const spawnImpl: SpawnTransportChild =
    connection.spawnImpl ??
    ((command, args, spawnOptions) =>
      nodeSpawn(command, args, spawnOptions) as ChildProcess as unknown as TransportChild)
  const command = connection.sshBinary ?? 'ssh'
  let ipv4Enabled = connection.ipv4 !== false
  let controlMasterEnabled = connection.controlMaster ?? platform !== 'win32'
  const controlPath = connection.controlPath ?? path.join(os.tmpdir(), 'orca-git-graph-ssh-%C')
  let controlFallbackUsed = false
  let ipv4FallbackUsed = false
  const maxOutputBytes = Math.max(1024, options.maxOutputBytes ?? 8 * 1024 * 1024)
  const timeoutMs = options.timeoutMs ?? 120000

  const runOnce = async (): Promise<SshCommandResult> => {
    let askpass: AskpassBundle | null = null
    if (needsAskpass) {
      const secret = authMethod === 'password' ? connection.password! : connection.keyPassphrase!
      askpass = createSshAskpassBundle(secret, {
        platform,
        askpassTmpDir: connection.askpassTmpDir,
        askpassNodePath: connection.askpassNodePath
      })
    }
    try {
      const args = buildSshCommandArgs(
        {
          sshTarget: connection.sshTarget,
          sshHost: connection.sshHost,
          sshPort: connection.sshPort,
          sshUser: connection.sshUser,
          authMethod,
          keyPath: connection.keyPath,
          askpass: askpass !== null,
          ipv4: ipv4Enabled,
          controlMaster: controlMasterEnabled,
          controlPath,
          connectTimeoutSec: connection.connectTimeoutSec
        },
        remoteCommand
      )
      const env = buildSshAskpassEnv(connection.env, askpass)
      return await new Promise<SshCommandResult>((resolve, reject) => {
        let child: TransportChild
        try {
          child = spawnImpl(command, args, {
            stdio: ['pipe', 'pipe', 'pipe'],
            shell: false,
            windowsHide: true,
            env
          })
        } catch (error) {
          reject(error)
          return
        }
        let stdout = ''
        let stderr = ''
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const finish = (done: () => void): void => {
          if (settled) return
          settled = true
          if (timer) clearTimeout(timer)
          try {
            child.kill('SIGKILL')
          } catch {
            /* ignore */
          }
          cleanupSshAskpassBundle(askpass)
          askpass = null
          done()
        }
        const append = (chunk: Buffer | string, target: 'stdout' | 'stderr'): void => {
          const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
          if (target === 'stdout') {
            if (stdout.length < maxOutputBytes) stdout += text.slice(0, maxOutputBytes - stdout.length)
          } else if (stderr.length < maxOutputBytes) {
            stderr += text.slice(0, maxOutputBytes - stderr.length)
          }
        }
        child.stdout.on('data', (chunk) => append(chunk, 'stdout'))
        child.stderr.on('data', (chunk) => append(chunk, 'stderr'))
        child.on('error', (error) => finish(() => reject(error)))
        child.on('close', (code) =>
          finish(() =>
            resolve({
              code: typeof code === 'number' ? code : null,
              stdout: redactSshSecrets(stdout, secretValues),
              stderr: redactSshSecrets(stderr, secretValues)
            })
          )
        )
        timer = setTimeout(
          () => finish(() => reject(new RemoteHelperError('timeout', `SSH command timed out after ${timeoutMs}ms`))),
          timeoutMs
        )
        try {
          if (options.stdin !== undefined) child.stdin.write(options.stdin)
          child.stdin.end?.()
        } catch (error) {
          finish(() => reject(error))
        }
      })
    } catch (error) {
      cleanupSshAskpassBundle(askpass)
      throw error
    }
  }

  for (;;) {
    let result: SshCommandResult
    try {
      result = await runOnce()
    } catch (error) {
      const message = redactSshSecrets(error instanceof Error ? error.message : String(error), secretValues)
      if (error instanceof RemoteHelperError) {
        throw new RemoteHelperError(error.code, message, {
          retryable: error.retryable,
          detail: error.detail
        })
      }
      throw new RemoteHelperError('git_failed', message)
    }
    if (result.code !== 0) {
      if (
        !controlFallbackUsed &&
        controlMasterEnabled &&
        /ControlMaster|ControlPath|ControlPersist|getsockname|Not a socket|mux|multiplex/i.test(result.stderr)
      ) {
        controlFallbackUsed = true
        controlMasterEnabled = false
        continue
      }
      if (
        !ipv4FallbackUsed &&
        ipv4Enabled &&
        /Address family|Network is unreachable|No route to host|Cannot assign requested address|ai_family/i.test(result.stderr)
      ) {
        ipv4FallbackUsed = true
        ipv4Enabled = false
        continue
      }
    }
    return result
  }
}
