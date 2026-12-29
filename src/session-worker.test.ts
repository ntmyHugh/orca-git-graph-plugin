import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import activate from './worker'
import type {
  OrcaCliProbe,
  OrcaCliProbeResult,
  OrcaCliRunner,
  OrcaWorktreeRow
} from './adapters/session-inventory/orca-cli'
import type { RemoteHelperClient, RemoteHelperFactory } from './worker-remote'
import type { TempRemoteHostConfig, WorkspaceRef } from './core/remote-config'
import type {
  HelperRepoDiscoverParams,
  HelperRepoDiscoverResult,
  HelperRepoDiscoveryEntry,
  HelperRepoStatus,
  HelperStatusBatchParams,
  HelperStatusBatchResult
} from './core/helper-protocol'

const tempDirs: string[] = []
const workers: Awaited<ReturnType<typeof mountWorker>>[] = []

afterEach(async () => {
  for (const worker of workers.splice(0)) {
    try {
      await worker.deactivate()
    } catch {
      /* best effort */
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

function tmpDir(prefix = 'gitgraph-session-'): string {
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
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  return result.stdout ?? ''
}

function initRepo(dir: string, dirty = false): void {
  fs.mkdirSync(dir, { recursive: true })
  gitOk(dir, ['init', '-q', '-b', 'main'])
  gitOk(dir, ['config', 'user.name', 'Session Test'])
  gitOk(dir, ['config', 'user.email', 'session@example.com'])
  gitOk(dir, ['config', 'core.autocrlf', 'false'])
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n')
  gitOk(dir, ['add', '-A'])
  gitOk(dir, ['commit', '-q', '-m', 'initial'])
  if (dirty) fs.writeFileSync(path.join(dir, 'dirty.txt'), 'dirty\n')
}

const HOST_ID = 'runtime:env-1'
const HOST_KEY = '00000000-0000-4000-8000-000000000004'
const PREFIX = '/srv/dev/workspace'
const BASE = `${PREFIX}/sample-workspace`
const BOT_HOME = '/srv/dev/.orca/bots/bug-investigation'
const REMOTE_ID = '00000000-0000-4000-8000-000000000002'
const sampleRepo_ID = `${REMOTE_ID}::${BASE}/sample-repo`
const NOW = Date.now()
const HOUR = 3600 * 1000

function mapping(overrides: Partial<TempRemoteHostConfig> = {}): TempRemoteHostConfig {
  return {
    hostKey: HOST_KEY,
    matchHostId: HOST_ID,
    pathPrefix: PREFIX,
    transport: 'ssh-stdio',
    sshTarget: 'remote-server',
    nodePath: '/node',
    helperPath: '/helper.js',
    allowRoots: [PREFIX],
    createdAt: 1,
    ...overrides
  }
}

function ok<T>(items: T[]): OrcaCliProbeResult<T> {
  return { ok: true, items }
}

function makeProbe(options: {
  localWorktrees?: OrcaWorktreeRow[]
  remoteWorktrees?: OrcaWorktreeRow[]
  localChats?: Record<string, Array<{ id: string; title: string; lastActivityAt?: number; lastAsked?: string; lastTurnState?: string; closed?: boolean; home?: boolean }>>
  remoteChats?: Record<string, Array<{ id: string; title: string; lastActivityAt?: number; lastAsked?: string; lastTurnState?: string; closed?: boolean; home?: boolean }>>
  localWork?: Record<string, Array<{ workspace: string | null; sourceTitle: string }>>
  remoteWork?: Record<string, Array<{ workspace: string | null; sourceTitle: string }>>
}): OrcaCliProbe {
  const remoteRows = options.remoteWorktrees ?? [
    {
      worktreeId: 'folder:00000000-0000-4000-8000-000000000003',
      path: BOT_HOME,
      workspaceKind: 'folder-workspace',
      bot: 'bugTriage',
      botHome: true,
      displayName: 'bugTriage',
      lastActivityAt: NOW - 2 * HOUR,
      agents: [{ orcaSessionId: 'chat-took-over', state: 'done', updatedAt: NOW - 2 * HOUR }]
    },
    {
      worktreeId: '00000000-0000-4000-8000-000000000005::' + BASE,
      path: BASE,
      workspaceKind: 'git',
      repo: 'sample-workspace',
      displayName: 'sample-workspace',
      bot: 'bugTriage',
      botHome: false,
      lineageParentKey: 'folder:00000000-0000-4000-8000-000000000003',
      lastActivityAt: NOW - 5 * HOUR
    },
    {
      worktreeId: sampleRepo_ID,
      path: `${BASE}/sample-repo`,
      workspaceKind: 'git',
      repoId: REMOTE_ID,
      repo: 'sample-repo',
      displayName: 'develop',
      branch: 'refs/heads/develop',
      lastActivityAt: NOW - 6 * HOUR
    }
  ]
  const remoteChats = options.remoteChats ?? {
    'bugTriage': [
      { id: 'chat-home', title: 'Home', lastActivityAt: NOW - 10 * HOUR },
      { id: 'chat-took-over', title: 'Sample workspace session', lastActivityAt: NOW - 3 * HOUR }
    ]
  }
  const remoteWork = options.remoteWork ?? {
    'bugTriage': [
      { workspace: 'sample-workspace', sourceTitle: 'Sample workspace session' },
      { workspace: 'elsewhere', sourceTitle: 'Home' }
    ]
  }
  const localChats = options.localChats ?? {
    devTeam: [{ id: 'chat-dev', title: 'Home', lastActivityAt: NOW - 1 * HOUR }]
  }
  const localWork = options.localWork ?? { devTeam: [{ workspace: 'master', sourceTitle: 'Home' }] }
  const localRows = options.localWorktrees ?? [
    {
      worktreeId: 'folder:local-bot',
      path: 'C:/Users/dev/.orca/bots/develop',
      workspaceKind: 'folder-workspace',
      bot: 'devTeam',
      botHome: true,
      displayName: 'devTeam'
    }
  ]
  const asChats = (source: Record<string, Array<{ id: string; title: string; lastActivityAt?: number; lastAsked?: string; lastTurnState?: string; closed?: boolean; home?: boolean }>>, bot: string) =>
    ok((source[bot] ?? []).map((chat) => ({ ...chat, home: chat.title === 'Home' })))
  const asWork = (source: Record<string, Array<{ workspace: string | null; sourceTitle: string }>>, bot: string) =>
    ok((source[bot] ?? []).map((item, index) => ({ id: `${bot}-work-${index}`, ...item, state: 'completed' })))
  const bots = (rows: OrcaWorktreeRow[]) =>
    [...new Set(rows.map((row) => (row.bot ?? '').trim()).filter(Boolean))]
  const probe: OrcaCliProbe = {
    available: () => true,
    invalidate: () => {},
    environments: async () => ok([{ id: 'env-1', name: 'remote-server' }]),
    worktreePs: async (environmentSelector?: string) => {
      if (environmentSelector === 'env-1') return ok(remoteRows)
      return ok(localRows)
    },
    botChats: async (bot: string, environmentSelector?: string) => {
      if (environmentSelector === 'env-1') return asChats(remoteChats, bot)
      return asChats(localChats, bot)
    },
    botWorkList: async (bot: string, environmentSelector?: string) => {
      if (environmentSelector === 'env-1') return asWork(remoteWork, bot)
      return asWork(localWork, bot)
    },
    agentList: async () => ok([])
  }
  void bots
  return probe
}

interface FakeCalls {
  discovery: HelperRepoDiscoverParams[]
  status: HelperStatusBatchParams[]
  writeGraph: unknown[]
  writeDiff: unknown[]
  createClient: number
  createDiscovery: number
}

function discoveryEntry(
  relPath: string,
  canonical: string,
  overrides: Partial<HelperRepoDiscoveryEntry> = {}
): HelperRepoDiscoveryEntry {
  const repoPath = `${BASE}/${relPath}`
  return {
    path: repoPath,
    name: relPath.split('/').pop() || 'repo',
    gitDir: canonical,
    commonGitDir: canonical,
    canonicalRepoRoot: canonical,
    isBare: false,
    isLinkedWorktree: false,
    isSubmodule: false,
    scopeRoot: BASE,
    lastCommitAt: NOW - 50 * HOUR,
    lastRefCommitAt: NOW - 50 * HOUR,
    lastActivityAt: NOW - 50 * HOUR,
    ...overrides
  }
}

function statusFor(
  repoPath: string,
  overrides: Partial<HelperRepoStatus> = {}
): HelperRepoStatus {
  return {
    path: repoPath,
    branch: 'develop',
    head: 'a'.repeat(40),
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: 0,
    unstaged: 0,
    untracked: 0,
    conflicted: 0,
    total: 0,
    ...overrides
  }
}

function makeRemoteFixture() {
  const viewLogicPath = `${BASE}/sample-repo`
  const projectPath = `${BASE}/sample-project`
  const projectLinked = `${BASE}/.feature-branch_20261225/sample-project`
  const uiManagerPath = `${BASE}/ui/ui-manager`
  const libMainPath = `${BASE}/ui/lib_view/main`
  const sampleLogsPath = `${BASE}/sample-logs`
  const cleanOldPath = `${BASE}/clean-old`
  const entries: HelperRepoDiscoveryEntry[] = [
    discoveryEntry('sample-repo', `${BASE}/sample-repo/.git`),
    discoveryEntry('sample-project', `${BASE}/sample-project/.git`),
    discoveryEntry('.feature-branch_20261225/sample-project', `${BASE}/sample-project/.git`, {
      isLinkedWorktree: true
    }),
    discoveryEntry('ui/ui-manager', `${BASE}/ui/.git/modules/ui-manager`, {
      isSubmodule: true
    }),
    discoveryEntry('ui/lib_view/main', `${BASE}/ui/.git/modules/lib_view/main`, {
      isSubmodule: true
    }),
    discoveryEntry('sample-logs', `${BASE}/sample-logs/.git`),
    discoveryEntry('clean-old', `${BASE}/clean-old/.git`)
  ]
  const statuses: HelperRepoStatus[] = [
    statusFor(viewLogicPath, { branch: 'develop', untracked: 993, total: 993 }),
    statusFor(projectPath, { branch: 'tmp/startup-opt-fix-20261226', staged: 2, unstaged: 1, untracked: 3, total: 6 }),
    statusFor(projectLinked, { branch: 'tmp/startup-opt-fix-20261226', total: 0 }),
    statusFor(uiManagerPath, { branch: 'tmp/startup-opt-fix-20261226', total: 0 }),
    statusFor(libMainPath, { branch: 'tmp/startup-opt-fix-20261226', total: 0 }),
    statusFor(sampleLogsPath, { branch: 'develop', unstaged: 26, total: 26 }),
    statusFor(cleanOldPath, { branch: 'develop', total: 0 })
  ]
  // The old dirty repo has old activity; clean-old has neither activity nor changes.
  const oldEntries = entries.map((entry) => {
    if (entry.path === sampleLogsPath || entry.path === cleanOldPath) {
      return {
        ...entry,
        lastCommitAt: NOW - 1000 * HOUR,
        lastRefCommitAt: NOW - 1000 * HOUR,
        lastActivityAt: NOW - 1000 * HOUR
      }
    }
    return entry
  })
  return { oldEntries, statuses, viewLogicPath, projectPath, projectLinked, uiManagerPath, libMainPath, sampleLogsPath, cleanOldPath }
}

function makeFactory(fixture: ReturnType<typeof makeRemoteFixture>, calls: FakeCalls): RemoteHelperFactory {
  const fakeClient = (mappingConfig: TempRemoteHostConfig, workspace: WorkspaceRef): RemoteHelperClient => {
    const repoRoot = workspace.rootPath
    const client = {
      mapping: mappingConfig,
      workspace,
      resolveRepo: async () => ({
        workspaceRoot: repoRoot,
        toplevel: repoRoot,
        commonGitDir: `${repoRoot}/.git`,
        canonicalRepoRoot: `${repoRoot}/.git`,
        isBare: false
      }),
      discoverRepos: async (input: HelperRepoDiscoverParams = {}): Promise<HelperRepoDiscoverResult> => {
        calls.discovery.push(input)
        const roots = input.roots ?? mappingConfig.allowRoots
        const repos = fixture.oldEntries.filter((entry) => roots.some((root) => entry.path.startsWith(root)))
        return {
          roots,
          repos,
          scanned: repos.length,
          skipped: 0,
          truncated: false,
          durationMs: 12,
          generatedAt: NOW
        }
      },
      statusBatch: async (input: HelperStatusBatchParams): Promise<HelperStatusBatchResult> => {
        calls.status.push(input)
        const results = fixture.statuses.filter((status) => input.roots.includes(status.path))
        return { results, truncated: false, durationMs: 15, generatedAt: NOW }
      },
      writeGraphDocument: async (input: unknown) => {
        calls.writeGraph.push(input)
        const relFile =
          (input as { reuseTab?: boolean }).reuseTab === true
            ? '.orca-git-graph/preview.orcg'
            : '.orca-git-graph/graph.orcg'
        return {
          relFile,
          file: `${repoRoot}/${relFile}`,
          etag: 'sha256:x',
          payload: {}
        }
      },
      writeDiffDocument: async (input: unknown) => {
        calls.writeDiff.push(input)
        const reuse = (input as { reuseTab?: boolean }).reuseTab !== false
        const relFile = reuse ? '.orca-git-graph/diffs/preview.orcdiff' : '.orca-git-graph/diffs/unique.orcdiff'
        return {
          relFile,
          file: `${repoRoot}/${relFile}`,
          etag: 'sha256:y',
          payload: {}
        }
      },
      fileStat: async () => ({ exists: true, isFile: true, size: 12 }),
      close: async () => {}
    }
    return client as unknown as RemoteHelperClient
  }
  return {
    createClient: (mappingConfig, workspace) => {
      calls.createClient++
      return fakeClient(mappingConfig, workspace)
    },
    createDiscoveryClient: (mappingConfig) => {
      calls.createDiscovery++
      return fakeClient(mappingConfig, {
        hostKey: mappingConfig.hostKey,
        workspaceId: '__discover__',
        rootPath: mappingConfig.pathPrefix
      })
    },
    dispose: async () => {}
  }
}

async function mountSessionWorker(options: {
  hostResults: Record<string, unknown>
  settings: Record<string, unknown>
  probe: OrcaCliProbe
  fixture: ReturnType<typeof makeRemoteFixture>
  fileDiffRunner?: OrcaCliRunner
}) {
  const calls: FakeCalls = {
    discovery: [],
    status: [],
    writeGraph: [],
    writeDiff: [],
    createClient: 0,
    createDiscovery: 0
  }
  const factory = makeFactory(options.fixture, calls)
  const host = mockHost({
    settings: options.settings as Record<string, string>,
    results: {
      'workspace.open': { opened: true },
      'editor.open': { opened: true },
      ...options.hostResults
    }
  })
  const worker = await mountWorker(
    {
      default: (orca) =>
        activate(orca, {
          remoteFactory: factory,
          cliProbe: options.probe,
          ...(options.fileDiffRunner ? { fileDiffRunner: options.fileDiffRunner } : {})
        })
    },
    { host }
  )
  workers.push(worker)
  return { worker, host, calls, factory }
}

function remoteSettings(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    'remoteExecution.mode': 'helper',
    tempRemoteHosts: JSON.stringify([mapping()]),
    ...extra
  }
}

test('remote bot home session shows session repos, hides unrelated dirty repos and bot home', async () => {
  const fixture = makeRemoteFixture()
  const localRepo = tmpDir('gitgraph-local-')
  initRepo(localRepo)
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-local',
            kind: 'worktree',
            name: 'main',
            projectId: 'p-local',
            project: 'local',
            path: localRepo,
            branch: 'refs/heads/main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - HOUR }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p-local', name: 'local', kind: 'git', hostId: 'local', path: localRepo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'folder:00000000-0000-4000-8000-000000000003',
        branch: '',
        displayName: 'bugTriage',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture
  })

  const meta = await worker.request('meta.workspaces')
  assert.equal(meta.scope, 'session')
  assert.match(meta.scopeLabel ?? '', /bugTriage/)
  assert.match(meta.scopeLabel ?? '', /Sample workspace session/)
  assert.match(meta.scopeLabel ?? '', /remote-server/)
  const repoNames = meta.repos.map((repo) => repo.name).sort()
  assert.ok(repoNames.includes('sample-repo'))
  assert.ok(repoNames.includes('sample-project'))
  assert.equal(repoNames.includes('ui/ui-manager'), false, 'clean recent-only repo not in main list')
  assert.equal(repoNames.includes('ui/lib_view/main'), false, 'clean recent-only repo not in main list')
  assert.equal(repoNames.includes('sample-logs'), false, 'old dirty repo is not in main list')
  assert.equal(repoNames.includes('clean-old'), false, 'clean unrelated repo excluded')
  assert.equal(repoNames.some((name) => /bot|bug-investigation/i.test(name)), false)
  assert.equal(
    meta.repos.some((repo) =>
      repo.worktrees.some((wt) => wt.path.includes('/.orca/bots/') || wt.path === BOT_HOME)
    ),
    false,
    'bot home never shown as a repo'
  )
  // Other dirty repos collapsed/separate and not counted in main totals.
  assert.deepEqual((meta.otherDirtyRepos ?? []).map((repo) => repo.name), ['sample-logs'])
  assert.equal(meta.otherDirtyCount, 1)
  assert.deepEqual(
    (meta.otherRecentRepos ?? []).map((repo) => repo.name).sort(),
    ['ui/lib_view/main', 'ui/ui-manager'],
    'clean recent-only sibling repos are collapsed separately, not in main'
  )
  assert.equal(meta.otherRecentCount, 2)
  const viewLogic = meta.repos.find((repo) => repo.name === 'sample-repo')!
  assert.equal(viewLogic.totalChanges, 993)
  assert.equal(viewLogic.hostId, HOST_ID)
  assert.equal(viewLogic.hostLabel, 'remote-server')
  assert.equal(viewLogic.worktrees[0].workspaceKnown, true)
  assert.equal(viewLogic.worktrees[0].id, sampleRepo_ID, 'registered remote worktree uses real Orca id')
  const projectRepo = meta.repos.find((repo) => repo.name === 'sample-project')!
  assert.equal(projectRepo.worktrees.length, 2, 'main + linked worktree grouped')
  assert.equal(projectRepo.worktrees[0].isMain, true)
  assert.equal(projectRepo.worktrees[1].isLinkedWorktree, true)
  assert.equal(projectRepo.worktrees[1].autoExpand, false)
  const uiManager = meta.otherRecentRepos!.find((repo) => repo.name === 'ui/ui-manager')!
  assert.equal(uiManager.worktrees[0].workspaceKnown, false)
  assert.match(uiManager.worktrees[0].id, /^remote-worktree:/)
  assert.equal(uiManager.worktrees[0].isSubmodule, true)
  // Session choices include both local and remote bot/chat choices for the picker.
  const choiceHosts = new Set((meta.sessionChoices ?? []).map((choice) => choice.hostKey))
  assert.ok(choiceHosts.has('local'))
  assert.ok(choiceHosts.has(HOST_KEY))
  // Helper was asked to scan only the resolved base workspace root, never all allowRoots/home/bot home.
  assert.equal(calls.discovery.length, 1)
  assert.deepEqual(calls.discovery[0].roots, [BASE])
  assert.equal((calls.discovery[0].roots ?? []).includes(PREFIX), false)
  assert.equal((calls.discovery[0].roots ?? []).includes(BOT_HOME), false)
  assert.equal((calls.discovery[0].knownPaths ?? []).includes(BOT_HOME), false)
  assert.equal(calls.createClient, 0, 'no metadata/read client needed for meta.workspaces')
  assert.equal(host.callsOf('workspace.open').length, 0)
  assert.equal(host.callsOf('editor.open').length, 0)
})

test('selected remote session overrides local bot focus and produces the same remote multi-repo scope', async () => {
  const fixture = makeRemoteFixture()
  const localRepo = tmpDir('gitgraph-local-')
  initRepo(localRepo, true)
  const botHome = path.join(localRepo, '.orca', 'bots', 'develop')
  fs.mkdirSync(botHome, { recursive: true })
  const probe = makeProbe({
    localWorktrees: [
      {
        worktreeId: 'folder:local-bot',
        path: botHome,
        workspaceKind: 'folder-workspace',
        bot: 'devTeam',
        botHome: true,
        displayName: 'devTeam'
      }
    ]
  })
  const { worker, calls } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'folder:local-bot',
            kind: 'folder',
            name: 'devTeam',
            projectId: null,
            path: botHome,
            branch: null,
            hostId: null
          }
        ],
        truncated: false
      },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': {
        workspaceId: 'folder:local-bot',
        branch: '',
        displayName: 'devTeam',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe,
    fixture
  })
  const auto = await worker.request('meta.workspaces')
  const remoteChoice = (auto.sessionChoices ?? []).find(
    (choice) => choice.hostKey === HOST_KEY && choice.chatTitle === 'Sample workspace session'
  )
  assert.ok(remoteChoice, 'remote session choice listed')
  const selected = await worker.request('meta.workspaces', { sessionKey: remoteChoice!.key })
  assert.equal(selected.scope, 'session')
  assert.match(selected.scopeLabel ?? '', /Sample workspace session/)
  assert.ok(selected.repos.some((repo) => repo.name === 'sample-repo'))
  assert.deepEqual(calls.discovery[0].roots, [BASE])
  // Custom scope root uses an explicit configured path and reports a clear error when outside allowRoots.
  const scoped = await worker.request('meta.workspaces', { scopeRoot: BASE })
  assert.equal(scoped.scope, 'session')
  assert.ok(scoped.repos.some((repo) => repo.name === 'sample-repo'))
  const badRoot = await worker.request('meta.workspaces', { scopeRoot: '/srv/dev/project' })
  assert.equal(badRoot.repos.length, 0)
  assert.match(badRoot.sessionHint ?? '', /作用域根/)
})

