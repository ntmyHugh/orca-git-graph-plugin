import { assert, test } from 'orca/testing'
import {
  DEFAULT_SESSION_MAX_REPOS,
  DEFAULT_SESSION_WINDOW_HOURS,
  buildSessionChoices,
  classifyDiscoveredRepos,
  isBotHomePath,
  parseSessionScopeSettings,
  resolveSession,
  type DiscoveredRepoRecord,
  type SessionInventoryHost,
  type SessionMappingInfo
} from './core/session-scope'

const NOW = 1_800_000_000_000
const HOUR = 3600 * 1000
const MAPPING: SessionMappingInfo = {
  hostKey: 'host-key-1',
  hostId: 'runtime:env-1',
  hostLabel: 'remote-server',
  environmentId: 'env-1',
  pathPrefix: '/srv/dev/workspace',
  allowRoots: ['/srv/dev/workspace']
}
const BASE_WORKSPACE = '/srv/dev/workspace/sample-workspace'
const BOT_HOME = '/srv/dev/.orca/bots/bug-investigation'

function remoteInventory(overrides: Partial<SessionInventoryHost> = {}): SessionInventoryHost {
  return {
    hostKey: 'host-key-1',
    hostId: 'runtime:env-1',
    hostLabel: 'remote-server',
    environmentId: 'env-1',
    worktrees: [
      {
        hostKey: 'host-key-1',
        worktreeId: 'folder:bot-home',
        path: BOT_HOME,
        workspaceKind: 'folder-workspace',
        bot: 'bugTriage',
        botHome: true,
        displayName: 'bugTriage',
        lastActivityAt: NOW - 2 * HOUR,
        agents: [
          { orcaSessionId: 'chat-took-over', state: 'done', updatedAt: NOW - 3 * HOUR },
          { orcaSessionId: 'chat-home', state: 'done', updatedAt: NOW - 10 * HOUR }
        ]
      },
      {
        hostKey: 'host-key-1',
        worktreeId: '42c9fd58::/srv/dev/workspace/sample-workspace',
        path: BASE_WORKSPACE,
        workspaceKind: 'git',
        repo: 'sample-workspace',
        displayName: 'sample-workspace',
        bot: 'bugTriage',
        botHome: false,
        lineageParentKey: 'folder:bot-home',
        lastActivityAt: NOW - 5 * HOUR
      },
      {
        hostKey: 'host-key-1',
        worktreeId: '2cf::/srv/dev/workspace/sample-workspace/sample-repo',
        path: `${BASE_WORKSPACE}/sample-repo`,
        workspaceKind: 'git',
        repo: 'sample-repo',
        displayName: 'develop',
        branch: 'refs/heads/develop',
        lastActivityAt: NOW - 6 * HOUR
      }
    ],
    chatsByBot: {
      'bugTriage': [
        { id: 'chat-home', title: 'Home', lastActivityAt: NOW - 10 * HOUR, home: true },
        { id: 'chat-took-over', title: 'Sample workspace session', lastActivityAt: NOW - 3 * HOUR }
      ]
    },
    workItemsByBot: {
      'bugTriage': [
        {
          id: 'work-1',
          workspace: 'sample-workspace',
          sourceTitle: 'Sample workspace session',
          state: 'completed',
          startedAt: NOW - 4 * HOUR
        },
        {
          id: 'work-2',
          workspace: 'something-else',
          sourceTitle: 'Home',
          state: 'completed',
          startedAt: NOW - 20 * HOUR
        }
      ]
    },
    agents: [
      { orcaSessionId: 'chat-took-over', state: 'done', worktreeId: 'folder:bot-home', updatedAt: NOW - 2 * HOUR }
    ],
    ...overrides
  }
}

function localInventory(): SessionInventoryHost {
  return {
    hostKey: 'local',
    hostId: 'local',
    hostLabel: 'Local',
    environmentId: null,
    worktrees: [
      {
        hostKey: 'local',
        worktreeId: 'folder:local-bot',
        path: 'C:/Users/dev/.orca/bots/develop',
        workspaceKind: 'folder-workspace',
        bot: 'devTeam',
        botHome: true,
        displayName: 'devTeam'
      },
      {
        hostKey: 'local',
        worktreeId: 'w-master',
        path: 'C:/Users/dev/orca/workspaces/orca-git-graph-plugin/master',
        workspaceKind: 'git',
        repo: 'orca-git-graph-plugin',
        displayName: 'master',
        bot: 'devTeam',
        botHome: false,
        lineageParentKey: 'folder:local-bot'
      },
      {
        hostKey: 'local',
        worktreeId: 'w-diag',
        path: 'C:/Users/dev/orca/workspaces/orca-git-graph-plugin/git-speed-diag',
        workspaceKind: 'git',
        repo: 'orca-git-graph-plugin',
        displayName: 'git-speed-diag',
        bot: 'devTeam',
        botHome: false,
        lineageParentKey: 'folder:local-bot'
      }
    ],
    chatsByBot: { devTeam: [{ id: 'chat-dev', title: 'Home', lastActivityAt: NOW - HOUR, home: true }] },
    workItemsByBot: {
      devTeam: [
        { workspace: 'master', sourceTitle: 'Home', state: 'working' },
        { workspace: 'git-speed-diag', sourceTitle: 'Home', state: 'completed' }
      ]
    },
    agents: []
  }
}

