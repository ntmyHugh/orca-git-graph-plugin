// V1 optional read-only `orca` CLI probe adapter. It locates the desktop CLI
// shipped beside the running Orca runtime (or ORCA_CLI_COMMAND), runs only
// fixed read-only subcommands with a timeout and validates the JSON shape.
// Failures are returned to the worker which falls back to T2/T3 scope picker.
// Core/UI/helper never import this module.

import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'

export interface OrcaCliRunResult {
  ok: boolean
  stdout: string
  stderr: string
  error?: string
  timedOut?: boolean
}

export type OrcaCliRunner = (args: string[], timeoutMs: number) => Promise<OrcaCliRunResult>

export interface OrcaCliProbeOptions {
  runner?: OrcaCliRunner
  timeoutMs?: number
  cacheTtlMs?: number
  now?: () => number
  env?: Record<string, string | undefined>
  execPath?: string
}

export interface OrcaCliProbeResult<T> {
  ok: boolean
  items: T[]
  error?: string
}

export interface OrcaEnvironmentRow {
  id: string
  name: string
}

export interface OrcaWorktreeAgentRow {
  orcaSessionId?: string | null
  state?: string | null
  updatedAt?: number | null
}

export interface OrcaWorktreeRow {
  worktreeId: string
  path: string
  workspaceKind?: string | null
  repo?: string | null
  repoId?: string | null
  displayName?: string | null
  branch?: string | null
  bot?: string | null
  botHome?: boolean
  botOwnerOriginChatId?: string | null
  lineageParentKey?: string | null
  lastActivityAt?: number | null
  hasAttachedPty?: boolean
  liveTerminalCount?: number
  lastOutputAt?: number | null
  status?: string | null
  sidebarStatus?: string | null
  agents?: OrcaWorktreeAgentRow[]
  environmentId?: string | null
}

export interface OrcaChatRow {
  id: string
  title: string
  lastActivityAt?: number | null
  home?: boolean
  closed?: boolean
  lastAsked?: string | null
  lastTurnState?: string | null
}

export interface OrcaWorkItemRow {
  id?: string | null
  title?: string | null
  state?: string | null
  workspace?: string | null
  sourceTitle?: string | null
  startedAt?: number | null
}

export interface OrcaAgentRow {
  orcaSessionId?: string | null
  state?: string | null
  worktreeId?: string | null
  workspace?: string | null
  repo?: string | null
  title?: string | null
  updatedAt?: number | null
}

export interface OrcaCliProbe {
  available(): boolean
  invalidate(): void
  environments(): Promise<OrcaCliProbeResult<OrcaEnvironmentRow>>
  worktreePs(environmentSelector?: string): Promise<OrcaCliProbeResult<OrcaWorktreeRow>>
  botChats(bot: string, environmentSelector?: string): Promise<OrcaCliProbeResult<OrcaChatRow>>
  botWorkList(bot: string, environmentSelector?: string): Promise<OrcaCliProbeResult<OrcaWorkItemRow>>
  agentList(environmentSelector?: string): Promise<OrcaCliProbeResult<OrcaAgentRow>>
}

export interface OrcaFileDiffRequest {
  /** File path relative to the selected worktree (or an absolute path inside it). */
  path: string
  worktreeSelector: string
  staged?: boolean
  focus?: boolean
  /** Paired Orca environment id for remote worktrees (used with --environment). */
  environmentSelector?: string
}

export interface OrcaFileDiffSuccess {
  ok: true
  opened: true
  worktree?: string
  relativePath?: string
  kind?: string
}

export interface OrcaFileDiffFailure {
  ok: false
  error: string
  code?: string
  unavailable?: boolean
}

export type OrcaFileDiffResult = OrcaFileDiffSuccess | OrcaFileDiffFailure

export type OrcaFileDiffInvoker = (input: OrcaFileDiffRequest) => Promise<OrcaFileDiffResult>

function clip(value: unknown, max = 512): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function optionalClip(value: unknown, max = 512): string | null {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function resolveOrcaCliPath(
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
  execPath: string = process.execPath
): string | null {
  const candidates: string[] = []
  const configured = env.ORCA_CLI_COMMAND
  if (typeof configured === 'string' && configured.trim()) candidates.push(configured.trim())
  if (execPath) {
    const dir = path.dirname(execPath)
    candidates.push(path.resolve(dir, '..', '..', 'bin', process.platform === 'win32' ? 'orca.exe' : 'orca'))
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      /* keep trying */
    }
  }
  return null
}

