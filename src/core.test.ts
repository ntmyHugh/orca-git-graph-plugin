import { afterEach, assert, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { CommitDetail, CompareResult, GraphData, ScFileDiff } from './model'
import {
  DIFF_METADATA_SCHEMA,
  GRAPH_METADATA_SCHEMA,
  METADATA_VERSION,
  GRAPH_DATA_MAX_BYTES,
  ORCA_RESPONSE_MAX_BYTES,
  SC_DATA_DEFAULT_LIMIT,
  SC_DATA_MAX_BYTES,
  capCommitDetailForResponse,
  capCompareForResponse,
  capFileDiff,
  capFileDiffForResponse,
  capGraphDataPayload,
  readFileDiff,
  readScData,
  syncScCore,
  commitChanges,
  compareCommits,
  createLocalExecutionHost,
  discardChanges,
  diffDocumentRelPath,
  ensureGitGraphExclude,
  graphDocumentRelPath,
  hasLocalPath,
  loadCommitDetail,
  loadFileDiff,
  loadGraphData,
  loadScData,
  loadTagDetail,
  listBranches,
  listRemotes,
  nodeHostFs,
  refsContainingCommit,
  runGitOp,
  spawnLocalProcess,
  stageFiles,
  unstageFiles,
  writeDiffDocument,
  writeGraphDocument,
  type ExecutionHost,
  type HostFs,
  type ProcessSpawner,
  type ReadBackend,
  type WriteBackend
} from './core'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

function tmpDir(prefix = 'gitgraph-core-'): string {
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

function initRepo(): string {
  const dir = tmpDir()
  gitOk(dir, ['init', '-q', '-b', 'main'])
  gitOk(dir, ['config', 'user.name', 'Test User'])
  gitOk(dir, ['config', 'user.email', 'test@example.com'])
  gitOk(dir, ['config', 'core.autocrlf', 'false'])
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n', 'utf8')
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', 'initial commit'])
  return dir
}

async function expectReject(fn: () => Promise<unknown>, pattern: RegExp): Promise<void> {
  let caught: unknown
  try {
    await fn()
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof Error, 'expected the core call to reject')
  assert.match((caught as Error).message, pattern)
}

test('local execution host rejects remote host ids and missing paths before spawn or fs writes', () => {
  const dir = tmpDir()
  const spawnCalls: string[] = []
  const fsWrites: string[] = []
  const fsSpy: HostFs = {
    ...nodeHostFs,
    writeText(target, content) {
      fsWrites.push('write:' + target)
      nodeHostFs.writeText(target, content)
    },
    mkdirp(target) {
      fsWrites.push('mkdir:' + target)
      nodeHostFs.mkdirp(target)
    },
    remove(target) {
      fsWrites.push('remove:' + target)
      nodeHostFs.remove(target)
    }
  }
  const spawnSpy: ProcessSpawner = (command, args, opts) => {
    spawnCalls.push([command, ...args].join(' '))
    return spawnLocalProcess(command, args, opts)
  }

  for (const hostId of ['ssh:remote-server', 'runtime:box']) {
    let caught: unknown
    try {
      createLocalExecutionHost(
        { hostId, workspaceId: 'w-remote', workspacePath: dir },
        { spawn: spawnSpy, fs: fsSpy }
      )
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof Error)
    assert.match((caught as Error).message, /Remote git backend is not available in this pass/)
    assert.match((caught as Error).message, /此工作区由 .* 托管/)
    assert.match((caught as Error).message, /当前 Orca 版本暂不支持跨主机插件 UI/)
  }

  const missing = path.join(dir, 'missing-worktree')
  let missingError: unknown
  try {
    createLocalExecutionHost(
      { hostId: 'local', workspaceId: 'w-missing', workspacePath: missing },
      { spawn: spawnSpy, fs: fsSpy }
    )
  } catch (error) {
    missingError = error
  }
  assert.ok(missingError instanceof Error)
  assert.match((missingError as Error).message, /not available on this host/)

  assert.deepEqual(spawnCalls, [])
  assert.deepEqual(fsWrites, [])
  assert.equal(fs.existsSync(path.join(dir, '.orca-git-graph')), false)
  assert.equal(hasLocalPath(dir), true)
  assert.equal(hasLocalPath(missing), false)
})

test('core entry points reject a forged remote host without touching git or fs', async () => {
  const touched: string[] = []
  const spyFs: HostFs = {
    realpath(target) {
      touched.push('fs.realpath:' + target)
      return null
    },
    stat(target) {
      touched.push('fs.stat:' + target)
      return null
    },
    readText(target) {
      touched.push('fs.readText:' + target)
      return null
    },
    readBuffer(target) {
      touched.push('fs.readBuffer:' + target)
      return null
    },
    writeText(target) {
      touched.push('fs.writeText:' + target)
    },
    mkdirp(target) {
      touched.push('fs.mkdirp:' + target)
    },
    remove(target) {
      touched.push('fs.remove:' + target)
    }
  }
  const forged: ExecutionHost = {
    context: { hostId: 'ssh:remote-server', workspaceId: 'w-remote', workspacePath: 'C:/remote/repo' },
    hostId: 'ssh:remote-server',
    workspaceId: 'w-remote',
    workspacePath: 'C:/remote/repo',
    canonicalWorkspacePath: 'C:/remote/repo',
    fs: spyFs,
    assertLocal() {
      /* deliberately forged no-op: we want the core's own guard to reject */
    },
    async run(command, args) {
      touched.push(`run:${command} ${args.join(' ')}`)
      return { code: 0, stdout: '', stderr: '' }
    },
    async git(args) {
      touched.push(`git:${args.join(' ')}`)
      return { code: 0, stdout: '', stderr: '' }
    }
  }

  const attempts: Array<() => Promise<unknown>> = [
    () => loadScData(forged, 'ssh:remote-server::p1', 'repo'),
    () => loadGraphData(forged, 'ssh:remote-server::p1', 'repo', 10),
    () => loadCommitDetail(forged, 'HEAD'),
    () => compareCommits(forged, 'HEAD', 'HEAD'),
    () => refsContainingCommit(forged, 'HEAD'),
    () => listBranches(forged),
    () => listRemotes(forged),
    () => loadTagDetail(forged, 'v1'),
    () => loadFileDiff(forged, 'README.md', false),
    () => runGitOp(forged, { path: 'C:/remote/repo', action: 'fetch' }),
    () => discardChanges(forged, []),
    () =>
      commitChanges(forged, {
        workspaceId: 'w-remote',
        path: 'C:/remote/repo',
        message: 'msg',
        mode: 'all'
      }),
    () => stageFiles(forged, []),
    () => unstageFiles(forged, []),
    () =>
      writeGraphDocument(forged, {
        workspaceId: 'w-remote',
        repoKey: 'ssh:remote-server::p1',
        repoName: 'repo',
        hostId: 'ssh:remote-server',
        path: 'C:/remote/repo',
        branch: null
      }),
    () =>
      writeDiffDocument(forged, {
        workspaceId: 'w-remote',
        path: 'C:/remote/repo',
        file: 'README.md',
        staged: false
      }),
    () => ensureGitGraphExclude(forged)
  ]
  for (const attempt of attempts) {
    await expectReject(attempt, /Remote git backend is not available in this pass/)
  }
  assert.deepEqual(touched, [])
})

test('core uses explicit host context and path for git and metadata writes', async () => {
  const repoA = initRepo()
  const repoB = initRepo()
  const gitCallsA: string[][] = []
  const gitCallsB: string[][] = []
  const writeTargetsA: string[] = []
  const fsA: HostFs = {
    ...nodeHostFs,
    writeText(target, content) {
      writeTargetsA.push(target)
      nodeHostFs.writeText(target, content)
    },
    mkdirp(target) {
      writeTargetsA.push(target)
      nodeHostFs.mkdirp(target)
    }
  }
  const hostA = createLocalExecutionHost(
    { hostId: 'local', workspaceId: 'w-a', workspacePath: repoA },
    {
      fs: fsA,
      spawn: (command, args, opts) => {
        gitCallsA.push(args)
        return spawnLocalProcess(command, args, opts)
      }
    }
  )
  const hostB = createLocalExecutionHost(
    { hostId: null, workspaceId: 'w-b', workspacePath: repoB },
    {
      spawn: (command, args, opts) => {
        gitCallsB.push(args)
        return spawnLocalProcess(command, args, opts)
      }
    }
  )

  assert.equal(hostA.hostId, 'local')
  assert.equal(hostA.workspaceId, 'w-a')
  assert.equal(hostA.context.workspacePath, repoA)
  assert.equal(hostA.canonicalWorkspacePath, fs.realpathSync(repoA))
  assert.equal(hostB.hostId, null)
  assert.equal(hostB.workspaceId, 'w-b')
  assert.equal(hostB.context.workspacePath, repoB)

  const dataA = await loadScData(hostA, 'local::p1', 'repoA')
  const dataB = await loadScData(hostB, 'local::p2', 'repoB')
  assert.equal(dataA.path, repoA)
  assert.equal(dataB.path, repoB)
  assert.equal(dataA.branch, 'main')
  assert.equal(dataB.branch, 'main')
  assert.ok(gitCallsA.length > 0)
  assert.ok(gitCallsB.length > 0)
  for (const args of gitCallsA) {
    assert.equal(args[0], '-C')
    assert.equal(args[1], repoA)
  }
  for (const args of gitCallsB) {
    assert.equal(args[0], '-C')
    assert.equal(args[1], repoB)
  }

  const graphDoc = await writeGraphDocument(hostA, {
    workspaceId: 'w-a',
    repoKey: 'local::p1',
    repoName: 'repoA',
    hostId: 'local',
    path: repoA,
    branch: 'main'
  })
  assert.equal(graphDoc.relFile, '.orca-git-graph/local_p1.orcg')
  assert.equal(graphDoc.relFile, graphDocumentRelPath('local::p1'))
  assert.equal(graphDoc.file, path.join(repoA, '.orca-git-graph', 'local_p1.orcg'))
  assert.equal(graphDoc.payload.schema, GRAPH_METADATA_SCHEMA)
  assert.equal(graphDoc.payload.version, METADATA_VERSION)
  assert.equal(graphDoc.payload.namespace, 'local')
  assert.equal(graphDoc.payload.kind, 'git-graph')
  assert.equal(graphDoc.payload.workspaceId, 'w-a')
  assert.equal(graphDoc.payload.repoKey, 'local::p1')
  assert.equal(graphDoc.payload.repoName, 'repoA')
  assert.equal(graphDoc.payload.hostId, 'local')
  assert.equal(graphDoc.payload.path, repoA)
  assert.equal(graphDoc.payload.branch, 'main')
  assert.equal(graphDoc.payload.repoRoot, fs.realpathSync(repoA))
  assert.ok(fs.existsSync(graphDoc.file))
  const onDisk = JSON.parse(fs.readFileSync(graphDoc.file, 'utf8')) as Record<string, unknown>
  assert.equal(onDisk.schema, GRAPH_METADATA_SCHEMA)
  assert.equal(onDisk.repoKey, 'local::p1')

  const diffDoc = await writeDiffDocument(hostA, {
    workspaceId: 'w-a',
    repoKey: 'local::p1',
    repoName: 'repoA',
    hostId: 'local',
    path: repoA,
    file: 'src/a.ts',
    staged: false
  })
  assert.equal(diffDoc.relFile, '.orca-git-graph/diffs/preview.orcdiff')
  assert.equal(diffDoc.file, path.join(repoA, ...diffDoc.relFile.split('/')))
  assert.equal(diffDoc.payload.schema, DIFF_METADATA_SCHEMA)
  assert.equal(diffDoc.payload.version, METADATA_VERSION)
  assert.equal(diffDoc.payload.namespace, 'local')
  assert.equal(diffDoc.payload.kind, 'git-diff')
  assert.equal(diffDoc.payload.workspaceId, 'w-a')
  assert.equal(diffDoc.payload.repoKey, 'local::p1')
  assert.equal(diffDoc.payload.repoName, 'repoA')
  assert.equal(diffDoc.payload.path, repoA)
  assert.equal(diffDoc.payload.file, 'src/a.ts')
  assert.equal(diffDoc.payload.staged, false)
  assert.equal(diffDoc.payload.hostId, 'local')
  assert.equal(diffDoc.payload.repoRoot, fs.realpathSync(repoA))
  const diffDocAgain = await writeDiffDocument(hostA, {
    workspaceId: 'w-a',
    repoKey: 'local::p1',
    repoName: 'repoA',
    hostId: 'local',
    path: repoA,
    file: 'src/a.ts',
    staged: false
  })
  assert.equal(diffDocAgain.relFile, diffDoc.relFile)
  const stagedDiff = await writeDiffDocument(hostA, {
    workspaceId: 'w-a',
    repoKey: 'local::p1',
    repoName: 'repoA',
    hostId: 'local',
    path: repoA,
    file: 'src/a.ts',
    staged: true
  })
  assert.equal(stagedDiff.relFile, diffDoc.relFile, 'staged diff overwrites the same preview document')
  const stagedOnDisk = JSON.parse(fs.readFileSync(stagedDiff.file, 'utf8')) as Record<string, unknown>
  assert.equal(stagedOnDisk.file, 'src/a.ts')
  assert.equal(stagedOnDisk.staged, true)

  for (const target of writeTargetsA) {
    const rel = path.relative(path.resolve(repoA), path.resolve(target))
    assert.ok(rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)), `write escaped workspace: ${target}`)
  }
  assert.equal(fs.existsSync(path.join(repoB, '.orca-git-graph')), false)

  // Exclude rule is idempotent and discovered through git rev-parse --git-path.
  await ensureGitGraphExclude(hostA)
  await ensureGitGraphExclude(hostA)
  const excludeText = fs.readFileSync(path.join(repoA, '.git', 'info', 'exclude'), 'utf8')
  const rules = excludeText.split(/\r?\n/).filter((line) => line.trim() === '/.orca-git-graph/')
  assert.equal(rules.length, 1)
  assert.equal(fs.existsSync(path.join(repoA, '.gitignore')), false)
})

