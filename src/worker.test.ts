import { afterEach, assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as workerModule from './worker'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as zlib from 'node:zlib'
import type { OrcaCliRunner } from './adapters/session-inventory/orca-cli'

const tempDirs: string[] = []
const workers: Awaited<ReturnType<typeof mountWorker>>[] = []

afterEach(async () => {
  for (const worker of workers.splice(0)) {
    try {
      await worker.deactivate()
    } catch {
      /* ignore */
    }
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

function tmpDir(prefix = 'gitgraph-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function gitRun(cwd: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function gitOk(cwd: string, args: string[]): string {
  const result = gitRun(cwd, args)
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  }
  return result.stdout
}

function writeFile(dir: string, rel: string, content: string): void {
  const target = path.join(dir, rel)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf8')
}

function initRepo(options: { commit?: boolean } = {}): string {
  const dir = tmpDir()
  gitOk(dir, ['init', '-q', '-b', 'main'])
  gitOk(dir, ['config', 'user.name', 'Test User'])
  gitOk(dir, ['config', 'user.email', 'test@example.com'])
  gitOk(dir, ['config', 'core.autocrlf', 'false'])
  if (options.commit !== false) {
    writeFile(dir, 'README.md', 'hello\n')
    writeFile(dir, 'tracked.txt', 'tracked\n')
    gitOk(dir, ['add', '-A'])
    gitOk(dir, ['commit', '-q', '-m', 'initial commit'])
  }
  return dir
}

function commitFile(dir: string, rel: string, content: string, message: string): string {
  writeFile(dir, rel, content)
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', message])
  return gitOk(dir, ['rev-parse', 'HEAD']).trim()
}

function makeBare(): string {
  const dir = tmpDir('gitgraph-bare-')
  const result = spawnSync('git', ['init', '-q', '--bare', '-b', 'main', dir], {
    encoding: 'utf8',
    windowsHide: true
  })
  if (result.status !== 0) throw new Error(result.stderr || 'git init --bare failed')
  return dir
}

async function startWorker(options?: Parameters<typeof mountWorker>[1]) {
  const worker = await mountWorker(workerModule, options)
  workers.push(worker)
  return worker
}

test('worker reports git version and source control state', async () => {
  const worker = await startWorker()
  const version = await worker.request('git.version')
  assert.match(version.version, /git version/)
  assert.equal(version.schemaVersion, 2)

  const repo = initRepo()
  const head = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  writeFile(repo, 'README.md', 'changed\n')
  writeFile(repo, 'untracked file.txt', 'new\n')
  writeFile(repo, 'staged.txt', 'staged\n')
  gitOk(repo, ['add', 'staged.txt'])

  const data = await worker.request('sc.data', {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    path: repo,
    hostId: 'local'
  })
  assert.equal(data.branch, 'main')
  assert.equal(data.detached, false)
  assert.equal(data.head, head)
  assert.equal(data.upstream, null)
  assert.equal(data.ahead, 0)
  assert.equal(data.behind, 0)
  assert.equal(data.error, undefined)
  const byPath = new Map(data.changes.map((item) => [item.path, item]))
  assert.equal(byPath.get('README.md')?.worktree, 'M')
  assert.equal(byPath.get('untracked file.txt')?.index, '?')
  assert.equal(byPath.get('staged.txt')?.index, 'A')

  const remote = await worker.request('sc.data', {
    workspaceId: 'w1',
    repoKey: 'ssh::p1',
    path: repo,
    hostId: 'ssh:remote-server'
  })
  assert.match(remote.error ?? '', /Remote git backend/)
  assert.equal(remote.changes.length, 0)
})

test('source control commit supports staged-only and all modes', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  writeFile(repo, 'README.md', 'changed\n')
  writeFile(repo, 'note.txt', 'note\n')

  const empty = await worker.request('sc.commit', {
    workspaceId: 'w1',
    path: repo,
    message: '   ',
    mode: 'all'
  })
  assert.equal(empty.committed, false)
  assert.match(empty.reason ?? '', /empty/i)

  const stagedNothing = await worker.request('sc.commit', {
    workspaceId: 'w1',
    path: repo,
    message: 'nothing staged',
    mode: 'staged'
  })
  assert.equal(stagedNothing.committed, false)

  const stage = await worker.request('sc.stage', {
    workspaceId: 'w1',
    path: repo,
    files: ['note.txt']
  })
  assert.equal(stage.ok, true)
  const staged = await worker.request('sc.commit', {
    workspaceId: 'w1',
    path: repo,
    message: 'add note only',
    mode: 'staged'
  })
  assert.equal(staged.committed, true)
  assert.ok(staged.hash)
  const statusAfterStaged = gitOk(repo, ['status', '--porcelain'])
  assert.match(statusAfterStaged, /README\.md/)
  assert.equal(/note\.txt/.test(statusAfterStaged), false)
  assert.equal(gitOk(repo, ['log', '-1', '--format=%s']).trim(), 'add note only')

  const all = await worker.request('sc.commit', {
    workspaceId: 'w1',
    path: repo,
    message: 'commit everything',
    mode: 'all'
  })
  assert.equal(all.committed, true)
  assert.equal(gitOk(repo, ['status', '--porcelain']).trim(), '')
  assert.equal(gitOk(repo, ['log', '-1', '--format=%s']).trim(), 'commit everything')
})

test('source control stage and unstage handle selected files, all files and unborn HEAD', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  writeFile(repo, 'README.md', 'changed\n')
  writeFile(repo, 'tracked.txt', 'changed\n')

  assert.equal(
    (
      await worker.request('sc.stage', {
        workspaceId: 'w1',
        path: repo,
        files: ['README.md']
      })
    ).ok,
    true
  )
  let data = await worker.request('sc.data', { workspaceId: 'w1', repoKey: 'k', path: repo })
  let byPath = new Map(data.changes.map((item) => [item.path, item]))
  assert.equal(byPath.get('README.md')?.index, 'M')
  assert.equal(byPath.get('tracked.txt')?.index, ' ')
  assert.equal(byPath.get('tracked.txt')?.worktree, 'M')

  assert.equal(
    (
      await worker.request('sc.unstage', {
        workspaceId: 'w1',
        path: repo,
        files: ['README.md']
      })
    ).ok,
    true
  )
  data = await worker.request('sc.data', { workspaceId: 'w1', repoKey: 'k', path: repo })
  byPath = new Map(data.changes.map((item) => [item.path, item]))
  assert.equal(byPath.get('README.md')?.index, ' ')
  assert.equal(byPath.get('README.md')?.worktree, 'M')

  assert.equal(
    (await worker.request('sc.stage', { workspaceId: 'w1', path: repo })).ok,
    true
  )
  data = await worker.request('sc.data', { workspaceId: 'w1', repoKey: 'k', path: repo })
  assert.equal(data.changes.filter((item) => item.index !== ' ' && item.index !== '?').length, 2)

  assert.equal(
    (await worker.request('sc.unstage', { workspaceId: 'w1', path: repo })).ok,
    true
  )
  data = await worker.request('sc.data', { workspaceId: 'w1', repoKey: 'k', path: repo })
  assert.equal(data.changes.filter((item) => item.index !== ' ' && item.index !== '?').length, 0)

  const unborn = initRepo({ commit: false })
  writeFile(unborn, 'first.txt', 'first\n')
  await worker.request('sc.stage', { workspaceId: 'w2', path: unborn, files: ['first.txt'] })
  const unstaged = await worker.request('sc.unstage', {
    workspaceId: 'w2',
    path: unborn,
    files: ['first.txt']
  })
  assert.equal(unstaged.ok, true)
  const unbornData = await worker.request('sc.data', { workspaceId: 'w2', repoKey: 'k2', path: unborn })
  assert.equal(unbornData.changes[0]?.index, '?')
})

test('source control discard restores tracked files, deletes untracked and staged new files, rejects traversal', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  writeFile(repo, 'README.md', 'changed\n')
  fs.rmSync(path.join(repo, 'tracked.txt'))
  writeFile(repo, 'junk.txt', 'junk\n')
  writeFile(repo, 'staged.txt', 'new staged\n')
  gitOk(repo, ['add', 'staged.txt'])

  const discardReadme = await worker.request('sc.discard', {
    workspaceId: 'w1',
    path: repo,
    files: ['README.md']
  })
  assert.equal(discardReadme.ok, true)
  assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'hello\n')

  const discardJunk = await worker.request('sc.discard', {
    workspaceId: 'w1',
    path: repo,
    files: ['junk.txt']
  })
  assert.equal(discardJunk.ok, true)
  assert.equal(fs.existsSync(path.join(repo, 'junk.txt')), false)

  const discardDeleted = await worker.request('sc.discard', {
    workspaceId: 'w1',
    path: repo,
    files: ['tracked.txt']
  })
  assert.equal(discardDeleted.ok, true)
  assert.equal(fs.readFileSync(path.join(repo, 'tracked.txt'), 'utf8'), 'tracked\n')

  const discardStaged = await worker.request('sc.discard', {
    workspaceId: 'w1',
    path: repo,
    files: ['staged.txt']
  })
  assert.equal(discardStaged.ok, true)
  assert.equal(fs.existsSync(path.join(repo, 'staged.txt')), false)
  assert.equal(gitOk(repo, ['status', '--porcelain']).trim(), '')

  writeFile(repo, 'README.md', 'changed again\n')
  writeFile(repo, 'junk2.txt', 'junk\n')
  const discardAll = await worker.request('sc.discard', { workspaceId: 'w1', path: repo })
  assert.equal(discardAll.ok, true)
  assert.equal(gitOk(repo, ['status', '--porcelain']).trim(), '')

  const outside = path.join(path.dirname(repo), `outside-${Date.now()}.txt`)
  fs.writeFileSync(outside, 'keep\n')
  tempDirs.push(outside)
  const traversal = await worker.request('sc.discard', {
    workspaceId: 'w1',
    path: repo,
    files: [`../${path.basename(outside)}`]
  })
  assert.equal(traversal.ok, false)
  assert.equal(fs.existsSync(outside), true)
  fs.rmSync(outside, { force: true })
})

test('branch ops: create, checkout, rename, reset, delete; tagged checkout detaches HEAD', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const c1 = gitOk(repo, ['rev-parse', 'HEAD']).trim()

  const create = await worker.request('git.op', {
    path: repo,
    action: 'create-branch',
    name: 'feature'
  })
  assert.equal(create.ok, true)
  let branches = await worker.request('git.branches', { path: repo })
  assert.ok(branches.branches.some((b) => b.type === 'local' && b.name === 'feature'))
  assert.equal(branches.branches.find((b) => b.name === 'main')?.current, true)

  assert.equal(
    (await worker.request('sc.checkout', { workspaceId: 'w1', path: repo, ref: 'feature' })).ok,
    true
  )
  assert.equal(gitOk(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'feature')

  const c2 = commitFile(repo, 'feature.txt', 'feature\n', 'feature work')
  const checkoutMain = await worker.request('git.op', {
    path: repo,
    action: 'checkout-branch',
    branch: 'main'
  })
  assert.equal(checkoutMain.ok, true)
  assert.equal(gitOk(repo, ['rev-parse', 'HEAD']).trim(), c1)

  const createdAt = await worker.request('git.op', {
    path: repo,
    action: 'create-branch',
    name: 'topic',
    at: c2
  })
  assert.equal(createdAt.ok, true)
  assert.equal(gitOk(repo, ['rev-parse', 'topic']).trim(), c2)

  const renamed = await worker.request('git.op', {
    path: repo,
    action: 'rename-branch',
    oldName: 'topic',
    newName: 'topic2'
  })
  assert.equal(renamed.ok, true)
  assert.equal(gitOk(repo, ['rev-parse', 'topic2']).trim(), c2)

  const reset = await worker.request('git.op', {
    path: repo,
    action: 'reset-branch',
    branch: 'topic2',
    to: c1
  })
  assert.equal(reset.ok, true)
  assert.equal(gitOk(repo, ['rev-parse', 'topic2']).trim(), c1)

  const deleted = await worker.request('git.op', {
    path: repo,
    action: 'delete-branch',
    name: 'topic2'
  })
  assert.equal(deleted.ok, true)
  const branchesAfter = await worker.request('git.branches', { path: repo })
  assert.equal(branchesAfter.branches.some((b) => b.name === 'topic2'), false)

  const checkoutWork = await worker.request('git.op', {
    path: repo,
    action: 'create-branch',
    name: 'work',
    checkout: true
  })
  assert.equal(checkoutWork.ok, true)
  assert.equal(gitOk(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'work')

  gitOk(repo, ['tag', 'v1.0'])
  const detached = await worker.request('git.op', {
    path: repo,
    action: 'checkout-branch',
    branch: 'v1.0'
  })
  assert.equal(detached.ok, true)
  const sc = await worker.request('sc.data', { workspaceId: 'w1', repoKey: 'k', path: repo })
  assert.equal(sc.branch, null)
  assert.equal(sc.detached, true)
  assert.equal(sc.head, c1)

  const missing = await worker.request('git.op', {
    path: repo,
    action: 'checkout-branch',
    branch: 'does-not-exist'
  })
  assert.equal(missing.ok, false)
})

test('remote branch checkout creates a local tracking branch', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const bare = makeBare()
  gitOk(repo, ['remote', 'add', 'origin', bare])
  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'push', setUpstream: true })).ok,
    true
  )
  gitOk(repo, ['checkout', '-q', '-b', 'remote-feature'])
  commitFile(repo, 'remote.txt', 'remote\n', 'remote feature')
  gitOk(repo, ['push', '-q', 'origin', 'remote-feature'])
  gitOk(repo, ['checkout', '-q', 'main'])
  gitOk(repo, ['branch', '-D', 'remote-feature'])

  const checkout = await worker.request('git.op', {
    path: repo,
    action: 'checkout-branch',
    branch: 'origin/remote-feature'
  })
  assert.equal(checkout.ok, true)
  assert.equal(gitOk(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'remote-feature')
  assert.equal(fs.readFileSync(path.join(repo, 'remote.txt'), 'utf8'), 'remote\n')
})