export function createDefaultOrcaCliRunner(options: {
  env?: Record<string, string | undefined>
  execPath?: string
  maxOutputBytes?: number
} = {}): OrcaCliRunner {
  const env = options.env ?? (process.env as Record<string, string | undefined>)
  const cliPath = resolveOrcaCliPath(env, options.execPath ?? process.execPath)
  const maxBytes = Math.max(64 * 1024, options.maxOutputBytes ?? 4 * 1024 * 1024)
  return async (args: string[], timeoutMs: number): Promise<OrcaCliRunResult> => {
    if (!cliPath) {
      return { ok: false, stdout: '', stderr: '', error: 'orca CLI not found beside runtime or via ORCA_CLI_COMMAND' }
    }
    return await new Promise<OrcaCliRunResult>((resolve) => {
      let settled = false
      let stdout = ''
      let stderr = ''
      let timedOut = false
      const finish = (result: OrcaCliRunResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      let child: ReturnType<typeof spawn>
      try {
        child = spawn(cliPath, args, {
          shell: false,
          windowsHide: true,
          env: { ...env },
          stdio: ['ignore', 'pipe', 'pipe']
        })
      } catch (error) {
        resolve({ ok: false, stdout: '', stderr: '', error: error instanceof Error ? error.message : String(error) })
        return
      }
      const append = (current: string, chunk: Buffer): string => {
        if (current.length >= maxBytes) return current
        return (current + chunk.toString('utf8')).slice(0, maxBytes)
      }
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = append(stdout, chunk)
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = append(stderr, chunk)
      })
      child.on('error', (error) => {
        finish({ ok: false, stdout, stderr, error: error.message })
      })
      child.on('close', (code) => {
        if (timedOut) {
          finish({ ok: false, stdout, stderr, error: `orca CLI timed out after ${timeoutMs}ms`, timedOut: true })
          return
        }
        if (code !== 0) {
          finish({
            ok: false,
            stdout,
            stderr,
            error: `orca CLI exited with code ${String(code)}`
          })
          return
        }
        finish({ ok: true, stdout, stderr })
      })
      const timer = setTimeout(() => {
        timedOut = true
        try {
          child.kill()
        } catch {
          /* already gone */
        }
        finish({ ok: false, stdout, stderr, error: `orca CLI timed out after ${timeoutMs}ms`, timedOut: true })
      }, Math.max(100, timeoutMs))
    })
  }
}

