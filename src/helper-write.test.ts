import { afterEach, assert, test } from 'orca/testing'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  HELPER_CHUNK_METHOD,
  HELPER_PROTOCOL_VERSION
} from './core/helper-protocol'
import { graphDocumentRelPath } from './core/metadata-core'
import { HelperServer } from './adapters/remote-helper/helper/server'

function repoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  for (const candidate of [here, path.resolve(here, '..'), process.cwd()]) {
    if (fs.existsSync(path.join(candidate, 'orca-plugin.json'))) return candidate
  }
  throw new Error('Cannot find repository root')
}

const ROOT = repoRoot()
const HELPER_MAIN = path.join(ROOT, 'dist', 'helper', 'adapters', 'remote-helper', 'helper', 'main.js')

function ensureHelperBuilt(): string {
  if (!fs.existsSync(HELPER_MAIN)) {
    const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
    const result = spawnSync(process.execPath, [tsc, '-p', path.join(ROOT, 'tsconfig.helper.json')], {
      cwd: ROOT,
      encoding: 'utf8',
      windowsHide: true
    })
    if (result.status !== 0) {
      throw new Error(`build:helper failed: ${result.stderr || result.stdout}`)
    }
  }
  if (!fs.existsSync(HELPER_MAIN)) throw new Error('helper build output missing: ' + HELPER_MAIN)
  return HELPER_MAIN
}

const tempDirs: string[] = []
const processes: HelperProc[] = []

afterEach(async () => {
  for (const proc of processes.splice(0)) {
    try {
      await proc.close()
    } catch {
      /* ignore */
    }
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      /* best effort */
    }
  }
})

function tmpDir(prefix = 'gitgraph-helper-write-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function gitOk(cwd: string, args: string[]): string {
  const result = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  }
  return result.stdout ?? ''
}

function writeFile(dir: string, rel: string, content: string | Buffer): void {
  const target = path.join(dir, ...rel.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
}

function initRepo(options: { withRemote?: boolean } = {}): { dir: string; first: string; remote?: string } {
  const dir = tmpDir()
  gitOk(dir, ['init', '-q', '-b', 'main'])
  gitOk(dir, ['config', 'user.name', 'Helper Write Test'])
  gitOk(dir, ['config', 'user.email', 'helper-write@example.com'])
  gitOk(dir, ['config', 'core.autocrlf', 'false'])
  writeFile(dir, 'README.md', 'initial readme\n')
  writeFile(dir, 'src/app.txt', 'line one\nline two\n')
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', 'initial commit'])
  const first = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  let remote: string | undefined
  if (options.withRemote) {
    remote = tmpDir('gitgraph-helper-remote-')
    gitOk(remote, ['init', '--bare', '-q'])
    gitOk(dir, ['remote', 'add', 'origin', remote])
    gitOk(dir, ['push', '-q', '-u', 'origin', 'main'])
  }
  return { dir, first, remote }
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error & { code?: string }) => void
  timer: ReturnType<typeof setTimeout>
  chunks: Map<number, string>
  chunkTotal?: number
}

class HelperProc {
  private readonly child: ChildProcessWithoutNullStreams
  private buffer = ''
  private stderr = ''
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private closed = false