test('local bot home session shows bot worktrees and separates other local dirty repos', async () => {
  const root = tmpDir('gitgraph-local-bot-')
  const botHome = path.join(root, '.orca', 'bots', 'develop')
  fs.mkdirSync(botHome, { recursive: true })
  const mainRepo = path.join(root, 'projects', 'proj')
  const master = path.join(root, 'workspaces', 'proj', 'master')
  const diag = path.join(root, 'workspaces', 'proj', 'diag')
  initRepo(mainRepo)
  gitOk(mainRepo, ['worktree', 'add', '-q', '-b', 'feat/master', master])
  gitOk(mainRepo, ['worktree', 'add', '-q', '-b', 'feat/diag', diag])
  fs.writeFileSync(path.join(master, 'dirty.txt'), 'dirty\n')
  fs.writeFileSync(path.join(diag, 'dirty2.txt'), 'dirty2\n')
  const otherRepo = path.join(root, 'other-dirty')
  initRepo(otherRepo, true)
  const cleanRepo = path.join(root, 'clean-unrelated')
  initRepo(cleanRepo, false)

  const probe = makeProbe({
    localWorktrees: [
      {
        worktreeId: 'folder:local-bot',
        path: botHome,
        workspaceKind: 'folder-workspace',
        bot: 'devTeam',
        botHome: true,
        displayName: 'devTeam'
      },
      {
        worktreeId: 'w-master',
        path: master,
        workspaceKind: 'git',
        repo: 'proj',
        displayName: 'master',
        bot: 'devTeam',
        botHome: false,
        lineageParentKey: 'folder:local-bot'
      },
      {
        worktreeId: 'w-diag',
        path: diag,
        workspaceKind: 'git',
        repo: 'proj',
        displayName: 'diag',
        bot: 'devTeam',
        botHome: false,
        lineageParentKey: 'folder:local-bot'
      }
    ],
    localWork: { devTeam: [{ workspace: 'master', sourceTitle: 'Home' }, { workspace: 'diag', sourceTitle: 'Home' }] }
  })
  const workspaces = [
    { id: 'folder:local-bot', kind: 'folder', name: 'devTeam', projectId: null, path: botHome, branch: null, hostId: null },
    { id: 'w-main', kind: 'worktree', name: 'main', projectId: 'p-proj', project: 'proj', path: mainRepo, branch: 'refs/heads/main', hostId: 'local', status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 10 * HOUR } },
    { id: 'w-master', kind: 'worktree', name: 'master', projectId: 'p-proj', project: 'proj', path: master, branch: 'refs/heads/feat/master', hostId: 'local', status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW - HOUR } },
    { id: 'w-diag', kind: 'worktree', name: 'diag', projectId: 'p-proj', project: 'proj', path: diag, branch: 'refs/heads/feat/diag', hostId: 'local', status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 2 * HOUR } },
    { id: 'w-other', kind: 'worktree', name: 'other', projectId: 'p-other', project: 'other', path: otherRepo, branch: 'refs/heads/main', hostId: 'local', status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 3 * HOUR } },
    { id: 'w-clean', kind: 'worktree', name: 'clean', projectId: 'p-clean', project: 'clean', path: cleanRepo, branch: 'refs/heads/main', hostId: 'local', status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 4 * HOUR } }
  ]
  const projects = [
    { id: 'p-proj', name: 'proj', kind: 'git', hostId: 'local', path: mainRepo },
    { id: 'p-other', name: 'other', kind: 'git', hostId: 'local', path: otherRepo },
    { id: 'p-clean', name: 'clean', kind: 'git', hostId: 'local', path: cleanRepo }
  ]
  const { worker } = await mountSessionWorker({
    hostResults: {
      'workspace.list': { workspaces, truncated: false },
      'project.list': { projects, truncated: false },
      'workspace.readContext': {
        workspaceId: 'folder:local-bot',
        branch: '',
        displayName: 'devTeam',
        terminals: []
      }
    },
    settings: { 'remoteExecution.mode': 'helper', tempRemoteHosts: '[]' },
    probe,
    fixture: makeRemoteFixture()
  })
  const meta = await worker.request('meta.workspaces')
  assert.equal(meta.scope, 'session')
  assert.match(meta.scopeLabel ?? '', /devTeam/)
  assert.deepEqual(meta.repos.map((repo) => repo.name), ['proj'])
  const repo = meta.repos[0]
  assert.deepEqual(
    repo.worktrees.map((wt) => wt.name),
    ['main', 'diag', 'master'],
    'project main worktree pinned first plus bot-owned worktrees'
  )
  assert.equal(repo.worktrees.find((wt) => wt.name === 'master')!.dirtyCount, 1)
  assert.equal(repo.worktrees.find((wt) => wt.name === 'diag')!.dirtyCount, 1)
  assert.equal(meta.focusedWorkspaceId, 'w-master', 'working bot worktree focused')
  assert.deepEqual((meta.otherDirtyRepos ?? []).map((item) => item.name), ['other'])
  assert.equal(meta.otherDirtyCount, 1)
  assert.equal(meta.repos.some((item) => item.name === 'clean'), false)
  assert.equal(
    meta.repos.some((item) => item.worktrees.some((wt) => wt.path === botHome)),
    false,
    'bot home never a repo'
  )
})

