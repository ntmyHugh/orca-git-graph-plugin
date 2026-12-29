import { assert, test } from 'orca/testing'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  binaryDetail,
  changeIndexForCursor,
  compareContext,
  descriptorChanged,
  diffMode,
  diffSignature,
  DIFF_META_TIMEOUT_MS,
  DIFF_REQUEST_RETRY_HINT,
  DIFF_REQUEST_TIMEOUT_MS,
  monacoLanguageForPath,
  noTextMessage,
  normalizeText,
  noticesFor,
  parseDescriptor,
  parseDiffLines,
  parsePatchSections,
  patchStats,
  scDiffPayload,
  scopePill,
  statusLabel,
  type GitDiffData,
  type GitDiffDescriptor,
  withTimeout
} from './editor/state'

function repoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  for (const candidate of [here, path.resolve(here, '..'), process.cwd()]) {
    if (fs.existsSync(path.join(candidate, 'orca-plugin.json'))) return candidate
  }
  throw new Error('Cannot find repository root')
}

function readRepoFile(relative: string): string {
  return fs.readFileSync(path.join(repoRoot(), relative), 'utf8')
}

function data(overrides: Partial<GitDiffData>): GitDiffData {
  return {
    path: 'src/app.ts',
    staged: false,
    status: 'M',
    oldText: 'old\n',
    newText: 'new\n',
    patch: 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n',
    ...overrides
  }
}

test('Git Diff editor descriptor parsing, request payloads and descriptor change detection', () => {
  const meta = parseDescriptor(
    JSON.stringify({
      kind: 'git-diff',
      workspaceId: 'w1',
      path: 'D:/alpha',
      file: 'README.md',
      staged: false,
      hostId: 'local'
    })
  )
  assert.equal(meta.file, 'README.md')
  assert.equal(meta.workspaceId, 'w1')
  assert.throws(() => parseDescriptor('{bad json'), /Invalid Git Diff metadata/)
  assert.throws(() => parseDescriptor('[]'), /expected a JSON object/)

  assert.deepEqual(scDiffPayload(meta), {
    workspaceId: 'w1',
    path: 'D:/alpha',
    file: 'README.md',
    staged: false,
    hostId: 'local'
  })
  const staged = parseDescriptor(
    JSON.stringify({ workspaceId: 'w1', path: 'D:/alpha', file: 'a.ts', staged: true, hostId: 'local' })
  )
  assert.equal(scDiffPayload(staged).staged, true)
  const commit = parseDescriptor(
    JSON.stringify({
      workspaceId: 'w1',
      path: 'D:/alpha',
      file: 'a.ts',
      staged: false,
      base: 'bbbb2222',
      commit: 'aaaa1111',
      hostId: 'runtime:host'
    })
  )
  assert.deepEqual(scDiffPayload(commit), {
    workspaceId: 'w1',
    path: 'D:/alpha',
    file: 'a.ts',
    staged: false,
    base: 'bbbb2222',
    commit: 'aaaa1111',
    hostId: 'runtime:host'
  })
  assert.equal('base' in scDiffPayload(commit), true)
  const root = parseDescriptor(
    JSON.stringify({ workspaceId: 'w1', path: 'D:/alpha', file: 'a.ts', base: null, commit: 'c1' })
  )
  assert.deepEqual(scDiffPayload(root), {
    workspaceId: 'w1',
    path: 'D:/alpha',
    file: 'a.ts',
    staged: false,
    base: null,
    commit: 'c1',
    hostId: undefined
  })
  const compare = parseDescriptor(
    JSON.stringify({ workspaceId: 'w1', path: 'D:/alpha', file: 'a.ts', base: 'from', commit: 'to' })
  )
  assert.equal(scDiffPayload(compare).base, 'from')
  assert.equal(scDiffPayload(compare).commit, 'to')

  assert.equal(descriptorChanged(null, meta), true)
  assert.equal(descriptorChanged(meta, { ...meta }), false)
  assert.equal(descriptorChanged(meta, { ...meta, file: 'other.ts' }), true)
  assert.equal(descriptorChanged(meta, { ...meta, staged: true }), true)
  assert.equal(descriptorChanged(meta, { ...meta, commit: 'abc' }), true)
  assert.equal(descriptorChanged(meta, { ...meta, hostId: 'runtime:x' }), true)
})