function parseJsonResult(stdout: string): { ok: boolean; result?: Record<string, unknown>; error?: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch (error) {
    return { ok: false, error: `invalid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'CLI result is not a JSON object' }
  }
  const root = parsed as Record<string, unknown>
  if (root.ok === false) {
    const error = root.error as { message?: unknown } | undefined
    return { ok: false, error: typeof error?.message === 'string' ? error.message : 'CLI reported an error' }
  }
  const result = root.result
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { ok: false, error: 'CLI result payload is missing' }
  }
  return { ok: true, result: result as Record<string, unknown> }
}

export function createOrcaCliProbe(options: OrcaCliProbeOptions = {}): OrcaCliProbe {
  const env = options.env ?? (process.env as Record<string, string | undefined>)
  const execPath = options.execPath ?? process.execPath
  const runner = options.runner ?? createDefaultOrcaCliRunner({ env, execPath })
  const timeoutMs = Math.max(500, Math.min(options.timeoutMs ?? 4000, 5000))
  const cacheTtlMs = Math.max(0, options.cacheTtlMs ?? 5000)
  const now = options.now ?? Date.now
  const cliAvailable = options.runner ? true : resolveOrcaCliPath(env, execPath) !== null
  const cache = new Map<string, { expiresAt: number; value: OrcaCliProbeResult<unknown> }>()

  const run = async <T>(
    cacheKey: string,
    args: string[],
    extract: (result: Record<string, unknown>) => T[] | null
  ): Promise<OrcaCliProbeResult<T>> => {
    if (!cliAvailable) {
      return { ok: false, items: [], error: 'orca CLI not available' }
    }
    const cached = cacheTtlMs > 0 ? cache.get(cacheKey) : undefined
    if (cached && cached.expiresAt > now()) {
      return cached.value as OrcaCliProbeResult<T>
    }
    let outcome: OrcaCliProbeResult<T>
    try {
      const raw = await runner(args, timeoutMs)
      if (!raw.ok && !raw.stdout.trim()) {
        outcome = { ok: false, items: [], error: raw.error || 'orca CLI failed' }
      } else {
        const parsed = parseJsonResult(raw.stdout)
        if (!parsed.ok || !parsed.result) {
          outcome = { ok: false, items: [], error: parsed.error || raw.error || 'orca CLI returned invalid JSON' }
        } else {
          const extracted = extract(parsed.result)
          outcome = extracted
            ? { ok: true, items: extracted }
            : { ok: false, items: [], error: 'orca CLI JSON shape validation failed' }
        }
      }
    } catch (error) {
      outcome = { ok: false, items: [], error: error instanceof Error ? error.message : String(error) }
    }
    if (cacheTtlMs > 0) cache.set(cacheKey, { expiresAt: now() + cacheTtlMs, value: outcome })
    return outcome
  }

  const envArgs = (selector?: string): string[] =>
    selector ? ['--environment', selector] : []

  return {
    available: () => cliAvailable,
    invalidate: () => cache.clear(),
    environments: () =>
      run('environments', ['environment', 'list', '--json'], (result) => {
        if (!Array.isArray(result.environments)) return null
        const items: OrcaEnvironmentRow[] = []
        for (const raw of result.environments) {
          if (!raw || typeof raw !== 'object') continue
          const entry = raw as Record<string, unknown>
          const id = clip(entry.id, 256)
          if (!id) continue
          items.push({ id, name: clip(entry.name, 256) || id })
        }
        return items
      }),
    worktreePs: (environmentSelector?: string) =>
      run(
        `worktrees:${environmentSelector ?? 'local'}`,
        ['worktree', 'ps', ...envArgs(environmentSelector), '--json'],
        (result) => {
          if (!Array.isArray(result.worktrees)) return null
          const items: OrcaWorktreeRow[] = []
          for (const raw of result.worktrees) {
            if (!raw || typeof raw !== 'object') continue
            const entry = raw as Record<string, unknown>
            const worktreeId = clip(entry.worktreeId, 2048)
            const wtPath = clip(entry.path, 2048)
            if (!worktreeId || !wtPath) continue
            const lineage = entry.workspaceLineage as Record<string, unknown> | null | undefined
            const botOwner = entry.botOwner as Record<string, unknown> | null | undefined
            const env = entry.environment as Record<string, unknown> | null | undefined
            const agentsRaw = Array.isArray(entry.agents) ? entry.agents : []
            const agents: OrcaWorktreeAgentRow[] = []
            for (const agentRaw of agentsRaw) {
              if (!agentRaw || typeof agentRaw !== 'object') continue
              const agent = agentRaw as Record<string, unknown>
              agents.push({
                orcaSessionId: optionalClip(agent.orcaSessionId, 256),
                state: optionalClip(agent.state, 64),
                updatedAt: finiteNumberOrNull(agent.updatedAt)
              })
            }
            items.push({
              worktreeId,
              path: wtPath,
              workspaceKind: optionalClip(entry.workspaceKind, 64),
              repo: optionalClip(entry.repo, 512),
              repoId: optionalClip(entry.repoId, 256),
              displayName: optionalClip(entry.displayName, 512),
              branch: optionalClip(entry.branch, 512),
              bot: optionalClip(entry.bot, 256),
              botHome: entry.botHome === true,
              botOwnerOriginChatId: botOwner
                ? optionalClip(botOwner.originChatSessionId, 256)
                : null,
              lineageParentKey: lineage ? optionalClip(lineage.parentWorkspaceKey, 2048) : null,
              lastActivityAt: finiteNumberOrNull(entry.lastActivityAt),
              hasAttachedPty: entry.hasAttachedPty === true,
              liveTerminalCount: finiteNumberOrNull(entry.liveTerminalCount) ?? 0,
              lastOutputAt: finiteNumberOrNull(entry.lastOutputAt),
              status: optionalClip(entry.status, 64),
              sidebarStatus: optionalClip(entry.sidebarStatus, 64),
              agents,
              environmentId: env ? optionalClip(env.id, 256) : null
            })
          }
          return items
        }
      ),
    botChats: (bot: string, environmentSelector?: string) =>
      run(
        `chats:${environmentSelector ?? 'local'}:${bot}`,
        ['bot', 'chats', '--bot', bot, ...envArgs(environmentSelector), '--json'],
        (result) => {
          if (!Array.isArray(result.chats)) return null
          const items: OrcaChatRow[] = []
          for (const raw of result.chats) {
            if (!raw || typeof raw !== 'object') continue
            const entry = raw as Record<string, unknown>
            const id = clip(entry.id, 256)
            if (!id) continue
            const lastTurn = entry.lastTurn as Record<string, unknown> | null | undefined
            items.push({
              id,
              title: clip(entry.title, 512),
              lastActivityAt: finiteNumberOrNull(entry.lastActivityAt),
              home: entry.home === true,
              closed: entry.closed === true,
              lastAsked: optionalClip(entry.lastAsked, 2048),
              lastTurnState: lastTurn ? optionalClip(lastTurn.state, 64) : null
            })
          }
          return items
        }
      ),
    botWorkList: (bot: string, environmentSelector?: string) =>
      run(
        `work:${environmentSelector ?? 'local'}:${bot}`,
        ['bot', 'work', 'list', '--bot', bot, ...envArgs(environmentSelector), '--json'],
        (result) => {
          if (!Array.isArray(result.items)) return null
          const items: OrcaWorkItemRow[] = []
          for (const raw of result.items) {
            if (!raw || typeof raw !== 'object') continue
            const entry = raw as Record<string, unknown>
            const source = entry.source as Record<string, unknown> | null | undefined
            items.push({
              id: optionalClip(entry.id, 256),
              title: optionalClip(entry.title, 512),
              state: optionalClip(entry.state, 64),
              workspace: optionalClip(entry.workspace, 512),
              sourceTitle: source ? optionalClip(source.title, 512) : null,
              startedAt: finiteNumberOrNull(entry.startedAt)
            })
          }
          return items
        }
      ),
    agentList: (environmentSelector?: string) =>
      run(
        `agents:${environmentSelector ?? 'local'}`,
        ['agent', 'list', ...envArgs(environmentSelector), '--json'],
        (result) => {
          if (!Array.isArray(result.agents)) return null
          const items: OrcaAgentRow[] = []
          for (const raw of result.agents) {
            if (!raw || typeof raw !== 'object') continue
            const entry = raw as Record<string, unknown>
            items.push({
              orcaSessionId: optionalClip(entry.orcaSessionId, 256),
              state: optionalClip(entry.state, 64),
              worktreeId: optionalClip(entry.worktreeId, 2048),
              workspace: optionalClip(entry.workspace, 512),
              repo: optionalClip(entry.repo, 512),
              title: optionalClip(entry.title, 512),
              updatedAt: finiteNumberOrNull(entry.updatedAt)
            })
          }
          return items
        }
      )
  }
}

/**
 * Opens the native Orca file diff tab through the official `orca file diff` CLI.
 * This is the one CLI adapter method that intentionally performs a UI action
 * (opening/focusing a native diff tab); it never writes repository metadata.
 */
export function createOrcaFileDiffInvoker(
  options: OrcaCliProbeOptions = {}
): OrcaFileDiffInvoker {
  const env = options.env ?? (process.env as Record<string, string | undefined>)
  const execPath = options.execPath ?? process.execPath
  const runner = options.runner ?? createDefaultOrcaCliRunner({ env, execPath })
  const cliAvailable = options.runner ? true : resolveOrcaCliPath(env, execPath) !== null
  const timeoutMs = Math.max(1000, Math.min(options.timeoutMs ?? 12000, 20000))

  return async (input: OrcaFileDiffRequest): Promise<OrcaFileDiffResult> => {
    if (!cliAvailable) {
      return { ok: false, error: 'orca CLI not available', unavailable: true }
    }
    const args = [
      'file',
      'diff',
      '--path',
      input.path,
      '--worktree',
      input.worktreeSelector,
      '--json'
    ]
    if (input.staged) args.push('--staged')
    if (input.focus) args.push('--focus')
    if (input.environmentSelector) args.push('--environment', input.environmentSelector)

    let raw: OrcaCliRunResult
    try {
      raw = await runner(args, timeoutMs)
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        unavailable: true
      }
    }

    let parsed: unknown
    try {
      parsed = raw.stdout.trim() ? JSON.parse(raw.stdout) : null
    } catch {
      parsed = null
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const root = parsed as Record<string, unknown>
      const result = root.result as Record<string, unknown> | undefined
      if (root.ok === true && result && result.opened === true) {
        return {
          ok: true,
          opened: true,
          ...(typeof result.worktree === 'string' ? { worktree: result.worktree } : {}),
          ...(typeof result.relativePath === 'string' ? { relativePath: result.relativePath } : {}),
          ...(typeof result.kind === 'string' ? { kind: result.kind } : {})
        }
      }
      const failure = root.error as { code?: unknown; message?: unknown } | undefined
      if (root.ok === false) {
        return {
          ok: false,
          error:
            (typeof failure?.message === 'string' && failure.message) ||
            raw.error ||
            raw.stderr.trim() ||
            'orca file diff failed',
          ...(typeof failure?.code === 'string' ? { code: failure.code } : {})
        }
      }
      if (root.ok === true) {
        return {
          ok: false,
          error: raw.error || raw.stderr.trim() || 'orca file diff did not open a tab',
          code: 'not_opened'
        }
      }
    }
    return {
      ok: false,
      error:
        raw.error ||
        raw.stderr.trim() ||
        'orca file diff returned invalid JSON',
      ...(raw.timedOut ? { code: 'timeout' } : {})
    }
  }
}
