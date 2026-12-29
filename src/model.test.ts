import { assert, test } from 'orca/testing'
import {
  collectRefs,
  commitTypePrefix,
  compareGraphRefs,
  filterWorkspacesForScope,
  emojify,
  formatShortHash,
  groupWorkspaces,
  parseAheadBehind,
  parseBranchRefs,
  parseNameStatusZ,
  parsePorcelainStatus,
  parseRemotes,
  parseStashList,
  repoKeyOf,
  shortBranch,
  sortGraphRefs,
  splitChanges,
  statusBadge,
  type GraphRef,
  type ProjectRow,
  type WorkspaceRow
} from './model'
import { computeGraphLayout, GRAPH_COLORS, type LayoutCommit } from './graph-layout'

test('groups worktrees by repo and pins the main worktree first', () => {
  const repos = groupWorkspaces(
    [
      {
        id: 'w1',
        kind: 'worktree',
        name: 'develop',
        projectId: 'p1',
        path: 'D:/code/samplesdk',
        branch: 'refs/heads/develop',
        hostId: 'local'
      },
      {
        id: 'w2',
        kind: 'worktree',
        name: 'seg-fault',
        projectId: 'p1',
        path: 'C:/Users/dev/orca/workspaces/samplesdk/seg-fault',
        branch: 'refs/heads/dev/seg-fault',
        hostId: 'local'
      },
      {
        id: 'f1',
        kind: 'folder',
        name: 'notes',
        projectId: 'p2',
        path: 'C:/notes',
        branch: null,
        hostId: 'local'
      }
    ],
    [
      { id: 'p1', name: 'samplesdk', kind: 'git', hostId: 'local', path: 'D:/code/samplesdk' },
      { id: 'p2', name: 'notes', kind: 'folder', hostId: 'local', path: 'C:/notes' }
    ],
    'w2'
  )
  assert.equal(repos.length, 1)
  assert.equal(repos[0].key, repoKeyOf('local', 'p1'))
  assert.equal(repos[0].main?.id, 'w1')
  assert.equal(repos[0].worktrees[0].isMain, true)
  assert.equal(repos[0].worktrees[0].branch, 'develop')
  assert.equal(repos[0].worktrees.find((w) => w.id === 'w2')?.isActive, true)
  assert.equal(repos[0].worktrees.length, 2)
  assert.equal(shortBranch('refs/heads/feature/x'), 'feature/x')
  assert.equal(shortBranch(null), null)
})

test('computes swimlanes for a linear history with VSCode geometry', () => {
  const commits: LayoutCommit[] = [
    { hash: 'c', parents: ['b'], refs: [{ id: 'main' }], isHead: true },
    { hash: 'b', parents: ['a'], refs: [], isHead: false },
    { hash: 'a', parents: [], refs: [], isHead: false }
  ]
  const layout = computeGraphLayout(commits, new Map([['main', '#0085d9']]))
  assert.equal(layout.length, 3)
  assert.equal(layout[0].kind, 'HEAD')
  assert.equal(layout[0].outputSwimlanes[0].color, '#0085d9')
  assert.equal(layout[1].inputSwimlanes.find((node) => node.id === 'b')?.color, '#0085d9')
  assert.equal(layout[1].outputSwimlanes[0].id, 'a')
  assert.equal(layout[2].inputSwimlanes[0].id, 'a')
  // Root commit without parents closes its lane.
  assert.deepEqual(layout[2].outputSwimlanes, [])
})

test('keeps a second lane for a merge parent', () => {
  const commits: LayoutCommit[] = [
    { hash: 'm', parents: ['a', 'b'], refs: [{ id: 'main' }], isHead: true },
    { hash: 'a', parents: ['root'], refs: [], isHead: false },
    { hash: 'b', parents: ['root'], refs: [], isHead: false },
    { hash: 'root', parents: [], refs: [], isHead: false }
  ]
  const layout = computeGraphLayout(commits, new Map([['main', '#0085d9']]))
  assert.deepEqual(
    layout[0].outputSwimlanes.map((node) => node.id),
    ['a', 'b']
  )
  assert.deepEqual(
    layout[1].outputSwimlanes.map((node) => node.id),
    ['root', 'b']
  )
  // Two lanes both point at root; they converge on the root row.
  assert.deepEqual(
    layout[2].outputSwimlanes.map((node) => node.id),
    ['root', 'root']
  )
  assert.deepEqual(layout[3].outputSwimlanes, [])
})