test('Git Diff editor context labels cover unstaged, staged, untracked, deleted, commit, root and rename', () => {
  const base: GitDiffDescriptor = {
    workspaceId: 'w1',
    path: 'D:/alpha',
    file: 'src/app.ts',
    staged: false,
    hostId: 'local'
  }
  assert.deepEqual(compareContext(base, data({})), {
    scopePill: 'Changes',
    scopeText: 'index → working tree',
    oldLabel: 'index',
    newLabel: 'working tree',
    oldPath: 'src/app.ts',
    newPath: 'src/app.ts'
  })
  assert.equal(scopePill(base), 'Changes')
  assert.equal(scopePill({ ...base, staged: true }), 'Staged Changes')
  assert.equal(scopePill({ ...base, commit: 'aaaa1111', base: 'bbbb2222' }), 'Commit aaaa1111')
  assert.deepEqual(compareContext({ ...base, staged: true }, data({ staged: true })), {
    scopePill: 'Staged Changes',
    scopeText: 'HEAD → index',
    oldLabel: 'HEAD',
    newLabel: 'index (staged)',
    oldPath: 'src/app.ts',
    newPath: 'src/app.ts'
  })
  assert.deepEqual(compareContext(base, data({ path: 'new.txt', status: 'U', oldText: null, newText: 'fresh\n' })), {
    scopePill: 'Changes',
    scopeText: 'untracked file',
    oldLabel: 'new file (empty)',
    newLabel: 'working tree (untracked)',
    oldPath: '(empty)',
    newPath: 'new.txt'
  })
  assert.deepEqual(compareContext(base, data({ path: 'deleted.txt', status: 'D', oldText: 'gone\n', newText: null })), {
    scopePill: 'Changes',
    scopeText: 'index → working tree',
    oldLabel: 'index',
    newLabel: 'working tree (deleted)',
    oldPath: 'deleted.txt',
    newPath: '(deleted)'
  })
  assert.deepEqual(
    compareContext({ ...base, staged: true }, data({ path: 'added.txt', staged: true, status: 'A', oldText: null, newText: 'new\n' })),
    {
      scopePill: 'Staged Changes',
      scopeText: 'HEAD → index',
      oldLabel: 'new file (empty)',
      newLabel: 'index (staged)',
      oldPath: '(empty)',
      newPath: 'added.txt'
    }
  )
  const commit = { ...base, commit: 'aaaa1111', base: 'bbbb2222' }
  assert.deepEqual(compareContext(commit, data({})), {
    scopePill: 'Commit aaaa1111',
    scopeText: 'commit bbbb2222 → aaaa1111',
    oldLabel: 'base bbbb2222',
    newLabel: 'commit aaaa1111',
    oldPath: 'src/app.ts',
    newPath: 'src/app.ts'
  })
  const root = { ...base, commit: 'dddd4444', base: null }
  assert.deepEqual(compareContext(root, data({ status: 'A', oldText: null, newText: 'root line\n' })), {
    scopePill: 'Commit dddd4444',
    scopeText: 'commit root → dddd4444',
    oldLabel: 'root (empty)',
    newLabel: 'commit dddd4444',
    oldPath: '(empty)',
    newPath: 'src/app.ts'
  })
  const renamed = data({ path: 'renamed.txt', oldPath: 'old-name.txt', status: 'R', oldText: 'same\n', newText: 'same\n' })
  assert.equal(compareContext(base, renamed).oldPath, 'old-name.txt')
  assert.equal(compareContext(base, renamed).newPath, 'renamed.txt')
  assert.equal(statusLabel('U'), 'Untracked')
  assert.equal(statusLabel('M'), 'Modified')
  assert.equal(statusLabel('A'), 'Added')
  assert.equal(statusLabel('D'), 'Deleted')
  assert.equal(statusLabel('R'), 'Renamed')
  assert.equal(statusLabel('C'), 'Copied')
  assert.equal(statusLabel('T'), 'Type Changed')
  assert.equal(statusLabel('?'), '')
})