function record(
  relPath: string,
  options: Partial<DiscoveredRepoRecord> & { canonical?: string } = {}
): DiscoveredRepoRecord {
  const repoPath = `${BASE_WORKSPACE}/${relPath}`
  return {
    hostKey: 'host-key-1',
    hostId: 'runtime:env-1',
    path: repoPath,
    canonicalRepoRoot: options.canonical ?? `/remote/.git/${relPath || 'root'}`,
    commonGitDir: options.canonical ?? `/remote/.git/${relPath || 'root'}`,
    name: relPath.split('/').pop() || 'root',
    isLinkedWorktree: false,
    isSubmodule: false,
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
    lastCommitAt: NOW - 50 * HOUR,
    lastRefCommitAt: NOW - 50 * HOUR,
    lastActivityAt: NOW - 50 * HOUR,
    ...options
  }
}

test('bot home is only an anchor: remote bot chat resolves base workspace scope root', () => {
  assert.equal(isBotHomePath(BOT_HOME), true)
  assert.equal(isBotHomePath(BASE_WORKSPACE), false)
  const choices = buildSessionChoices([remoteInventory()], [], [MAPPING])
  const tookOver = choices.find((choice) => choice.chatTitle === 'Sample workspace session')
  assert.ok(tookOver)
  assert.equal(tookOver.hostKey, 'host-key-1')
  assert.equal(tookOver.botName, 'bugTriage')
  assert.deepEqual(tookOver.baseWorkspaces, [BASE_WORKSPACE])
  assert.deepEqual(tookOver.scopeRoots, [BASE_WORKSPACE])
  assert.equal(tookOver.scopeRoots.includes(BOT_HOME), false, 'bot home never a scope root')
  assert.equal(tookOver.activeWorktrees.includes(BOT_HOME), false)

  const resolved = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'folder:bot-home',
    localWorkspaceRows: [],
    mappings: [MAPPING],
    inventories: [remoteInventory()]
  })
  assert.equal(resolved.source, 'readContext')
  assert.equal(resolved.hostKey, 'host-key-1')
  assert.equal(resolved.botName, 'bugTriage')
  assert.equal(resolved.chatTitle, 'Sample workspace session')
  assert.deepEqual(resolved.scopeRoots, [BASE_WORKSPACE])
  assert.equal(resolved.scopeRoots.includes(BOT_HOME), false)
})

test('explicit session selection overrides local focus and most recent active is used when focus is unknown', () => {
  const inventories = [remoteInventory(), localInventory()]
  const choices = buildSessionChoices(inventories, [], [MAPPING])
  const remoteChoice = choices.find((choice) => choice.hostKey === 'host-key-1' && choice.chatTitle === 'Sample workspace session')
  assert.ok(remoteChoice)
  // Focus is local bot home, but the user explicitly selected the remote session.
  const selected = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'folder:local-bot',
    localWorkspaceRows: [
      {
        id: 'folder:local-bot',
        kind: 'folder',
        path: 'C:/Users/dev/.orca/bots/develop',
        name: 'devTeam',
        hostId: null
      }
    ],
    mappings: [MAPPING],
    inventories,
    selectedKey: remoteChoice.key
  })
  assert.equal(selected.source, 'selected')
  assert.equal(selected.hostKey, 'host-key-1')
  assert.deepEqual(selected.scopeRoots, [BASE_WORKSPACE])
  assert.equal(selected.key, remoteChoice.key)

  // Unknown focused remote bot folder (readContext not reflected locally) defaults
  // to the most recent active session.
  const recent = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'folder:remote-chat-not-visible-locally',
    localWorkspaceRows: [],
    mappings: [MAPPING],
    inventories
  })
  assert.equal(recent.source, 'recent-active')
  assert.equal(recent.hostKey, 'local')
  assert.equal(recent.botName, 'devTeam')
  assert.deepEqual(recent.activeWorktreeIds.sort(), ['w-diag', 'w-master'])
})

test('local bot home resolves bot-owned worktrees and never treats bot home as a repo', () => {
  const resolved = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'folder:local-bot',
    localWorkspaceRows: [
      {
        id: 'folder:local-bot',
        kind: 'folder',
        path: 'C:/Users/dev/.orca/bots/develop',
        name: 'devTeam',
        hostId: null
      }
    ],
    mappings: [MAPPING],
    inventories: [localInventory(), remoteInventory()]
  })
  assert.equal(resolved.hostKey, 'local')
  assert.equal(resolved.botName, 'devTeam')
  assert.deepEqual(resolved.activeWorktreeIds.sort(), ['w-diag', 'w-master'])
  assert.equal(
    resolved.activeWorktrees.some((path) => isBotHomePath(path)),
    false,
    'bot home path excluded from code workspaces'
  )
})

