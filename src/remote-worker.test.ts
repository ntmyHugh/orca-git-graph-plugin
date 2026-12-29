import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import activate from './worker'
import { RemoteRouter, type RemoteHelperFactory } from './worker-remote'
import type {
  RemoteHelperClient,
  RemoteCallOptions,
  DeployHelperOptions,
  DeployHelperResult
} from './adapters/remote-helper'
import { RemoteHelperError, type HelperRepoRef } from './core/helper-protocol'
import { diffDocumentRelPath, graphDocumentRelPath } from './core/metadata-core'
import {
  orcaWorktreeRootForPath,
  parseRemoteExecutionConfig,
  remoteRepoKey,
  selectTempRemoteHost,
  sshKeyPassphraseSecretKey,
  sshPasswordSecretKey,
  type TempRemoteHostConfig,
  type WorkspaceRef
} from './core/remote-config'
import type {
  BranchInfo,
  CommitDetail,
  CompareResult,
  GraphData,
  GraphRef,
  RemoteInfo,
  ScData,
  ScFileDiff,
  StashEntry,
  TagDetail
} from './model'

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
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      /* best effort */
    }
  }
})

function tmpDir(prefix = 'gitgraph-remote-'): string {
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
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  return result.stdout ?? ''
}

function initRepo(): string {
  const dir = tmpDir()
  gitOk(dir, ['init', '-q', '-b', 'main'])
  gitOk(dir, ['config', 'user.name', 'Remote Test'])
  gitOk(dir, ['config', 'user.email', 'remote@example.com'])
  gitOk(dir, ['config', 'core.autocrlf', 'false'])
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n', 'utf8')
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', 'initial commit'])
  return dir
}

const HOST = 'runtime:00000000-0000-4000-8000-000000000001'
const HOST_KEY = '11111111-1111-4111-8111-111111111111'
const REMOTE_PREFIX = '/srv/dev/workspace/sample-workspace'
const REMOTE_ROOT = `${REMOTE_PREFIX}/sample-repo`
const REMOTE_REPO_ID = '00000000-0000-4000-8000-000000000002'
const REMOTE_WS_ID = `${REMOTE_REPO_ID}::${REMOTE_ROOT}`
const CANONICAL_REPO_ROOT = `${REMOTE_ROOT}/.git`
const CANONICAL_KEY = `${HOST_KEY}::${CANONICAL_REPO_ROOT}`

function mapping(overrides: Partial<TempRemoteHostConfig> = {}): TempRemoteHostConfig {
  return {
    hostKey: HOST_KEY,
    matchHostId: HOST,
    pathPrefix: REMOTE_PREFIX,
    transport: 'ssh-stdio',
    sshTarget: 'remote-server',
    nodePath: '/srv/dev/.nvm/versions/node/v20.20.2/bin/node',
    helperPath: '/srv/dev/.orca-git-graph-helper/dist/helper/adapters/remote-helper/helper/main.js',
    allowRoots: [REMOTE_PREFIX],
    createdAt: 1798362399509,
    ...overrides
  }
}

function helperSettings(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    'remoteExecution.mode': 'helper',
    tempRemoteHosts: JSON.stringify([mapping()]),
    ...overrides
  }
}

type Behavior = Partial<Record<keyof FakeClient, Error>> & {
  canonicalRepoRoot?: string
  scDataTotal?: number
}

class FakeClient implements RemoteHelperClient {
  readonly mapping: TempRemoteHostConfig
  readonly workspace: WorkspaceRef
  readonly calls: { method: string; args: unknown[] }[] = []
  private readonly behavior: Behavior
  readonly repoRoot: string

  constructor(mappingConfig: TempRemoteHostConfig, workspace: WorkspaceRef, behavior: Behavior = {}) {
    this.mapping = mappingConfig
    this.workspace = workspace
    this.behavior = behavior
    this.repoRoot = behavior.canonicalRepoRoot ?? CANONICAL_REPO_ROOT
  }

  private record(method: keyof FakeClient, args: unknown[]): void {
    this.calls.push({ method, args })
    const error = this.behavior[method]
    if (error) throw error
  }

  private repoRef(): HelperRepoRef {
    return {
      workspaceRoot: this.workspace.rootPath,
      toplevel: this.workspace.rootPath,
      commonGitDir: this.repoRoot,
      canonicalRepoRoot: this.repoRoot,
      isBare: false
    }
  }

  async resolveRepo(): Promise<HelperRepoRef> {
    this.record('resolveRepo', [])
    return this.repoRef()
  }

  async canonicalRepoKey(): Promise<string> {
    this.record('canonicalRepoKey', [])
    return remoteRepoKey(this.mapping.hostKey, this.repoRoot)
  }

  async scData(
    repoName?: string,
    _options?: RemoteCallOptions,
    page?: { offset?: number; limit?: number; maxBytes?: number }
  ): Promise<ScData> {
    this.record('scData', [repoName, page ?? null])
    const hugeTotal = this.behavior.scDataTotal
    if (typeof hugeTotal === 'number') {
      // Simulate a legacy helper returning the entire huge list; the worker must cap it.
      return {
        repoKey: `${this.mapping.hostKey}::${this.repoRoot}`,
        path: this.workspace.rootPath,
        branch: 'develop',
        detached: false,
        head: 'a1c4fa35892e98ba1533731f1347de30ee07d10c',
        changes: Array.from({ length: hugeTotal }, (_, i) => ({
          path: `huge/dir/file-${String(i).padStart(6, '0')}.txt`,
          index: '?',
          worktree: '?'
        })),
        upstream: 'origin/develop',
        ahead: 1,
        behind: 0,
        ...(repoName ? { repoName } : {})
      }
    }
    return {
      repoKey: `${this.mapping.hostKey}::${this.repoRoot}`,
      path: this.workspace.rootPath,
      branch: 'develop',
      detached: false,
      head: 'a1c4fa35892e98ba1533731f1347de30ee07d10c',
      changes: [{ path: 'README.md', index: ' ', worktree: 'M' }],
      upstream: 'origin/develop',
      ahead: 1,
      behind: 0,
      ...(repoName ? { repoName } : {})
    }
  }

  async graphData(input: { limit?: number; repoName?: string }, _options?: RemoteCallOptions): Promise<GraphData> {
    this.record('graphData', [input])
    return {
      repoKey: `${this.mapping.hostKey}::${this.repoRoot}`,
      repoName: input.repoName ?? 'sample-repo',
      path: this.workspace.rootPath,
      branch: 'develop',
      detached: false,
      commits: [
        {
          hash: 'a1c4fa35892e98ba1533731f1347de30ee07d10c',
          parents: [],
          subject: 'remote commit',
          author: 'Remote',
          authorEmail: 'r@example.com',
          authorDate: 1,
          commitDate: 1,
          refs: [],
          lane: 0,
          inputSwimlanes: [],
          outputSwimlanes: [],
          kind: 'node',
          muted: false
        }
      ],
      truncated: false,
      uncommitted: { count: 1, date: 123 }
    }
  }

  async commitDetail(hash: string, _options?: RemoteCallOptions): Promise<CommitDetail> {
    this.record('commitDetail', [hash])
    return {
      hash,
      parents: [],
      subject: 'remote commit',
      body: '',
      author: 'Remote',
      authorEmail: 'r@example.com',
      authorDate: 1,
      commitDate: 1,
      refs: [],
      files: [{ path: 'README.md', status: 'M' }],
      patch: 'diff --git a/README.md b/README.md\n',
      stats: { files: 1, insertions: 1, deletions: 0 }
    }
  }

  async compare(from: string, to: string, _options?: RemoteCallOptions): Promise<CompareResult> {
    this.record('compare', [from, to])
    return {
      from,
      to,
      files: [{ path: 'README.md', status: 'M' }],
      patch: '',
      stats: { files: 1, insertions: 0, deletions: 0 }
    }
  }

  async refsContaining(hash: string, _options?: RemoteCallOptions): Promise<GraphRef[]> {
    this.record('refsContaining', [hash])
    return [{ name: 'develop', type: 'head', color: '#ff0000', fullName: 'refs/heads/develop' }]
  }

  async fileDiff(
    file: string,
    staged: boolean,
    diffOptions?: { base?: string | null; commit?: string },
    options?: RemoteCallOptions
  ): Promise<ScFileDiff> {
    this.record('fileDiff', [file, staged, diffOptions ?? null, options ?? null])
    return {
      path: file,
      staged,
      status: 'M',
      oldText: 'old\n',
      newText: 'new\n',
      patch: 'diff --git a/README.md b/README.md\n'
    }
  }

  async branches(_options?: RemoteCallOptions): Promise<BranchInfo[]> {
    this.record('branches', [])
    return [{ name: 'develop', type: 'local', current: true }]
  }

  async remotes(_options?: RemoteCallOptions): Promise<RemoteInfo[]> {
    this.record('remotes', [])
    return [{ name: 'origin', url: 'git@example.com:sample-repo.git' }]
  }

  async tagDetail(name: string, _options?: RemoteCallOptions): Promise<TagDetail> {
    this.record('tagDetail', [name])
    return { name, target: 'abc', message: 'tag message' }
  }

  async stashes(_options?: RemoteCallOptions): Promise<StashEntry[]> {
    this.record('stashes', [])
    return []
  }

  async fileStat(file: string, _options?: RemoteCallOptions) {
    this.record('fileStat', [file])
    return { exists: true, isFile: true, size: 12 }
  }

  async commitSc(
    input: { message: string; mode: 'all' | 'staged'; expectedHead?: string | null; statusDigest?: string },
    _options?: RemoteCallOptions
  ) {
    this.record('commitSc', [input])
    return { committed: true, hash: 'f'.repeat(40) }
  }

  async stageSc(files?: string[], _options?: RemoteCallOptions) {
    this.record('stageSc', [files])
    return { ok: true }
  }

  async unstageSc(files?: string[], _options?: RemoteCallOptions) {
    this.record('unstageSc', [files])
    return { ok: true }
  }

  async discardSc(files?: string[], _options?: RemoteCallOptions) {
    this.record('discardSc', [files])
    return { ok: true }
  }

  async checkoutSc(ref: string, _options?: RemoteCallOptions) {
    this.record('checkoutSc', [ref])
    return { ok: true }
  }

  async syncSc(_options?: RemoteCallOptions) {
    this.record('syncSc', [])
    return { ok: true }
  }

  async gitOp(input: unknown, _options?: RemoteCallOptions) {
    this.record('gitOp', [input])
    return { ok: true, output: 'done' }
  }

  async writeGraphDocument(
    input: {
      workspaceId: string
      repoKey: string
      repoName: string
      hostId: string | null
      path: string
      branch: string | null
      reuseTab?: boolean
      metadataRoot?: string
      expectedEtag?: string | null
    },
    _options?: RemoteCallOptions
  ) {
    this.record('writeGraphDocument', [input])
    const relFile = graphDocumentRelPath(input.repoKey, input.reuseTab === true)
    return {
      relFile,
      file: `${this.workspace.rootPath}/${relFile}`,
      etag: 'sha256:test',
      payload: { schema: 'orca-git-graph.graph', version: 2, repoKey: input.repoKey }
    }
  }