test('Git Diff editor classifies states, notices, stats, raw patch sections and languages', () => {
  assert.equal(diffMode(data({ binary: true, oldText: null, newText: null })), 'binary')
  assert.equal(diffMode(data({ oldText: null, newText: null })), 'empty')
  assert.equal(diffMode(data({ oldText: '', newText: '' })), 'empty')
  assert.equal(diffMode(data({ oldText: null, newText: 'x\n' })), 'source')
  assert.equal(noTextMessage(data({ oldText: null, newText: null, patch: 'diff --git a/x b/x\n' })), 'Source contents are not available for this diff; use Raw patch.')
  assert.equal(noTextMessage(data({ oldText: null, newText: null, patch: '' })), 'No textual changes')
  assert.equal(normalizeText(null), '')
  assert.equal(normalizeText('a'), 'a')

  const binary = data({ path: 'image.png', binary: true, oldText: null, newText: null, patch: 'diff --git a/image.png b/image.png\nBinary files a/image.png and b/image.png differ\n' })
  assert.equal(binaryDetail(binary.patch), 'Binary files a/image.png and b/image.png differ')
  assert.equal(binaryDetail(''), '')
  assert.equal(diffMode(binary), 'binary')

  const errorNotices = noticesFor(
    { workspaceId: 'w1', path: 'D:/a', file: 'a.ts' },
    data({
      error: 'boom diff',
      oldTextTruncated: true,
      newTextTruncated: true,
      patchTruncated: true,
      truncated: true
    })
  )
  assert.ok(errorNotices.some((notice) => notice.kind === 'error' && notice.text === 'boom diff'))
  assert.ok(errorNotices.some((notice) => notice.kind === 'truncation' && /File contents were truncated/.test(notice.text)))
  assert.ok(errorNotices.some((notice) => notice.kind === 'truncation' && /Raw patch was truncated/.test(notice.text)))
  const genericTruncated = noticesFor(
    { workspaceId: 'w1', path: 'D:/a', file: 'a.ts' },
    data({ truncated: true })
  )
  assert.ok(genericTruncated.some((notice) => /Diff data was truncated/.test(notice.text)))
  const renameNotices = noticesFor(
    { workspaceId: 'w1', path: 'D:/a', file: 'renamed.txt' },
    data({ path: 'renamed.txt', oldPath: 'old-name.txt', status: 'R', oldText: 'same\n', newText: 'same\n' })
  )
  assert.ok(renameNotices.some((notice) => notice.kind === 'rename' && notice.text === 'File renamed with no content changes.'))
  const noChange = noticesFor(
    { workspaceId: 'w1', path: 'D:/a', file: 'a.ts' },
    data({ oldText: 'same\n', newText: 'same\n' })
  )
  assert.ok(noChange.some((notice) => notice.kind === 'nochange' && notice.text === 'No textual changes.'))
  assert.equal(noticesFor({ workspaceId: 'w1', path: 'D:/a', file: 'a.ts' }, binary).some((notice) => notice.kind === 'rename'), false)
  const large = noticesFor(
    { workspaceId: 'w1', path: 'D:/a', file: 'a.ts' },
    data({ oldText: 'a'.repeat(300000), newText: 'b'.repeat(300000) })
  )
  assert.ok(large.some((notice) => notice.kind === 'large' && /Large file/.test(notice.text)))

  const patch = 'diff --git a/old-name.txt b/renamed.txt\nsimilarity index 100%\nrename from old-name.txt\nrename to renamed.txt\n@@ -1 +1 @@\n-old\n+new\n+more\n'
  assert.deepEqual(patchStats(patch), { additions: 2, deletions: 1 })
  assert.deepEqual(patchStats(''), { additions: 0, deletions: 0 })
  const sections = parsePatchSections(patch)
  assert.equal(sections.length, 1)
  assert.equal(sections[0].path, 'renamed.txt')
  assert.equal(sections[0].oldPath, 'old-name.txt')
  assert.equal(sections[0].header, 'diff --git a/old-name.txt b/renamed.txt')
  const lines = parseDiffLines(patch)
  assert.equal(lines[0].type, 'meta')
  assert.equal(lines.find((line) => line.text === '@@ -1 +1 @@')?.type, 'hunk')
  assert.equal(lines.find((line) => line.text === '+new')?.type, 'add')
  assert.equal(lines.find((line) => line.text === '-old')?.type, 'del')
  assert.equal(parseDiffLines('').length, 0)
  assert.deepEqual(parsePatchSections(null), [])

  assert.equal(monacoLanguageForPath('src/app.ts'), 'typescript')
  assert.equal(monacoLanguageForPath('src/app.jsx'), 'javascript')
  assert.equal(monacoLanguageForPath('data.json'), 'json')
  assert.equal(monacoLanguageForPath('styles.scss'), 'scss')
  assert.equal(monacoLanguageForPath('index.html'), 'html')
  assert.equal(monacoLanguageForPath('icon.svg'), 'xml')
  assert.equal(monacoLanguageForPath('README.md'), 'markdown')
  assert.equal(monacoLanguageForPath('script.py'), 'python')
  assert.equal(monacoLanguageForPath('main.go'), 'go')
  assert.equal(monacoLanguageForPath('lib.rs'), 'rust')
  assert.equal(monacoLanguageForPath('Main.java'), 'java')
  assert.equal(monacoLanguageForPath('Main.kt'), 'kotlin')
  assert.equal(monacoLanguageForPath('lib.cpp'), 'cpp')
  assert.equal(monacoLanguageForPath('lib.h'), 'c')
  assert.equal(monacoLanguageForPath('Program.cs'), 'csharp')
  assert.equal(monacoLanguageForPath('run.sh'), 'shell')
  assert.equal(monacoLanguageForPath('data.yml'), 'yaml')
  assert.equal(monacoLanguageForPath('Cargo.toml'), 'ini')
  assert.equal(monacoLanguageForPath('query.sql'), 'sql')
  assert.equal(monacoLanguageForPath('Dockerfile'), 'dockerfile')
  assert.equal(monacoLanguageForPath('file.unknown'), 'plaintext')
  assert.equal(monacoLanguageForPath(null), 'plaintext')

  const changes = [
    { modifiedStartLineNumber: 10, modifiedEndLineNumber: 12 },
    { modifiedStartLineNumber: 30, modifiedEndLineNumber: 30 },
    { modifiedStartLineNumber: 80, modifiedEndLineNumber: 80 }
  ]
  assert.equal(changeIndexForCursor(changes, 11), 0)
  assert.equal(changeIndexForCursor(changes, 30), 1)
  assert.equal(changeIndexForCursor(changes, 2), 0)
  assert.equal(changeIndexForCursor(changes, 79), 2)
  assert.equal(changeIndexForCursor([], 5), -1)
  assert.equal(diffSignature(data({})), diffSignature(data({})))
  assert.notEqual(diffSignature(data({})), diffSignature(data({ newText: 'other\n' })))
})

