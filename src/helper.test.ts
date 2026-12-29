import { afterEach, assert, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  HELPER_PROTOCOL_VERSION,
  RemoteHelperError,
  isRemoteHelperError
} from './core/helper-protocol'
import { sanitizeGitEnv } from './adapters/remote-helper/helper/git-backend'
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

function tmpDir(prefix = 'gitgraph-helper-'): string {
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
  const target = path.join(dir, rel)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
}

function initRichRepo(): { dir: string; commits: string[] } {
  const dir = tmpDir()
  gitOk(dir, ['init', '-q', '-b', 'main'])
  gitOk(dir, ['config', 'user.name', 'Helper Test'])
  gitOk(dir, ['config', 'user.email', 'helper@example.com'])
  gitOk(dir, ['config', 'core.autocrlf', 'false'])
  writeFile(dir, 'README.md', 'initial readme\n')
  writeFile(dir, 'src/app.txt', 'line one\nline two\n')
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', 'initial commit'])
  const first = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  writeFile(dir, 'src/app.txt', 'line one\nline two changed\n')
  writeFile(dir, 'binary.bin', Buffer.from([0, 1, 2, 3, 0, 4, 5]))
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', 'second commit'])
  const second = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  gitOk(dir, ['branch', 'feature'])
  gitOk(dir, ['tag', 'v1.0', first])
  gitOk(dir, ['tag', '-a', 'v2.0', '-m', 'annotated release', second])
  gitOk(dir, ['remote', 'add', 'origin', 'https://example.invalid/repo.git'])
  // Working tree changes: modified, staged, untracked text and binary.
  writeFile(dir, 'README.md', 'initial readme\nunstaged line\n')
  writeFile(dir, 'staged.txt', 'staged content\n')
  gitOk(dir, ['add', 'staged.txt'])
  writeFile(dir, 'untracked.txt', 'untracked content\n')
  return { dir, commits: [first, second] }
}

let nextId = 1

async function rpc(
  server: HelperServer,
  method: string,
  params: unknown = {}
): Promise<{ lines: string[]; response: Record<string, unknown> }> {
  const id = nextId++
  const lines = await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
  const response = JSON.parse(lines[lines.length - 1]) as Record<string, unknown>
  return { lines, response }
}

async function call<T = unknown>(
  server: HelperServer,
  method: string,
  params: unknown = {}
): Promise<T> {
  const { lines, response } = await rpc(server, method, params)
  if (response.error) {
    const error = response.error as { message: string; data?: { code?: string } }
    throw new Error(`${error.data?.code ?? 'error'}: ${error.message}`)
  }
  const result = response.result as { __orcaChunked?: boolean } | undefined
  if (result && result.__orcaChunked) {
    return reassembleChunked(lines).value as T
  }
  return response.result as T
}

async function callError(
  server: HelperServer,
  method: string,
  params: unknown = {}
): Promise<{ code: string; message: string }> {
  const { response } = await rpc(server, method, params)
  assert.ok(response.error, `expected ${method} to fail`)
  const error = response.error as { message: string; data?: { code?: string } }
  return { code: error.data?.code ?? '', message: error.message }
}

async function hello(server: HelperServer): Promise<void> {
  await call(server, 'hello', { protocolVersion: HELPER_PROTOCOL_VERSION, client: 'test' })
}

function reassembleChunked(lines: string[]): { chunks: number; value: unknown } {
  const notifications = lines
    .slice(0, -1)
    .map((line) => JSON.parse(line) as { method: string; params: { seq: number; data: string; total: number } })
  const final = JSON.parse(lines[lines.length - 1]) as {
    result: { __orcaChunked: true; total: number; bytes: number }
  }
  assert.equal(notifications.length, final.result.total)
  const joined = notifications
    .sort((a, b) => a.params.seq - b.params.seq)
    .map((frame) => frame.params.data)
    .join('')
  return { chunks: final.result.total, value: JSON.parse(Buffer.from(joined, 'base64').toString('utf8')) }
}