test('push, pull, fetch, sync and ahead/behind work against a local bare remote', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const bare = makeBare()
  gitOk(repo, ['remote', 'add', 'origin', bare])

  const push = await worker.request('git.op', { path: repo, action: 'push', setUpstream: true })
  assert.equal(push.ok, true)
  let sc = await worker.request('sc.data', { workspaceId: 'w1', repoKey: 'k', path: repo })
  assert.equal(sc.upstream, 'origin/main')
  assert.equal(sc.ahead, 0)
  assert.equal(sc.behind, 0)

  const cloneDir = tmpDir('gitgraph-clone-')
  const clone = spawnSync('git', ['clone', '-q', bare, cloneDir], { encoding: 'utf8', windowsHide: true })
  assert.equal(clone.status, 0, clone.stderr)
  gitOk(cloneDir, ['config', 'user.name', 'Other User'])
  gitOk(cloneDir, ['config', 'user.email', 'other@example.com'])
  const remoteCommit = commitFile(cloneDir, 'remote.txt', 'from clone\n', 'remote change')
  gitOk(cloneDir, ['push', '-q', 'origin', 'main'])

  const fetch = await worker.request('git.op', { path: repo, action: 'fetch' })
  assert.equal(fetch.ok, true)
  sc = await worker.request('sc.data', { workspaceId: 'w1', repoKey: 'k', path: repo })
  assert.equal(sc.ahead, 0)
  assert.equal(sc.behind, 1)

  const syncPull = await worker.request('git.op', { path: repo, action: 'sync' })
  assert.equal(syncPull.ok, true, syncPull.reason)
  assert.equal(gitOk(repo, ['rev-parse', 'HEAD']).trim(), remoteCommit)
  assert.equal(fs.readFileSync(path.join(repo, 'remote.txt'), 'utf8'), 'from clone\n')
  sc = await worker.request('sc.data', { workspaceId: 'w1', repoKey: 'k', path: repo })
  assert.equal(sc.ahead, 0)
  assert.equal(sc.behind, 0)

  const localCommit = commitFile(repo, 'local.txt', 'local\n', 'local change')
  sc = await worker.request('sc.data', { workspaceId: 'w1', repoKey: 'k', path: repo })
  assert.equal(sc.ahead, 1)
  assert.equal(sc.behind, 0)
  const syncPush = await worker.request('git.op', { path: repo, action: 'sync' })
  assert.equal(syncPush.ok, true, syncPush.reason)
  assert.equal(gitOk(bare, ['rev-parse', 'refs/heads/main']).trim(), localCommit)
  sc = await worker.request('sc.data', { workspaceId: 'w1', repoKey: 'k', path: repo })
  assert.equal(sc.ahead, 0)

  const pull = await worker.request('git.op', { path: repo, action: 'pull' })
  assert.equal(pull.ok, true, pull.reason)
  const scSync = await worker.request('sc.sync', { workspaceId: 'w1', path: repo })
  assert.equal(scSync.ok, true, scSync.reason)

  const noRemote = initRepo()
  const noRemoteSync = await worker.request('git.op', { path: noRemote, action: 'sync' })
  assert.equal(noRemoteSync.ok, false)
  assert.match(noRemoteSync.reason ?? '', /No remote/)
})

test('commit ops: cherry-pick, revert, merge, rebase, checkout and drop', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const c1 = gitOk(repo, ['rev-parse', 'HEAD']).trim()

  // Side branch for cherry-pick.
  assert.equal(
    (
      await worker.request('git.op', {
        path: repo,
        action: 'create-branch',
        name: 'side',
        at: c1,
        checkout: true
      })
    ).ok,
    true
  )
  const sideCommit = commitFile(repo, 'side.txt', 'side\n', 'side work')
  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'checkout-branch', branch: 'main' })).ok,
    true
  )
  commitFile(repo, 'main-base.txt', 'main base\n', 'main base work')
  const pick = await worker.request('git.op', {
    path: repo,
    action: 'cherry-pick',
    hash: sideCommit
  })
  assert.equal(pick.ok, true, pick.reason)
  assert.equal(fs.readFileSync(path.join(repo, 'side.txt'), 'utf8'), 'side\n')
  const picked = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  assert.notEqual(picked, sideCommit)

  const revert = await worker.request('git.op', { path: repo, action: 'revert', hash: picked })
  assert.equal(revert.ok, true, revert.reason)
  assert.equal(fs.existsSync(path.join(repo, 'side.txt')), false)
  assert.match(gitOk(repo, ['log', '-1', '--format=%s']), /^Revert/)

  // Merge commit with two parents.
  assert.equal(
    (
      await worker.request('git.op', {
        path: repo,
        action: 'create-branch',
        name: 'feature',
        checkout: true
      })
    ).ok,
    true
  )
  commitFile(repo, 'feature.txt', 'feature\n', 'feature work')
  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'checkout-branch', branch: 'main' })).ok,
    true
  )
  commitFile(repo, 'main.txt', 'main\n', 'main work')
  const merge = await worker.request('git.op', { path: repo, action: 'merge', ref: 'feature' })
  assert.equal(merge.ok, true, merge.reason)
  const mergeCommit = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  const parents = gitOk(repo, ['rev-list', '--parents', '-n', '1', mergeCommit]).trim().split(' ')
  assert.equal(parents.length, 3)

  // Rebase feature branch onto main.
  commitFile(repo, 'extra.txt', 'extra\n', 'extra main work')
  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'checkout-branch', branch: 'feature' })).ok,
    true
  )
  const rebase = await worker.request('git.op', { path: repo, action: 'rebase', ref: 'main' })
  assert.equal(rebase.ok, true, rebase.reason)
  assert.ok(fs.existsSync(path.join(repo, 'extra.txt')))
  assert.equal(gitOk(repo, ['merge-base', '--is-ancestor', 'main', 'HEAD']).trim(), '')
  assert.equal(gitRun(repo, ['merge-base', '--is-ancestor', 'main', 'HEAD']).status, 0)

  // Checkout a commit (detached HEAD), then back to main.
  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'checkout-commit', hash: c1 })).ok,
    true
  )
  assert.equal(
    gitRun(repo, ['symbolic-ref', '-q', 'HEAD']).status,
    1
  )
  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'checkout-branch', branch: 'main' })).ok,
    true
  )

  // Drop a non-HEAD commit with rebase --onto.
  const dropMe = commitFile(repo, 'drop.txt', 'drop\n', 'drop me')
  const after = commitFile(repo, 'after.txt', 'after\n', 'after drop')
  const drop = await worker.request('git.op', {
    path: repo,
    action: 'drop-commit',
    hash: dropMe
  })
  assert.equal(drop.ok, true, drop.reason)
  assert.equal(fs.existsSync(path.join(repo, 'drop.txt')), false)
  assert.equal(fs.existsSync(path.join(repo, 'after.txt')), true)
  assert.notEqual(gitOk(repo, ['rev-parse', 'HEAD']).trim(), after)
  assert.equal(gitRun(repo, ['merge-base', '--is-ancestor', dropMe, 'HEAD']).status, 1)

  // Dropping the root commit or an unknown commit fails cleanly.
  const rootDrop = await worker.request('git.op', { path: repo, action: 'drop-commit', hash: c1 })
  assert.equal(rootDrop.ok, false)
  const unknownDrop = await worker.request('git.op', {
    path: repo,
    action: 'drop-commit',
    hash: '0'.repeat(40)
  })
  assert.equal(unknownDrop.ok, false)
})

test('tag ops: add lightweight and annotated tags, inspect, delete, push', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const head = gitOk(repo, ['rev-parse', 'HEAD']).trim()

  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'add-tag', name: 'v1.0' })).ok,
    true
  )
  const annotated = await worker.request('git.op', {
    path: repo,
    action: 'add-tag',
    name: 'v2.0',
    message: 'release 2.0'
  })
  assert.equal(annotated.ok, true, annotated.reason)

  const branches = await worker.request('git.branches', { path: repo })
  assert.deepEqual(
    branches.branches.filter((b) => b.type === 'tag').map((b) => b.name),
    ['v1.0', 'v2.0']
  )
  const detail = await worker.request('git.tagDetail', { path: repo, name: 'v2.0' })
  assert.equal(detail.name, 'v2.0')
  assert.equal(detail.target, head)
  assert.equal(detail.message, 'release 2.0')
  assert.equal(detail.tagger, 'Test User')
  assert.ok((detail.date ?? 0) > 0)
  const lightweight = await worker.request('git.tagDetail', { path: repo, name: 'v1.0' })
  assert.equal(lightweight.message, '')
  assert.equal(lightweight.target, head)

  const removed = await worker.request('git.op', { path: repo, action: 'delete-tag', name: 'v1.0' })
  assert.equal(removed.ok, true)
  const after = await worker.request('git.branches', { path: repo })
  assert.equal(after.branches.some((b) => b.type === 'tag' && b.name === 'v1.0'), false)

  const bare = makeBare()
  gitOk(repo, ['remote', 'add', 'origin', bare])
  const pushed = await worker.request('git.op', { path: repo, action: 'push-tag', name: 'v2.0' })
  assert.equal(pushed.ok, true, pushed.reason)
  assert.match(gitOk(bare, ['tag', '-l']), /v2\.0/)

  const missing = await worker.request('git.tagDetail', { path: repo, name: 'missing' }).catch((e) => e)
  assert.ok(missing instanceof Error)
})

test('stash ops: create with untracked, staged-only, apply, pop, drop, branch and graph stash refs', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  writeFile(repo, 'README.md', 'wip\n')
  writeFile(repo, 'extra.txt', 'extra\n')
  const stash = await worker.request('git.op', {
    path: repo,
    action: 'stash',
    message: 'wip stash',
    includeUntracked: true
  })
  assert.equal(stash.ok, true, stash.reason)
  assert.equal(gitOk(repo, ['status', '--porcelain']).trim(), '')

  let graph = await worker.request('graph.data', {
    repoKey: 'k',
    repoName: 'repo',
    path: repo,
    hostId: 'local'
  })
  const stashCommit = graph.commits.find((commit) =>
    commit.refs.some((ref) => ref.type === 'stash' && ref.name === 'stash@{0}')
  )
  assert.ok(stashCommit)

  const apply = await worker.request('git.op', {
    path: repo,
    action: 'stash-apply',
    ref: 'stash@{0}'
  })
  assert.equal(apply.ok, true, apply.reason)
  assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'wip\n')
  assert.equal(fs.readFileSync(path.join(repo, 'extra.txt'), 'utf8'), 'extra\n')

  const drop = await worker.request('git.op', {
    path: repo,
    action: 'stash-drop',
    ref: 'stash@{0}'
  })
  assert.equal(drop.ok, true, drop.reason)
  gitOk(repo, ['checkout', '--', '.'])
  fs.rmSync(path.join(repo, 'extra.txt'), { force: true })

  writeFile(repo, 'README.md', 'wip2\n')
  await worker.request('git.op', { path: repo, action: 'stash', message: 'second' })
  const pop = await worker.request('git.op', { path: repo, action: 'stash-pop', ref: 'stash@{0}' })
  assert.equal(pop.ok, true, pop.reason)
  assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'wip2\n')
  graph = await worker.request('graph.data', { repoKey: 'k', repoName: 'repo', path: repo })
  assert.equal(
    graph.commits.some((commit) => commit.refs.some((ref) => ref.type === 'stash')),
    false
  )

  // Staged-only stash leaves unstaged changes in the working tree.
  gitOk(repo, ['add', 'README.md'])
  writeFile(repo, 'tracked.txt', 'unstaged change\n')
  const stagedStash = await worker.request('git.op', {
    path: repo,
    action: 'stash',
    message: 'staged only',
    stagedOnly: true
  })
  assert.equal(stagedStash.ok, true, stagedStash.reason)
  assert.equal(gitOk(repo, ['status', '--porcelain']).includes(' M tracked.txt'), true)
  assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'hello\n')

  // Create a branch from a stash.
  gitOk(repo, ['checkout', '--', 'tracked.txt'])
  const branchFromStash = await worker.request('git.op', {
    path: repo,
    action: 'stash-branch',
    ref: 'stash@{0}',
    name: 'from-stash'
  })
  assert.equal(branchFromStash.ok, true, branchFromStash.reason)
  assert.equal(gitOk(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'from-stash')
  assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'wip2\n')
})

test('uncommitted ops: clean removes untracked, reset-hard restores tracked, graph reports changes', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  writeFile(repo, 'README.md', 'dirty\n')
  writeFile(repo, 'untracked.txt', 'untracked\n')
  let graph = await worker.request('graph.data', { repoKey: 'k', repoName: 'repo', path: repo })
  assert.equal(graph.uncommitted.count, 2)
  assert.ok((graph.uncommitted.date ?? 0) > 0)

  const clean = await worker.request('git.op', { path: repo, action: 'clean' })
  assert.equal(clean.ok, true, clean.reason)
  assert.equal(fs.existsSync(path.join(repo, 'untracked.txt')), false)
  assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'dirty\n')

  const reset = await worker.request('git.op', { path: repo, action: 'reset-hard' })
  assert.equal(reset.ok, true, reset.reason)
  assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'hello\n')
  graph = await worker.request('graph.data', { repoKey: 'k', repoName: 'repo', path: repo })
  assert.equal(graph.uncommitted.count, 0)
  assert.equal(graph.uncommitted.date, null)
})