test('graph/diff reuse paths are stable preview documents and disabled reuse creates unique per-target documents', async () => {
  const repo = initRepo()
  const host = createLocalExecutionHost({ hostId: 'local', workspaceId: 'w-a', workspacePath: repo })

  assert.equal(graphDocumentRelPath('local::p1'), '.orca-git-graph/local_p1.orcg')
  assert.equal(graphDocumentRelPath('local::p1', true), '.orca-git-graph/preview.orcg')
  assert.equal(
    diffDocumentRelPath(repo, 'src/a.ts', false, undefined, undefined, { reuseTab: true }),
    '.orca-git-graph/diffs/preview.orcdiff'
  )

  const previewGraphA = await writeGraphDocument(host, {
    workspaceId: 'w-a',
    repoKey: 'local::p1',
    repoName: 'repoA',
    hostId: 'local',
    path: repo,
    branch: 'main',
    reuseTab: true
  })
  assert.equal(previewGraphA.relFile, '.orca-git-graph/preview.orcg')
  assert.equal(typeof previewGraphA.payload.updatedAt, 'number')
  const firstTimestamp = previewGraphA.payload.updatedAt as number
  await new Promise((resolve) => setTimeout(resolve, 5))
  const previewGraphB = await writeGraphDocument(host, {
    workspaceId: 'w-b',
    repoKey: 'local::p2',
    repoName: 'repoB',
    hostId: 'local',
    path: repo,
    branch: 'feature/b',
    reuseTab: true
  })
  assert.equal(previewGraphB.relFile, previewGraphA.relFile)
  assert.equal(previewGraphB.file, previewGraphA.file)
  assert.equal(previewGraphB.payload.repoKey, 'local::p2')
  assert.equal(previewGraphB.payload.repoName, 'repoB')
  assert.equal(previewGraphB.payload.workspaceId, 'w-b')
  assert.equal(previewGraphB.payload.branch, 'feature/b')
  assert.ok((previewGraphB.payload.updatedAt as number) >= firstTimestamp)
  const previewGraphDisk = JSON.parse(fs.readFileSync(previewGraphB.file, 'utf8')) as Record<string, unknown>
  assert.equal(previewGraphDisk.repoKey, 'local::p2')
  assert.equal(typeof previewGraphDisk.updatedAt, 'number')

  const perRepoGraph = await writeGraphDocument(host, {
    workspaceId: 'w-a',
    repoKey: 'local::p1',
    repoName: 'repoA',
    hostId: 'local',
    path: repo,
    branch: 'main',
    reuseTab: false
  })
  assert.equal(perRepoGraph.relFile, graphDocumentRelPath('local::p1'))
  assert.notEqual(perRepoGraph.file, previewGraphA.file)

  const uniqueKeys = [
    diffDocumentRelPath(repo, 'src/a.ts', false, undefined, undefined, { reuseTab: false, hostId: 'local' }),
    diffDocumentRelPath(repo, 'src/a.ts', false, undefined, undefined, { reuseTab: false, hostId: 'runtime:host' }),
    diffDocumentRelPath(repo, 'src/a.ts', true, undefined, undefined, { reuseTab: false, hostId: 'local' }),
    diffDocumentRelPath(repo, 'src/b.ts', false, undefined, undefined, { reuseTab: false, hostId: 'local' }),
    diffDocumentRelPath(repo, 'src/a.ts', false, null, 'c1', { reuseTab: false, hostId: 'local' }),
    diffDocumentRelPath(repo, 'src/a.ts', false, 'p1', 'c1', { reuseTab: false, hostId: 'local' }),
    diffDocumentRelPath(repo, 'src/a.ts', false, 'p1', 'c2', { reuseTab: false, hostId: 'local' })
  ]
  assert.equal(new Set(uniqueKeys).size, uniqueKeys.length)
  assert.ok(uniqueKeys.every((rel) => /^\.orca-git-graph\/diffs\/[A-Za-z0-9._-]+\.orcdiff$/.test(rel)))
  assert.ok(uniqueKeys.every((rel) => rel !== '.orca-git-graph/diffs/preview.orcdiff'))

  const uniqueA = await writeDiffDocument(host, {
    workspaceId: 'w-a',
    hostId: 'local',
    path: repo,
    file: 'src/a.ts',
    staged: false,
    reuseTab: false
  })
  const uniqueB = await writeDiffDocument(host, {
    workspaceId: 'w-a',
    hostId: 'local',
    path: repo,
    file: 'src/a.ts',
    staged: true,
    reuseTab: false
  })
  assert.notEqual(uniqueA.relFile, uniqueB.relFile)
  assert.equal(fs.existsSync(uniqueA.file), true)
  assert.equal(fs.existsSync(uniqueB.file), true)
  assert.equal((JSON.parse(fs.readFileSync(uniqueA.file, 'utf8')) as Record<string, unknown>).staged, false)
  assert.equal((JSON.parse(fs.readFileSync(uniqueB.file, 'utf8')) as Record<string, unknown>).staged, true)

  const previewDiffA = await writeDiffDocument(host, {
    workspaceId: 'w-a',
    hostId: 'local',
    path: repo,
    file: 'src/a.ts',
    staged: false,
    reuseTab: true
  })
  const previewDiffB = await writeDiffDocument(host, {
    workspaceId: 'w-a',
    hostId: 'local',
    path: repo,
    file: 'src/b.ts',
    staged: true,
    reuseTab: true
  })
  assert.equal(previewDiffA.relFile, '.orca-git-graph/diffs/preview.orcdiff')
  assert.equal(previewDiffB.relFile, previewDiffA.relFile)
  const previewDiffDisk = JSON.parse(fs.readFileSync(previewDiffB.file, 'utf8')) as Record<string, unknown>
  assert.equal(previewDiffDisk.file, 'src/b.ts')
  assert.equal(previewDiffDisk.staged, true)
})

