import { assert, test } from 'orca/testing'
import UI from './ui-core.js'
import {
  EMOJI_SHORTCODES,
  commitTypePrefix,
  emojify,
  splitChanges as modelSplitChanges,
  statusBadge as modelStatusBadge
} from './model'
import { GRAPH_COLORS } from './graph-layout'

test('ui-core palette and emoji maps match the model and layout defaults', () => {
  assert.deepEqual(UI.DEFAULT_PALETTE, GRAPH_COLORS)
  assert.deepEqual(Object.keys(UI.EMOJI).sort(), Object.keys(EMOJI_SHORTCODES).sort())
  for (const [code, emoji] of Object.entries(EMOJI_SHORTCODES)) {
    assert.equal(UI.EMOJI[code], emoji)
    assert.equal(UI.emojify(`x :${code}: y`), `x ${emoji} y`)
  }
  for (const sample of [
    { parents: ['a', 'b'], subject: 'merge: x' },
    { parents: ['a', 'b'], subject: '🔀 merge: x' },
    { parents: ['a'], subject: 'revert: x' },
    { parents: ['a'], subject: 'Revert "x"' },
    { parents: ['a'], subject: 'feat: x' }
  ]) {
    assert.equal(UI.commitTypePrefix(sample), commitTypePrefix(sample))
  }
})

test('ui-core formats dates like the Git Graph baseline', () => {
  const ms = new Date(2026, 11, 25, 16, 31).getTime()
  assert.equal(UI.formatDate(ms), '25 Dec 2026 16:31')
  assert.equal(UI.formatDate(0), '')
  assert.equal(UI.formatDate(null), '')
  assert.equal(UI.formatDate(undefined), '')
  assert.equal(UI.pad2(5), '05')
  assert.equal(UI.pad2(12), '12')
})

test('ui-core status badges and change splitting match the model', () => {
  const items = [
    { path: 'a.ts', index: ' ', worktree: 'M' },
    { path: 'new.txt', index: '?', worktree: '?' },
    { path: 'both.ts', index: 'M', worktree: 'M' },
    { path: 'added.ts', index: 'A', worktree: ' ' },
    { path: 'removed.ts', index: ' ', worktree: 'D' },
    { path: 'renamed.ts', index: 'R', worktree: ' ', origPath: 'old.ts' }
  ]
  const uiSplit = UI.splitChanges(items)
  const modelSplit = modelSplitChanges(items.map((item) => ({ ...item })))
  assert.equal(uiSplit.staged.length, modelSplit.staged.length)
  assert.equal(uiSplit.unstaged.length, modelSplit.unstaged.length)
  for (const item of items) {
    assert.deepEqual(UI.statusBadge(item, true), modelStatusBadge(item as never, true))
    assert.deepEqual(UI.statusBadge(item, false), modelStatusBadge(item as never, false))
  }
  assert.deepEqual(UI.statusBadge(items[1], false), { code: 'U', label: 'Untracked' })
  assert.deepEqual(UI.statusBadge(items[5], true), { code: 'R', label: 'Renamed' })
})

test('ui-core builds the Source Control file tree with nested folders', () => {
  const tree = UI.buildFileTree([
    { path: 'src/b.ts', code: 'M', label: 'Modified' },
    { path: 'src/a.ts', code: 'U', label: 'Untracked' },
    { path: 'src/nested/c.ts', code: 'A', label: 'Added' },
    { path: 'README.md', code: 'D', label: 'Deleted' }
  ])
  assert.deepEqual(
    tree.files.map((file) => file.name),
    ['README.md']
  )
  assert.deepEqual(Array.from(tree.dirs.keys()), ['src'])
  const src = tree.dirs.get('src') as unknown as {
    dirs: Map<string, { files: { name: string }[] }>
    files: { name: string }[]
  }
  assert.deepEqual(
    src.files.map((file) => file.name),
    ['a.ts', 'b.ts']
  )
  assert.deepEqual(Array.from(src.dirs.keys()), ['nested'])
  assert.equal(src.dirs.get('nested')?.files[0]?.name, 'c.ts')
})