test('graph.data parses history, merges, tags, remotes, limit and detached HEAD', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const c1 = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  gitOk(repo, ['tag', 'v1.0'])
  assert.equal(
    (
      await worker.request('git.op', {
        path: repo,
        action: 'create-branch',
        name: 'feature',
        checkout: true
      })
    ).ok,
    true
  )
  const c2 = commitFile(repo, 'feature.txt', 'feature\n', 'feature commit')
  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'checkout-branch', branch: 'main' })).ok,
    true
  )
  const c3 = commitFile(repo, 'main.txt', 'main\n', 'main commit')
  gitOk(repo, ['merge', '--no-ff', '-q', '-m', 'merge feature', 'feature'])
  const mergeHash = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  const bare = makeBare()
  gitOk(repo, ['remote', 'add', 'origin', bare])
  gitOk(repo, ['push', '-q', '-u', 'origin', 'main', '--tags'])
  gitOk(repo, ['fetch', '-q', 'origin'])

  const graph = await worker.request('graph.data', {
    repoKey: 'local::p1',
    repoName: 'repo',
    path: repo,
    hostId: 'local'
  })
  assert.equal(graph.error, undefined)
  assert.equal(graph.branch, 'main')
  assert.equal(graph.detached, false)
  assert.equal(graph.truncated, false)
  assert.equal(graph.commits.length, 4)
  const first = graph.commits[0]
  assert.equal(first.hash, mergeHash)
  assert.equal(first.subject, 'merge feature')
  assert.equal(first.parents.length, 2)
  assert.equal(first.kind, 'HEAD')
  assert.equal(first.muted, false)
  assert.equal(first.author, 'Test User')
  assert.equal(first.authorEmail, 'test@example.com')
  assert.ok(first.authorDate > 0)
  assert.equal(first.refs[0].type, 'head')
  assert.equal(first.refs[0].name, 'main')
  assert.ok(first.refs.some((ref) => ref.type === 'remote' && ref.name === 'origin/main'))
  assert.ok(first.outputSwimlanes.some((node) => node.id === c3))
  assert.ok(first.outputSwimlanes.some((node) => node.id === c2))
  assert.ok(first.lane >= 0)

  const tagged = graph.commits.find((commit) => commit.hash === c1)
  assert.ok(tagged)
  assert.ok(tagged.refs.some((ref) => ref.type === 'tag' && ref.name === 'v1.0'))
  assert.equal(tagged.kind, 'node')

  const limited = await worker.request('graph.data', {
    repoKey: 'local::p1',
    repoName: 'repo',
    path: repo,
    limit: 2
  })
  assert.equal(limited.commits.length, 2)
  assert.equal(limited.truncated, true)

  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'checkout-commit', hash: c2 })).ok,
    true
  )
  const detached = await worker.request('graph.data', {
    repoKey: 'local::p1',
    repoName: 'repo',
    path: repo
  })
  assert.equal(detached.branch, null)
  assert.equal(detached.detached, true)
  const headRow = detached.commits.find((commit) => commit.kind === 'HEAD')
  assert.equal(headRow?.hash, c2)
  assert.ok(headRow?.refs.some((ref) => ref.type === 'head' && ref.name === 'HEAD'))
  assert.ok(detached.commits.filter((commit) => commit.kind === 'HEAD').length === 1)
})

test('graph.detail and graph.compare expose changed files and patches', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const rootHash = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  writeFile(repo, 'src/app.ts', 'export const x = 1\nexport const y = 2\n')
  writeFile(repo, 'README.md', 'hello\nworld\n')
  gitOk(repo, ['add', '-A'])
  gitOk(repo, ['commit', '-q', '-m', 'add app', '-m', 'Body line one\nBody line two'])
  const c2 = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  const c3 = commitFile(repo, 'src/app.ts', 'export const x = 1\nexport const y = 3\n', 'tune app')

  const rootDetail = await worker.request('graph.detail', { path: repo, hash: rootHash })
  assert.equal(rootDetail.hash, rootHash)
  assert.equal(rootDetail.parents.length, 0)
  assert.ok(rootDetail.files.some((file) => file.path === 'README.md' && file.status === 'A'))
  assert.match(rootDetail.patch, /\+hello/)
  assert.ok(rootDetail.stats.files >= 1)

  const detail = await worker.request('graph.detail', { path: repo, hash: c2 })
  assert.equal(detail.subject, 'add app')
  assert.match(detail.body, /Body line one/)
  assert.equal(detail.author, 'Test User')
  assert.ok(Array.isArray(detail.refs))
  const headDetail = await worker.request('graph.detail', { path: repo, hash: c3 })
  assert.ok(headDetail.refs.some((ref) => ref.type === 'head' && ref.name === 'main'))
  const files = new Map(detail.files.map((file) => [file.path, file.status]))
  assert.equal(files.get('src/app.ts'), 'A')
  assert.equal(files.get('README.md'), 'M')
  assert.match(detail.patch, /\+export const x = 1/)
  assert.ok(detail.stats.insertions > 0)

  const between = await worker.request('graph.compare', { path: repo, from: c2, to: c3 })
  assert.equal(between.from, c2)
  assert.equal(between.to, c3)
  assert.deepEqual(
    between.files.map((file) => [file.path, file.status]),
    [['src/app.ts', 'M']]
  )
  assert.match(between.patch, /-export const y = 2/)
  assert.match(between.patch, /\+export const y = 3/)

  const same = await worker.request('graph.compare', { path: repo, from: c2, to: c2 })
  assert.deepEqual(same.files, [])
  assert.equal(same.patch.trim(), '')

  writeFile(repo, 'README.md', 'hello\nworld\nagain\n')
  writeFile(repo, 'new-untracked.txt', 'untracked\n')
  const uncommitted = await worker.request('graph.compare', {
    path: repo,
    from: c3,
    to: 'uncommitted'
  })
  assert.equal(uncommitted.to, 'uncommitted')
  const uncommittedFiles = new Map(uncommitted.files.map((file) => [file.path, file.status]))
  assert.equal(uncommittedFiles.get('README.md'), 'M')
  assert.equal(uncommittedFiles.get('new-untracked.txt'), 'U')
  assert.match(uncommitted.patch, /\+again/)

  const reversed = await worker.request('graph.compare', {
    path: repo,
    from: 'uncommitted',
    to: c3
  })
  assert.equal(reversed.from, c3)
  assert.equal(reversed.to, 'uncommitted')
})

test('graph.refsContaining returns HEAD, branches, remotes, tags and stashes', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const c1 = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  gitOk(repo, ['branch', 'feature'])
  gitOk(repo, ['tag', 'v1.0'])
  const bare = makeBare()
  gitOk(repo, ['remote', 'add', 'origin', bare])
  gitOk(repo, ['push', '-q', '-u', 'origin', 'main'])
  const c2 = commitFile(repo, 'README.md', 'second\n', 'second commit')

  const forC1 = await worker.request('graph.refsContaining', { path: repo, hash: c1 })
  const types = new Set(forC1.refs.map((ref) => ref.type))
  assert.ok(types.has('head'))
  assert.ok(types.has('branch'))
  assert.ok(types.has('remote'))
  assert.ok(types.has('tag'))
  assert.ok(forC1.refs.some((ref) => ref.type === 'branch' && ref.name === 'feature'))
  assert.ok(forC1.refs.some((ref) => ref.type === 'tag' && ref.name === 'v1.0'))

  const forC2 = await worker.request('graph.refsContaining', { path: repo, hash: c2 })
  assert.ok(forC2.refs.some((ref) => ref.type === 'head' && ref.name === 'HEAD'))
  assert.equal(
    forC2.refs.some((ref) => ref.type === 'branch' && ref.name === 'feature'),
    false
  )

  writeFile(repo, 'README.md', 'stash me\n')
  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'stash', message: 'tip' })).ok,
    true
  )
  const forHead = await worker.request('graph.refsContaining', { path: repo, hash: c2 })
  assert.ok(forHead.refs.some((ref) => ref.type === 'stash' && ref.name === 'stash@{0}'))
})

test('git.remotes and remote ops add, set-url, rename, fetch, prune, remove', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const bare = makeBare()
  let remotes = await worker.request('git.remotes', { path: repo })
  assert.deepEqual(remotes.remotes, [])

  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'add-remote', name: 'origin', url: bare })).ok,
    true
  )
  remotes = await worker.request('git.remotes', { path: repo })
  assert.equal(remotes.remotes.length, 1)
  assert.equal(remotes.remotes[0].name, 'origin')
  assert.equal(remotes.remotes[0].url, bare)

  const bare2 = makeBare()
  assert.equal(
    (
      await worker.request('git.op', {
        path: repo,
        action: 'set-remote-url',
        name: 'origin',
        url: bare2
      })
    ).ok,
    true
  )
  remotes = await worker.request('git.remotes', { path: repo })
  assert.equal(remotes.remotes[0].url, bare2)

  assert.equal(
    (
      await worker.request('git.op', {
        path: repo,
        action: 'rename-remote',
        oldName: 'origin',
        newName: 'upstream'
      })
    ).ok,
    true
  )
  remotes = await worker.request('git.remotes', { path: repo })
  assert.equal(remotes.remotes[0].name, 'upstream')

  gitOk(repo, ['push', '-q', '-u', 'upstream', 'main'])
  gitOk(repo, ['checkout', '-q', '-b', 'temp-branch'])
  commitFile(repo, 'temp.txt', 'temp\n', 'temp')
  gitOk(repo, ['push', '-q', 'upstream', 'temp-branch'])
  gitOk(repo, ['checkout', '-q', 'main'])
  gitOk(repo, ['branch', '-D', 'temp-branch'])
  gitOk(bare2, ['update-ref', '-d', 'refs/heads/temp-branch'])
  assert.match(gitOk(repo, ['branch', '-r']), /upstream\/temp-branch/)
  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'prune-remote', name: 'upstream' })).ok,
    true
  )
  assert.equal(/upstream\/temp-branch/.test(gitOk(repo, ['branch', '-r'])), false)

  const fetch = await worker.request('git.op', { path: repo, action: 'fetch', prune: true })
  assert.equal(fetch.ok, true, fetch.reason)
  assert.equal(
    (await worker.request('git.op', { path: repo, action: 'remove-remote', name: 'upstream' })).ok,
    true
  )
  remotes = await worker.request('git.remotes', { path: repo })
  assert.deepEqual(remotes.remotes, [])
})

test('remote host repositories fail with an explicit documented error', async () => {
  const worker = await startWorker({})
  const remoteSc = await worker.request('sc.data', {
    workspaceId: 'w1',
    repoKey: 'ssh::p1',
    path: '/home/user/repo',
    hostId: 'ssh:remote-server'
  })
  assert.match(remoteSc.error ?? '', /Remote git backend/)

  const remoteGraph = await worker.request('graph.data', {
    repoKey: 'runtime::p1',
    repoName: 'repo',
    path: '/remote/repo',
    hostId: 'runtime:box'
  })
  assert.match(remoteGraph.error ?? '', /Remote git backend/)
  assert.deepEqual(remoteGraph.commits, [])

  let rejected: unknown = null
  try {
    await worker.request('graph.detail', {
      path: '/remote/repo',
      hash: 'abc',
      hostId: 'ssh:remote-server'
    })
  } catch (error) {
    rejected = error
  }
  assert.ok(rejected instanceof Error)
  assert.match(rejected.message, /Remote git backend/)
})

test('openGraph writes the .orcg document, excludes it and exposes workspaces', async () => {
  const repo = initRepo()
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'worktree',
            name: 'repo',
            projectId: 'p1',
            project: 'repo',
            path: repo,
            branch: 'refs/heads/main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p1', name: 'repo', kind: 'git', hostId: 'local', path: repo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'refs/heads/main',
        displayName: 'repo',
        terminals: []
      },
      'workspace.open': { opened: true },
      'editor.open': { opened: true }
    }
  })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)

  const meta = await worker.request('meta.workspaces')
  assert.equal(meta.repos.length, 1)
  assert.equal(meta.focusedWorkspaceId, 'w1')
  assert.equal(meta.repos[0].main?.id, 'w1')

  const opened = await worker.request('graph.open', {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    repoName: 'repo',
    hostId: 'local',
    path: repo,
    branch: 'main'
  })
  assert.equal(opened.opened, true)
  assert.ok(opened.path)
  const payload = JSON.parse(fs.readFileSync(opened.path as string, 'utf8')) as {
    repoKey: string
    path: string
    schema?: string
    version?: number
    namespace?: string
    repoRoot?: string
  }
  assert.equal(payload.repoKey, 'local::p1')
  assert.equal(payload.path, repo)
  assert.equal(payload.schema, 'orca-git-graph.graph')
  assert.equal(payload.version, 2)
  assert.equal(payload.namespace, 'local')
  assert.equal(payload.repoRoot, fs.realpathSync(repo))
  // Focused workspace already matches the target, so no workspace switch is needed.
  assert.equal(host.callsOf('workspace.open').length, 0)
  assert.equal(host.callsOf('editor.open').length, 1)
  assert.equal(host.callsOf('editor.open')[0] && (host.callsOf('editor.open')[0] as { path: string }).path, '.orca-git-graph/preview.orcg')
  assert.match(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /\.orca-git-graph/)

  const command = await worker.command('git-graph.open')
  assert.match(String(command), /Opened Git Graph/)
})