test('remote opens bridge unregistered discovered repos and confirmed non-focused remote ids into the focused local workspace', async () => {
  const fixture = makeRemoteFixture()
  const localRepo = tmpDir('gitgraph-local-bridge-')
  initRepo(localRepo)
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-local',
            kind: 'worktree',
            name: 'main',
            projectId: 'p-local',
            project: 'local',
            path: localRepo,
            branch: 'refs/heads/main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - HOUR }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p-local', name: 'local', kind: 'git', hostId: 'local', path: localRepo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'folder:00000000-0000-4000-8000-000000000003',
        branch: '',
        displayName: 'bugTriage',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture
  })
  const meta = await worker.request('meta.workspaces')
  const syntheticRepo = meta.repos.find((repo) => repo.name === 'sample-project')!
  const syntheticWt = syntheticRepo.worktrees[0]
  assert.equal(syntheticWt.workspaceKnown, false)
  assert.match(syntheticWt.id, /^remote-worktree:/)

  // Confirmed non-focused remote worktree id (from the V1 CLI worktree ps inventory):
  // write the descriptor into the focused/local bridge workspace and open it there,
  // never writing metadata to the remote repo or opening a hidden remote tab.
  const viewLogic = meta.repos.find((repo) => repo.name === 'sample-repo')!
  const viewLogicWt = viewLogic.worktrees[0]
  assert.equal(viewLogicWt.id, sampleRepo_ID)
  const opened = await worker.request('graph.open', {
    workspaceId: viewLogicWt.id,
    repoKey: viewLogic.key,
    repoName: viewLogic.name,
    hostId: HOST_ID,
    path: viewLogicWt.path,
    branch: viewLogicWt.branch
  })
  assert.equal(opened.opened, true)
  assert.equal(opened.bridged, true)
  assert.equal(opened.visible, true)
  assert.equal(opened.bridgeWorkspaceId, 'w-local')
  assert.equal(calls.writeGraph.length, 0, 'remote graph metadata is not written when bridging')
  assert.equal(calls.writeDiff.length, 0)
  const openCall = host.callsOf('editor.open')[0] as { workspaceId: string; path: string }
  assert.equal(openCall.workspaceId, 'w-local')
  assert.equal(openCall.path, '.orca-git-graph/preview.orcg')
  assert.deepEqual(host.callsOf('workspace.open')[0], { workspaceId: 'w-local' })
  const localGraphFile = path.join(localRepo, openCall.path)
  assert.equal(path.resolve(opened.path as string), path.resolve(fs.realpathSync(localRepo), openCall.path))
  const graphPayload = JSON.parse(fs.readFileSync(localGraphFile, 'utf8')) as Record<string, unknown>
  assert.equal(graphPayload.kind, 'git-graph')
  assert.equal(graphPayload.workspaceId, sampleRepo_ID)
  assert.equal(graphPayload.repoKey, viewLogic.key)
  assert.equal(graphPayload.repoName, 'sample-repo')
  assert.equal(graphPayload.hostId, HOST_ID)
  assert.equal(graphPayload.path, viewLogicWt.path)
  assert.equal(graphPayload.repoRoot, viewLogicWt.path)
  assert.equal(graphPayload.branch, 'develop')
  assert.match(fs.readFileSync(path.join(localRepo, '.git', 'info', 'exclude'), 'utf8'), /\.orca-git-graph/)

  const openedDiff = await worker.request('sc.openDiff', {
    workspaceId: viewLogicWt.id,
    repoKey: viewLogic.key,
    repoName: viewLogic.name,
    path: viewLogicWt.path,
    file: 'src/business/common/chart/cursor_section_manager.cpp',
    staged: false,
    hostId: HOST_ID
  })
  assert.equal(openedDiff.opened, true)
  assert.equal(openedDiff.bridged, true)
  assert.equal(openedDiff.visible, true)
  assert.equal(openedDiff.bridgeWorkspaceId, 'w-local')
  assert.equal(calls.writeDiff.length, 0, 'remote diff metadata is not written when bridging')
  const diffOpenCall = host.callsOf('editor.open')[1] as { workspaceId: string; path: string }
  assert.equal(diffOpenCall.workspaceId, 'w-local')
  assert.equal(diffOpenCall.path, '.orca-git-graph/diffs/preview.orcdiff')
  const diffPayload = JSON.parse(fs.readFileSync(path.join(localRepo, diffOpenCall.path), 'utf8')) as Record<string, unknown>
  assert.equal(diffPayload.kind, 'git-diff')
  assert.equal(diffPayload.workspaceId, sampleRepo_ID)
  assert.equal(diffPayload.repoKey, viewLogic.key)
  assert.equal(diffPayload.repoName, 'sample-repo')
  assert.equal(diffPayload.hostId, HOST_ID)
  assert.equal(diffPayload.path, viewLogicWt.path)
  assert.equal(diffPayload.file, 'src/business/common/chart/cursor_section_manager.cpp')
  assert.equal(diffPayload.repoRoot, viewLogicWt.path)
  assert.equal(host.callsOf('editor.open').length, 3, 'graph open + diff open + diff focus re-open')
  assert.equal(host.callsOf('workspace.open').length, 2)
  assert.ok(host.callsOf('workspace.open').every((call) => (call as { workspaceId: string }).workspaceId === 'w-local'))
  assert.deepEqual(host.callsOf('editor.open')[1], host.callsOf('editor.open')[2])

  // Open File cannot bridge an arbitrary remote file without copying it; it must not create a hidden tab.
  const unfocusedFile = await worker.request('file.open', {
    workspaceId: sampleRepo_ID,
    path: 'README.md'
  })
  assert.equal(unfocusedFile.opened, false)
  assert.match(unfocusedFile.reason ?? '', /not focused/i)
  assert.match(unfocusedFile.reason ?? '', /Git Diff/)
  assert.equal(host.callsOf('editor.open').length, 3)
  assert.equal(host.callsOf('workspace.open').length, 2)

  // Unregistered discovered/synthetic remote worktree: Graph/Diff bridge into a
  // local visible workspace descriptor without writing remote metadata.
  const syntheticGraph = await worker.request('graph.open', {
    workspaceId: syntheticWt.id,
    repoKey: syntheticRepo.key,
    repoName: syntheticRepo.name,
    hostId: HOST_ID,
    path: syntheticWt.path,
    branch: syntheticWt.branch
  })
  assert.equal(syntheticGraph.opened, true)
  assert.equal(syntheticGraph.bridged, true)
  assert.equal(syntheticGraph.visible, true)
  assert.equal(syntheticGraph.bridgeWorkspaceId, 'w-local')
  assert.equal(calls.writeGraph.length, 0, 'no remote metadata write for unregistered discovered repo')
  assert.deepEqual(host.callsOf('workspace.open').at(-1), { workspaceId: 'w-local' })
  const syntheticOpenCall = host.callsOf('editor.open').at(-1) as { workspaceId: string; path: string }
  assert.equal(syntheticOpenCall.workspaceId, 'w-local')
  assert.equal(syntheticOpenCall.path, '.orca-git-graph/preview.orcg')
  const syntheticGraphPayload = JSON.parse(
    fs.readFileSync(path.join(localRepo, syntheticOpenCall.path), 'utf8')
  ) as Record<string, unknown>
  assert.equal(syntheticGraphPayload.kind, 'git-graph')
  assert.equal(syntheticGraphPayload.workspaceId, syntheticWt.id)
  assert.equal(syntheticGraphPayload.repoKey, syntheticRepo.key)
  assert.equal(syntheticGraphPayload.repoName, syntheticRepo.name)
  assert.equal(syntheticGraphPayload.hostId, HOST_ID)
  assert.equal(syntheticGraphPayload.path, syntheticWt.path)
  assert.equal(syntheticGraphPayload.repoRoot, syntheticWt.path)
  assert.equal(syntheticGraphPayload.branch, syntheticWt.branch)

  const syntheticDiff = await worker.request('sc.openDiff', {
    workspaceId: syntheticWt.id,
    repoKey: syntheticRepo.key,
    repoName: syntheticRepo.name,
    path: syntheticWt.path,
    file: 'README.md',
    staged: false,
    hostId: HOST_ID
  })
  assert.equal(syntheticDiff.opened, true)
  assert.equal(syntheticDiff.bridged, true)
  assert.equal(syntheticDiff.visible, true)
  assert.equal(syntheticDiff.bridgeWorkspaceId, 'w-local')
  assert.equal(calls.writeDiff.length, 0, 'no remote diff metadata write for unregistered discovered repo')
  const syntheticDiffCall = host.callsOf('editor.open').at(-1) as { workspaceId: string; path: string }
  assert.equal(syntheticDiffCall.workspaceId, 'w-local')
  assert.equal(syntheticDiffCall.path, '.orca-git-graph/diffs/preview.orcdiff')
  const syntheticDiffPayload = JSON.parse(
    fs.readFileSync(path.join(localRepo, syntheticDiffCall.path), 'utf8')
  ) as Record<string, unknown>
  assert.equal(syntheticDiffPayload.kind, 'git-diff')
  assert.equal(syntheticDiffPayload.workspaceId, syntheticWt.id)
  assert.equal(syntheticDiffPayload.hostId, HOST_ID)
  assert.equal(syntheticDiffPayload.path, syntheticWt.path)
  assert.equal(syntheticDiffPayload.file, 'README.md')
  assert.equal(syntheticDiffPayload.repoRoot, syntheticWt.path)

  // Regular file tabs remain explicitly unsupported for unregistered remote repos.
  const editorCountBeforeFile = host.callsOf('editor.open').length
  const syntheticFile = await worker.request('file.open', {
    workspaceId: syntheticWt.id,
    path: 'README.md'
  })
  assert.equal(syntheticFile.opened, false)
  assert.match(syntheticFile.reason ?? '', /not registered as an Orca workspace/)
  assert.equal(host.callsOf('editor.open').length, editorCountBeforeFile)
})