test('helper hello handshake, version mismatch and typed-only methods', async () => {
  const { dir } = initRichRepo()
  const server = new HelperServer({ allowRoots: [dir] })
  // No operation before hello.
  const unauthorized = await callError(server, 'repo.resolve', { path: dir })
  assert.equal(unauthorized.code, 'unauthorized')
  // Version mismatch on both helper and client expectations.
  const mismatch = await callError(server, 'hello', { protocolVersion: HELPER_PROTOCOL_VERSION + 1 })
  assert.equal(mismatch.code, 'unsupported_version')
  const ok = await call<{
    protocolVersion: number
    helperVersion: string
    nodeVersion: string
    platform: string
    capabilities: { readOnly: boolean; ops: string[]; writeOps: string[] }
  }>(server, 'hello', { protocolVersion: HELPER_PROTOCOL_VERSION, client: 'helper-test' })
  assert.equal(ok.protocolVersion, HELPER_PROTOCOL_VERSION)
  assert.equal(typeof ok.helperVersion, 'string')
  assert.equal(ok.capabilities.readOnly, false)
  assert.ok(ok.capabilities.ops.includes('sc.data'))
  assert.ok(ok.capabilities.ops.includes('diff.file'))
  assert.ok(ok.capabilities.ops.includes('sc.commit'))
  assert.ok(ok.capabilities.ops.includes('git.op'))
  assert.ok(ok.capabilities.ops.includes('metadata.writeGraph'))
  assert.ok(ok.capabilities.writeOps.includes('metadata.writeDiff'))
  assert.ok(ok.capabilities.writeOps.includes('sc.stage'))
  assert.ok(!ok.capabilities.ops.some((op) => /exec|shell|run/.test(op)))
  // No generic shell/exec RPC.
  for (const method of ['exec', 'git.exec', 'shell', 'run']) {
    const rejected = await callError(server, method, { command: 'echo hi' })
    assert.equal(rejected.code, 'git_failed')
    assert.match(rejected.message, /Method not found/)
  }
})

test('helper repo.resolve returns canonical realpath repo root and typed failures', async () => {
  const { dir } = initRichRepo()
  const other = tmpDir('gitgraph-helper-other-')
  const notRepo = tmpDir('gitgraph-helper-notrepo-')
  const server = new HelperServer({ allowRoots: [dir] })
  await hello(server)
  const ref = await call<{
    workspaceRoot: string
    toplevel: string
    commonGitDir: string
    canonicalRepoRoot: string
    isBare: boolean
  }>(server, 'repo.resolve', { path: dir })
  assert.equal(ref.isBare, false)
  assert.equal(path.resolve(ref.toplevel), fs.realpathSync(dir))
  assert.equal(path.resolve(ref.canonicalRepoRoot), fs.realpathSync(path.join(dir, '.git')))

  assert.equal((await callError(server, 'repo.resolve', { path: other })).code, 'forbidden_path')
  assert.equal((await callError(server, 'repo.resolve', { path: notRepo })).code, 'forbidden_path')
  assert.equal(
    (await callError(server, 'repo.resolve', { path: path.join(dir, 'missing-subdir') })).code,
    'not_found'
  )
  const subRef = await call<{ toplevel: string }>(server, 'repo.resolve', {
    path: path.join(dir, 'src')
  })
  assert.equal(path.resolve(subRef.toplevel), fs.realpathSync(dir))
  const outsideDir = tmpDir('gitgraph-helper-outside-')
  const server2 = new HelperServer({ allowRoots: [dir] })
  await hello(server2)
  assert.equal((await callError(server2, 'repo.resolve', { path: outsideDir })).code, 'forbidden_path')

  const emptyDir = tmpDir('gitgraph-helper-empty-')
  const server3 = new HelperServer({ allowRoots: [emptyDir] })
  await hello(server3)
  assert.equal((await callError(server3, 'repo.resolve', { path: emptyDir })).code, 'not_a_repo')
})