test('preview.config persists reuse toggles and runtime graph/diff opens honor them', async () => {
  const repo = initRepo()
  const workspace = {
    id: 'w1',
    kind: 'worktree',
    name: 'repo',
    projectId: 'p1',
    project: 'repo',
    path: repo,
    branch: 'refs/heads/main',
    hostId: 'local'
  }
  const host = mockHost({
    settings: {},
    results: {
      'workspace.list': { workspaces: [workspace], truncated: false },
      'project.list': { projects: [{ id: 'p1', name: 'repo', kind: 'git', hostId: 'local', path: repo }], truncated: false },
      'workspace.readContext': { workspaceId: 'w1', branch: 'refs/heads/main', displayName: 'repo', terminals: [] },
      'workspace.open': { opened: true },
      'editor.open': { opened: true }
    }
  })
  const worker = await startWorker({ host })

  assert.deepEqual(await worker.request('preview.config'), { reuseDiffTab: true, reuseGraphTab: true })
  const graphOpen = (repoName: string, branch: string) =>
    worker.request('graph.open', {
      workspaceId: 'w1',
      repoKey: 'local::p1',
      repoName,
      hostId: 'local',
      path: repo,
      branch
    })
  const editorPaths = () =>
    (host.callsOf('editor.open') as { path: string }[]).map((call) => call.path)
  const diffOpen = (file: string, staged: boolean, extra: Record<string, unknown> = {}) =>
    worker.request('sc.openDiff', {
      workspaceId: 'w1',
      repoKey: 'local::p1',
      repoName: 'repo',
      hostId: 'local',
      path: repo,
      file,
      staged,
      ...extra
    })

  const graphA = await graphOpen('repo', 'main')
  assert.equal(graphA.path, path.join(repo, '.orca-git-graph', 'preview.orcg'))
  assert.equal(editorPaths().at(-1), '.orca-git-graph/preview.orcg')
  const graphPayloadA = JSON.parse(fs.readFileSync(graphA.path as string, 'utf8')) as Record<string, unknown>
  assert.equal(graphPayloadA.repoName, 'repo')
  assert.equal(typeof graphPayloadA.updatedAt, 'number')

  await new Promise((resolve) => setTimeout(resolve, 5))
  const graphB = await graphOpen('repo-renamed', 'feature/x')
  assert.equal(graphB.path, graphA.path, 'graph preview descriptor path is stable')
  assert.equal(editorPaths().at(-1), '.orca-git-graph/preview.orcg')
  const graphPayloadB = JSON.parse(fs.readFileSync(graphB.path as string, 'utf8')) as Record<string, unknown>
  assert.equal(graphPayloadB.repoName, 'repo-renamed')
  assert.equal(graphPayloadB.branch, 'feature/x')

  const previewDiffA = await diffOpen('src/a.ts', false)
  const previewDiffB = await diffOpen('src/b.ts', true)
  assert.equal(previewDiffA.path, path.join(repo, '.orca-git-graph', 'diffs', 'preview.orcdiff'))
  assert.equal(previewDiffB.path, previewDiffA.path)
  const previewDiffDisk = JSON.parse(fs.readFileSync(previewDiffB.path as string, 'utf8')) as Record<string, unknown>
  assert.equal(previewDiffDisk.file, 'src/b.ts')
  assert.equal(previewDiffDisk.staged, true)

  const disabled = await worker.request('preview.config', { reuseGraphTab: false, reuseDiffTab: false })
  assert.equal(disabled.saved, true)
  assert.equal(disabled.reuseGraphTab, false)
  assert.equal(disabled.reuseDiffTab, false)
  assert.equal(host.data().settings['preview.reuseGraphTab'], false)
  assert.equal(host.data().settings['preview.reuseDiffTab'], false)

  const perRepoGraph = await graphOpen('repo', 'main')
  assert.equal(perRepoGraph.path, path.join(repo, '.orca-git-graph', 'local_p1.orcg'))
  assert.equal(editorPaths().at(-1), '.orca-git-graph/local_p1.orcg')

  const uniqueDiffA = await diffOpen('src/a.ts', false)
  const uniqueDiffB = await diffOpen('src/a.ts', true)
  const uniqueCommit = await diffOpen('src/a.ts', false, { base: 'parent1', commit: 'commit1' })
  const uniquePaths = [uniqueDiffA.path, uniqueDiffB.path, uniqueCommit.path] as string[]
  assert.equal(new Set(uniquePaths).size, 3, 'each disabled-reuse diff target gets a unique descriptor')
  assert.ok(uniquePaths.every((file) => file !== previewDiffA.path))
  assert.ok(uniquePaths.every((file) => fs.existsSync(file)))
  assert.equal((JSON.parse(fs.readFileSync(uniqueDiffA.path as string, 'utf8')) as Record<string, unknown>).staged, false)
  assert.equal((JSON.parse(fs.readFileSync(uniqueDiffB.path as string, 'utf8')) as Record<string, unknown>).staged, true)
  assert.equal(
    (JSON.parse(fs.readFileSync(uniqueCommit.path as string, 'utf8')) as Record<string, unknown>).commit,
    'commit1'
  )

  const reenabled = await worker.request('preview.config', { reuseGraphTab: true, reuseDiffTab: true })
  assert.equal(reenabled.saved, true)
  assert.equal(reenabled.reuseGraphTab, true)
  assert.equal(reenabled.reuseDiffTab, true)
  const graphAgain = await graphOpen('repo', 'main')
  assert.equal(graphAgain.path, graphA.path)
  const diffAgain = await diffOpen('src/a.ts', false)
  assert.equal(diffAgain.path, previewDiffA.path)
})

test('graph.open reuses one preview.orcg across nested repos in the owning local workspace and uses per-repo paths when disabled', async () => {
  const parent = initRepo()
  const sub1 = path.join(parent, 'modules', 'one')
  const sub2 = path.join(parent, 'modules', 'two')
  fs.mkdirSync(sub1, { recursive: true })
  fs.mkdirSync(sub2, { recursive: true })
  gitOk(sub1, ['init', '-q', '-b', 'main'])
  gitOk(sub1, ['config', 'user.name', 'Test User'])
  gitOk(sub1, ['config', 'user.email', 'test@example.com'])
  writeFile(sub1, 'one.txt', 'one\n')
  gitOk(sub1, ['add', '-A'])
  gitOk(sub1, ['commit', '-q', '-m', 'one'])
  gitOk(sub2, ['init', '-q', '-b', 'main'])
  gitOk(sub2, ['config', 'user.name', 'Test User'])
  gitOk(sub2, ['config', 'user.email', 'test@example.com'])
  writeFile(sub2, 'two.txt', 'two\n')
  gitOk(sub2, ['add', '-A'])
  gitOk(sub2, ['commit', '-q', '-m', 'two'])
  const parentRow = {
    id: 'w-parent',
    kind: 'worktree',
    name: 'parent',
    projectId: 'p-parent',
    project: 'parent',
    path: parent,
    branch: 'refs/heads/main',
    hostId: 'local'
  }
  const host = mockHost({
    settings: {},
    results: {
      'workspace.list': { workspaces: [parentRow], truncated: false },
      'project.list': { projects: [{ id: 'p-parent', name: 'parent', kind: 'git', hostId: 'local', path: parent }], truncated: false },
      'workspace.readContext': { workspaceId: 'w-parent', branch: 'refs/heads/main', displayName: 'parent', terminals: [] },
      'workspace.open': { opened: true },
      'editor.open': { opened: true }
    }
  })
  const worker = await startWorker({ host })
  const nestedId = (nestedPath: string) =>
    `nested-local:${Buffer.from('w-parent', 'utf8').toString('base64url')}:${Buffer.from(nestedPath, 'utf8').toString('base64url')}`

  const graph1 = await worker.request('graph.open', {
    workspaceId: nestedId(sub1),
    repoKey: 'local::one',
    repoName: 'one',
    hostId: 'local',
    path: sub1,
    branch: 'main'
  })
  const graph2 = await worker.request('graph.open', {
    workspaceId: nestedId(sub2),
    repoKey: 'local::two',
    repoName: 'two',
    hostId: 'local',
    path: sub2,
    branch: 'main'
  })
  assert.equal(graph1.path, path.join(parent, '.orca-git-graph', 'preview.orcg'))
  assert.equal(graph2.path, graph1.path)
  const editorCalls = host.callsOf('editor.open') as { workspaceId: string; path: string }[]
  assert.deepEqual(
    editorCalls.map((call) => ({ workspaceId: call.workspaceId, path: call.path })),
    [
      { workspaceId: 'w-parent', path: '.orca-git-graph/preview.orcg' },
      { workspaceId: 'w-parent', path: '.orca-git-graph/preview.orcg' }
    ]
  )
  const payload = JSON.parse(fs.readFileSync(graph2.path as string, 'utf8')) as Record<string, unknown>
  assert.equal(payload.repoKey, 'local::two')
  assert.equal(payload.path, sub2)
  assert.equal(payload.repoRoot, fs.realpathSync(sub2))
  assert.equal(payload.workspaceId, nestedId(sub2))

  await worker.request('preview.config', { reuseGraphTab: false })
  const perRepo1 = await worker.request('graph.open', {
    workspaceId: nestedId(sub1),
    repoKey: 'local::one',
    repoName: 'one',
    hostId: 'local',
    path: sub1,
    branch: 'main'
  })
  const perRepo2 = await worker.request('graph.open', {
    workspaceId: nestedId(sub2),
    repoKey: 'local::two',
    repoName: 'two',
    hostId: 'local',
    path: sub2,
    branch: 'main'
  })
  assert.equal(perRepo1.path, path.join(sub1, '.orca-git-graph', 'local_one.orcg'))
  assert.equal(perRepo2.path, path.join(sub2, '.orca-git-graph', 'local_two.orcg'))
  const afterCalls = host.callsOf('editor.open').slice(2) as { workspaceId: string; path: string }[]
  assert.deepEqual(
    afterCalls.map((call) => ({ workspaceId: call.workspaceId, path: call.path })),
    [
      { workspaceId: 'w-parent', path: 'modules/one/.orca-git-graph/local_one.orcg' },
      { workspaceId: 'w-parent', path: 'modules/two/.orca-git-graph/local_two.orcg' }
    ]
  )
})

test('concurrent graph.open requests are serialized and the last target wins in preview.orcg', async () => {
  const repo = initRepo()
  const workspace = {
    id: 'w1',
    kind: 'worktree',
    name: 'repo',
    projectId: 'p1',
    project: 'repo',
    path: repo,
    branch: 'refs/heads/main',
    hostId: 'local'
  }
  const seenAtOpen: string[] = []
  const host = mockHost({
    settings: {},
    results: {
      'workspace.list': { workspaces: [workspace], truncated: false },
      'project.list': { projects: [{ id: 'p1', name: 'repo', kind: 'git', hostId: 'local', path: repo }], truncated: false },
      'workspace.readContext': { workspaceId: 'w1', branch: 'refs/heads/main', displayName: 'repo', terminals: [] },
      'workspace.open': { opened: true },
      'editor.open': async (params: Record<string, unknown>) => {
        await new Promise((resolve) => setTimeout(resolve, 15))
        if (String(params.path).endsWith('.orcg')) {
          const payload = JSON.parse(fs.readFileSync(path.join(repo, String(params.path)), 'utf8')) as Record<string, unknown>
          seenAtOpen.push(String(payload.repoName))
        }
        return { opened: true }
      }
    }
  })
  const worker = await startWorker({ host })
  const open = (repoName: string, branch: string) =>
    worker.request('graph.open', {
      workspaceId: 'w1',
      repoKey: 'local::p1',
      repoName,
      hostId: 'local',
      path: repo,
      branch
    })
  const [first, second] = await Promise.all([open('first', 'main'), open('second', 'feature')])
  assert.equal(first.path, second.path)
  assert.deepEqual(seenAtOpen, ['first', 'second'])
  const finalPayload = JSON.parse(fs.readFileSync(second.path as string, 'utf8')) as Record<string, unknown>
  assert.equal(finalPayload.repoName, 'second')
  assert.equal(finalPayload.branch, 'feature')
  assert.equal(host.callsOf('editor.open').length, 2)
})

test('sc.diff returns unstaged, staged, untracked and deleted file diffs', async () => {
  const worker = await startWorker()
  const repo = initRepo()

  writeFile(repo, 'README.md', 'hello\nworld\n')
  let diff = await worker.request('sc.diff', {
    workspaceId: 'w1',
    path: repo,
    file: 'README.md',
    staged: false,
    hostId: 'local'
  })
  assert.equal(diff.status, 'M')
  assert.equal(diff.staged, false)
  assert.equal(diff.oldText, 'hello\n')
  assert.equal(diff.newText, 'hello\nworld\n')
  assert.match(diff.patch, /\+world/)

  gitOk(repo, ['add', 'README.md'])
  diff = await worker.request('sc.diff', {
    workspaceId: 'w1',
    path: repo,
    file: 'README.md',
    staged: true
  })
  assert.equal(diff.status, 'M')
  assert.equal(diff.staged, true)
  assert.equal(diff.oldText, 'hello\n')
  assert.equal(diff.newText, 'hello\nworld\n')
  assert.match(diff.patch, /\+world/)

  writeFile(repo, 'README.md', 'hello\nworld\nagain\n')
  diff = await worker.request('sc.diff', {
    workspaceId: 'w1',
    path: repo,
    file: 'README.md',
    staged: false
  })
  assert.equal(diff.oldText, 'hello\nworld\n')
  assert.equal(diff.newText, 'hello\nworld\nagain\n')
  assert.match(diff.patch, /\+again/)
  assert.equal(/\+world/.test(diff.patch), false)

  writeFile(repo, 'untracked.txt', 'one\ntwo\n')
  diff = await worker.request('sc.diff', {
    workspaceId: 'w1',
    path: repo,
    file: 'untracked.txt',
    staged: false
  })
  assert.equal(diff.status, 'U')
  assert.equal(diff.oldText, null)
  assert.equal(diff.newText, 'one\ntwo\n')
  assert.match(diff.patch, /new file mode/)
  assert.match(diff.patch, /\+one/)
  assert.match(diff.patch, /\+two/)

  writeFile(repo, 'added.txt', 'added\n')
  await worker.request('sc.stage', {
    workspaceId: 'w1',
    path: repo,
    files: ['added.txt']
  })
  diff = await worker.request('sc.diff', {
    workspaceId: 'w1',
    path: repo,
    file: 'added.txt',
    staged: true
  })
  assert.equal(diff.status, 'A')
  assert.equal(diff.oldText, null)
  assert.equal(diff.newText, 'added\n')
  assert.match(diff.patch, /\+added/)

  fs.rmSync(path.join(repo, 'tracked.txt'))
  diff = await worker.request('sc.diff', {
    workspaceId: 'w1',
    path: repo,
    file: 'tracked.txt',
    staged: false
  })
  assert.equal(diff.status, 'D')
  assert.equal(diff.oldText, 'tracked\n')
  assert.equal(diff.newText, null)
  assert.match(diff.patch, /-tracked/)

  let remoteError: unknown = null
  try {
    await worker.request('sc.diff', {
      workspaceId: 'w1',
      path: repo,
      file: 'README.md',
      staged: false,
      hostId: 'ssh:remote-server'
    })
  } catch (error) {
    remoteError = error
  }
  assert.ok(remoteError instanceof Error)
  assert.match(remoteError.message, /Remote git backend/)
})