  constructor(roots: string[]) {
    const main = ensureHelperBuilt()
    this.child = spawn(process.execPath, [main, '--stdio', '--allow-root', ...roots], {
      cwd: ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    })
    processes.push(this)
    this.child.stdout.on('data', (chunk: Buffer) => this.onData(chunk))
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderr += chunk.toString('utf8')
      if (this.stderr.length > 8192) this.stderr = this.stderr.slice(-8192)
    })
    this.child.on('error', (error) => this.failAll(`helper spawn error: ${error.message}`))
    this.child.on('close', (code) => {
      this.closed = true
      this.failAll(`helper closed (${String(code)}): ${this.stderr.slice(-512)}`)
    })
  }

  private failAll(message: string): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      const error = new Error(message) as Error & { code?: string }
      error.code = 'disconnected'
      pending.reject(error)
    }
    this.pending.clear()
  }

  private onData(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8')
    for (;;) {
      const nl = this.buffer.indexOf('\n')
      if (nl === -1) return
      const line = this.buffer.slice(0, nl).replace(/\r$/, '')
      this.buffer = this.buffer.slice(nl + 1)
      if (!line.trim()) continue
      this.onFrame(JSON.parse(line) as Record<string, unknown>)
    }
  }

  private onFrame(frame: Record<string, unknown>): void {
    if (frame.method === HELPER_CHUNK_METHOD) {
      const params = frame.params as { id: number; seq: number; total: number; data: string }
      const pending = this.pending.get(Number(params.id))
      if (!pending) return
      pending.chunkTotal = params.total
      pending.chunks.set(params.seq, params.data)
      return
    }
    const id = Number(frame.id)
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (frame.error) {
      const rpcError = frame.error as { message?: string; data?: { code?: string } }
      const error = new Error(rpcError.message || 'helper error') as Error & { code?: string }
      error.code = rpcError.data?.code
      pending.reject(error)
      return
    }
    const result = frame.result as Record<string, unknown> | undefined
    if (result && result.__orcaChunked === true) {
      const total = Number(result.total)
      let joined = ''
      for (let seq = 0; seq < total; seq++) {
        joined += pending.chunks.get(seq) ?? ''
      }
      pending.resolve(JSON.parse(Buffer.from(joined, 'base64').toString('utf8')))
      return
    }
    pending.resolve(result)
  }

  async call<T = unknown>(method: string, params: unknown = {}): Promise<T> {
    if (this.closed) throw new Error('helper process is closed')
    const id = this.nextId++
    const timeoutMs = 30000
    return await new Promise<T>((resolve, reject) => {
      const pending: Pending = {
        resolve: (value) => resolve(value as T),
        reject,
        timer: setTimeout(() => {
          if (!this.pending.has(id)) return
          this.pending.delete(id)
          const error = new Error(`helper ${method} timed out`) as Error & { code?: string }
          error.code = 'timeout'
          reject(error)
        }, timeoutMs),
        chunks: new Map()
      }
      this.pending.set(id, pending)
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  async hello(): Promise<void> {
    await this.call('hello', { protocolVersion: HELPER_PROTOCOL_VERSION, client: 'helper-write-test' })
  }

  async expectError(method: string, params: unknown, code: string): Promise<Error & { code?: string }> {
    let caught: unknown
    try {
      await this.call(method, params)
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof Error, `expected ${method} to fail`)
    assert.equal((caught as Error & { code?: string }).code, code, `${method} error code`)
    return caught as Error & { code?: string }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      this.child.stdin.end()
    } catch {
      /* ignore */
    }
    try {
      this.child.kill()
    } catch {
      /* ignore */
    }
  }
}

async function startHelper(roots: string[]): Promise<HelperProc> {
  const proc = new HelperProc(roots)
  await proc.hello()
  return proc
}

test('helper process write ops: stage, unstage, discard, commit, conflict checks and sc.data refresh', async () => {
  const { dir, first } = initRepo()
  const proc = await startHelper([dir])
  const repoPath = dir

  // Prepare tracked, staged, untracked, binary, Chinese and space-path changes.
  writeFile(dir, 'README.md', 'initial readme\nchanged\n')
  writeFile(dir, '中文 文件.txt', '你好\n')
  writeFile(dir, 'with space.txt', 'space content\n')
  writeFile(dir, 'staged.txt', 'staged content\n')
  writeFile(dir, 'binary.bin', Buffer.from([0, 1, 2, 0, 3, 4]))

  const before = await proc.call<{ changes: { path: string; index: string; worktree: string }[] }>('sc.data', {
    repoPath,
    repoKey: 'test::key'
  })
  const byPath = new Map(before.changes.map((change) => [change.path, change]))
  assert.equal(byPath.get('中文 文件.txt')?.index, '?')
  assert.equal(byPath.get('with space.txt')?.index, '?')
  assert.equal(byPath.get('README.md')?.worktree, 'M')

  const staged = await proc.call<{ ok: boolean }>('sc.stage', {
    repoPath,
    files: ['README.md', '中文 文件.txt', 'with space.txt', 'binary.bin']
  })
  assert.equal(staged.ok, true)
  const afterStage = await proc.call<{ changes: { path: string; index: string; worktree: string }[] }>('sc.data', {
    repoPath
  })
  const stagedMap = new Map(afterStage.changes.map((change) => [change.path, change]))
  assert.equal(stagedMap.get('中文 文件.txt')?.index, 'A')
  assert.equal(stagedMap.get('with space.txt')?.index, 'A')

  const unstage = await proc.call<{ ok: boolean }>('sc.unstage', {
    repoPath,
    files: ['中文 文件.txt', 'with space.txt']
  })
  assert.equal(unstage.ok, true)
  const afterUnstage = await proc.call<{ changes: { path: string; index: string }[] }>('sc.data', { repoPath })
  assert.equal(afterUnstage.changes.find((change) => change.path === '中文 文件.txt')?.index, '?')

  // Discard tracked, untracked and staged-new files, rejecting traversal.
  writeFile(dir, 'staged-only.txt', 'staged only\n')
  await proc.call('sc.stage', { repoPath, files: ['staged-only.txt'] })
  const discard = await proc.call<{ ok: boolean }>('sc.discard', {
    repoPath,
    files: ['README.md', 'with space.txt', 'staged-only.txt']
  })
  assert.equal(discard.ok, true)
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), 'initial readme\n')
  assert.equal(fs.existsSync(path.join(dir, 'with space.txt')), false)
  assert.equal(fs.existsSync(path.join(dir, 'staged-only.txt')), false)
  assert.ok(fs.existsSync(path.join(dir, '中文 文件.txt')))
  await proc.expectError('sc.discard', { repoPath, files: ['../outside.txt'] }, 'forbidden_path')
  await proc.expectError('sc.discard', { repoPath, files: ['/etc/passwd'] }, 'forbidden_path')
  await proc.expectError('sc.discard', { repoPath, files: ['--force'] }, 'forbidden_path')

  // Commit message validation and staged/all modes.
  const empty = await proc.call<{ committed: boolean; reason?: string }>('sc.commit', {
    repoPath,
    message: '   ',
    mode: 'all'
  })
  assert.equal(empty.committed, false)
  assert.match(empty.reason ?? '', /empty/i)
  await proc.expectError('sc.commit', { repoPath, message: 'x', mode: 'bogus' }, 'forbidden_path')
  const stagedCommit = await proc.call<{ committed: boolean; hash?: string }>('sc.commit', {
    repoPath,
    message: 'commit staged only',
    mode: 'staged'
  })
  assert.equal(stagedCommit.committed, true)
  const headAfterStaged = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  assert.equal(stagedCommit.hash, headAfterStaged)
  // Untracked files remain uncommitted after a staged-only commit.
  assert.ok(fs.existsSync(path.join(dir, '中文 文件.txt')))

  // expectedHead/statusDigest conflict guards return structured conflicts.
  const staleHead = await proc.expectError(
    'sc.commit',
    { repoPath, message: 'must fail', mode: 'all', expectedHead: first },
    'conflict'
  )
  assert.match(staleHead.message, /HEAD changed/)
  const digest = await proc.call<{ changes: { path: string; index: string }[] }>('sc.data', { repoPath })
  assert.ok(digest.changes.length > 0)
  await proc.expectError(
    'sc.commit',
    { repoPath, message: 'must fail', mode: 'all', statusDigest: '0000000000000000' },
    'conflict'
  )
  const allCommit = await proc.call<{ committed: boolean; hash?: string }>('sc.commit', {
    repoPath,
    message: 'commit all remaining',
    mode: 'all',
    expectedHead: headAfterStaged
  })
  assert.equal(allCommit.committed, true)
  assert.equal(gitOk(dir, ['status', '--porcelain=v1', '-uall']).trim(), '')
  assert.equal(fs.existsSync(path.join(dir, '.git', 'index.lock')), false)
  await proc.expectError('sc.commit', { repoPath, message: 123, mode: 'all' }, 'forbidden_path')
})