test('focused remote repo path resolves only the focused repo scope root, never its parent cluster', () => {
  const viewLogic = `${BASE_WORKSPACE}/sample-repo`
  const resolved = resolveSession({
    now: NOW,
    focusedWorkspaceId: `different-repo-prefix::${viewLogic}`,
    localWorkspaceRows: [],
    mappings: [MAPPING],
    inventories: [remoteInventory()]
  })
  assert.equal(resolved.hostKey, 'host-key-1')
  assert.equal(resolved.source, 'readContext')
  assert.equal(resolved.baseWorkspaces[0], viewLogic)
  assert.deepEqual(resolved.scopeRoots, [viewLogic], 'focused git workspace scans only its own repo')
  assert.equal(resolved.focusedWorkspaceId, `different-repo-prefix::${viewLogic}`)
  assert.equal(resolved.hint, null)
  const linkedPath = '/srv/dev/orca/workspaces/sample-repo/roi-type-changed'
  const linkedId = `2cf::${linkedPath}`
  const linkedInventory = remoteInventory({
    worktrees: [
      ...remoteInventory().worktrees,
      {
        hostKey: 'host-key-1',
        worktreeId: linkedId,
        path: linkedPath,
        workspaceKind: 'git',
        repo: 'sample-repo',
        displayName: 'roi-type-changed',
        branch: 'refs/heads/dev/roi-type-changed'
      }
    ]
  })
  const outside = resolveSession({
    now: NOW,
    focusedWorkspaceId: linkedId,
    localWorkspaceRows: [],
    mappings: [MAPPING],
    inventories: [linkedInventory]
  })
  assert.equal(outside.hostKey, 'host-key-1', 'known focused remote worktree still resolves its host')
  assert.equal(outside.source, 'readContext')
  assert.deepEqual(outside.baseWorkspaces, [linkedPath])
  assert.deepEqual(outside.scopeRoots, [], 'path outside allowRoots is not helper-scanned')
  assert.equal(outside.hint, null, 'known focused workspace is not hidden behind the unknown-session hint')
  const widenedMapping = {
    ...MAPPING,
    pathPrefix: '/srv/dev',
    allowRoots: [
      '/srv/dev/workspace',
      '/srv/dev/orca/workspaces'
    ]
  }
  const covered = resolveSession({
    now: NOW,
    focusedWorkspaceId: linkedId,
    localWorkspaceRows: [],
    mappings: [widenedMapping],
    inventories: [linkedInventory]
  })
  assert.equal(covered.hostKey, 'host-key-1')
  assert.deepEqual(
    covered.scopeRoots,
    [linkedPath],
    'mapping covering orca/workspaces scans only the focused worktree root'
  )
})

test('extra scope roots are filtered to allowRoots/pathPrefix and bot/machine roots are rejected', () => {
  const choices = buildSessionChoices([remoteInventory()], [
    { hostKey: 'host-key-1', path: '/srv/dev/workspace/sample-workspace' },
    { hostKey: 'host-key-1', path: '/srv/dev/workspace-other' },
    { hostKey: 'host-key-1', path: '/srv/dev/project' },
    { hostKey: 'host-key-1', path: '/' },
    { hostKey: 'host-key-1', path: '/srv/dev/workspace/.orca/bots/x' }
  ], [MAPPING])
  const roots = choices.filter((choice) => choice.kind === 'scope-root')
  assert.deepEqual(roots.map((choice) => choice.scopeRoots[0]), [BASE_WORKSPACE])
  assert.equal(roots[0].key, `root:host-key-1:${BASE_WORKSPACE}`)
})

test('no session mapping returns fallback hint and never guesses a remote all-allowRoots scan', () => {
  const unresolved = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'folder:unknown-remote-bot',
    localWorkspaceRows: [],
    mappings: [MAPPING],
    inventories: []
  })
  assert.equal(unresolved.hostKey, null)
  assert.equal(unresolved.source, 'fallback')
  assert.match(unresolved.hint ?? '', /未识别到会话工作区/)
  assert.deepEqual(unresolved.scopeRoots, [])

  const localFolder = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'folder:local-nonbot',
    localWorkspaceRows: [
      { id: 'folder:local-nonbot', kind: 'folder', path: 'C:/tmp/plain-folder', name: 'plain', hostId: null }
    ],
    mappings: [MAPPING],
    inventories: [remoteInventory()]
  })
  assert.equal(localFolder.hostKey, null)
  assert.equal(localFolder.source, 'fallback')
  assert.equal(localFolder.choices.length > 0, true, 'picker still lists sessions')
})