test('sc.openDiff writes diff metadata and opens a Git Diff editor tab', async () => {
  const repo = initRepo()
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'worktree',
            name: 'repo',
            projectId: 'p1',
            project: 'repo',
            path: repo,
            branch: 'refs/heads/main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p1', name: 'repo', kind: 'git', hostId: 'local', path: repo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'refs/heads/main',
        displayName: 'repo',
        terminals: []
      },
      'workspace.open': { opened: true },
      'editor.open': { opened: true }
    }
  })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)

  const opened = await worker.request('sc.openDiff', {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    repoName: 'repo',
    path: repo,
    file: 'src/a.ts',
    staged: false,
    hostId: 'local'
  })
  assert.equal(opened.opened, true)
  assert.ok(opened.path)
  assert.equal(path.resolve(opened.path as string), path.join(repo, '.orca-git-graph', 'diffs', 'preview.orcdiff'))
  const payload = JSON.parse(fs.readFileSync(opened.path as string, 'utf8')) as Record<string, unknown>
  assert.equal(payload.kind, 'git-diff')
  assert.equal(payload.workspaceId, 'w1')
  assert.equal(payload.repoKey, 'local::p1')
  assert.equal(payload.repoName, 'repo')
  assert.equal(payload.path, repo)
  assert.equal(payload.file, 'src/a.ts')
  assert.equal(payload.staged, false)
  assert.equal(payload.hostId, 'local')
  assert.equal(payload.schema, 'orca-git-graph.diff')
  assert.equal(payload.version, 2)
  assert.equal(payload.namespace, 'local')
  assert.equal(payload.repoRoot, fs.realpathSync(repo))
  const openCall = host.callsOf('editor.open')[0] as { workspaceId: string; path: string }
  assert.equal(host.callsOf('workspace.open').length, 0)
  assert.equal(openCall.workspaceId, 'w1')
  assert.equal(openCall.path, '.orca-git-graph/diffs/preview.orcdiff')
  assert.match(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /\.orca-git-graph/)
  assert.ok(
    worker.posts.some(
      (post) =>
        post.event === 'diff.updated' &&
        (post.payload as { file?: string; staged?: boolean } | undefined)?.file === 'src/a.ts' &&
        (post.payload as { staged?: boolean } | undefined)?.staged === false
    ),
    'sc.openDiff posts diff.updated so an existing/stale diff tab refreshes'
  )

  // Staged diffs overwrite the same preview descriptor; reopening reuses the path.
  const staged = await worker.request('sc.openDiff', {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    repoName: 'repo',
    path: repo,
    file: 'src/a.ts',
    staged: true,
    hostId: 'local'
  })
  assert.equal(staged.opened, true)
  assert.equal(staged.path, opened.path, 'staged diff overwrites the same preview document')
  const stagedPayload = JSON.parse(fs.readFileSync(staged.path as string, 'utf8')) as Record<string, unknown>
  assert.equal(stagedPayload.staged, true)
  const reopened = await worker.request('sc.openDiff', {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    repoName: 'repo',
    path: repo,
    file: 'src/a.ts',
    staged: true,
    hostId: 'local'
  })
  assert.equal(reopened.path, staged.path)
  const localOpens = host.callsOf('editor.open') as { workspaceId: string; path: string }[]
  assert.equal(localOpens.length, 6, 'each diff open re-opens the tab once to activate/focus it')
  for (let i = 0; i < localOpens.length; i += 2) assert.deepEqual(localOpens[i + 1], localOpens[i])

  const missing = await worker.request('sc.openDiff', {
    workspaceId: 'missing',
    path: repo,
    file: 'README.md',
    staged: false
  })
  assert.equal(missing.opened, false)
  assert.equal(missing.reason, 'workspace not found')
})

test('sc.openDiff reuses one preview descriptor for working-tree and commit diffs and does not use native CLI tabs', async () => {
  const repo = initRepo()
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'worktree',
            name: 'repo',
            projectId: 'p1',
            project: 'repo',
            path: repo,
            branch: 'refs/heads/main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p1', name: 'repo', kind: 'git', hostId: 'local', path: repo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'refs/heads/main',
        displayName: 'repo',
        terminals: []
      },
      'workspace.open': { opened: true },
      'editor.open': { opened: true }
    }
  })
  const calls: { args: string[]; timeoutMs: number }[] = []
  const runner: OrcaCliRunner = async (args, timeoutMs) => {
    calls.push({ args, timeoutMs })
    return { ok: true, stdout: '{"ok":true}', stderr: '' }
  }
  const worker = await mountWorker(
    {
      default: (orca) => workerModule.default(orca, { fileDiffRunner: runner })
    },
    { host }
  )
  workers.push(worker)
  const baseInput = {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    repoName: 'repo',
    path: repo,
    hostId: 'local' as const
  }
  const previewPath = path.join(repo, '.orca-git-graph', 'diffs', 'preview.orcdiff')

  const untracked = await worker.request('sc.openDiff', {
    ...baseInput,
    file: 'new file.txt',
    staged: false
  })
  assert.equal(untracked.opened, true)
  assert.equal(untracked.native, undefined, 'working-tree diff uses the reusable .orcdiff tab, not native CLI')
  assert.equal(path.resolve(untracked.path as string), previewPath)
  assert.equal(calls.length, 0, 'native orca file diff CLI is not invoked for working-tree diffs')
  const untrackedPayload = JSON.parse(fs.readFileSync(previewPath, 'utf8')) as Record<string, unknown>
  assert.equal(untrackedPayload.file, 'new file.txt')
  assert.equal(untrackedPayload.staged, false)

  const staged = await worker.request('sc.openDiff', {
    ...baseInput,
    file: 'src/a.ts',
    staged: true
  })
  assert.equal(staged.opened, true)
  assert.equal(staged.native, undefined)
  assert.equal(path.resolve(staged.path as string), previewPath)
  const stagedPayload = JSON.parse(fs.readFileSync(previewPath, 'utf8')) as Record<string, unknown>
  assert.equal(stagedPayload.file, 'src/a.ts')
  assert.equal(stagedPayload.staged, true)
  assert.equal(calls.length, 0)

  const working = await worker.request('sc.openDiff', {
    ...baseInput,
    file: 'src/a.ts',
    staged: false
  })
  assert.equal(working.opened, true)
  assert.equal(path.resolve(working.path as string), previewPath)
  const workingPayload = JSON.parse(fs.readFileSync(previewPath, 'utf8')) as Record<string, unknown>
  assert.equal(workingPayload.file, 'src/a.ts')
  assert.equal(workingPayload.staged, false)

  // Commit ranges reuse the same preview document and keep exact base/commit data.
  const first = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  writeFile(repo, 'README.md', 'hello again\n')
  gitOk(repo, ['add', 'README.md'])
  gitOk(repo, ['commit', '-q', '-m', 'second'])
  const second = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  const commitOpen = await worker.request('sc.openDiff', {
    ...baseInput,
    file: 'README.md',
    staged: false,
    base: first,
    commit: second
  })
  assert.equal(commitOpen.opened, true)
  assert.equal(commitOpen.native, undefined)
  assert.equal(path.resolve(commitOpen.path as string), previewPath)
  const commitPayload = JSON.parse(fs.readFileSync(previewPath, 'utf8')) as Record<string, unknown>
  assert.equal(commitPayload.file, 'README.md')
  assert.equal(commitPayload.base, first)
  assert.equal(commitPayload.commit, second)
  assert.equal(calls.length, 0)

  const editorCalls = host.callsOf('editor.open') as { workspaceId: string; path: string }[]
  assert.equal(editorCalls.length, 8, 'each of the 4 diff opens is opened and re-opened to focus it')
  for (let i = 0; i < editorCalls.length; i += 2) {
    assert.equal(editorCalls[i].path, '.orca-git-graph/diffs/preview.orcdiff')
    assert.deepEqual(editorCalls[i + 1], editorCalls[i])
  }
  assert.equal(fs.readdirSync(path.join(repo, '.orca-git-graph', 'diffs')).length, 1, 'only preview.orcdiff is created')
  assert.match(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /\.orca-git-graph/)
})
test('sc.openDiff serializes rapid concurrent clicks onto one preview descriptor and ordered refresh events', async () => {
  const repo = initRepo()
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'worktree',
            name: 'repo',
            projectId: 'p1',
            project: 'repo',
            path: repo,
            branch: 'refs/heads/main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p1', name: 'repo', kind: 'git', hostId: 'local', path: repo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'refs/heads/main',
        displayName: 'repo',
        terminals: []
      },
      'editor.open': async () => {
        await new Promise((resolve) => setTimeout(resolve, 12))
        return { opened: true }
      }
    }
  })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)
  const base = { workspaceId: 'w1', repoKey: 'local::p1', repoName: 'repo', path: repo, hostId: 'local' as const }
  const [a, b, c] = await Promise.all([
    worker.request('sc.openDiff', { ...base, file: 'src/a.ts', staged: false }),
    worker.request('sc.openDiff', { ...base, file: 'src/b.ts', staged: false }),
    worker.request('sc.openDiff', { ...base, file: 'src/c.ts', staged: true })
  ])
  const previewPath = path.join(repo, '.orca-git-graph', 'diffs', 'preview.orcdiff')
  for (const result of [a, b, c]) {
    assert.equal(result.opened, true)
    assert.equal(path.resolve(result.path as string), previewPath)
  }
  const finalPayload = JSON.parse(fs.readFileSync(previewPath, 'utf8')) as Record<string, unknown>
  assert.equal(finalPayload.file, 'src/c.ts', 'last queued click wins on the single preview descriptor')
  assert.equal(finalPayload.staged, true)
  const events = worker.posts
    .filter((post) => post.event === 'diff.updated')
    .map((post) => (post.payload as { file?: string } | undefined)?.file)
  assert.deepEqual(events, ['src/a.ts', 'src/b.ts', 'src/c.ts'], 'refresh events follow click order')
  const editorCalls = host.callsOf('editor.open') as { workspaceId: string; path: string }[]
  assert.equal(editorCalls.length, 6)
  assert.ok(editorCalls.every((call) => call.path === '.orca-git-graph/diffs/preview.orcdiff'))
  assert.equal(fs.readdirSync(path.dirname(previewPath)).length, 1)
})