test('helper process git.op operations against a local bare remote, tags, stashes and conflicts', async () => {
  const { dir, first } = initRepo({ withRemote: true })
  const proc = await startHelper([dir])
  const repoPath = dir

  // Branch create/checkout/rename/reset/delete and sc.checkout wrapper.
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'create-branch', name: 'feature' } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('sc.checkout', { repoPath, ref: 'feature' })).ok,
    true
  )
  assert.equal(gitOk(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'feature')
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'rename-branch', oldName: 'feature', newName: 'feature2' } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('sc.checkout', { repoPath, ref: 'main' })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'reset-branch', branch: 'feature2', to: first } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'delete-branch', name: 'feature2', force: true } })).ok,
    true
  )

  // Tags: lightweight, annotated, push to bare remote, delete.
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'add-tag', name: 'v1.0', at: first } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'add-tag', name: 'v2.0', at: first, message: 'annotated release' } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'push-tag', name: 'v2.0', remote: 'origin' } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'delete-tag', name: 'v1.0' } })).ok,
    true
  )

  // Stash: create with untracked, branch, apply, pop, drop.
  writeFile(dir, 'README.md', 'stash change\n')
  writeFile(dir, 'untracked-stash.txt', 'stash untracked\n')
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'stash', message: 'helper stash', includeUntracked: true } })).ok,
    true
  )
  const stashes = await proc.call<{ stashes: { name: string }[] }>('stashes.list', { repoPath })
  assert.ok(stashes.stashes.some((stash) => stash.name === 'stash@{0}'))
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'stash-branch', ref: 'stash@{0}', name: 'from-stash' } })).ok,
    true
  )
  // `git stash branch` checks out the branch and drops the applied stash.
  assert.equal(gitOk(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'from-stash')
  assert.match(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), /stash change/)
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'reset-hard' } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'clean' } })).ok,
    true
  )
  assert.equal(fs.existsSync(path.join(dir, 'untracked-stash.txt')), false)
  writeFile(dir, 'README.md', 'stash 2\n')
  await proc.call('git.op', { repoPath, op: { action: 'stash', message: 'pop me' } })
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'stash-pop', ref: 'stash@{0}' } })).ok,
    true
  )
  assert.match(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), /stash 2/)
  await proc.call('git.op', { repoPath, op: { action: 'reset-hard' } })
  writeFile(dir, 'README.md', 'stash 3\n')
  await proc.call('git.op', { repoPath, op: { action: 'stash', message: 'drop me' } })
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'stash-drop', ref: 'stash@{0}' } })).ok,
    true
  )
  // Return to main after the stash branch detour.
  await proc.call('sc.checkout', { repoPath, ref: 'main' })

  // Commit ops: commit a branch, cherry-pick, revert, merge, rebase, checkout-commit, drop-commit.
  await proc.call('git.op', { repoPath, op: { action: 'create-branch', name: 'topic', checkout: true } })
  writeFile(dir, 'topic.txt', 'topic\n')
  await proc.call('sc.commit', { repoPath, message: 'topic commit', mode: 'all' })
  const topicHash = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  await proc.call('sc.checkout', { repoPath, ref: 'main' })
  writeFile(dir, 'main.txt', 'main\n')
  await proc.call('sc.commit', { repoPath, message: 'main commit', mode: 'all' })
  const mainHash = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'merge', ref: 'topic' } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'revert', hash: mainHash } })).ok,
    true
  )
  await proc.call('sc.checkout', { repoPath, ref: 'topic' })
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'cherry-pick', hash: mainHash } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'checkout-commit', hash: topicHash } })).ok,
    true
  )
  await proc.call('git.op', { repoPath, op: { action: 'checkout-branch', branch: 'main' } })
  // Rebase topic onto main and drop a commit created on a scratch branch.
  await proc.call('git.op', { repoPath, op: { action: 'create-branch', name: 'scratch', checkout: true } })
  writeFile(dir, 'scratch.txt', 'scratch\n')
  await proc.call('sc.commit', { repoPath, message: 'scratch commit', mode: 'all' })
  const scratchHash = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'drop-commit', hash: scratchHash } })).ok,
    true
  )
  await proc.call('sc.checkout', { repoPath, ref: 'main' })
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'rebase', ref: first } })).ok,
    true
  )

  // Fetch/pull/push/sync against the local bare remote.
  writeFile(dir, 'README.md', 'push me\n')
  await proc.call('sc.commit', { repoPath, message: 'push commit', mode: 'all' })
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'push', remote: 'origin', branch: 'main' } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'fetch', remote: 'origin', prune: true } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'pull', remote: 'origin', branch: 'main' } })).ok,
    true
  )
  assert.equal((await proc.call<{ ok: boolean }>('sc.sync', { repoPath })).ok, true)

  // Remotes add/set-url/rename/prune/remove.
  const otherBare = tmpDir('gitgraph-helper-remote2-')
  gitOk(otherBare, ['init', '--bare', '-q'])
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'add-remote', name: 'backup', url: otherBare } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'set-remote-url', name: 'backup', url: otherBare } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'rename-remote', oldName: 'backup', newName: 'backup2' } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'prune-remote', name: 'backup2' } })).ok,
    true
  )
  assert.equal(
    (await proc.call<{ ok: boolean }>('git.op', { repoPath, op: { action: 'remove-remote', name: 'backup2' } })).ok,
    true
  )

  // Merge conflict is surfaced as a structured conflict error, and a git lock as locked.
  await proc.call('git.op', { repoPath, op: { action: 'create-branch', name: 'conflict-a', checkout: true } })
  writeFile(dir, 'conflict.txt', 'a\n')
  await proc.call('sc.commit', { repoPath, message: 'a', mode: 'all' })
  await proc.call('sc.checkout', { repoPath, ref: 'main' })
  await proc.call('git.op', { repoPath, op: { action: 'create-branch', name: 'conflict-b', checkout: true } })
  writeFile(dir, 'conflict.txt', 'b\n')
  await proc.call('sc.commit', { repoPath, message: 'b', mode: 'all' })
  const mergeConflict = await proc.expectError(
    'git.op',
    { repoPath, op: { action: 'merge', ref: 'conflict-a' } },
    'conflict'
  )
  assert.match(mergeConflict.message, /CONFLICT|Automatic merge failed|conflict/i)
  gitOk(dir, ['merge', '--abort'])

  const lockPath = path.join(dir, '.git', 'index.lock')
  fs.writeFileSync(lockPath, 'locked')
  const locked = await proc.expectError('sc.stage', { repoPath, files: ['README.md'] }, 'locked')
  assert.match(locked.message, /index\.lock|Unable to create|lock/i)
  fs.rmSync(lockPath, { force: true })
  assert.equal((await proc.call<{ ok: boolean }>('sc.stage', { repoPath, files: ['README.md'] })).ok, true)
})

