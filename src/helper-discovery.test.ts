import { afterEach, assert, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { HELPER_PROTOCOL_VERSION, HELPER_VERSION } from './core/helper-protocol'
import { parsePorcelainV2 } from './core/status-v2'
import { HelperServer } from './adapters/remote-helper/helper/server'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      /* best effort */
    }
  }
})

function tmpDir(prefix = 'gitgraph-discover-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function gitOk(cwd: string, args: string[]): string {
  const result = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  }
  return result.stdout ?? ''
}

function writeFile(dir: string, rel: string, content: string): void {
  const target = path.join(dir, rel)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
}

function initRepo(dir: string, message = 'initial'): string {
  fs.mkdirSync(dir, { recursive: true })
  gitOk(dir, ['init', '-q', '-b', 'main'])
  gitOk(dir, ['config', 'user.name', 'Discovery Test'])
  gitOk(dir, ['config', 'user.email', 'discovery@example.com'])
  gitOk(dir, ['config', 'core.autocrlf', 'false'])
  writeFile(dir, 'README.md', `${message}\n`)
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', message])
  return gitOk(dir, ['rev-parse', 'HEAD']).trim()
}

async function rpc(server: HelperServer, method: string, params?: unknown): Promise<any> {
  const lines = await server.handleLine(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params ?? {} })
  )
  assert.ok(lines.length > 0, `${method} returned a response`)
  return JSON.parse(lines[0])
}

async function hello(server: HelperServer): Promise<void> {
  const response = await rpc(server, 'hello', { protocolVersion: HELPER_PROTOCOL_VERSION })
  assert.equal(response.error, undefined)
  assert.equal(response.result.protocolVersion, HELPER_PROTOCOL_VERSION)
}