test('Git Diff isolated editor manifest, built bundle and Monaco license attribution', () => {
  const manifest = JSON.parse(readRepoFile('orca-plugin.json')) as {
    contributes: { customEditors: { id: string; entry: string; frame?: string }[] }
  }
  const diffEditor = manifest.contributes.customEditors.find((editor) => editor.id === 'git-diff')
  assert.ok(diffEditor)
  assert.equal(diffEditor?.entry, 'ui/editor.html')
  assert.equal(diffEditor?.frame, 'isolated')

  const builtHtml = readRepoFile('ui/editor.html')
  assert.match(builtHtml, /<script type="module"[^>]+src="\.\/assets\/[^"]+\.js"/)
  assert.match(builtHtml, /<link rel="stylesheet"[^>]+href="\.\/assets\/[^"]+\.css"/)
  const scriptMatch = /<script type="module"[^>]+src="\.\/([^"]+)"/.exec(builtHtml)
  const cssMatch = /<link rel="stylesheet"[^>]+href="\.\/([^"]+)"/.exec(builtHtml)
  assert.ok(scriptMatch && cssMatch)
  const root = repoRoot()
  assert.ok(fs.existsSync(path.join(root, 'ui', scriptMatch![1])))
  assert.ok(fs.existsSync(path.join(root, 'ui', cssMatch![1])))
  const mainBundle = readRepoFile('ui/' + scriptMatch![1])
  assert.ok(mainBundle.length > 500000, 'Monaco editor bundle should be present')
  assert.ok(mainBundle.includes('createDiffEditor'))
  const assets = fs.readdirSync(path.join(root, 'ui', 'assets'))
  assert.ok(assets.some((name) => /^editor\.worker-.*\.js$/.test(name)), 'editor worker bundle exists')
  assert.ok(assets.some((name) => /\.css$/.test(name)), 'editor CSS bundle exists')
  assert.ok(assets.some((name) => /typescript-.*\.js$/.test(name)), 'language chunk exists')
  assert.ok(assets.some((name) => /python-.*\.js$/.test(name)), 'language chunks exist')

  const editorHtml = readRepoFile('src/editor/editor.html')
  assert.match(
    editorHtml,
    /class="diff-source-labels"[^>]*hidden/,
    'heavy OLD/NEW label row stays hidden for the compact built-in-like header'
  )
  for (const id of [
    'diff-file',
    'diff-status',
    'diff-scope',
    'diff-stats',
    'diff-old-label',
    'diff-new-label',
    'diff-old-path',
    'diff-new-path',
    'prev-change',
    'next-change',
    'change-counter',
    'mode-inline',
    'mode-split',
    'fold-toggle',
    'ignore-space-toggle',
    'raw-toggle',
    'raw-patch',
    'refresh-btn',
    'monaco-container',
    'diff-state'
  ]) {
    assert.ok(editorHtml.includes(`id="${id}"`), `editor.html includes #${id}`)
  }
  const mainSource = readRepoFile('src/editor/main.ts')
  for (const marker of [
    'monaco.editor.createDiffEditor',
    'editor.worker.js?worker',
    'MonacoEnvironment',
    'goToDiff',
    'hideUnchangedRegions',
    'renderSideBySide',
    'ignoreTrimWhitespace',
    'hideOriginalLineNumbers',
    'useTrueInlineView',
    'lineNumbersMinChars',
    'orca.document',
    'sc.diff',
    "plugin.on('meta.changed'",
    'ctrlKey || event.metaKey'
  ]) {
    assert.ok(mainSource.includes(marker), `main.ts includes ${marker}`)
  }
  const themeSource = readRepoFile('src/editor/theme.ts')
  for (const marker of [
    '--orca-background',
    'defineTheme',
    'setTheme',
    "orca.on('theme'",
    'diffEditor.insertedLineBackground',
    'diffEditor.removedLineBackground',
    'diffAdded:'
  ]) {
    assert.ok(themeSource.includes(marker), `theme.ts includes ${marker}`)
  }
  const stylesSource = readRepoFile('src/editor/styles.css')
  for (const marker of [
    '.diff-source-labels[hidden]',
    'font-size: 12.5px',
    'border: none;',
    'padding: 5px 10px;'
  ]) {
    assert.ok(stylesSource.includes(marker), `styles.css includes ${marker}`)
  }
  const notice = readRepoFile('NOTICE')
  assert.ok(notice.toLowerCase().includes('monaco-editor'))
  assert.ok(readRepoFile('licenses/monaco-editor.txt').includes('MIT License'))
  assert.ok(readRepoFile('licenses/monaco-editor-third-party.txt').toLowerCase().includes('third-party'))
})

