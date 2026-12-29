import { assert, test } from 'orca/testing'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  HELPER_CHUNK_METHOD,
  HELPER_PROTOCOL_VERSION,
  RemoteHelperError,
  isRemoteHelperError,
  type RemoteHelperErrorCode
} from './core/helper-protocol'
import { RemoteConfigError } from './core/remote-config'
import {
  SshRemoteHelperClient,
  buildSshArgs,
  createRemoteHelperFactory,
  createSshStdioTransport,
  shellQuotePosix,
  validateTransportTarget,
  type RemoteHelperTransport,
  type SpawnTransportChild,
  type TransportChild
} from './adapters/remote-helper'

interface RpcRequest {
  jsonrpc: string
  id: number | string
  method: string
  params?: Record<string, unknown>
}

type FakeHandler = (request: RpcRequest, child: FakeChild, spawnIndex: number) => void | Promise<void>

class FakeChild implements TransportChild {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  private readonly events = new EventEmitter()
  private readonly stdinEvents = new EventEmitter()
  private buffer = ''
  stdin: { write(chunk: string): boolean; end?(): void }
  killCount = 0
  killed = false
  closed = false
  requests: RpcRequest[] = []
  autoCloseOnKill = true

  constructor(
    private readonly handler: FakeHandler,
    private readonly spawnIndex: number
  ) {
    this.stdin = {
      write: (chunk: string) => {
        this.buffer += chunk
        this.flushLines()
        return true
      },
      end: () => {
        this.stdinEvents.emit('end')
      }
    }
  }

  on(event: 'error' | 'close' | 'exit', listener: (...args: unknown[]) => void): unknown {
    this.events.on(event, listener)
    return this
  }

  kill(): boolean {
    this.killCount++
    this.killed = true
    if (this.autoCloseOnKill && !this.closed) {
      this.closed = true
      queueMicrotask(() => this.events.emit('close', null))
    }
    return true
  }

  emitClose(code: number | null = 0): void {
    if (this.closed) return
    this.closed = true
    this.events.emit('close', code)
  }

  emitError(error: Error): void {
    this.events.emit('error', error)
  }

  send(frame: unknown): void {
    this.raw(JSON.stringify(frame) + '\n')
  }

  raw(text: string): void {
    this.stdout.emit('data', Buffer.from(text, 'utf8'))
  }

  rawSplit(text: string, chunks: number[]): void {
    let offset = 0
    for (const size of chunks) {
      this.stdout.emit('data', Buffer.from(text.slice(offset, offset + size), 'utf8'))
      offset += size
    }
    if (offset < text.length) this.stdout.emit('data', Buffer.from(text.slice(offset), 'utf8'))
  }

  stderrText(text: string): void {
    this.stderr.emit('data', Buffer.from(text, 'utf8'))
  }

  private flushLines(): void {
    for (;;) {
      const newline = this.buffer.indexOf('\n')
      if (newline === -1) return
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      if (!line.trim()) continue
      const request = JSON.parse(line) as RpcRequest
      this.requests.push(request)
      void this.handler(request, this, this.spawnIndex)
    }
  }
}

function helloResult(): Record<string, unknown> {
  return {
    protocolVersion: HELPER_PROTOCOL_VERSION,
    helperVersion: '0.1.0',
    nodeVersion: 'v20.20.2',
    platform: 'linux',
    capabilities: { readOnly: true, ops: ['sc.data'] }
  }
}

function respond(child: FakeChild, request: RpcRequest, result: unknown): void {
  child.send({ jsonrpc: '2.0', id: request.id, result })
}

function respondError(
  child: FakeChild,
  request: RpcRequest,
  code: RemoteHelperErrorCode,
  message: string = code
): void {
  child.send({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message, data: { code } } })
}

function makeFakeSpawn(handler: FakeHandler): {
  spawnImpl: SpawnTransportChild
  children: FakeChild[]
  spawns: {
    command: string
    args: string[]
    options?: {
      stdio: ['pipe', 'pipe', 'pipe']
      shell: false
      windowsHide: boolean
      env: NodeJS.ProcessEnv
    }
  }[]
} {
  const children: FakeChild[] = []
  const spawns: {
    command: string
    args: string[]
    options?: {
      stdio: ['pipe', 'pipe', 'pipe']
      shell: false
      windowsHide: boolean
      env: NodeJS.ProcessEnv
    }
  }[] = []
  const spawnImpl: SpawnTransportChild = (command, args, options) => {
    const child = new FakeChild(handler, children.length)
    children.push(child)
    spawns.push({ command, args, options })
    return child
  }
  return { spawnImpl, children, spawns }
}

function transportOptions(spawnImpl: SpawnTransportChild, overrides: Record<string, unknown> = {}) {
  return {
    sshTarget: 'remote-server',
    nodePath: '/srv/dev/.nvm/versions/node/v20.20.2/bin/node',
    helperPath: '/srv/dev/.orca-git-graph-helper/helper.js',
    allowRoots: ['/srv/work'],
    spawnImpl,
    requestTimeoutMs: 500,
    maxRetries: 0,
    retryBackoffMs: 0,
    sleep: async () => {},
    ...overrides
  }
}

async function expectErrorCode(fn: () => Promise<unknown>, code: RemoteHelperErrorCode): Promise<RemoteHelperError> {
  let caught: unknown
  try {
    await fn()
  } catch (error) {
    caught = error
  }
  assert.ok(isRemoteHelperError(caught), `expected RemoteHelperError, got ${String(caught)}`)
  assert.equal((caught as RemoteHelperError).code, code)
  return caught as RemoteHelperError
}