  async writeDiffDocument(
    input: {
      workspaceId: string
      repoKey?: string
      repoName?: string
      hostId?: string | null
      path: string
      file: string
      staged?: boolean
      base?: string | null
      commit?: string
      reuseTab?: boolean
      metadataRoot?: string
      expectedEtag?: string | null
    },
    _options?: RemoteCallOptions
  ) {
    this.record('writeDiffDocument', [input])
    const relFile = diffDocumentRelPath(
      input.path,
      input.file,
      Boolean(input.staged),
      input.base,
      input.commit,
      { reuseTab: input.reuseTab, hostId: input.hostId }
    )
    return {
      relFile,
      file: `${this.workspace.rootPath}/${relFile}`,
      etag: 'sha256:test',
      payload: { schema: 'orca-git-graph.diff', version: 2, file: input.file }
    }
  }

  async close(): Promise<void> {
    this.calls.push({ method: 'close', args: [] })
  }
}

class CountingFactory implements RemoteHelperFactory {
  createCalls = 0
  disposeCalls = 0
  clients: FakeClient[] = []
  createSecrets: unknown[] = []
  private readonly cache = new Map<string, FakeClient>()
  readonly behavior: Behavior

  constructor(behavior: Behavior = {}) {
    this.behavior = behavior
  }

  createClient(
    mappingConfig: TempRemoteHostConfig,
    workspace: WorkspaceRef,
    secrets?: unknown
  ): RemoteHelperClient {
    this.createSecrets.push(secrets ?? {})
    const key = `${mappingConfig.hostKey}\u0000${workspace.workspaceId}\u0000${workspace.rootPath}`
    const existing = this.cache.get(key)
    if (existing) return existing
    this.createCalls++
    const client = new FakeClient(mappingConfig, workspace, this.behavior)
    this.clients.push(client)
    this.cache.set(key, client)
    return client
  }

  async dispose(): Promise<void> {
    this.disposeCalls++
    this.cache.clear()
  }

  callsOf(method: keyof FakeClient): unknown[][] {
    return this.clients.flatMap((client) =>
      client.calls.filter((call) => call.method === method).map((call) => call.args)
    )
  }
}

async function mountRemote(
  options: {
    workspaces?: unknown[]
    projects?: unknown[]
    readContext?: Record<string, unknown> | null
    settings?: Record<string, unknown>
    secrets?: Record<string, unknown>
    factory?: CountingFactory
    results?: Record<string, unknown>
    deps?: Record<string, unknown>
  } = {}
) {
  const localRepo = initRepo()
  const defaultContext = {
    workspaceId: 'w-local',
    branch: 'refs/heads/main',
    displayName: 'local',
    terminals: []
  }
  const host = mockHost({
    settings: (options.settings ?? {}) as Record<string, string>,
    secrets: options.secrets as Record<string, string> | undefined,
    results: {
      'workspace.list': { workspaces: options.workspaces ?? [], truncated: false },
      'project.list': { projects: options.projects ?? [], truncated: false },
      'workspace.readContext': options.readContext === undefined ? defaultContext : options.readContext,
      'workspace.open': { opened: true },
      'editor.open': { opened: true },
      ...options.results
    }
  })
  const factory = options.factory ?? new CountingFactory()
  const worker = await mountWorker(
    {
      default: (orca) => activate(orca, { remoteFactory: factory, ...(options.deps ?? {}) })
    },
    { host }
  )
  workers.push(worker)
  return { host, worker, factory, localRepo }
}

function remoteWorkspaceRow() {
  return {
    id: REMOTE_WS_ID,
    kind: 'worktree',
    name: 'develop',
    project: 'sample-repo',
    projectId: REMOTE_REPO_ID,
    path: REMOTE_ROOT,
    branch: 'refs/heads/develop',
    hostId: HOST,
    status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null }
  }
}

function localWorkspaceRow(repo: string) {
  return {
    id: 'w-local',
    kind: 'worktree',
    name: 'main',
    project: 'local-repo',
    projectId: 'p-local',
    path: repo,
    branch: 'refs/heads/main',
    hostId: 'local',
    status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 10 }
  }
}

function localProjectRow(repo: string) {
  return { id: 'p-local', name: 'local-repo', kind: 'git', hostId: 'local', path: repo }
}

test('remote.config persists opt-in tempRemoteHosts and validates every field', async () => {
  const localRepo = initRepo()
  const { host, worker } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo)],
    projects: [localProjectRow(localRepo)]
  })
  const initial = await worker.request('remote.config')
  assert.equal(initial.mode, 'helper')
  assert.deepEqual(initial.hosts, [])
  assert.equal(initial.saved, false)

  const saved = await worker.request('remote.config', {
    mode: 'helper',
    hosts: [mapping()]
  })
  assert.equal(saved.saved, true)
  assert.equal(saved.mode, 'helper')
  assert.equal(saved.hosts[0].hostKey, HOST_KEY)
  const settings = host.data().settings as Record<string, unknown>
  assert.equal(settings['remoteExecution.mode'], 'helper')
  assert.match(String(settings.tempRemoteHosts), new RegExp(HOST_KEY))

  const invalidCases: Record<string, unknown>[] = [
    { ...mapping(), sshTarget: '-oProxyCommand=evil' },
    { ...mapping(), hostKey: 'not-a-uuid' },
    { ...mapping(), helperPath: 'relative/helper.js' },
    { ...mapping(), allowRoots: [] },
    { ...mapping(), transport: 'http' },
    { ...mapping(), pathPrefix: '/srv/../etc' },
    { ...mapping(), createdAt: 'yesterday' }
  ]
  for (const bad of invalidCases) {
    const result = await worker.request('remote.config', { mode: 'helper', hosts: [bad] })
    assert.equal(result.saved, false, `should reject ${JSON.stringify(bad)}`)
    assert.ok(result.error && result.error.length > 0)
  }
  const duplicate = await worker.request('remote.config', {
    mode: 'helper',
    hosts: [mapping(), mapping()]
  })
  assert.equal(duplicate.saved, false)
  assert.match(duplicate.error ?? '', /duplicate hostKey/)
  const badMode = await worker.request('remote.config', { mode: 'cloud', hosts: [mapping()] })
  assert.equal(badMode.saved, false)
  assert.match(badMode.error ?? '', /remoteExecution\.mode/)

  const reset = await worker.request('remote.config', { reset: true })
  assert.equal(reset.saved, true)
  assert.equal(reset.mode, 'helper')
  assert.deepEqual(reset.hosts, [])
  const afterReset = host.data().settings as Record<string, unknown>
  assert.equal(afterReset.tempRemoteHosts, '[]')
})

test('remote config validates SSH alias/explicit host fields and rejects raw secrets in settings', async () => {
  const legacy = parseRemoteExecutionConfig({
    tempRemoteHosts: JSON.stringify([mapping()])
  })
  assert.deepEqual(legacy.errors, [])
  assert.equal(legacy.hosts[0].sshTarget, 'remote-server')
  assert.equal(legacy.hosts[0].sshPort, 22)
  assert.equal(legacy.hosts[0].authMethod, 'agent')

  const explicitRaw = {
    ...mapping(),
    sshTarget: '',
    sshHost: '192.0.2.10',
    sshPort: '2222',
    sshUser: 'dev',
    authMethod: 'key',
    keyPath: 'C:\\Users\\dev\\.ssh\\id_rsa-linuxBuild'
  }
  const explicit = parseRemoteExecutionConfig({ tempRemoteHosts: JSON.stringify([explicitRaw]) })
  assert.deepEqual(explicit.errors, [])
  assert.equal(explicit.hosts[0].sshTarget, undefined)
  assert.equal(explicit.hosts[0].sshHost, '192.0.2.10')
  assert.equal(explicit.hosts[0].sshPort, 2222)
  assert.equal(explicit.hosts[0].sshUser, 'dev')
  assert.equal(explicit.hosts[0].authMethod, 'key')
  assert.equal(explicit.hosts[0].keyPath, explicitRaw.keyPath)

  const rawSecret = parseRemoteExecutionConfig({
    tempRemoteHosts: JSON.stringify([{ ...mapping(), password: 'do-not-store-here' }])
  })
  assert.ok(rawSecret.errors.some((error) => /secrets API|never in tempRemoteHosts/.test(error)))
  assert.ok(!JSON.stringify(rawSecret.hosts).includes('do-not-store-here'))

  const invalidConnectionCases: Record<string, unknown>[] = [
    { ...mapping(), sshTarget: '', sshHost: '' },
    { ...mapping(), sshHost: '192.0.2.10' },
    { ...mapping(), sshTarget: '', sshHost: '-oProxyCommand=evil' },
    { ...mapping(), sshTarget: '', sshHost: 'host;rm -rf /' },
    { ...mapping(), sshTarget: '', sshHost: 'bad host' },
    { ...mapping(), sshTarget: '', sshHost: '192.0.2.10', sshUser: '-evil' },
    { ...mapping(), sshTarget: '', sshHost: '192.0.2.10', sshUser: 'bad user' },
    { ...mapping(), sshPort: 0 },
    { ...mapping(), sshPort: 70000 },
    { ...mapping(), sshPort: '22;rm -rf /' },
    { ...mapping(), authMethod: 'magic' },
    { ...mapping(), keyPath: 'relative/id_ed25519' },
    { ...mapping(), keyPath: '-i' },
    { ...mapping(), keyPath: '/home/../secret' },
    { ...mapping(), keyPath: '/home/user/.ssh/id\n_ed25519' }
  ]
  for (const bad of invalidConnectionCases) {
    const parsed = parseRemoteExecutionConfig({ tempRemoteHosts: JSON.stringify([bad]) })
    assert.ok(parsed.errors.length > 0, `expected validation error for ${JSON.stringify(bad)}`)
    assert.ok(!parsed.errors.join('; ').includes('do-not-store-here'))
  }
})