test('commit file diffs cover root/new/rename/delete/binary commits plus untracked/uncommitted working-tree diffs', async () => {
  const dir = initRepo()
  const host = createLocalExecutionHost({ hostId: 'local', workspaceId: 'w1', workspacePath: dir })
  const first = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\nchanged\n', 'utf8')
  fs.mkdirSync(path.join(dir, 'nested'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'nested', 'new.txt'), 'new file\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'delete-me.txt'), 'gone\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'old-name.txt'), 'old content\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'binary.bin'), Buffer.from([0, 1, 2, 3, 0]))
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', 'second commit'])
  const second = gitOk(dir, ['rev-parse', 'HEAD']).trim()
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\nthird\n', 'utf8')
  gitOk(dir, ['mv', 'old-name.txt', 'renamed.txt'])
  gitOk(dir, ['rm', '-q', 'delete-me.txt'])
  gitOk(dir, ['commit', '-q', '-m', 'third commit'])
  const third = gitOk(dir, ['rev-parse', 'HEAD']).trim()

  // Root commit: base null reads the empty tree.
  const rootReadme = await loadFileDiff(host, 'README.md', false, { base: null, commit: first })
  assert.equal(rootReadme.status, 'A')
  assert.equal(rootReadme.oldText, null)
  assert.equal(rootReadme.newText, 'hello\n')
  assert.match(rootReadme.patch, /\+hello/)

  const modified = await loadFileDiff(host, 'README.md', false, { base: first, commit: second })
  assert.equal(modified.status, 'M')
  assert.equal(modified.oldText, 'hello\n')
  assert.equal(modified.newText, 'hello\nchanged\n')
  assert.match(modified.patch, /\+changed/)

  const added = await loadFileDiff(host, 'nested/new.txt', false, { base: first, commit: second })
  assert.equal(added.status, 'A')
  assert.equal(added.oldText, null)
  assert.equal(added.newText, 'new file\n')
  assert.match(added.patch, /\+new file/)

  const renamed = await loadFileDiff(host, 'renamed.txt', false, { base: second, commit: third })
  assert.equal(renamed.status, 'R')
  assert.equal(renamed.oldPath, 'old-name.txt')
  assert.equal(renamed.path, 'renamed.txt')
  assert.equal(renamed.oldText, 'old content\n')
  assert.equal(renamed.newText, 'old content\n')

  const deleted = await loadFileDiff(host, 'delete-me.txt', false, { base: second, commit: third })
  assert.equal(deleted.status, 'D')
  assert.equal(deleted.oldText, 'gone\n')
  assert.equal(deleted.newText, null)

  const binary = await loadFileDiff(host, 'binary.bin', false, { base: first, commit: second })
  assert.equal(binary.status, 'A')
  assert.equal(binary.binary, true)
  assert.equal(binary.oldText, null)
  assert.equal(binary.newText, null)
  assert.match(binary.patch, /Binary files|GIT binary patch/)

  // Commit detail fills per-file +/- stats and committer metadata.
  const detail = await loadCommitDetail(host, second)
  assert.equal(detail.committer, 'Test User')
  assert.equal(detail.committerEmail, 'test@example.com')
  const detailNew = detail.files.find((file) => file.path === 'nested/new.txt')
  assert.ok(detailNew)
  assert.equal(detailNew.additions, 1)
  assert.equal(detailNew.deletions, 0)
  const detailReadme = detail.files.find((file) => file.path === 'README.md')
  assert.ok(detailReadme)
  assert.equal(detailReadme.additions, 1)
  assert.equal(detailReadme.deletions, 0)

  // Untracked/uncommitted diffs still use the working-tree descriptor.
  fs.writeFileSync(path.join(dir, 'untracked.txt'), 'fresh\nline\n', 'utf8')
  const untracked = await loadFileDiff(host, 'untracked.txt', false)
  assert.equal(untracked.status, 'U')
  assert.equal(untracked.oldText, null)
  assert.equal(untracked.newText, 'fresh\nline\n')
  assert.match(untracked.patch, /\+fresh/)
  const compare = await compareCommits(host, third, 'uncommitted')
  const untrackedEntry = compare.files.find((file) => file.path === 'untracked.txt')
  assert.ok(untrackedEntry)
  assert.equal(untrackedEntry.status, 'U')
  assert.equal(untrackedEntry.additions, 2)
  assert.equal(untrackedEntry.deletions, 0)

  // Diff metadata descriptor includes base/commit and reuses the stable preview document.
  const commitDoc = await writeDiffDocument(host, {
    workspaceId: 'w1',
    repoKey: 'local::p1',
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
  const workingDoc = await writeDiffDocument(host, {
    workspaceId: 'w1',
    path: dir,
    file: 'README.md',
    staged: false
  })
  assert.equal(workingDoc.relFile, commitDoc.relFile, 'working-tree diff overwrites the same preview document')
  const workingPayload = JSON.parse(fs.readFileSync(workingDoc.file, 'utf8')) as Record<string, unknown>
  assert.equal(workingPayload.file, 'README.md')
  assert.equal(workingPayload.commit, undefined)
  assert.equal(workingPayload.base, undefined)
  assert.equal(fs.readdirSync(path.dirname(commitDoc.file)).length, 1, 'only one preview diff document exists')
  assert.equal(gitOk(dir, ['status', '--porcelain=v1', '-uall']).includes('.orca-git-graph'), false)
})

test('capFileDiff applies helper-equivalent text/patch caps and truncation flags', () => {
  const diff = {
    path: 'big.txt',
    staged: false,
    status: 'M',
    oldText: 'a'.repeat(20),
    newText: 'b'.repeat(20),
    patch: 'p'.repeat(30)
  }
  const capped = capFileDiff(diff, 5, 7)
  assert.equal(capped.oldText, 'aaaaa')
  assert.equal(capped.newText, 'bbbbb')
  assert.equal(capped.patch, 'ppppppp')
  assert.equal(capped.oldTextTruncated, true)
  assert.equal(capped.newTextTruncated, true)
  assert.equal(capped.patchTruncated, true)
  assert.equal(capped.truncated, true)

  const small: ScFileDiff = {
    path: 'small.txt',
    staged: false,
    status: 'M',
    oldText: 'old\n',
    newText: 'new\n',
    patch: 'patch\n'
  }
  const unchanged = capFileDiff(small, 5, 7)
  assert.deepEqual(unchanged, small)
  assert.equal(unchanged.oldTextTruncated, undefined)
  assert.equal(unchanged.newTextTruncated, undefined)
  assert.equal(unchanged.patchTruncated, undefined)
  assert.equal(unchanged.truncated, undefined)

  const binary = capFileDiff(
    { path: 'image.png', staged: false, status: 'M', oldText: null, newText: null, patch: '', binary: true },
    5,
    7
  )
  assert.equal(binary.oldText, null)
  assert.equal(binary.newText, null)
  assert.equal(binary.binary, true)
  assert.equal(binary.truncated, undefined)
})

test('readScData caps and paginates a 51004-change worktree with exact totals and bounded bytes', async () => {
  const total = 51004
  const status = Array.from(
    { length: total },
    (_, i) => `?? untracked/file-${String(i).padStart(6, '0')}.txt\0`
  ).join('')
  const backend: ReadBackend = {
    workspacePath: '/remote/huge',
    git: async (args) => {
      if (args[0] === 'symbolic-ref') return { code: 0, stdout: 'main\n', stderr: '' }
      if (args[0] === 'rev-parse' && args.includes('--verify')) {
        return { code: 0, stdout: 'a'.repeat(40) + '\n', stderr: '' }
      }
      if (args[0] === 'rev-parse' && args.includes('--abbrev-ref')) {
        return { code: 1, stdout: '', stderr: '' }
      }
      if (args[0] === 'status') return { code: 0, stdout: status, stderr: '' }
      return { code: 0, stdout: '', stderr: '' }
    },
    statFile: () => null,
    readFile: () => null
  }
  const page = await readScData(backend, 'local::huge', 'huge')
  assert.equal(page.changes.length, SC_DATA_DEFAULT_LIMIT)
  assert.equal(page.totalChanges, total)
  assert.equal(page.counts?.total, total)
  assert.equal(page.counts?.untracked, total)
  assert.equal(page.truncated, true)
  assert.equal(page.offset, 0)
  assert.equal(page.nextOffset, SC_DATA_DEFAULT_LIMIT)
  const pageBytes = Buffer.byteLength(JSON.stringify(page), 'utf8')
  assert.ok(pageBytes <= SC_DATA_MAX_BYTES)
  assert.ok(pageBytes < 1024 * 1024, 'sc.data response must stay under Orca 1 MB limit')

  const next = await readScData(backend, 'local::huge', 'huge', {
    offset: page.nextOffset ?? 0,
    limit: 100
  })
  assert.equal(next.changes.length, 100)
  assert.equal(next.changes[0].path, 'untracked/file-000500.txt')
  assert.equal(next.offset, 500)
  assert.equal(next.nextOffset, 600)
  assert.equal(next.totalChanges, total)
  assert.equal(next.truncated, true)

  const byteCapped = await readScData(backend, 'local::huge', 'huge', {
    offset: 0,
    limit: 1000,
    maxBytes: 4096
  })
  assert.ok(byteCapped.changes.length > 0)
  assert.ok(byteCapped.changes.length < 1000)
  assert.ok(Buffer.byteLength(JSON.stringify(byteCapped), 'utf8') <= 4096)
  assert.equal(byteCapped.totalChanges, total)
  assert.equal(byteCapped.counts?.total, total)
  assert.equal(byteCapped.truncated, true)
  assert.equal(byteCapped.nextOffset, byteCapped.changes.length)
})

test('response caps bound graph, diff, commit detail and compare payloads with truncation flags', () => {
  const bigPatch = 'diff --git a/x b/x\n' + '+line\n'.repeat(200000)
  const graph: GraphData = {
    repoKey: 'local::huge',
    repoName: 'huge',
    path: '/remote/huge',
    branch: 'main',
    detached: false,
    commits: Array.from({ length: 5000 }, (_, i) => ({
      hash: String(i).padStart(40, '0'),
      parents: [],
      subject: 'commit subject ' + 'x'.repeat(120),
      author: 'Author',
      authorEmail: 'a@example.com',
      authorDate: 1,
      commitDate: 1,
      refs: [],
      lane: 0,
      inputSwimlanes: [],
      outputSwimlanes: [],
      kind: 'node' as const,
      muted: false
    })),
    truncated: false,
    uncommitted: { count: 0, date: null }
  }
  const cappedGraph = capGraphDataPayload(graph)
  assert.ok(cappedGraph.commits.length < graph.commits.length)
  assert.ok(Buffer.byteLength(JSON.stringify(cappedGraph), 'utf8') <= GRAPH_DATA_MAX_BYTES)
  assert.equal(cappedGraph.truncated, true)

  const diff: ScFileDiff = {
    path: 'big.txt',
    staged: false,
    status: 'M',
    oldText: 'old\n'.repeat(300000),
    newText: 'new\n'.repeat(300000),
    patch: bigPatch
  }
  const cappedDiff = capFileDiffForResponse(diff)
  assert.ok(Buffer.byteLength(JSON.stringify(cappedDiff), 'utf8') <= ORCA_RESPONSE_MAX_BYTES)
  assert.equal(cappedDiff.truncated, true)
  assert.equal(cappedDiff.patchTruncated, true)

  const files = Array.from({ length: 3000 }, (_, i) => ({
    path: `dir/file-${i}.txt`,
    status: 'M'
  }))
  const detail: CommitDetail = {
    hash: 'a'.repeat(40),
    parents: [],
    subject: 'huge commit',
    body: '',
    author: 'Author',
    authorEmail: 'a@example.com',
    authorDate: 1,
    commitDate: 1,
    refs: [],
    files,
    patch: bigPatch,
    stats: { files: files.length, insertions: 1, deletions: 0 }
  }
  const cappedDetail = capCommitDetailForResponse(detail)
  assert.ok(Buffer.byteLength(JSON.stringify(cappedDetail), 'utf8') <= ORCA_RESPONSE_MAX_BYTES)
  assert.equal(cappedDetail.patchTruncated, true)
  assert.equal(cappedDetail.filesTruncated, true)
  assert.equal(cappedDetail.files.length, 1000)

  const compare: CompareResult = {
    from: 'a',
    to: 'b',
    files,
    patch: bigPatch,
    stats: { files: files.length, insertions: 1, deletions: 0 }
  }
  const cappedCompare = capCompareForResponse(compare)
  assert.ok(Buffer.byteLength(JSON.stringify(cappedCompare), 'utf8') <= ORCA_RESPONSE_MAX_BYTES)
  assert.equal(cappedCompare.patchTruncated, true)
  assert.equal(cappedCompare.filesTruncated, true)
  assert.equal(cappedCompare.files.length, 1000)
})

test('readFileDiff scopes git status to the requested path instead of scanning huge worktrees', async () => {
  const calls: string[][] = []
  const backend: ReadBackend = {
    workspacePath: '/remote/sample-board-project',
    git: async (args) => {
      calls.push(args)
      if (args[0] === 'status') return { code: 0, stdout: '?? sample-script.sh\0', stderr: '' }
      if (args[0] === 'rev-parse') return { code: 0, stdout: 'a'.repeat(40) + '\n', stderr: '' }
      return { code: 0, stdout: '', stderr: '' }
    },
    statFile: (target) =>
      target.replace(/\\/g, '/').endsWith('/sample-script.sh') ? { isFile: true, mtimeMs: 1 } : null,
    readFile: (target) =>
      target.replace(/\\/g, '/').endsWith('/sample-script.sh') ? Buffer.from('#!/bin/sh\necho hi\n') : null
  }
  const diff = await readFileDiff(backend, 'sample-script.sh', false)
  assert.equal(diff.status, 'U')
  assert.equal(diff.oldText, null)
  assert.equal(diff.newText, '#!/bin/sh\necho hi\n')
  assert.match(diff.patch, /^diff --git a\/sample-script\.sh b\/sample-script\.sh/m)
  const statusCall = calls.find((args) => args[0] === 'status')
  assert.deepEqual(statusCall, ['status', '--porcelain=v1', '-z', '-uall', '--', 'sample-script.sh'])
  const missing = await readFileDiff(backend, 'other.txt', false)
  assert.equal(missing.error, 'No changes for this file')
})

test('syncScCore avoids unconditional push, skips fetch for clean ahead push and reports stages', async () => {
  type Scenario = {
    upstream?: boolean
    tracking?: string[]
    push?: { code: number; stdout?: string; stderr?: string }[]
    merge?: number[]
    fetch?: number[]
  }
  const makeSyncBackend = (scenario: Scenario) => {
    const calls: string[][] = []
    const tracking = [...(scenario.tracking ?? ['0\t0'])]
    const pushes = [...(scenario.push ?? [])]
    const merges = [...(scenario.merge ?? [])]
    const fetches = [...(scenario.fetch ?? [])]
    const backend: WriteBackend = {
      workspacePath: '/remote/sync-repo',
      removeRepoFile: () => null,
      statFile: () => null,
      readFile: () => null,
      git: async (args) => {
        calls.push(args)
        const joined = args.join(' ')
        if (args[0] === 'symbolic-ref') return { code: 0, stdout: 'main\n', stderr: '' }
        if (args[0] === 'rev-parse' && args.includes('--verify')) {
          return { code: 0, stdout: 'a'.repeat(40) + '\n', stderr: '' }
        }
        if (args[0] === 'rev-parse' && args.includes('@{upstream}')) {
          return scenario.upstream === false
            ? { code: 1, stdout: '', stderr: '' }
            : { code: 0, stdout: 'origin/develop\n', stderr: '' }
        }
        if (args[0] === 'rev-parse' && args.includes('HEAD')) {
          return { code: 0, stdout: 'a'.repeat(40) + '\n', stderr: '' }
        }
        if (args[0] === 'remote' && args[1] === 'get-url') {
          return { code: 0, stdout: 'origin\n', stderr: '' }
        }
        if (joined.startsWith('rev-list --left-right --count')) {
          return { code: 0, stdout: `${tracking.shift() ?? '0\t0'}\n`, stderr: '' }
        }
        if (args[0] === 'fetch') {
          const code = fetches.shift() ?? 0
          return { code, stdout: '', stderr: code === 0 ? '' : 'fetch failed' }
        }
        if (args[0] === 'merge') {
          const code = merges.shift() ?? 0
          return { code, stdout: code === 0 ? 'Fast-forward' : '', stderr: code === 0 ? '' : 'not possible to fast-forward' }
        }
        if (args[0] === 'push') {
          const next = pushes.shift() ?? { code: 0, stdout: '', stderr: '' }
          return { code: next.code, stdout: next.stdout ?? '', stderr: next.stderr ?? '' }
        }
        return { code: 0, stdout: '', stderr: '' }
      }
    }
    return { backend, calls }
  }

  // Up to date: fetch once, no merge, push skipped (no second network round trip).
  {
    const { backend, calls } = makeSyncBackend({ tracking: ['0\t0', '0\t0'] })
    const result = await syncScCore(backend)
    assert.equal(result.ok, true)
    assert.equal(result.workingTreeChanged, false)
    assert.equal(result.ahead, 0)
    assert.equal(result.behind, 0)
    assert.equal(calls.some((args) => args[0] === 'push'), false, 'up-to-date sync must not push')
    assert.equal(calls.some((args) => args[0] === 'merge'), false)
    assert.equal(calls.filter((args) => args[0] === 'fetch').length, 1)
    assert.deepEqual(result.stages?.map((stage) => [stage.name, Boolean(stage.skipped)]), [
      ['fetch', false],
      ['pull', true],
      ['push', true]
    ])
    assert.equal(typeof result.durationMs, 'number')
  }

  // Behind only: fetch once + local fast-forward, push skipped, working tree changed.
  {
    const { backend, calls } = makeSyncBackend({ tracking: ['0\t1', '0\t1', '0\t0'] })
    const result = await syncScCore(backend)
    assert.equal(result.ok, true)
    assert.equal(result.workingTreeChanged, true)
    assert.equal(calls.some((args) => args[0] === 'push'), false)
    const merge = calls.find((args) => args[0] === 'merge')
    assert.deepEqual(merge, ['merge', '--ff-only', 'origin/develop'])
    assert.equal(result.stages?.find((stage) => stage.name === 'pull')?.skipped, undefined)
    assert.equal(result.stages?.find((stage) => stage.name === 'push')?.skipped, true)
  }

  // Ahead with remote unchanged: direct push only (fetch skipped).
  {
    const { backend, calls } = makeSyncBackend({ tracking: ['1\t0', '0\t0'] })
    const result = await syncScCore(backend)
    assert.equal(result.ok, true)
    assert.equal(result.workingTreeChanged, false)
    assert.equal(calls.some((args) => args[0] === 'fetch'), false, 'ahead-only push skips fetch')
    assert.equal(calls.filter((args) => args[0] === 'push').length, 1)
    assert.deepEqual(result.stages?.map((stage) => stage.name), ['push'])
  }

  // Ahead push rejected (remote moved): fetch then retry; stages show fallback.
  {
    const { backend, calls } = makeSyncBackend({
      tracking: ['1\t0', '1\t0'],
      push: [
        { code: 1, stderr: '! [rejected] main -> main (fetch first)' },
        { code: 0, stdout: 'pushed' }
      ]
    })
    const result = await syncScCore(backend)
    assert.equal(result.ok, true)
    assert.equal(calls.filter((args) => args[0] === 'fetch').length, 1)
    assert.equal(calls.filter((args) => args[0] === 'push').length, 2)
    assert.equal(result.stages?.some((stage) => stage.name === 'fetch'), true)
  }

  // New branch without upstream pushes -u once.
  {
    const { backend, calls } = makeSyncBackend({ upstream: false })
    const result = await syncScCore(backend)
    assert.equal(result.ok, true)
    assert.equal(result.upstream, 'origin/main')
    const push = calls.find((args) => args[0] === 'push')
    assert.deepEqual(push, ['push', '-u', 'origin', 'main'])
    assert.equal(result.stages?.length, 1)
  }
})

test('writeDiffDocument reuses one preview descriptor per workspace across files and scopes', async () => {
  const repoA = initRepo()
  const repoB = initRepo()
  const hostA = createLocalExecutionHost({ hostId: 'local', workspaceId: 'w-a', workspacePath: repoA })
  const hostB = createLocalExecutionHost({ hostId: 'local', workspaceId: 'w-b', workspacePath: repoB })
  const common = { workspaceId: 'w-a', repoKey: 'local::p1', repoName: 'repoA', hostId: 'local' as const, path: repoA }
  const unstaged = await writeDiffDocument(hostA, { ...common, file: 'src/a.ts', staged: false })
  const otherFile = await writeDiffDocument(hostA, { ...common, file: 'src/b.ts', staged: false })
  const staged = await writeDiffDocument(hostA, { ...common, file: 'src/b.ts', staged: true })
  const commit = await writeDiffDocument(hostA, {
    ...common,
    file: 'src/c.ts',
    staged: false,
    base: 'base1111',
    commit: 'commit2222'
  })
  for (const doc of [unstaged, otherFile, staged, commit]) {
    assert.equal(doc.relFile, '.orca-git-graph/diffs/preview.orcdiff')
    assert.equal(doc.file, path.join(repoA, '.orca-git-graph', 'diffs', 'preview.orcdiff'))
  }
  const finalPayload = JSON.parse(fs.readFileSync(commit.file, 'utf8')) as Record<string, unknown>
  assert.equal(finalPayload.file, 'src/c.ts')
  assert.equal(finalPayload.base, 'base1111')
  assert.equal(finalPayload.commit, 'commit2222')
  assert.equal(finalPayload.repoRoot, fs.realpathSync(repoA))
  assert.equal(fs.readdirSync(path.join(repoA, '.orca-git-graph', 'diffs')).length, 1)
  const otherRepo = await writeDiffDocument(hostB, {
    workspaceId: 'w-b',
    repoKey: 'local::p2',
    repoName: 'repoB',
    hostId: 'local',
    path: repoB,
    file: 'lib.ts',
    staged: false
  })
  assert.equal(otherRepo.relFile, '.orca-git-graph/diffs/preview.orcdiff')
  assert.equal(otherRepo.file, path.join(repoB, '.orca-git-graph', 'diffs', 'preview.orcdiff'))
  assert.notEqual(otherRepo.file, commit.file, 'each owning workspace keeps its own preview tab descriptor')
  const otherPayload = JSON.parse(fs.readFileSync(otherRepo.file, 'utf8')) as Record<string, unknown>
  assert.equal(otherPayload.path, repoB)
  assert.equal(otherPayload.repoRoot, fs.realpathSync(repoB))
  assert.equal(fs.existsSync(path.join(repoA, '.orca-git-graph', 'diffs', 'lib.ts-00000000.orcdiff')), false)
})