test('Git Diff editor loading timeout, missing/stale descriptor and retry markers', async () => {
  assert.equal(await withTimeout(Promise.resolve('ok'), 100, 'timed out'), 'ok')
  await assert.rejects(
    withTimeout(new Promise<string>(() => {}), 10, 'Diff request timed out after 0s.'),
    /Diff request timed out/
  )
  await assert.rejects(
    withTimeout(Promise.reject(new Error('Remote helper error (timeout): diff.file timed out')), 1000, 'timed out'),
    /Remote helper error \(timeout\)/
  )
  assert.ok(DIFF_META_TIMEOUT_MS > 0 && DIFF_META_TIMEOUT_MS <= 15000)
  assert.ok(DIFF_REQUEST_TIMEOUT_MS > 0 && DIFF_REQUEST_TIMEOUT_MS <= 30000)
  assert.match(DIFF_REQUEST_RETRY_HINT, /Retry/)
  // Missing/stale descriptor text must fail explicitly (shown as Git Diff error + Retry),
  // never leave the editor in an indefinite Loading state.
  assert.throws(() => parseDescriptor(''), /Invalid Git Diff metadata/)
  assert.throws(() => parseDescriptor('   '), /Invalid Git Diff metadata/)
  const stale = parseDescriptor(
    JSON.stringify({ kind: 'git-diff', workspaceId: 'w1', path: '/remote/repo', file: 'sample-script.sh', hostId: 'runtime:r1' })
  )
  assert.equal(descriptorChanged(null, stale), true)
  assert.equal(descriptorChanged(stale, { ...stale }), false)
  assert.equal(descriptorChanged(stale, { ...stale, staged: true }), true)

  const html = readRepoFile('src/editor/editor.html')
  assert.ok(html.includes('id="state-retry"'), 'editor.html includes a visible Retry button')
  const mainSource = readRepoFile('src/editor/main.ts')
  for (const marker of [
    "orca.plugin.on('diff.updated'",
    'withTimeout(',
    'DIFF_REQUEST_TIMEOUT_MS',
    'DIFF_META_TIMEOUT_MS',
    'timeoutMs: DIFF_REQUEST_TIMEOUT_MS',
    'stateRetryBtn',
    "showState('Git Diff error'",
    'await loadMeta()'
  ]) {
    assert.ok(mainSource.includes(marker), `main.ts includes ${marker}`)
  }
  const css = readRepoFile('src/editor/styles.css')
  assert.ok(css.includes('.state-retry'))
})