test('remote.config stores SSH secrets only in plugin secrets, preserves/clears them, and never leaks values', async () => {
  const localRepo = initRepo()
  const { host, worker } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo)],
    projects: [localProjectRow(localRepo)]
  })
  const password = 's3cret-pass-value'
  const passphrase = 'key-pass-value'
  const saved = await worker.request('remote.config', {
    mode: 'helper',
    hosts: [
      {
        ...mapping(),
        authMethod: 'password',
        password,
        keyPassphrase: passphrase
      }
    ]
  })
  assert.equal(saved.saved, true)
  assert.equal(saved.hosts[0].authMethod, 'password')
  assert.equal(saved.hosts[0].hasPassword, true)
  assert.equal(saved.hosts[0].hasKeyPassphrase, true)
  assert.equal((saved.hosts[0] as unknown as Record<string, unknown>).password, undefined)
  assert.equal((saved.hosts[0] as unknown as Record<string, unknown>).keyPassphrase, undefined)
  assert.ok(!JSON.stringify(saved).includes(password))
  assert.ok(!JSON.stringify(saved).includes(passphrase))
  const settings = host.data().settings as Record<string, unknown>
  const persisted = String(settings.tempRemoteHosts)
  assert.ok(!persisted.includes(password))
  assert.ok(!persisted.includes(passphrase))
  assert.ok(!persisted.includes('"password":'))
  assert.ok(!persisted.includes('"keyPassphrase":'))
  const secrets = host.data().secrets as Record<string, string>
  assert.equal(secrets[sshPasswordSecretKey(HOST_KEY)], password)
  assert.equal(secrets[sshKeyPassphraseSecretKey(HOST_KEY)], passphrase)

  const fetched = await worker.request('remote.config')
  assert.equal(fetched.saved, false)
  assert.equal(fetched.hosts[0].hasPassword, true)
  assert.equal(fetched.hosts[0].hasKeyPassphrase, true)
  assert.ok(!JSON.stringify(fetched).includes(password))
  assert.ok(!JSON.stringify(fetched).includes(passphrase))

  // Blank/omitted write-only inputs keep existing secrets when saving again.
  const kept = await worker.request('remote.config', {
    mode: 'helper',
    hosts: [{ ...mapping(), authMethod: 'password' }]
  })
  assert.equal(kept.saved, true)
  assert.equal(kept.hosts[0].hasPassword, true)
  assert.equal(kept.hosts[0].hasKeyPassphrase, true)
  assert.equal((host.data().secrets as Record<string, string>)[sshPasswordSecretKey(HOST_KEY)], password)

  // Explicit clear flags delete only the requested secrets.
  const cleared = await worker.request('remote.config', {
    mode: 'helper',
    hosts: [{ ...mapping(), authMethod: 'agent', clearPassword: true, clearKeyPassphrase: true }]
  })
  assert.equal(cleared.saved, true)
  assert.equal(cleared.hosts[0].hasPassword, false)
  assert.equal(cleared.hosts[0].hasKeyPassphrase, false)
  const afterClear = host.data().secrets as Record<string, string>
  assert.equal(afterClear[sshPasswordSecretKey(HOST_KEY)], undefined)
  assert.equal(afterClear[sshKeyPassphraseSecretKey(HOST_KEY)], undefined)

  // password auth requires a saved password unless a new one is supplied.
  const missing = await worker.request('remote.config', {
    mode: 'helper',
    hosts: [{ ...mapping(), authMethod: 'password' }]
  })
  assert.equal(missing.saved, false)
  assert.match(missing.error ?? '', /password authentication requires a saved password/i)
  assert.ok(!JSON.stringify(missing).includes(password))

  const keySaved = await worker.request('remote.config', {
    mode: 'helper',
    hosts: [
      {
        ...mapping({ sshTarget: '' } as Partial<TempRemoteHostConfig>),
        sshTarget: '',
        sshHost: '192.0.2.10',
        sshPort: 2222,
        sshUser: 'dev',
        authMethod: 'key',
        keyPath: 'C:\\Users\\dev\\.ssh\\id_rsa-linuxBuild',
        keyPassphrase: passphrase
      }
    ]
  })
  assert.equal(keySaved.saved, true)
  assert.equal(keySaved.hosts[0].sshHost, '192.0.2.10')
  assert.equal(keySaved.hosts[0].sshPort, 2222)
  assert.equal(keySaved.hosts[0].sshUser, 'dev')
  assert.equal(keySaved.hosts[0].authMethod, 'key')
  assert.equal(keySaved.hosts[0].hasKeyPassphrase, true)
  assert.ok(!String((host.data().settings as Record<string, unknown>).tempRemoteHosts).includes(passphrase))

  const reset = await worker.request('remote.config', { reset: true })
  assert.equal(reset.saved, true)
  assert.equal(reset.hosts.length, 0)
  assert.equal((host.data().secrets as Record<string, string>)[sshKeyPassphraseSecretKey(HOST_KEY)], undefined)
})

test('remote helper reads SSH secrets at client creation, fails clearly when missing, and rejects unavailable secret storage', async () => {
  const localRepo = initRepo()
  const password = 'factory-secret'
  const factory = new CountingFactory()
  const passwordMapping = { ...mapping(), authMethod: 'password' as const }
  const mounted = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings({ tempRemoteHosts: JSON.stringify([passwordMapping]) }),
    secrets: { [sshPasswordSecretKey(HOST_KEY)]: password },
    factory
  })
  const sc = await mounted.worker.request('sc.data', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    path: REMOTE_ROOT,
    hostId: HOST
  })
  assert.equal(sc.error, undefined)
  assert.equal(factory.createCalls, 1)
  assert.deepEqual(factory.createSecrets[0], { password })
  assert.ok(!JSON.stringify(factory.clients[0].calls).includes(password))

  const missingFactory = new CountingFactory()
  const missing = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings({ tempRemoteHosts: JSON.stringify([passwordMapping]) }),
    factory: missingFactory
  })
  const failed = await missing.worker.request('sc.data', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    path: REMOTE_ROOT,
    hostId: HOST
  })
  assert.match(failed.error ?? '', /saved password|password authentication/i)
  assert.equal(missingFactory.createCalls, 0)

  const unavailable = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo)],
    projects: [localProjectRow(localRepo)]
  })
  unavailable.host.respond('secrets.set', () => {
    throw new Error('os-keyring unavailable')
  })
  const rejected = await unavailable.worker.request('remote.config', {
    mode: 'helper',
    hosts: [{ ...mapping(), authMethod: 'password', password: 'never-plaintext' }]
  })
  assert.equal(rejected.saved, false)
  assert.match(rejected.error ?? '', /secrets/i)
  assert.ok(!JSON.stringify(rejected).includes('never-plaintext'))
  const unavailableSettings = unavailable.host.data().settings as Record<string, unknown>
  assert.ok(!String(unavailableSettings.tempRemoteHosts ?? '').includes('never-plaintext'))
  assert.deepEqual(unavailable.host.data().secrets, {})
})

test('mapping covers Orca-managed worktrees under orca/workspaces and unmatched errors guide allowRoots', async () => {
  const localRepo = initRepo()
  const orcaWorktree = '/srv/dev/orca/workspaces/sample-repo/issue-sample-2'
  const orcaWsId = `${REMOTE_REPO_ID}::${orcaWorktree}`
  const widened = mapping({
    pathPrefix: '/srv/dev',
    allowRoots: [
      '/srv/dev/workspace',
      '/srv/dev/orca/workspaces'
    ]
  })
  assert.equal(orcaWorktreeRootForPath(orcaWorktree), '/srv/dev/orca/workspaces')
  assert.equal(orcaWorktreeRootForPath(REMOTE_ROOT), null)
  assert.equal(orcaWorktreeRootForPath('/orca/workspaces/sample-repo/x'), null)

  const parsed = parseRemoteExecutionConfig({
    tempRemoteHosts: JSON.stringify([widened])
  })
  assert.equal(parsed.errors.length, 0)
  assert.equal(
    selectTempRemoteHost(parsed, { hostId: HOST, path: orcaWorktree }).hostKey,
    HOST_KEY
  )
  assert.equal(
    selectTempRemoteHost(parsed, { hostId: HOST, path: REMOTE_ROOT }).hostKey,
    HOST_KEY,
    'home-level pathPrefix still uniquely matches the existing workspace root'
  )

  const factory = new CountingFactory({ canonicalRepoRoot: `${orcaWorktree}/.git` })
  const mapped = await mountRemote({
    workspaces: [
      localWorkspaceRow(localRepo),
      { ...remoteWorkspaceRow(), id: orcaWsId, path: orcaWorktree }
    ],
    projects: [localProjectRow(localRepo)],
    readContext: {
      workspaceId: orcaWsId,
      branch: 'refs/heads/dev/issue-sample',
      displayName: 'issue-sample',
      terminals: []
    },
    settings: helperSettings({ tempRemoteHosts: JSON.stringify([widened]) }),
    factory
  })
  const base = { workspaceId: orcaWsId, path: orcaWorktree, hostId: HOST }
  const sc = await mapped.worker.request('sc.data', {
    ...base,
    repoKey: `${HOST_KEY}::${orcaWorktree}/.git`,
    repoName: 'sample-repo'
  })
  assert.equal(sc.error, undefined)
  const graph = await mapped.worker.request('graph.data', {
    ...base,
    repoKey: `${HOST_KEY}::${orcaWorktree}/.git`,
    repoName: 'sample-repo',
    limit: 10
  })
  assert.equal(graph.error, undefined)
  assert.equal(factory.createCalls, 1)
  assert.deepEqual(factory.clients[0].mapping.allowRoots, widened.allowRoots)
  assert.equal(factory.clients[0].workspace.rootPath, orcaWorktree)

  const unmatched = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo)],
    projects: [localProjectRow(localRepo)],
    readContext: {
      workspaceId: orcaWsId,
      branch: 'refs/heads/dev/issue-sample',
      displayName: 'issue-sample',
      terminals: []
    },
    settings: helperSettings({
      tempRemoteHosts: JSON.stringify([mapping({ pathPrefix: '/other/prefix' })])
    })
  })
  const unmatchedData = await unmatched.worker.request('graph.data', {
    repoKey: 'k',
    repoName: 'sample-repo',
    path: orcaWorktree,
    workspaceId: orcaWsId,
    hostId: HOST,
    limit: 10
  })
  assert.match(unmatchedData.error ?? '', /unmatched_mapping/)
  assert.match(unmatchedData.error ?? '', /\/srv\/dev\/orca\/workspaces/)
  assert.match(unmatchedData.error ?? '', /allowRoots/)
  assert.equal(unmatched.factory.createCalls, 0)
})

test('remote.config save disposes cached helper transports so new allowRoots take effect', async () => {
  const localRepo = initRepo()
  const factory = new CountingFactory()
  const initial = mapping({
    pathPrefix: '/srv/dev/workspace',
    allowRoots: ['/srv/dev/workspace']
  })
  const { worker } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings({ tempRemoteHosts: JSON.stringify([initial]) }),
    factory
  })
  const first = await worker.request('sc.data', {
    workspaceId: REMOTE_WS_ID,
    path: REMOTE_ROOT,
    hostId: HOST,
    repoKey: 'k'
  })
  assert.equal(first.error, undefined)
  assert.equal(factory.createCalls, 1)

  const widened = mapping({
    pathPrefix: '/srv/dev',
    allowRoots: [
      '/srv/dev/workspace',
      '/srv/dev/orca/workspaces'
    ]
  })
  const saved = await worker.request('remote.config', {
    mode: 'helper',
    hosts: [widened]
  })
  assert.equal(saved.saved, true)
  assert.equal(factory.disposeCalls, 1)

  const orcaWorktree = '/srv/dev/orca/workspaces/sample-repo/issue-sample-2'
  const orcaWsId = `${REMOTE_REPO_ID}::${orcaWorktree}`
  const second = await worker.request('sc.data', {
    workspaceId: orcaWsId,
    path: orcaWorktree,
    hostId: HOST,
    repoKey: `${HOST_KEY}::${orcaWorktree}/.git`,
    repoName: 'sample-repo'
  })
  assert.equal(second.error, undefined)
  assert.equal(factory.createCalls, 2)
  assert.deepEqual(factory.clients[1].mapping.allowRoots, widened.allowRoots)
})