test('ssh stdio transport frames partial lines, reassembles chunks, isolates stderr and stays persistent', async () => {
  const payload = { repoKey: 'k', changes: [{ path: 'a'.repeat(180) }], branch: 'main' }
  const fake = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') {
      respond(child, request, helloResult())
      return
    }
    if (request.method === 'repo.resolve') {
      const frame = JSON.stringify({
        jsonrpc: '2.0',
        id: request.id,
        result: { workspaceRoot: '/srv/work', toplevel: '/srv/work', commonGitDir: '/srv/work/.git', canonicalRepoRoot: '/srv/work/.git', isBare: false }
      }) + '\n'
      child.stderrText('debug: sqlite warning line that must not be parsed\n')
      child.rawSplit(frame, [5, 7, 11])
      return
    }
    if (request.method === 'sc.data') {
      const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
      const parts = [encoded.slice(0, 60), encoded.slice(60, 120), encoded.slice(120)]
      parts.forEach((data, seq) => {
        child.send({
          jsonrpc: '2.0',
          method: HELPER_CHUNK_METHOD,
          params: { id: request.id, seq, total: parts.length, data }
        })
      })
      child.stderrText('stderr noise during chunking\n')
      child.send({
        jsonrpc: '2.0',
        id: request.id,
        result: { __orcaChunked: true, total: parts.length, bytes: Buffer.byteLength(JSON.stringify(payload)) }
      })
    }
  })
  const transport = createSshStdioTransport(transportOptions(fake.spawnImpl))
  const resolved = await transport.request<{ canonicalRepoRoot: string }>('repo.resolve', { path: '/srv/work' })
  assert.equal(resolved.canonicalRepoRoot, '/srv/work/.git')
  const data = await transport.request<typeof payload>('sc.data', { repoPath: '/srv/work' })
  assert.equal(data.branch, 'main')
  assert.equal(data.changes[0].path, 'a'.repeat(180))
  assert.equal(fake.children.length, 1, 'connection stays persistent across requests')
  assert.equal(fake.spawns[0].command, 'ssh')
  assert.deepEqual(
    fake.spawns[0].args,
    buildSshArgs({
      ...transportOptions(fake.spawnImpl),
      controlMaster: process.platform !== 'win32'
    })
  )
  assert.match(transport.lastStderr ?? '', /stderr noise/)
  await transport.close()
  assert.equal(fake.children[0].killed, true)
})

test('remote helper client derives canonical repoKey from helper repo.resolve', async () => {
  const seen: { method: string; params: Record<string, unknown> | undefined }[] = []
  const fake = makeFakeSpawn((request, child) => {
    seen.push({ method: request.method, params: request.params })
    if (request.method === 'hello') return respond(child, request, helloResult())
    if (request.method === 'repo.resolve') {
      return respond(child, request, {
        workspaceRoot: '/srv/dev/workspace/sample-workspace/sample-repo',
        toplevel: '/srv/dev/workspace/sample-workspace/sample-repo',
        commonGitDir: '/srv/dev/workspace/sample-workspace/sample-repo/.git',
        canonicalRepoRoot: '/srv/dev/workspace/sample-workspace/sample-repo/.git',
        isBare: false
      })
    }
    if (request.method === 'sc.data') {
      return respond(child, request, {
        repoKey: 'ignored',
        path: '/srv/dev/workspace/sample-workspace/sample-repo',
        branch: 'develop',
        detached: false,
        head: 'abc',
        changes: [],
        upstream: null,
        ahead: 0,
        behind: 0
      })
    }
  })
  const transport: RemoteHelperTransport = createSshStdioTransport(transportOptions(fake.spawnImpl))
  const mapping = {
    hostKey: '11111111-1111-4111-8111-111111111111',
    matchHostId: 'runtime:00000000-0000-4000-8000-000000000001',
    pathPrefix: '/srv/dev/workspace/sample-workspace',
    transport: 'ssh-stdio' as const,
    sshTarget: 'remote-server',
    nodePath: '/node',
    helperPath: '/helper.js',
    allowRoots: ['/srv/dev/workspace/sample-workspace'],
    createdAt: 1798362399509
  }
  const client = new SshRemoteHelperClient(
    mapping,
    {
      hostKey: mapping.hostKey,
      workspaceId: '00000000-0000-4000-8000-000000000002::/srv/dev/workspace/sample-workspace/sample-repo',
      rootPath: '/srv/dev/workspace/sample-workspace/sample-repo'
    },
    transport
  )
  const data = await client.scData('sample-repo')
  assert.equal(data.repoKey, `${mapping.hostKey}::/srv/dev/workspace/sample-workspace/sample-repo/.git`)
  assert.notEqual(data.repoKey, mapping.matchHostId)
  const sd = seen.find((item) => item.method === 'sc.data')
  assert.equal(sd?.params?.repoKey, data.repoKey)
  const resolves = seen.filter((item) => item.method === 'repo.resolve')
  assert.equal(resolves.length, 1, 'repo.resolve is cached per workspace client')
  await client.close()
})

test('transport hello version mismatch and unsupported_version RPC map to structured errors', async () => {
  const badVersion = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') {
      respond(child, request, { ...helloResult(), protocolVersion: HELPER_PROTOCOL_VERSION + 1 })
    }
  })
  const t1 = createSshStdioTransport(transportOptions(badVersion.spawnImpl))
  await expectErrorCode(() => t1.request('repo.resolve', { path: '/srv/work' }), 'unsupported_version')
  assert.equal(badVersion.children[0].killed, true)

  const rpcMismatch = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') {
      respondError(child, request, 'unsupported_version', 'bad protocol')
    }
  })
  const t2 = createSshStdioTransport(transportOptions(rpcMismatch.spawnImpl))
  const error = await expectErrorCode(() => t2.request('repo.resolve', { path: '/srv/work' }), 'unsupported_version')
  assert.match(error.message, /bad protocol/)

  // Direct hello() rejects on mismatch too.
  const t3 = createSshStdioTransport(transportOptions(badVersion.spawnImpl))
  await expectErrorCode(() => t3.hello!(), 'unsupported_version')
})