test('helper process metadata/exclude writes are allowlisted, atomic and support CAS etags', async () => {
  const { dir } = initRepo()
  const proc = await startHelper([dir])
  const repoPath = dir
  const outside = tmpDir('gitgraph-helper-outside-')

  // Graph metadata write on the remote workspace.
  const workspaceId = 'repo-id::/remote/workspace'
  const repoKey = 'host-key::/remote/workspace/.git'
  const graph = await proc.call<{
    relFile: string
    file: string
    etag: string
    payload: Record<string, unknown>
  }>('metadata.writeGraph', {
    repoPath,
    workspaceId,
    repoKey,
    repoName: 'sample-repo',
    hostId: 'runtime:test',
    path: dir,
    branch: 'main'
  })
  assert.equal(graph.relFile, graphDocumentRelPath(repoKey))
  assert.match(graph.relFile, /^\.orca-git-graph\/[A-Za-z0-9._-]+\.orcg$/)
  assert.equal(graph.payload.schema, 'orca-git-graph.graph')
  assert.equal(graph.payload.version, 2)
  assert.equal(graph.payload.namespace, 'local')
  assert.equal(graph.payload.kind, 'git-graph')
  assert.equal(graph.payload.repoKey, repoKey)
  assert.equal(graph.payload.workspaceId, workspaceId)
  assert.equal(graph.payload.hostId, 'runtime:test')
  assert.equal(graph.payload.branch, 'main')
  assert.equal(graph.payload.repoRoot, fs.realpathSync(dir))
  assert.equal(fs.existsSync(graph.file), true)
  const onDisk = JSON.parse(fs.readFileSync(graph.file, 'utf8')) as Record<string, unknown>
  assert.equal(onDisk.repoKey, repoKey)
  assert.match(graph.etag, /^sha256:[0-9a-f]{64}$/)

  // .git/info/exclude is updated idempotently through git rev-parse --git-path.
  const excludeText = fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8')
  assert.equal(excludeText.split(/\r?\n/).filter((line) => line.trim() === '/.orca-git-graph/').length, 1)
  assert.equal(fs.existsSync(path.join(dir, '.gitignore')), false)
  // Metadata directory is ignored in git status and leaves no temp files.
  const status = gitOk(dir, ['status', '--porcelain=v1', '-uall'])
  assert.equal(status.includes('.orca-git-graph'), false)
  const metadataEntries = fs.readdirSync(path.join(dir, '.orca-git-graph'))
  assert.equal(metadataEntries.some((name) => name.includes('.tmp-')), false)
  // Writing again keeps a single exclude rule and the same relFile.
  const graph2 = await proc.call<{ relFile: string; etag: string }>('metadata.writeGraph', {
    repoPath,
    workspaceId,
    repoKey,
    repoName: 'sample-repo',
    hostId: 'runtime:test',
    path: dir,
    branch: 'develop'
  })
  assert.equal(graph2.relFile, graph.relFile)
  const excludeAgain = fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8')
  assert.equal(excludeAgain.split(/\r?\n/).filter((line) => line.trim() === '/.orca-git-graph/').length, 1)
  const previewGraph = await proc.call<{
    relFile: string
    file: string
    payload: Record<string, unknown>
  }>('metadata.writeGraph', {
    repoPath,
    workspaceId,
    repoKey,
    repoName: 'sample-repo_preview',
    hostId: 'runtime:test',
    path: dir,
    branch: 'preview-branch',
    reuseTab: true
  })
  assert.equal(previewGraph.relFile, '.orca-git-graph/preview.orcg')
  assert.equal(previewGraph.file, path.join(fs.realpathSync(dir), '.orca-git-graph', 'preview.orcg'))
  assert.equal(previewGraph.payload.repoName, 'sample-repo_preview')
  assert.equal(previewGraph.payload.branch, 'preview-branch')
  assert.equal(typeof previewGraph.payload.updatedAt, 'number')
  assert.equal(fs.existsSync(graph.file), true, 'per-repo graph descriptor remains when preview path is used')

  // Diff metadata for binary/Chinese/space/untracked/staged paths.
  writeFile(dir, '中文 文件.txt', '你好\n')
  writeFile(dir, 'binary.bin', Buffer.from([0, 1, 2, 3]))
  writeFile(dir, 'staged.txt', 'staged\n')
  gitOk(dir, ['add', 'staged.txt'])
  const diffSpecs = [
    { file: '中文 文件.txt', staged: false },
    { file: 'binary.bin', staged: false },
    { file: 'staged.txt', staged: true },
    { file: 'src/app.txt', staged: false }
  ]
  for (const spec of diffSpecs) {
    const diff = await proc.call<{ relFile: string; file: string; payload: Record<string, unknown> }>(
      'metadata.writeDiff',
      {
        repoPath,
        workspaceId,
        repoKey,
        repoName: 'sample-repo',
        hostId: 'runtime:test',
        path: dir,
        file: spec.file,
        staged: spec.staged
      }
    )
    assert.equal(diff.relFile, '.orca-git-graph/diffs/preview.orcdiff')
    assert.equal(diff.payload.schema, 'orca-git-graph.diff')
    assert.equal(diff.payload.file, spec.file)
    assert.equal(diff.payload.staged, spec.staged)
    assert.equal(fs.existsSync(diff.file), true)
    const stat = await proc.call<{ exists: boolean; isFile: boolean }>('file.stat', {
      repoPath,
      file: diff.relFile
    })
    assert.equal(stat.exists, true)
    assert.equal(stat.isFile, true)
  }
  const uniqueDiff = await proc.call<{
    relFile: string
    file: string
    payload: Record<string, unknown>
  }>('metadata.writeDiff', {
    repoPath,
    workspaceId,
    repoKey,
    repoName: 'sample-repo',
    hostId: 'runtime:test',
    path: dir,
    file: 'staged.txt',
    staged: true,
    reuseTab: false
  })
  assert.notEqual(uniqueDiff.relFile, '.orca-git-graph/diffs/preview.orcdiff')
  assert.match(uniqueDiff.relFile, /^\.orca-git-graph\/diffs\/[A-Za-z0-9._-]+\.orcdiff$/)
  assert.equal(uniqueDiff.payload.file, 'staged.txt')
  assert.equal(uniqueDiff.payload.staged, true)
  assert.equal(fs.existsSync(uniqueDiff.file), true)
  // Diff documents remain ignored in git status.
  assert.equal(gitOk(dir, ['status', '--porcelain=v1', '-uall']).includes('.orca-git-graph'), false)

  // CAS etags: matching etag succeeds, stale/null etags conflict.
  const casOk = await proc.call<{ etag: string }>('metadata.writeGraph', {
    repoPath,
    workspaceId,
    repoKey,
    repoName: 'sample-repo',
    hostId: 'runtime:test',
    path: dir,
    branch: 'release',
    expectedEtag: graph2.etag
  })
  assert.notEqual(casOk.etag, graph2.etag)
  await proc.expectError(
    'metadata.writeGraph',
    {
      repoPath,
      workspaceId,
      repoKey,
      repoName: 'sample-repo',
      hostId: 'runtime:test',
      path: dir,
      branch: 'stale',
      expectedEtag: graph2.etag
    },
    'conflict'
  )
  await proc.expectError(
    'metadata.writeDiff',
    {
      repoPath,
      workspaceId,
      path: dir,
      file: 'staged.txt',
      staged: true,
      expectedEtag: null
    },
    'conflict'
  )
  const freshDiff = await proc.call<{ etag: string }>('metadata.writeDiff', {
    repoPath,
    workspaceId,
    path: dir,
    file: 'staged.txt',
    staged: true
  })
  const diffCasOk = await proc.call<{ etag: string }>('metadata.writeDiff', {
    repoPath,
    workspaceId,
    path: dir,
    file: 'staged.txt',
    staged: true,
    expectedEtag: freshDiff.etag
  })
  assert.match(diffCasOk.etag, /^sha256:[0-9a-f]{64}$/)

  // Allowlist/realpath checks: file traversal and symlinked metadata/outside files are rejected.
  await proc.expectError(
    'metadata.writeDiff',
    { repoPath, workspaceId, path: dir, file: '../outside.txt', staged: false },
    'forbidden_path'
  )
  await proc.expectError(
    'metadata.writeDiff',
    { repoPath, workspaceId, path: dir, file: '/etc/passwd', staged: false },
    'forbidden_path'
  )
  const outsideFile = path.join(outside, 'target.orcg')
  fs.writeFileSync(outsideFile, 'untouched\n')
  const graphFile = path.join(dir, ...graph2.relFile.split('/'))
  fs.rmSync(graphFile, { force: true })
  let graphLink = false
  try {
    fs.symlinkSync(outsideFile, graphFile, 'file')
    graphLink = true
  } catch {
    graphLink = false
  }
  if (graphLink) {
    await proc.expectError(
      'metadata.writeGraph',
      {
        repoPath,
        workspaceId,
        repoKey,
        repoName: 'sample-repo',
        hostId: 'runtime:test',
        path: dir,
        branch: 'main'
      },
      'forbidden_path'
    )
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'untouched\n')
  }
  fs.rmSync(graphFile, { force: true })
  // .orca-git-graph symlink escape rejection for a fresh repo.
  const escapeRepo = initRepo()
  let dirLink = false
  try {
    fs.symlinkSync(outside, path.join(escapeRepo.dir, '.orca-git-graph'), process.platform === 'win32' ? 'junction' : 'dir')
    dirLink = true
  } catch {
    dirLink = false
  }
  if (dirLink) {
    await proc.expectError(
      'metadata.writeGraph',
      {
        repoPath: escapeRepo.dir,
        workspaceId,
        repoKey: 'host-key::/other/.git',
        repoName: 'x',
        hostId: 'runtime:test',
        path: escapeRepo.dir,
        branch: 'main'
      },
      'forbidden_path'
    )
    assert.equal(fs.existsSync(path.join(outside, graphDocumentRelPath('host-key::/other/.git'))), false)
  }
})