test('mapping selection reports unmatched and multiple matches explicitly and opt-in default stays legacy', async () => {
  const localRepo = initRepo()
  // No mapping configured => legacy remote error and zero helper calls.
  const legacy = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)]
  })
  const legacyData = await legacy.worker.request('sc.data', {
    workspaceId: REMOTE_WS_ID,
    repoKey: `${HOST}::${REMOTE_REPO_ID}`,
    path: REMOTE_ROOT,
    hostId: HOST,
    repoName: 'sample-repo'
  })
  assert.match(legacyData.error ?? '', /Remote git backend/)
  assert.equal(legacy.factory.createCalls, 0)

  // Unmatched mapping (different prefix).
  const unmatched = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings({ tempRemoteHosts: JSON.stringify([mapping({ pathPrefix: '/other/prefix' })]) })
  })
  const unmatchedData = await unmatched.worker.request('graph.data', {
    repoKey: 'k',
    repoName: 'sample-repo',
    path: REMOTE_ROOT,
    workspaceId: REMOTE_WS_ID,
    hostId: HOST,
    limit: 10
  })
  assert.match(unmatchedData.error ?? '', /unmatched_mapping/)
  assert.equal(unmatched.factory.createCalls, 0)

  // Multiple overlapping mappings.
  const multiple = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings({
      tempRemoteHosts: JSON.stringify([
        mapping(),
        mapping({ hostKey: '22222222-2222-4222-8222-222222222222' })
      ])
    })
  })
  const multipleData = await multiple.worker.request('sc.data', {
    workspaceId: REMOTE_WS_ID,
    repoKey: 'k',
    path: REMOTE_ROOT,
    hostId: HOST
  })
  assert.match(multipleData.error ?? '', /multiple_mappings/)
  assert.equal(multiple.factory.createCalls, 0)
})

test('meta.workspaces includes mapped remote rows, synthetic focused rows and canonical repoKey', async () => {
  const localRepo = initRepo()
  // Focused local: local repo plus mapped remote rows.
  const localFocus = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings()
  })
  const meta = await localFocus.worker.request('meta.workspaces')
  const names = meta.repos.map((repo) => repo.name).sort()
  assert.deepEqual(names, ['local-repo', 'sample-repo'])
  const remoteRepo = meta.repos.find((repo) => repo.name === 'sample-repo')
  assert.equal(remoteRepo?.key, CANONICAL_KEY)
  assert.equal(remoteRepo?.hostId, HOST)
  assert.equal(remoteRepo?.worktrees[0].id, REMOTE_WS_ID)
  assert.equal(remoteRepo?.worktrees[0].repoKey, CANONICAL_KEY)
  assert.ok(localFocus.factory.createCalls >= 1)

  // Focused remote row in workspace.list => project scope with remote repo.
  const remoteFocus = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: {
      workspaceId: REMOTE_WS_ID,
      branch: 'refs/heads/develop',
      displayName: 'develop',
      terminals: []
    },
    settings: helperSettings()
  })
  const remoteMeta = await remoteFocus.worker.request('meta.workspaces')
  assert.equal(remoteMeta.scope, 'project')
  assert.equal(remoteMeta.repos.length, 1)
  assert.equal(remoteMeta.repos[0].key, CANONICAL_KEY)
  assert.equal(remoteMeta.repos[0].hostId, HOST)

  // Real Orca 1.4.323 shape: workspace.list has only local rows, readContext
  // returns the remote workspaceId <repoId>::<abs path>.
  const synthetic = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo)],
    projects: [localProjectRow(localRepo)],
    readContext: {
      workspaceId: REMOTE_WS_ID,
      branch: 'develop',
      displayName: 'develop',
      terminals: []
    },
    settings: helperSettings()
  })
  const syntheticMeta = await synthetic.worker.request('meta.workspaces')
  assert.equal(syntheticMeta.scope, 'project')
  assert.equal(syntheticMeta.repos.length, 1)
  const synthRepo = syntheticMeta.repos[0]
  assert.equal(synthRepo.name, 'sample-repo')
  assert.equal(synthRepo.key, CANONICAL_KEY)
  assert.equal(synthRepo.hostId, HOST)
  assert.equal(synthRepo.worktrees[0].id, REMOTE_WS_ID)
  assert.equal(synthRepo.worktrees[0].path, REMOTE_ROOT)
  assert.equal(synthRepo.worktrees[0].branch, 'develop')
  assert.equal(synthRepo.worktrees[0].isActive, true)

  // Focused synthetic remote without a matching mapping prompts explicitly.
  const syntheticUnmapped = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo)],
    projects: [localProjectRow(localRepo)],
    readContext: {
      workspaceId: REMOTE_WS_ID,
      branch: 'develop',
      displayName: 'develop',
      terminals: []
    },
    settings: helperSettings({ tempRemoteHosts: JSON.stringify([mapping({ pathPrefix: '/other' })]) })
  })
  const noticeMeta = await syntheticUnmapped.worker.request('meta.workspaces')
  assert.equal(noticeMeta.scope, 'remote-host')
  assert.match(noticeMeta.notice ?? '', /unmatched_mapping/)
  assert.equal(syntheticUnmapped.factory.createCalls, 0)

  // Synthetic focused remote with no mapping at all keeps the legacy prompt + mapping hint.
  const syntheticLegacy = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo)],
    projects: [localProjectRow(localRepo)],
    readContext: {
      workspaceId: REMOTE_WS_ID,
      branch: 'develop',
      displayName: 'develop',
      terminals: []
    }
  })
  const legacyMeta = await syntheticLegacy.worker.request('meta.workspaces')
  assert.equal(legacyMeta.scope, 'remote-host')
  assert.match(legacyMeta.notice ?? '', /此工作区由/)
  assert.match(legacyMeta.notice ?? '', /tempRemoteHosts/)
  assert.equal(syntheticLegacy.factory.createCalls, 0)

  // Explicit remote repoKey filter selects the canonical repo.
  const explicit = await localFocus.worker.request('meta.workspaces', { repoKey: CANONICAL_KEY })
  assert.equal(explicit.scope, 'explicit')
  assert.equal(explicit.repos.length, 1)
  assert.equal(explicit.repos[0].key, CANONICAL_KEY)
})

test('remote read handlers route by hostId/path through the helper client', async () => {
  const localRepo = initRepo()
  const { worker, factory } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings()
  })
  const base = { workspaceId: REMOTE_WS_ID, path: REMOTE_ROOT, hostId: HOST }

  const sc = await worker.request('sc.data', { ...base, repoKey: 'ui-key', repoName: 'sample-repo' })
  assert.equal(sc.error, undefined)
  assert.equal(sc.branch, 'develop')
  assert.equal(sc.repoKey, CANONICAL_KEY)
  assert.equal(sc.repoName, 'sample-repo')

  const diff = await worker.request('sc.diff', { ...base, file: 'README.md', staged: true })
  assert.equal(diff.path, 'README.md')
  assert.equal(diff.staged, true)
  assert.equal(diff.status, 'M')
  const commitDiff = await worker.request('sc.diff', {
    ...base,
    file: 'README.md',
    staged: false,
    base: 'parent111',
    commit: 'commit222'
  })
  assert.equal(commitDiff.path, 'README.md')
  assert.deepEqual(factory.callsOf('fileDiff')[1], [
    'README.md',
    false,
    { base: 'parent111', commit: 'commit222' },
    { timeoutMs: 15000 }
  ])

  const graph = await worker.request('graph.data', {
    repoKey: 'ui-key',
    repoName: 'sample-repo',
    path: REMOTE_ROOT,
    workspaceId: REMOTE_WS_ID,
    hostId: HOST,
    limit: 25
  })
  assert.equal(graph.error, undefined)
  assert.equal(graph.repoKey, CANONICAL_KEY)
  assert.equal(graph.commits[0].subject, 'remote commit')
  assert.deepEqual(factory.callsOf('graphData')[0], [{ limit: 25, repoName: 'sample-repo' }])

  const detail = await worker.request('graph.detail', {
    path: REMOTE_ROOT,
    workspaceId: REMOTE_WS_ID,
    hostId: HOST,
    hash: 'abc123'
  })
  assert.equal(detail.hash, 'abc123')
  const compare = await worker.request('graph.compare', {
    path: REMOTE_ROOT,
    workspaceId: REMOTE_WS_ID,
    hostId: HOST,
    from: 'a',
    to: 'uncommitted'
  })
  assert.equal(compare.to, 'uncommitted')
  const refs = await worker.request('graph.refsContaining', {
    path: REMOTE_ROOT,
    workspaceId: REMOTE_WS_ID,
    hostId: HOST,
    hash: 'a'
  })
  assert.equal(refs.refs[0].name, 'develop')
  const branches = await worker.request('git.branches', {
    path: REMOTE_ROOT,
    workspaceId: REMOTE_WS_ID,
    hostId: HOST
  })
  assert.equal(branches.branches[0].name, 'develop')
  const remotes = await worker.request('git.remotes', {
    path: REMOTE_ROOT,
    workspaceId: REMOTE_WS_ID,
    hostId: HOST
  })
  assert.equal(remotes.remotes[0].name, 'origin')
  const tag = await worker.request('git.tagDetail', {
    path: REMOTE_ROOT,
    workspaceId: REMOTE_WS_ID,
    hostId: HOST,
    name: 'v1.0'
  })
  assert.equal(tag.name, 'v1.0')

  assert.equal(factory.callsOf('scData').length, 1)
  assert.equal(factory.callsOf('fileDiff').length, 2)
  assert.equal(factory.callsOf('commitDetail').length, 1)
  assert.equal(factory.callsOf('compare').length, 1)
  assert.equal(factory.callsOf('refsContaining').length, 1)
  assert.equal(factory.callsOf('branches').length, 1)
  assert.equal(factory.callsOf('remotes').length, 1)
  assert.equal(factory.callsOf('tagDetail').length, 1)
  assert.equal(factory.createCalls, 1, 'persistent per-workspace client reused')
  assert.equal(factory.clients[0].workspace.hostKey, HOST_KEY)
  assert.equal(factory.clients[0].workspace.workspaceId, REMOTE_WS_ID)
  assert.equal(factory.clients[0].workspace.rootPath, REMOTE_ROOT)

  // Local host/path never touches the factory or helper client.
  writeFile(localRepo, 'README.md', 'local change\n')
  const localSc = await worker.request('sc.data', {
    workspaceId: 'w-local',
    repoKey: 'local::p-local',
    path: localRepo,
    hostId: 'local',
    repoName: 'local-repo'
  })
  assert.equal(localSc.branch, 'main')
  assert.ok(localSc.changes.some((change) => change.path === 'README.md'))
  const callsBefore = factory.createCalls
  const localGraph = await worker.request('graph.data', {
    repoKey: 'local::p-local',
    repoName: 'local-repo',
    path: localRepo,
    hostId: 'local',
    limit: 5
  })
  assert.equal(localGraph.commits.length, 1)
  assert.equal(factory.createCalls, callsBefore)
})