test('handles octopus merges with three parents and distinct lane colors', () => {
  const commits: LayoutCommit[] = [
    { hash: 'oct', parents: ['a', 'b', 'c'], refs: [{ id: 'main' }], isHead: true },
    { hash: 'a', parents: ['root'], refs: [], isHead: false },
    { hash: 'b', parents: ['root'], refs: [], isHead: false },
    { hash: 'c', parents: ['root'], refs: [], isHead: false },
    { hash: 'root', parents: [], refs: [], isHead: false }
  ]
  const layout = computeGraphLayout(commits, new Map([['main', '#0085d9']]))
  assert.deepEqual(
    layout[0].outputSwimlanes.map((node) => node.id),
    ['a', 'b', 'c']
  )
  const colors = layout[0].outputSwimlanes.map((node) => node.color)
  assert.equal(colors[0], '#0085d9')
  assert.equal(new Set(colors).size, 3)
  assert.deepEqual(
    layout[1].outputSwimlanes.map((node) => node.id),
    ['root', 'b', 'c']
  )
  assert.deepEqual(
    layout[2].outputSwimlanes.map((node) => node.id),
    ['root', 'root', 'c']
  )
  assert.deepEqual(
    layout[3].outputSwimlanes.map((node) => node.id),
    ['root', 'root', 'root']
  )
  assert.deepEqual(layout[4].outputSwimlanes, [])
})