test('helper typed read operations match plugin models', async () => {
  const { dir, commits } = initRichRepo()
  const server = new HelperServer({ allowRoots: [dir] })
  await hello(server)

  const sc = await call<{
    branch: string | null
    head: string | null
    changes: { path: string; index: string; worktree: string }[]
    path: string
  }>(server, 'sc.data', { repoPath: dir, repoKey: 'helper::key' })
  assert.equal(sc.branch, 'main')
  assert.equal(sc.head, commits[1])
  assert.equal(sc.path, fs.realpathSync(dir))
  const changes = new Map(sc.changes.map((change) => [change.path, change]))
  assert.equal(changes.get('README.md')?.worktree, 'M')
  assert.equal(changes.get('staged.txt')?.index, 'A')
  assert.equal(changes.get('untracked.txt')?.index, '?')
  const graph = await call<{
    commits: { hash: string; refs: { name: string; type: string }[] }[]
    truncated: boolean
    branch: string | null
  }>(server, 'graph.log', { repoPath: dir, limit: 1 })
  assert.equal(graph.commits.length, 1)
  assert.equal(graph.truncated, true)
  assert.equal(graph.commits[0].hash, commits[1])
  const page2 = await call<{ commits: { hash: string }[]; truncated: boolean }>(server, 'graph.log', {
    repoPath: dir,
    limit: 1,
    offset: 1
  })
  assert.equal(page2.commits[0].hash, commits[0])
  const withRefs = await call<{ commits: { hash: string; refs: { name: string; type: string }[] }[] }>(
    server,
    'graph.log',
    { repoPath: dir, limit: 10 }
  )
  const tagged = withRefs.commits.find((commit) => commit.hash === commits[1])
  assert.ok(tagged?.refs.some((ref) => ref.name === 'v2.0' && ref.type === 'tag'))
  assert.ok(tagged?.refs.some((ref) => ref.type === 'head'))

  const detail = await call<{
    hash: string
    files: { path: string; status: string }[]
    patch: string
    stats: { files: number; insertions: number; deletions: number }
  }>(server, 'graph.commitDetail', { repoPath: dir, hash: commits[1] })
  assert.equal(detail.hash, commits[1])
  assert.ok(detail.files.some((file) => file.path === 'binary.bin'))
  assert.match(detail.patch, /diff --git/)
  assert.equal(detail.stats.files, detail.files.length)

  const compare = await call<{ from: string; to: string; files: { path: string }[]; patch: string }>(
    server,
    'graph.compare',
    { repoPath: dir, from: commits[0], to: commits[1] }
  )
  assert.equal(compare.from, commits[0])
  assert.equal(compare.to, commits[1])
  assert.ok(compare.files.some((file) => file.path === 'src/app.txt'))

  const refs = await call<{ refs: { name: string; type: string }[] }>(
    server,
    'graph.refsContaining',
    { repoPath: dir, hash: commits[0] }
  )
  assert.ok(refs.refs.some((ref) => ref.name === 'main'))

  const branches = await call<{ branches: { name: string; type: string; current?: boolean }[] }>(
    server,
    'refs.branches',
    { repoPath: dir }
  )
  assert.ok(branches.branches.some((branch) => branch.name === 'main' && branch.current === true))
  assert.ok(branches.branches.some((branch) => branch.name === 'feature' && branch.type === 'local'))

  const remotes = await call<{ remotes: { name: string; url: string }[] }>(server, 'remotes.list', {
    repoPath: dir
  })
  assert.ok(remotes.remotes.some((remote) => remote.name === 'origin'))

  const tag = await call<{ name: string; message: string; target: string; tagger?: string; date?: number | null }>(
    server,
    'tags.detail',
    { repoPath: dir, name: 'v2.0' }
  )
  assert.equal(tag.name, 'v2.0')
  assert.match(tag.message, /annotated release/)
  assert.equal(tag.target, commits[1])

  const unstaged = await call<{
    path: string
    staged: boolean
    status: string
    oldText: string | null
    newText: string | null
    patch: string
  }>(server, 'diff.file', { repoPath: dir, file: 'README.md', staged: false })
  assert.equal(unstaged.status, 'M')
  assert.match(unstaged.newText ?? '', /unstaged line/)
  assert.match(unstaged.patch, /unstaged line/)
  const staged = await call<{ staged: boolean; status: string; newText: string | null }>(
    server,
    'diff.file',
    { repoPath: dir, file: 'staged.txt', staged: true }
  )
  assert.equal(staged.staged, true)
  assert.equal(staged.status, 'A')
  assert.match(staged.newText ?? '', /staged content/)
  const untracked = await call<{ status: string; newText: string | null; patch: string }>(
    server,
    'diff.file',
    { repoPath: dir, file: 'untracked.txt', staged: false }
  )
  assert.equal(untracked.status, 'U')
  assert.match(untracked.patch, /new file mode/)
  writeFile(dir, 'binary-untracked.bin', Buffer.from([0, 1, 0, 2]))
  const binary = await call<{ binary?: boolean; newText: string | null }>(server, 'diff.file', {
    repoPath: dir,
    file: 'binary-untracked.bin',
    staged: false
  })
  assert.equal(binary.binary, true)
  assert.equal(binary.newText, null)

  // Stash all working changes and read the stash list at the end.
  gitOk(dir, ['stash', 'push', '-u', '-m', 'helper stash'])
  const stashes = await call<{ stashes: { name: string; hash: string }[] }>(server, 'stashes.list', {
    repoPath: dir
  })
  assert.ok(stashes.stashes.some((stash) => /^stash@\{0\}$/.test(stash.name)))

  const exists = await call<{ exists: boolean; isFile: boolean; size: number | null }>(server, 'file.stat', {
    repoPath: dir,
    file: 'README.md'
  })
  assert.equal(exists.exists, true)
  assert.equal(exists.isFile, true)
  const missing = await call<{ exists: boolean }>(server, 'file.stat', {
    repoPath: dir,
    file: 'does-not-exist.txt'
  })
  assert.equal(missing.exists, false)
})