function writeFile(dir: string, rel: string, content: string): void {
  fs.writeFileSync(path.join(dir, rel), content, 'utf8')
}

test('mapped remote write handlers route through the helper client with zero local side effects', async () => {
  const localRepo = initRepo()
  const { host, worker, factory } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings()
  })
  const base = { workspaceId: REMOTE_WS_ID, path: REMOTE_ROOT, hostId: HOST }
  const branchBefore = gitOk(localRepo, ['branch', '--list']).trim()
  const headBefore = gitOk(localRepo, ['rev-parse', 'HEAD']).trim()

  const gitOpResult = await worker.request('git.op', {
    ...base,
    action: 'create-branch',
    name: 'remote-branch'
  })
  assert.equal(gitOpResult.ok, true)
  assert.equal(gitOpResult.output, 'done')
  assert.deepEqual(factory.callsOf('gitOp')[0], [{ action: 'create-branch', name: 'remote-branch' }])

  const commit = await worker.request('sc.commit', {
    ...base,
    message: 'remote commit',
    mode: 'all',
    expectedHead: 'a'.repeat(40),
    statusDigest: 'abcd1234abcd1234'
  })
  assert.equal(commit.committed, true)
  assert.equal(commit.hash, 'f'.repeat(40))
  assert.deepEqual(factory.callsOf('commitSc')[0], [
    { message: 'remote commit', mode: 'all', expectedHead: 'a'.repeat(40), statusDigest: 'abcd1234abcd1234' }
  ])

  assert.equal((await worker.request('sc.stage', { ...base, files: ['README.md'] })).ok, true)
  assert.equal((await worker.request('sc.unstage', { ...base, files: ['README.md'] })).ok, true)
  assert.equal((await worker.request('sc.discard', { ...base, files: ['README.md'] })).ok, true)
  assert.equal((await worker.request('sc.checkout', { ...base, ref: 'main' })).ok, true)
  assert.equal((await worker.request('sc.sync', base)).ok, true)
  assert.deepEqual(factory.callsOf('stageSc')[0], [['README.md']])
  assert.deepEqual(factory.callsOf('unstageSc')[0], [['README.md']])
  assert.deepEqual(factory.callsOf('discardSc')[0], [['README.md']])
  assert.deepEqual(factory.callsOf('checkoutSc')[0], ['main'])
  assert.equal(factory.callsOf('syncSc').length, 1)

  // Local writes still use the local host and never touch the helper client.
  const beforeCalls = factory.createCalls
  const localOp = await worker.request('git.op', {
    path: localRepo,
    workspaceId: 'w-local',
    hostId: 'local',
    action: 'create-branch',
    name: 'local-branch'
  })
  assert.equal(localOp.ok, true)
  assert.equal(gitOk(localRepo, ['branch', '--list', 'local-branch']).trim(), 'local-branch')
  assert.equal(factory.createCalls, beforeCalls)

  assert.equal(gitOk(localRepo, ['branch', '--list', 'remote-branch']).trim(), '')
  assert.equal(gitOk(localRepo, ['rev-parse', 'HEAD']).trim(), headBefore)
  assert.notEqual(gitOk(localRepo, ['branch', '--list']).trim(), branchBefore)
  assert.equal(fs.existsSync(path.join(localRepo, '.orca-git-graph')), false)
  assert.equal(fs.existsSync(REMOTE_ROOT), false)
  assert.equal(host.callsOf('workspace.open').length, 0)
})

test('remote graph.open and sc.openDiff write metadata through the helper then call editor.open directly', async () => {
  const localRepo = initRepo()
  const { host, worker, factory } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: REMOTE_WS_ID, branch: 'develop', displayName: 'develop', terminals: [] },
    settings: helperSettings()
  })
  const graphOpen = await worker.request('graph.open', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    hostId: HOST,
    path: REMOTE_ROOT,
    branch: 'develop'
  })
  assert.equal(graphOpen.opened, true)
  const graphRel = graphDocumentRelPath(CANONICAL_KEY, true)
  assert.equal(graphOpen.path, `${REMOTE_ROOT}/${graphRel}`)
  assert.deepEqual(factory.callsOf('writeGraphDocument')[0], [
    {
      workspaceId: REMOTE_WS_ID,
      repoKey: CANONICAL_KEY,
      repoName: 'sample-repo',
      hostId: HOST,
      path: REMOTE_ROOT,
      branch: 'develop',
      reuseTab: true
    }
  ])
  assert.deepEqual(factory.callsOf('fileStat')[0], [graphRel])

  const diffOpen = await worker.request('sc.openDiff', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    hostId: HOST,
    path: REMOTE_ROOT,
    file: 'src/a.ts',
    staged: false
  })
  assert.equal(diffOpen.opened, true)
  const diffRel = diffDocumentRelPath(REMOTE_ROOT, 'src/a.ts', false)
  assert.equal(diffOpen.path, `${REMOTE_ROOT}/${diffRel}`)
  assert.deepEqual(factory.callsOf('writeDiffDocument')[0], [
    {
      workspaceId: REMOTE_WS_ID,
      repoKey: CANONICAL_KEY,
      repoName: 'sample-repo',
      hostId: HOST,
      path: REMOTE_ROOT,
      file: 'src/a.ts',
      staged: false,
      reuseTab: true
    }
  ])
  assert.equal(diffRel, '.orca-git-graph/diffs/preview.orcdiff')

  const commitDiffOpen = await worker.request('sc.openDiff', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    hostId: HOST,
    path: REMOTE_ROOT,
    file: 'src/a.ts',
    staged: false,
    base: 'parent111',
    commit: 'commit222'
  })
  assert.equal(commitDiffOpen.opened, true)
  const commitDiffRel = diffDocumentRelPath(REMOTE_ROOT, 'src/a.ts', false, 'parent111', 'commit222')
  assert.equal(commitDiffOpen.path, `${REMOTE_ROOT}/${commitDiffRel}`)
  assert.equal(commitDiffRel, diffRel, 'commit diff reuses the same preview document')
  assert.deepEqual(factory.callsOf('writeDiffDocument')[1], [
    {
      workspaceId: REMOTE_WS_ID,
      repoKey: CANONICAL_KEY,
      repoName: 'sample-repo',
      hostId: HOST,
      path: REMOTE_ROOT,
      file: 'src/a.ts',
      staged: false,
      base: 'parent111',
      commit: 'commit222',
      reuseTab: true
    }
  ])

  const editorCalls = host.callsOf('editor.open') as { workspaceId: string; path: string }[]
  // Diff opens call editor.open twice: the second call activates/focuses the
  // now-existing tab (re-clicking an existing diff also focuses it).
  assert.deepEqual(editorCalls, [
    { workspaceId: REMOTE_WS_ID, path: graphRel },
    { workspaceId: REMOTE_WS_ID, path: diffRel },
    { workspaceId: REMOTE_WS_ID, path: diffRel },
    { workspaceId: REMOTE_WS_ID, path: commitDiffRel },
    { workspaceId: REMOTE_WS_ID, path: commitDiffRel }
  ])
  assert.equal(host.callsOf('workspace.open').length, 0, 'never calls workspace.open for remote workspaces')
  assert.equal(fs.existsSync(path.join(localRepo, '.orca-git-graph')), false)
  assert.equal(fs.existsSync(REMOTE_ROOT), false)

  // Unfocused remote workspace: explicit reason, no metadata write and no editor.open/workspace.open.
  const unfocused = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: 'w-local', branch: 'refs/heads/main', displayName: 'local', terminals: [] },
    settings: helperSettings()
  })
  const noFocusGraph = await unfocused.worker.request('graph.open', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    hostId: HOST,
    path: REMOTE_ROOT,
    branch: 'develop'
  })
  assert.equal(noFocusGraph.opened, false)
  assert.match(noFocusGraph.reason ?? '', /not focused|workspace\.open is unsupported/)
  assert.equal(unfocused.factory.callsOf('writeGraphDocument').length, 0)
  assert.equal(unfocused.host.callsOf('editor.open').length, 0)
  assert.equal(unfocused.host.callsOf('workspace.open').length, 0)
  const noFocusDiff = await unfocused.worker.request('sc.openDiff', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    hostId: HOST,
    path: REMOTE_ROOT,
    file: 'README.md',
    staged: true
  })
  assert.equal(noFocusDiff.opened, false)
  assert.match(noFocusDiff.reason ?? '', /not focused|workspace\.open is unsupported/)
  assert.equal(unfocused.factory.callsOf('writeDiffDocument').length, 0)

  // Missing remote metadata file is validated through the helper before editor.open.
  const missingFactory = new CountingFactory()
  const originalCreate = missingFactory.createClient.bind(missingFactory)
  missingFactory.createClient = (m, w) => {
    const client = originalCreate(m, w)
    client.fileStat = async () => ({ exists: false, isFile: false, size: null })
    return client
  }
  const missing = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: REMOTE_WS_ID, branch: 'develop', displayName: 'develop', terminals: [] },
    settings: helperSettings(),
    factory: missingFactory
  })
  const missingOpen = await missing.worker.request('graph.open', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    hostId: HOST,
    path: REMOTE_ROOT,
    branch: 'develop'
  })
  assert.equal(missingOpen.opened, false)
  assert.match(missingOpen.reason ?? '', /Remote metadata file does not exist/)
  assert.equal(missing.host.callsOf('editor.open').length, 0)
  assert.equal(missing.host.callsOf('workspace.open').length, 0)
  assert.equal(missing.factory.callsOf('writeGraphDocument').length, 1)

  // Structured helper errors surface explicitly; writes are not reported as success.
  const errorFactory = new CountingFactory({
    writeGraphDocument: new RemoteHelperError('conflict', 'etag mismatch'),
    gitOp: new RemoteHelperError('locked', 'index.lock exists'),
    commitSc: new RemoteHelperError('uncertain', 'write timed out; refresh')
  })
  const errored = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: REMOTE_WS_ID, branch: 'develop', displayName: 'develop', terminals: [] },
    settings: helperSettings({ tempRemoteHosts: JSON.stringify([mapping()]) }),
    factory: errorFactory
  })
  const conflictOpen = await errored.worker.request('graph.open', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    hostId: HOST,
    path: REMOTE_ROOT,
    branch: 'develop'
  })
  assert.equal(conflictOpen.opened, false)
  assert.match(conflictOpen.reason ?? '', /Remote helper error \(conflict\)/)
  const locked = await errored.worker.request('git.op', {
    workspaceId: REMOTE_WS_ID,
    path: REMOTE_ROOT,
    hostId: HOST,
    action: 'fetch'
  })
  assert.equal(locked.ok, false)
  assert.match(locked.reason ?? '', /Remote helper error \(locked\)/)
  const uncertain = await errored.worker.request('sc.commit', {
    workspaceId: REMOTE_WS_ID,
    path: REMOTE_ROOT,
    hostId: HOST,
    message: 'msg',
    mode: 'all'
  })
  assert.equal(uncertain.committed, false)
  assert.match(uncertain.reason ?? '', /Remote helper error \(uncertain\)/)
  assert.equal(errored.host.callsOf('editor.open').length, 0)
  assert.equal(errored.host.callsOf('workspace.open').length, 0)
})