test('ui-core splits patches into file sections and classifies diff lines', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 111..222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,2 +1,3 @@',
    ' context',
    '-old line',
    '+new line',
    '+another line',
    'diff --git a/old.txt b/new.txt',
    'similarity index 100%',
    'rename from old.txt',
    'rename to new.txt'
  ].join('\n')
  const sections = UI.parsePatchSections(patch)
  assert.equal(sections.length, 2)
  assert.equal(sections[0].path, 'src/a.ts')
  assert.equal(sections[0].additions, 2)
  assert.equal(sections[0].deletions, 1)
  assert.equal(sections[1].path, 'new.txt')
  assert.equal(sections[1].oldPath, 'old.txt')
  const lines = UI.parseDiffLines(patch)
  const byText = new Map(lines.map((line) => [line.text, line.type]))
  assert.equal(byText.get('@@ -1,2 +1,3 @@'), 'hunk')
  assert.equal(byText.get('-old line'), 'del')
  assert.equal(byText.get('+new line'), 'add')
  assert.equal(byText.get('+++ b/src/a.ts'), 'meta')
  assert.equal(byText.get('--- a/src/a.ts'), 'meta')
  assert.equal(byText.get(' context'), 'context')
  assert.equal(byText.get('diff --git a/src/a.ts b/src/a.ts'), 'meta')
})

test('ui-core find helpers search message, date, author, hash, branch and tag', () => {
  const commit = {
    subject: 'fix: Handle Rocket Launch',
    author: 'dev',
    hash: '3db07e53aabbccdd',
    authorDate: new Date(2026, 11, 25, 16, 31).getTime(),
    refs: [
      { name: 'develop', type: 'head', fullName: 'refs/heads/develop' },
      { name: 'origin/develop', type: 'remote', fullName: 'refs/remotes/origin/develop' },
      { name: 'v1.2.3', type: 'tag', fullName: 'refs/tags/v1.2.3' }
    ]
  }
  const dateText = UI.formatDate(commit.authorDate)
  for (const query of ['rocket', 'dev', '3db07e53', '25 Dec 2026', 'develop', 'origin/', 'v1.2.3', 'refs/tags']) {
    assert.equal(UI.commitMatches(commit, query, dateText), true, query)
  }
  assert.equal(UI.commitMatches(commit, 'not-present', dateText), false)
  assert.equal(UI.commitMatches(commit, '   ', dateText), false)
  const fields = UI.commitSearchFields(commit, dateText)
  assert.ok(fields.includes('dev'))
  assert.ok(fields.includes('3db07e53aabbccdd'))
  assert.ok(fields.includes('v1.2.3'))

  const matches = UI.findMatches('Abc abc ABC', 'abc')
  assert.deepEqual(matches, [
    { start: 0, end: 3 },
    { start: 4, end: 7 },
    { start: 8, end: 11 }
  ])
  assert.deepEqual(UI.findMatches('abc', ''), [])
  assert.equal(UI.escapeRegExp('a.b*c?'), 'a\\.b\\*c\\?')
})

test('ui-core branch globs and reachability filter commits', () => {
  assert.equal(UI.matchBranchGlob('dev/feat/x', 'dev/*'), true)
  assert.equal(UI.matchBranchGlob('dev/feat/x', ['main', 'dev/*']), true)
  assert.equal(UI.matchBranchGlob('main', 'dev/*'), false)
  assert.equal(UI.matchBranchGlob('anything', ''), true)
  assert.equal(UI.globToRegExp('release/?').test('release/1'), true)
  assert.equal(UI.globToRegExp('release/?').test('release/12'), false)

  const commits = [
    {
      hash: 'c3',
      parents: ['c2'],
      refs: [
        { type: 'head', name: 'main' },
        { type: 'remote', name: 'origin/main' }
      ]
    },
    { hash: 'c2', parents: ['c1'], refs: [{ type: 'branch', name: 'feature/x' }] },
    { hash: 'c1', parents: [], refs: [{ type: 'tag', name: 'v1' }] }
  ]
  assert.deepEqual(
    UI.filterCommitsByBranches(commits, { mode: 'all' }, true).map((c) => c.hash),
    ['c3', 'c2', 'c1']
  )
  assert.deepEqual(
    UI.filterCommitsByBranches(commits, { mode: 'glob', patterns: ['feature/*'] }, true).map(
      (c) => c.hash
    ),
    ['c2', 'c1']
  )
  assert.deepEqual(
    UI.filterCommitsByBranches(commits, { mode: 'selected', selected: ['feature/x'] }, true).map(
      (c) => c.hash
    ),
    ['c2', 'c1']
  )
  assert.deepEqual(
    UI.filterCommitsByBranches(commits, { mode: 'selected', selected: ['origin/main'] }, false),
    []
  )
  assert.deepEqual(
    UI.filterCommitsByBranches(commits, { mode: 'selected', selected: ['origin/main'] }, true).map(
      (c) => c.hash
    ),
    ['c3', 'c2', 'c1']
  )
  assert.deepEqual(UI.filterCommitsByBranches(commits, { mode: 'selected', selected: ['nope'] }), [])
  assert.equal(UI.refVisible({ type: 'remote' }, false), false)
  assert.equal(UI.refVisible({ type: 'branch' }, false), true)
  assert.deepEqual(Array.from(UI.reachableHashes(commits, ['c2'])).sort(), ['c1', 'c2'])
})