test('helper metadataRoot writes preview descriptors in owning repo while payload keeps target repo metadata', async () => {
  const { dir: parent } = initRepo()
  const nested = path.join(parent, 'modules', 'sub')
  fs.mkdirSync(nested, { recursive: true })
  gitOk(nested, ['init', '-q', '-b', 'main'])
  gitOk(nested, ['config', 'user.name', 'Helper Write Test'])
  gitOk(nested, ['config', 'user.email', 'helper-write@example.com'])
  writeFile(nested, 'sub.txt', 'sub\n')
  gitOk(nested, ['add', '-A'])
  gitOk(nested, ['commit', '-q', '-m', 'sub'])
  const proc = await startHelper([parent])
  const parentReal = fs.realpathSync(parent)
  const nestedReal = fs.realpathSync(nested)
  const target = {
    repoPath: nested,
    workspaceId: 'nested-ws',
    repoKey: 'host::nested/.git',
    repoName: 'sub',
    hostId: 'runtime:test',
    path: nested
  }
  const graph = await proc.call<{
    relFile: string
    file: string
    payload: Record<string, unknown>
  }>('metadata.writeGraph', {
    ...target,
    branch: 'main',
    reuseTab: true,
    metadataRoot: parent
  })
  assert.equal(graph.relFile, '.orca-git-graph/preview.orcg')
  assert.equal(path.resolve(graph.file), path.join(parentReal, '.orca-git-graph', 'preview.orcg'))
  assert.equal(graph.payload.path, nested)
  assert.equal(graph.payload.repoRoot, nestedReal)
  assert.equal(graph.payload.workspaceId, 'nested-ws')
  assert.equal(graph.payload.repoName, 'sub')
  assert.equal(fs.existsSync(path.join(nested, '.orca-git-graph', 'preview.orcg')), false)

  const diff = await proc.call<{
    relFile: string
    file: string
    payload: Record<string, unknown>
  }>('metadata.writeDiff', {
    ...target,
    file: 'sub.txt',
    staged: false,
    reuseTab: true,
    metadataRoot: parent
  })
  assert.equal(diff.relFile, '.orca-git-graph/diffs/preview.orcdiff')
  assert.equal(
    path.resolve(diff.file),
    path.join(parentReal, '.orca-git-graph', 'diffs', 'preview.orcdiff')
  )
  assert.equal(diff.payload.path, nested)
  assert.equal(diff.payload.repoRoot, nestedReal)
  assert.equal(diff.payload.file, 'sub.txt')
  assert.match(fs.readFileSync(path.join(parent, '.git', 'info', 'exclude'), 'utf8'), /\.orca-git-graph/)

  const unique = await proc.call<{ relFile: string; file: string }>('metadata.writeDiff', {
    ...target,
    file: 'sub.txt',
    staged: false,
    reuseTab: false
  })
  assert.match(unique.relFile, /^\.orca-git-graph\/diffs\/[A-Za-z0-9._-]+\.orcdiff$/)
  assert.ok(path.resolve(unique.file).startsWith(nestedReal + path.sep))
})