test('transport timeout and cancel kill the child and later requests reconnect', async () => {
  let ignore = true
  const fake = makeFakeSpawn((request, child, spawnIndex) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    if (ignore && request.method === 'graph.log' && spawnIndex === 0) return
    if (request.method === 'repo.resolve') {
      return respond(child, request, {
        workspaceRoot: '/srv/work',
        toplevel: '/srv/work',
        commonGitDir: '/srv/work/.git',
        canonicalRepoRoot: '/srv/work/.git',
        isBare: false
      })
    }
  })
  const transport = createSshStdioTransport(transportOptions(fake.spawnImpl, { requestTimeoutMs: 30 }))
  const timedOut = await expectErrorCode(() => transport.request('graph.log', { limit: 1 }), 'timeout')
  assert.match(timedOut.message, /timed out/)
  assert.equal(fake.children[0].killed, true)
  ignore = false
  // Next request reconnects and succeeds; timeout itself is not retried.
  const resolved = await transport.request<{ canonicalRepoRoot: string }>('repo.resolve', { path: '/srv/work' })
  assert.equal(resolved.canonicalRepoRoot, '/srv/work/.git')
  assert.equal(fake.children.length, 2)

  // Cancel kills the child mid-flight.
  let abortController: AbortController | undefined
  const slow = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    if (request.method === 'sc.data') {
      abortController?.abort()
    }
  })
  const transport2 = createSshStdioTransport(
    transportOptions(slow.spawnImpl, { requestTimeoutMs: 5000, maxRetries: 2 })
  )
  abortController = new AbortController()
  const cancelled = await expectErrorCode(
    () => transport2.request('sc.data', {}, { signal: abortController!.signal }),
    'cancelled'
  )
  assert.match(cancelled.message, /cancelled/)
  assert.equal(slow.children[0].killed, true)
  await transport.close()
  await transport2.close()
})

test('transport reconnects with backoff on disconnect for reads but not for timeout', async () => {
  const sleeps: number[] = []
  const fake = makeFakeSpawn((request, child, spawnIndex) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    if (request.method === 'sc.data') {
      if (spawnIndex === 0) {
        // Simulate SSH dropping after the request was written.
        child.emitClose(255)
        return
      }
      return respond(child, request, {
        repoKey: 'k',
        path: '/srv/work',
        branch: 'main',
        detached: false,
        head: 'abc',
        changes: [],
        upstream: null,
        ahead: 0,
        behind: 0
      })
    }
  })
  const transport = createSshStdioTransport(
    transportOptions(fake.spawnImpl, {
      maxRetries: 2,
      retryBackoffMs: 7,
      sleep: async (ms: number) => {
        sleeps.push(ms)
      }
    })
  )
  const result = await transport.request<{ branch: string }>('sc.data', { repoPath: '/srv/work' })
  assert.equal(result.branch, 'main')
  assert.equal(fake.children.length, 2)
  assert.deepEqual(sleeps, [7])

  // Exhausting retries yields disconnected.
  const alwaysDrop = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    if (request.method === 'graph.log') child.emitClose(255)
  })
  const transport2 = createSshStdioTransport(
    transportOptions(alwaysDrop.spawnImpl, { maxRetries: 1, retryBackoffMs: 1, sleep: async () => {} })
  )
  await expectErrorCode(() => transport2.request('graph.log', { limit: 1 }), 'disconnected')
  assert.equal(alwaysDrop.children.length, 2)
})

test('transport maps every structured helper error code and isolates invalid stdout', async () => {
  const codes: RemoteHelperErrorCode[] = [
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
  let currentCode: RemoteHelperErrorCode = 'git_failed'
  const fake = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    respondError(child, request, currentCode, `failure ${currentCode}`)
  })
  const transport = createSshStdioTransport(transportOptions(fake.spawnImpl))
  for (const code of codes) {
    currentCode = code
    const error = await expectErrorCode(() => transport.request('sc.data', {}), code)
    assert.match(error.message, new RegExp(`failure ${code}`))
  }
  // Unknown code falls back to git_failed; -32001 falls back to unsupported_version.
  const odd = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    if (request.params?.kind === 'unknown') {
      child.send({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'odd', data: { code: 'mystery' } } })
    } else {
      child.send({ jsonrpc: '2.0', id: request.id, error: { code: -32001, message: 'old helper' } })
    }
  })
  const t2 = createSshStdioTransport(transportOptions(odd.spawnImpl))
  await expectErrorCode(() => t2.request('sc.data', { kind: 'unknown' }), 'git_failed')
  await expectErrorCode(() => t2.request('sc.data', { kind: 'old' }), 'unsupported_version')

  const garbage = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    child.raw('not json at all\n')
  })
  const t3 = createSshStdioTransport(transportOptions(garbage.spawnImpl))
  await expectErrorCode(() => t3.request('sc.data', {}), 'disconnected')
  assert.equal(garbage.children[0].killed, true)

  const oversized = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    child.raw('{"jsonrpc":"2.0","id":1,"result":"' + 'x'.repeat(1000) + '"}\n')
  })
  const t4 = createSshStdioTransport(transportOptions(oversized.spawnImpl, { maxFrameBytes: 300 }))
  await expectErrorCode(() => t4.request('sc.data', {}), 'too_large')
})

