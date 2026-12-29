import { spawn } from 'node:child_process'
import * as nodeFs from 'node:fs'
import * as nodePath from 'node:path'
import { isLocalHostId, remoteHostNotice, type HostId } from '../model'

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface RunOptions {
  cwd?: string
  maxBytes?: number
  timeoutMs?: number
  /** Extra environment variables merged over the sanitized local env. */
  env?: Record<string, string>
}

/**
 * Explicit execution context for one core operation.
 * Nothing here reads a global "current workspace": every git/fs/metadata
 * operation is bound to the hostId / workspaceId / workspacePath given here.
 */
export interface ExecutionContext {
  /** Host that owns the workspace. Only local/null can execute on this machine. */
  hostId: HostId
  /** Explicit Orca workspace id (empty string only for path-only protocol calls). */
  workspaceId: string
  /** Explicit local workspace/repository path this host may operate on. */
  workspacePath: string
}

/** Minimal filesystem facade used by the core (injectable for tests). */
export interface HostFs {
  /** Canonical local path, or null when the path does not exist / is unreadable. */
  realpath(target: string): string | null
  stat(target: string): { isFile: boolean; mtimeMs: number } | null
  readText(target: string): string | null
  readBuffer(target: string): Buffer | null
  writeText(target: string, content: string): void
  mkdirp(target: string): void
  remove(target: string): void
  /** Optional atomic rename used by metadata writes when the host supports it. */
  rename?(oldTarget: string, newTarget: string): void
}

export type ProcessSpawner = (command: string, args: string[], options: RunOptions) => Promise<RunResult>

export interface ExecutionHost {
  readonly context: ExecutionContext
  readonly hostId: HostId
  readonly workspaceId: string
  readonly workspacePath: string
  /** Canonical (realpath) workspace path resolved when the host was created. */
  readonly canonicalWorkspacePath: string
  readonly fs: HostFs
  /** Throws RemoteHostError for non-local host ids and WorkspacePathError for missing paths. */
  assertLocal(): void
  /** Runs a local process after validating the explicit local context/path. */
  run(command: string, args: string[], opts?: RunOptions): Promise<RunResult>
  /** Runs `git -C <cwd|workspacePath> ...` after validating the explicit local context/path. */
  git(args: string[], cwd?: string): Promise<RunResult>
}

export interface LocalExecutionHostDeps {
  spawn?: ProcessSpawner
  fs?: HostFs
}

export class RemoteHostError extends Error {
  readonly hostId: HostId

  constructor(hostId: HostId | undefined) {
    super(remoteUnsupportedMessage(hostId))
    this.name = 'RemoteHostError'
    this.hostId = hostId ?? null
  }
}

export class WorkspacePathError extends Error {
  readonly workspacePath: string

  constructor(workspacePath: string) {
    super(`Workspace path is not available on this host: ${workspacePath || '(empty path)'}`)
    this.name = 'WorkspacePathError'
    this.workspacePath = workspacePath
  }
}

export function remoteUnsupportedMessage(hostId: HostId | undefined): string {
  return `Remote git backend is not available in this pass: ${remoteHostNotice(hostId ?? 'remote')}`
}

export function nonLocalHostId(hostId: HostId | undefined): string | null {
  if (isLocalHostId(hostId)) return null
  return hostId ?? null
}