test('remote sc.openDiff skips hidden native CLI and opens visible descriptors, including focused untracked files', async () => {
  const fixture = makeRemoteFixture()
  const localRepo = tmpDir('gitgraph-local-native-cli-')
  initRepo(localRepo)
  const cliCalls: string[][] = []
  const runner: OrcaCliRunner = async (args) => {
    cliCalls.push(args)
    const pathIndex = args.indexOf('--path')
    const file = pathIndex >= 0 ? args[pathIndex + 1] : ''
    return {
      ok: true,
      stderr: '',
      stdout: JSON.stringify({
        ok: true,
        result: {
          worktree: sampleRepo_ID,
          relativePath: file,
          kind: 'cpp',
          opened: true
        }
      })
    }
  }
  const hostResults = {
    'workspace.list': {
      workspaces: [
        {
          id: 'w-local',
          kind: 'worktree',
          name: 'main',
          projectId: 'p-local',
          project: 'local',
          path: localRepo,
          branch: 'refs/heads/main',
          hostId: 'local'
        }
      ],
      truncated: false
    },
    'project.list': {
      projects: [{ id: 'p-local', name: 'local', kind: 'git', hostId: 'local', path: localRepo }],
      truncated: false
    },
    'workspace.open': { opened: true },
    'editor.open': { opened: true }
  }
  const focused = await mountSessionWorker({
    hostResults: {
      ...hostResults,
      'workspace.readContext': {
        workspaceId: sampleRepo_ID,
        branch: 'refs/heads/develop',
        displayName: 'sample-repo',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture,
    fileDiffRunner: runner
  })
  const diffInput = {
    workspaceId: sampleRepo_ID,
    repoKey: 'host-key::/r/.git/sample-repo',
    repoName: 'sample-repo',
    path: fixture.viewLogicPath,
    file: 'src/business/common/chart/cursor_section_manager.cpp',
    hostId: HOST_ID
  }
  // Even a focused remote workspace must not trust the `--environment` CLI's
  // opened:true (hidden remote-runtime tab): no native CLI call; focused remote
  // writes/opens the visible remote `.orcdiff` descriptor directly while
  // unfocused/synthetic remote workspaces bridge locally.
  const tracked = await focused.worker.request('sc.openDiff', { ...diffInput, staged: true })
  assert.equal(tracked.opened, true)
  assert.equal(tracked.visible, true)
  assert.equal(tracked.native, undefined)
  assert.equal(tracked.bridged, undefined)
  assert.equal(cliCalls.length, 0, 'remote workspace never uses hidden native CLI path')
  assert.equal(focused.calls.writeDiff.length, 1, 'focused remote writes visible descriptor through helper')
  assert.equal(focused.host.callsOf('editor.open').length, 2, 'diff tab is re-opened to activate/focus it')
  assert.ok(focused.host.callsOf('workspace.open').length >= 0)
  const trackedOpen = focused.host.callsOf('editor.open')[0] as { workspaceId: string; path: string }
  assert.equal(trackedOpen.workspaceId, sampleRepo_ID)
  assert.equal(trackedOpen.path, '.orca-git-graph/diffs/preview.orcdiff')
  assert.deepEqual(focused.host.callsOf('editor.open')[1], trackedOpen, 'focus activation re-opens same tab')
  const trackedWrite = focused.calls.writeDiff[0] as Record<string, unknown>
  assert.equal(trackedWrite.file, diffInput.file)
  assert.equal(trackedWrite.staged, true)
  assert.equal(trackedWrite.workspaceId, sampleRepo_ID)
  assert.equal(trackedWrite.hostId, HOST_ID)
  assert.equal(trackedWrite.path, fixture.viewLogicPath)

  const untracked = await focused.worker.request('sc.openDiff', {
    ...diffInput,
    file: 'sample-script.sh',
    staged: false
  })
  assert.equal(untracked.opened, true)
  assert.equal(untracked.visible, true)
  assert.equal(untracked.native, undefined)
  assert.equal(untracked.bridged, undefined)
  assert.equal(cliCalls.length, 0, 'untracked remote file skips hidden remote CLI')
  assert.equal(focused.calls.writeDiff.length, 2)
  assert.equal(focused.host.callsOf('editor.open').length, 4)
  const untrackedOpen = focused.host.callsOf('editor.open')[2] as { workspaceId: string; path: string }
  assert.equal(untrackedOpen.workspaceId, sampleRepo_ID)
  assert.equal(untrackedOpen.path, '.orca-git-graph/diffs/preview.orcdiff')
  assert.deepEqual(focused.host.callsOf('editor.open')[3], untrackedOpen, 'focus activation re-opens same untracked tab')
  const untrackedWrite = focused.calls.writeDiff[1] as Record<string, unknown>
  assert.equal(untrackedWrite.file, 'sample-script.sh')
  assert.equal(untrackedWrite.staged, false)
  assert.equal(untrackedWrite.workspaceId, sampleRepo_ID)
  assert.equal(untrackedWrite.hostId, HOST_ID)
  assert.equal(untrackedWrite.path, fixture.viewLogicPath)

  // Re-clicking the same untracked file focuses the existing diff tab via the
  // same activation re-open call (no extra CLI call, no duplicate tab path).
  const reclicked = await focused.worker.request('sc.openDiff', {
    ...diffInput,
    file: 'sample-script.sh',
    staged: false
  })
  assert.equal(reclicked.opened, true)
  assert.equal(reclicked.visible, true)
  assert.equal(cliCalls.length, 0)
  assert.equal(focused.calls.writeDiff.length, 3)
  const reclickOpens = focused.host.callsOf('editor.open') as { workspaceId: string; path: string }[]
  assert.equal(reclickOpens.length, 6)
  assert.deepEqual(reclickOpens[4], untrackedOpen)
  assert.deepEqual(reclickOpens[5], untrackedOpen)
  const bridgeCalls: string[][] = []
  const bridgeRunner: OrcaCliRunner = async (args) => {
    bridgeCalls.push(args)
    return {
      ok: true,
      stderr: '',
      stdout: JSON.stringify({
        ok: true,
        result: { worktree: sampleRepo_ID, relativePath: diffInput.file, kind: 'cpp', opened: true }
      })
    }
  }
  const unfocused = await mountSessionWorker({
    hostResults: {
      ...hostResults,
      'workspace.readContext': {
        workspaceId: 'w-local',
        branch: 'refs/heads/main',
        displayName: 'main',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture,
    fileDiffRunner: bridgeRunner
  })
  const bridged = await unfocused.worker.request('sc.openDiff', {
    ...diffInput,
    staged: false
  })
  assert.equal(bridged.opened, true)
  assert.equal(bridged.bridged, true)
  assert.equal(bridged.visible, true)
  assert.equal(bridged.native, undefined)
  assert.equal(bridgeCalls.length, 0, 'unfocused remote skips hidden remote CLI tab and bridges visibly')
  assert.equal(unfocused.calls.writeDiff.length, 0)
  assert.equal(unfocused.host.callsOf('workspace.open').length, 0)
  const openCall = unfocused.host.callsOf('editor.open')[0] as { workspaceId: string; path: string }
  assert.equal(openCall.workspaceId, 'w-local')
  assert.equal(openCall.path, '.orca-git-graph/diffs/preview.orcdiff')
  assert.equal(unfocused.host.callsOf('editor.open').length, 2, 'bridge diff tab is re-opened to focus it')
  assert.deepEqual(unfocused.host.callsOf('editor.open')[1], openCall)
})
test('focused local workspace receives bridged remote graph and commit file diff descriptors in place', async () => {
  const fixture = makeRemoteFixture()
  const localRepo = tmpDir('gitgraph-local-focused-')
  initRepo(localRepo)
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-local',
            kind: 'worktree',
            name: 'main',
            projectId: 'p-local',
            project: 'local',
            path: localRepo,
            branch: 'refs/heads/main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p-local', name: 'local', kind: 'git', hostId: 'local', path: localRepo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w-local',
        branch: 'refs/heads/main',
        displayName: 'main',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture
  })
  const graph = await worker.request('graph.open', {
    workspaceId: sampleRepo_ID,
    repoKey: 'host-key::/r/.git/sample-repo',
    repoName: 'sample-repo',
    hostId: HOST_ID,
    path: fixture.viewLogicPath,
    branch: 'develop'
  })
  assert.equal(graph.opened, true)
  assert.equal(graph.bridged, true)
  assert.equal(graph.bridgeWorkspaceId, 'w-local')
  assert.equal(graph.visible, true)
  assert.equal(calls.writeGraph.length, 0)
  assert.equal(host.callsOf('workspace.open').length, 0, 'focused local workspace needs no workspace.open')
  assert.equal((host.callsOf('editor.open')[0] as { workspaceId: string }).workspaceId, 'w-local')
  assert.equal((host.callsOf('editor.open')[0] as { path: string }).path, '.orca-git-graph/preview.orcg')
  assert.match(fs.readFileSync(path.join(localRepo, '.git', 'info', 'exclude'), 'utf8'), /\.orca-git-graph/)
  const lastCommit = '3db07e539709908f5eab98ccd8568b7c59020774'
  const parentCommit = '6f5407d8dbfae5c8d0c0b1c2f0a1e0d9c8b7a6f5'
  const diff = await worker.request('sc.openDiff', {
    workspaceId: sampleRepo_ID,
    repoKey: 'host-key::/r/.git/sample-repo',
    repoName: 'sample-repo',
    path: fixture.viewLogicPath,
    file: 'src/business/common/chart/cursor_section_manager.cpp',
    staged: false,
    base: parentCommit,
    commit: lastCommit,
    hostId: HOST_ID
  })
  assert.equal(diff.opened, true)
  assert.equal(diff.bridged, true)
  assert.equal(diff.bridgeWorkspaceId, 'w-local')
  assert.equal(diff.visible, true)
  assert.equal(calls.writeDiff.length, 0)
  assert.equal(host.callsOf('workspace.open').length, 0)
  const diffCall = host.callsOf('editor.open')[1] as { workspaceId: string; path: string }
  assert.equal(diffCall.workspaceId, 'w-local')
  assert.equal(diffCall.path, '.orca-git-graph/diffs/preview.orcdiff')
  assert.equal(host.callsOf('editor.open').length, 3, 'graph open once + diff open + focus re-open')
  assert.deepEqual(host.callsOf('editor.open')[2], diffCall)
  const payload = JSON.parse(fs.readFileSync(path.join(localRepo, diffCall.path), 'utf8')) as Record<string, unknown>
  assert.equal(payload.workspaceId, sampleRepo_ID)
  assert.equal(payload.hostId, HOST_ID)
  assert.equal(payload.path, fixture.viewLogicPath)
  assert.equal(payload.base, parentCommit)
  assert.equal(payload.commit, lastCommit)
  assert.equal(payload.repoRoot, fixture.viewLogicPath)
})

test('remote unfocused bot chat bridges into a local bot-home folder and prunes stale descriptors', async () => {
  const fixture = makeRemoteFixture()
  const botRoot = tmpDir('gitgraph-bothome-')
  const localBot = path.join(botRoot, '.orca', 'bots', 'bug')
  fs.mkdirSync(path.join(localBot, '.orca-git-graph', 'diffs'), { recursive: true })
  const staleGraph = path.join(localBot, '.orca-git-graph', 'stale.orcg')
  const staleDiff = path.join(localBot, '.orca-git-graph', 'diffs', 'stale.orcdiff')
  fs.writeFileSync(staleGraph, '{}', 'utf8')
  fs.writeFileSync(staleDiff, '{}', 'utf8')
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
  fs.utimesSync(staleGraph, old, old)
  fs.utimesSync(staleDiff, old, old)
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'folder:local-bot',
            kind: 'folder',
            name: 'bugTriage',
            path: localBot,
            branch: null,
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': {
        workspaceId: 'folder:00000000-0000-4000-8000-000000000003',
        branch: '',
        displayName: 'bugTriage',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture
  })
  const graph = await worker.request('graph.open', {
    workspaceId: sampleRepo_ID,
    repoKey: 'host-key::/r/.git/sample-repo',
    repoName: 'sample-repo',
    hostId: HOST_ID,
    path: fixture.viewLogicPath,
    branch: 'develop'
  })
  assert.equal(graph.opened, true)
  assert.equal(graph.bridged, true)
  assert.equal(graph.bridgeWorkspaceId, 'folder:local-bot')
  assert.equal(calls.writeGraph.length, 0)
  assert.equal(fs.existsSync(staleGraph), false, 'stale bridge graph descriptor pruned')
  const graphCall = host.callsOf('editor.open')[0] as { workspaceId: string; path: string }
  assert.equal(graphCall.workspaceId, 'folder:local-bot')
  assert.equal(fs.existsSync(path.join(localBot, graphCall.path)), true)
  assert.equal(fs.existsSync(path.join(localBot, '.git')), false, 'bot folder is not turned into a git repo')
  assert.deepEqual(host.callsOf('workspace.open')[0], { workspaceId: 'folder:local-bot' })
  const diff = await worker.request('sc.openDiff', {
    workspaceId: sampleRepo_ID,
    repoKey: 'host-key::/r/.git/sample-repo',
    repoName: 'sample-repo',
    path: fixture.viewLogicPath,
    file: 'README.md',
    staged: false,
    hostId: HOST_ID
  })
  assert.equal(diff.opened, true)
  assert.equal(diff.bridged, true)
  assert.equal(diff.bridgeWorkspaceId, 'folder:local-bot')
  assert.equal(calls.writeDiff.length, 0)
  assert.equal(fs.existsSync(staleDiff), false, 'stale bridge diff descriptor pruned')
  const diffCall = host.callsOf('editor.open')[1] as { workspaceId: string; path: string }
  assert.equal(diffCall.workspaceId, 'folder:local-bot')
  assert.equal(fs.existsSync(path.join(localBot, diffCall.path)), true)
})