test('classification keeps dirty/focused repos in main, moves clean recent-only repos to otherRecent and groups linked worktrees', () => {
  const records: DiscoveredRepoRecord[] = [
    // Session repos: recent branch commits even when clean.
    record('ui/ui-manager', { canonical: '/r/.git/modules/ui-manager', total: 0, lastActivityAt: NOW - 45 * HOUR }),
    record('ui/lib_view/main', { canonical: '/r/.git/modules/lib_view/main', total: 0, lastActivityAt: NOW - 30 * HOUR }),
    record('sample-project', {
      canonical: '/r/.git/sample-project',
      total: 6,
      unstaged: 1,
      staged: 2,
      untracked: 3
    }),
    // Linked worktree of the same canonical repo: grouped, main pinned first.
    record('.feature-branch/sample-project', {
      canonical: '/r/.git/sample-project',
      isLinkedWorktree: true,
      total: 0,
      lastActivityAt: NOW - 45 * HOUR
    }),
    record('sample-repo', {
      canonical: '/r/.git/sample-repo',
      total: 993,
      untracked: 993,
      branch: 'develop'
    }),
    // Old dirty repo -> collapsed other group.
    record('sample-logs', {
      canonical: '/r/.git/sample-logs',
      total: 26,
      lastActivityAt: NOW - 1000 * HOUR,
      lastCommitAt: NOW - 1000 * HOUR,
      lastRefCommitAt: NOW - 1000 * HOUR
    }),
    // Clean old repo -> excluded entirely.
    record('unrelated-clean', {
      canonical: '/r/.git/unrelated-clean',
      total: 0,
      lastActivityAt: NOW - 1000 * HOUR,
      lastCommitAt: NOW - 1000 * HOUR,
      lastRefCommitAt: NOW - 1000 * HOUR
    })
  ]
  const classification = classifyDiscoveredRepos(records, {
    now: NOW,
    windowMs: 168 * HOUR,
    maxRepos: 50,
    focusedPaths: [],
    activePaths: []
  })
  const mainNames = classification.main.map((group) => group.name)
  assert.deepEqual(
    mainNames.slice().sort(),
    ['sample-project', 'sample-repo']
  )
  assert.equal(mainNames.includes('sample-logs'), false)
  assert.equal(mainNames.includes('unrelated-clean'), false)
  assert.equal(mainNames.includes('ui-manager'), false, 'clean recent-only repo is not in main')
  assert.equal(mainNames.includes('main'), false, 'clean recent-only repo is not in main')
  assert.deepEqual(
    classification.otherRecent.map((group) => group.name).sort(),
    ['main', 'ui-manager'],
    'clean recent-only repos are collapsed separately (not counted in main)'
  )
  assert.deepEqual(classification.otherDirty.map((group) => group.name), ['sample-logs'])
  const projectGroup = classification.main.find((group) => group.name === 'sample-project')
  assert.ok(projectGroup)
  assert.equal(projectGroup.worktrees.length, 2)
  assert.equal(projectGroup.worktrees[0].isLinkedWorktree, false, 'main worktree pinned first')
  assert.equal(projectGroup.worktrees[1].isLinkedWorktree, true)
  assert.equal(projectGroup.key, 'host-key-1::/r/.git/sample-project')
  assert.equal(projectGroup.totalChanges, 6)
  const viewLogic = classification.main.find((group) => group.name === 'sample-repo')
  assert.ok(viewLogic)
  assert.equal(viewLogic.totalChanges, 993)
  assert.equal(viewLogic.relevance, 'session')

  const focused = classifyDiscoveredRepos(records, {
    now: NOW,
    windowMs: 168 * HOUR,
    maxRepos: 2,
    focusedPaths: [`${BASE_WORKSPACE}/sample-logs`],
    activePaths: []
  })
  assert.equal(focused.truncated, true)
  assert.equal(focused.main[0].name, 'sample-logs')
  assert.equal(focused.main[0].relevance, 'focused')
  assert.equal(focused.main.length, 2)
  assert.equal(focused.otherDirty.length, 0)
})

test('focused clean workspace stays in main alone while clean recent siblings stay out of main', () => {
  const viewLogicPath = `${BASE_WORKSPACE}/sample-repo`
  const records: DiscoveredRepoRecord[] = [
    record('sample-repo', {
      canonical: '/r/.git/sample-repo',
      path: viewLogicPath,
      total: 0,
      lastActivityAt: NOW - 200 * HOUR
    }),
    record('ui/lib_view/main', {
      canonical: '/r/.git/modules/lib_view/main',
      total: 0,
      lastActivityAt: NOW - 30 * HOUR
    }),
    record('ui/ui-manager', {
      canonical: '/r/.git/modules/ui-manager',
      total: 0,
      lastActivityAt: NOW - 45 * HOUR
    })
  ]
  const classification = classifyDiscoveredRepos(records, {
    now: NOW,
    windowMs: 168 * HOUR,
    maxRepos: 50,
    focusedPaths: [viewLogicPath],
    activePaths: []
  })
  assert.deepEqual(classification.main.map((group) => group.name), ['sample-repo'])
  assert.equal(classification.main[0].relevance, 'focused')
  assert.equal(classification.main[0].totalChanges, 0)
  assert.deepEqual(
    classification.otherRecent.map((group) => group.name).sort(),
    ['main', 'ui-manager']
  )
  assert.equal(classification.otherDirty.length, 0)
})