test('helper process rejects option injection, traversal, allow-root escapes and symlink deletes', async () => {
  const { dir } = initRepo()
  const outside = tmpDir('gitgraph-helper-outside-')
  writeFile(outside, 'secret.txt', 'secret\n')
  const proc = await startHelper([dir])
  const repoPath = dir
  const statusBefore = gitOk(dir, ['status', '--porcelain=v1', '-uall'])
  const headBefore = gitOk(dir, ['rev-parse', 'HEAD']).trim()

  // allow-root confinement and prefix confusion.
  await proc.expectError('sc.data', { repoPath: outside }, 'forbidden_path')
  await proc.expectError('sc.commit', { repoPath: outside, message: 'x', mode: 'all' }, 'forbidden_path')
  await proc.expectError('metadata.writeGraph', {
    repoPath: outside,
    workspaceId: 'w',
    repoKey: 'k',
    repoName: 'n',
    hostId: 'h',
    path: outside,
    branch: 'main'
  }, 'forbidden_path')
  const twin = `${dir}-twin`
  fs.mkdirSync(twin, { recursive: true })
  tempDirs.push(twin)
  await proc.expectError('repo.resolve', { path: twin }, 'forbidden_path')
  await proc.expectError('sc.stage', { repoPath: `${dir}/../${path.basename(dir)}`, files: [] }, 'forbidden_path')

  // Path traversal / option injection in file lists.
  for (const file of ['../outside.txt', '/etc/passwd', '--force', '-p', 'a/../b', 'C:/Windows/win.ini']) {
    await proc.expectError('sc.stage', { repoPath, files: [file] }, 'forbidden_path')
    await proc.expectError('sc.unstage', { repoPath, files: [file] }, 'forbidden_path')
    await proc.expectError('sc.discard', { repoPath, files: [file] }, 'forbidden_path')
  }

  // Branch/tag/stash/ref option injection and suspicious names.
  const badRefs = ['--force', '-D', 'HEAD;rm', 'main..evil', 'a b', 'refs/heads/x@{0}', 'ref~1', 'ref:name']
  for (const ref of badRefs) {
    await proc.expectError('git.op', { repoPath, op: { action: 'create-branch', name: ref } }, 'forbidden_path')
    await proc.expectError('git.op', { repoPath, op: { action: 'checkout-branch', branch: ref } }, 'forbidden_path')
    await proc.expectError('git.op', { repoPath, op: { action: 'delete-branch', name: ref } }, 'forbidden_path')
    await proc.expectError('git.op', { repoPath, op: { action: 'merge', ref } }, 'forbidden_path')
    await proc.expectError('git.op', { repoPath, op: { action: 'add-tag', name: ref } }, 'forbidden_path')
    await proc.expectError('git.op', { repoPath, op: { action: 'stash-apply', ref } }, 'forbidden_path')
    await proc.expectError('sc.checkout', { repoPath, ref }, 'forbidden_path')
  }
  // Remote name/url injection and validation.
  for (const name of ['--upload-pack=evil', '-x', 'bad name', 'a..b', '']) {
    await proc.expectError('git.op', { repoPath, op: { action: 'add-remote', name, url: 'https://example.invalid/r.git' } }, 'forbidden_path')
    await proc.expectError('git.op', { repoPath, op: { action: 'remove-remote', name } }, 'forbidden_path')
  }
  for (const url of ['--upload-pack=evil', 'https://example.invalid/a b', 'https://example.invalid/a\nb']) {
    await proc.expectError('git.op', { repoPath, op: { action: 'add-remote', name: 'origin2', url } }, 'forbidden_path')
  }
  await proc.expectError('git.op', { repoPath, op: { action: 'nonsense' } }, 'forbidden_path')
  await proc.expectError('git.op', { repoPath, op: { action: 'stash', message: 'bad\u0000message' } }, 'forbidden_path')
  await proc.expectError('git.op', { repoPath, op: { action: 'fetch', prune: 'yes' } }, 'forbidden_path')

  // Unknown method and generic shell/exec are rejected.
  for (const method of ['exec', 'shell', 'run', 'git.exec']) {
    await proc.expectError(method, { command: 'echo hi' }, 'git_failed')
  }

  // Symlinked untracked file pointing outside is rejected by discard and leaves the target intact.
  let linkCreated = false
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'secret-link.txt'), 'file')
    linkCreated = true
  } catch {
    linkCreated = false
  }
  if (linkCreated) {
    await proc.expectError('sc.discard', { repoPath, files: ['secret-link.txt'] }, 'forbidden_path')
    assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'secret\n')
    assert.ok(fs.existsSync(path.join(dir, 'secret-link.txt')))
  }

  // Nothing mutated the repository.
  assert.equal(gitOk(dir, ['rev-parse', 'HEAD']).trim(), headBefore)
  assert.equal(gitOk(dir, ['status', '--porcelain=v1', '-uall']), statusBefore)
  assert.equal(fs.existsSync(path.join(dir, '.orca-git-graph')), false)
  assert.equal(fs.existsSync(path.join(dir, '.git', 'index.lock')), false)
})