test('sc.openDiff keeps using the stable preview path when the tab is moved to a split group', async () => {
  const repo = initRepo()
  const previewRel = '.orca-git-graph/diffs/preview.orcdiff'
  type OpenTab = { path: string; group: 'left' | 'right'; active: boolean }
  const tabs: OpenTab[] = []
  let activeGroup: 'left' | 'right' = 'left'
  const editorOpen = (input: { workspaceId: string; path: string }) => {
    assert.equal(input.workspaceId, 'w1')
    assert.equal(input.path, previewRel)
    // Model Orca 1.4.323 openFile semantics: target the active editor group.
    // If the same file exists only in another (split) group, open a new tab here.
    const inGroup = tabs.find((tab) => tab.group === activeGroup && tab.path === input.path)
    for (const tab of tabs) tab.active = false
    if (inGroup) {
      inGroup.active = true
      return { opened: true }
    }
    tabs.push({ path: input.path, group: activeGroup, active: true })
    return { opened: true }
  }
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'worktree',
            name: 'repo',
            projectId: 'p1',
            project: 'repo',
            path: repo,
            branch: 'refs/heads/main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p1', name: 'repo', kind: 'git', hostId: 'local', path: repo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'refs/heads/main',
        displayName: 'repo',
        terminals: []
      },
      'editor.open': editorOpen
    }
  })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)
  const base = { workspaceId: 'w1', repoKey: 'local::p1', repoName: 'repo', path: repo, hostId: 'local' as const }

  const first = await worker.request('sc.openDiff', { ...base, file: 'src/a.ts', staged: false })
  assert.equal(first.opened, true)
  assert.equal(tabs.length, 1)
  assert.equal(tabs[0].group, 'left')

  // User moves the reused preview tab to a right split group and stays in the left group.
  tabs[0].group = 'right'
  tabs[0].active = false
  activeGroup = 'left'

  const second = await worker.request('sc.openDiff', { ...base, file: 'src/b.ts', staged: false })
  assert.equal(second.opened, true)
  assert.equal(path.resolve(second.path as string), path.join(repo, ...previewRel.split('/')))
  const leftTabs = tabs.filter((tab) => tab.group === 'left')
  const rightTabs = tabs.filter((tab) => tab.group === 'right')
  assert.equal(leftTabs.length, 1, 'a new preview tab opens in the current group')
  assert.equal(rightTabs.length, 1, 'the moved split tab is still present')
  assert.equal(leftTabs[0].active, true, 'focus stays on the new tab in the current group')
  assert.equal(rightTabs[0].active, false, 'the moved split tab is not hijacked/focused')
  assert.ok(tabs.every((tab) => tab.path === previewRel), 'both groups point at the stable preview descriptor')
  const payload = JSON.parse(fs.readFileSync(path.join(repo, ...previewRel.split('/')), 'utf8')) as Record<string, unknown>
  assert.equal(payload.file, 'src/b.ts')
})
test('meta.workspaces scopes to focused workspace project, working workers and explicit repo', async () => {
  const alphaRoot = tmpDir('gitgraph-alpha-')
  const alphaFeat = tmpDir('gitgraph-alpha-feat-')
  const betaRoot = tmpDir('gitgraph-beta-')
  const botRoot = tmpDir('gitgraph-bot-')
  const workspaces = [
    {
      id: 'w1',
      kind: 'worktree',
      name: 'alpha',
      projectId: 'p1',
      project: 'alpha',
      path: alphaRoot,
      branch: 'refs/heads/main',
      hostId: 'local',
      status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
    },
    {
      id: 'w2',
      kind: 'worktree',
      name: 'alpha-feat',
      projectId: 'p1',
      project: 'alpha',
      path: alphaFeat,
      branch: 'refs/heads/feat',
      hostId: 'local',
      status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1 }
    },
    {
      id: 'w3',
      kind: 'worktree',
      name: 'beta',
      projectId: 'p2',
      project: 'beta',
      path: betaRoot,
      branch: 'refs/heads/main',
      hostId: 'local',
      status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
    },
    {
      id: 'bot',
      kind: 'folder',
      name: 'bot',
      projectId: null,
      project: null,
      path: botRoot,
      branch: null,
      hostId: null
    }
  ]
  const projects = [
    { id: 'p1', name: 'alpha', kind: 'git', hostId: 'local', path: alphaRoot },
    { id: 'p2', name: 'beta', kind: 'git', hostId: 'local', path: betaRoot }
  ]

  const host = mockHost({
    results: {
      'workspace.list': { workspaces, truncated: false },
      'project.list': { projects, truncated: false },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'refs/heads/main',
        displayName: 'alpha',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)

  const scoped = await worker.request('meta.workspaces')
  assert.equal(scoped.scope, 'project')
  assert.equal(scoped.focusedWorkspaceId, 'w1')
  assert.deepEqual(
    scoped.repos.map((repo) => repo.name),
    ['alpha']
  )
  assert.equal(scoped.repos[0].worktrees.length, 2)
  assert.equal(scoped.repos[0].worktrees[0].isMain, true)
  assert.equal(scoped.repos[0].main?.id, 'w1')
  assert.equal(scoped.repos[0].worktrees.find((wt) => wt.id === 'w2')?.isActive, false)

  const explicit = await worker.request('meta.workspaces', { repoKey: 'local::p2' })
  assert.equal(explicit.scope, 'explicit')
  assert.deepEqual(
    explicit.repos.map((repo) => repo.name),
    ['beta']
  )

  const host2 = mockHost({
    results: {
      'workspace.list': { workspaces, truncated: false },
      'project.list': { projects, truncated: false },
      'workspace.readContext': {
        workspaceId: 'bot',
        branch: '',
        displayName: 'bot',
        terminals: []
      }
    }
  })
  const worker2 = await mountWorker(workerModule, { host: host2 })
  workers.push(worker2)
  const workerScoped = await worker2.request('meta.workspaces')
  assert.equal(workerScoped.scope, 'working')
  assert.deepEqual(
    workerScoped.repos.map((repo) => repo.name),
    ['alpha']
  )
  assert.equal(workerScoped.repos[0].worktrees.length, 2)
  assert.equal(workerScoped.repos[0].worktrees[0].isMain, true)
  assert.equal(workerScoped.repos[0].main?.id, 'w1')

  const recentWorkspaces = workspaces.map((workspace) => ({
    ...workspace,
    status: workspace.status
      ? {
          ...workspace.status,
          state: 'inactive',
          lastActivityAt:
            workspace.id === 'w2' ? 50 : workspace.id === 'w3' ? 20 : workspace.id === 'w1' ? 10 : null
        }
      : undefined
  }))
  const host3 = mockHost({
    results: {
      'workspace.list': { workspaces: recentWorkspaces, truncated: false },
      'project.list': { projects, truncated: false },
      'workspace.readContext': {
        workspaceId: 'bot',
        branch: '',
        displayName: 'bot',
        terminals: []
      }
    }
  })
  const worker3 = await mountWorker(workerModule, { host: host3 })
  workers.push(worker3)
  const recentScoped = await worker3.request('meta.workspaces')
  assert.equal(recentScoped.scope, 'recent')
  assert.equal(recentScoped.focusedWorkspaceId, 'w2')
  assert.deepEqual(
    recentScoped.repos.map((repo) => repo.name),
    ['alpha']
  )
  assert.equal(recentScoped.repos[0].worktrees.length, 2)
  assert.equal(recentScoped.repos[0].worktrees[0].isMain, true)
  assert.equal(recentScoped.repos[0].main?.id, 'w1')
})

test('revealInEditor switches workspace when focus differs and reports editor failures', async () => {
  const repo1 = initRepo()
  const repo2 = initRepo()
  const baseResults = {
    'workspace.list': {
      workspaces: [
        {
          id: 'w1',
          kind: 'worktree',
          name: 'repo1',
          projectId: 'p1',
          project: 'repo1',
          path: repo1,
          branch: 'refs/heads/main',
          hostId: 'local'
        },
        {
          id: 'w2',
          kind: 'worktree',
          name: 'repo2',
          projectId: 'p2',
          project: 'repo2',
          path: repo2,
          branch: 'refs/heads/main',
          hostId: 'local'
        }
      ],
      truncated: false
    },
    'project.list': {
      projects: [
        { id: 'p1', name: 'repo1', kind: 'git', hostId: 'local', path: repo1 },
        { id: 'p2', name: 'repo2', kind: 'git', hostId: 'local', path: repo2 }
      ],
      truncated: false
    },
    'workspace.readContext': {
      workspaceId: 'w2',
      branch: 'refs/heads/main',
      displayName: 'repo2',
      terminals: []
    },
    'workspace.open': { opened: true },
    'editor.open': { opened: true }
  }
  const host = mockHost({ results: baseResults })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)

  const opened = await worker.request('sc.openDiff', {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    repoName: 'repo1',
    path: repo1,
    file: 'README.md',
    staged: false,
    hostId: 'local'
  })
  assert.equal(opened.opened, true)
  assert.equal(host.callsOf('workspace.open').length, 1)
  assert.equal((host.callsOf('workspace.open')[0] as { workspaceId: string }).workspaceId, 'w1')
  const openIdx = host.calls.findIndex((call) => call.method === 'workspace.open')
  const editorIdx = host.calls.findIndex((call) => call.method === 'editor.open')
  assert.ok(openIdx >= 0 && editorIdx > openIdx, 'workspace.open must run before editor.open')

  const failingHost = mockHost({
    results: {
      ...baseResults,
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'refs/heads/main',
        displayName: 'repo1',
        terminals: []
      },
      'editor.open': () => {
        throw hostError('action_failed', 'editor unavailable')
      }
    }
  })
  const failingWorker = await mountWorker(workerModule, { host: failingHost })
  workers.push(failingWorker)
  const failed = await failingWorker.request('sc.openDiff', {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    repoName: 'repo1',
    path: repo1,
    file: 'README.md',
    staged: false,
    hostId: 'local'
  })
  assert.equal(failed.opened, false)
  assert.match(failed.reason ?? '', /editor unavailable/)
})

test('meta.workspaces filters ssh/runtime and missing local paths and prompts for a remote focus', async () => {
  const localRepo = tmpDir('gitgraph-local-')
  const localLinked = tmpDir('gitgraph-linked-')
  const missingLocal = path.join(localRepo, 'does-not-exist')
  const workspaces = [
    {
      id: 'w-local',
      kind: 'worktree',
      name: 'repo',
      projectId: 'p-local',
      project: 'repo',
      path: localRepo,
      branch: 'refs/heads/main',
      hostId: 'local',
      status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
    },
    {
      id: 'w-linked',
      kind: 'worktree',
      name: 'linked',
      projectId: 'p-local',
      project: 'repo',
      path: localLinked,
      branch: 'refs/heads/feat',
      hostId: 'local',
      status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
    },
    {
      id: 'w-missing',
      kind: 'worktree',
      name: 'missing',
      projectId: 'p-local',
      project: 'repo',
      path: missingLocal,
      branch: 'refs/heads/missing',
      hostId: 'local',
      status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
    },
    {
      id: 'w-ssh',
      kind: 'worktree',
      name: 'ssh-repo',
      projectId: 'p-local',
      project: 'repo',
      path: localRepo,
      branch: 'refs/heads/main',
      hostId: 'ssh:remote-server',
      status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1 }
    },
    {
      id: 'w-runtime',
      kind: 'worktree',
      name: 'runtime-repo',
      projectId: 'p-runtime',
      project: 'runtime-repo',
      path: '/remote/runtime',
      branch: 'refs/heads/main',
      hostId: 'runtime:box',
      status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1 }
    }
  ]
  const projects = [
    { id: 'p-local', name: 'repo', kind: 'git', hostId: 'local', path: localRepo },
    { id: 'p-runtime', name: 'runtime-repo', kind: 'git', hostId: 'runtime:box', path: '/remote/runtime' }
  ]
  const baseResults = {
    'workspace.list': { workspaces, truncated: false },
    'project.list': { projects, truncated: false }
  }
  const makeWorker = async (readContext: Record<string, unknown>) => {
    const host = mockHost({
      results: {
        ...baseResults,
        'workspace.readContext': readContext
      }
    })
    const worker = await mountWorker(workerModule, { host })
    workers.push(worker)
    return { host, worker }
  }

  const local = await makeWorker({
    workspaceId: 'w-local',
    branch: 'refs/heads/main',
    displayName: 'repo',
    terminals: []
  })
  const scoped = await local.worker.request('meta.workspaces')
  assert.equal(scoped.scope, 'project')
  assert.deepEqual(
    scoped.repos.map((repo) => repo.name),
    ['repo']
  )
  assert.deepEqual(
    scoped.repos[0].worktrees.map((wt) => wt.id).sort(),
    ['w-linked', 'w-local']
  )
  assert.equal(
    scoped.repos[0].worktrees.some((wt) => ['w-missing', 'w-ssh', 'w-runtime'].includes(wt.id)),
    false
  )

  const explicitRemote = await local.worker.request('meta.workspaces', {
    repoKey: 'ssh:remote-server::p-local'
  })
  assert.equal(explicitRemote.scope, 'remote-host')
  assert.equal(explicitRemote.remoteHostId, 'ssh:remote-server')
  assert.deepEqual(explicitRemote.repos, [])
  assert.match(explicitRemote.notice ?? '', /此工作区由 ssh:remote-server 托管/)
  assert.match(explicitRemote.notice ?? '', /请在 ssh:remote-server 的 Orca 安装并启用 git-graph/)
  assert.match(explicitRemote.notice ?? '', /当前 Orca 版本暂不支持跨主机插件 UI/)

  const ssh = await makeWorker({
    workspaceId: 'w-ssh',
    branch: 'refs/heads/main',
    displayName: 'ssh-repo',
    terminals: []
  })
  const sshMeta = await ssh.worker.request('meta.workspaces')
  assert.equal(sshMeta.scope, 'remote-host')
  assert.equal(sshMeta.remoteHostId, 'ssh:remote-server')
  assert.deepEqual(sshMeta.repos, [])
  assert.match(sshMeta.notice ?? '', /此工作区由 ssh:remote-server 托管/)
  assert.match(sshMeta.notice ?? '', /当前 Orca 版本暂不支持跨主机插件 UI/)

  const runtime = await makeWorker({
    workspaceId: 'w-runtime',
    branch: 'refs/heads/main',
    displayName: 'runtime-repo',
    terminals: []
  })
  const runtimeMeta = await runtime.worker.request('meta.workspaces')
  assert.equal(runtimeMeta.scope, 'remote-host')
  assert.equal(runtimeMeta.remoteHostId, 'runtime:box')
  assert.deepEqual(runtimeMeta.repos, [])
  assert.match(runtimeMeta.notice ?? '', /请在 runtime:box 的 Orca 安装并启用 git-graph/)
  assert.match(runtimeMeta.notice ?? '', /当前 Orca 版本暂不支持跨主机插件 UI/)
})