test('nested repositories inside a focused workspace are kept in the main scope', () => {
  const viewLogicPath = `${BASE_WORKSPACE}/sample-repo`
  const nestedPath = `${viewLogicPath}/sample-sdk`
  const records: DiscoveredRepoRecord[] = [
    record('sample-repo', {
      canonical: '/r/.git/sample-repo',
      path: viewLogicPath,
      total: 993,
      untracked: 993
    }),
    record('sample-repo/sample-sdk', {
      canonical: '/r/.git/modules/sample-sdk',
      path: nestedPath,
      name: 'sample-sdk',
      isSubmodule: true,
      branch: 'head',
      detached: true,
      total: 0,
      lastActivityAt: NOW - 1000 * HOUR,
      lastCommitAt: NOW - 1000 * HOUR,
      lastRefCommitAt: NOW - 1000 * HOUR
    }),
    record('ui/ui-manager', {
      canonical: '/r/.git/modules/ui-manager',
      total: 0,
      lastActivityAt: NOW - 30 * HOUR
    })
  ]
  const classification = classifyDiscoveredRepos(records, {
    now: NOW,
    windowMs: 168 * HOUR,
    maxRepos: 50,
    focusedPaths: [viewLogicPath],
    activePaths: []
  })
  const mainNames = classification.main.map((group) => group.name)
  assert.equal(mainNames.includes('sample-repo'), true)
  assert.equal(mainNames.includes('sample-sdk'), true, 'nested repo included in main scope')
  const nested = classification.main.find((group) => group.name === 'sample-sdk')
  assert.equal(nested?.relevance, 'nested')
  assert.equal(classification.main[0].name, 'sample-repo')
  assert.equal(mainNames.includes('ui-manager'), false, 'sibling clean recent repo stays out of main')
  assert.deepEqual(classification.otherRecent.map((group) => group.name), ['ui-manager'])

  // A scope root (base workspace) that is not itself a discovered repo must not mark all siblings nested.
  const botScope = classifyDiscoveredRepos(records, {
    now: NOW,
    windowMs: 168 * HOUR,
    maxRepos: 50,
    focusedPaths: [],
    activePaths: [BASE_WORKSPACE]
  })
  assert.equal(
    botScope.main.some((group) => group.name === 'sample-sdk'),
    false,
    'clean old nested repo is not pulled in by a non-repo scope root'
  )
})

test('session scope settings parse defaults, numeric clamps and extra roots', () => {
  const defaults = parseSessionScopeSettings({})
  assert.equal(defaults.windowHours, DEFAULT_SESSION_WINDOW_HOURS)
  assert.equal(defaults.maxRepos, DEFAULT_SESSION_MAX_REPOS)
  assert.deepEqual(defaults.extraRoots, [])
  assert.deepEqual(defaults.errors, [])

  const parsed = parseSessionScopeSettings({
    'sessionScope.windowHours': '72',
    'sessionScope.maxRepos': 500,
    'sessionScope.extraRoots': JSON.stringify([
      '/srv/dev/workspace/sample-workspace',
      { hostKey: 'host-key-1', path: '/srv/dev/workspace/other' },
      '/home/user/x'
    ])
  })
  assert.equal(parsed.windowHours, 72)
  assert.equal(parsed.maxRepos, 200)
  assert.equal(parsed.extraRoots.length, 2)
  assert.equal(parsed.errors.length, 1)
  const bad = parseSessionScopeSettings({
    'sessionScope.windowHours': 'abc',
    'sessionScope.extraRoots': 'not-json'
  })
  assert.equal(bad.windowHours, DEFAULT_SESSION_WINDOW_HOURS)
  assert.equal(bad.errors.length, 2)
})

const GROUP_NAME = 'Sample Build Group'
const GROUP_HOME = '/srv/dev/.orca/bots/group-bot'
const GROUP_HOME_ID = 'folder:group-home'
const GROUP_MAPPING: SessionMappingInfo = {
  ...MAPPING,
  hostLabel: 'remote-server',
  pathPrefix: '/srv/dev',
  allowRoots: ['/srv/dev/workspace', '/srv/dev/orca/workspaces']
}
const GROUP_APP_MASTER = `${BASE_WORKSPACE}/sample-app`
const GROUP_APP_T5 = '/srv/dev/orca/workspaces/sample-app/t5-release/sample-app'
const GROUP_APP_T7 = '/srv/dev/orca/workspaces/sample-app/t7-test/sample-app'
const GROUP_BOARD_T5 = '/srv/dev/orca/workspaces/sample-app/t5-release/sample-board'
const GROUP_OWNED_OLD = '/srv/dev/orca/workspaces/sample-owned/old'
const GROUP_HELPER_T1 = '/srv/dev/orca/workspaces/sample-helper/t1-upgrade'
const GROUP_OLD_PATH = '/srv/dev/orca/workspaces/sample-old/old'