test('focused clean remote workspace shows only its own clean repo with a working View Git Graph', async () => {
  const fixture = makeRemoteFixture()
  fixture.statuses = fixture.statuses.map((status) =>
    status.path === fixture.viewLogicPath
      ? { ...status, branch: 'develop', staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 }
      : status
  )
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': {
        workspaceId: sampleRepo_ID,
        branch: 'refs/heads/develop',
        displayName: 'develop',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture
  })
  const meta = await worker.request('meta.workspaces')
  assert.equal(meta.scope, 'session')
  assert.match(meta.scopeLabel ?? '', /remote-server/)
  assert.equal(meta.sessionHint, undefined, 'known focused repo is not an unknown-session hint')
  assert.deepEqual(meta.repos.map((repo) => repo.name), ['sample-repo'])
  const repo = meta.repos[0]
  assert.equal(repo.totalChanges, 0, 'clean focused repo remains visible with 0 changes')
  assert.equal(repo.worktrees.length, 1)
  const wt = repo.worktrees[0]
  assert.equal(wt.id, sampleRepo_ID)
  assert.equal(wt.path, fixture.viewLogicPath)
  assert.equal(wt.dirtyCount, 0)
  assert.deepEqual(wt.counts, { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 })
  assert.equal(wt.workspaceKnown, true)
  assert.equal(wt.autoExpand, false)
  assert.equal(meta.focusedWorkspaceId, sampleRepo_ID)
  assert.deepEqual(calls.discovery[0].roots, [fixture.viewLogicPath], 'focused session scans only the focused repo')
  assert.equal((calls.discovery[0].roots ?? []).includes(BASE), false, 'never widens to parent cluster')
  const opened = await worker.request('graph.open', {
    workspaceId: wt.id,
    repoKey: repo.key,
    repoName: repo.name,
    hostId: HOST_ID,
    path: wt.path,
    branch: wt.branch
  })
  assert.equal(opened.opened, true)
  assert.equal(calls.writeGraph.length, 1)
  assert.equal(host.callsOf('editor.open').length, 1)
  assert.equal(host.callsOf('workspace.open').length, 0)
})

test('focused known remote workspace outside allowRoots shows a clean placeholder repo instead of the unknown-session hint', async () => {
  const linkedPath = '/srv/dev/orca/workspaces/sample-repo/roi-type-changed'
  const linkedId = `${REMOTE_ID}::${linkedPath}`
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': {
        workspaceId: linkedId,
        branch: 'refs/heads/dev/roi-type-changed',
        displayName: 'roi-type-changed',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({
      remoteWorktrees: [
        {
          worktreeId: linkedId,
          path: linkedPath,
          workspaceKind: 'git',
          repoId: REMOTE_ID,
          repo: 'sample-repo',
          displayName: 'roi-type-changed',
          branch: 'refs/heads/dev/roi-type-changed',
          lastActivityAt: NOW - HOUR
        }
      ]
    }),
    fixture: makeRemoteFixture()
  })
  const meta = await worker.request('meta.workspaces')
  assert.equal(meta.scope, 'session')
  assert.match(meta.scopeLabel ?? '', /remote-server/)
  assert.equal(meta.sessionHint, undefined)
  assert.deepEqual(meta.repos.map((repo) => repo.name), ['sample-repo'])
  const repo = meta.repos[0]
  assert.equal(repo.totalChanges, 0)
  const wt = repo.worktrees[0]
  assert.equal(wt.id, linkedId, 'real Orca remote workspace id kept')
  assert.equal(wt.path, linkedPath)
  assert.equal(wt.workspaceKnown, true)
  assert.equal(wt.remoteDiscovered, false)
  assert.equal(wt.dirtyCount, 0)
  assert.equal(meta.focusedWorkspaceId, linkedId)
  assert.equal(calls.discovery.length, 0, 'path outside allowRoots is not scanned')
  assert.equal(calls.status.length, 0)
  assert.equal(calls.createClient, 0)
  const graph = await worker.request('graph.open', {
    workspaceId: wt.id,
    repoKey: repo.key,
    repoName: repo.name,
    hostId: HOST_ID,
    path: wt.path,
    branch: wt.branch
  })
  assert.equal(graph.opened, false)
  assert.match(graph.reason ?? '', /mapping|allowRoots|No tempRemoteHosts/i)
  assert.equal(calls.writeGraph.length, 0)
  assert.equal(host.callsOf('workspace.open').length, 0)
})

test('standard mode never constructs the helper for session discovery and shows standard notice', async () => {
  const fixture = makeRemoteFixture()
  const { worker, calls } = await mountSessionWorker({
    hostResults: {
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': {
        workspaceId: 'folder:00000000-0000-4000-8000-000000000003',
        branch: '',
        displayName: 'bugTriage',
        terminals: []
      }
    },
    settings: remoteSettings({ 'remoteExecution.mode': 'standard' }),
    probe: makeProbe({}),
    fixture
  })
  const meta = await worker.request('meta.workspaces')
  assert.equal(meta.repos.length, 0)
  assert.match(meta.notice ?? '', /standard/)
  assert.equal(calls.createDiscovery, 0)
  assert.equal(calls.createClient, 0)
  assert.equal(calls.discovery.length, 0)
  assert.equal(calls.status.length, 0)
})

test('focused remote project opens nested repo Graph/Diff in the current remote workspace instead of a bot home', async () => {
  const fixture = makeRemoteFixture()
  const localRepo = tmpDir('gitgraph-local-remotehost-')
  initRepo(localRepo)
  const botRoot = tmpDir('gitgraph-bot-homes-')
  const bot2 = path.join(botRoot, '.orca', 'bots', 'bot-2')
  const develop = path.join(botRoot, '.orca', 'bots', 'develop')
  fs.mkdirSync(bot2, { recursive: true })
  fs.mkdirSync(develop, { recursive: true })
  const focusedRemoteId = `${REMOTE_ID}::${BASE}/sample-project`
  const targetPath = `${BASE}/sample-project/modules/sample-upgrade-system`
  const targetId = `remote-worktree:${HOST_KEY}::${targetPath}`
  const targetRepoKey = `${HOST_KEY}::${targetPath}/.git`
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-local',
            kind: 'worktree',
            name: 'main',
            projectId: 'p-local',
            project: 'local',
            path: localRepo,
            branch: 'refs/heads/main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 10 * HOUR }
          },
          {
            id: 'folder:bot-2',
            kind: 'folder',
            name: 'architectBot',
            path: bot2,
            branch: null,
            hostId: null,
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW - 60 * 1000 }
          },
          {
            id: 'folder:develop',
            kind: 'folder',
            name: 'devTeam',
            path: develop,
            branch: null,
            hostId: null,
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 120 * 1000 }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p-local', name: 'local', kind: 'git', hostId: 'local', path: localRepo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: focusedRemoteId,
        branch: 'refs/heads/develop',
        displayName: 'develop',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture
  })
  const graph = await worker.request('graph.open', {
    workspaceId: targetId,
    repoKey: targetRepoKey,
    repoName: 'modules/sample-upgrade-system',
    hostId: HOST_ID,
    path: targetPath,
    branch: 'develop'
  })
  assert.equal(graph.opened, true)
  assert.equal(graph.bridged, true)
  assert.equal(graph.visible, true)
  assert.equal(graph.bridgeWorkspaceId, focusedRemoteId)
  assert.equal(calls.writeGraph.length, 1, 'descriptor written inside the nested remote repo')
  assert.equal((calls.writeGraph[0] as Record<string, unknown>).workspaceId, targetId)
  assert.equal((calls.writeGraph[0] as Record<string, unknown>).path, targetPath)
  assert.equal((calls.writeGraph[0] as Record<string, unknown>).hostId, HOST_ID)
  assert.equal((calls.writeGraph[0] as Record<string, unknown>).reuseTab, true)
  assert.equal(
    (calls.writeGraph[0] as Record<string, unknown>).metadataRoot,
    `${BASE}/sample-project`,
    'preview graph descriptor is written in the focused owning remote workspace'
  )
  assert.equal(host.callsOf('workspace.open').length, 0, 'never switches to a local bot home/workspace')
  const graphOpen = host.callsOf('editor.open')[0] as { workspaceId: string; path: string }
  assert.deepEqual(graphOpen, {
    workspaceId: focusedRemoteId,
    path: '.orca-git-graph/preview.orcg'
  })
  assert.equal(fs.existsSync(path.join(bot2, '.orca-git-graph')), false)
  assert.equal(fs.existsSync(path.join(localRepo, '.orca-git-graph')), false)

  const diff = await worker.request('sc.openDiff', {
    workspaceId: targetId,
    repoKey: targetRepoKey,
    repoName: 'modules/sample-upgrade-system',
    path: targetPath,
    file: 'README.md',
    staged: false,
    hostId: HOST_ID
  })
  assert.equal(diff.opened, true)
  assert.equal(diff.bridged, true)
  assert.equal(diff.visible, true)
  assert.equal(diff.bridgeWorkspaceId, focusedRemoteId)
  assert.equal(calls.writeDiff.length, 1)
  assert.equal((calls.writeDiff[0] as Record<string, unknown>).workspaceId, targetId)
  assert.equal((calls.writeDiff[0] as Record<string, unknown>).path, targetPath)
  assert.equal((calls.writeDiff[0] as Record<string, unknown>).reuseTab, true)
  assert.equal(
    (calls.writeDiff[0] as Record<string, unknown>).metadataRoot,
    `${BASE}/sample-project`,
    'preview diff descriptor is written in the focused owning remote workspace'
  )
  assert.equal(host.callsOf('workspace.open').length, 0)
  const diffOpen = host.callsOf('editor.open').slice(1) as { workspaceId: string; path: string }[]
  assert.equal(diffOpen.length, 2, 'diff tab is opened and re-opened to activate/focus it')
  assert.deepEqual(diffOpen[0], {
    workspaceId: focusedRemoteId,
    path: '.orca-git-graph/diffs/preview.orcdiff'
  })
  assert.deepEqual(diffOpen[1], diffOpen[0])
})