test('helper server serializes concurrent writes per repo and metadata writes stay atomic', async () => {
  const { dir } = initRepo()
  const server = new HelperServer({ allowRoots: [dir] })
  await server.handleLine(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'hello',
      params: { protocolVersion: HELPER_PROTOCOL_VERSION }
    })
  )
  writeFile(dir, 'one.txt', 'one\n')
  writeFile(dir, 'two.txt', 'two\n')
  const [a, b] = await Promise.all([
    server.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'sc.stage',
        params: { repoPath: dir, files: ['one.txt'] }
      })
    ),
    server.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'sc.stage',
        params: { repoPath: dir, files: ['two.txt'] }
      })
    )
  ])
  const resultA = JSON.parse(a[a.length - 1]) as { result?: { ok?: boolean }; error?: unknown }
  const resultB = JSON.parse(b[b.length - 1]) as { result?: { ok?: boolean }; error?: unknown }
  assert.equal(resultA.result?.ok, true)
  assert.equal(resultB.result?.ok, true)
  assert.equal(fs.existsSync(path.join(dir, '.git', 'index.lock')), false)
  const status = gitOk(dir, ['status', '--porcelain=v1', '-uall'])
  assert.match(status, /A  one\.txt/)
  assert.match(status, /A  two\.txt/)

  // Exclude symlink escape is rejected without writing outside the allow-root.
  const outsideFile = path.join(tmpDir('gitgraph-helper-exclude-outside-'), 'exclude')
  fs.writeFileSync(outsideFile, 'untouched\n')
  const excludePath = path.join(dir, '.git', 'info', 'exclude')
  fs.rmSync(excludePath, { force: true })
  let linked = false
  try {
    fs.symlinkSync(outsideFile, excludePath, 'file')
    linked = true
  } catch {
    linked = false
  }
  if (linked) {
    const lines = await server.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'metadata.writeGraph',
        params: {
          repoPath: dir,
          workspaceId: 'w',
          repoKey: 'host::/repo/.git',
          repoName: 'repo',
          hostId: 'runtime:x',
          path: dir,
          branch: 'main'
        }
      })
    )
    const response = JSON.parse(lines[lines.length - 1]) as {
      error?: { data?: { code?: string } }
    }
    assert.equal(response.error?.data?.code, 'forbidden_path')
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'untouched\n')
  }
})