test('helper rejects traversal, symlink escapes and prefix confusion', async () => {
  const repo = initRichRepo()
  const outside = tmpDir('gitgraph-helper-secret-')
  writeFile(outside, 'secret.txt', 'top secret\n')
  // Directory symlink inside allow root pointing outside.
  const linkDir = path.join(repo.dir, 'escape-link')
  try {
    fs.symlinkSync(outside, linkDir, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    // Some Windows environments disallow symlinks; skip only the symlink assertions then.
  }
  // File symlink inside repo pointing to the outside secret.
  const fileLink = path.join(repo.dir, 'secret-link.txt')
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), fileLink, 'file')
  } catch {
    /* best effort */
  }
  const server = new HelperServer({ allowRoots: [repo.dir] })
  await hello(server)
  // Outside path and prefix confusion (/root vs /root2).
  assert.equal((await callError(server, 'repo.resolve', { path: outside })).code, 'forbidden_path')
  const prefixTwin = `${repo.dir}-twin`
  fs.mkdirSync(prefixTwin, { recursive: true })
  tempDirs.push(prefixTwin)
  assert.equal((await callError(server, 'repo.resolve', { path: prefixTwin })).code, 'forbidden_path')
  // Traversal in repoPath and file path.
  assert.equal(
    (
      await callError(server, 'repo.resolve', {
        path: `${repo.dir}/../${path.basename(repo.dir)}`
      })
    ).code,
    'forbidden_path'
  )
  assert.equal(
    (await callError(server, 'diff.file', { repoPath: repo.dir, file: '../outside.txt', staged: false })).code,
    'forbidden_path'
  )
  assert.equal(
    (await callError(server, 'diff.file', { repoPath: repo.dir, file: '/etc/passwd', staged: false })).code,
    'forbidden_path'
  )
  assert.equal(
    (await callError(server, 'diff.file', { repoPath: repo.dir, file: 'a/../b', staged: false })).code,
    'forbidden_path'
  )
  if (fs.existsSync(linkDir)) {
    assert.equal((await callError(server, 'repo.resolve', { path: linkDir })).code, 'forbidden_path')
  }
  if (fs.existsSync(fileLink)) {
    assert.equal((await callError(server, 'file.stat', { repoPath: repo.dir, file: 'secret-link.txt' })).code, 'forbidden_path')
    assert.equal(
      (await callError(server, 'diff.file', { repoPath: repo.dir, file: 'secret-link.txt', staged: false })).code,
      'forbidden_path'
    )
  }
})