test('focused remote project honors disabled preview graph/diff reuse settings', async () => {
  const fixture = makeRemoteFixture()
  const focusedRemoteId = `${REMOTE_ID}::${BASE}/sample-project`
  const targetPath = `${BASE}/sample-project/modules/sample-upgrade-system`
  const targetId = `remote-worktree:${HOST_KEY}::${targetPath}`
  const targetRepoKey = `${HOST_KEY}::${targetPath}/.git`
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.readContext': {
        workspaceId: focusedRemoteId,
        branch: 'refs/heads/develop',
        displayName: 'develop',
        terminals: []
      }
    },
    settings: remoteSettings({ 'preview.reuseGraphTab': false, 'preview.reuseDiffTab': false }),
    probe: makeProbe({}),
    fixture
  })
  const graph = await worker.request('graph.open', {
    workspaceId: targetId,
    repoKey: targetRepoKey,
    repoName: 'modules/sample-upgrade-system',
    hostId: HOST_ID,
    path: targetPath,
    branch: 'develop'
  })
  assert.equal(graph.opened, true)
  assert.equal(calls.writeGraph.length, 1)
  assert.equal((calls.writeGraph[0] as Record<string, unknown>).reuseTab, false)
  assert.equal((calls.writeGraph[0] as Record<string, unknown>).metadataRoot, undefined)
  assert.deepEqual(host.callsOf('editor.open')[0], {
    workspaceId: focusedRemoteId,
    path: 'modules/sample-upgrade-system/.orca-git-graph/graph.orcg'
  })

  const diff = await worker.request('sc.openDiff', {
    workspaceId: targetId,
    repoKey: targetRepoKey,
    repoName: 'modules/sample-upgrade-system',
    path: targetPath,
    file: 'README.md',
    staged: false,
    hostId: HOST_ID
  })
  assert.equal(diff.opened, true)
  assert.equal(calls.writeDiff.length, 1)
  assert.equal((calls.writeDiff[0] as Record<string, unknown>).reuseTab, false)
  assert.equal((calls.writeDiff[0] as Record<string, unknown>).metadataRoot, undefined)
  const diffEditorOpen = host.callsOf('editor.open')[1] as { workspaceId: string; path: string }
  assert.deepEqual(diffEditorOpen, {
    workspaceId: focusedRemoteId,
    path: 'modules/sample-upgrade-system/.orca-git-graph/diffs/unique.orcdiff'
  })
})

test('focused remote project fallback bridge never selects an unrelated bot home and prefers a non-bot local workspace', async () => {
  const fixture = makeRemoteFixture()
  const localRepo = tmpDir('gitgraph-local-fallback-')
  initRepo(localRepo)
  const botRoot = tmpDir('gitgraph-bot-fallback-')
  const bot2 = path.join(botRoot, '.orca', 'bots', 'bot-2')
  fs.mkdirSync(bot2, { recursive: true })
  const focusedRemoteId = `${REMOTE_ID}::${BASE}/sample-project`
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-local',
            kind: 'worktree',
            name: 'main',
            projectId: 'p-local',
            project: 'local',
            path: localRepo,
            branch: 'refs/heads/main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 10 * HOUR }
          },
          {
            id: 'folder:bot-2',
            kind: 'folder',
            name: 'architectBot',
            path: bot2,
            branch: null,
            hostId: null,
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW - 60 * 1000 }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p-local', name: 'local', kind: 'git', hostId: 'local', path: localRepo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: focusedRemoteId,
        branch: 'refs/heads/develop',
        displayName: 'develop',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture
  })
  const graph = await worker.request('graph.open', {
    workspaceId: sampleRepo_ID,
    repoKey: `${HOST_KEY}::${BASE}/sample-repo/.git`,
    repoName: 'sample-repo',
    hostId: HOST_ID,
    path: fixture.viewLogicPath,
    branch: 'develop'
  })
  assert.equal(graph.opened, true)
  assert.equal(graph.bridged, true)
  assert.equal(graph.bridgeWorkspaceId, 'w-local')
  assert.equal(calls.writeGraph.length, 0)
  const opens = host.callsOf('workspace.open') as { workspaceId: string }[]
  assert.ok(opens.length > 0)
  assert.ok(opens.every((call) => call.workspaceId === 'w-local'), 'never opens the unrelated bot-home workspace')
  assert.equal(opens.some((call) => call.workspaceId === 'folder:bot-2'), false)
  assert.equal(fs.existsSync(path.join(bot2, '.orca-git-graph')), false)
})

test('focused local workspace wins over unrelated bot homes for remote bridge hosts', async () => {
  const fixture = makeRemoteFixture()
  const localRepo = tmpDir('gitgraph-local-bot-exclude-')
  initRepo(localRepo)
  const botRoot = tmpDir('gitgraph-bot-exclude-')
  const bot2 = path.join(botRoot, '.orca', 'bots', 'bot-2')
  fs.mkdirSync(bot2, { recursive: true })
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-local',
            kind: 'worktree',
            name: 'main',
            projectId: 'p-local',
            project: 'local',
            path: localRepo,
            branch: 'refs/heads/main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 10 * HOUR }
          },
          {
            id: 'folder:bot-2',
            kind: 'folder',
            name: 'architectBot',
            path: bot2,
            branch: null,
            hostId: null,
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW - 60 * 1000 }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p-local', name: 'local', kind: 'git', hostId: 'local', path: localRepo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w-local',
        branch: 'refs/heads/main',
        displayName: 'main',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture
  })
  const graph = await worker.request('graph.open', {
    workspaceId: sampleRepo_ID,
    repoKey: `${HOST_KEY}::${BASE}/sample-repo/.git`,
    repoName: 'sample-repo',
    hostId: HOST_ID,
    path: fixture.viewLogicPath,
    branch: 'develop'
  })
  assert.equal(graph.opened, true)
  assert.equal(graph.bridged, true)
  assert.equal(graph.bridgeWorkspaceId, 'w-local')
  assert.equal(calls.writeGraph.length, 0)
  assert.equal(host.callsOf('workspace.open').length, 0, 'focused local workspace needs no workspace.open')
  assert.equal(fs.existsSync(path.join(bot2, '.orca-git-graph')), false)
})

test('remote bridge host selection avoids the plugin dev workspace and prefers a neutral idle workspace over recent activity', async () => {
  const fixture = makeRemoteFixture()
  const pluginDir = tmpDir('gitgraph-plugin-dev-')
  initRepo(pluginDir)
  const recentDir = tmpDir('gitgraph-recent-bridge-')
  initRepo(recentDir)
  const neutralDir = tmpDir('gitgraph-neutral-bridge-')
  initRepo(neutralDir)
  const botRoot = tmpDir('gitgraph-bot-neutral-')
  const bot2 = path.join(botRoot, '.orca', 'bots', 'bot-2')
  fs.mkdirSync(bot2, { recursive: true })
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-plugin',
            kind: 'worktree',
            name: 'master',
            projectId: 'p-plugin',
            project: 'orca-git-graph-plugin',
            path: pluginDir,
            branch: 'refs/heads/master',
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW - 60 * 1000 }
          },
          {
            id: 'w-recent',
            kind: 'worktree',
            name: 'main',
            projectId: 'p-recent',
            project: 'recent-local',
            path: recentDir,
            branch: 'refs/heads/main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 2 * HOUR }
          },
          {
            id: 'w-neutral',
            kind: 'worktree',
            name: 'main',
            projectId: 'p-neutral',
            project: 'neutral-local',
            path: neutralDir,
            branch: 'refs/heads/main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 20 * HOUR }
          },
          {
            id: 'folder:bot-2',
            kind: 'folder',
            name: 'architectBot',
            path: bot2,
            branch: null,
            hostId: null,
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW - 60 * 1000 }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [
          { id: 'p-plugin', name: 'orca-git-graph-plugin', kind: 'git', hostId: 'local', path: pluginDir },
          { id: 'p-recent', name: 'recent-local', kind: 'git', hostId: 'local', path: recentDir },
          { id: 'p-neutral', name: 'neutral-local', kind: 'git', hostId: 'local', path: neutralDir }
        ],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'folder:00000000-0000-4000-8000-000000000003',
        branch: '',
        displayName: 'bugTriage',
        terminals: []
      }
    },
    settings: remoteSettings(),
    probe: makeProbe({}),
    fixture
  })
  const graph = await worker.request('graph.open', {
    workspaceId: sampleRepo_ID,
    repoKey: `${HOST_KEY}::${BASE}/sample-repo/.git`,
    repoName: 'sample-repo',
    hostId: HOST_ID,
    path: fixture.viewLogicPath,
    branch: 'develop'
  })
  assert.equal(graph.opened, true)
  assert.equal(graph.bridged, true)
  assert.equal(graph.visible, true)
  assert.equal(graph.bridgeWorkspaceId, 'w-neutral')
  assert.equal(calls.writeGraph.length, 0)
  const opens = host.callsOf('workspace.open') as { workspaceId: string }[]
  assert.ok(opens.length > 0)
  assert.ok(opens.every((call) => call.workspaceId === 'w-neutral'))
  assert.equal(opens.some((call) => call.workspaceId === 'w-plugin'), false, 'plugin dev workspace is never selected')
  assert.equal(opens.some((call) => call.workspaceId === 'w-recent'), false, 'recent local workspace is not chosen by recency')
  assert.equal(opens.some((call) => call.workspaceId === 'folder:bot-2'), false)
  assert.equal(fs.existsSync(path.join(neutralDir, '.orca-git-graph', 'preview.orcg')), true)
  assert.equal(fs.existsSync(path.join(pluginDir, '.orca-git-graph')), false)
  assert.equal(fs.existsSync(path.join(recentDir, '.orca-git-graph')), false)
  assert.equal(fs.existsSync(path.join(bot2, '.orca-git-graph')), false)
})

const GROUP_NAME = 'Sample Build Group'
const GROUP_HOME = '/srv/dev/.orca/bots/group-bot'
const GROUP_HOME_ID = 'folder:group-home'
const GROUP_ORCA_ROOT = '/srv/dev/orca/workspaces'
const GROUP_APP_MASTER = `${BASE}/sample-app`
const GROUP_APP_T5 = `${GROUP_ORCA_ROOT}/sample-app/t5-release/sample-app`
const GROUP_APP_T7 = `${GROUP_ORCA_ROOT}/sample-app/t7-test/sample-app`
const GROUP_BOARD_T5 = `${GROUP_ORCA_ROOT}/sample-app/t5-release/sample-board`
const GROUP_OWNED_OLD = `${GROUP_ORCA_ROOT}/sample-owned/old`
const GROUP_HELPER_T1 = `${GROUP_ORCA_ROOT}/sample-helper/t1-upgrade`
const GROUP_OLD_PATH = `${GROUP_ORCA_ROOT}/sample-old/old`
const MIN = 60 * 1000

function groupRemoteSettings(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return remoteSettings({
    tempRemoteHosts: JSON.stringify([
      mapping({ pathPrefix: '/srv/dev', allowRoots: [PREFIX, GROUP_ORCA_ROOT] })
    ]),
    ...extra
  })
}