test('graph.open and sc.openDiff reject remote and missing local workspace paths', async () => {
  const localRoot = tmpDir('gitgraph-guard-')
  const missingPath = path.join(localRoot, 'missing-worktree')
  const remotePath = path.join(localRoot, 'remote-repo')
  const workspaces = [
    {
      id: 'w-remote',
      kind: 'worktree',
      name: 'remote',
      projectId: 'p-remote',
      project: 'remote',
      path: remotePath,
      branch: 'refs/heads/main',
      hostId: 'ssh:remote-server'
    },
    {
      id: 'w-missing-local',
      kind: 'worktree',
      name: 'missing',
      projectId: 'p-local',
      project: 'local',
      path: missingPath,
      branch: 'refs/heads/main',
      hostId: 'local'
    }
  ]
  const projects = [
    { id: 'p-remote', name: 'remote', kind: 'git', hostId: 'ssh:remote-server', path: remotePath },
    { id: 'p-local', name: 'local', kind: 'git', hostId: 'local', path: missingPath }
  ]
  const host = mockHost({
    results: {
      'workspace.list': { workspaces, truncated: false },
      'project.list': { projects, truncated: false },
      'workspace.readContext': {
        workspaceId: 'w-remote',
        branch: 'refs/heads/main',
        displayName: 'remote',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)

  const remoteGraph = await worker.request('graph.open', {
    workspaceId: 'w-remote',
    repoKey: 'ssh:remote-server::p-remote',
    repoName: 'remote',
    hostId: 'ssh:remote-server',
    path: remotePath,
    branch: 'main'
  })
  assert.equal(remoteGraph.opened, false)
  assert.match(remoteGraph.reason ?? '', /此工作区由 ssh:remote-server 托管/)
  assert.match(remoteGraph.reason ?? '', /请在 ssh:remote-server 的 Orca 安装并启用 git-graph/)
  assert.match(remoteGraph.reason ?? '', /当前 Orca 版本暂不支持跨主机插件 UI/)

  const remoteDiff = await worker.request('sc.openDiff', {
    workspaceId: 'w-remote',
    repoKey: 'ssh:remote-server::p-remote',
    repoName: 'remote',
    path: remotePath,
    file: 'src/a.ts',
    staged: false,
    hostId: 'ssh:remote-server'
  })
  assert.equal(remoteDiff.opened, false)
  assert.match(remoteDiff.reason ?? '', /请在 ssh:remote-server 的 Orca 安装并启用 git-graph/)
  assert.match(remoteDiff.reason ?? '', /当前 Orca 版本暂不支持跨主机插件 UI/)

  const missingDiff = await worker.request('sc.openDiff', {
    workspaceId: 'w-missing-local',
    repoKey: 'local::p-local',
    repoName: 'local',
    path: missingPath,
    file: 'src/a.ts',
    staged: false,
    hostId: 'local'
  })
  assert.equal(missingDiff.opened, false)
  assert.match(missingDiff.reason ?? '', /not available on this host/)

  assert.equal(host.callsOf('workspace.open').length, 0)
  assert.equal(host.callsOf('editor.open').length, 0)
  assert.equal(fs.existsSync(remotePath), false)
  assert.equal(fs.existsSync(missingPath), false)
})

test('write operations and metadata writes reject remote hosts and missing local paths', async () => {
  const repo = initRepo()
  const missing = path.join(tmpDir('gitgraph-missing-'), 'does-not-exist')
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'worktree',
            name: 'repo',
            projectId: 'p1',
            project: 'repo',
            path: repo,
            branch: 'refs/heads/main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p1', name: 'repo', kind: 'git', hostId: 'local', path: repo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'refs/heads/main',
        displayName: 'repo',
        terminals: []
      },
      'workspace.open': { opened: true },
      'editor.open': { opened: true }
    }
  })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)

  // Remote hostId is rejected by write operations before any local git spawn.
  const remoteOp = await worker.request('git.op', {
    path: repo,
    action: 'create-branch',
    name: 'remote-branch',
    hostId: 'ssh:remote-server'
  })
  assert.equal(remoteOp.ok, false)
  assert.match(remoteOp.reason ?? '', /此工作区由 ssh:remote-server 托管/)
  assert.match(remoteOp.reason ?? '', /当前 Orca 版本暂不支持跨主机插件 UI/)
  assert.equal(gitOk(repo, ['branch', '--list', 'remote-branch']).trim(), '')

  const remoteCommit = await worker.request('sc.commit', {
    workspaceId: 'w1',
    path: repo,
    message: 'must not commit',
    mode: 'all',
    hostId: 'runtime:box'
  })
  assert.equal(remoteCommit.committed, false)
  assert.match(remoteCommit.reason ?? '', /此工作区由 runtime:box 托管/)

  const remoteStage = await worker.request('sc.stage', {
    workspaceId: 'w1',
    path: repo,
    hostId: 'ssh:remote-server'
  })
  assert.equal(remoteStage.ok, false)
  assert.match(remoteStage.reason ?? '', /当前 Orca 版本暂不支持跨主机插件 UI/)

  // Missing local paths are rejected without spawning git or writing metadata.
  const missingCommit = await worker.request('sc.commit', {
    workspaceId: 'w1',
    path: missing,
    message: 'must not commit',
    mode: 'all',
    hostId: 'local'
  })
  assert.equal(missingCommit.committed, false)
  assert.match(missingCommit.reason ?? '', /not available on this host/)

  const missingOp = await worker.request('git.op', {
    path: missing,
    action: 'fetch',
    hostId: 'local'
  })
  assert.equal(missingOp.ok, false)
  assert.match(missingOp.reason ?? '', /not available on this host/)

  const missingData = await worker.request('sc.data', {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    path: missing,
    hostId: 'local'
  })
  assert.equal(missingData.changes.length, 0)
  assert.match(missingData.error ?? '', /not available on this host/)

  const missingGraph = await worker.request('graph.data', {
    repoKey: 'local::p1',
    repoName: 'repo',
    path: missing,
    hostId: 'local'
  })
  assert.deepEqual(missingGraph.commits, [])
  assert.match(missingGraph.error ?? '', /not available on this host/)

  // Even with a local workspace row, a remote input hostId cannot write metadata.
  const remoteGraphOpen = await worker.request('graph.open', {
    workspaceId: 'w1',
    repoKey: 'ssh:remote-server::p1',
    repoName: 'repo',
    hostId: 'ssh:remote-server',
    path: repo,
    branch: 'main'
  })
  assert.equal(remoteGraphOpen.opened, false)
  assert.match(remoteGraphOpen.reason ?? '', /当前 Orca 版本暂不支持跨主机插件 UI/)

  const remoteDiffOpen = await worker.request('sc.openDiff', {
    workspaceId: 'w1',
    repoKey: 'ssh:remote-server::p1',
    repoName: 'repo',
    hostId: 'ssh:remote-server',
    path: repo,
    file: 'a.txt',
    staged: false
  })
  assert.equal(remoteDiffOpen.opened, false)
  assert.match(remoteDiffOpen.reason ?? '', /当前 Orca 版本暂不支持跨主机插件 UI/)

  assert.equal(fs.existsSync(path.join(repo, '.orca-git-graph')), false)
  assert.equal(fs.existsSync(missing), false)
  assert.equal(host.callsOf('editor.open').length, 0)
  assert.equal(host.callsOf('workspace.open').length, 0)
})

test('worker sc.diff/sc.openDiff support commit base/commit descriptors and root commits locally', async () => {
  const repo = initRepo()
  const first = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  const second = commitFile(repo, 'README.md', 'hello\nsecond\n', 'second commit')
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'worktree',
            name: 'repo',
            projectId: 'p1',
            project: 'repo',
            path: repo,
            branch: 'refs/heads/main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p1', name: 'repo', kind: 'git', hostId: 'local', path: repo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'refs/heads/main',
        displayName: 'repo',
        terminals: []
      },
      'editor.open': { opened: true }
    }
  })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)
  const base = { workspaceId: 'w1', path: repo, hostId: 'local' as const }

  const rootDiff = await worker.request('sc.diff', {
    ...base,
    file: 'README.md',
    staged: false,
    base: null,
    commit: first
  })
  assert.equal(rootDiff.status, 'A')
  assert.equal(rootDiff.oldText, null)
  assert.equal(rootDiff.newText, 'hello\n')

  const commitDiff = await worker.request('sc.diff', {
    ...base,
    file: 'README.md',
    staged: false,
    base: first,
    commit: second
  })
  assert.equal(commitDiff.status, 'M')
  assert.equal(commitDiff.oldText, 'hello\n')
  assert.equal(commitDiff.newText, 'hello\nsecond\n')
  assert.match(commitDiff.patch, /\+second/)

  const commitOpen = await worker.request('sc.openDiff', {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    repoName: 'repo',
    path: repo,
    file: 'README.md',
    staged: false,
    base: first,
    commit: second,
    hostId: 'local'
  })
  assert.equal(commitOpen.opened, true)
  assert.equal(path.resolve(commitOpen.path ?? ''), path.join(repo, '.orca-git-graph', 'diffs', 'preview.orcdiff'))
  const written = JSON.parse(fs.readFileSync(commitOpen.path!, 'utf8')) as Record<string, unknown>
  assert.equal(written.kind, 'git-diff')
  assert.equal(written.file, 'README.md')
  assert.equal(written.base, first)
  assert.equal(written.commit, second)
  const editorCalls = host.callsOf('editor.open') as { workspaceId: string; path: string }[]
  assert.equal(editorCalls[0].workspaceId, 'w1')
  assert.equal(editorCalls[0].path, '.orca-git-graph/diffs/preview.orcdiff')
  assert.equal(host.callsOf('workspace.open').length, 0)

  // Working-tree/untracked descriptor overwrites the same preview document and carries no commit scope.
  writeFile(repo, 'untracked.txt', 'fresh\n')
  const untrackedOpen = await worker.request('sc.openDiff', {
    workspaceId: 'w1',
    repoKey: 'local::p1',
    repoName: 'repo',
    path: repo,
    file: 'untracked.txt',
    staged: false,
    hostId: 'local'
  })
  assert.equal(untrackedOpen.opened, true)
  const untrackedDoc = JSON.parse(fs.readFileSync(untrackedOpen.path!, 'utf8')) as Record<string, unknown>
  assert.equal(untrackedDoc.commit, undefined)
  assert.equal(untrackedDoc.base, undefined)
  assert.equal(path.resolve(untrackedOpen.path ?? ''), path.resolve(commitOpen.path ?? ''))
})

test('git.userDetails reads and saves local git user.name/user.email and rejects unsafe values', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const read = await worker.request('git.userDetails', { path: repo, scope: 'local' })
  assert.equal(read.ok, true)
  assert.equal(read.userName, 'Test User')
  assert.equal(read.userEmail, 'test@example.com')
  const saved = await worker.request('git.userDetails', {
    path: repo,
    scope: 'local',
    userName: 'New Name',
    userEmail: 'new@example.com',
    save: true
  })
  assert.equal(saved.ok, true)
  assert.equal(saved.userName, 'New Name')
  assert.equal(saved.userEmail, 'new@example.com')
  assert.equal(gitOk(repo, ['config', '--local', '--get', 'user.name']).trim(), 'New Name')
  assert.equal(gitOk(repo, ['config', '--local', '--get', 'user.email']).trim(), 'new@example.com')
  const bad = await worker.request('git.userDetails', {
    path: repo,
    scope: 'local',
    userName: '-bad',
    save: true
  })
  assert.equal(bad.ok, false)
  assert.equal(gitOk(repo, ['config', '--local', '--get', 'user.name']).trim(), 'New Name')
})

test('source control commit supports amending the current HEAD commit', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  const initial = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  writeFile(repo, 'extra.txt', 'extra\n')
  gitOk(repo, ['add', 'extra.txt'])
  const result = await worker.request('sc.commit', {
    workspaceId: '',
    path: repo,
    hostId: 'local',
    message: 'amended commit',
    mode: 'staged',
    amend: true
  })
  assert.equal(result.committed, true)
  assert.notEqual(result.hash, initial)
  assert.equal(gitOk(repo, ['rev-list', '--count', 'HEAD']).trim(), '1')
  assert.equal(gitOk(repo, ['log', '-1', '--format=%s']).trim(), 'amended commit')
  assert.match(gitOk(repo, ['show', '--name-only', '--format=', 'HEAD']), /extra\.txt/)
})