test('ui-core column layout state clamps widths and persists hidden columns', () => {
  const defaults = UI.defaultColumnState()
  assert.equal(defaults.widths.date, 150)
  assert.equal(defaults.hidden.date, false)
  assert.equal(UI.clampColumnWidth('date', 10), 90)
  assert.equal(UI.clampColumnWidth('date', 9999), 600)
  assert.equal(UI.clampColumnWidth('author', 'bad'), 90)
  assert.equal(UI.nextColumnWidth(150, 25, 'date'), 175)
  const normalized = UI.normalizeColumnState({
    widths: { date: 220, desc: 333, unknown: 50 },
    hidden: { author: true, desc: true }
  })
  assert.equal(normalized.widths.date, 220)
  assert.equal(normalized.widths.desc, 333)
  assert.equal(normalized.widths.unknown, undefined)
  assert.equal(normalized.hidden.author, true)
  assert.equal(normalized.hidden.desc, false)
  const fallback = UI.normalizeColumnState(null)
  assert.deepEqual(fallback, defaults)
})

test('ui-core review state prunes viewed files older than 90 days', () => {
  const now = 1_000_000_000_000
  const day = 24 * 60 * 60 * 1000
  const state = {
    'fresh.ts': now - 5 * day,
    'edge.ts': now - 90 * day,
    'stale.ts': now - 91 * day,
    'bad.ts': 'nope'
  }
  assert.deepEqual(UI.pruneReviewState(state, now, 90), {
    'fresh.ts': now - 5 * day,
    'edge.ts': now - 90 * day
  })
  assert.deepEqual(UI.pruneReviewState(null, now), {})
  assert.deepEqual(UI.pruneReviewState({ 'a.ts': now - 2 * day }, now), { 'a.ts': now - 2 * day })
})

test('ui-core custom palette remapping, issue links and PR URLs', () => {
  const custom = ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666', '#777777', '#888888']
  assert.equal(UI.remapPaletteColor(GRAPH_COLORS[1], custom), '#222222')
  assert.equal(UI.remapPaletteColor('#abcdef', custom), '#abcdef')
  assert.equal(UI.remapPaletteColor(GRAPH_COLORS[0], null), GRAPH_COLORS[0])

  assert.deepEqual(UI.linkifyIssues('fix #12 and #34', { enabled: false }), [
    { type: 'text', text: 'fix #12 and #34' }
  ])
  const parts = UI.linkifyIssues('fix #12 and #34', {
    enabled: true,
    template: 'https://example.com/issues/{issue}'
  })
  assert.equal(parts.length, 4)
  assert.deepEqual(parts[0], { type: 'text', text: 'fix ' })
  assert.deepEqual(parts[2], { type: 'text', text: ' and ' })
  assert.deepEqual(parts[1], {
    type: 'link',
    text: '#12',
    url: 'https://example.com/issues/12'
  })
  assert.deepEqual(parts[3], {
    type: 'link',
    text: '#34',
    url: 'https://example.com/issues/34'
  })
  assert.equal(
    UI.buildPrUrl(
      { enabled: true, template: 'https://example.com/{base}...{branch}' },
      'feature/x y',
      'main'
    ),
    'https://example.com/main...feature%2Fx%20y'
  )
  assert.equal(UI.buildPrUrl({ enabled: false, template: 'x' }, 'a', 'b'), null)
  assert.equal(UI.buildPrUrl({ enabled: true, template: '' }, 'a', 'b'), null)
})