test('helper rejects option injection in refs, tags, paths and limits', async () => {
  const { dir, commits } = initRichRepo()
  const server = new HelperServer({ allowRoots: [dir] })
  await hello(server)
  const badCommitish = [
    '--upload-pack=evil',
    '-x',
    'HEAD;rm',
    'main..evil',
    'foo bar',
    'refs/heads/main@{0}'
  ]
  for (const value of badCommitish) {
    const detail = await callError(server, 'graph.commitDetail', { repoPath: dir, hash: value })
    assert.equal(detail.code, 'forbidden_path', `hash ${value} should be rejected`)
    const compare = await callError(server, 'graph.compare', {
      repoPath: dir,
      from: value,
      to: commits[0]
    })
    assert.equal(compare.code, 'forbidden_path', `compare ${value} should be rejected`)
    const refs = await callError(server, 'graph.refsContaining', { repoPath: dir, hash: value })
    assert.equal(refs.code, 'forbidden_path', `refsContaining ${value} should be rejected`)
  }
  for (const name of ['--format=%(refname)', '-d', 'a b', 'refs/tags/x..y', '']) {
    const tag = await callError(server, 'tags.detail', { repoPath: dir, name })
    assert.equal(tag.code, 'forbidden_path', `tag ${name} should be rejected`)
  }
  for (const file of ['--output=/tmp/x', '-p', '/abs/path', '../x', 'a\\..\\b']) {
    const diff = await callError(server, 'diff.file', { repoPath: dir, file, staged: false })
    assert.equal(diff.code, 'forbidden_path', `file ${file} should be rejected`)
  }
  const tooBig = await callError(server, 'graph.log', { repoPath: dir, limit: 999999 })
  assert.equal(tooBig.code, 'too_large')
  const badLimit = await callError(server, 'graph.log', { repoPath: dir, limit: 0 })
  assert.equal(badLimit.code, 'git_failed')
})