test('helper process commit file diffs: root/new/rename/delete/binary commits, untracked diff and commit metadata descriptor', async () => {
  const { dir, first } = initRepo()
  const proc = await startHelper([dir])
  const repoPath = dir
  writeFile(dir, 'README.md', 'initial readme\nchanged\n')
  writeFile(dir, 'src/new.txt', 'new file\n')
  writeFile(dir, 'src/delete-me.txt', 'to delete\n')
  writeFile(dir, 'src/old-name.txt', 'rename me\n')
  writeFile(dir, 'binary.bin', Buffer.from([0, 1, 2, 3, 0]))
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', 'second commit'])
  const second = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  gitOk(dir, ['mv', 'src/old-name.txt', 'src/renamed.txt'])
  gitOk(dir, ['rm', '-q', 'src/delete-me.txt'])
  gitOk(dir, ['commit', '-q', '-m', 'third commit'])
  const third = gitOk(dir, ['rev-parse', 'HEAD']).trim()

  const rootReadme = await proc.call<{
    path: string
    status: string
    oldText: string | null
    newText: string | null
    patch: string
  }>('diff.file', { repoPath, file: 'README.md', staged: false, base: null, commit: first })
  assert.equal(rootReadme.status, 'A')
  assert.equal(rootReadme.oldText, null)
  assert.equal(rootReadme.newText, 'initial readme\n')
  assert.match(rootReadme.patch, /\+initial readme/)

  const added = await proc.call<{ status: string; oldText: string | null; newText: string | null; patch: string }>(
    'diff.file',
    { repoPath, file: 'src/new.txt', staged: false, base: first, commit: second }
  )
  assert.equal(added.status, 'A')
  assert.equal(added.oldText, null)
  assert.equal(added.newText, 'new file\n')
  assert.match(added.patch, /\+new file/)

  const renamed = await proc.call<{
    status: string
    path: string
    oldPath?: string
    oldText: string | null
    newText: string | null
  }>('diff.file', { repoPath, file: 'src/renamed.txt', staged: false, base: second, commit: third })
  assert.equal(renamed.status, 'R')
  assert.equal(renamed.oldPath, 'src/old-name.txt')
  assert.equal(renamed.path, 'src/renamed.txt')
  assert.equal(renamed.oldText, 'rename me\n')
  assert.equal(renamed.newText, 'rename me\n')

  const deleted = await proc.call<{ status: string; oldText: string | null; newText: string | null }>(
    'diff.file',
    { repoPath, file: 'src/delete-me.txt', staged: false, base: second, commit: third }
  )
  assert.equal(deleted.status, 'D')
  assert.equal(deleted.oldText, 'to delete\n')
  assert.equal(deleted.newText, null)

  const binary = await proc.call<{ status: string; binary?: boolean; oldText: string | null; newText: string | null }>(
    'diff.file',
    { repoPath, file: 'binary.bin', staged: false, base: first, commit: second }
  )
  assert.equal(binary.status, 'A')
  assert.equal(binary.binary, true)
  assert.equal(binary.oldText, null)
  assert.equal(binary.newText, null)

  // Untracked working-tree diff uses the normal (no commit) descriptor.
  writeFile(dir, 'untracked.txt', 'fresh\n')
  const untracked = await proc.call<{ status: string; oldText: string | null; newText: string | null; patch: string }>(
    'diff.file',
    { repoPath, file: 'untracked.txt', staged: false }
  )
  assert.equal(untracked.status, 'U')
  assert.equal(untracked.oldText, null)
  assert.equal(untracked.newText, 'fresh\n')
  assert.match(untracked.patch, /\+fresh/)

  // Committed file detail exposes +/- stats and committer data through graph.commitDetail.
  const detail = await proc.call<{
    committer?: string
    files: Array<{ path: string; additions?: number; deletions?: number }>
  }>('graph.commitDetail', { repoPath, hash: second })
  assert.equal(detail.committer, 'Helper Write Test')
  const detailNew = detail.files.find((file) => file.path === 'src/new.txt')
  assert.ok(detailNew)
  assert.equal(detailNew.additions, 1)
  assert.equal(detailNew.deletions, 0)

  // commit metadata.writeDiff stores the base/commit descriptor in the stable ignored preview document.
  const commitDoc = await proc.call<{ relFile: string; payload: Record<string, unknown> }>('metadata.writeDiff', {
    repoPath,
    workspaceId: 'w1',
    repoKey: 'host::repo',
    repoName: 'repo',
    path: dir,
    file: 'README.md',
    staged: false,
    base: first,
    commit: second
  })
  assert.equal(commitDoc.payload.file, 'README.md')
  assert.equal(commitDoc.payload.base, first)
  assert.equal(commitDoc.payload.commit, second)
  assert.equal(commitDoc.relFile, '.orca-git-graph/diffs/preview.orcdiff')
  assert.equal(gitOk(dir, ['status', '--porcelain=v1', '-uall']).includes('.orca-git-graph'), false)
})