test('stable preview descriptor overwrite changes the parsed target and diff identity for reload', () => {
  const first = parseDescriptor(
    JSON.stringify({
      schema: 'orca-git-graph.diff',
      version: 2,
      namespace: 'local',
      kind: 'git-diff',
      workspaceId: 'w1',
      path: 'D:/alpha',
      file: 'src/a.ts',
      staged: false,
      hostId: 'local'
    })
  )
  const second = parseDescriptor(
    JSON.stringify({
      schema: 'orca-git-graph.diff',
      version: 2,
      namespace: 'local',
      kind: 'git-diff',
      workspaceId: 'w1',
      path: 'D:/alpha',
      file: 'src/b.ts',
      staged: true,
      base: 'parent111',
      commit: 'commit222',
      hostId: 'runtime:host'
    })
  )
  assert.equal(descriptorChanged(first, second), true, 'overwritten preview descriptor must reset editor state')
  assert.deepEqual(scDiffPayload(first), {
    workspaceId: 'w1',
    path: 'D:/alpha',
    file: 'src/a.ts',
    staged: false,
    hostId: 'local'
  })
  assert.deepEqual(scDiffPayload(second), {
    workspaceId: 'w1',
    path: 'D:/alpha',
    file: 'src/b.ts',
    staged: true,
    base: 'parent111',
    commit: 'commit222',
    hostId: 'runtime:host'
  })
  assert.notEqual(diffSignature({ path: 'src/a.ts', staged: false, status: 'M' } as never), diffSignature({ path: 'src/b.ts', staged: true, status: 'M' } as never))
  assert.equal(descriptorChanged(second, first), true, 'switching back to an earlier file also reloads')
  const mainSource = readRepoFile('src/editor/main.ts')
  assert.ok(mainSource.includes('await loadMeta()'))
  assert.ok(mainSource.includes("orca.plugin.on('diff.updated'"))
})

test('Git Diff editor listens to both document changes and diff.updated for stable preview reloads', () => {
  const mainSource = readRepoFile('src/editor/main.ts')
  const onDidChange = mainSource.indexOf('documentApi?.onDidChange(() => {')
  const onDiffUpdated = mainSource.indexOf("orca.plugin.on('diff.updated', () => {")
  const refreshHandler = mainSource.indexOf('function refresh(): Promise<void>')
  assert.ok(onDidChange > refreshHandler, 'documentApi.onDidChange triggers refresh')
  assert.ok(onDiffUpdated > refreshHandler, 'diff.updated triggers refresh')
  const refreshBody = mainSource.slice(refreshHandler, mainSource.indexOf('inlineBtn.addEventListener', refreshHandler))
  const loadMetaAt = refreshBody.indexOf('await loadMeta()')
  const diffRequestAt = refreshBody.indexOf("orca.plugin.request('sc.diff'")
  assert.ok(loadMetaAt >= 0 && diffRequestAt > loadMetaAt, 'refresh always reloads the overwritten preview descriptor before sc.diff')
  assert.ok(mainSource.includes('descriptorChanged(previous, parsed)'), 'editor resets identity when preview target changes')
})