function makeGroupProbe(options: { withCodeWorktrees?: boolean; withMembers?: boolean; active?: boolean } = {}): OrcaCliProbe {
  const withCodeWorktrees = options.withCodeWorktrees !== false
  const withMembers = options.withMembers !== false
  const active = options.active !== false
  const rows: OrcaWorktreeRow[] = [
    {
      worktreeId: GROUP_HOME_ID,
      path: GROUP_HOME,
      workspaceKind: 'folder-workspace',
      repo: 'Bots',
      displayName: GROUP_NAME,
      lastActivityAt: active ? NOW - 2 * MIN : NOW - 100 * HOUR,
      lastOutputAt: active ? NOW - MIN : NOW - 100 * HOUR,
      hasAttachedPty: active,
      liveTerminalCount: active ? 1 : 0,
      status: active ? 'active' : 'inactive'
    }
  ]
  if (withMembers) {
    rows.push(
      {
        worktreeId: 'folder:builder-a-home',
        path: '/srv/dev/.orca/bots/bot-a',
        workspaceKind: 'folder-workspace',
        bot: 'builder-a',
        botHome: true,
        displayName: 'builder-a'
      },
      {
        worktreeId: 'folder:builder-b-home',
        path: '/srv/dev/.orca/bots/bot-b',
        workspaceKind: 'folder-workspace',
        bot: 'builder-b',
        botHome: true,
        displayName: 'builder-b'
      },
      {
        worktreeId: 'folder:reviewer-home',
        path: '/srv/dev/.orca/bots/bot-c',
        workspaceKind: 'folder-workspace',
        bot: 'reviewer',
        botHome: true,
        displayName: 'reviewer'
      }
    )
  }
  if (withCodeWorktrees) {
    rows.push(
      {
        worktreeId: 'row-app-master',
        path: GROUP_APP_MASTER,
        workspaceKind: 'git',
        repo: 'sample-app',
        displayName: 'master',
        branch: 'refs/heads/main',
        bot: 'reviewer',
        lineageParentKey: 'folder:reviewer-home',
        lastActivityAt: NOW - 6 * HOUR,
        status: active ? 'active' : 'inactive'
      },
      {
        worktreeId: 'row-app-t5',
        path: GROUP_APP_T5,
        workspaceKind: 'git',
        repo: 'sample-app',
        displayName: 't5-release',
        branch: 'refs/heads/release',
        bot: 'builder-a',
        lineageParentKey: 'folder:builder-a-home',
        lastActivityAt: NOW - 2 * HOUR
      },
      {
        worktreeId: 'row-app-t7',
        path: GROUP_APP_T7,
        workspaceKind: 'git',
        repo: 'sample-app',
        displayName: 't7-test',
        branch: 'refs/heads/test',
        bot: 'builder-b',
        lineageParentKey: 'folder:builder-b-home',
        lastActivityAt: active ? NOW - 30 * MIN : NOW - 20 * HOUR,
        status: active ? 'working' : 'inactive'
      },
      {
        worktreeId: 'row-helper-t1',
        path: GROUP_HELPER_T1,
        workspaceKind: 'git',
        repo: 'sample-helper',
        displayName: 't1-upgrade',
        branch: 'refs/heads/upgrade',
        bot: 'builder-a',
        lineageParentKey: 'folder:builder-a-home',
        lastActivityAt: NOW - 2 * HOUR
      },
      {
        worktreeId: 'row-old',
        path: GROUP_OLD_PATH,
        workspaceKind: 'git',
        repo: 'sample-old',
        displayName: 'old-branch',
        branch: 'refs/heads/old',
        bot: 'builder-a',
        botOwnerOriginChatId: 'bot-unrelated-chat',
        lineageParentKey: 'folder:builder-a-home',
        lastActivityAt: NOW - 150 * HOUR
      },
      {
        worktreeId: 'row-board-t5',
        path: GROUP_BOARD_T5,
        workspaceKind: 'git',
        repo: 'sample-board',
        displayName: 'feature/t5-release',
        branch: 'refs/heads/feature/t5-release',
        lastActivityAt: 0,
        agents: []
      },
      {
        worktreeId: 'row-owned-old',
        path: GROUP_OWNED_OLD,
        workspaceKind: 'git',
        repo: 'sample-owned',
        displayName: 'old-branch',
        branch: 'refs/heads/old',
        bot: 'builder-a',
        botOwnerOriginChatId: 'bot-group-member-a',
        lineageParentKey: 'folder:builder-a-home',
        lastActivityAt: NOW - 200 * HOUR
      }
    )
  }
  return makeProbe({
    remoteWorktrees: rows,
    remoteChats: withMembers
      ? {
          'builder-a': [
            { id: 'bot-group-member-a', title: GROUP_NAME, lastActivityAt: NOW - 2 * MIN, lastTurnState: 'open' },
            { id: 'home-a', title: 'Home', lastActivityAt: NOW - 4 * HOUR }
          ],
          'builder-b': [
            { id: 'bot-group-member-b', title: GROUP_NAME, lastActivityAt: NOW - 3 * MIN, lastTurnState: 'settled' },
            { id: 'home-b', title: 'Home', lastActivityAt: NOW - 5 * HOUR }
          ],
          reviewer: [
            { id: 'bot-group-member-c', title: GROUP_NAME, lastActivityAt: NOW - 1 * HOUR, lastTurnState: 'settled' },
            { id: 'home-c', title: 'Home', lastActivityAt: NOW - 6 * HOUR }
          ]
        }
      : {},
    remoteWork:
      withMembers && withCodeWorktrees
        ? {
            'builder-a': [
              { workspace: 'sample-app (t5-release)', sourceTitle: GROUP_NAME },
              { workspace: 'sample-helper (t1-upgrade)', sourceTitle: GROUP_NAME }
            ],
            'builder-b': [{ workspace: 'sample-app (t7-test)', sourceTitle: GROUP_NAME }]
          }
        : {}
  })
}

function makeGroupFixture() {
  const fixture = makeRemoteFixture()
  const entry = (
    repoPath: string,
    name: string,
    canonical: string,
    linked: boolean,
    scopeRoot: string
  ): HelperRepoDiscoveryEntry => ({
    path: repoPath,
    name,
    gitDir: `${canonical}/${repoPath.split('/').filter(Boolean).pop()}`,
    commonGitDir: canonical,
    canonicalRepoRoot: canonical,
    isBare: false,
    isLinkedWorktree: linked,
    isSubmodule: false,
    scopeRoot,
    lastCommitAt: NOW - 50 * HOUR,
    lastRefCommitAt: NOW - 50 * HOUR,
    lastActivityAt: NOW - 50 * HOUR
  })
  const appCanonical = `${BASE}/sample-app/.git`
  const helperCanonical = `${BASE}/sample-helper/.git`
  const boardCanonical = `${BASE}/sample-board/.git`
  const ownedCanonical = `${BASE}/sample-owned/.git`
  fixture.oldEntries = [
    entry(GROUP_APP_MASTER, 'sample-app', appCanonical, false, GROUP_APP_MASTER),
    entry(GROUP_APP_T5, 'sample-app', appCanonical, true, GROUP_APP_T5),
    entry(GROUP_APP_T7, 'sample-app', appCanonical, true, GROUP_APP_T7),
    entry(GROUP_HELPER_T1, 'sample-helper', helperCanonical, false, GROUP_HELPER_T1),
    entry(GROUP_BOARD_T5, 'sample-board', boardCanonical, true, GROUP_BOARD_T5),
    entry(GROUP_OWNED_OLD, 'sample-owned', ownedCanonical, true, GROUP_OWNED_OLD)
  ]
  fixture.statuses = [
    statusFor(GROUP_APP_MASTER, { branch: 'main', total: 0 }),
    statusFor(GROUP_APP_T5, { branch: 'release', staged: 1, untracked: 1, total: 2 }),
    statusFor(GROUP_APP_T7, { branch: 'test', unstaged: 1, total: 1 }),
    statusFor(GROUP_HELPER_T1, { branch: 'upgrade', total: 0 }),
    statusFor(GROUP_BOARD_T5, { branch: 'feature/t5-release', total: 0 }),
    statusFor(GROUP_OWNED_OLD, { branch: 'old', total: 0 })
  ]
  return fixture
}

test('active bot group chat overrides stale unrelated local focus and shows only group member repositories', async () => {
  const localRepo = tmpDir('gitgraph-local-desk-')
  initRepo(localRepo)
  const { worker, calls } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-local-desk',
            kind: 'worktree',
            name: 'sample-local-repo',
            projectId: 'p-desk',
            project: 'sample-local-repo',
            path: localRepo,
            branch: 'refs/heads/master',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 4 * HOUR }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p-desk', name: 'sample-local-repo', kind: 'git', hostId: 'local', path: localRepo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w-local-desk',
        branch: 'refs/heads/master',
        displayName: 'sample-local-repo',
        terminals: []
      }
    },
    settings: groupRemoteSettings(),
    probe: makeProbe({
      localWorktrees: [
        {
          worktreeId: 'local-desk-row',
          path: localRepo,
          workspaceKind: 'git',
          repo: 'sample-local-repo',
          displayName: 'master',
          branch: 'refs/heads/master',
          lastActivityAt: NOW - 4 * HOUR
        }
      ],
      remoteWorktrees: [
        {
          worktreeId: GROUP_HOME_ID,
          path: GROUP_HOME,
          workspaceKind: 'folder-workspace',
          repo: 'Bots',
          displayName: GROUP_NAME,
          hasAttachedPty: true,
          liveTerminalCount: 1,
          status: 'active',
          lastActivityAt: NOW - 2 * MIN,
          lastOutputAt: NOW - MIN
        },
        {
          worktreeId: 'folder:builder-a-home',
          path: '/srv/dev/.orca/bots/bot-a',
          workspaceKind: 'folder-workspace',
          bot: 'builder-a',
          botHome: true,
          displayName: 'builder-a'
        },
        {
          worktreeId: 'folder:builder-b-home',
          path: '/srv/dev/.orca/bots/bot-b',
          workspaceKind: 'folder-workspace',
          bot: 'builder-b',
          botHome: true,
          displayName: 'builder-b'
        },
        {
          worktreeId: 'folder:reviewer-home',
          path: '/srv/dev/.orca/bots/bot-c',
          workspaceKind: 'folder-workspace',
          bot: 'reviewer',
          botHome: true,
          displayName: 'reviewer'
        },
        {
          worktreeId: 'row-app-master',
          path: GROUP_APP_MASTER,
          workspaceKind: 'git',
          repo: 'sample-app',
          displayName: 'master',
          branch: 'refs/heads/main',
          bot: 'reviewer',
          lineageParentKey: 'folder:reviewer-home',
          lastActivityAt: NOW - 6 * HOUR,
          status: 'active'
        },
        {
          worktreeId: 'row-app-t5',
          path: GROUP_APP_T5,
          workspaceKind: 'git',
          repo: 'sample-app',
          displayName: 't5-release',
          branch: 'refs/heads/release',
          bot: 'builder-a',
          lineageParentKey: 'folder:builder-a-home',
          lastActivityAt: NOW - 2 * HOUR
        },
        {
          worktreeId: 'row-app-t7',
          path: GROUP_APP_T7,
          workspaceKind: 'git',
          repo: 'sample-app',
          displayName: 't7-test',
          branch: 'refs/heads/test',
          bot: 'builder-b',
          lineageParentKey: 'folder:builder-b-home',
          lastActivityAt: NOW - 30 * MIN,
          status: 'working'
        },
        {
          worktreeId: 'row-helper-t1',
          path: GROUP_HELPER_T1,
          workspaceKind: 'git',
          repo: 'sample-helper',
          displayName: 't1-upgrade',
          branch: 'refs/heads/upgrade',
          bot: 'builder-a',
          lineageParentKey: 'folder:builder-a-home',
          lastActivityAt: NOW - 2 * HOUR
        },
        {
          worktreeId: 'row-old',
          path: GROUP_OLD_PATH,
          workspaceKind: 'git',
          repo: 'sample-old',
          displayName: 'old-branch',
          branch: 'refs/heads/old',
          bot: 'builder-a',
          botOwnerOriginChatId: 'bot-unrelated-chat',
          lineageParentKey: 'folder:builder-a-home',
          lastActivityAt: NOW - 150 * HOUR
        },
        {
          worktreeId: 'row-board-t5',
          path: GROUP_BOARD_T5,
          workspaceKind: 'git',
          repo: 'sample-board',
          displayName: 'feature/t5-release',
          branch: 'refs/heads/feature/t5-release',
          lastActivityAt: 0,
          agents: []
        },
        {
          worktreeId: 'row-owned-old',
          path: GROUP_OWNED_OLD,
          workspaceKind: 'git',
          repo: 'sample-owned',
          displayName: 'old-branch',
          branch: 'refs/heads/old',
          bot: 'builder-a',
          botOwnerOriginChatId: 'bot-group-member-a',
          lineageParentKey: 'folder:builder-a-home',
          lastActivityAt: NOW - 200 * HOUR
        }
      ],
      remoteChats: {
        'builder-a': [
          { id: 'bot-group-member-a', title: GROUP_NAME, lastActivityAt: NOW - 2 * MIN, lastTurnState: 'open' },
          { id: 'home-a', title: 'Home', lastActivityAt: NOW - 4 * HOUR }
        ],
        'builder-b': [
          { id: 'bot-group-member-b', title: GROUP_NAME, lastActivityAt: NOW - 3 * MIN, lastTurnState: 'settled' },
          { id: 'home-b', title: 'Home', lastActivityAt: NOW - 5 * HOUR }
        ],
        reviewer: [
          { id: 'bot-group-member-c', title: GROUP_NAME, lastActivityAt: NOW - 1 * HOUR, lastTurnState: 'settled' },
          { id: 'home-c', title: 'Home', lastActivityAt: NOW - 6 * HOUR }
        ]
      },
      remoteWork: {
        'builder-a': [
          { workspace: 'sample-app (t5-release)', sourceTitle: GROUP_NAME },
          { workspace: 'sample-helper (t1-upgrade)', sourceTitle: GROUP_NAME }
        ],
        'builder-b': [{ workspace: 'sample-app (t7-test)', sourceTitle: GROUP_NAME }]
      }
    }),
    fixture: makeGroupFixture()
  })
  const meta = await worker.request('meta.workspaces')
  assert.equal(meta.scope, 'session')
  assert.match(meta.scopeLabel ?? '', /群聊 · Sample Build Group/)
  assert.match(meta.scopeLabel ?? '', /remote-server/)
  assert.deepEqual(meta.repos.map((repo) => repo.name).sort(), ['sample-app', 'sample-board', 'sample-helper', 'sample-owned'])
  assert.equal(meta.repos.some((repo) => repo.name === 'sample-local-repo'), false, 'unrelated local repo is not used')
  assert.equal(meta.repos.some((repo) => /bots/i.test(repo.name)), false, 'group/bot home is never a repo')
  const appRepo = meta.repos.find((repo) => repo.name === 'sample-app')!
  assert.equal(appRepo.totalChanges, 3)
  assert.deepEqual(
    appRepo.worktrees.map((wt) => wt.path).sort(),
    [GROUP_APP_MASTER, GROUP_APP_T5, GROUP_APP_T7].sort()
  )
  assert.equal(appRepo.worktrees.every((wt) => wt.workspaceKnown === true), true)
  assert.ok(appRepo.worktrees.some((wt) => wt.id === 'row-app-t5'))
  assert.ok(appRepo.worktrees.some((wt) => wt.id === 'row-app-t7'))
  const boardRepo = meta.repos.find((repo) => repo.name === 'sample-board')!
  assert.ok(boardRepo.worktrees.some((wt) => wt.id === 'row-board-t5' && wt.workspaceKnown === true))
  const ownedRepo = meta.repos.find((repo) => repo.name === 'sample-owned')!
  assert.ok(ownedRepo.worktrees.some((wt) => wt.id === 'row-owned-old' && wt.workspaceKnown === true))
  assert.equal(meta.repos.some((repo) => repo.name === 'sample-old'), false, 'unrelated old repo stays excluded')
  assert.equal(meta.otherDirtyRepos?.length ?? 0, 0)
  assert.equal(meta.otherRecentRepos?.length ?? 0, 0)
  const groupChoice = (meta.sessionChoices ?? []).find((choice) => choice.kind === 'group-chat')
  assert.ok(groupChoice)
  assert.equal(groupChoice?.label, `remote-server · 群聊 · ${GROUP_NAME}`)
  assert.deepEqual(groupChoice?.groupMembers, ['builder-a', 'builder-b', 'reviewer'])
  assert.equal(
    (meta.sessionChoices ?? []).some((choice) => choice.kind === 'bot-chat' && choice.chatTitle === GROUP_NAME),
    false
  )
  assert.equal(calls.discovery.length, 1)
  const roots = (calls.discovery[0].roots ?? []).slice().sort()
  assert.deepEqual(roots, [GROUP_APP_MASTER, GROUP_APP_T5, GROUP_APP_T7, GROUP_BOARD_T5, GROUP_HELPER_T1, GROUP_OWNED_OLD].sort())
  assert.equal(roots.includes(GROUP_HOME), false)
  assert.equal(roots.some((root) => root.includes('/.orca/bots/')), false)
  assert.equal(roots.includes(GROUP_OLD_PATH), false)
  assert.equal(
    roots.some((root) => root.includes(localRepo.replace(/\\/g, '/'))),
    false,
    'local sample-local-repo is never scanned for the group'
  )
})