test('ui-core computes line diffs and side-by-side rows for inline and split views', () => {
  assert.deepEqual(UI.splitDiffLines('a\nb\n'), ['a', 'b'])
  assert.deepEqual(UI.splitDiffLines(''), [])
  assert.deepEqual(UI.splitDiffLines(null), [])
  const ops = UI.computeLineDiff('a\nb\nc\n', 'a\nB\nc\nd\n')
  assert.deepEqual(
    ops.map((op) => `${op.type}:${op.text}`),
    ['equal:a', 'del:b', 'add:B', 'equal:c', 'add:d']
  )
  assert.equal(ops[0].oldLine, 1)
  assert.equal(ops[0].newLine, 1)
  const rows = UI.buildSideBySide('a\nb\nc\n', 'a\nB\nc\nd\n')
  assert.equal(rows.length, 4)
  assert.deepEqual(rows[0], {
    left: { type: 'equal', text: 'a', line: 1 },
    right: { type: 'equal', text: 'a', line: 1 }
  })
  assert.deepEqual(rows[1].left, { type: 'del', text: 'b', line: 2 })
  assert.deepEqual(rows[1].right, { type: 'add', text: 'B', line: 2 })
  assert.deepEqual(rows[2].left, { type: 'equal', text: 'c', line: 3 })
  assert.deepEqual(rows[2].right, { type: 'equal', text: 'c', line: 3 })
  assert.deepEqual(rows[3].left, { type: 'empty', text: '', line: null })
  assert.deepEqual(rows[3].right, { type: 'add', text: 'd', line: 4 })

  const added = UI.buildSideBySide(null, 'x\ny\n')
  assert.equal(added.length, 2)
  assert.equal(added[0].left.type, 'empty')
  assert.equal(added[0].right.text, 'x')
  assert.equal(added[1].right.text, 'y')

  const deleted = UI.buildSideBySide('gone\n', null)
  assert.equal(deleted.length, 1)
  assert.equal(deleted[0].left.type, 'del')
  assert.equal(deleted[0].left.text, 'gone')
  assert.equal(deleted[0].right.type, 'empty')
})