test('local session includes nested repositories inside the focused workspace', async () => {
  const outer = initRepo()
  const nested = path.join(outer, 'sample-sdk')
  fs.mkdirSync(nested, { recursive: true })
  gitOk(nested, ['init', '-q', '-b', 'main'])
  gitOk(nested, ['config', 'user.name', 'Test User'])
  gitOk(nested, ['config', 'user.email', 'test@example.com'])
  writeFile(nested, 'lib.txt', 'nested\n')
  gitOk(nested, ['add', '-A'])
  gitOk(nested, ['commit', '-q', '-m', 'nested commit'])
  writeFile(nested, 'lib.txt', 'nested changed\n')
  const workspaces = [
    {
      id: 'w-outer',
      kind: 'worktree',
      name: 'outer',
      projectId: 'p-outer',
      project: 'outer',
      path: outer,
      branch: 'refs/heads/main',
      hostId: 'local',
      status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
    }
  ]
  const projects = [{ id: 'p-outer', name: 'outer', kind: 'git', hostId: 'local', path: outer }]
  const host = mockHost({
    results: {
      'workspace.list': { workspaces, truncated: false },
      'project.list': { projects, truncated: false },
      'workspace.readContext': {
        workspaceId: 'w-outer',
        branch: 'refs/heads/main',
        displayName: 'outer',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)
  const meta = await worker.request('meta.workspaces', { scope: 'session' })
  const names = meta.repos.map((repo) => repo.name)
  assert.ok(names.includes('outer'), 'focused repo present: ' + names.join(','))
  assert.ok(names.includes('sample-sdk'), 'nested repo present: ' + names.join(','))
  const nestedRepo = meta.repos.find((repo) => repo.name === 'sample-sdk')!
  const nestedWt = nestedRepo.worktrees[0]
  assert.match(nestedWt.id, /^nested-local:/)
  assert.equal(nestedRepo.relevance, 'nested')
  assert.equal(nestedWt.dirtyCount, 1)
  const sc = await worker.request('sc.data', {
    workspaceId: nestedWt.id,
    repoKey: nestedRepo.key,
    repoName: 'sample-sdk',
    path: nestedRepo.path,
    hostId: 'local'
  })
  assert.equal(sc.error, undefined)
  assert.equal(sc.changes.length, 1)
  assert.equal(sc.changes[0].path, 'lib.txt')

  // L1: the worker status bar count is scoped to the returned main repositories.
  await new Promise((resolve) => setTimeout(resolve, 90))
  const statusCalls = host.callsOf('statusBar.update') as Array<{ id?: string; text?: string }>
  const lastStatus = statusCalls[statusCalls.length - 1]
  const expectedTotal = meta.repos.reduce((sum, repo) => sum + (repo.totalChanges ?? 0), 0)
  assert.equal(
    lastStatus?.text,
    expectedTotal > 0 ? `Source Control (${expectedTotal})` : 'Source Control',
    'status bar reports the scoped total'
  )
})


test('local nested repo diff descriptor uses the owning parent preview tab', async () => {
  const outer = initRepo()
  const nested = path.join(outer, 'sample-sdk')
  fs.mkdirSync(nested, { recursive: true })
  gitOk(nested, ['init', '-q', '-b', 'main'])
  gitOk(nested, ['config', 'user.name', 'Test User'])
  gitOk(nested, ['config', 'user.email', 'test@example.com'])
  writeFile(nested, 'lib.txt', 'nested\n')
  gitOk(nested, ['add', '-A'])
  gitOk(nested, ['commit', '-q', '-m', 'nested commit'])
  writeFile(nested, 'lib.txt', 'nested changed\n')
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-outer',
            kind: 'worktree',
            name: 'outer',
            projectId: 'p-outer',
            project: 'outer',
            path: outer,
            branch: 'refs/heads/main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p-outer', name: 'outer', kind: 'git', hostId: 'local', path: outer }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w-outer',
        branch: 'refs/heads/main',
        displayName: 'outer',
        terminals: []
      },
      'editor.open': { opened: true }
    }
  })
  const worker = await mountWorker(workerModule, { host })
  workers.push(worker)
  const meta = await worker.request('meta.workspaces', { scope: 'session' })
  const nestedRepo = meta.repos.find((repo) => repo.name === 'sample-sdk')!
  const nestedWt = nestedRepo.worktrees[0]
  const input = {
    workspaceId: nestedWt.id,
    repoKey: nestedRepo.key,
    repoName: nestedRepo.name,
    path: nestedRepo.path,
    hostId: 'local' as const
  }
  const first = await worker.request('sc.openDiff', { ...input, file: 'lib.txt', staged: false })
  assert.equal(first.opened, true)
  const previewPath = path.join(outer, '.orca-git-graph', 'diffs', 'preview.orcdiff')
  assert.equal(path.resolve(first.path as string), previewPath)
  const payload = JSON.parse(fs.readFileSync(previewPath, 'utf8')) as Record<string, unknown>
  assert.equal(payload.path, nestedRepo.path)
  assert.equal(payload.repoRoot, fs.realpathSync(nested))
  assert.equal(payload.file, 'lib.txt')
  assert.equal(fs.existsSync(path.join(nested, '.orca-git-graph')), false, 'nested repo does not get its own preview metadata')
  writeFile(nested, 'other.txt', 'other\n')
  const second = await worker.request('sc.openDiff', { ...input, file: 'other.txt', staged: false })
  assert.equal(second.opened, true)
  assert.equal(path.resolve(second.path as string), previewPath)
  const overwritten = JSON.parse(fs.readFileSync(previewPath, 'utf8')) as Record<string, unknown>
  assert.equal(overwritten.file, 'other.txt')
  assert.equal(fs.readdirSync(path.dirname(previewPath)).length, 1)
  const editorCalls = host.callsOf('editor.open') as Array<{ workspaceId: string; path: string }>
  assert.equal(editorCalls.length, 4)
  assert.ok(editorCalls.every((call) => call.workspaceId === 'w-outer' && call.path === '.orca-git-graph/diffs/preview.orcdiff'))

  await worker.request('preview.config', { reuseDiffTab: false })
  const uniqueFirst = await worker.request('sc.openDiff', { ...input, file: 'lib.txt', staged: false })
  const uniqueSecond = await worker.request('sc.openDiff', { ...input, file: 'other.txt', staged: false })
  assert.equal(uniqueFirst.opened, true)
  assert.equal(uniqueSecond.opened, true)
  assert.notEqual(uniqueFirst.path, uniqueSecond.path)
  assert.notEqual(path.resolve(uniqueFirst.path as string), previewPath)
  assert.ok(path.resolve(uniqueFirst.path as string).startsWith(path.join(fs.realpathSync(nested), '.orca-git-graph', 'diffs') + path.sep))
  assert.equal(fs.existsSync(uniqueFirst.path as string), true)
  assert.equal(fs.existsSync(uniqueSecond.path as string), true)
  assert.equal((JSON.parse(fs.readFileSync(uniqueFirst.path as string, 'utf8')) as Record<string, unknown>).file, 'lib.txt')
  assert.equal((JSON.parse(fs.readFileSync(uniqueSecond.path as string, 'utf8')) as Record<string, unknown>).file, 'other.txt')
  const uniqueEditorCalls = host.callsOf('editor.open').slice(4) as Array<{ workspaceId: string; path: string }>
  assert.equal(uniqueEditorCalls.length, 4)
  assert.ok(
    uniqueEditorCalls.every(
      (call) =>
        call.workspaceId === 'w-outer' &&
        call.path.startsWith('sample-sdk/.orca-git-graph/diffs/') &&
        call.path.endsWith('.orcdiff') &&
        !call.path.endsWith('preview.orcdiff')
    )
  )
  assert.notEqual(uniqueEditorCalls[0].path, uniqueEditorCalls[2].path)
})

function listZipEntries(buffer: Buffer): Map<string, string> {
  const entries = new Map<string, string>()
  let offset = 0
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8)
    const compressedSize = buffer.readUInt32LE(offset + 18)
    const nameLength = buffer.readUInt16LE(offset + 26)
    const extraLength = buffer.readUInt16LE(offset + 28)
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8')
    const dataStart = offset + 30 + nameLength + extraLength
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize)
    let content: Buffer
    if (method === 0) content = compressed
    else if (method === 8) content = zlib.inflateRawSync(compressed)
    else throw new Error(`Unexpected zip compression method ${method}`)
    if (!name.endsWith('/')) entries.set(name, content.toString('utf8'))
    offset = dataStart + compressedSize
  }
  return entries
}

function listTarEntries(buffer: Buffer): Map<string, string> {
  const entries = new Map<string, string>()
  let offset = 0
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    let name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    if (prefix) name = prefix + '/' + name
    const sizeRaw = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim()
    const size = parseInt(sizeRaw || '0', 8) || 0
    const type = String.fromCharCode(header[156] || 48)
    offset += 512
    if (type === '0' || type === '\0') {
      entries.set(name, buffer.subarray(offset, offset + size).toString('utf8'))
    }
    offset += Math.ceil(size / 512) * 512
  }
  return entries
}

async function collectArchive(
  worker: Awaited<ReturnType<typeof mountWorker>>,
  meta: { archiveId?: string; bytes?: number }
): Promise<Buffer> {
  assert.ok(meta.archiveId && typeof meta.bytes === 'number', 'archive metadata has id and size')
  const archiveId = meta.archiveId as string
  const total = meta.bytes as number
  const chunks: Buffer[] = []
  let offset = 0
  let chunkCount = 0
  while (offset < total) {
    const length = Math.min(384 * 1024, total - offset)
    const chunk = await worker.request('graph.archiveChunk', { archiveId, offset, length })
    assert.equal(chunk.ok, true, chunk.reason)
    assert.ok(chunk.bytes !== undefined && chunk.bytes > 0 && chunk.bytes <= 384 * 1024)
    const data = Buffer.from(chunk.chunkBase64 ?? '', 'base64')
    assert.equal(data.length, chunk.bytes)
    chunks.push(data)
    offset += data.length
    chunkCount++
    if (chunk.eof) break
  }
  assert.equal(offset, total)
  assert.ok(chunkCount >= 1)
  return Buffer.concat(chunks)
}

test('graph.archive creates chunked local zip/tar archives and cleans up archives', async () => {
  const worker = await startWorker()
  const repo = initRepo()
  commitFile(repo, 'src/app.txt', 'hello archive\n', 'add app file')
  writeFile(repo, 'dir with space/中文.txt', 'unicode payload\n')
  gitOk(repo, ['add', '-A'])
  gitOk(repo, ['commit', '-q', '-m', 'add unicode file'])
  const head = gitOk(repo, ['rev-parse', 'HEAD']).trim()
  gitOk(repo, ['tag', 'v1.0'])

  const zip = await worker.request('graph.archive', {
    path: repo,
    hostId: 'local',
    repoKey: 'local::archive',
    repoName: 'demo repo',
    ref: 'HEAD',
    format: 'zip'
  })
  assert.equal(zip.ok, true, zip.reason)
  assert.match(zip.fileName ?? '', /^demo_repo-[0-9a-f]{8}\.zip$/)
  assert.equal(zip.mimeType, 'application/zip')
  assert.equal(zip.commit, head)
  assert.equal(zip.format, 'zip')
  assert.ok((zip.bytes ?? 0) > 20)
  const zipId = zip.archiveId as string
  // Chunk validation and message-size-safe responses.
  const tooBigChunk = await worker.request('graph.archiveChunk', {
    archiveId: zipId,
    offset: 0,
    length: 384 * 1024 + 1
  })
  assert.equal(tooBigChunk.ok, false)
  assert.equal(tooBigChunk.code, 'invalid_chunk')
  const zipBytes = await collectArchive(worker, zip)
  const zipEntries = listZipEntries(zipBytes)
  assert.equal(zipEntries.get('src/app.txt'), 'hello archive\n')
  assert.equal(zipEntries.get('dir with space/中文.txt'), 'unicode payload\n')
  assert.ok(zipEntries.has('README.md'))
  // Cleanup removes the archive and its temp directory; subsequent chunk/cleanup are structured.
  const cleaned = await worker.request('graph.archiveCleanup', { archiveId: zipId })
  assert.equal(cleaned.ok, true)
  assert.equal(cleaned.cleaned, true)
  const afterCleanup = await worker.request('graph.archiveChunk', { archiveId: zipId, offset: 0, length: 1024 })
  assert.equal(afterCleanup.ok, false)
  assert.equal(afterCleanup.code, 'not_found')
  const cleanedAgain = await worker.request('graph.archiveCleanup', { archiveId: zipId })
  assert.equal(cleanedAgain.cleaned, false)

  // Tarball via annotated/lightweight tag ref (rev-parse resolves to commit).
  const tar = await worker.request('graph.archive', {
    path: repo,
    hostId: 'local',
    repoName: 'demo',
    ref: 'v1.0',
    format: 'tar'
  })
  assert.equal(tar.ok, true, tar.reason)
  assert.match(tar.fileName ?? '', /^demo-[0-9a-f]{8}\.tar$/)
  assert.equal(tar.mimeType, 'application/x-tar')
  assert.equal(tar.commit, head)
  const tarBytes = await collectArchive(worker, tar)
  const tarEntries = listTarEntries(tarBytes)
  assert.equal(tarEntries.get('src/app.txt'), 'hello archive\n')
  assert.equal(tarEntries.get('dir with space/中文.txt'), 'unicode payload\n')
  await worker.request('graph.archiveCleanup', { archiveId: tar.archiveId as string })

  // Safe ref/format validation and structured errors.
  for (const badRef of ['-nope', 'a b', 'HEAD..other', '--help', 'bad\nref', 'missing-ref']) {
    const bad = await worker.request('graph.archive', { path: repo, hostId: 'local', ref: badRef, format: 'zip' })
    assert.equal(bad.ok, false, 'bad ref should fail: ' + badRef)
    assert.equal(bad.code, 'invalid_ref', 'bad ref code for ' + JSON.stringify(badRef))
  }
  const badFormat = await worker.request('graph.archive', {
    path: repo,
    hostId: 'local',
    ref: 'HEAD',
    format: 'rar' as unknown as 'zip'
  })
  assert.equal(badFormat.ok, false)
  assert.equal(badFormat.code, 'invalid_format')
  const remote = await worker.request('graph.archive', {
    path: '/remote/repo',
    workspaceId: 'remote-worktree:00000000-0000-4000-8000-000000000004::/remote/repo',
    hostId: 'runtime:00000000-0000-4000-8000-000000000001',
    ref: 'HEAD',
    format: 'zip'
  })
  assert.equal(remote.ok, false)
  assert.ok(remote.code === 'unsupported_remote' || remote.code === 'remote_error')
  assert.match(remote.reason ?? '', /remote|helper|archive/i)
  const missingPath = await worker.request('graph.archive', {
    path: path.join(repo, 'does-not-exist'),
    hostId: 'local',
    ref: 'HEAD',
    format: 'zip'
  })
  assert.equal(missingPath.ok, false)
  assert.equal(missingPath.code, 'invalid_path')
})

test('graph.openSourceControl relays commands.run from the worker and returns structured failures', async () => {
  const host = mockHost({ results: { 'commands.run': { ran: true } } })
  const worker = await startWorker({ host })
  const ok = await worker.request('graph.openSourceControl', undefined)
  assert.equal(ok.ok, true)
  assert.equal(ok.action, 'sidebar.sourceControl.toggle')
  const calls = host.callsOf('commands.run') as Array<{ action?: string }>
  assert.equal(calls.length, 1)
  assert.equal(calls[0].action, 'sidebar.sourceControl.toggle')

  const failingHost = mockHost({
    results: {
      'commands.run': () => {
        throw hostError('not_permitted', 'commands.run unavailable')
      }
    }
  })
  const failingWorker = await startWorker({ host: failingHost })
  const failed = await failingWorker.request('graph.openSourceControl', undefined)
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'unavailable')
  assert.match(failed.reason ?? '', /commands\.run unavailable/)
})
