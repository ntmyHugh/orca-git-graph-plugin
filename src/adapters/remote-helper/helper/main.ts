// Deployable helper entrypoint (Node >= 20, zero runtime dependencies).
// Usage: node main.js --stdio --allow-root <absolute path> [--allow-root ...]
// Protocol: NDJSON JSON-RPC 2.0 on stdin/stdout; diagnostics only on stderr.

import * as readline from 'node:readline'
import { HELPER_VERSION, isHelperWriteMethod } from '../../../core/helper-protocol'
import { HelperServer, type HelperServerOptions } from './server'

interface ParsedArgs {
  stdio: boolean
  allowRoots: string[]
  chunkBytes?: number
  networkTimeoutMs?: number
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { stdio: false, allowRoots: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--stdio') {
      parsed.stdio = true
    } else if (arg === '--allow-root') {
      const value = argv[++i]
      if (!value) throw new Error('--allow-root requires a path')
      parsed.allowRoots.push(value)
    } else if (arg === '--chunk-bytes') {
      const value = Number(argv[++i])
      if (!Number.isFinite(value) || value <= 0) throw new Error('--chunk-bytes requires a positive integer')
      parsed.chunkBytes = Math.floor(value)
    } else if (arg === '--network-timeout-ms') {
      const value = Number(argv[++i])
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error('--network-timeout-ms requires a positive integer')
      }
      parsed.networkTimeoutMs = Math.floor(value)
    } else if (arg === '--version') {
      process.stderr.write(`orca-git-graph-helper ${HELPER_VERSION}\n`)
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!parsed.stdio) throw new Error('--stdio is required')
  if (parsed.allowRoots.length === 0) throw new Error('at least one --allow-root is required')
  return parsed
}

async function run(): Promise<void> {
  let args: ParsedArgs
  try {
    args = parseCliArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`orca-git-graph-helper: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(2)
    return
  }
  let networkTimeoutMs = args.networkTimeoutMs
  if (networkTimeoutMs === undefined) {
    const raw = process.env.ORCA_GIT_GRAPH_NETWORK_TIMEOUT_MS
    if (typeof raw === 'string' && raw.trim()) {
      const value = Number(raw)
      if (Number.isFinite(value) && value > 0) networkTimeoutMs = Math.floor(value)
    }
  }
  const options: HelperServerOptions = {
    allowRoots: args.allowRoots,
    ...(args.chunkBytes !== undefined ? { chunkBytes: args.chunkBytes } : {}),
    ...(networkTimeoutMs !== undefined ? { networkTimeoutMs } : {})
  }
  let server: HelperServer
  try {
    server = new HelperServer(options)
  } catch (error) {
    process.stderr.write(`orca-git-graph-helper: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(2)
    return
  }
  process.stdout.on('error', () => {
    /* client went away (EPIPE): exit quietly */
    process.exit(0)
  })
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  const MAX_CONCURRENT_READS = 6
  const inFlight = new Set<Promise<void>>()
  let writeTail: Promise<void> = Promise.resolve()
  const readQueue: Array<() => void> = []
  let activeReads = 0
  let closing = false

  const execute = async (line: string): Promise<void> => {
    try {
      const responses = await server.handleLine(line)
      if (responses.length > 0) {
        // Write every frame of one response batch in a single stdout write so
        // concurrent responses cannot interleave chunk frames and final result.
        process.stdout.write(responses.join('\n') + '\n')
      }
    } catch (error) {
      // handleLine maps expected failures; this is only a last-resort guard.
      process.stderr.write(
        `orca-git-graph-helper: internal error: ${error instanceof Error ? error.message : String(error)}\n`
      )
    }
  }
  const track = (promise: Promise<void>): void => {
    inFlight.add(promise)
    void promise.finally(() => inFlight.delete(promise))
  }
  const scheduleRead = (line: string): void => {
    const run = (async () => {
      if (activeReads >= MAX_CONCURRENT_READS) {
        await new Promise<void>((resolve) => readQueue.push(resolve))
      }
      activeReads++
      try {
        await execute(line)
      } finally {
        activeReads--
        const next = readQueue.shift()
        if (next) next()
      }
    })()
    track(run)
  }
  const scheduleWrite = (line: string): void => {
    // Writes stay ordered (sync/commit/stage/...); reads and network ops can run
    // concurrently instead of blocking the entire helper request stream.
    writeTail = writeTail.then(
      () => execute(line),
      () => execute(line)
    )
    track(writeTail)
  }
  rl.on('line', (line) => {
    if (!line.trim()) return
    let method = ''
    try {
      const frame = JSON.parse(line) as { method?: unknown }
      if (frame && typeof frame.method === 'string') method = frame.method
    } catch {
      /* execute() maps malformed frames */
    }
    if (method && isHelperWriteMethod(method)) scheduleWrite(line)
    else scheduleRead(line)
  })
  const finish = () => {
    if (closing) return
    closing = true
    void Promise.allSettled([...inFlight]).finally(() => process.exit(0))
  }
  rl.on('close', finish)
  process.on('SIGINT', finish)
  process.on('SIGTERM', finish)
}

void run()