test('remote file.open validates existence and focused workspace, calls editor.open directly', async () => {
  const localRepo = initRepo()
  // Focused remote row => opens directly through editor.open (never workspace.open).
  const focused = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: REMOTE_WS_ID, branch: 'develop', displayName: 'develop', terminals: [] },
    settings: helperSettings()
  })
  const opened = await focused.worker.request('file.open', {
    workspaceId: REMOTE_WS_ID,
    path: 'README.md'
  })
  assert.equal(opened.opened, true)
  assert.equal(focused.host.callsOf('workspace.open').length, 0)
  const editorCalls = focused.host.callsOf('editor.open') as { workspaceId: string; path: string }[]
  assert.equal(editorCalls.length, 1)
  assert.deepEqual(editorCalls[0], { workspaceId: REMOTE_WS_ID, path: 'README.md' })

  // Missing remote file is rejected before editor.open (never trust opened:true).
  const missingWorker = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: REMOTE_WS_ID, branch: 'develop', displayName: 'develop', terminals: [] },
    settings: helperSettings(),
    factory: new CountingFactory()
  })
  const factory = missingWorker.factory
  const originalCreate = factory.createClient.bind(factory)
  factory.createClient = (m, w) => {
    const client = originalCreate(m, w)
    client.fileStat = async () => ({ exists: false, isFile: false, size: null })
    return client
  }
  const notFound = await missingWorker.worker.request('file.open', {
    workspaceId: REMOTE_WS_ID,
    path: 'missing.txt'
  })
  assert.equal(notFound.opened, false)
  assert.match(notFound.reason ?? '', /does not exist/)
  assert.equal(missingWorker.host.callsOf('editor.open').length, 0)

  // Not focused => explicit reason without workspace.open or editor.open.
  const notFocused = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: 'w-local', branch: 'refs/heads/main', displayName: 'local', terminals: [] },
    settings: helperSettings()
  })
  const noFocus = await notFocused.worker.request('file.open', {
    workspaceId: REMOTE_WS_ID,
    path: 'README.md'
  })
  assert.equal(noFocus.opened, false)
  assert.match(noFocus.reason ?? '', /not focused|workspace\.open is unsupported/)
  assert.equal(notFocused.host.callsOf('workspace.open').length, 0)
  assert.equal(notFocused.host.callsOf('editor.open').length, 0)

  // Synthetic focused remote workspace (workspace.list has only local rows).
  const synthetic = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo)],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: REMOTE_WS_ID, branch: 'develop', displayName: 'develop', terminals: [] },
    settings: helperSettings()
  })
  const synthOpen = await synthetic.worker.request('file.open', {
    workspaceId: REMOTE_WS_ID,
    path: 'README.md'
  })
  assert.equal(synthOpen.opened, true)
  assert.equal(synthetic.host.callsOf('workspace.open').length, 0)
  assert.equal(synthetic.host.callsOf('editor.open').length, 1)
})

test('helper read errors map to explicit structured messages in remote handlers', async () => {
  const localRepo = initRepo()
  const errors: Record<string, Error> = {
    scData: new RemoteHelperError('forbidden_path', 'escaped root'),
    graphData: new RemoteHelperError('timeout', 'read timed out'),
    commitDetail: new RemoteHelperError('not_found', 'unknown commit'),
    fileDiff: new RemoteHelperError('too_large', 'patch too big'),
    remotes: new RemoteHelperError('git_failed', 'git failed')
  }
  class ErrorClient extends FakeClient {
    override async scData(): Promise<ScData> {
      throw errors.scData
    }
    override async graphData(): Promise<GraphData> {
      throw errors.graphData
    }
    override async commitDetail(): Promise<CommitDetail> {
      throw errors.commitDetail
    }
    override async fileDiff(): Promise<ScFileDiff> {
      throw errors.fileDiff
    }
    override async remotes(): Promise<RemoteInfo[]> {
      throw errors.remotes
    }
  }
  const factory: RemoteHelperFactory = {
    createClient: (m, w) => new ErrorClient(m, w),
    dispose: async () => {}
  }
  const { worker } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings(),
    factory: factory as unknown as CountingFactory
  })
  const base = { workspaceId: REMOTE_WS_ID, path: REMOTE_ROOT, hostId: HOST }
  const sc = await worker.request('sc.data', { ...base, repoKey: 'k' })
  assert.match(sc.error ?? '', /Remote helper error \(forbidden_path\)/)
  const graph = await worker.request('graph.data', { ...base, repoKey: 'k', repoName: 'sample-repo' })
  assert.match(graph.error ?? '', /Remote helper error \(timeout\)/)

  const expectReject = async (fn: () => Promise<unknown>, pattern: RegExp) => {
    let caught: unknown
    try {
      await fn()
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof Error)
    assert.match((caught as Error).message, pattern)
  }
  await expectReject(
    () => worker.request('graph.detail', { ...base, hash: 'abc' }),
    /Remote helper error \(not_found\)/
  )
  await expectReject(
    () => worker.request('sc.diff', { ...base, file: 'README.md', staged: false }),
    /Remote helper error \(too_large\)/
  )
  await expectReject(
    () => worker.request('git.remotes', { ...base }),
    /Remote helper error \(git_failed\)/
  )
})

test('standard mode and host-local simulation never construct or call the helper factory', async () => {
  const localRepo = initRepo()
  const factory = new CountingFactory()
  const standard = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: REMOTE_WS_ID, branch: 'develop', displayName: 'develop', terminals: [] },
    settings: helperSettings({ 'remoteExecution.mode': 'standard' }),
    factory
  })
  const sc = await standard.worker.request('sc.data', {
    workspaceId: REMOTE_WS_ID,
    repoKey: 'k',
    path: REMOTE_ROOT,
    hostId: HOST
  })
  assert.match(sc.error ?? '', /remoteExecution\.mode is "standard"/)
  const graph = await standard.worker.request('graph.data', {
    repoKey: 'k',
    repoName: 'sample-repo',
    path: REMOTE_ROOT,
    workspaceId: REMOTE_WS_ID,
    hostId: HOST
  })
  assert.match(graph.error ?? '', /standard/)
  const meta = await standard.worker.request('meta.workspaces')
  assert.equal(meta.scope, 'remote-host')
  assert.match(meta.notice ?? '', /standard/)
  assert.equal(factory.createCalls, 0)
  // Remote writes and metadata opens are also explicitly rejected in standard mode with zero helper calls.
  const standardOp = await standard.worker.request('git.op', {
    workspaceId: REMOTE_WS_ID,
    path: REMOTE_ROOT,
    hostId: HOST,
    action: 'create-branch',
    name: 'must-not-create'
  })
  assert.equal(standardOp.ok, false)
  assert.match(standardOp.reason ?? '', /remoteExecution\.mode is "standard"/)
  const standardCommit = await standard.worker.request('sc.commit', {
    workspaceId: REMOTE_WS_ID,
    path: REMOTE_ROOT,
    hostId: HOST,
    message: 'must not commit',
    mode: 'all'
  })
  assert.equal(standardCommit.committed, false)
  assert.match(standardCommit.reason ?? '', /standard/)
  const standardGraphOpen = await standard.worker.request('graph.open', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    hostId: HOST,
    path: REMOTE_ROOT,
    branch: 'develop'
  })
  assert.equal(standardGraphOpen.opened, false)
  assert.match(standardGraphOpen.reason ?? '', /standard/)
  const standardDiffOpen = await standard.worker.request('sc.openDiff', {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    hostId: HOST,
    path: REMOTE_ROOT,
    file: 'README.md',
    staged: false
  })
  assert.equal(standardDiffOpen.opened, false)
  assert.match(standardDiffOpen.reason ?? '', /standard/)
  assert.equal(factory.createCalls, 0)
  // Local workspace still works in standard mode, still without factory calls.
  const localSc = await standard.worker.request('sc.data', {
    workspaceId: 'w-local',
    repoKey: 'local::p-local',
    path: localRepo,
    hostId: 'local'
  })
  assert.equal(localSc.branch, 'main')
  assert.equal(factory.createCalls, 0)

  // Host-local / service-hosted simulation: all rows are local even though a
  // tempRemoteHosts mapping is configured in settings.
  const hostLocalFactory = new CountingFactory()
  const hostLocal = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo)],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings(),
    factory: hostLocalFactory
  })
  const hostSc = await hostLocal.worker.request('sc.data', {
    workspaceId: 'w-local',
    repoKey: 'local::p-local',
    path: localRepo,
    hostId: 'local'
  })
  assert.equal(hostSc.branch, 'main')
  const hostGraph = await hostLocal.worker.request('graph.data', {
    repoKey: 'local::p-local',
    repoName: 'local-repo',
    path: localRepo,
    hostId: 'local'
  })
  assert.equal(hostGraph.commits.length, 1)
  const hostMeta = await hostLocal.worker.request('meta.workspaces')
  assert.equal(hostMeta.repos.length, 1)
  assert.equal(hostLocalFactory.createCalls, 0)

  // RemoteRouter directly: factory is not constructed for standard/unmatched/local.
  const settingsStore: Record<string, unknown> = helperSettings({
    'remoteExecution.mode': 'standard'
  })
  const fakeOrca = {
    settings: {
      get: async () => settingsStore,
      set: async () => {}
    }
  } as unknown as ConstructorParameters<typeof RemoteRouter>[0]
  const router = new RemoteRouter(fakeOrca, { remoteFactory: new CountingFactory() })
  const standardResult = await router.resolveReadTarget({
    hostId: HOST,
    path: REMOTE_ROOT,
    workspaceId: REMOTE_WS_ID
  })
  assert.equal(standardResult.kind, 'error')
  assert.equal(router.factoryConstructed, false)
})