test('focused group home and explicit group picker selection resolve group repositories; empty group gives explicit hint', async () => {
  const fixture = makeGroupFixture()
  const { worker, calls } = await mountSessionWorker({
    hostResults: {
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': {
        workspaceId: GROUP_HOME_ID,
        branch: '',
        displayName: GROUP_NAME,
        terminals: []
      }
    },
    settings: groupRemoteSettings(),
    probe: makeGroupProbe(),
    fixture
  })
  const focused = await worker.request('meta.workspaces')
  assert.match(focused.scopeLabel ?? '', /群聊 · Sample Build Group/)
  assert.deepEqual(focused.repos.map((repo) => repo.name).sort(), ['sample-app', 'sample-board', 'sample-helper', 'sample-owned'])
  assert.equal(focused.focusedWorkspaceId, GROUP_HOME_ID)
  assert.ok(focused.repos.every((repo) => repo.worktrees.every((wt) => wt.id !== GROUP_HOME_ID)))

  const selected = await worker.request('meta.workspaces', {
    sessionKey: `group:${HOST_KEY}:${encodeURIComponent(GROUP_NAME)}`
  })
  assert.equal(selected.selectedSessionKey, `group:${HOST_KEY}:${encodeURIComponent(GROUP_NAME)}`)
  assert.match(selected.scopeLabel ?? '', /群聊 · Sample Build Group/)
  assert.deepEqual(selected.repos.map((repo) => repo.name).sort(), ['sample-app', 'sample-board', 'sample-helper', 'sample-owned'])

  // Group with members but no member code worktrees: explicit empty group result + hint, never unrelated local fallback.
  const emptyFixture = makeGroupFixture()
  emptyFixture.oldEntries = []
  emptyFixture.statuses = []
  const { worker: emptyWorker, calls: emptyCalls } = await mountSessionWorker({
    hostResults: {
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': {
        workspaceId: GROUP_HOME_ID,
        branch: '',
        displayName: GROUP_NAME,
        terminals: []
      }
    },
    settings: groupRemoteSettings(),
    probe: makeGroupProbe({ withCodeWorktrees: false }),
    fixture: emptyFixture
  })
  const empty = await emptyWorker.request('meta.workspaces')
  assert.equal(empty.repos.length, 0)
  assert.match(empty.scopeLabel ?? '', /群聊 · Sample Build Group/)
  assert.match(empty.sessionHint ?? '', /群聊.*Sample Build Group.*暂无关联代码工作区/)
  assert.equal(emptyCalls.discovery.length, 0)
  assert.equal(emptyCalls.createClient, 0)
  void calls
})

test('group chat focus respects a newer focused local workspace and keeps inactive group history selectable', async () => {
  const localRepo = tmpDir('gitgraph-local-desk-')
  initRepo(localRepo)
  const { worker, calls } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-local-desk',
            kind: 'worktree',
            name: 'sample-local-repo',
            projectId: 'p-desk',
            project: 'sample-local-repo',
            path: localRepo,
            branch: 'refs/heads/master',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [{ id: 'p-desk', name: 'sample-local-repo', kind: 'git', hostId: 'local', path: localRepo }],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w-local-desk',
        branch: 'refs/heads/master',
        displayName: 'sample-local-repo',
        terminals: []
      }
    },
    settings: groupRemoteSettings(),
    probe: makeGroupProbe({ active: false }),
    fixture: makeGroupFixture()
  })
  const local = await worker.request('meta.workspaces')
  assert.equal(/群聊/.test(local.scopeLabel ?? ''), false, 'newer focused local workspace stays focused')
  assert.deepEqual(local.repos.map((repo) => repo.name), ['sample-local-repo'])
  assert.equal(calls.discovery.length, 0)

  const selected = await worker.request('meta.workspaces', {
    sessionKey: `group:${HOST_KEY}:${encodeURIComponent(GROUP_NAME)}`
  })
  assert.match(selected.scopeLabel ?? '', /群聊 · Sample Build Group/)
  assert.deepEqual(selected.repos.map((repo) => repo.name).sort(), ['sample-app', 'sample-board', 'sample-helper', 'sample-owned'])
})

test('group scope View Git Graph opens through a neutral bridge host without selecting the plugin dev workspace or changing group scope', async () => {
  const fixture = makeGroupFixture()
  const pluginDir = tmpDir('gitgraph-plugin-group-')
  initRepo(pluginDir)
  const neutralDir = tmpDir('gitgraph-neutral-group-')
  initRepo(neutralDir)
  const groupKey = `group:${HOST_KEY}:${encodeURIComponent(GROUP_NAME)}`
  const { worker, calls, host } = await mountSessionWorker({
    hostResults: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w-plugin',
            kind: 'worktree',
            name: 'master',
            projectId: 'p-plugin',
            project: 'orca-git-graph-plugin',
            path: pluginDir,
            branch: 'refs/heads/master',
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW - 30 * 1000 }
          },
          {
            id: 'w-neutral',
            kind: 'worktree',
            name: 'main',
            projectId: 'p-neutral',
            project: 'neutral-local',
            path: neutralDir,
            branch: 'refs/heads/main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 30 * HOUR }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [
          { id: 'p-plugin', name: 'orca-git-graph-plugin', kind: 'git', hostId: 'local', path: pluginDir },
          { id: 'p-neutral', name: 'neutral-local', kind: 'git', hostId: 'local', path: neutralDir }
        ],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: GROUP_HOME_ID,
        branch: '',
        displayName: GROUP_NAME,
        terminals: []
      }
    },
    settings: groupRemoteSettings(),
    probe: makeGroupProbe(),
    fixture
  })
  const meta = await worker.request('meta.workspaces', { sessionKey: groupKey })
  assert.match(meta.scopeLabel ?? '', /群聊 · Sample Build Group/)
  assert.deepEqual(meta.repos.map((repo) => repo.name).sort(), ['sample-app', 'sample-board', 'sample-helper', 'sample-owned'])
  const boardRepo = meta.repos.find((repo) => repo.name === 'sample-board')!
  const wt = boardRepo.worktrees[0]
  const opened = await worker.request('graph.open', {
    workspaceId: wt.id,
    repoKey: boardRepo.key,
    repoName: boardRepo.name,
    hostId: wt.hostId,
    path: wt.path,
    branch: wt.branch
  })
  assert.equal(opened.opened, true)
  assert.equal(opened.bridged, true)
  assert.equal(opened.visible, true)
  assert.equal(opened.bridgeWorkspaceId, 'w-neutral')
  assert.equal(calls.writeGraph.length, 0, 'remote graph metadata is not written when bridging')
  const opens = host.callsOf('workspace.open') as { workspaceId: string }[]
  assert.ok(opens.length > 0)
  assert.ok(opens.every((call) => call.workspaceId === 'w-neutral'))
  assert.equal(opens.some((call) => call.workspaceId === 'w-plugin'), false)
  assert.equal(fs.existsSync(path.join(neutralDir, '.orca-git-graph', 'preview.orcg')), true)
  assert.equal(fs.existsSync(path.join(pluginDir, '.orca-git-graph')), false)
  const metaAfter = await worker.request('meta.workspaces', { sessionKey: groupKey })
  assert.equal(metaAfter.scopeLabel, meta.scopeLabel)
  assert.deepEqual(metaAfter.repos.map((repo) => repo.name).sort(), ['sample-app', 'sample-board', 'sample-helper', 'sample-owned'])
  assert.equal(metaAfter.repos.some((repo) => repo.name === 'orca-git-graph-plugin'), false)
})

test('CLI worktree ps parser keeps botOwner origin chat id for group-owned worktrees', async () => {
  const { createOrcaCliProbe } = await import('./adapters/session-inventory/orca-cli')
  const probe = createOrcaCliProbe({
    runner: async () => ({
      ok: true,
      stdout: JSON.stringify({
        ok: true,
        result: {
          worktrees: [
            {
              worktreeId: 'repo-id::/srv/dev/orca/workspaces/sample-app/t5-release/sample-app',
              path: '/srv/dev/orca/workspaces/sample-app/t5-release/sample-app',
              workspaceKind: 'git',
              repo: 'sample-app',
              displayName: 't5-release',
              branch: 'refs/heads/sample/t5-release',
              bot: 'builder-a',
              botOwner: { originChatSessionId: 'bot-group-member-a' },
              lastActivityAt: 0,
              status: 'inactive',
              agents: []
            }
          ]
        }
      }),
      stderr: ''
    }),
    env: {}
  })
  const result = await probe.worktreePs('env-1')
  assert.equal(result.ok, true)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].botOwnerOriginChatId, 'bot-group-member-a')
  assert.equal(result.items[0].displayName, 't5-release')
})