test('ui-core builds full-source diff rows, change blocks, word parts and split pairs', () => {
  const diff = UI.buildSourceDiff('hello\nold value\nsame\ntail\n', 'hello\nnew value\nsame\ntail\n')
  assert.deepEqual(
    diff.inlineRows.map((row) => [row.type, row.oldLine, row.newLine, row.text]),
    [
      ['equal', 1, 1, 'hello'],
      ['del', 2, null, 'old value'],
      ['add', null, 2, 'new value'],
      ['equal', 3, 3, 'same'],
      ['equal', 4, 4, 'tail']
    ]
  )
  assert.deepEqual(diff.stats, { additions: 1, deletions: 1, changes: 1 })
  assert.equal(diff.changes.length, 1)
  assert.equal(diff.changes[0].oldStart, 2)
  assert.equal(diff.changes[0].oldEnd, 2)
  assert.equal(diff.changes[0].newStart, 2)
  assert.equal(diff.changes[0].newEnd, 2)
  assert.equal(diff.changes[0].additions, 1)
  assert.equal(diff.changes[0].deletions, 1)
  assert.equal(diff.truncated, false)
  assert.equal(diff.totalRows, 5)
  const delRow = diff.inlineRows[1]
  const addRow = diff.inlineRows[2]
  assert.deepEqual(delRow.parts, [
    { text: 'old', changed: true },
    { text: ' value', changed: false }
  ])
  assert.deepEqual(addRow.parts, [
    { text: 'new', changed: true },
    { text: ' value', changed: false }
  ])
  assert.equal(delRow.changeIndex, 0)
  assert.equal(addRow.changeIndex, 0)
  assert.equal(diff.inlineRows[0].changeIndex, null)
  assert.equal(diff.splitRows.length, 4)
  assert.deepEqual(
    diff.splitRows.map((row) => [row.left.type, row.left.text, row.right.type, row.right.text]),
    [
      ['equal', 'hello', 'equal', 'hello'],
      ['del', 'old value', 'add', 'new value'],
      ['equal', 'same', 'equal', 'same'],
      ['equal', 'tail', 'equal', 'tail']
    ]
  )
  assert.deepEqual(diff.splitRows[1].left.parts, delRow.parts)
  assert.deepEqual(diff.splitRows[1].right.parts, addRow.parts)

  const added = UI.buildSourceDiff(null, 'a\nb\n')
  assert.deepEqual(
    added.inlineRows.map((row) => [row.type, row.oldLine, row.newLine, row.text]),
    [
      ['add', null, 1, 'a'],
      ['add', null, 2, 'b']
    ]
  )
  assert.equal(added.splitRows[0].left.type, 'empty')
  assert.equal(added.splitRows[1].right.text, 'b')
  assert.deepEqual(added.stats, { additions: 2, deletions: 0, changes: 1 })

  const deleted = UI.buildSourceDiff('gone\n', null)
  assert.deepEqual(
    deleted.inlineRows.map((row) => [row.type, row.oldLine, row.newLine, row.text]),
    [['del', 1, null, 'gone']]
  )
  assert.equal(deleted.splitRows[0].left.type, 'del')
  assert.equal(deleted.splitRows[0].right.type, 'empty')

  const same = UI.buildSourceDiff('same\n', 'same\n')
  assert.equal(same.changes.length, 0)
  assert.equal(same.inlineRows.length, 1)
  assert.equal(same.inlineRows[0].type, 'equal')

  const parts = UI.computeInlineDiffParts('const x = 41', 'const x = 42')
  assert.deepEqual(parts.newParts, [
    { text: 'const x = ', changed: false },
    { text: '42', changed: true }
  ])
  assert.equal(parts.oldParts.map((part) => part.text).join(''), 'const x = 41')

  const oldLines = Array.from({ length: 500 }, (_, index) => `line ${index + 1}`)
  const newLines = oldLines.slice()
  newLines.splice(399, 1, 'changed line 400', 'added tail')
  const large = UI.buildSourceDiff(oldLines.join('\n') + '\n', newLines.join('\n') + '\n', {
    maxRows: 80
  })
  assert.equal(large.truncated, true)
  assert.ok(large.inlineRows.length <= 80)
  assert.ok(large.totalRows > 80)
  assert.equal(
    large.inlineRows.some((row) => row.type === 'add' && row.text === 'added tail'),
    true
  )
  assert.equal(
    large.inlineRows.some((row) => row.type === 'del' && row.text === 'line 400'),
    true
  )
  assert.equal(large.stats.additions, 2)
  assert.equal(large.stats.deletions, 1)
})

test('ui-core tokenizes common languages and segments syntax with word emphasis', () => {
  assert.equal(UI.detectLanguage('src/app.ts'), 'ts')
  assert.equal(UI.detectLanguage('data.json'), 'json')
  assert.equal(UI.detectLanguage('README.md'), 'markdown')
  assert.equal(UI.detectLanguage('Dockerfile'), 'shell')
  assert.equal(UI.detectLanguage('file.unknown'), 'plain')

  const tsLines = ['const answer = 42 // comment', '/* open', 'still comment */', 'let name = "orca"']
  const tsTokens = UI.tokenizeSourceLines(tsLines, 'ts')
  for (let index = 0; index < tsLines.length; index++) {
    assert.equal(tsTokens[index].map((token) => token.text).join(''), tsLines[index])
  }
  assert.ok(tsTokens[0].some((token) => token.cls === 'tok-keyword' && token.text === 'const'))
  assert.ok(tsTokens[0].some((token) => token.cls === 'tok-number' && token.text === '42'))
  assert.ok(tsTokens[0].some((token) => token.cls === 'tok-comment' && /comment/.test(token.text)))
  assert.ok(tsTokens[1].some((token) => token.cls === 'tok-comment'))
  assert.ok(tsTokens[2].some((token) => token.cls === 'tok-comment' && /comment/.test(token.text)))
  assert.ok(tsTokens[3].some((token) => token.cls === 'tok-string' && token.text === '"orca"'))

  const samples: [string, string, string][] = [
    ['json', '  "name": "orca",', 'tok-property'],
    ['html', '<div class="x">Hi</div>', 'tok-tag'],
    ['css', '.a { color: #fff; }', 'tok-property'],
    ['python', 'def foo(): # c', 'tok-keyword'],
    ['markdown', '# Title with `code`', 'tok-string'],
    ['yaml', 'key: "value" # c', 'tok-property'],
    ['sql', 'SELECT * FROM t', 'tok-keyword']
  ]
  for (const [language, line, expectedClass] of samples) {
    const tokens = UI.tokenizeSourceLines([line], language)[0]
    assert.equal(tokens.map((token) => token.text).join(''), line, `${language} token coverage`)
    assert.ok(
      tokens.some((token) => token.cls === expectedClass),
      `${language} should emit ${expectedClass}`
    )
  }

  const tokens = UI.tokenizeSourceLines(['const x = 42'], 'ts')[0]
  const parts = UI.computeInlineDiffParts('const x = 41', 'const x = 42').newParts
  const segments = UI.segmentDiffLine('const x = 42', tokens, parts, 'diff-word-add')
  assert.equal(segments.map((segment) => segment.text).join(''), 'const x = 42')
  assert.equal(segments[0].cls, 'tok-keyword')
  assert.ok(segments.some((segment) => segment.cls.includes('diff-word-add') && segment.text === '42'))
  assert.ok(
    segments.some(
      (segment) => segment.cls.includes('tok-number') && segment.cls.includes('diff-word-add')
    )
  )
  assert.deepEqual(UI.segmentDiffLine('', tokens, parts, 'diff-word-add'), [])
})