test('duplicate hashes, duplicate parents and duplicate refs are handled deterministically', () => {
  const duplicateParents: LayoutCommit[] = [
    { hash: 'm', parents: ['a', 'a', 'b'], refs: [{ id: 'main' }, { id: 'main' }], isHead: true },
    { hash: 'a', parents: [], refs: [], isHead: false },
    { hash: 'b', parents: [], refs: [], isHead: false }
  ]
  const layout = computeGraphLayout(
    duplicateParents,
    new Map([
      ['main', '#0085d9'],
      ['main ', '#d9008f']
    ])
  )
  assert.deepEqual(
    layout[0].outputSwimlanes.map((node) => node.id),
    ['a', 'b']
  )
  assert.equal(layout[0].outputSwimlanes[0].color, '#0085d9')

  // A duplicated commit row does not throw and keeps one result per input row.
  const duplicated: LayoutCommit[] = [
    { hash: 'b', parents: ['a'], refs: [], isHead: true },
    { hash: 'b', parents: ['a'], refs: [], isHead: true },
    { hash: 'a', parents: [], refs: [], isHead: false }
  ]
  const dupLayout = computeGraphLayout(duplicated, new Map())
  assert.equal(dupLayout.length, 3)
  assert.equal(dupLayout[0].kind, 'HEAD')
  assert.equal(dupLayout[1].kind, 'HEAD')
  for (const item of dupLayout) {
    for (const node of item.outputSwimlanes) {
      assert.equal(typeof node.id, 'string')
      assert.ok(GRAPH_COLORS.concat(['#0085d9']).includes(node.color) || /^#/.test(node.color))
    }
  }
})

test('cycles the palette when more lanes than palette colors open', () => {
  const parents = Array.from({ length: GRAPH_COLORS.length + 2 }, (_, i) => `p${i}`)
  const commits: LayoutCommit[] = parents.map((id) => ({
    hash: id,
    parents: [],
    refs: [],
    isHead: false
  }))
  commits.unshift({ hash: 'head', parents, refs: [], isHead: true })
  const layout = computeGraphLayout(commits, new Map())
  const colors = layout[0].outputSwimlanes.map((node) => node.color)
  assert.equal(colors[0], GRAPH_COLORS[0])
  assert.equal(colors[GRAPH_COLORS.length], GRAPH_COLORS[0])
})

test('collects local, remote, annotated tag and stash refs and sorts them', () => {
  const commits = {
    hash: 'a'.repeat(40),
    branch: 'b'.repeat(40),
    tagObj: 'c'.repeat(40),
    stash: 'd'.repeat(40),
    remote: 'e'.repeat(40)
  }
  const raw = [
    `${commits.hash} refs/heads/main`,
    `${commits.hash} refs/heads/feature`,
    `${commits.remote} refs/remotes/origin/main`,
    `${commits.remote} refs/remotes/origin/HEAD`,
    `${commits.tagObj} refs/tags/v1 ${commits.hash} commit`,
    `${commits.stash} refs/stash`
  ].join('\n')
  const map = collectRefs(raw, (name) => `color:${name}`)
  const headRefs = map.get(commits.hash) ?? []
  assert.deepEqual(
    headRefs.map((ref) => ref.name),
    ['main', 'feature', 'v1']
  )
  assert.equal(headRefs[2].type, 'tag')
  assert.equal(headRefs[2].color, 'color:v1')
  assert.equal(map.get(commits.remote)?.length, 1)
  assert.equal(map.get(commits.remote)?.[0].name, 'origin/main')
  assert.equal(map.get(commits.stash)?.[0].type, 'stash')

  const full: GraphRef[] = [
    { name: 'v1', type: 'tag', color: '#1' },
    { name: 'origin/main', type: 'remote', color: '#2' },
    { name: 'stash@{0}', type: 'stash', color: '#3' },
    { name: 'main', type: 'branch', color: '#4' },
    { name: 'HEAD', type: 'head', color: '#5' },
    { name: 'alpha', type: 'branch', color: '#6' }
  ]
  assert.deepEqual(
    sortGraphRefs(full).map((ref) => ref.name),
    ['HEAD', 'alpha', 'main', 'origin/main', 'v1', 'stash@{0}']
  )
  assert.equal(compareGraphRefs(full[3], full[4]) > 0, true)
})

test('parses porcelain status including renames, spaces and partially staged files', () => {
  const raw =
    ' M src/a.ts\0' +
    '?? new file.txt\0' +
    'R  new.txt\0old.txt\0' +
    'MM both.txt\0' +
    'A  staged-new.txt\0' +
    ' D deleted.txt\0'
  const items = parsePorcelainStatus(raw)
  assert.equal(items.length, 6)
  assert.equal(items[0].path, 'src/a.ts')
  assert.equal(items[0].index, ' ')
  assert.equal(items[0].worktree, 'M')
  assert.equal(items[1].path, 'new file.txt')
  assert.equal(items[1].index, '?')
  assert.equal(items[2].path, 'new.txt')
  assert.equal(items[2].origPath, 'old.txt')
  assert.equal(items[2].index, 'R')
  assert.equal(items[3].path, 'both.txt')
  assert.equal(items[3].index, 'M')
  assert.equal(items[3].worktree, 'M')
  assert.equal(items[4].path, 'staged-new.txt')
  assert.equal(items[5].path, 'deleted.txt')
  assert.equal(items[5].worktree, 'D')

  const split = splitChanges(items)
  assert.equal(split.staged.length, 3)
  assert.equal(split.unstaged.length, 4)
  assert.ok(split.unstaged.some((item) => item.path === 'both.txt'))
  assert.ok(split.staged.some((item) => item.path === 'both.txt'))
  assert.ok(split.unstaged.some((item) => item.path === 'new file.txt'))

  assert.deepEqual(statusBadge(items[1], false), { code: 'U', label: 'Untracked' })
  assert.deepEqual(statusBadge(items[0], false), { code: 'M', label: 'Modified' })
  assert.deepEqual(statusBadge(items[2], true), { code: 'R', label: 'Renamed' })
  assert.deepEqual(statusBadge(items[4], true), { code: 'A', label: 'Added' })
  assert.deepEqual(statusBadge(items[5], false), { code: 'D', label: 'Deleted' })
})

test('parses ahead/behind, name-status, remotes, stashes and branch refs', () => {
  assert.deepEqual(parseAheadBehind('3\t2\n'), { ahead: 3, behind: 2 })
  assert.deepEqual(parseAheadBehind(''), { ahead: 0, behind: 0 })
  assert.deepEqual(parseAheadBehind('garbage'), { ahead: 0, behind: 0 })

  const files = parseNameStatusZ('M\0src/a.ts\0R100\0old name.ts\0new name.ts\0A\0added.txt\0D\0gone.txt\0')
  assert.deepEqual(
    files.map((file) => [file.status, file.path, file.oldPath ?? null]),
    [
      ['M', 'src/a.ts', null],
      ['R', 'new name.ts', 'old name.ts'],
      ['A', 'added.txt', null],
      ['D', 'gone.txt', null]
    ]
  )

  const remotes = parseRemotes(
    [
      'origin\thttps://github.com/a/b.git (fetch)',
      'origin\thttps://github.com/a/b.git (push)',
      'upstream\tgit@github.com:c/d.git (fetch)',
      'upstream\tgit@github.com:e/f.git (push)'
    ].join('\n')
  )
  assert.equal(remotes.length, 2)
  assert.equal(remotes[0].name, 'origin')
  assert.equal(remotes[1].pushUrl, 'git@github.com:e/f.git')

  const stashes = parseStashList(
    `1111111111111111111111111111111111111111\0stash@{0}\0On main: wip\0` +
      `1800000000\n` +
      `2222222222222222222222222222222222222222\0stash@{1}\0old stash\0`
  )
  assert.equal(stashes.length, 2)
  assert.equal(stashes[0].name, 'stash@{0}')
  assert.equal(stashes[0].subject, 'On main: wip')
  assert.equal(stashes[0].date, 1800000000000)
  assert.equal(stashes[1].date, null)

  const branches = parseBranchRefs(
    'refs/heads/main\nrefs/heads/feature/x\nrefs/remotes/origin/main\nrefs/remotes/origin/HEAD\nrefs/tags/v1.0\n',
    'main'
  )
  assert.deepEqual(
    branches.map((b) => `${b.type}:${b.name}${b.current ? '*' : ''}`),
    ['local:feature/x', 'local:main*', 'remote:origin/main', 'tag:v1.0']
  )
})

test('emojify and commit type prefixes match the Git Graph baseline', () => {
  assert.equal(emojify(':rocket: feat: :bug: fix'), '🚀 feat: 🐛 fix')
  assert.equal(emojify(':not_a_real_code: keep'), ':not_a_real_code: keep')
  assert.equal(emojify('plain text'), 'plain text')
  assert.equal(commitTypePrefix({ parents: ['a', 'b'], subject: 'merge: x' }), '🔀 ')
  assert.equal(commitTypePrefix({ parents: ['a', 'b'], subject: '🔀 merge: x' }), '')
  assert.equal(commitTypePrefix({ parents: ['a'], subject: 'revert: x' }), '⏪ ')
  assert.equal(commitTypePrefix({ parents: ['a'], subject: 'Revert "x"' }), '⏪ ')
  assert.equal(commitTypePrefix({ parents: ['a'], subject: 'feat: x' }), '')
  assert.equal(formatShortHash('abcdef0123456789', 8), 'abcdef01')
})

test('scopes workspaces to the focused workspace, folder contents and working workers', () => {
  const status = (state: 'working' | 'inactive') => ({
    state,
    unread: false,
    terminalCount: state === 'working' ? 1 : 0,
    lastActivityAt: state === 'working' ? 1 : null
  })
  const projects: ProjectRow[] = [
    { id: 'p1', name: 'alpha', kind: 'git', hostId: 'local', path: 'D:/alpha' },
    { id: 'p2', name: 'beta', kind: 'git', hostId: 'local', path: 'D:/beta' },
    { id: 'p3', name: 'gamma', kind: 'git', hostId: 'local', path: 'D:/ws/gamma' },
    { id: 'f1', name: 'folder', kind: 'folder', hostId: 'local', path: 'D:/ws' }
  ]
  const workspaces: WorkspaceRow[] = [
    {
      id: 'w1',
      kind: 'worktree',
      name: 'alpha',
      projectId: 'p1',
      path: 'D:/alpha',
      branch: 'main',
      hostId: 'local',
      status: status('inactive')
    },
    {
      id: 'w2',
      kind: 'worktree',
      name: 'alpha-feat',
      projectId: 'p1',
      path: 'D:/worktrees/alpha-feat',
      branch: 'feat',
      hostId: 'local',
      status: status('working')
    },
    {
      id: 'w3',
      kind: 'worktree',
      name: 'beta',
      projectId: 'p2',
      path: 'D:/beta',
      branch: 'main',
      hostId: 'local',
      status: status('working')
    },
    {
      id: 'w4',
      kind: 'worktree',
      name: 'gamma',
      projectId: 'p3',
      path: 'D:/ws/gamma',
      branch: 'main',
      hostId: 'local',
      status: status('inactive')
    },
    { id: 'folder1', kind: 'folder', name: 'folder', projectId: 'f1', path: 'D:/ws', branch: null, hostId: 'local' },
    { id: 'bot', kind: 'folder', name: 'bot', projectId: null, path: 'C:/bots/x', branch: null, hostId: null }
  ]

  const focused = filterWorkspacesForScope(workspaces, projects, { focusedWorkspaceId: 'w1' })
  assert.equal(focused.mode, 'project')
  assert.deepEqual(
    focused.workspaces.map((workspace) => workspace.id).sort(),
    ['w1', 'w2']
  )

  const folder = filterWorkspacesForScope(workspaces, projects, { focusedWorkspaceId: 'folder1' })
  assert.equal(folder.mode, 'folder')
  assert.deepEqual(
    folder.workspaces.map((workspace) => workspace.id),
    ['w4']
  )

  const working = filterWorkspacesForScope(workspaces, projects, { focusedWorkspaceId: 'bot' })
  assert.equal(working.mode, 'working')
  assert.deepEqual(
    working.workspaces.map((workspace) => workspace.id).sort(),
    ['w1', 'w2', 'w3']
  )

  const explicit = filterWorkspacesForScope(workspaces, projects, {
    focusedWorkspaceId: 'bot',
    repoKey: 'local::p2'
  })
  assert.equal(explicit.mode, 'explicit')
  assert.deepEqual(
    explicit.workspaces.map((workspace) => workspace.id),
    ['w3']
  )

  const idle = workspaces.map((workspace) => ({
    ...workspace,
    status: workspace.status
      ? { ...workspace.status, state: 'inactive' as const, lastActivityAt: null }
      : undefined
  }))
  const none = filterWorkspacesForScope(idle, projects, { focusedWorkspaceId: 'bot' })
  assert.equal(none.mode, 'none')
  assert.deepEqual(none.workspaces, [])

  // Bot/folder focus with no currently working agent still follows the most
  // recently active worker project instead of returning an empty list.
  const recentWorkspaces = workspaces.map((workspace) => ({
    ...workspace,
    status: workspace.status
      ? {
          ...workspace.status,
          state: 'inactive' as const,
          lastActivityAt:
            workspace.id === 'w2' ? 50 : workspace.id === 'w3' ? 20 : workspace.id === 'w1' ? 10 : null
        }
      : undefined
  }))
  const recent = filterWorkspacesForScope(recentWorkspaces, projects, { focusedWorkspaceId: 'bot' })
  assert.equal(recent.mode, 'recent')
  assert.deepEqual(
    recent.workspaces.map((workspace) => workspace.id).sort(),
    ['w1', 'w2']
  )

  const all = filterWorkspacesForScope(workspaces, projects, { scope: 'all' })
  assert.equal(all.mode, 'all')
  assert.equal(all.workspaces.length, 4)
})