export const spawnLocalProcess: ProcessSpawner = (
  command: string,
  args: string[],
  opts: RunOptions = {}
): Promise<RunResult> => {
  const maxBytes = opts.maxBytes ?? 32 * 1024 * 1024
  const timeoutMs = opts.timeoutMs ?? 60000
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      shell: false,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env ?? {}) }
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      try {
        child.kill()
      } catch {
        /* already gone */
      }
    }, timeoutMs)
    const append = (cur: string, chunk: Buffer) =>
      cur.length + chunk.length <= maxBytes ? cur + chunk.toString('utf8') : cur
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = append(stdout, chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = append(stderr, chunk)
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

export const nodeHostFs: HostFs = {
  realpath(target: string): string | null {
    if (!target) return null
    try {
      return nodeFs.realpathSync(target)
    } catch {
      return null
    }
  },
  stat(target: string) {
    try {
      const stat = nodeFs.statSync(target)
      return { isFile: stat.isFile(), mtimeMs: stat.mtimeMs }
    } catch {
      return null
    }
  },
  readText(target: string) {
    try {
      return nodeFs.readFileSync(target, 'utf8')
    } catch {
      return null
    }
  },
  readBuffer(target: string) {
    try {
      return nodeFs.readFileSync(target)
    } catch {
      return null
    }
  },
  writeText(target: string, content: string) {
    nodeFs.writeFileSync(target, content, 'utf8')
  },
  mkdirp(target: string) {
    nodeFs.mkdirSync(target, { recursive: true })
  },
  remove(target: string) {
    nodeFs.rmSync(target, { recursive: true, force: true })
  },
  rename(oldTarget: string, newTarget: string) {
    try {
      nodeFs.renameSync(oldTarget, newTarget)
    } catch (error) {
      // Windows can refuse to rename over an existing file; replace it explicitly.
      try {
        nodeFs.rmSync(newTarget, { force: true })
        nodeFs.renameSync(oldTarget, newTarget)
      } catch {
        throw error
      }
    }
  }
}

/** Local nested-repository discovery used by the worker for focused workspaces. */
export interface LocalNestedRepo {
  path: string
  relativePath: string
  isSubmodule: boolean
}

const NESTED_PRUNE_DIRS = new Set([
  '.git',
  '.orca',
  '.orca-git-graph',
  'node_modules',
  'build',
  'dist',
  'out',
  'target',
  'vendor',
  '.cache',
  '.venv',
  '__pycache__',
  '.idea',
  '.vscode',
  'bin',
  'obj'
])

export function localRealpath(target: string): string | null {
  return nodeHostFs.realpath(target)
}

export function localIsDirectory(target: string): boolean {
  try {
    return nodeFs.statSync(target).isDirectory()
  } catch {
    return false
  }
}

/** POSIX-slash path of child relative to parent, or null when outside parent. */
export function relativePosixPath(parent: string, child: string): string | null {
  const rel = nodePath.relative(parent, child).replace(/\\/g, '/')
  if (!rel || rel === '..' || rel.startsWith('../') || nodePath.isAbsolute(rel)) return null
  return rel
}

export function discoverLocalNestedRepos(rootPath: string, maxDepth = 2): LocalNestedRepo[] {
  const rootReal = localRealpath(rootPath)
  if (!rootReal) return []
  const results: LocalNestedRepo[] = []
  const seen = new Set<string>()
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth) return
    let entries: nodeFs.Dirent[]
    try {
      entries = nodeFs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (NESTED_PRUNE_DIRS.has(entry.name)) continue
      const child = nodePath.join(dir, entry.name)
      let childReal: string | null = null
      try {
        if (nodeFs.lstatSync(child).isSymbolicLink()) continue
        childReal = nodeFs.realpathSync(child)
      } catch {
        continue
      }
      if (!childReal || childReal === rootReal) continue
      let hasGit = false
      let isSubmodule = false
      try {
        const gitStat = nodeFs.lstatSync(nodePath.join(childReal, '.git'))
        hasGit = gitStat.isDirectory() || gitStat.isFile()
        isSubmodule = gitStat.isFile()
      } catch {
        hasGit = false
      }
      if (hasGit && !seen.has(childReal)) {
        seen.add(childReal)
        const rel = relativePosixPath(rootReal, childReal)
        if (rel) results.push({ path: childReal, relativePath: rel, isSubmodule })
      }
      if (depth < maxDepth) walk(childReal, depth + 1)
    }
  }
  walk(rootReal, 1)
  return results
}

/** True when `value` is a local path that resolves via realpath on this machine. */
export function hasLocalPath(value: string): boolean {
  return Boolean(nodeHostFs.realpath(value))
}

class LocalExecutionHost implements ExecutionHost {
  readonly context: ExecutionContext
  readonly hostId: HostId
  readonly workspaceId: string
  readonly workspacePath: string
  readonly canonicalWorkspacePath: string
  readonly fs: HostFs
  private readonly spawner: ProcessSpawner

  constructor(
    context: ExecutionContext,
    canonicalWorkspacePath: string,
    spawner: ProcessSpawner,
    fsImpl: HostFs
  ) {
    this.context = { ...context }
    this.hostId = context.hostId
    this.workspaceId = context.workspaceId
    this.workspacePath = context.workspacePath
    this.canonicalWorkspacePath = canonicalWorkspacePath
    this.spawner = spawner
    this.fs = fsImpl
  }

  assertLocal(): void {
    const remote = nonLocalHostId(this.context.hostId)
    if (remote) throw new RemoteHostError(this.context.hostId)
    if (!this.context.workspacePath) throw new WorkspacePathError('')
    if (!this.fs.realpath(this.context.workspacePath)) {
      throw new WorkspacePathError(this.context.workspacePath)
    }
  }

  async run(command: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
    this.assertLocal()
    return this.spawner(command, args, opts)
  }

  async git(args: string[], cwd?: string): Promise<RunResult> {
    const target = cwd ?? this.context.workspacePath
    if (!target) throw new WorkspacePathError('')
    const result = await this.run('git', ['-C', target, ...args])
    return result
  }
}

/**
 * Creates the only local ExecutionHost implementation for an explicit context.
 * Remote/non-local host ids are rejected before any spawn or fs access, and a
 * missing local workspace path is rejected before any git spawn or metadata write.
 */
export function createLocalExecutionHost(
  context: ExecutionContext,
  deps: LocalExecutionHostDeps = {}
): ExecutionHost {
  if (!context) throw new Error('ExecutionHost requires an explicit context (hostId, workspaceId, workspacePath)')
  if (!isLocalHostId(context.hostId)) throw new RemoteHostError(context.hostId)
  if (!context.workspacePath) throw new WorkspacePathError('')
  const fsImpl = deps.fs ?? nodeHostFs
  const canonical = fsImpl.realpath(context.workspacePath)
  if (!canonical) throw new WorkspacePathError(context.workspacePath)
  const spawner = deps.spawn ?? spawnLocalProcess
  return new LocalExecutionHost(context, canonical, spawner, fsImpl)
}

/**
 * Defense in depth for core entry points: even a hand-built ExecutionHost whose
 * explicit context names a remote host / missing path is rejected before the
 * core touches host.git() or host.fs.
 */
export function requireLocalExecutionHost(host: ExecutionHost | null | undefined): ExecutionHost {
  if (!host || !host.context) {
    throw new Error('ExecutionHost with explicit hostId, workspaceId and workspacePath is required')
  }
  if (!isLocalHostId(host.context.hostId)) throw new RemoteHostError(host.context.hostId)
  if (!host.context.workspacePath) throw new WorkspacePathError('')
  if (typeof host.assertLocal === 'function') host.assertLocal()
  return host
}