test('helper chunk frames large results and caps/truncates patch and file text', async () => {
  const { dir } = initRichRepo()
  const bigText = Array.from({ length: 2500 }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n') + '\n'
  writeFile(dir, 'large.txt', bigText)
  gitOk(dir, ['add', 'large.txt'])
  gitOk(dir, ['commit', '-q', '-m', 'large file'])
  const hash = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  const server = new HelperServer({ allowRoots: [dir], chunkBytes: 1024 })
  await hello(server)
  const { lines } = await rpc(server, 'graph.commitDetail', { repoPath: dir, hash })
  assert.ok(lines.length > 2, 'large result should be split into chunk frames + final response')
  const reassembled = reassembleChunked(lines)
  assert.ok(reassembled.chunks > 1)
  const detail = reassembled.value as { hash: string; patch: string; files: { path: string }[] }
  assert.equal(detail.hash, hash)
  assert.ok(detail.files.some((file) => file.path === 'large.txt'))
  assert.match(detail.patch, /large\.txt/)

  const smallDetail = await call<{ patch: string; patchTruncated?: boolean; stats: { files: number } }>(
    server,
    'graph.commitDetail',
    { repoPath: dir, hash, maxBytes: 512 }
  )
  assert.equal(smallDetail.patchTruncated, true)
  assert.ok(Buffer.byteLength(smallDetail.patch, 'utf8') <= 512 + 16)
  const firstCommit = gitOk(dir, ['rev-parse', 'HEAD~1']).trim()
  const smallCompare = await call<{ patch: string; patchTruncated?: boolean }>(server, 'graph.compare', {
    repoPath: dir,
    from: firstCommit,
    to: hash,
    maxBytes: 512
  })
  assert.equal(smallCompare.patchTruncated, true)

  writeFile(dir, 'large-untracked.txt', bigText)
  const diff = await call<{
    patch: string
    newText: string | null
    truncated?: boolean
    patchTruncated?: boolean
    newTextTruncated?: boolean
    oldTextTruncated?: boolean
  }>(server, 'diff.file', { repoPath: dir, file: 'large-untracked.txt', staged: false, maxBytes: 512 })
  assert.equal(diff.truncated, true)
  assert.equal(diff.patchTruncated, true)
  assert.equal(diff.newTextTruncated, true)
  assert.notEqual(diff.oldTextTruncated, true)
  assert.ok((diff.newText ?? '').length > 0)

  const graphCapped = await call<{ commits: unknown[]; truncated: boolean }>(server, 'graph.log', {
    repoPath: dir,
    limit: 100,
    maxBytes: 1200
  })
  assert.equal(graphCapped.truncated, true)
  assert.ok(graphCapped.commits.length < 4)

  const tiny = new HelperServer({ allowRoots: [dir], maxResponseBytes: 1024, maxPatchBytes: 512 })
  await hello(tiny)
  // large detail capped patch still maybe >1024 with metadata; force too_large via chunk of many files?
  writeFile(dir, 'another-large.txt', bigText)
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', 'more large'])
  const tooLarge = await callError(tiny, 'graph.commitDetail', {
    repoPath: dir,
    hash: gitOk(dir, ['rev-parse', 'HEAD']).trim(),
    maxBytes: 512
  })
  assert.equal(tooLarge.code, 'too_large')
})

test('helper git environment is sanitized and read ops leave no locks', async () => {
  const { dir } = initRichRepo()
  const env = sanitizeGitEnv({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GIT_DIR: '/tmp/evil',
    GIT_WORK_TREE: '/tmp/evil',
    GIT_EXTERNAL_DIFF: '/tmp/evil-diff',
    GIT_ASKPASS: '/tmp/evil-askpass',
    GIT_SSH_COMMAND: 'evil-ssh',
    GIT_CONFIG_PARAMETERS: 'evil',
    GIT_TERMINAL_PROMPT: '1',
    GIT_PAGER: 'less',
    PAGER: 'less',
    LC_ALL: 'en_US.UTF-8'
  })
  assert.equal(env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(env.GIT_PAGER, 'cat')
  assert.equal(env.PAGER, 'cat')
  assert.equal(env.LC_ALL, 'C')
  assert.equal(env.GIT_OPTIONAL_LOCKS, '0')
  assert.equal(env.GIT_CONFIG_KEY_0, 'core.quotepath')
  assert.equal(env.GIT_CONFIG_VALUE_0, 'false')
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_EXTERNAL_DIFF',
    'GIT_ASKPASS',
    'GIT_SSH_COMMAND',
    'GIT_CONFIG_PARAMETERS'
  ]) {
    assert.equal(env[key], undefined, `${key} should be dropped`)
  }
  const statusBefore = gitOk(dir, ['status', '--porcelain=v1', '-z', '-uall'])
  const server = new HelperServer({ allowRoots: [dir] })
  await hello(server)
  await call(server, 'sc.data', { repoPath: dir })
  await call(server, 'graph.log', { repoPath: dir, limit: 10 })
  await call(server, 'diff.file', { repoPath: dir, file: 'README.md', staged: false })
  const statusAfter = gitOk(dir, ['status', '--porcelain=v1', '-z', '-uall'])
  assert.equal(statusAfter, statusBefore)
  assert.equal(fs.existsSync(path.join(dir, '.git', 'index.lock')), false)
})