function groupInventory(options: {
  active?: boolean
  withCodeWorktrees?: boolean
  withMembers?: boolean
} = {}): SessionInventoryHost {
  const active = options.active !== false
  const withCodeWorktrees = options.withCodeWorktrees !== false
  const withMembers = options.withMembers !== false
  const worktrees: SessionInventoryHost['worktrees'] = [
    {
      hostKey: 'host-key-1',
      worktreeId: GROUP_HOME_ID,
      path: GROUP_HOME,
      workspaceKind: 'folder-workspace',
      repo: 'Bots',
      displayName: GROUP_NAME,
      lastActivityAt: active ? NOW - 2 * 60 * 1000 : NOW - 100 * HOUR,
      lastOutputAt: active ? NOW - 60 * 1000 : NOW - 100 * HOUR,
      hasAttachedPty: active,
      liveTerminalCount: active ? 1 : 0,
      status: active ? 'active' : 'inactive'
    }
  ]
  if (withMembers) {
    worktrees.push(
      {
        hostKey: 'host-key-1',
        worktreeId: 'folder:builder-a-home',
        path: '/srv/dev/.orca/bots/bot-a',
        workspaceKind: 'folder-workspace',
        bot: 'builder-a',
        botHome: true,
        displayName: 'builder-a',
        lastActivityAt: NOW - 3 * HOUR
      },
      {
        hostKey: 'host-key-1',
        worktreeId: 'folder:builder-b-home',
        path: '/srv/dev/.orca/bots/bot-b',
        workspaceKind: 'folder-workspace',
        bot: 'builder-b',
        botHome: true,
        displayName: 'builder-b',
        lastActivityAt: NOW - 3 * HOUR
      },
      {
        hostKey: 'host-key-1',
        worktreeId: 'folder:reviewer-home',
        path: '/srv/dev/.orca/bots/bot-c',
        workspaceKind: 'folder-workspace',
        bot: 'reviewer',
        botHome: true,
        displayName: 'reviewer',
        lastActivityAt: NOW - 3 * HOUR
      }
    )
  }
  if (withCodeWorktrees) {
    worktrees.push(
      {
        hostKey: 'host-key-1',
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
        hostKey: 'host-key-1',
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
        hostKey: 'host-key-1',
        worktreeId: 'row-app-t7',
        path: GROUP_APP_T7,
        workspaceKind: 'git',
        repo: 'sample-app',
        displayName: 't7-test',
        branch: 'refs/heads/test',
        bot: 'builder-b',
        lineageParentKey: 'folder:builder-b-home',
        lastActivityAt: active ? NOW - 30 * 60 * 1000 : NOW - 20 * HOUR,
        status: active ? 'working' : 'inactive'
      },
      {
        hostKey: 'host-key-1',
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
        hostKey: 'host-key-1',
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
        hostKey: 'host-key-1',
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
        hostKey: 'host-key-1',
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
  return {
    hostKey: 'host-key-1',
    hostId: 'runtime:env-1',
    hostLabel: 'remote-server',
    environmentId: 'env-1',
    worktrees,
    chatsByBot: withMembers
      ? {
          'builder-a': [
            {
              id: 'bot-group-member-a',
              title: GROUP_NAME,
              lastActivityAt: active ? NOW - 2 * 60 * 1000 : NOW - 100 * HOUR,
              lastTurnState: active ? 'open' : 'settled'
            },
            { id: 'chat-home-a', title: 'Home', lastActivityAt: NOW - 4 * HOUR, home: true }
          ],
          'builder-b': [
            {
              id: 'bot-group-member-b',
              title: GROUP_NAME,
              lastActivityAt: active ? NOW - 3 * 60 * 1000 : NOW - 100 * HOUR,
              lastTurnState: active ? 'settled' : 'settled'
            },
            { id: 'chat-home-b', title: 'Home', lastActivityAt: NOW - 5 * HOUR, home: true }
          ],
          reviewer: [
            {
              id: 'bot-group-member-c',
              title: GROUP_NAME,
              lastActivityAt: active ? NOW - 1 * HOUR : NOW - 100 * HOUR,
              lastTurnState: 'settled'
            },
            { id: 'chat-home-c', title: 'Home', lastActivityAt: NOW - 6 * HOUR, home: true }
          ]
        }
      : {},
    workItemsByBot: withMembers && withCodeWorktrees
      ? {
          'builder-a': [
            {
              id: 'work-t5',
              workspace: 'sample-app (t5-release)',
              sourceTitle: GROUP_NAME,
              state: 'completed',
              startedAt: active ? NOW - 2 * HOUR : NOW - 100 * HOUR
            },
            {
              id: 'work-t1',
              workspace: 'sample-helper (t1-upgrade)',
              sourceTitle: GROUP_NAME,
              state: 'completed',
              startedAt: active ? NOW - 2 * HOUR : NOW - 100 * HOUR
            },
            {
              id: 'work-other',
              workspace: 'sample-old (old-branch)',
              sourceTitle: 'Unrelated chat',
              state: 'completed',
              startedAt: NOW - 150 * HOUR
            }
          ],
          'builder-b': [
            {
              id: 'work-t7',
              workspace: 'sample-app (t7-test)',
              sourceTitle: GROUP_NAME,
              state: active ? 'working' : 'completed',
              startedAt: active ? NOW - 30 * 60 * 1000 : NOW - 100 * HOUR
            }
          ]
        }
      : {},
    agents: withMembers
      ? [
          {
            orcaSessionId: 'bot-group-member-a',
            state: active ? 'working' : 'done',
            worktreeId: 'folder:builder-a-home',
            workspace: 'builder-a',
            title: GROUP_NAME,
            updatedAt: active ? NOW - 60 * 1000 : NOW - 100 * HOUR
          }
        ]
      : []
  }
}

test('bot group chat becomes one clear group scope choice using member worktrees/work items, excluding bot/group homes and stale member rows', () => {
  const choices = buildSessionChoices([groupInventory()], [], [GROUP_MAPPING], { now: NOW })
  const groups = choices.filter((choice) => choice.kind === 'group-chat')
  assert.equal(groups.length, 1)
  const group = groups[0]
  assert.equal(group.label, `remote-server · 群聊 · ${GROUP_NAME}`)
  assert.equal(group.groupName, GROUP_NAME)
  assert.deepEqual(group.groupMembers, ['builder-a', 'builder-b', 'reviewer'])
  assert.equal(group.groupHomePath, GROUP_HOME)
  assert.equal(group.groupHomeWorktreeId, GROUP_HOME_ID)
  assert.equal(group.groupActive, true)
  assert.equal(group.running, true)
  const paths = group.activeWorktrees.slice().sort()
  assert.deepEqual(
    paths,
    [GROUP_APP_MASTER, GROUP_APP_T5, GROUP_APP_T7, GROUP_BOARD_T5, GROUP_HELPER_T1, GROUP_OWNED_OLD].sort(),
    'only member worktrees, group work-item rows, task-folder sibling repos and group-owned worktrees are in scope'
  )
  assert.equal(paths.includes(GROUP_HOME), false, 'group home is never a repo/scope root')
  assert.equal(paths.some((path) => isBotHomePath(path)), false, 'bot homes never scope roots')
  assert.equal(paths.includes(GROUP_OLD_PATH), false, 'stale member worktree outside group tasks is excluded')
  assert.equal(paths.includes(GROUP_BOARD_T5), true, 'sibling repo in a group member task folder is included even with no bot/activity')
  assert.equal(paths.includes(GROUP_OWNED_OLD), true, 'old worktree created by a group chat is included regardless of age')
  assert.equal(
    choices.some((choice) => choice.kind === 'bot-chat' && choice.chatTitle === GROUP_NAME),
    false,
    'group member chats are not duplicated as individual bot choices'
  )
  assert.ok(choices.some((choice) => choice.kind === 'bot-chat' && choice.botName === 'builder-a' && choice.chatTitle === null), 'member regular home chat remains available')
})

test('focused group home id resolves to the group choice, not the anchor or an unrelated local repo', () => {
  const resolved = resolveSession({
    now: NOW,
    focusedWorkspaceId: GROUP_HOME_ID,
    localWorkspaceRows: [],
    mappings: [GROUP_MAPPING],
    inventories: [groupInventory()]
  })
  assert.equal(resolved.source, 'readContext')
  assert.equal(resolved.hostKey, 'host-key-1')
  assert.equal(resolved.hostLabel, 'remote-server')
  assert.equal(resolved.groupName, GROUP_NAME)
  assert.equal(resolved.key, `group:host-key-1:${encodeURIComponent(GROUP_NAME)}`)
  assert.deepEqual(resolved.groupMembers, ['builder-a', 'builder-b', 'reviewer'])
  assert.equal(resolved.scopeRoots.includes(GROUP_HOME), false)
  assert.equal(resolved.activeWorktrees.slice().sort().includes(GROUP_APP_T7), true)
  assert.equal(resolved.activeWorktrees.includes(GROUP_BOARD_T5), true)
  assert.equal(resolved.activeWorktrees.includes(GROUP_OLD_PATH), false)
  assert.equal(resolved.hint, null)
})

test('active group chat overrides a stale unrelated focused local repo, but a newer focused local repo wins', () => {
  const staleLocal = {
    id: 'w-desk',
    kind: 'worktree',
    path: 'D:/code/tools/sample-local-repo',
    name: 'sample-local-repo',
    hostId: null,
    lastActivityAt: NOW - 4 * HOUR
  }
  const overridden = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'w-desk',
    localWorkspaceRows: [staleLocal],
    mappings: [GROUP_MAPPING],
    inventories: [groupInventory()]
  })
  assert.equal(overridden.groupName, GROUP_NAME)
  assert.equal(overridden.hostKey, 'host-key-1')
  assert.equal(overridden.source, 'recent-active')
  assert.equal(overridden.baseWorkspaces.includes('D:/code/tools/sample-local-repo'), false)
  assert.deepEqual(
    overridden.scopeRoots.slice().sort(),
    [GROUP_APP_MASTER, GROUP_APP_T5, GROUP_APP_T7, GROUP_BOARD_T5, GROUP_HELPER_T1, GROUP_OWNED_OLD].sort()
  )

  const freshLocal = { ...staleLocal, lastActivityAt: NOW }
  const focused = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'w-desk',
    localWorkspaceRows: [freshLocal],
    mappings: [GROUP_MAPPING],
    inventories: [groupInventory()]
  })
  assert.equal(focused.groupName, undefined)
  assert.equal(focused.hostKey, 'local')
  assert.deepEqual(focused.baseWorkspaces, ['D:/code/tools/sample-local-repo'])

  const selected = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'w-desk',
    selectedKey: `group:host-key-1:${encodeURIComponent(GROUP_NAME)}`,
    localWorkspaceRows: [freshLocal],
    mappings: [GROUP_MAPPING],
    inventories: [groupInventory()]
  })
  assert.equal(selected.source, 'selected')
  assert.equal(selected.groupName, GROUP_NAME)
  assert.equal(selected.baseWorkspaces.includes('D:/code/tools/sample-local-repo'), false)
})