test('synthetic unregistered remote linked/submodule worktrees bridge Graph/Diff locally and read through helper', async () => {
  const localRepo = initRepo()
  const linkedSharedCache = `${REMOTE_PREFIX}/.feature-branch_20261225/shared-lib`
  const submodulePath = `${REMOTE_PREFIX}/ui/ui-manager`
  const linkedId = `remote-worktree:${HOST_KEY}::${linkedSharedCache}`
  const submoduleId = `remote-worktree:${HOST_KEY}::${submodulePath}`
  const linkedRepoKey = `${HOST_KEY}::${linkedSharedCache}/.git`
  const submoduleRepoKey = `${HOST_KEY}::${submodulePath}/.git/modules/ui-manager`
  const { worker, factory, host } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo)],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings()
  })

  // Orca-managed linked worktree under .feature-branch_*.
  const graph = await worker.request('graph.open', {
    workspaceId: linkedId,
    repoKey: linkedRepoKey,
    repoName: 'shared-lib',
    hostId: HOST,
    path: linkedSharedCache,
    branch: 'tmp/startup-opt-fix-20261226'
  })
  assert.equal(graph.opened, true)
  assert.equal(graph.bridged, true)
  assert.equal(graph.visible, true)
  assert.equal(graph.bridgeWorkspaceId, 'w-local')
  assert.equal(factory.callsOf('writeGraphDocument').length, 0)
  assert.equal(host.callsOf('workspace.open').length, 0)
  const graphOpen = host.callsOf('editor.open')[0] as { workspaceId: string; path: string }
  assert.equal(graphOpen.workspaceId, 'w-local')
  assert.equal(graphOpen.path, '.orca-git-graph/preview.orcg')
  const graphDescriptor = JSON.parse(fs.readFileSync(graph.path as string, 'utf8')) as Record<string, unknown>
  assert.equal(graphDescriptor.kind, 'git-graph')
  assert.equal(graphDescriptor.workspaceId, linkedId)
  assert.equal(graphDescriptor.repoKey, linkedRepoKey)
  assert.equal(graphDescriptor.repoName, 'shared-lib')
  assert.equal(graphDescriptor.hostId, HOST)
  assert.equal(graphDescriptor.path, linkedSharedCache)
  assert.equal(graphDescriptor.repoRoot, linkedSharedCache)
  assert.equal(graphDescriptor.branch, 'tmp/startup-opt-fix-20261226')

  // Helper reads route by hostId/path with the synthetic workspaceId.
  const sc = await worker.request('sc.data', {
    workspaceId: linkedId,
    repoKey: linkedRepoKey,
    repoName: 'shared-lib',
    path: linkedSharedCache,
    hostId: HOST
  })
  assert.equal(sc.error, undefined)
  assert.equal(sc.path, linkedSharedCache)
  const gd = await worker.request('graph.data', {
    workspaceId: linkedId,
    repoKey: linkedRepoKey,
    repoName: 'shared-lib',
    path: linkedSharedCache,
    hostId: HOST,
    limit: 5
  })
  assert.equal(gd.error, undefined)
  assert.equal(gd.path, linkedSharedCache)
  assert.equal(gd.commits.length, 1)
  assert.equal(factory.callsOf('graphData').length, 1)
  const fileDiff = await worker.request('sc.diff', {
    workspaceId: linkedId,
    path: linkedSharedCache,
    file: 'README.md',
    staged: false,
    hostId: HOST
  })
  assert.equal(fileDiff.path, 'README.md')
  assert.equal(fileDiff.oldText, 'old\n')
  assert.equal(fileDiff.newText, 'new\n')
  assert.equal(factory.callsOf('fileDiff').length, 1)
  const detail = await worker.request('graph.detail', {
    workspaceId: linkedId,
    path: linkedSharedCache,
    hostId: HOST,
    hash: 'abc123'
  })
  assert.equal(detail.hash, 'abc123')
  assert.equal(factory.callsOf('commitDetail').length, 1)
  const compare = await worker.request('graph.compare', {
    workspaceId: linkedId,
    path: linkedSharedCache,
    hostId: HOST,
    from: 'aaa',
    to: 'bbb'
  })
  assert.equal(compare.from, 'aaa')
  assert.equal(compare.to, 'bbb')
  assert.equal(factory.callsOf('compare').length, 1)

  // Commit file diff bridge into local descriptor (no remote metadata write).
  const diff = await worker.request('sc.openDiff', {
    workspaceId: linkedId,
    repoKey: linkedRepoKey,
    repoName: 'shared-lib',
    path: linkedSharedCache,
    file: 'README.md',
    staged: false,
    base: 'aaa',
    commit: 'bbb',
    hostId: HOST
  })
  assert.equal(diff.opened, true)
  assert.equal(diff.bridged, true)
  assert.equal(diff.visible, true)
  assert.equal(diff.bridgeWorkspaceId, 'w-local')
  assert.equal(factory.callsOf('writeDiffDocument').length, 0)
  const diffOpen = host.callsOf('editor.open')[1] as { workspaceId: string; path: string }
  assert.equal(diffOpen.workspaceId, 'w-local')
  assert.equal(diffOpen.path, '.orca-git-graph/diffs/preview.orcdiff')
  assert.equal(host.callsOf('editor.open').length, 3, 'diff tab is re-opened to activate/focus it')
  assert.deepEqual(host.callsOf('editor.open')[2], diffOpen)
  const diffDescriptor = JSON.parse(fs.readFileSync(diff.path as string, 'utf8')) as Record<string, unknown>
  assert.equal(diffDescriptor.kind, 'git-diff')
  assert.equal(diffDescriptor.workspaceId, linkedId)
  assert.equal(diffDescriptor.hostId, HOST)
  assert.equal(diffDescriptor.path, linkedSharedCache)
  assert.equal(diffDescriptor.file, 'README.md')
  assert.equal(diffDescriptor.base, 'aaa')
  assert.equal(diffDescriptor.commit, 'bbb')
  assert.equal(diffDescriptor.repoRoot, linkedSharedCache)

  // Unregistered submodule repo also bridges Graph and working-tree diff.
  const subGraph = await worker.request('graph.open', {
    workspaceId: submoduleId,
    repoKey: submoduleRepoKey,
    repoName: 'ui/ui-manager',
    hostId: HOST,
    path: submodulePath,
    branch: 'tmp/startup-opt-fix-20261226'
  })
  assert.equal(subGraph.opened, true)
  assert.equal(subGraph.bridged, true)
  assert.equal(subGraph.visible, true)
  assert.equal(subGraph.bridgeWorkspaceId, 'w-local')
  const subDiff = await worker.request('sc.openDiff', {
    workspaceId: submoduleId,
    repoKey: submoduleRepoKey,
    repoName: 'ui/ui-manager',
    path: submodulePath,
    file: 'README.md',
    staged: true,
    hostId: HOST
  })
  assert.equal(subDiff.opened, true)
  assert.equal(subDiff.bridged, true)
  assert.equal(subDiff.visible, true)
  assert.equal(factory.callsOf('writeDiffDocument').length, 0)
  const subDiffDescriptor = JSON.parse(fs.readFileSync(subDiff.path as string, 'utf8')) as Record<string, unknown>
  assert.equal(subDiffDescriptor.kind, 'git-diff')
  assert.equal(subDiffDescriptor.workspaceId, submoduleId)
  assert.equal(subDiffDescriptor.hostId, HOST)
  assert.equal(subDiffDescriptor.path, submodulePath)
  assert.equal(subDiffDescriptor.staged, true)
  assert.equal(subDiffDescriptor.repoRoot, submodulePath)
  const subSc = await worker.request('sc.data', {
    workspaceId: submoduleId,
    repoKey: submoduleRepoKey,
    repoName: 'ui/ui-manager',
    path: submodulePath,
    hostId: HOST
  })
  assert.equal(subSc.error, undefined)
  assert.equal(subSc.path, submodulePath)

  // Regular file open remains explicitly unsupported for unregistered repos.
  const editorCallsBefore = host.callsOf('editor.open').length
  const file = await worker.request('file.open', {
    workspaceId: submoduleId,
    path: 'README.md'
  })
  assert.equal(file.opened, false)
  assert.match(file.reason ?? '', /not registered as an Orca workspace/)
  assert.equal(host.callsOf('editor.open').length, editorCallsBefore)
})

test('worker sc.data caps huge remote helper responses with exact totals, pagination and status bar count', async () => {
  const localRepo = initRepo()
  const factory = new CountingFactory({ scDataTotal: 51004 })
  const { worker, host } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    settings: helperSettings(),
    factory
  })
  const baseInput = {
    workspaceId: REMOTE_WS_ID,
    repoKey: 'k',
    repoName: 'sample-repo',
    path: REMOTE_ROOT,
    hostId: HOST
  }
  const first = await worker.request('sc.data', baseInput)
  assert.equal(first.error, undefined)
  assert.equal(first.totalChanges, 51004)
  assert.equal(first.counts?.total, 51004)
  assert.equal(first.counts?.untracked, 51004)
  assert.equal(first.counts?.staged, 0)
  assert.equal(first.truncated, true)
  assert.equal(first.changes.length, 500)
  assert.equal(first.offset, 0)
  assert.equal(first.nextOffset, 500)
  const bytes = Buffer.byteLength(JSON.stringify(first), 'utf8')
  assert.ok(bytes <= 512 * 1024)
  assert.ok(bytes < 1024 * 1024, 'worker sc.data must stay under Orca 1 MB plugin response limit')

  const second = await worker.request('sc.data', { ...baseInput, offset: 500, limit: 100 })
  assert.equal(second.changes.length, 100)
  assert.equal(second.changes[0].path, 'huge/dir/file-000500.txt')
  assert.equal(second.offset, 500)
  assert.equal(second.nextOffset, 600)
  assert.equal(second.totalChanges, 51004)
  assert.equal(second.truncated, true)

  await new Promise((resolve) => setTimeout(resolve, 80))
  const updates = host.callsOf('statusBar.update') as { text?: string; tooltip?: string }[]
  const last = updates[updates.length - 1]
  assert.match(last?.text ?? '', /Source Control \(51004\)/)
  assert.match(last?.tooltip ?? '', /51004 pending changes/)
})

test('remote sc.diff passes a helper timeout and surfaces timeout/helper errors', async () => {
  const localRepo = initRepo()
  const factory = new CountingFactory()
  const { worker } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: REMOTE_WS_ID, branch: 'develop', displayName: 'develop', terminals: [] },
    settings: helperSettings(),
    factory
  })
  const base = {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    path: REMOTE_ROOT,
    file: 'sample-script.sh',
    staged: false,
    hostId: HOST
  }
  const diff = await worker.request('sc.diff', base)
  assert.equal(diff.path, 'sample-script.sh')
  assert.equal(diff.status, 'M')
  const call = factory.callsOf('fileDiff')[0] as unknown[]
  assert.equal(call[0], 'sample-script.sh')
  assert.deepEqual(call[3], { timeoutMs: 15000 }, 'remote diff request is bounded by a helper timeout')

  const timeoutFactory = new CountingFactory({
    fileDiff: new RemoteHelperError('timeout', 'Remote helper request "diff.file" timed out after 15000ms')
  })
  const timedOut = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: REMOTE_WS_ID, branch: 'develop', displayName: 'develop', terminals: [] },
    settings: helperSettings(),
    factory: timeoutFactory
  })
  await assert.rejects(
    () => timedOut.worker.request('sc.diff', base),
    /timed out after 15000ms/
  )
})