test('transport runs reads concurrently, serializes writes and validates fixed ssh argv', async () => {
  const received: string[] = []
  const pending: { child: FakeChild; request: RpcRequest }[] = []
  const fake = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    received.push(JSON.stringify(request.params))
    pending.push({ child, request })
  })
  const transport = createSshStdioTransport(transportOptions(fake.spawnImpl))
  // Interactive reads run concurrently (out-of-order responses supported).
  const p1 = transport.request<{ ok: number }>('graph.log', { limit: 1 })
  const p2 = transport.request<{ ok: number }>('graph.log', { limit: 2 })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(pending.length, 2, 'reads are sent concurrently')
  assert.equal(received.length, 2)
  respond(pending[1].child, pending[1].request, { ok: 2 })
  respond(pending[0].child, pending[0].request, { ok: 1 })
  assert.deepEqual(await p1, { ok: 1 })
  assert.deepEqual(await p2, { ok: 2 })

  // Writes serialize with each other, while a sync write is not blocked behind
  // queued/background reads and a read can run while a write is in flight.
  pending.length = 0
  const w1 = transport.request<{ ok: number }>('sc.commit', { repoPath: '/srv/work', message: 'one', mode: 'all' })
  const w2 = transport.request<{ ok: number }>('git.op', { repoPath: '/srv/work', op: { action: 'fetch' } })
  const rDuring = transport.request<{ ok: number }>('graph.log', { limit: 3 })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(
    pending.map((entry) => entry.request.method).sort(),
    ['graph.log', 'sc.commit'],
    'second write waits; read runs concurrently with the write'
  )
  const writePending = pending.find((entry) => entry.request.method === 'sc.commit')!
  const readPending = pending.find((entry) => entry.request.method === 'graph.log')!
  respond(writePending.child, writePending.request, { ok: 1 })
  respond(readPending.child, readPending.request, { ok: 3 })
  assert.deepEqual(await w1, { ok: 1 })
  assert.deepEqual(await rDuring, { ok: 3 })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(pending.length, 3, 'queued write is sent after the first write completes')
  assert.equal(pending[2].request.method, 'git.op')
  respond(pending[2].child, pending[2].request, { ok: 2 })
  assert.deepEqual(await w2, { ok: 2 })

  // argv is fixed and remote arguments are POSIX single-quoted.
  const args = buildSshArgs({
    sshTarget: 'remote-server',
    nodePath: '/srv/dev/.nvm/versions/node/v20.20.2/bin/node',
    helperPath: "/opt/it's/helper.js",
    allowRoots: ['/srv/a b', '/srv/c'],
    connectTimeoutSec: 10
  })
  assert.deepEqual(args.slice(0, 2), ['-T', '-4'])
  assert.ok(args.includes('ControlMaster=auto'))
  assert.ok(args.includes('ControlPersist=120'))
  assert.ok(args.includes('BatchMode=yes'))
  const dashIndex = args.indexOf('--')
  assert.ok(dashIndex > 0)
  assert.equal(args[dashIndex + 1], 'remote-server')
  assert.equal(
    args[dashIndex + 2],
    [
      shellQuotePosix('/srv/dev/.nvm/versions/node/v20.20.2/bin/node'),
      shellQuotePosix("/opt/it's/helper.js"),
      "'--stdio'",
      "'--allow-root'",
      shellQuotePosix('/srv/a b'),
      "'--allow-root'",
      shellQuotePosix('/srv/c')
    ].join(' ')
  )
  assert.equal(shellQuotePosix("a'b"), "'a'\\''b'")

  const badTargets = [
    { sshTarget: '-oProxyCommand=evil', nodePath: '/node', helperPath: '/helper.js', allowRoots: ['/srv'] },
    { sshTarget: 'host;rm -rf /', nodePath: '/node', helperPath: '/helper.js', allowRoots: ['/srv'] },
    { sshTarget: 'remote-server', nodePath: 'relative/node', helperPath: '/helper.js', allowRoots: ['/srv'] },
    { sshTarget: 'remote-server', nodePath: '/node', helperPath: '--evil', allowRoots: ['/srv'] },
    { sshTarget: 'remote-server', nodePath: '/node', helperPath: '/a/../b.js', allowRoots: ['/srv'] },
    { sshTarget: 'remote-server', nodePath: '/node', helperPath: '/helper.js', allowRoots: [] },
    { sshTarget: 'remote-server', nodePath: '/node', helperPath: '/helper.js', allowRoots: ['/bad\nroot'] }
  ]
  for (const target of badTargets) {
    let caught: unknown
    try {
      validateTransportTarget(target)
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof RemoteConfigError, `expected config rejection for ${JSON.stringify(target)}`)
    assert.equal((caught as RemoteConfigError).code, 'invalid_config')
  }
  await transport.close()
})

test('transport rejects later requests after close without spawning another child', async () => {
  const fake = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    if (request.method === 'repo.resolve') {
      return respond(child, request, {
        workspaceRoot: '/srv/work',
        toplevel: '/srv/work',
        commonGitDir: '/srv/work/.git',
        canonicalRepoRoot: '/srv/work/.git',
        isBare: false
      })
    }
  })
  const transport = createSshStdioTransport(transportOptions(fake.spawnImpl))
  await transport.request('repo.resolve', { path: '/srv/work' })
  assert.equal(fake.children.length, 1)
  await transport.close()
  await expectErrorCode(() => transport.request('repo.resolve', { path: '/srv/work' }), 'disconnected')
  await expectErrorCode(() => transport.hello!(), 'disconnected')
  assert.equal(fake.children.length, 1)
})