test('ui-core adaptive helpers: date formats, ref validation, menu placement, ref folding and find options', () => {
  const ms = new Date(2026, 11, 25, 16, 31).getTime()
  assert.equal(UI.formatDate(ms, 'Date & Time'), '25 Dec 2026 16:31')
  assert.equal(UI.formatDate(ms, 'Date Only'), '25 Dec 2026')
  assert.equal(UI.formatDate(ms, 'Relative', ms + 5 * 60 * 1000), '5 minutes ago')
  assert.equal(UI.formatDate(ms, 'Relative', ms + 3600 * 1000), '1 hour ago')

  assert.equal(UI.validateRefName('feature/x'), true)
  assert.equal(UI.validateRefName('v1.0.0'), true)
  assert.equal(UI.validateRefName(''), false)
  assert.equal(UI.validateRefName('bad name'), false)
  assert.equal(UI.validateRefName('-leading'), false)
  assert.equal(UI.validateRefName('/leading'), false)
  assert.equal(UI.validateRefName('a..b'), false)
  assert.equal(UI.validateRefName('a.lock'), false)
  assert.equal(UI.validateRefName('@'), false)
  assert.equal(UI.validateRefName('feature@{0}'), false)

  const pos = UI.menuPosition(
    { left: 990, top: 760 },
    { width: 200, height: 160 },
    { width: 1024, height: 800 }
  )
  assert.ok(pos.left <= 1024 - 200 - 4)
  assert.ok(pos.top <= 800 - 160 - 4)
  assert.ok(pos.left >= 4 && pos.top >= 4)

  const folded = UI.foldRefs([1, 2, 3, 4, 5, 6], 4)
  assert.deepEqual(folded.visible, [1, 2, 3, 4])
  assert.deepEqual(folded.hidden, [5, 6])
  assert.deepEqual(UI.foldRefs([1, 2], 4), { visible: [1, 2], hidden: [] })

  const text = 'Feature Foo foo'
  assert.equal(UI.findMatches(text, 'foo').length, 2)
  assert.equal(UI.findMatches(text, 'foo', { caseSensitive: true }).length, 1)
  assert.equal(UI.findMatches(text, 'F\\w+', { regex: true }).length, 3)
  assert.equal(UI.findMatches(text, 'F\\w+', { regex: true, caseSensitive: true }).length, 2)
  assert.deepEqual(UI.findMatches(text, '[', { regex: true }), [])
  const commit = { subject: 'Feature foo', author: 'Alice', hash: 'abc', authorDate: ms, refs: [{ name: 'main' }] }
  assert.equal(UI.commitMatches(commit, 'feature', '25 Dec 2026', { caseSensitive: true }), false)
  assert.equal(UI.commitMatches(commit, 'Feature', '25 Dec 2026', { caseSensitive: true }), true)
  assert.equal(UI.commitMatches(commit, '^F\\w+', '25 Dec 2026', { regex: true }), true)
})