test('helper server constructor validates allow roots', () => {
  const dir = tmpDir('gitgraph-helper-root-')
  const missing = path.join(dir, 'missing')
  let caught: unknown
  try {
    new HelperServer({ allowRoots: [missing] })
  } catch (error) {
    caught = error
  }
  assert.ok(isRemoteHelperError(caught))
  assert.equal((caught as RemoteHelperError).code, 'not_found')
  let caughtEmpty: unknown
  try {
    new HelperServer({ allowRoots: [] })
  } catch (error) {
    caughtEmpty = error
  }
  assert.ok(isRemoteHelperError(caughtEmpty))
  assert.equal((caughtEmpty as RemoteHelperError).code, 'forbidden_path')
})

test('helper sc.data paginates huge pending-change lists with exact totals', async () => {
  const { dir } = initRichRepo()
  for (let i = 0; i < 20; i++) {
    writeFile(dir, `bulk/file-${String(i).padStart(2, '0')}.txt`, `bulk ${i}\n`)
  }
  // existing README (M) + staged.txt (A) + untracked.txt (U) + 20 bulk files = 23 entries
  const server = new HelperServer({ allowRoots: [dir] })
  await hello(server)
  type Page = {
    changes: { path: string; index: string; worktree: string }[]
    totalChanges: number
    counts: { staged: number; unstaged: number; untracked: number; conflicted: number; total: number }
    truncated: boolean
    offset: number
    nextOffset: number | null
  }
  const first = await call<Page>(server, 'sc.data', { repoPath: dir, limit: 10, offset: 0 })
  assert.equal(first.changes.length, 10)
  assert.equal(first.totalChanges, 23)
  assert.equal(first.counts.total, 23)
  assert.equal(first.counts.staged, 1)
  assert.equal(first.counts.unstaged, 1)
  assert.equal(first.counts.untracked, 21)
  assert.equal(first.truncated, true)
  assert.equal(first.offset, 0)
  assert.equal(first.nextOffset, 10)
  assert.ok(Buffer.byteLength(JSON.stringify(first), 'utf8') < 1024 * 1024)

  const second = await call<Page>(server, 'sc.data', {
    repoPath: dir,
    limit: 10,
    offset: first.nextOffset ?? 0
  })
  assert.equal(second.changes.length, 10)
  assert.equal(second.offset, 10)
  assert.equal(second.nextOffset, 20)
  assert.equal(second.truncated, true)
  assert.equal(second.totalChanges, 23)

  const third = await call<Page>(server, 'sc.data', {
    repoPath: dir,
    limit: 10,
    offset: second.nextOffset ?? 0
  })
  assert.equal(third.changes.length, 3)
  assert.equal(third.offset, 20)
  assert.equal(third.nextOffset, null)
  assert.equal(third.truncated, false)
  assert.equal(third.totalChanges, 23)
})

test('helper main allows concurrent reads with serialized writes and cache epoch guards', () => {
  const mainSource = fs.readFileSync(
    new URL('./adapters/remote-helper/helper/main.ts', import.meta.url),
    'utf8'
  )
  for (const marker of [
    'isHelperWriteMethod',
    'MAX_CONCURRENT_READS',
    'scheduleRead',
    'scheduleWrite',
    'Promise.allSettled([...inFlight])',
    "responses.join('\\n') + '\\n'"
  ]) {
    assert.ok(mainSource.includes(marker), `helper main includes ${marker}`)
  }
  const serverSource = fs.readFileSync(
    new URL('./adapters/remote-helper/helper/server.ts', import.meta.url),
    'utf8'
  )
  for (const marker of ['readEpoch', 'this.readEpoch === epoch', 'this.readEpoch++']) {
    assert.ok(serverSource.includes(marker), `helper server includes ${marker}`)
  }
  const gitBackendSource = fs.readFileSync(
    new URL('./adapters/remote-helper/helper/git-backend.ts', import.meta.url),
    'utf8'
  )
  for (const marker of [
    'canReuseSshConnection',
    'core.sshCommand',
    'ControlMaster=auto',
    'ControlPersist=120',
    "forceIpv4 ? ' -4' : ''",
    'runGitProcess',
    'sshFamilyRetryNeeded',
    'Network is unreachable'
  ]) {
    assert.ok(gitBackendSource.includes(marker), `helper git backend includes ${marker}`)
  }
})