test('stale/unknown focus prefers the active group; ambiguous member-only group yields an explicit empty group scope', () => {
  const stale = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'folder:stale-group-home',
    localWorkspaceRows: [],
    mappings: [GROUP_MAPPING],
    inventories: [groupInventory()]
  })
  assert.equal(stale.groupName, GROUP_NAME)
  assert.equal(stale.source, 'recent-active')

  const noWorktrees = groupInventory({ withCodeWorktrees: false })
  const choices = buildSessionChoices([noWorktrees], [], [GROUP_MAPPING], { now: NOW })
  const group = choices.find((choice) => choice.kind === 'group-chat')
  assert.ok(group)
  assert.deepEqual(group.activeWorktrees, [])
  assert.deepEqual(group.groupMembers, ['builder-a', 'builder-b', 'reviewer'])
  assert.equal(group.groupActive, true)
  const resolved = resolveSession({
    now: NOW,
    focusedWorkspaceId: GROUP_HOME_ID,
    localWorkspaceRows: [{ id: 'w-desk', kind: 'worktree', path: 'D:/code/tools/sample-local-repo', lastActivityAt: NOW - HOUR }],
    mappings: [GROUP_MAPPING],
    inventories: [noWorktrees]
  })
  assert.equal(resolved.groupName, GROUP_NAME)
  assert.deepEqual(resolved.scopeRoots, [])
  assert.equal(resolved.activeWorktrees.includes('D:/code/tools/sample-local-repo'), false)
})