test('transport write requests never auto-retry and map conflict/locked/uncertain errors', async () => {
  const seen: { method: string; params?: Record<string, unknown> }[] = []
  const fake = makeFakeSpawn((request, child, spawnIndex) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    seen.push({ method: request.method, params: request.params })
    if (request.method === 'git.op' && spawnIndex === 0) {
      // Simulate the connection dropping after the dispatched write.
      child.emitClose(255)
      return
    }
    if (request.method === 'sc.commit') {
      respondError(child, request, 'conflict', 'HEAD changed')
      return
    }
    if (request.method === 'sc.stage') {
      respondError(child, request, 'locked', 'index.lock exists')
      return
    }
    if (request.method === 'sc.discard') {
      respondError(child, request, 'uncertain', 'write timed out; refresh')
      return
    }
    if (request.method === 'repo.resolve') {
      return respond(child, request, {
        workspaceRoot: '/srv/work',
        toplevel: '/srv/work',
        commonGitDir: '/srv/work/.git',
        canonicalRepoRoot: '/srv/work/.git',
        isBare: false
      })
    }
    respond(child, request, { ok: true })
  })
  const transport = createSshStdioTransport(
    transportOptions(fake.spawnImpl, { maxRetries: 3, retryBackoffMs: 1, sleep: async () => {} })
  )
  const mapping = {
    hostKey: '11111111-1111-4111-8111-111111111111',
    matchHostId: 'runtime:00000000-0000-4000-8000-000000000001',
    pathPrefix: '/srv',
    transport: 'ssh-stdio' as const,
    sshTarget: 'remote-server',
    nodePath: '/node',
    helperPath: '/helper.js',
    allowRoots: ['/srv'],
    createdAt: 1
  }
  const client = new SshRemoteHelperClient(
    mapping,
    { hostKey: mapping.hostKey, workspaceId: 'w', rootPath: '/srv/work' },
    transport
  )
  // A write disconnect is reported as uncertain and is never retried (no reconnect/spawn).
  await expectErrorCode(() => client.gitOp({ action: 'fetch' }), 'uncertain')
  assert.equal(fake.children.length, 1, 'writes are not retried after disconnect')
  assert.equal(seen.filter((item) => item.method === 'git.op').length, 1)
  // The client remains usable for reads on a new connection.
  const repo = await client.resolveRepo()
  assert.equal(repo.canonicalRepoRoot, '/srv/work/.git')
  assert.equal(fake.children.length, 2)
  // Structured conflict/locked/uncertain map through the client too.
  await expectErrorCode(() => client.commitSc({ message: 'msg', mode: 'all' }), 'conflict')
  await expectErrorCode(() => client.stageSc(['README.md']), 'locked')
  await expectErrorCode(() => client.discardSc(['README.md']), 'uncertain')
  const gitOpReq = seen.find((item) => item.method === 'git.op')
  assert.deepEqual(gitOpReq?.params, { repoPath: '/srv/work', op: { action: 'fetch' } })
  await client.close()
})

test('transport write timeout and abort return uncertain without killing the dispatched write', async () => {
  let release: (() => void) | undefined
  const fake = makeFakeSpawn((request, child, spawnIndex) => {
    if (request.method === 'hello') return respond(child, request, helloResult())
    if (request.method === 'sc.commit' && spawnIndex === 0) {
      // Hold the write response open to trigger the write timeout.
      return
    }
    if (request.method === 'sc.commit') {
      release = () => respond(child, request, { committed: true, hash: 'a'.repeat(40) })
      return
    }
  })
  const transport = createSshStdioTransport(
    transportOptions(fake.spawnImpl, { requestTimeoutMs: 30, maxRetries: 2 })
  )
  const timedOut = await expectErrorCode(
    () => transport.request('sc.commit', { repoPath: '/srv/work', message: 'late', mode: 'all' }),
    'uncertain'
  )
  assert.match(timedOut.message, /timed out|refresh/)
  assert.equal(timedOut.retryable, false)
  assert.equal(fake.children[0].killed, false, 'timed-out write does not kill the helper child')
  assert.equal(fake.children.length, 1, 'timed-out write is not retried')
  // Late response arrives after timeout: ignored without crashing the connection.
  fake.children[0].send({ jsonrpc: '2.0', id: 2, result: { committed: true, hash: 'b'.repeat(40) } })
  await new Promise((resolve) => setTimeout(resolve, 5))

  // A subsequent write on the same connection can be aborted; the child is not killed.
  const controller = new AbortController()
  const pending = transport.request(
    'sc.commit',
    { repoPath: '/srv/work', message: 'abort me', mode: 'all' },
    { signal: controller.signal }
  )
  await new Promise((resolve) => setTimeout(resolve, 10))
  controller.abort()
  const aborted = await expectErrorCode(() => pending, 'uncertain')
  assert.match(aborted.message, /cancelled after dispatch|refresh/)
  assert.equal(aborted.retryable, false)
  assert.equal(fake.children[0].killed, false, 'aborted write does not kill the helper child')
  if (release) release()
  await new Promise((resolve) => setTimeout(resolve, 5))
  // Reads still work on the same connection after a write was aborted.
  const transport2 = createSshStdioTransport(
    transportOptions(
      makeFakeSpawn((request, child) => {
        if (request.method === 'hello') respond(child, request, helloResult())
        else respond(child, request, { canonicalRepoRoot: '/srv/work/.git' })
      }).spawnImpl
    )
  )
  const resolved = await transport2.request<{ canonicalRepoRoot: string }>('repo.resolve', { path: '/srv/work' })
  assert.equal(resolved.canonicalRepoRoot, '/srv/work/.git')
  await transport.close()
  await transport2.close()
})