function sha256(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

test('helper hello announces repo.discover/status.batch and helper 0.4.0 on protocol v2', async () => {
  const root = tmpDir()
  const server = new HelperServer({ allowRoots: [root] })
  const response = await rpc(server, 'hello', { protocolVersion: HELPER_PROTOCOL_VERSION })
  assert.equal(response.result.protocolVersion, 2)
  assert.equal(response.result.helperVersion, HELPER_VERSION)
  assert.equal(HELPER_VERSION, '0.4.0')
  const ops = response.result.capabilities.ops as string[]
  assert.ok(ops.includes('repo.discover'))
  assert.ok(ops.includes('status.batch'))
  assert.deepEqual(response.result.capabilities.writeOps.includes('repo.discover'), false)
})

test('repo.discover finds nested repos, linked worktrees and submodule working trees without writes', async () => {
  const root = tmpDir()
  const repoA = path.join(root, 'sample-workspace', 'ui', 'ui-manager')
  const headA = initRepo(repoA, 'base')
  // Linked worktree under a hidden `.phase*` directory (session worktree).
  const linked = path.join(root, 'sample-workspace', '.feature-branch', 'ui-manager')
  const linkedParent = path.dirname(linked)
  fs.mkdirSync(linkedParent, { recursive: true })
  gitOk(repoA, ['worktree', 'add', '-q', '-b', 'tmp/session', linked])
  // A nested independent repository (Chinese + space path).
  const nested = path.join(root, 'sample-workspace', 'ui', '维护 页面')
  initRepo(nested, 'nested')
  // Submodule working tree with a `.git` file pointing into .git/modules.
  const subSource = tmpDir('gitgraph-subsrc-')
  initRepo(subSource, 'sub')
  gitOk(repoA, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', subSource, 'modules/sub'])
  gitOk(repoA, ['commit', '-q', '-m', 'add submodule'])
  // Pruned dirs must not be scanned: node_modules and bot home style .orca.
  initRepo(path.join(root, 'sample-workspace', 'node_modules', 'vendored'), 'vendored')
  initRepo(path.join(root, 'sample-workspace', '.orca', 'bots', 'bot-home'), 'bot home')
  // Depth beyond maxDepth (4) is skipped.
  initRepo(path.join(root, 'sample-workspace', 'a', 'b', 'c', 'd', 'deep-repo'), 'deep')
  // Dirty + staged + untracked state with metadata dir ignored by status.batch.
  writeFile(repoA, 'README.md', 'base changed\n')
  writeFile(repoA, 'src/新 文件.txt', 'untracked\n')
  writeFile(repoA, '.orca-git-graph/ignored.orcg', '{}')
  gitOk(repoA, ['add', 'src/新 文件.txt'])
  writeFile(repoA, 'another.txt', 'more\n')
  gitOk(repoA, ['add', 'another.txt'])

  const server = new HelperServer({
    allowRoots: [root],
    discoveryCacheTtlMs: 5000,
    statusCacheTtlMs: 5000
  })
  await hello(server)

  const statusBefore = sha256(gitOk(repoA, ['status', '--porcelain=v1', '-z', '-uall']))
  const excludedBefore = sha256(gitOk(repoA, ['rev-parse', '--git-path', 'info/exclude']).trim())
  const discovered = await rpc(server, 'repo.discover', {
    roots: [path.join(root, 'sample-workspace')],
    maxDepth: 4,
    limit: 200
  })
  assert.equal(discovered.error, undefined)
  const repos = discovered.result.repos as Array<Record<string, any>>
  const byPath = new Map(repos.map((repo) => [path.resolve(repo.path).toLowerCase(), repo]))
  const keyA = path.resolve(repoA).toLowerCase()
  const keyLinked = path.resolve(linked).toLowerCase()
  const keyNested = path.resolve(nested).toLowerCase()
  const keySub = path.resolve(repoA, 'modules', 'sub').toLowerCase()
  assert.ok(byPath.has(keyA), 'main repo discovered')
  assert.ok(byPath.has(keyLinked), 'linked worktree discovered')
  assert.ok(byPath.has(keyNested), 'nested repo with Chinese/space path discovered')
  assert.ok(byPath.has(keySub), 'submodule working tree discovered')
  assert.equal(byPath.get(keyA)!.isLinkedWorktree, false)
  assert.equal(byPath.get(keyA)!.isSubmodule, false)
  assert.equal(byPath.get(keyLinked)!.isLinkedWorktree, true)
  assert.equal(byPath.get(keyLinked)!.isSubmodule, false)
  assert.equal(byPath.get(keySub)!.isSubmodule, true)
  // Linked worktree and main worktree share the canonical repository root.
  const norm = (value: string) => value.replace(/\\/g, '/').toLowerCase()
  assert.equal(
    norm(byPath.get(keyLinked)!.canonicalRepoRoot),
    norm(byPath.get(keyA)!.canonicalRepoRoot)
  )
  assert.ok(byPath.get(keyA)!.lastRefCommitAt > 0)
  assert.ok(byPath.get(keyA)!.lastCommitAt > 0)
  assert.equal(repos.some((repo) => /node_modules/i.test(repo.path)), false, 'node_modules pruned')
  assert.equal(repos.some((repo) => /[\\/]\.orca[\\/]/.test(repo.path)), false, '.orca pruned')
  assert.equal(repos.some((repo) => /deep-repo/.test(repo.path)), false, 'maxDepth enforced')
  // Second call is served from cache.
  const cached = await rpc(server, 'repo.discover', {
    roots: [path.join(root, 'sample-workspace')],
    maxDepth: 4,
    limit: 200
  })
  assert.equal(cached.result.durationMs, 0)
  // Fresh bypasses the cache and writes nothing to the repository.
  const fresh = await rpc(server, 'repo.discover', {
    roots: [path.join(root, 'sample-workspace')],
    maxDepth: 4,
    limit: 200,
    fresh: true
  })
  assert.ok(fresh.result.durationMs >= 0)

  const status = await rpc(server, 'status.batch', {
    roots: repos.map((repo) => repo.path),
    concurrency: 4,
    timeoutMs: 5000,
    untracked: 'all'
  })
  assert.equal(status.error, undefined)
  const statuses = status.result.results as Array<Record<string, any>>
  const statusA = statuses.find((entry) => path.resolve(entry.path).toLowerCase() === keyA)
  assert.ok(statusA)
  assert.equal(statusA.branch, 'main')
  assert.ok(typeof statusA.head === 'string' && statusA.head.length === 40)
  assert.equal(statusA.detached, false)
  assert.equal(statusA.unstaged, 1, 'README.md modified')
  assert.equal(statusA.staged, 2, 'src/新 文件.txt + another.txt staged')
  assert.equal(statusA.untracked, 0, 'only metadata untracked path was ignored')
  assert.equal(statusA.total, 3, 'three unique changed paths; .orca-git-graph ignored')
  const statusLinked = statuses.find((entry) => path.resolve(entry.path).toLowerCase() === keyLinked)
  assert.ok(statusLinked)
  assert.equal(statusLinked.branch, 'tmp/session')
  const statusBeforeAfter = sha256(gitOk(repoA, ['status', '--porcelain=v1', '-z', '-uall']))
  assert.equal(statusBeforeAfter, statusBefore, 'read-only status/discover leave git status unchanged')
  assert.equal(sha256(gitOk(repoA, ['rev-parse', '--git-path', 'info/exclude']).trim()), excludedBefore)
  assert.equal(fs.existsSync(path.join(repoA, '.git', 'index.lock')), false)
  // Cache reuse for status.batch.
  const statusAgain = await rpc(server, 'status.batch', {
    roots: [path.resolve(repoA)],
    untracked: 'all'
  })
  assert.equal(statusAgain.result.results[0].total, 3)
  void headA
})

test('repo.discover knownPaths, limit/truncated and allow-root containment', async () => {
  const root = tmpDir()
  const outside = tmpDir('gitgraph-outside-')
  initRepo(outside, 'outside')
  const r1 = path.join(root, 'one')
  initRepo(r1, 'one')
  const deep = path.join(root, 'x', 'y', 'z', 'w', 'known-worktree')
  initRepo(deep, 'deep')
  const server = new HelperServer({ allowRoots: [root], discoveryCacheTtlMs: 0 })
  await hello(server)

  // knownPaths includes a repo deeper than maxDepth; bot-home/outside paths are skipped.
  const discovered = await rpc(server, 'repo.discover', {
    roots: [root],
    maxDepth: 2,
    knownPaths: [deep, outside, path.join(root, 'missing'), path.join(root, 'node_modules')]
  })
  assert.equal(discovered.error, undefined)
  const paths = (discovered.result.repos as Array<{ path: string }>).map((repo) =>
    path.resolve(repo.path).toLowerCase()
  )
  assert.ok(paths.includes(path.resolve(deep).toLowerCase()), 'knownPaths merged')
  assert.equal(paths.includes(path.resolve(outside).toLowerCase()), false, 'outside knownPath ignored')
  assert.ok(paths.includes(path.resolve(r1).toLowerCase()))

  const limited = await rpc(server, 'repo.discover', { roots: [root], maxDepth: 4, limit: 1 })
  assert.equal(limited.result.repos.length, 1)
  assert.equal(limited.result.truncated, true)

  const forbidden = await rpc(server, 'repo.discover', { roots: [outside] })
  assert.ok(forbidden.error)
  assert.equal(forbidden.error.data.code, 'forbidden_path')
  const forbiddenStatus = await rpc(server, 'status.batch', { roots: [outside] })
  assert.ok(forbiddenStatus.error)
  assert.equal(forbiddenStatus.error.data.code, 'forbidden_path')
})

test('helper write operations invalidate discovery/status caches', async () => {
  const root = tmpDir()
  const repo = path.join(root, 'repo')
  initRepo(repo, 'base')
  writeFile(repo, 'dirty.txt', 'dirty\n')
  const server = new HelperServer({
    allowRoots: [root],
    discoveryCacheTtlMs: 5000,
    statusCacheTtlMs: 5000
  })
  await hello(server)
  const first = await rpc(server, 'status.batch', { roots: [repo], untracked: 'all' })
  assert.equal(first.result.results[0].total, 1)
  const cached = await rpc(server, 'status.batch', { roots: [repo], untracked: 'all' })
  assert.equal(cached.result.results[0].total, 1)
  const staged = await rpc(server, 'sc.stage', { repoPath: repo, files: ['dirty.txt'] })
  assert.equal(staged.error, undefined)
  assert.equal(staged.result.ok, true)
  // Cache was cleared by the write, so status was recomputed with 1 staged entry.
  const after = await rpc(server, 'status.batch', { roots: [repo], untracked: 'all' })
  assert.equal(after.result.results[0].staged, 1)
  assert.equal(after.result.results[0].untracked, 0)
  assert.equal(after.result.results[0].total, 1)
})

test('porcelain v2 parser counts staged/unstaged/untracked/conflicts and ignores metadata', () => {
  const raw = [
    '# branch.oid abcdef0123456789abcdef0123456789abcdef01',
    '# branch.head feature/x',
    '# branch.upstream origin/feature/x',
    '# branch.ab +2 -3',
    '1 M. N... 100644 100644 100644 aaa bbb src/tracked.ts',
    '1 MM N... 100644 100644 100644 aaa bbb src/both.ts',
    '2 R. N... 100644 100644 100644 aaa bbb R100 new/name.ts',
    'old/name.ts',
    'u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.ts',
    '? untracked file.txt',
    '? .orca-git-graph/session.orcg',
    '1 .M N... 100644 100644 100644 aaa bbb .orca-git-graph/diffs/x.orcdiff',
    ''
  ].join('\0')
  const status = parsePorcelainV2(raw)
  assert.equal(status.branch, 'feature/x')
  assert.equal(status.head, 'abcdef0123456789abcdef0123456789abcdef01')
  assert.equal(status.detached, false)
  assert.equal(status.upstream, 'origin/feature/x')
  assert.equal(status.ahead, 2)
  assert.equal(status.behind, 3)
  assert.equal(status.staged, 3, 'tracked + both + rename')
  assert.equal(status.unstaged, 1, 'both')
  assert.equal(status.untracked, 1, 'metadata untracked ignored')
  assert.equal(status.conflicted, 1)
  assert.equal(status.total, 5, 'tracked, both, rename, conflict, untracked file')
  const detached = parsePorcelainV2('# branch.oid (initial)\0# branch.head (detached)\0')
  assert.equal(detached.detached, true)
  assert.equal(detached.branch, null)
  assert.equal(detached.head, null)
})