test('inactive group with old activity preserves a focused local workspace unless explicitly selected', () => {
  const inactive = groupInventory({ active: false })
  const local = {
    id: 'w-desk',
    kind: 'worktree',
    path: 'D:/code/tools/sample-local-repo',
    lastActivityAt: NOW - HOUR
  }
  const focused = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'w-desk',
    localWorkspaceRows: [local],
    mappings: [GROUP_MAPPING],
    inventories: [inactive]
  })
  assert.equal(focused.groupName, undefined)
  assert.equal(focused.hostKey, 'local')
  assert.deepEqual(focused.baseWorkspaces, ['D:/code/tools/sample-local-repo'])
  const selected = resolveSession({
    now: NOW,
    focusedWorkspaceId: 'w-desk',
    selectedKey: `group:host-key-1:${encodeURIComponent(GROUP_NAME)}`,
    localWorkspaceRows: [local],
    mappings: [GROUP_MAPPING],
    inventories: [inactive]
  })
  assert.equal(selected.groupName, GROUP_NAME)
  assert.deepEqual(selected.scopeRoots.slice().sort(), [
    GROUP_APP_MASTER,
    GROUP_APP_T5,
    GROUP_APP_T7,
    GROUP_BOARD_T5,
    GROUP_HELPER_T1,
    GROUP_OWNED_OLD
  ].sort())
})