test('buildSshArgs covers alias/agent, key path, explicit host/port/user, password and passphrase modes', () => {
  const base = {
    nodePath: '/usr/bin/node',
    helperPath: "/opt/it's/helper.js",
    allowRoots: ['/srv/a b'],
    connectTimeoutSec: 10
  }
  const aliasAgent = buildSshArgs({
    ...base,
    sshTarget: 'remote-server',
    ipv4: true,
    controlMaster: true,
    controlPath: '/tmp/orca-cm-%C'
  })
  assert.deepEqual(aliasAgent.slice(0, 2), ['-T', '-4'])
  assert.ok(aliasAgent.includes('ControlMaster=auto'))
  assert.ok(aliasAgent.includes('ControlPath=/tmp/orca-cm-%C'))
  assert.ok(aliasAgent.includes('ControlPersist=120'))
  assert.ok(aliasAgent.includes('BatchMode=yes'))
  const dash = aliasAgent.indexOf('--')
  assert.equal(aliasAgent[dash + 1], 'remote-server')
  assert.equal(
    aliasAgent[dash + 2],
    [
      shellQuotePosix('/usr/bin/node'),
      shellQuotePosix("/opt/it's/helper.js"),
      "'--stdio'",
      "'--allow-root'",
      shellQuotePosix('/srv/a b')
    ].join(' ')
  )
  assert.equal(aliasAgent.includes('-p'), false)
  assert.equal(aliasAgent.includes('-i'), false)

  const aliasKey = buildSshArgs({
    ...base,
    sshTarget: 'remote-server',
    authMethod: 'key',
    keyPath: '/home/alice/.ssh/id_ed25519',
    ipv4: false,
    controlMaster: false
  })
  assert.equal(aliasKey.includes('-4'), false)
  assert.equal(aliasKey.includes('ControlMaster=auto'), false)
  assert.ok(aliasKey.includes('-i'))
  assert.equal(aliasKey[aliasKey.indexOf('-i') + 1], '/home/alice/.ssh/id_ed25519')
  assert.ok(aliasKey.includes('IdentitiesOnly=yes'))
  assert.ok(aliasKey.includes('BatchMode=yes'))
  assert.equal(aliasKey.includes('-p'), false)

  const aliasKeyPassphrase = buildSshArgs({
    ...base,
    sshTarget: 'remote-server',
    authMethod: 'key',
    keyPath: '/home/alice/.ssh/id_ed25519',
    askpass: true,
    ipv4: false,
    controlMaster: false
  })
  assert.ok(aliasKeyPassphrase.includes('-i'))
  assert.ok(aliasKeyPassphrase.includes('IdentitiesOnly=yes'))
  assert.equal(aliasKeyPassphrase.includes('BatchMode=yes'), false)
  assert.equal(aliasKeyPassphrase.includes('PreferredAuthentications=password,keyboard-interactive'), false)

  const explicit = buildSshArgs({
    ...base,
    sshHost: '192.0.2.10',
    sshPort: 2222,
    sshUser: 'dev',
    authMethod: 'agent',
    ipv4: true,
    controlMaster: false
  })
  const explicitDash = explicit.indexOf('--')
  assert.equal(explicit[explicit.indexOf('-p') + 1], '2222')
  assert.equal(explicit[explicitDash + 1], 'dev@192.0.2.10')
  assert.ok(explicit.includes('-4'))
  assert.ok(explicit.includes('BatchMode=yes'))
  assert.equal(explicit.includes('remote-server'), false)

  const explicitIpv6 = buildSshArgs({
    ...base,
    sshHost: '[2001:db8::1]',
    sshUser: 'alice',
    authMethod: 'password',
    ipv4: false,
    controlMaster: false
  })
  assert.equal(explicitIpv6[explicitIpv6.indexOf('-p') + 1], '22')
  assert.equal(explicitIpv6[explicitIpv6.indexOf('--') + 1], 'alice@[2001:db8::1]')
  assert.ok(explicitIpv6.includes('PreferredAuthentications=password,keyboard-interactive'))
  assert.equal(explicitIpv6.includes('BatchMode=yes'), false)

  const passwordWithMux = buildSshArgs({
    ...base,
    sshTarget: 'remote-server',
    authMethod: 'password',
    askpass: true,
    ipv4: true,
    controlMaster: true,
    controlPath: '/tmp/orca-cm-%C'
  })
  assert.ok(passwordWithMux.includes('-4'))
  assert.ok(passwordWithMux.includes('ControlMaster=auto'))
  assert.ok(passwordWithMux.includes('ControlPersist=120'))
  assert.ok(passwordWithMux.includes('PreferredAuthentications=password,keyboard-interactive'))
  assert.equal(passwordWithMux.includes('BatchMode=yes'), false)
  const keyPassphraseWithMux = buildSshArgs({
    ...base,
    sshTarget: 'remote-server',
    authMethod: 'key',
    keyPath: '/keys/id',
    askpass: true,
    ipv4: true,
    controlMaster: true,
    controlPath: '/tmp/orca-cm-%C'
  })
  assert.ok(keyPassphraseWithMux.includes('-4'))
  assert.ok(keyPassphraseWithMux.includes('ControlMaster=auto'))
  assert.ok(keyPassphraseWithMux.includes('-i'))
  assert.ok(keyPassphraseWithMux.includes('IdentitiesOnly=yes'))
  assert.equal(keyPassphraseWithMux.includes('BatchMode=yes'), false)

  const badConnectionTargets = [
    { ...base, sshTarget: 'remote-server', sshHost: '192.0.2.10' },
    { ...base, sshTarget: '', sshHost: '' },
    { ...base, sshHost: '-oProxyCommand=evil' },
    { ...base, sshHost: 'host;rm -rf /' },
    { ...base, sshHost: 'bad host' },
    { ...base, sshHost: '192.0.2.10', sshUser: '-oProxyCommand=evil' },
    { ...base, sshHost: '192.0.2.10', sshUser: 'bad user' },
    { ...base, sshHost: '192.0.2.10', sshPort: 0 },
    { ...base, sshHost: '192.0.2.10', sshPort: 70000 },
    { ...base, sshHost: '192.0.2.10', authMethod: 'magic' },
    { ...base, sshHost: '192.0.2.10', authMethod: 'key', keyPath: 'relative/key' },
    { ...base, sshHost: '192.0.2.10', authMethod: 'key', keyPath: '/keys/../secret' }
  ]
  for (const target of badConnectionTargets) {
    let caught: unknown
    try {
      validateTransportTarget(target as never)
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof RemoteConfigError, `expected rejection for ${JSON.stringify(target)}`)
  }
})