test('remote sc.openDiff reuses one preview descriptor across files and scopes', async () => {
  const localRepo = initRepo()
  const { host, worker, factory } = await mountRemote({
    workspaces: [localWorkspaceRow(localRepo), remoteWorkspaceRow()],
    projects: [localProjectRow(localRepo)],
    readContext: { workspaceId: REMOTE_WS_ID, branch: 'develop', displayName: 'develop', terminals: [] },
    settings: helperSettings()
  })
  const base = {
    workspaceId: REMOTE_WS_ID,
    repoKey: CANONICAL_KEY,
    repoName: 'sample-repo',
    hostId: HOST,
    path: REMOTE_ROOT
  }
  const inputs = [
    { ...base, file: 'src/a.ts', staged: false },
    { ...base, file: 'src/b.ts', staged: false },
    { ...base, file: 'src/b.ts', staged: true },
    { ...base, file: 'src/a.ts', staged: false, base: 'parent111', commit: 'commit222' }
  ]
  const previewRel = diffDocumentRelPath(REMOTE_ROOT, 'src/a.ts', false)
  assert.equal(previewRel, '.orca-git-graph/diffs/preview.orcdiff')
  for (const input of inputs) {
    const opened = await worker.request('sc.openDiff', input)
    assert.equal(opened.opened, true)
    assert.equal(opened.path, REMOTE_ROOT + '/' + previewRel)
  }
  const writes = factory.callsOf('writeDiffDocument') as Array<[Record<string, unknown>]>
  assert.equal(writes.length, 4)
  assert.deepEqual(writes.map((call) => call[0].file), ['src/a.ts', 'src/b.ts', 'src/b.ts', 'src/a.ts'])
  assert.deepEqual(writes.map((call) => call[0].staged), [false, false, true, false])
  assert.equal(writes[3][0].base, 'parent111')
  assert.equal(writes[3][0].commit, 'commit222')
  const editorCalls = host.callsOf('editor.open') as Array<{ workspaceId: string; path: string }>
  assert.equal(editorCalls.length, 8)
  assert.ok(editorCalls.every((call) => call.workspaceId === REMOTE_WS_ID && call.path === previewRel))
  assert.equal(new Set(editorCalls.map((call) => call.path)).size, 1, 'all remote diff clicks target one preview tab path')
})

test('remote helper config allows blank nodePath/helperPath and autoDeployHelper (default true, boolean validated)', () => {
  const rawEmpty = parseRemoteExecutionConfig({
    'remoteExecution.mode': 'helper',
    tempRemoteHosts: JSON.stringify([
      {
        ...mapping(),
        nodePath: '',
        helperPath: '',
        authMethod: 'password'
      }
    ])
  })
  assert.deepEqual(rawEmpty.errors, [])
  assert.equal(rawEmpty.hosts.length, 1)
  assert.equal(rawEmpty.hosts[0].nodePath, '')
  assert.equal(rawEmpty.hosts[0].helperPath, '')
  assert.equal(rawEmpty.hosts[0].autoDeployHelper, true)
  const rawDisabled = parseRemoteExecutionConfig({
    tempRemoteHosts: JSON.stringify([{ ...mapping(), autoDeployHelper: false }])
  })
  assert.deepEqual(rawDisabled.errors, [])
  assert.equal(rawDisabled.hosts[0].autoDeployHelper, false)
  const rawBad = parseRemoteExecutionConfig({
    tempRemoteHosts: JSON.stringify([{ ...mapping(), autoDeployHelper: 'yes' }])
  })
  assert.match(rawBad.errors.join('; '), /autoDeployHelper: must be a boolean/)
  const omittedPaths = parseRemoteExecutionConfig({
    tempRemoteHosts: JSON.stringify([
      {
        hostKey: HOST_KEY,
        matchHostId: HOST,
        pathPrefix: REMOTE_PREFIX,
        transport: 'ssh-stdio',
        sshTarget: 'remote-server',
        allowRoots: [REMOTE_PREFIX],
        createdAt: 1
      }
    ])
  })
  assert.deepEqual(omittedPaths.errors, [])
  assert.equal(omittedPaths.hosts[0].nodePath, '')
  assert.equal(omittedPaths.hosts[0].helperPath, '')
})

test('remote.deployHelper persists auto-detected helperPath/nodePath, preserves secrets/allowRoots and redacts errors', async () => {
  const password = 'deploy-worker-password-secret'
  const resolvedHelperPath =
    '/home/tester/.local/share/orca-git-graph/helper/adapters/remote-helper/helper/main.js'
  const resolvedNodePath = '/home/tester/.nvm/versions/node/v20.20.2/bin/node'
  const backup = '/home/tester/.local/share/orca-git-graph/helper.bak-20261229-101010'
  let captured: DeployHelperOptions | null = null
  const runner = async (options: DeployHelperOptions): Promise<DeployHelperResult> => {
    captured = options
    return {
      ok: true,
      helperPath: resolvedHelperPath,
      nodePath: resolvedNodePath,
      helperVersion: '0.4.0',
      files: 12,
      bytes: 123456,
      backup,
      autoDetectedNode: true
    }
  }
  const emptyMapping = mapping({
    authMethod: 'password',
    nodePath: '',
    helperPath: '',
    autoDeployHelper: true
  })
  const mounted = await mountRemote({
    settings: helperSettings({ tempRemoteHosts: JSON.stringify([emptyMapping]) }),
    secrets: { [sshPasswordSecretKey(HOST_KEY)]: password },
    deps: { remoteDeployRunner: runner }
  })
  const result = await mounted.worker.request('remote.deployHelper', { hostKey: HOST_KEY })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.helperPath, resolvedHelperPath)
  assert.equal(result.nodePath, resolvedNodePath)
  assert.equal(result.helperVersion, '0.4.0')
  assert.equal(result.files, 12)
  assert.equal(result.bytes, 123456)
  assert.equal(result.backup, backup)
  assert.equal(result.autoDetectedNode, true)
  assert.equal(result.persisted, true)
  assert.equal('helperWasEmpty' in result, false)
  assert.ok(captured)
  const capturedOptions = captured as unknown as DeployHelperOptions
  assert.equal(capturedOptions.mapping.hostKey, HOST_KEY)
  assert.deepEqual(capturedOptions.secrets, { password })
  assert.equal(capturedOptions.ifNeeded, false)

  const snapshot = await mounted.worker.request('remote.config')
  const savedHost = snapshot.hosts[0]
  assert.equal(savedHost.helperPath, resolvedHelperPath)
  assert.equal(savedHost.nodePath, resolvedNodePath)
  assert.equal(savedHost.autoDeployHelper, true)
  assert.equal(savedHost.hasPassword, true)
  assert.equal(savedHost.hasKeyPassphrase, false)
  assert.deepEqual(savedHost.allowRoots, [REMOTE_PREFIX])
  assert.equal(savedHost.authMethod, 'password')
  assert.equal(savedHost.sshTarget, 'remote-server')
  const settingsJson = String((mounted.host.data().settings as Record<string, unknown>).tempRemoteHosts)
  assert.ok(!settingsJson.includes(password))
  assert.ok(!JSON.stringify(snapshot).includes(password))
  assert.equal(
    (mounted.host.data().secrets as Record<string, string>)[sshPasswordSecretKey(HOST_KEY)],
    password
  )

  // Explicit persist:false + ifNeeded keeps mapping paths untouched.
  const overrideRunner = async (): Promise<DeployHelperResult> => ({
    ok: true,
    helperPath: '/other/helper/adapters/remote-helper/helper/main.js',
    nodePath: '/opt/node',
    helperVersion: '0.4.0',
    files: 12,
    bytes: 1,
    autoDetectedNode: false
  })
  let overrideMergeCaptured = false
  const overrideMounted = await mountRemote({
    settings: helperSettings({
      tempRemoteHosts: JSON.stringify([mapping({ nodePath: '/old/node', helperPath: mapping().helperPath })])
    }),
    deps: {
      remoteDeployRunner: async (options: DeployHelperOptions) => {
        overrideMergeCaptured = true
        const result = await overrideRunner()
        return result
      }
    }
  })
  const mergeOptions = overrideMounted.worker.request('remote.deployHelper', {
    hostKey: HOST_KEY,
    ifNeeded: true,
    persist: false,
    helperPath: '/other/helper/adapters/remote-helper/helper/main.js',
    nodePath: '/opt/node'
  })
  const merge = await mergeOptions
  assert.equal(overrideMergeCaptured, true)
  assert.equal(merge.ok, true, merge.error)
  assert.equal(merge.persisted, undefined)
  const afterMerge = await overrideMounted.worker.request('remote.config')
  assert.equal(afterMerge.hosts[0].helperPath, mapping().helperPath)
  assert.equal(afterMerge.hosts[0].nodePath, '/old/node')

  // Errors: standard mode, unknown hostKey, missing password, and runner error redaction.
  const standardMounted = await mountRemote({
    settings: helperSettings({ 'remoteExecution.mode': 'standard' }),
    deps: {
      remoteDeployRunner: async () => {
        throw new Error('should not be called')
      }
    }
  })
  const standard = await standardMounted.worker.request('remote.deployHelper', { hostKey: HOST_KEY })
  assert.equal(standard.ok, false)
  assert.equal(standard.code, 'standard_mode')

  const unknown = await mounted.worker.request('remote.deployHelper', {
    hostKey: '99999999-9999-4999-8999-999999999999'
  })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.code, 'unmatched_mapping')

  const noSecretRunnerCalls: DeployHelperOptions[] = []
  const noSecretMounted = await mountRemote({
    settings: helperSettings({
      tempRemoteHosts: JSON.stringify([
        mapping({ authMethod: 'password', nodePath: '', helperPath: '' })
      ])
    }),
    deps: {
      remoteDeployRunner: async (options: DeployHelperOptions) => {
        noSecretRunnerCalls.push(options)
        return { ok: true }
      }
    }
  })
  const missingSecret = await noSecretMounted.worker.request('remote.deployHelper', { hostKey: HOST_KEY })
  assert.equal(missingSecret.ok, false)
  assert.equal(noSecretRunnerCalls.length, 0)
  assert.ok(!JSON.stringify(missingSecret).includes('password-secret'))

  const failingRunnerMounted = await mountRemote({
    settings: helperSettings({
      tempRemoteHosts: JSON.stringify([
        mapping({ authMethod: 'password', nodePath: '', helperPath: '' })
      ])
    }),
    secrets: { [sshPasswordSecretKey(HOST_KEY)]: password },
    deps: {
      remoteDeployRunner: async () => {
        throw new Error(`runner failed with ${password}`)
      }
    }
  })
  const failing = await failingRunnerMounted.worker.request('remote.deployHelper', { hostKey: HOST_KEY })
  assert.equal(failing.ok, false)
  assert.equal(failing.code, 'deploy_failed')
  assert.ok(!JSON.stringify(failing).includes(password))
  assert.match(String(failing.error), /\[redacted\]/)
})