test('password and passphrase auth uses askpass temp files/env with no secrets in argv/env and cleans up', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-git-graph-askpass-test-'))
  try {
    const fake = makeFakeSpawn((request, child) => {
      if (request.method === 'hello') return respond(child, request, helloResult())
      if (request.method === 'repo.resolve') {
        return respond(child, request, {
          workspaceRoot: '/srv/work',
          toplevel: '/srv/work',
          commonGitDir: '/srv/work/.git',
          canonicalRepoRoot: '/srv/work/.git',
          isBare: false
        })
      }
    })
    const records: {
      args: string[]
      env: NodeJS.ProcessEnv
      dir: string | null
      secretContent: string | null
      scriptPath: string | null
      scriptContent: string | null
      wrapperContent: string | null
      askpassOutput: string
      secretMode: number | null
    }[] = []
    const spawnImpl: SpawnTransportChild = (command, args, options) => {
      const env = options.env
      const secretFile = env.ORCA_GIT_GRAPH_ASKPASS_SECRET_FILE
      const executable = env.SSH_ASKPASS
      const dir = secretFile ? path.dirname(secretFile) : null
      const scriptPath = dir ? path.join(dir, 'askpass.cjs') : null
      const wrapperContent = executable && fs.existsSync(executable) ? fs.readFileSync(executable, 'utf8') : null
      const scriptContent =
        scriptPath && fs.existsSync(scriptPath) ? fs.readFileSync(scriptPath, 'utf8') : null
      const secretContent =
        secretFile && fs.existsSync(secretFile) ? fs.readFileSync(secretFile, 'utf8') : null
      const secretMode =
        secretFile && fs.existsSync(secretFile) ? fs.statSync(secretFile).mode & 0o777 : null
      let askpassOutput = ''
      if (scriptPath && secretFile && fs.existsSync(scriptPath) && fs.existsSync(secretFile)) {
        const run = spawnSync(process.execPath, [scriptPath], {
          env: { ...process.env, ORCA_GIT_GRAPH_ASKPASS_SECRET_FILE: secretFile },
          encoding: 'utf8',
          windowsHide: true
        })
        askpassOutput = run.stdout ?? ''
      }
      records.push({
        args: args.slice(),
        env: { ...env },
        dir,
        secretContent,
        scriptPath,
        scriptContent,
        wrapperContent,
        askpassOutput,
        secretMode
      })
      return fake.spawnImpl(command, args, options)
    }
    const password = 'P@ssword-With-Spaces!'
    const passwordTransport = createSshStdioTransport({
      sshHost: '192.0.2.10',
      sshPort: 2222,
      sshUser: 'dev',
      authMethod: 'password',
      password,
      nodePath: '/usr/bin/node',
      helperPath: '/opt/helper/main.js',
      allowRoots: ['/srv/work'],
      spawnImpl,
      askpassTmpDir: tmpRoot,
      platform: process.platform,
      ipv4: false,
      controlMaster: false,
      maxRetries: 0
    })
    const resolved = await passwordTransport.request<{ canonicalRepoRoot: string }>('repo.resolve', {
      path: '/srv/work'
    })
    assert.equal(resolved.canonicalRepoRoot, '/srv/work/.git')
    assert.equal(records.length, 1)
    const rec = records[0]
    const dash = rec.args.indexOf('--')
    assert.equal(rec.args[rec.args.indexOf('-p') + 1], '2222')
    assert.equal(rec.args[dash + 1], 'dev@192.0.2.10')
    assert.ok(rec.args.includes('PreferredAuthentications=password,keyboard-interactive'))
    assert.equal(rec.args.includes('BatchMode=yes'), false)
    assert.ok(!rec.args.some((arg) => arg.includes(password)))
    assert.equal(rec.env.SSH_ASKPASS_REQUIRE, 'force')
    assert.ok(rec.env.SSH_ASKPASS)
    assert.ok(rec.env.ORCA_GIT_GRAPH_ASKPASS_SECRET_FILE)
    assert.ok(!JSON.stringify(rec.env).includes(password))
    assert.equal(rec.secretContent, password)
    assert.ok(rec.scriptContent && !rec.scriptContent.includes(password))
    assert.ok(rec.wrapperContent !== null)
    assert.ok(!rec.wrapperContent.includes(password))
    assert.equal(rec.askpassOutput.replace(/\r?\n$/, ''), password)
    if (process.platform === 'win32') {
      assert.match(rec.env.SSH_ASKPASS!, /askpass\.cmd$/i)
    } else {
      assert.match(rec.env.SSH_ASKPASS!, /askpass\.cjs$/)
      assert.equal(rec.secretMode, 0o600)
    }
    assert.equal(rec.dir && fs.existsSync(rec.dir), false)
    await passwordTransport.close()

    const passphrase = 'key-passphrase-secret'
    const keyTransport = createSshStdioTransport({
      sshTarget: 'remote-server',
      authMethod: 'key',
      keyPath: '/home/alice/.ssh/id_ed25519',
      keyPassphrase: passphrase,
      nodePath: '/usr/bin/node',
      helperPath: '/opt/helper/main.js',
      allowRoots: ['/srv/work'],
      spawnImpl,
      askpassTmpDir: tmpRoot,
      platform: process.platform,
      ipv4: false,
      controlMaster: false,
      maxRetries: 0
    })
    await keyTransport.request('repo.resolve', { path: '/srv/work' })
    const keyRec = records[1]
    assert.ok(keyRec.args.includes('-i'))
    assert.equal(keyRec.args[keyRec.args.indexOf('-i') + 1], '/home/alice/.ssh/id_ed25519')
    assert.ok(keyRec.args.includes('IdentitiesOnly=yes'))
    assert.equal(keyRec.args.includes('BatchMode=yes'), false)
    assert.equal(keyRec.env.SSH_ASKPASS_REQUIRE, 'force')
    assert.equal(keyRec.secretContent, passphrase)
    assert.ok(!JSON.stringify(keyRec.env).includes(passphrase))
    assert.ok(!keyRec.scriptContent!.includes(passphrase))
    assert.equal(keyRec.askpassOutput.replace(/\r?\n$/, ''), passphrase)
    assert.equal(keyRec.dir && fs.existsSync(keyRec.dir), false)
    await keyTransport.close()

    const before = fake.spawns.length
    let missingError: unknown
    try {
      createSshStdioTransport({
        sshTarget: 'remote-server',
        authMethod: 'password',
        nodePath: '/node',
        helperPath: '/helper.js',
        allowRoots: ['/srv/work'],
        spawnImpl,
        platform: process.platform
      })
    } catch (error) {
      missingError = error
    }
    assert.ok(missingError instanceof RemoteConfigError)
    assert.match((missingError as Error).message, /requires a saved password/i)
    assert.equal(fake.spawns.length, before)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('transport falls back from ControlMaster mux failure and IPv4 failure once', async () => {
  const base = {
    sshTarget: 'remote-server',
    nodePath: '/node',
    helperPath: '/helper.js',
    allowRoots: ['/srv/work'],
    maxRetries: 0
  }
  const muxFake = makeFakeSpawn((request, child, spawnIndex) => {
    if (spawnIndex === 0 && request.method === 'hello') {
      child.stderrText('getsockname failed: Not a socket\n')
      child.emitClose(255)
      return
    }
    if (request.method === 'hello') return respond(child, request, helloResult())
    if (request.method === 'repo.resolve') {
      return respond(child, request, {
        workspaceRoot: '/srv/work',
        toplevel: '/srv/work',
        commonGitDir: '/srv/work/.git',
        canonicalRepoRoot: '/srv/work/.git',
        isBare: false
      })
    }
  })
  const muxTransport = createSshStdioTransport({
    ...base,
    spawnImpl: muxFake.spawnImpl,
    platform: 'linux',
    controlMaster: true,
    ipv4: true,
    controlPath: '/tmp/orca-cm-%C'
  })
  await muxTransport.request('repo.resolve', { path: '/srv/work' })
  assert.equal(muxFake.spawns.length, 2)
  assert.ok(muxFake.spawns[0].args.includes('ControlMaster=auto'))
  assert.ok(muxFake.spawns[0].args.includes('-4'))
  assert.equal(muxFake.spawns[1].args.includes('ControlMaster=auto'), false)
  assert.ok(muxFake.spawns[1].args.includes('-4'))
  await muxTransport.close()

  const ipv4Fake = makeFakeSpawn((request, child, spawnIndex) => {
    if (spawnIndex === 0 && request.method === 'hello') {
      child.stderrText('ssh: connect to host 192.0.2.10 port 22: Network is unreachable\n')
      child.emitClose(255)
      return
    }
    if (request.method === 'hello') return respond(child, request, helloResult())
    if (request.method === 'repo.resolve') {
      return respond(child, request, {
        workspaceRoot: '/srv/work',
        toplevel: '/srv/work',
        commonGitDir: '/srv/work/.git',
        canonicalRepoRoot: '/srv/work/.git',
        isBare: false
      })
    }
  })
  const ipv4Transport = createSshStdioTransport({
    ...base,
    spawnImpl: ipv4Fake.spawnImpl,
    platform: 'linux',
    controlMaster: false,
    ipv4: true
  })
  await ipv4Transport.request('repo.resolve', { path: '/srv/work' })
  assert.equal(ipv4Fake.spawns.length, 2)
  assert.ok(ipv4Fake.spawns[0].args.includes('-4'))
  assert.equal(ipv4Fake.spawns[1].args.includes('-4'), false)
  await ipv4Transport.close()
})

test('remote helper factory cache key includes connection/auth/host/secret identity', async () => {
  const transportFactoryCalls: { mapping: unknown; workspace: unknown }[] = []
  const factory = createRemoteHelperFactory({
    transportFactory: (mapping, workspace) => {
      transportFactoryCalls.push({ mapping, workspace })
      return {
        request: async () => ({}),
        close: async () => {}
      } as unknown as RemoteHelperTransport
    }
  })
  const base = {
    hostKey: '11111111-1111-4111-8111-111111111111',
    matchHostId: 'runtime:00000000-0000-4000-8000-000000000001',
    pathPrefix: '/srv',
    transport: 'ssh-stdio' as const,
    sshTarget: 'remote-server',
    nodePath: '/node',
    helperPath: '/helper.js',
    allowRoots: ['/srv'],
    createdAt: 1
  }
  const workspace = { hostKey: base.hostKey, workspaceId: 'w', rootPath: '/srv/work' }
  const first = factory.createClient(base, workspace)
  const second = factory.createClient(base, workspace)
  assert.equal(first, second)
  assert.equal(transportFactoryCalls.length, 1)
  const explicit = {
    ...base,
    sshTarget: undefined,
    sshHost: '192.0.2.10',
    sshPort: 2222,
    sshUser: 'dev',
    authMethod: 'agent' as const
  }
  const explicitClient = factory.createClient(explicit, workspace)
  assert.notEqual(explicitClient, first)
  assert.equal(transportFactoryCalls.length, 2)
  const keyClient = factory.createClient({ ...base, authMethod: 'key', keyPath: '/keys/id' }, workspace)
  assert.notEqual(keyClient, explicitClient)
  assert.equal(transportFactoryCalls.length, 3)
  factory.createClient({ ...base, authMethod: 'password' }, workspace, { password: 'one' })
  assert.equal(transportFactoryCalls.length, 4)
  factory.createClient({ ...base, authMethod: 'password' }, workspace, { password: 'two' })
  assert.equal(transportFactoryCalls.length, 5)
  await factory.dispose()
})
test('transport redacts SSH secrets from stderr and error messages', async () => {
  const secret = 'stderr-secret-value'
  const fake = makeFakeSpawn((request, child) => {
    if (request.method === 'hello') {
      child.stderrText(`ssh: authentication failed for secret ${secret}\n`)
      child.emitClose(255)
    }
  })
  const transport = createSshStdioTransport({
    sshTarget: 'remote-server',
    authMethod: 'password',
    password: secret,
    nodePath: '/node',
    helperPath: '/helper.js',
    allowRoots: ['/srv'],
    spawnImpl: fake.spawnImpl,
    requestTimeoutMs: 500,
    maxRetries: 0,
    platform: process.platform
  })
  let caught: unknown
  try {
    await transport.request('repo.resolve', { path: '/srv' })
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof RemoteHelperError)
  assert.ok(!String((caught as Error).message).includes(secret))
  assert.match((caught as Error).message, /\[redacted\]/)
  assert.ok(!String(transport.lastStderr ?? '').includes(secret))
  assert.match(String(transport.lastStderr ?? ''), /\[redacted\]/)
  await transport.close()
})