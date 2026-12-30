import { afterEach, assert, test } from 'orca/testing'
import { JSDOM } from 'jsdom'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const doms: JSDOM[] = []

afterEach(() => {
  for (const dom of doms.splice(0)) {
    try {
      dom.window.close()
    } catch {
      /* best effort */
    }
  }
})

function readSrc(name: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(here, name),
    path.resolve(here, '..', 'src', name),
    path.resolve(process.cwd(), 'src', name)
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return fs.readFileSync(candidate, 'utf8')
  }
  throw new Error('Cannot find src/' + name)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor<T>(fn: () => T | false | null | undefined, label: string, timeout = 2500): Promise<T> {
  const start = Date.now()
  let lastError: unknown = null
  while (Date.now() - start < timeout) {
    try {
      const value = fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(10)
  }
  throw new Error(
    'Timed out waiting for ' + label + (lastError ? ': ' + String(lastError) : '')
  )
}

interface FrameMock {
  orca: Record<string, unknown>
  calls: { name: string; input: any; options?: any }[]
  storage: Map<string, unknown>
  external: string[]
  copied: string[]
  emitPluginEvent(event: string, payload: unknown): void
  replaceDocument(text: string): void
  setHandler(name: string, handler: (input: any) => unknown): void
}

function createFrameMock(options: {
  meta?: unknown
  handlers?: Record<string, (input: any) => unknown>
  storage?: Record<string, unknown>
}): FrameMock {
  const calls: { name: string; input: any; options?: any }[] = []
  const storage = new Map<string, unknown>(Object.entries(options.storage ?? {}))
  const pluginListeners = new Map<string, ((payload: unknown) => void)[]>()
  const docListeners: ((doc: unknown) => void)[] = []
  const handlers = new Map<string, (input: any) => unknown>(Object.entries(options.handlers ?? {}))
  const external: string[] = []
  const copied: string[] = []
  let version = 1
  let documentText =
    options.meta === undefined
      ? '{}'
      : typeof options.meta === 'string'
        ? options.meta
        : JSON.stringify(options.meta)
  const orca = {
    api: { major: 1, minor: 10 },
    locale: 'en-US',
    host: { call: async () => ({}), has: () => false },
    on: () => ({ dispose() {} }),
    storage: {
      get: async (key: string) => (storage.has(key) ? storage.get(key) : null),
      set: async (key: string, value: unknown) => {
        storage.set(key, value)
      },
      delete: async (key: string) => {
        storage.delete(key)
      },
      keys: async () => [...storage.keys()],
      onDidChange: () => ({ dispose() {} })
    },
    settings: {
      get: async () => ({}),
      set: async () => {},
      onDidChange: () => ({ dispose() {} })
    },
    secrets: {
      get: async () => null,
      set: async () => {},
      delete: async () => {}
    },
    shell: {
      openExternal: async (url: string) => {
        external.push(url)
        return { opened: true }
      }
    },
    files: { saveAs: async () => ({ status: 'saved' }) },
    plugin: {
      request: async (name: string, input?: unknown, options?: unknown) => {
        calls.push({ name, input, options })
        const handler = handlers.get(name)
        if (!handler) throw new Error('unknown_method: ' + name)
        return await handler(input)
      },
      on: (event: string, handler: (payload: unknown) => void) => {
        const list = pluginListeners.get(event) ?? []
        list.push(handler)
        pluginListeners.set(event, list)
        return { dispose() {} }
      }
    },
    document:
      options.meta === undefined
        ? undefined
        : {
            get: async () => ({
              version,
              readOnly: true,
              content: { kind: 'text', text: documentText }
            }),
            onDidChange: (handler: (doc: unknown) => void) => {
              docListeners.push(handler)
              return { dispose() {} }
            },
            applyEdit: async () => null,
            session: async () => {
              throw new Error('not used')
            }
          }
  }
  return {
    orca,
    calls,
    storage,
    external,
    copied,
    emitPluginEvent(event, payload) {
      for (const listener of pluginListeners.get(event) ?? []) listener(payload)
    },
    replaceDocument(text) {
      documentText = text
      version += 1
      const doc = { version, readOnly: true, content: { kind: 'text', text } }
      for (const listener of docListeners) listener(doc)
    },
    setHandler(name, handler) {
      handlers.set(name, handler)
    }
  }
}

function loadFrame(
  htmlName: string,
  mock: FrameMock
): { window: any; document: Document; dom: JSDOM } {
  const html = readSrc(htmlName)
  const scriptSrcs = [...html.matchAll(/<script src="\.\/([^"]+)"/g)].map((match) => match[1])
  const stripped = html.replace(/<script[\s\S]*?<\/script>/g, '')
  const dom = new JSDOM(stripped, {
    url: 'https://plugin.local/' + htmlName,
    runScripts: 'outside-only',
    pretendToBeVisual: true
  })
  doms.push(dom)
  const win = dom.window as any
  win.Element.prototype.scrollIntoView = function scrollIntoView() {}
  win.orca = mock.orca
  Object.defineProperty(win.navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        mock.copied.push(text)
      }
    }
  })
  for (const scriptSrc of scriptSrcs) {
    win.eval(readSrc(scriptSrc))
  }
  return { window: win, document: dom.window.document, dom }
}

function mouse(win: any, type: string, options: Record<string, unknown> = {}): Event {
  return new win.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: 10, ...options })
}

function key(win: any, keyName: string, options: Record<string, unknown> = {}): Event {
  return new win.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...options })
}

function panelRows(document: Document): HTMLElement[] {
  return Array.from(document.querySelectorAll('.monaco-list-row')) as HTMLElement[]
}

function repoRowByName(document: Document, name: string): HTMLElement | null {
  return (
    panelRows(document).find(
      (row) => row.classList.contains('repo-row') && row.querySelector('.repo-name')?.textContent === name
    ) || null
  )
}

function wtRowById(document: Document, id: string): HTMLElement | null {
  return (
    panelRows(document).find((row) => row.classList.contains('wt-row') && row.dataset.wtId === id) || null
  )
}

function wtRowByName(document: Document, name: string): HTMLElement | null {
  return (
    panelRows(document).find(
      (row) => row.classList.contains('wt-row') && row.dataset.wtName === name
    ) || null
  )
}

function fileRowByName(document: Document, name: string, wtId?: string): HTMLElement | null {
  return (
    panelRows(document).find(
      (row) =>
        row.classList.contains('file-row') &&
        (!wtId || row.dataset.wtId === wtId) &&
        row.querySelector('.label-name')?.textContent === name
    ) || null
  )
}

function panelMenuItems(document: Document): HTMLElement[] {
  return Array.from(document.querySelectorAll('.context-view .action-menu-item')) as HTMLElement[]
}

function panelMenuItem(document: Document, label: string): HTMLElement | null {
  return (
    panelMenuItems(document).find((item) => item.textContent === label) ||
    panelMenuItems(document).find((item) => (item.textContent ?? '').includes(label)) ||
    null
  )
}

function actionLabel(root: ParentNode, title: string): HTMLElement | null {
  return root.querySelector(`.action-label[title="${title}"]`) as HTMLElement | null
}

function isActionDisabled(label: HTMLElement | null): boolean {
  if (!label) return false
  return (
    label.classList.contains('disabled') ||
    label.getAttribute('aria-disabled') === 'true' ||
    Boolean(label.closest('.action-item')?.classList.contains('disabled'))
  )
}

const HASH_MERGE = 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111'
const HASH_C3 = 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222'
const HASH_C2 = 'cccc3333cccc3333cccc3333cccc3333cccc3333'
const HASH_C1 = 'dddd4444dddd4444dddd4444dddd4444dddd4444'

function graphFixtureHandlers(state: { repoPaths: string[]; limitCalls: number[]; focus?: string }): Record<string, (input: any) => unknown> {
  const commits = [
    {
      hash: HASH_MERGE,
      parents: [HASH_C3, HASH_C2],
      subject: 'merge feature :rocket:',
      author: 'Alice',
      authorEmail: 'alice@example.com',
      authorDate: new Date(2026, 11, 25, 16, 31).getTime(),
      commitDate: new Date(2026, 11, 25, 16, 31).getTime(),
      refs: [
        { name: 'main', type: 'head', color: '#0085d9', fullName: 'refs/heads/main' },
        { name: 'origin/main', type: 'remote', color: '#d9008f', fullName: 'refs/remotes/origin/main' },
        { name: 'v1.0', type: 'tag', color: '#e8a33d', fullName: 'refs/tags/v1.0' }
      ],
      lane: 0,
      inputSwimlanes: [{ id: HASH_MERGE, color: '#0085d9' }],
      outputSwimlanes: [
        { id: HASH_C3, color: '#0085d9' },
        { id: HASH_C2, color: '#d9008f' }
      ],
      kind: 'HEAD',
      muted: false
    },
    {
      hash: HASH_C3,
      parents: [HASH_C1],
      subject: 'revert: old thing',
      author: 'Bob',
      authorEmail: 'bob@example.com',
      authorDate: new Date(2026, 11, 24, 11, 5).getTime(),
      commitDate: new Date(2026, 11, 24, 11, 5).getTime(),
      refs: [],
      lane: 0,
      inputSwimlanes: [
        { id: HASH_C3, color: '#0085d9' },
        { id: HASH_C2, color: '#d9008f' }
      ],
      outputSwimlanes: [
        { id: HASH_C1, color: '#0085d9' },
        { id: HASH_C2, color: '#d9008f' }
      ],
      kind: 'node',
      muted: false
    },
    {
      hash: HASH_C2,
      parents: [HASH_C1],
      subject: 'feat: side :bug:',
      author: 'Alice',
      authorEmail: 'alice@example.com',
      authorDate: new Date(2026, 11, 23, 9, 0).getTime(),
      commitDate: new Date(2026, 11, 23, 9, 0).getTime(),
      refs: [
        { name: 'stash@{0}', type: 'stash', color: '#8957e5', fullName: 'refs/stash' },
        { name: 'feature/x', type: 'branch', color: '#00d90a', fullName: 'refs/heads/feature/x' }
      ],
      lane: 0,
      inputSwimlanes: [
        { id: HASH_C1, color: '#0085d9' },
        { id: HASH_C2, color: '#d9008f' }
      ],
      outputSwimlanes: [
        { id: HASH_C1, color: '#0085d9' },
        { id: HASH_C1, color: '#d9008f' }
      ],
      kind: 'node',
      muted: false
    },
    {
      hash: HASH_C1,
      parents: [],
      subject: 'initial commit',
      author: 'Alice',
      authorEmail: 'alice@example.com',
      authorDate: new Date(2026, 11, 20, 8, 0).getTime(),
      commitDate: new Date(2026, 11, 20, 8, 0).getTime(),
      refs: [],
      lane: 0,
      inputSwimlanes: [{ id: HASH_C1, color: '#0085d9' }],
      outputSwimlanes: [],
      kind: 'node',
      muted: false
    }
  ]
  const detailFiles = [
    { path: 'src/a.ts', status: 'M', additions: 1, deletions: 1 },
    { path: 'README.md', status: 'A', additions: 1, deletions: 0 },
    { path: 'new.txt', status: 'U', additions: 1, deletions: 0 }
  ]
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 111..222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,2 +1,2 @@',
    ' context',
    '-old',
    '+new',
    'diff --git a/README.md b/README.md',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/README.md',
    '@@ -0,0 +1 @@',
    '+hello'
  ].join('\n')
  const stats = { files: 3, insertions: 2, deletions: 1 }
  return {
    'meta.workspaces': () => ({
      repos: [
        {
          key: 'local::p1',
          projectId: 'p1',
          name: 'demo',
          hostId: 'local',
          path: state.repoPaths[0],
          main: null,
          worktrees: [
            {
              id: 'w1',
              name: 'demo',
              path: state.repoPaths[0],
              branch: 'main',
              isMain: true,
              isActive: state.focus !== 'w2',
              hostId: 'local',
              state: null,
              repoKey: 'local::p1'
            },
            {
              id: 'w2',
              name: 'other',
              path: state.repoPaths[1],
              branch: 'feat/other',
              isMain: false,
              isActive: state.focus === 'w2',
              hostId: 'local',
              state: null,
              repoKey: 'local::p1'
            }
          ]
        }
      ],
      focusedWorkspaceId: 'w1'
    }),
    'graph.data': (input) => {
      if (input.limit) state.limitCalls.push(input.limit)
      return {
        repoKey: input.repoKey,
        repoName: input.repoName || 'demo',
        path: input.path,
        branch: 'main',
        detached: false,
        commits,
        truncated: true,
        uncommitted: { count: 2, date: new Date(2026, 11, 26, 10, 0).getTime() }
      }
    },
    'git.branches': () => ({
      branches: [
        { name: 'main', type: 'local', current: true },
        { name: 'feature/x', type: 'local', current: false },
        { name: 'origin/main', type: 'remote' },
        { name: 'v1.0', type: 'tag' }
      ]
    }),
    'graph.detail': (input) => ({
      hash: input.hash,
      parents: [HASH_C3, HASH_C2],
      subject: 'merge feature :rocket:',
      body: 'Fixes #12 and see https://example.com/docs.',
      author: 'Alice',
      authorEmail: 'alice@example.com',
      committer: 'Bob',
      committerEmail: 'bob@example.com',
      authorDate: new Date(2026, 11, 25, 16, 31).getTime(),
      commitDate: new Date(2026, 11, 25, 16, 31).getTime(),
      refs: [
        { name: 'main', type: 'head', color: '#0085d9' },
        { name: 'v1.0', type: 'tag', color: '#e8a33d' }
      ],
      files: detailFiles,
      patch,
      stats
    }),
    'graph.compare': (input) => ({
      from: input.from,
      to: input.to,
      files: detailFiles,
      patch,
      stats
    }),
    'graph.refsContaining': () => ({
      refs: [
        { name: 'main', type: 'branch', color: '#0085d9' },
        { name: 'origin/main', type: 'remote', color: '#d9008f' },
        { name: 'v1.0', type: 'tag', color: '#e8a33d' }
      ]
    }),
    'sc.openDiff': (input) => ({
      opened: true,
      path: `${REMOTE_FRAME_ROOT}/.orca-git-graph/diffs/${String(input.file).replace(/[\\/]/g, '_')}-x.orcdiff`
    }),
    'git.op': () => ({ ok: true, output: 'done' }),
    'git.userDetails': (input: any) => ({
      ok: true,
      userName: input && input.save ? input.userName : 'Alice',
      userEmail: input && input.save ? input.userEmail : 'alice@example.com',
      scope: input && input.scope === 'global' ? 'global' : 'local'
    }),
    'git.remotes': () => ({
      remotes: [{ name: 'origin', url: 'https://example.com/repo.git' }]
    }),
    'git.tagDetail': (input) => ({
      name: input.name,
      target: HASH_MERGE,
      message: 'Release 1.0',
      tagger: 'Alice',
      date: new Date(2026, 11, 25, 16, 31).getTime()
    }),
    'graph.terminal': () => ({ ok: true, terminalId: 't1' }),
    'file.open': () => ({ opened: true })
  }
}

const GRAPH_META = {
  repoKey: 'local::p1',
  workspaceId: 'w1',
  repoName: 'demo',
  hostId: 'local',
  path: 'C:/repo',
  branch: 'main'
}

test('Git Graph editor renders commits, refs, emoji, columns, tooltip and Find widget', async () => {
  const state = { repoPaths: ['C:/repo', 'C:/other'], limitCalls: [] as number[] }
  const mock = createFrameMock({
    meta: GRAPH_META,
    handlers: graphFixtureHandlers(state),
    storage: {
      'repoSettings:local::p1': {
        issueLink: { enabled: false, template: '' },
        pr: { enabled: false, template: '', baseBranch: 'main' },
        palette: null
      }
    }
  })
  const { window, document } = loadFrame('graph-legacy.html', mock)
  const rows = await waitFor(
    () => {
      const list = document.querySelectorAll('#commit-body tr.row')
      return list.length >= 5 ? list : null
    },
    'graph rows'
  )
  assert.equal(document.getElementById('repo-select')?.textContent, 'demo')
  assert.equal(document.getElementById('branches-select')?.textContent, 'Show All')
  assert.equal((document.getElementById('show-remote') as HTMLInputElement).checked, true)

  const uncommittedRow = document.querySelector('#commit-body tr.row.uncommitted') as HTMLElement
  assert.ok(uncommittedRow)
  assert.match(uncommittedRow.textContent ?? '', /Uncommitted Changes \(2\)/)
  assert.match(uncommittedRow.textContent ?? '', /26 Dec 2026 10:00/)

  const commitRows = Array.from(document.querySelectorAll('#commit-body tr.row.commit'))
  assert.equal(commitRows.length, 4)
  const first = commitRows[0] as HTMLElement
  assert.ok(first.classList.contains('current'))
  assert.match(first.textContent ?? '', /🔀 merge feature 🚀/)
  const revertRow = commitRows[1] as HTMLElement
  assert.match(revertRow.textContent ?? '', /⏪ revert: old thing/)
  assert.match(commitRows[2].textContent ?? '', /feat: side 🐛/)

  const pill = (cls: string) => document.querySelector(`.git-ref.${cls}`)
  assert.equal(pill('ref-head')?.textContent, 'main')
  assert.equal(pill('ref-remote')?.textContent, 'origin/main')
  assert.equal(pill('ref-tag')?.textContent, 'v1.0')
  assert.equal(pill('ref-stash')?.textContent, 'stash@{0}')
  assert.equal(pill('ref-head')?.textContent, 'main')
  assert.ok(first.textContent?.includes('25 Dec 2026 16:31'))
  assert.ok(first.textContent?.includes('Alice'))
  assert.ok(first.textContent?.includes(HASH_MERGE.slice(0, 8)))

  assert.ok(first.querySelector('svg.graph-svg path.line'), 'merge row draws graph paths')
  const currentCircle = first.querySelector('svg.graph-svg circle.node.current')
  assert.ok(currentCircle)
  assert.equal(currentCircle?.getAttribute('stroke-width'), '2')
  assert.ok(rows.length >= 5)

  const loadMore = document.querySelector('.load-more') as HTMLButtonElement
  assert.equal(loadMore.textContent, 'Load More Commits')
  loadMore.click()
  await waitFor(() => state.limitCalls.includes(200), 'Load More Commits limit')

  // Tooltip on graph node hover.
  const graphCell = first.querySelector('td.col-graph') as HTMLElement
  graphCell.dispatchEvent(mouse(window, 'mouseenter'))
  await sleep(260)
  const tooltip = document.getElementById('tooltip') as HTMLElement
  await waitFor(() => !tooltip.hidden && /Remote branches/.test(tooltip.textContent ?? ''), 'tooltip refs')
  assert.match(tooltip.textContent ?? '', /Branches: main|HEAD/)
  assert.match(tooltip.textContent ?? '', /Remote branches: origin\/main/)
  assert.match(tooltip.textContent ?? '', /Tags: v1\.0/)
  graphCell.dispatchEvent(mouse(window, 'mouseleave'))
  assert.equal(tooltip.hidden, true)

  // Find widget (Ctrl/Cmd+F) searches message/date/author/hash/branch/tag.
  document.dispatchEvent(key(window, 'f', { ctrlKey: true }))
  const findBar = document.getElementById('find-bar') as HTMLElement
  const findInput = document.getElementById('find-input') as HTMLInputElement
  assert.equal(findBar.hidden, false)
  assert.equal(document.activeElement, findInput)
  findInput.value = 'side'
  findInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  const marks = await waitFor(
    () => {
      const list = document.querySelectorAll('#commit-body mark.find-match')
      return list.length > 0 ? list : null
    },
    'find marks'
  )
  assert.equal(marks[0].textContent, 'side')
  assert.equal(marks[0].classList.contains('current'), true)
  assert.match(document.getElementById('find-count')?.textContent ?? '', /^1 of \d+$/)

  for (const query of ['25 Dec 2026', 'Alice', HASH_C1.slice(0, 8), 'feature/x']) {
    findInput.value = query
    findInput.dispatchEvent(new window.Event('input', { bubbles: true }))
    await waitFor(() => document.querySelector('#commit-body mark.find-match'), 'mark for ' + query)
  }
  findInput.value = 'Alice'
  findInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  await waitFor(() => document.querySelectorAll('#commit-body mark.find-match').length >= 2, 'author marks')
  const beforeIndex = document.getElementById('find-count')?.textContent
  findInput.dispatchEvent(key(window, 'Enter'))
  await sleep(10)
  assert.notEqual(document.getElementById('find-count')?.textContent, beforeIndex)

  findInput.dispatchEvent(key(window, 'Escape'))
  await sleep(20)
  assert.equal(findBar.hidden, true)
  assert.equal(document.querySelectorAll('#commit-body mark.find-match').length, 0)
})

test('Git Graph editor shows commit details, diff, issue links, compared commits and uncommitted changes', async () => {
  const state = { repoPaths: ['C:/repo', 'C:/other'], limitCalls: [] as number[] }
  const mock = createFrameMock({
    meta: GRAPH_META,
    handlers: graphFixtureHandlers(state),
    storage: {
      'repoSettings:local::p1': {
        issueLink: { enabled: true, template: 'https://issues.example/{issue}' },
        pr: { enabled: false, template: '', baseBranch: 'main' },
        palette: null
      }
    }
  })
  const { window, document } = loadFrame('graph-legacy.html', mock)
  const commitRows = await waitFor(
    () => {
      const list = document.querySelectorAll('#commit-body tr.row.commit')
      return list.length === 4 ? list : null
    },
    'commit rows'
  ) as unknown as HTMLElement[]

  const rowFor = (hash: string) =>
    document.querySelector(`#commit-body tr.row.commit[data-hash="${hash}"]`) as HTMLElement
  const inlineFor = (target: string) =>
    document.querySelector(`#commit-body tr.inline-detail-row[data-target="${target}"]`) as HTMLElement | null

  // Single click expands commit details inline directly under the clicked row (no right-side panel).
  rowFor(HASH_MERGE).dispatchEvent(mouse(window, 'click'))
  const commitInline = await waitFor(
    () => {
      const row = inlineFor(HASH_MERGE)
      return row && row.querySelector('.changed-files-tree') ? row : null
    },
    'inline commit detail'
  )
  assert.equal(document.getElementById('detail'), null, 'right-side detail panel removed')
  assert.equal(commitInline.parentElement?.id, 'commit-body')
  assert.equal(
    (commitInline.previousElementSibling as HTMLElement).dataset.hash,
    HASH_MERGE,
    'inline row sits directly under the clicked commit row'
  )
  const inlineText = commitInline.textContent ?? ''
  for (const expected of [
    'Commit',
    HASH_MERGE,
    'Parents',
    HASH_C3.slice(0, 8),
    'Author',
    'Alice <alice@example.com>',
    'Committer',
    'Bob <bob@example.com>',
    'Date',
    'Fri Dec 25 2026 16:31:00 GMT',
    'merge feature',
    'Files Changed (3)',
    '3 files changed, +2 −1'
  ]) {
    assert.ok(inlineText.includes(expected), 'inline commit detail missing ' + expected)
  }
  assert.equal(commitInline.querySelectorAll('.diff-line').length, 0, 'no inline diff inside graph details')
  assert.ok(commitInline.querySelector('.changed-dir-row .tree-name')?.textContent === 'src')
  assert.ok(commitInline.querySelector('.changed-dir-row .folder-icon svg'))
  const srcFileRow = commitInline.querySelector('.changed-file-row[data-path="src/a.ts"]') as HTMLElement
  assert.ok(srcFileRow)
  assert.match(srcFileRow.textContent ?? '', /\ba\.ts\b/)
  assert.equal(srcFileRow.querySelector('.file-path')?.getAttribute('title'), 'src/a.ts')
  assert.match(srcFileRow.querySelector('.file-stats')?.textContent ?? '', /\+1\|-1/)
  const parentLinks = Array.from(commitInline.querySelectorAll('.parent-link')) as HTMLButtonElement[]
  assert.deepEqual(
    parentLinks.map((link) => link.textContent),
    [HASH_C3, HASH_C2],
    'inline commit details show full clickable parent hashes'
  )
  const mailtoLinks = Array.from(commitInline.querySelectorAll('a.mailto-link')) as HTMLAnchorElement[]
  assert.deepEqual(
    mailtoLinks.map((link) => link.textContent),
    ['alice@example.com', 'bob@example.com']
  )
  assert.equal(mailtoLinks[0].getAttribute('href'), 'mailto:alice%40example.com')
  assert.ok(commitInline.querySelector('.file-actions .viewed-toggle.action-icon'))
  assert.ok(commitInline.querySelector('.changed-file-row[data-path="README.md"]'))
  assert.ok(commitInline.querySelector('.changed-file-row[data-path="new.txt"]'))
  const selectedRow = rowFor(HASH_MERGE)
  assert.ok(selectedRow.classList.contains('selected'))

  // Issue link and plain URL in the commit body are clickable.
  const links = Array.from(commitInline.querySelectorAll('.detail-message-body a')) as HTMLAnchorElement[]
  assert.ok(links.some((link) => link.textContent === '#12' && link.href === 'https://issues.example/12'))
  const urlLink = links.find((link) => link.textContent === 'https://example.com/docs')
  assert.ok(urlLink)
  urlLink?.dispatchEvent(mouse(window, 'click'))
  await waitFor(() => mock.external.includes('https://example.com/docs'), 'external URL open')

  // Code Review viewed toggle persists and updates the counter in the inline row.
  const viewedToggle = commitInline.querySelector('.viewed-toggle') as HTMLButtonElement
  viewedToggle.click()
  await waitFor(
    () => {
      const stored = mock.storage.get('review:local::p1:' + HASH_MERGE) as Record<string, number> | undefined
      return stored && stored['src/a.ts'] > 0
    },
    'review state persisted'
  )
  await waitFor(() => /1 of 3 viewed/.test(inlineFor(HASH_MERGE)?.textContent ?? ''), 'viewed count')

  // Clicking the same commit row again collapses the inline expansion; clicking again reopens it.
  rowFor(HASH_MERGE).dispatchEvent(mouse(window, 'click'))
  await waitFor(() => !inlineFor(HASH_MERGE), 'inline detail collapses')
  rowFor(HASH_MERGE).dispatchEvent(mouse(window, 'click'))
  await waitFor(
    () => inlineFor(HASH_MERGE)?.querySelector('.changed-files-tree'),
    'inline detail reopens'
  )

  // Clicking a changed file opens a new Git Diff editor tab with the commit parent -> commit descriptor.
  mock.calls.length = 0
  ;(inlineFor(HASH_MERGE)!.querySelector('.changed-file-row[data-path="src/a.ts"]') as HTMLElement).click()
  await waitFor(
    () => mock.calls.some((call) => call.name === 'sc.openDiff' && call.input.file === 'src/a.ts'),
    'commit file diff open request'
  )
  const commitDiffCall = mock.calls.find(
    (call) => call.name === 'sc.openDiff' && call.input.file === 'src/a.ts'
  )
  assert.equal(commitDiffCall?.input.workspaceId, 'w1')
  assert.equal(commitDiffCall?.input.repoKey, 'local::p1')
  assert.equal(commitDiffCall?.input.repoName, 'demo')
  assert.equal(commitDiffCall?.input.path, 'C:/repo')
  assert.equal(commitDiffCall?.input.staged, false)
  assert.equal(commitDiffCall?.input.base, HASH_C3, 'first parent is the base revision')
  assert.equal(commitDiffCall?.input.commit, HASH_MERGE)
  assert.equal(commitDiffCall?.input.hostId, 'local')
  const diffToast = document.getElementById('toast') as HTMLElement
  await waitFor(() => /Opened diff in editor: src\/a\.ts/.test(diffToast.textContent ?? ''), 'diff open toast')

  // Ctrl/Cmd-click a second commit opens Compare inline (no right-side panel).
  rowFor(HASH_C3).dispatchEvent(mouse(window, 'click'))
  await waitFor(() => inlineFor(HASH_C3), 'second inline detail')
  await waitFor(
    () => mock.calls.some((call) => call.name === 'graph.detail' && call.input.hash === HASH_C3),
    'second detail request'
  )
  rowFor(HASH_C2).dispatchEvent(mouse(window, 'click', { ctrlKey: true }))
  await waitFor(() => !document.getElementById('compare-bar')?.hidden, 'compare bar')
  const compareCall = mock.calls.find((call) => call.name === 'graph.compare')
  assert.equal(compareCall?.input.path, 'C:/repo')
  assert.equal(compareCall?.input.from, HASH_C3)
  assert.equal(compareCall?.input.to, HASH_C2)
  assert.equal(compareCall?.input.hostId, 'local')
  assert.match(document.getElementById('compare-label')?.textContent ?? '', /Compare bbbb2222 ↔ cccc3333/)
  const compareInline = await waitFor(
    () => {
      const row = inlineFor(HASH_C2)
      return row && /Compare bbbb2222 ↔ cccc3333/.test(row.textContent ?? '') ? row : null
    },
    'inline compare detail'
  )
  assert.match(compareInline.textContent ?? '', /Files Changed \(3\)/)
  assert.equal(compareInline.querySelectorAll('.diff-line').length, 0)
  mock.calls.length = 0
  ;(compareInline.querySelector('.changed-file-row[data-path="README.md"]') as HTMLElement).click()
  await waitFor(
    () => mock.calls.some((call) => call.name === 'sc.openDiff' && call.input.file === 'README.md'),
    'compare file diff request'
  )
  const compareDiffCall = mock.calls.find((call) => call.name === 'sc.openDiff')
  assert.equal(compareDiffCall?.input.base, HASH_C3)
  assert.equal(compareDiffCall?.input.commit, HASH_C2)
  ;(document.getElementById('compare-close') as HTMLButtonElement).click()
  await sleep(20)
  assert.equal(document.getElementById('compare-bar')?.hidden, true)
  await waitFor(() => !inlineFor(HASH_C2), 'compare inline row cleared')

  // Uncommitted changes vs HEAD expand inline; file click opens the working-tree diff descriptor.
  mock.calls.length = 0
  ;(document.querySelector('#commit-body tr.row.uncommitted') as HTMLElement).dispatchEvent(
    mouse(window, 'click')
  )
  await waitFor(
    () => mock.calls.some((call) => call.name === 'graph.compare' && call.input.to === 'uncommitted'),
    'uncommitted compare'
  )
  const uncommittedCall = mock.calls.find((call) => call.name === 'graph.compare')
  assert.equal(uncommittedCall?.input.from, HASH_MERGE)
  const uncommittedInline = await waitFor(
    () => {
      const row = inlineFor('uncommitted')
      return row && /Uncommitted Changes/.test(row.textContent ?? '') && /new\.txt/.test(row.textContent ?? '')
        ? row
        : null
    },
    'uncommitted inline detail'
  )
  mock.calls.length = 0
  ;(uncommittedInline.querySelector('.changed-file-row[data-path="new.txt"]') as HTMLElement).click()
  await waitFor(
    () => mock.calls.some((call) => call.name === 'sc.openDiff' && call.input.file === 'new.txt'),
    'uncommitted file diff request'
  )
  const uncommittedDiffCall = mock.calls.find((call) => call.name === 'sc.openDiff')
  assert.equal(uncommittedDiffCall?.input.staged, false)
  assert.equal(uncommittedDiffCall?.input.base, undefined)
  assert.equal(uncommittedDiffCall?.input.commit, undefined)
  // Context menu on a commit row triggers git operations.
  mock.calls.length = 0
  rowFor(HASH_C2).dispatchEvent(mouse(window, 'contextmenu', { clientX: 80, clientY: 90 }))
  const menu = document.querySelector('#menu-layer .menu') as HTMLElement
  assert.ok(menu)
  const labels = Array.from(menu.querySelectorAll('.menu-item')).map((item) => item.textContent)
  for (const expected of [
    'Checkout Commit',
    'Cherry Pick Commit',
    'Revert Commit',
    'Merge Commit into Current Branch',
    'Drop Commit',
    'Create Branch at Commit...',
    'Add Tag at Commit...',
    'Copy Commit Hash'
  ]) {
    assert.ok(labels.includes(expected), 'commit menu missing ' + expected)
  }
  const cherryPick = Array.from(menu.querySelectorAll('.menu-item')).find(
    (item) => item.textContent === 'Cherry Pick Commit'
  ) as HTMLButtonElement
  cherryPick.click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) => call.name === 'git.op' && call.input.action === 'cherry-pick' && call.input.hash === HASH_C2
      ),
    'cherry-pick request'
  )

  // Context menu on ref pills.
  const tagPill = document.querySelector('.git-ref.ref-tag') as HTMLElement
  tagPill.dispatchEvent(mouse(window, 'contextmenu', { clientX: 40, clientY: 40 }))
  const tagMenuLabels = Array.from(document.querySelectorAll('#menu-layer .menu-item')).map(
    (item) => item.textContent
  )
  assert.ok(tagMenuLabels.includes('View Tag Details'))
  assert.ok(tagMenuLabels.includes('Push Tag...'))
  assert.ok(tagMenuLabels.includes('Delete Tag'))
  ;(
    Array.from(document.querySelectorAll('#menu-layer .menu-item')).find(
      (item) => item.textContent === 'View Tag Details'
    ) as HTMLButtonElement
  ).click()
  await waitFor(() => /Release 1\.0/.test(document.querySelector('.modal')?.textContent ?? ''), 'tag details modal')
  assert.match(document.querySelector('.modal')?.textContent ?? '', /Tag: v1\.0/)
  ;(document.querySelector('.modal .dialog-btn') as HTMLButtonElement).click()

  const headPill = document.querySelector('.git-ref.ref-head') as HTMLElement
  headPill.dispatchEvent(mouse(window, 'contextmenu', { clientX: 40, clientY: 40 }))
  const branchMenu = Array.from(document.querySelectorAll('#menu-layer .menu-item')) as HTMLButtonElement[]
  const branchLabels = branchMenu.map((item) => item.textContent)
  for (const expected of [
    'Checkout Branch',
    'Create Branch...',
    'Merge into Current Branch',
    'Pull',
    'Push',
    'Fetch',
    'Rename Branch...',
    'Delete Branch',
    'Reset Branch to Commit...',
    'Copy Branch Name'
  ]) {
    assert.ok(branchLabels.includes(expected), 'branch menu missing ' + expected)
  }
  assert.equal(branchMenu.find((item) => item.textContent === 'Delete Branch')?.disabled, true)
  branchMenu.find((item) => item.textContent === 'Copy Branch Name')?.click()
  await waitFor(() => mock.copied.includes('main'), 'copy branch name')

  const stashPill = document.querySelector('.git-ref.ref-stash') as HTMLElement
  stashPill.dispatchEvent(mouse(window, 'contextmenu', { clientX: 40, clientY: 40 }))
  const stashLabels = Array.from(document.querySelectorAll('#menu-layer .menu-item')).map(
    (item) => item.textContent
  )
  for (const expected of [
    'Apply Stash',
    'Pop Stash',
    'Create Branch From Stash...',
    'Drop Stash',
    'Copy Stash Name'
  ]) {
    assert.ok(stashLabels.includes(expected), 'stash menu missing ' + expected)
  }

  // Uncommitted row context menu: Clean requires confirmation.
  mock.calls.length = 0
  ;(document.querySelector('#commit-body tr.row.uncommitted') as HTMLElement).dispatchEvent(
    mouse(window, 'contextmenu', { clientX: 60, clientY: 70 })
  )
  const uncommittedLabels = Array.from(document.querySelectorAll('#menu-layer .menu-item')).map(
    (item) => item.textContent
  )
  for (const expected of ['Compare with HEAD', 'Stash Changes...', 'Clean Untracked Files', 'Reset Hard (Discard All Changes)']) {
    assert.ok(uncommittedLabels.includes(expected), 'uncommitted menu missing ' + expected)
  }
  ;(
    Array.from(document.querySelectorAll('#menu-layer .menu-item')).find(
      (item) => item.textContent === 'Clean Untracked Files'
    ) as HTMLButtonElement
  ).click()
  await waitFor(() => /Remove all untracked files/.test(document.querySelector('.modal')?.textContent ?? ''), 'clean confirm')
  ;(document.querySelector('.modal .dialog-btn.danger') as HTMLButtonElement).click()
  await waitFor(
    () => mock.calls.some((call) => call.name === 'git.op' && call.input.action === 'clean'),
    'clean request'
  )
})

test('Git Graph file clicks send remote real workspaceId commit descriptors and show visible toasts for real vs synthetic ids', async () => {
  const state = { repoPaths: ['C:/repo', 'C:/other'], limitCalls: [] as number[] }
  const remoteMeta = {
    ...GRAPH_META,
    workspaceId: '2cf::/remote/sample/workspace/sample-workspace/sample-repo',
    hostId: 'runtime:env-1',
    path: '/remote/sample/workspace/sample-workspace/sample-repo'
  }
  const baseHandlers = graphFixtureHandlers(state)
  const handlers = {
    ...baseHandlers,
    'sc.openDiff': (input: any) => {
      if (String(input.workspaceId).startsWith('remote-worktree:')) {
        return {
          opened: true,
          path: '/local/.orca-git-graph/diffs/x.orcdiff',
          bridged: true,
          visible: true
        }
      }
      return { opened: true, path: '/remote/.orca-git-graph/diffs/x.orcdiff' }
    }
  }
  const mock = createFrameMock({ meta: remoteMeta, handlers })
  const { window, document } = loadFrame('graph-legacy.html', mock)
  await waitFor(() => document.querySelectorAll('#commit-body tr.row.commit').length === 4, 'graph rows')
  ;(document.querySelector(`#commit-body tr.row.commit[data-hash="${HASH_MERGE}"]`) as HTMLElement).dispatchEvent(
    mouse(window, 'click')
  )
  await waitFor(() => document.querySelector('.inline-detail .changed-files-tree'), 'inline tree')
  ;(document.querySelector('.changed-file-row[data-path="src/a.ts"]') as HTMLElement).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'sc.openDiff'), 'remote commit diff open')
  const call = mock.calls.find((c) => c.name === 'sc.openDiff')
  assert.equal(call?.input.workspaceId, remoteMeta.workspaceId)
  assert.equal(call?.input.hostId, 'runtime:env-1')
  assert.equal(call?.input.base, HASH_C3)
  assert.equal(call?.input.commit, HASH_MERGE)
  const toast = document.getElementById('toast') as HTMLElement
  await waitFor(
    () => /Opened diff in editor: src\/a\.ts/.test(toast.textContent ?? '') && /remote worktree/.test(toast.textContent ?? ''),
    'remote diff toast note'
  )
  assert.equal(toast.hidden, false)
  toast.click()
  assert.equal(toast.hidden, true)

  // Synthetic/unregistered remote workspace id: Graph/Diff bridges locally and
  // shows visible success feedback instead of the old unsupported error.
  const syntheticMock = createFrameMock({
    meta: { ...remoteMeta, workspaceId: 'remote-worktree:host::/remote/ui-manager' },
    handlers
  })
  const syntheticRequests = syntheticMock.calls
  const second = loadFrame('graph-legacy.html', syntheticMock)
  await waitFor(() => second.document.querySelectorAll('#commit-body tr.row.commit').length === 4, 'second graph rows')
  ;(
    second.document.querySelector(`#commit-body tr.row.commit[data-hash="${HASH_MERGE}"]`) as HTMLElement
  ).dispatchEvent(mouse(second.window, 'click'))
  await waitFor(() => second.document.querySelector('.inline-detail .changed-files-tree'), 'second inline tree')
  ;(second.document.querySelector('.changed-file-row[data-path="src/a.ts"]') as HTMLElement).click()
  const secondToast = second.document.getElementById('toast') as HTMLElement
  await waitFor(
    () =>
      /Opened diff in editor: src\/a\.ts/.test(secondToast.textContent ?? '') &&
      !/remote worktree/.test(secondToast.textContent ?? ''),
    'synthetic diff bridged success toast'
  )
  assert.equal(secondToast.hidden, false)
  assert.equal(secondToast.classList.contains('error'), false)
  const syntheticCall = syntheticRequests.find((call) => call.name === 'sc.openDiff')
  assert.equal(syntheticCall?.input.workspaceId, 'remote-worktree:host::/remote/ui-manager')
  assert.equal(syntheticCall?.input.hostId, 'runtime:env-1')
  assert.equal(syntheticCall?.input.base, HASH_C3)
  assert.equal(syntheticCall?.input.commit, HASH_MERGE)
})
test('Git Graph settings, columns, branch filter, shortcuts and repo switching work', async () => {
  const state = { repoPaths: ['C:/repo', 'C:/other'], limitCalls: [] as number[] }
  const mock = createFrameMock({ meta: GRAPH_META, handlers: graphFixtureHandlers(state) })
  const { window, document } = loadFrame('graph-legacy.html', mock)
  await waitFor(() => document.querySelectorAll('#commit-body tr.row.commit').length === 4, 'graph rows')

  // Repository Settings widget.
  ;(document.getElementById('settings-btn') as HTMLButtonElement).click()
  const modalText = await waitFor(
    () => {
      const modal = document.querySelector('.modal')
      return modal && /origin/.test(modal.textContent ?? '') ? modal.textContent ?? '' : null
    },
    'settings modal with remotes'
  )
  for (const section of [
    'Repository Settings',
    'Remotes',
    'Issue Linking',
    'Pull Request Creation',
    'Columns',
    'Graph Style & Colors',
    'Export Configuration',
    'https://example.com/repo.git'
  ]) {
    assert.ok(modalText.includes(section), 'settings missing ' + section)
  }
  // Add a remote from the settings widget.
  const remoteInputs = Array.from(document.querySelectorAll('.remote-form input')) as HTMLInputElement[]
  const newName = remoteInputs.find((input) => input.placeholder === 'Remote name') as HTMLInputElement
  const newUrl = remoteInputs.find((input) => input.placeholder === 'Remote URL') as HTMLInputElement
  newName.value = 'upstream'
  newUrl.value = 'https://example.com/upstream.git'
  ;(
    Array.from(document.querySelectorAll('.modal .small-btn')).find(
      (btn) => btn.textContent === 'Add Remote'
    ) as HTMLButtonElement
  ).click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) =>
          call.name === 'git.op' &&
          call.input.action === 'add-remote' &&
          call.input.name === 'upstream' &&
          call.input.url === 'https://example.com/upstream.git'
      ),
    'add remote request'
  )
  // Palette selector persists a custom palette.
  const paletteSelect = document.querySelector('.modal select') as HTMLSelectElement
  paletteSelect.value = 'custom'
  paletteSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
  await waitFor(
    () => {
      const saved = mock.storage.get('repoSettings:local::p1') as { palette?: string[] } | undefined
      return Boolean(saved && Array.isArray(saved.palette) && saved.palette.length === 8)
    },
    'custom palette saved'
  )
  ;(document.querySelector('.modal .dialog-btn') as HTMLButtonElement).click()

  // Columns: hide Date through header context menu and persist; resize a column.
  const tableHead = document.getElementById('table-head') as HTMLElement
  tableHead.dispatchEvent(mouse(window, 'contextmenu', { clientX: 300, clientY: 30 }))
  const hideDate = Array.from(document.querySelectorAll('#menu-layer .menu-item')).find(
    (item) => item.textContent === 'Hide Date Column'
  ) as HTMLButtonElement
  assert.ok(hideDate)
  hideDate.click()
  assert.equal(document.getElementById('commit-table')?.classList.contains('hide-date'), true)
  await waitFor(
    () => {
      const saved = mock.storage.get('columns:local::p1') as { hidden?: Record<string, boolean> } | undefined
      return Boolean(saved && saved.hidden && saved.hidden.date === true)
    },
    'hidden column persisted'
  )
  const resizer = document.querySelector('.col-resizer[data-col="author"]') as HTMLElement
  resizer.dispatchEvent(mouse(window, 'mousedown', { clientX: 100 }))
  document.dispatchEvent(mouse(window, 'mousemove', { clientX: 140 }))
  document.dispatchEvent(mouse(window, 'mouseup', { clientX: 140 }))
  await waitFor(
    () => {
      const saved = mock.storage.get('columns:local::p1') as { widths?: Record<string, number> } | undefined
      return Boolean(saved && saved.widths && saved.widths.author === 130)
    },
    'resized column persisted'
  )
  // Restore Date column via header menu.
  tableHead.dispatchEvent(mouse(window, 'contextmenu', { clientX: 300, clientY: 30 }))
  ;(
    Array.from(document.querySelectorAll('#menu-layer .menu-item')).find(
      (item) => item.textContent === 'Show Date Column'
    ) as HTMLButtonElement
  ).click()
  assert.equal(document.getElementById('commit-table')?.classList.contains('hide-date'), false)

  // Branches filter: selected branch, custom glob, Show All.
  ;(document.getElementById('branches-select') as HTMLButtonElement).click()
  const branchPanel = await waitFor(() => document.querySelector('.branches-panel'), 'branches panel')
  const featureRow = Array.from(branchPanel.querySelectorAll('.branch-row')).find((row) =>
    (row.textContent ?? '').includes('feature/x')
  ) as HTMLElement
  featureRow.click()
  await waitFor(
    () => document.getElementById('branches-select')?.textContent === 'feature/x',
    'selected branch label'
  )
  const visibleHashes = () =>
    Array.from(document.querySelectorAll('#commit-body tr.row.commit')).map((row) =>
      row.getAttribute('data-hash')
    )
  assert.deepEqual(visibleHashes(), [HASH_C2, HASH_C1])
  const globInput = branchPanel.querySelector('.glob-row input') as HTMLInputElement
  globInput.value = 'feature/*'
  ;(branchPanel.querySelector('.glob-row .small-btn') as HTMLButtonElement).click()
  await waitFor(
    () => (document.getElementById('branches-select')?.textContent ?? '').startsWith('Custom:'),
    'glob label'
  )
  assert.deepEqual(visibleHashes(), [HASH_C2, HASH_C1])
  ;(
    Array.from(branchPanel.querySelectorAll('.branch-row')).find(
      (row) => (row.textContent ?? '').includes('Show All')
    ) as HTMLElement
  ).click()
  await waitFor(() => visibleHashes().length === 4, 'show all branches')
  ;(document.getElementById('branches-select') as HTMLButtonElement).click()

  // Hide remote pills with Show Remote Branches unchecked.
  const remoteCheckbox = document.getElementById('show-remote') as HTMLInputElement
  remoteCheckbox.checked = false
  remoteCheckbox.dispatchEvent(new window.Event('change', { bubbles: true }))
  assert.equal(document.querySelectorAll('.git-ref.ref-remote').length, 0)
  remoteCheckbox.checked = true
  remoteCheckbox.dispatchEvent(new window.Event('change', { bubbles: true }))
  await waitFor(() => document.querySelectorAll('.git-ref.ref-remote').length > 0, 'remote pills restored')

  // Keyboard shortcuts: H locate HEAD, R refresh, S stash dialog, Shift+S staged stash.
  const toast = document.getElementById('toast') as HTMLElement
  document.dispatchEvent(key(window, 'h'))
  await waitFor(() => !toast.hidden && /Located HEAD/.test(toast.textContent ?? ''), 'H shortcut toast')
  mock.calls.length = 0
  document.dispatchEvent(key(window, 'R'))
  await waitFor(() => mock.calls.some((call) => call.name === 'graph.data'), 'R shortcut refresh')
  document.dispatchEvent(key(window, 's'))
  const stashModal = await waitFor(
    () => {
      const modal = document.querySelector('.modal')
      return modal && /Stash Uncommitted Changes/.test(modal.textContent ?? '') ? modal : null
    },
    'stash dialog'
  )
  assert.ok(stashModal.querySelector('input[type="checkbox"]'))
  ;(stashModal.querySelector('.dialog-btn') as HTMLButtonElement).click() // Cancel
  mock.calls.length = 0
  document.dispatchEvent(key(window, 'S', { shiftKey: true }))
  await waitFor(
    () =>
      mock.calls.some(
        (call) =>
          call.name === 'git.op' &&
          call.input.action === 'stash' &&
          call.input.stagedOnly === true
      ),
    'Shift+S stash staged'
  )

  // Terminal, fetch and refresh buttons.
  mock.calls.length = 0
  ;(document.getElementById('terminal-btn') as HTMLButtonElement).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'graph.terminal'), 'terminal request')
  ;(document.getElementById('fetch-btn') as HTMLButtonElement).click()
  await waitFor(
    () => mock.calls.some((call) => call.name === 'git.op' && call.input.action === 'fetch'),
    'fetch request'
  )

  // Repository dropdown switches the graph's target repository.
  ;(document.getElementById('repo-select') as HTMLButtonElement).click()
  const repoItems = Array.from(document.querySelectorAll('#menu-layer .menu-item')) as HTMLButtonElement[]
  const otherRepo = repoItems.find((item) => (item.textContent ?? '').includes('other'))
  assert.ok(otherRepo, 'repo dropdown lists other worktree')
  mock.calls.length = 0
  otherRepo?.click()
  await waitFor(
    () =>
      mock.calls.some((call) => call.name === 'graph.data' && call.input.path === 'C:/other'),
    'switch repository request'
  )

  // Worker meta.changed event refreshes the graph.
  mock.calls.length = 0
  mock.emitPluginEvent('meta.changed', {})
  await waitFor(() => mock.calls.some((call) => call.name === 'graph.data'), 'meta.changed refresh')
})

function panelFixture() {
  const state = { focused: 'w2' }
  let commitCount = 0
  const handlers: Record<string, (input: any) => unknown> = {
    'meta.workspaces': () => ({
      repos: [
        {
          key: 'local::p1',
          projectId: 'p1',
          name: 'alpha',
          hostId: 'local',
          path: 'D:/alpha',
          main: null,
          worktrees: [
            {
              id: 'w1',
              name: 'alpha',
              path: 'D:/alpha',
              branch: 'main',
              isMain: true,
              isActive: state.focused === 'w1',
              hostId: 'local',
              state: null,
              repoKey: 'local::p1'
            },
            {
              id: 'w2',
              name: 'feature-work',
              path: 'C:/ws/alpha/feature',
              branch: 'feature',
              isMain: false,
              isActive: state.focused === 'w2',
              hostId: 'local',
              state: null,
              repoKey: 'local::p1'
            }
          ]
        },
        {
          key: 'local::p2',
          projectId: 'p2',
          name: 'beta',
          hostId: 'local',
          path: 'D:/beta',
          main: null,
          worktrees: [
            {
              id: 'w3',
              name: 'beta',
              path: 'D:/beta',
              branch: null,
              isMain: true,
              isActive: state.focused === 'w3',
              hostId: 'local',
              state: null,
              repoKey: 'local::p2'
            }
          ]
        }
      ],
      focusedWorkspaceId: state.focused
    }),
    'sc.data': (input) => {
      if (input.workspaceId === 'w1') {
        return {
          repoKey: 'local::p1',
          path: 'D:/alpha',
          branch: 'main',
          detached: false,
          head: '1111111111111111111111111111111111111111',
          upstream: 'origin/main',
          ahead: 1,
          behind: 2,
          changes: [
            { path: 'src/a.ts', index: 'M', worktree: ' ' },
            { path: 'README.md', index: ' ', worktree: 'M' },
            { path: 'new.txt', index: '?', worktree: '?' },
            { path: 'gone.txt', index: ' ', worktree: 'D' },
            { path: 'renamed.txt', index: 'R', worktree: ' ', origPath: 'old.txt' },
            { path: 'added.ts', index: 'A', worktree: ' ' }
          ]
        }
      }
      if (input.workspaceId === 'w2') {
        return {
          repoKey: 'local::p1',
          path: 'C:/ws/alpha/feature',
          branch: 'feature',
          detached: false,
          head: '2222222222222222222222222222222222222222',
          upstream: null,
          ahead: 0,
          behind: 0,
          changes: [{ path: 'dir/sub/file.ts', index: ' ', worktree: 'M' }]
        }
      }
      return {
        repoKey: 'local::p2',
        path: 'D:/beta',
        branch: null,
        detached: true,
        head: '53389714abcdefabcdefabcdefabcdefabcdef',
        upstream: null,
        ahead: 0,
        behind: 0,
        changes: []
      }
    },
    'sc.commit': (input) => {
      commitCount += 1
      return { committed: true, hash: String(commitCount).repeat(40) }
    },
    'sc.stage': () => ({ ok: true }),
    'sc.unstage': () => ({ ok: true }),
    'sc.discard': () => ({ ok: true }),
    'sc.diff': (input) => {
      if (input.file === 'new.txt') {
        return {
          path: 'new.txt',
          staged: false,
          status: 'U',
          oldText: null,
          newText: 'fresh line\n',
          patch:
            'diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+fresh line\n'
        }
      }
      const staged = Boolean(input.staged)
      return {
        path: input.file,
        staged,
        status: 'M',
        oldText: 'old line\n',
        newText: staged ? 'new staged line\n' : 'new line\n',
        patch: `diff --git a/${input.file} b/${input.file}\n--- a/${input.file}\n+++ b/${input.file}\n@@ -1 +1 @@\n-old line\n+${
          staged ? 'new staged line' : 'new line'
        }\n`
      }
    },
    'sc.openDiff': (input) => ({
      opened: true,
      path: '/tmp/' + String(input.file).replace(/[\\/]/g, '_') + '.orcdiff'
    }),
    'sc.checkout': () => ({ ok: true }),
    'sc.sync': () => ({ ok: true }),
    'git.op': () => ({ ok: true }),
    'git.branches': () => ({
      branches: [
        { name: 'main', type: 'local', current: true },
        { name: 'feature', type: 'local', current: false },
        { name: 'origin/main', type: 'remote' },
        { name: 'v1.0', type: 'tag' }
      ]
    }),
    'graph.open': () => ({ opened: true })
  }
  return { state, handlers }
}

test('Source Control panel renders multi-repo sections, commit UI, file tree badges and actions', async () => {
  const fixture = panelFixture()
  const mock = createFrameMock({ handlers: fixture.handlers })
  const { window, document } = loadFrame('panel.html', mock)
  await waitFor(
    () => {
      const wtRows = document.querySelectorAll('.monaco-list-row.wt-row')
      return wtRows.length === 3 && document.querySelectorAll('.monaco-list-row.file-row').length >= 7
        ? wtRows
        : null
    },
    'panel sections and file tree'
  )

  // VSCode-derived DOM: workbench/SCM virtual list rows + ActionBar labels + monaco buttons.
  assert.ok(
    document.querySelector('.monaco-workbench .scm-pane-header .title')?.textContent?.includes('Source Control'),
    'pane header title'
  )
  assert.ok(document.querySelector('.scm-view .monaco-list .monaco-scrollable-element .monaco-list-rows'))
  assert.ok(document.querySelector('.monaco-list-row .monaco-tl-row .monaco-tl-twistie'))
  assert.ok(document.querySelector('.monaco-list-row.wt-row .actions .monaco-action-bar .action-label.codicon'))

  const repoHeaders = Array.from(document.querySelectorAll('.repo-row .repo-name')).map(
    (node) => node.textContent
  )
  assert.deepEqual(repoHeaders, ['alpha', 'beta'])
  const sections = panelRows(document).filter((row) => row.classList.contains('wt-row'))
  assert.equal(sections[0].dataset.wtName, 'alpha')
  assert.ok(sections[0].classList.contains('main'))
  assert.equal(sections[0].querySelector('.wt-badge')?.textContent, 'main')
  assert.ok(sections[0].classList.contains('expanded'))
  assert.ok(sections[1].classList.contains('focused'))
  assert.ok(sections[1].classList.contains('expanded'), 'focused worktree auto-expands')
  assert.equal(sections[2].dataset.wtName, 'beta')

  const alpha = sections[0]
  assert.match(alpha.querySelector('.branch-btn')?.textContent ?? '', /main\*/)
  const syncBtn = alpha.querySelector('.sync-btn') as HTMLElement
  assert.match(syncBtn.textContent ?? '', /2↓ 1↑/)
  assert.equal(syncBtn.title, 'Pull 2 commits from origin/main')
  assert.ok(alpha.querySelector('.action-label[title="Refresh"]'))
  assert.ok(alpha.querySelector('.action-label[title="View Git Graph (git log)"]'))
  assert.ok(alpha.querySelector('.action-label[title="More Actions..."]'))
  assert.ok(alpha.querySelector('.action-label[title="Checkout Branch/Tag..."]'))

  const alphaTextarea = document.querySelector(
    '.monaco-list-row.input-row[data-wt-id="w1"] textarea.scm-commit-textarea'
  ) as HTMLTextAreaElement
  assert.equal(alphaTextarea.placeholder, 'Message (Ctrl+Enter to commit on "main")')
  const alphaCommit = document.querySelector(
    '.monaco-list-row.commit-row-row[data-wt-id="w1"] .commit-btn'
  ) as HTMLElement
  assert.match(alphaCommit.getAttribute('aria-label') ?? '', /Commit Changes on "main"/)
  assert.match(alphaCommit.title ?? '', /Commit Changes on "main"/)
  assert.match(alphaCommit.textContent ?? '', /Commit/)
  assert.equal(alphaCommit.classList.contains('disabled'), false)
  const alphaCommitMenu = document.querySelector(
    '.monaco-list-row.commit-row-row[data-wt-id="w1"] .commit-menu-btn'
  ) as HTMLElement
  assert.equal(alphaCommitMenu.getAttribute('aria-label'), 'More Commit Actions...')
  assert.ok(alphaCommitMenu.classList.contains('codicon-drop-down-button'))

  const beta = sections[2]
  assert.match(beta.querySelector('.branch-btn')?.textContent ?? '', /53389714/)
  const betaTextarea = document.querySelector(
    '.monaco-list-row.input-row[data-wt-id="w3"] textarea.scm-commit-textarea'
  ) as HTMLTextAreaElement
  assert.equal(betaTextarea.placeholder, 'Message (Ctrl+Enter to commit on "53389714")')
  const betaCommit = document.querySelector(
    '.monaco-list-row.commit-row-row[data-wt-id="w3"] .commit-btn'
  ) as HTMLElement
  assert.match(betaCommit.getAttribute('aria-label') ?? '', /Commit Changes on "53389714"/)
  assert.equal(betaCommit.classList.contains('disabled'), true)
  assert.ok(
    betaCommit.closest('.monaco-button-dropdown')?.classList.contains('disabled'),
    'commit split button wrapper is disabled'
  )
  assert.match(
    document.getElementById('status-main')?.textContent ?? '',
    /Source Control \(Ctrl\+Shift\+G\) — 7 pending changes/
  )

  const groupTitles = Array.from(
    document.querySelectorAll('.monaco-list-row.group-row[data-wt-id="w1"] .resource-group > .name')
  ).map((n) => n.textContent)
  assert.deepEqual(groupTitles, ['Staged Changes', 'Changes'])
  const alphaFiles = Array.from(
    document.querySelectorAll('.monaco-list-row.file-row[data-wt-id="w1"]')
  ) as HTMLElement[]
  const badgeOf = (name: string) => {
    const row = alphaFiles.find((node) => node.querySelector('.label-name')?.textContent === name)
    assert.ok(row, 'missing file row ' + name)
    const badge = row.querySelector('.monaco-decoration-badge-content') as HTMLElement
    return { code: badge.textContent, label: badge.title, cls: badge.className }
  }
  assert.deepEqual(badgeOf('new.txt').code, 'U')
  assert.equal(badgeOf('new.txt').label, 'Untracked')
  assert.deepEqual(badgeOf('README.md').code, 'M')
  assert.deepEqual(badgeOf('gone.txt').code, 'D')
  assert.deepEqual(badgeOf('added.ts').code, 'A')
  assert.deepEqual(badgeOf('renamed.txt').code, 'R')
  assert.ok(badgeOf('README.md').cls.includes('status-M'))

  // Folder tree contains nested directories and compacted single-child chains.
  const dirNames = Array.from(
    document.querySelectorAll('.monaco-list-row.folder-row[data-wt-id="w1"] .label-name')
  ).map((n) => n.textContent)
  assert.ok(dirNames.includes('src'))
  const featureDirs = Array.from(
    document.querySelectorAll('.monaco-list-row.folder-row[data-wt-id="w2"] .label-name')
  ).map((n) => n.textContent)
  assert.deepEqual(featureDirs, ['dir / sub'], 'single-child folders are compacted like VSCode SCM')

  // Hover actions: Discard Changes / Stage Changes / Unstage Changes.
  const newRow = fileRowByName(document, 'new.txt', 'w1') as HTMLElement
  assert.ok(actionLabel(newRow, 'Discard Changes'))
  const stageBtn = actionLabel(newRow, 'Stage Changes') as HTMLElement
  mock.calls.length = 0
  stageBtn.click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) =>
          call.name === 'sc.stage' &&
          call.input.workspaceId === 'w1' &&
          Array.isArray(call.input.files) &&
          call.input.files.includes('new.txt')
      ),
    'stage request'
  )
  await waitFor(() => fileRowByName(document, 'added.ts', 'w1'), 'panel rebuild after stage')
  const stagedRow = fileRowByName(document, 'added.ts', 'w1') as HTMLElement
  assert.ok(actionLabel(stagedRow, 'Unstage Changes'))

  // Discard changes with confirmation modal.
  const newRowAgain = fileRowByName(document, 'new.txt', 'w1') as HTMLElement
  mock.calls.length = 0
  ;(actionLabel(newRowAgain, 'Discard Changes') as HTMLElement).click()
  await waitFor(() => /Discard Changes/.test(document.querySelector('.modal')?.textContent ?? ''), 'discard confirm')
  ;(document.querySelector('.modal .dialog-btn.danger') as HTMLElement).click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) =>
          call.name === 'sc.discard' &&
          Array.isArray(call.input.files) &&
          call.input.files.includes('new.txt')
      ),
    'discard request'
  )
})
test('Source Control commit, branch picker, menus, graph entry and focus follow work', async () => {
  const fixture = panelFixture()
  const mock = createFrameMock({ handlers: fixture.handlers })
  const { window, document } = loadFrame('panel.html', mock)
  await waitFor(() => document.querySelectorAll('.monaco-list-row.file-row').length >= 7, 'panel loaded')

  // Commit with Ctrl+Enter and split-button menu.
  let textarea = document.querySelector(
    '.monaco-list-row.input-row[data-wt-id="w1"] textarea.scm-commit-textarea'
  ) as HTMLTextAreaElement
  textarea.value = 'feat: from panel'
  textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
  mock.calls.length = 0
  ;(document.querySelector('.commit-row-row[data-wt-id="w1"] .commit-btn') as HTMLElement).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'sc.commit'), 'commit request')
  const commitCall = mock.calls.find((call) => call.name === 'sc.commit')
  assert.equal(commitCall?.input.message, 'feat: from panel')
  assert.equal(commitCall?.input.mode, 'staged')
  await waitFor(
    () => /Committed/.test(document.getElementById('status-msg')?.textContent ?? ''),
    'commit status'
  )
  textarea = await waitFor(() => {
    const current = document.querySelector(
      '.monaco-list-row.input-row[data-wt-id="w1"] textarea.scm-commit-textarea'
    ) as HTMLTextAreaElement | null
    return current && current.value === '' ? current : null
  }, 'panel re-render')
  textarea.value = 'fix: via ctrl enter'
  textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
  mock.calls.length = 0
  textarea.dispatchEvent(key(window, 'Enter', { ctrlKey: true }))
  await waitFor(
    () =>
      mock.calls.some(
        (call) => call.name === 'sc.commit' && call.input.message === 'fix: via ctrl enter'
      ),
    'ctrl+enter commit'
  )

  // Split-button menu (VSCode ButtonWithDropdown + ui-next Menu).
  await waitFor(() => document.querySelector('.commit-row-row[data-wt-id="w1"] .commit-menu-btn'), 'commit menu button')
  const menuTextarea = document.querySelector(
    '.monaco-list-row.input-row[data-wt-id="w1"] textarea.scm-commit-textarea'
  ) as HTMLTextAreaElement | null
  if (menuTextarea) {
    menuTextarea.value = 'chore: commit all'
    menuTextarea.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  ;(document.querySelector('.commit-row-row[data-wt-id="w1"] .commit-menu-btn') as HTMLElement).click()
  await waitFor(() => panelMenuItems(document).length >= 5, 'commit menu')
  const commitMenuLabels = panelMenuItems(document).map((item) => item.textContent)
  assert.deepEqual(commitMenuLabels, [
    'Commit All Changes',
    'Commit Staged Changes',
    'Commit & Push',
    'Commit & Sync',
    'Amend Last Commit'
  ])
  ;(panelMenuItems(document)[0] as HTMLElement).click()
  await waitFor(
    () => mock.calls.some((call) => call.name === 'sc.commit' && call.input.mode === 'all'),
    'commit all mode'
  )

  // Branch picker (Checkout Branch/Tag...).
  await waitFor(() => wtRowById(document, 'w1'), 'panel rebuild after commit')
  mock.calls.length = 0
  ;(wtRowById(document, 'w1')?.querySelector('.branch-btn') as HTMLElement).click()
  const branchModal = await waitFor(
    () => {
      const modal = document.querySelector('.modal')
      return modal && /Checkout Branch\/Tag/.test(modal.textContent ?? '') ? modal : null
    },
    'branch picker modal'
  )
  assert.ok(mock.calls.some((call) => call.name === 'git.branches'))
  assert.ok(branchModal.querySelector('.monaco-findInput input'), 'branch filter uses FindInput/InputBox')
  const refItems = Array.from(branchModal.querySelectorAll('.ref-item')) as HTMLElement[]
  const featureItem = refItems.find((item) => (item.textContent ?? '').includes('feature'))
  assert.ok(featureItem)
  featureItem?.click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) => call.name === 'sc.checkout' && call.input.ref === 'feature' && call.input.workspaceId === 'w1'
      ),
    'checkout request'
  )
  await waitFor(
    () => /Checked out feature/.test(document.getElementById('status-msg')?.textContent ?? ''),
    'checkout status'
  )

  // More Actions menu.
  await waitFor(
    () => wtRowById(document, 'w1')?.querySelector('.action-label[title="More Actions..."]'),
    'more button'
  )
  ;(wtRowById(document, 'w1')?.querySelector('.action-label[title="More Actions..."]') as HTMLElement).click()
  await waitFor(() => panelMenuItems(document).length >= 12, 'more menu')
  const moreLabels = panelMenuItems(document).map((item) => item.textContent)
  for (const expected of [
    'Checkout Branch/Tag...',
    'Create Branch...',
    'Pull',
    'Push',
    'Fetch',
    'Synchronize Changes',
    'Stage All Changes',
    'Unstage All Changes',
    'Discard All Changes',
    'Commit All Changes',
    'View Git Graph (git log)',
    'Refresh'
  ]) {
    assert.ok(moreLabels.includes(expected), 'More menu missing ' + expected)
  }
  mock.calls.length = 0
  ;(panelMenuItem(document, 'Fetch') as HTMLElement).click()
  await waitFor(
    () => mock.calls.some((call) => call.name === 'git.op' && call.input.action === 'fetch'),
    'fetch from more menu'
  )
  assert.equal(
    mock.calls.find((call) => call.name === 'git.op' && call.input.action === 'fetch')?.options?.timeoutMs,
    120000
  )
  await waitFor(() => wtRowById(document, 'w1'), 'panel rebuild after fetch')
  ;(wtRowById(document, 'w1')?.querySelector('.action-label[title="More Actions..."]') as HTMLElement).click()
  await waitFor(() => panelMenuItems(document).length >= 12, 'more menu reopened')
  mock.calls.length = 0
  ;(panelMenuItem(document, 'Stage All Changes') as HTMLElement).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'sc.stage'), 'stage all request')
  const stageAllCall = mock.calls.find((call) => call.name === 'sc.stage')
  assert.equal(stageAllCall?.input.files, undefined)

  // Sync and view graph buttons.
  await waitFor(() => wtRowById(document, 'w1')?.querySelector('.sync-btn'), 'panel rebuild after stage all')
  mock.calls.length = 0
  ;(wtRowById(document, 'w1')?.querySelector('.sync-btn') as HTMLElement).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'sc.sync'), 'sync request')
  await waitFor(
    () => wtRowById(document, 'w1')?.querySelector('.action-label[title="View Git Graph (git log)"]'),
    'panel rebuild after sync'
  )
  mock.calls.length = 0
  ;(
    wtRowById(document, 'w1')?.querySelector('.action-label[title="View Git Graph (git log)"]') as HTMLElement
  ).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'graph.open'), 'graph.open request')
  await waitFor(
    () => /Opened Git Graph/.test(document.getElementById('status-msg')?.textContent ?? ''),
    'opened graph status'
  )

  // Views menu: Collapse All Repositories, then expand a section again.
  ;(document.getElementById('views') as HTMLElement).click()
  await waitFor(() => panelMenuItems(document).length === 5, 'views menu')
  let viewsLabels = panelMenuItems(document).map((item) => item.textContent)
  assert.deepEqual(viewsLabels, [
    'Refresh All',
    'Collapse All Repositories',
    'Open Git Graph for Focused Worktree',
    'Reuse one preview Diff tab',
    'Reuse one preview Git Graph tab'
  ])
  ;(panelMenuItem(document, 'Collapse All Repositories') as HTMLElement).click()
  await waitFor(() => document.querySelectorAll('.monaco-list-row.wt-row').length === 0, 'collapse all hides worktrees')
  assert.equal(document.getElementById('collapse-all')?.title, 'Expand All Repositories')
  ;(document.getElementById('views') as HTMLElement).click()
  await waitFor(() => panelMenuItems(document).length === 5, 'views menu reopened')
  viewsLabels = panelMenuItems(document).map((item) => item.textContent)
  assert.deepEqual(viewsLabels, [
    'Refresh All',
    'Expand All Repositories',
    'Open Git Graph for Focused Worktree',
    'Reuse one preview Diff tab',
    'Reuse one preview Git Graph tab'
  ])
  ;(panelMenuItem(document, 'Expand All Repositories') as HTMLElement).click()
  await waitFor(
    () =>
      document.querySelectorAll('.monaco-list-row.wt-row').length === 3 &&
      wtRowByName(document, 'alpha'),
    'expand all repositories from Views menu'
  )
  assert.equal(document.getElementById('collapse-all')?.title, 'Collapse All Repositories')
  ;(wtRowByName(document, 'alpha')?.querySelector('.wt-chev') as HTMLElement).click()
  await waitFor(
    () => !wtRowByName(document, 'alpha')?.classList.contains('expanded'),
    'collapse alpha main section'
  )
  mock.calls.length = 0
  ;(wtRowByName(document, 'alpha')?.querySelector('.wt-chev') as HTMLElement).click()
  await waitFor(() => wtRowByName(document, 'alpha')?.classList.contains('expanded'), 'expand alpha main section')
  await sleep(80)
  assert.equal(
    mock.calls.some((call) => call.name === 'sc.data'),
    false,
    'expanding a collapsed section uses cached data and does not refresh sc.data'
  )
  assert.equal(
    mock.calls.some((call) => call.name === 'meta.workspaces'),
    false,
    'expanding a collapsed section does not rescan repositories'
  )
  assert.equal(document.querySelector('.empty-slot .scanning-state'), null)

  // Focus follow: meta.changed { follow: true } expands and tracks the new focused worktree.
  fixture.state.focused = 'w3'
  mock.emitPluginEvent('meta.changed', { follow: true })
  await waitFor(
    () => {
      const focused = wtRowByName(document, 'beta')
      return focused && focused.classList.contains('focused') && focused.classList.contains('expanded')
        ? focused
        : null
    },
    'focus follow'
  )
  const focusedSection = wtRowByName(document, 'beta') as HTMLElement
  assert.match(focusedSection.querySelector('.branch-btn')?.textContent ?? '', /53389714/)
  assert.equal(
    wtRowByName(document, 'feature-work')?.classList.contains('expanded'),
    false,
    'previous auto-followed worktree collapses'
  )
})
test('Source Control clicking a changed file opens the Git Diff custom editor tab', async () => {
  const fixture = panelFixture()
  const mock = createFrameMock({ handlers: fixture.handlers })
  const { window, document } = loadFrame('panel.html', mock)
  await waitFor(() => document.querySelectorAll('.monaco-list-row.file-row').length >= 7, 'panel loaded')
  const status = () => document.getElementById('status-msg')?.textContent ?? ''

  // Untracked file under Changes opens a diff tab in the editor area (not the sidebar).
  mock.calls.length = 0
  fileRowByName(document, 'new.txt', 'w1')?.dispatchEvent(mouse(window, 'click'))
  await waitFor(
    () => mock.calls.some((call) => call.name === 'sc.openDiff' && call.input.file === 'new.txt'),
    'sc.openDiff request for untracked file'
  )
  const untrackedCall = mock.calls.find((call) => call.name === 'sc.openDiff')
  assert.equal(untrackedCall?.input.workspaceId, 'w1')
  assert.equal(untrackedCall?.input.path, 'D:/alpha')
  assert.equal(untrackedCall?.input.repoKey, 'local::p1')
  assert.equal(untrackedCall?.input.repoName, 'alpha')
  assert.equal(untrackedCall?.input.file, 'new.txt')
  assert.equal(untrackedCall?.input.staged, false)
  assert.equal(untrackedCall?.input.hostId, 'local')
  await waitFor(() => /Opened diff in editor: new\.txt/.test(status()), 'untracked diff status')
  assert.equal(document.querySelectorAll('.monaco-list-row.file-row').length >= 7, true, 'sidebar keeps the file tree')
  assert.equal(document.querySelector('.diff-page'), null, 'no inline diff view inside the sidebar')

  // Unstaged tracked file under Changes.
  mock.calls.length = 0
  fileRowByName(document, 'README.md', 'w1')?.dispatchEvent(mouse(window, 'click'))
  await waitFor(
    () => mock.calls.some((call) => call.name === 'sc.openDiff' && call.input.file === 'README.md'),
    'sc.openDiff request for unstaged file'
  )
  const unstagedCall = mock.calls.find((call) => call.name === 'sc.openDiff')
  assert.equal(unstagedCall?.input.staged, false)
  await waitFor(() => /Opened diff in editor: README\.md/.test(status()), 'unstaged diff status')

  // Staged file under Staged Changes.
  mock.calls.length = 0
  fileRowByName(document, 'a.ts', 'w1')?.dispatchEvent(mouse(window, 'click'))
  await waitFor(
    () => mock.calls.some((call) => call.name === 'sc.openDiff' && call.input.file === 'src/a.ts'),
    'sc.openDiff request for staged file'
  )
  const stagedCall = mock.calls.find((call) => call.name === 'sc.openDiff')
  assert.equal(stagedCall?.input.file, 'src/a.ts')
  assert.equal(stagedCall?.input.staged, true)
  await waitFor(() => /Opened diff in editor: src\/a\.ts/.test(status()), 'staged diff status')

  // Host refusal is surfaced in the status line AND a visible sticky error toast.
  mock.setHandler('sc.openDiff', () => ({ opened: false, reason: 'editor.open is desktop only' }))
  fileRowByName(document, 'README.md', 'w1')?.dispatchEvent(mouse(window, 'click'))
  await waitFor(() => /editor\.open is desktop only/.test(status()), 'diff open failure status')
  const refusalToast = await waitFor(
    () => document.querySelector('.panel-toast.error') as HTMLElement | null,
    'diff open failure toast'
  )
  assert.match(refusalToast.textContent ?? '', /无法打开差异：README\.md/)
  assert.match(refusalToast.textContent ?? '', /editor\.open is desktop only/)
  assert.equal(refusalToast.hidden, false)

  // A response claiming opened:true but marked not visible (e.g. hidden
  // remote-runtime tab) must also surface an error instead of a silent no-op.
  mock.setHandler('sc.openDiff', () => ({ opened: true, visible: false, reason: 'hidden remote tab' }))
  fileRowByName(document, 'README.md', 'w1')?.dispatchEvent(mouse(window, 'click'))
  await waitFor(() => /hidden remote tab/.test(status()), 'hidden diff error status')
  const hiddenToast = await waitFor(
    () => {
      const node = document.querySelector('.panel-toast.error') as HTMLElement | null
      return node && /hidden remote tab/.test(node.textContent ?? '') ? node : null
    },
    'hidden diff error toast'
  )
  assert.match(hiddenToast.textContent ?? '', /无法打开差异：README\.md/)
})
test('Source Control panel remote untracked file click bridges visibly or shows a sticky error toast', async () => {
  const fixture = panelFixture()
  const remoteHostId = 'runtime:env-imx'
  const wsId = 'wt-imx::/srv/dev/workspace/platform/sample-board/6.1/sample-board-project'
  const repoPath = '/srv/dev/workspace/platform/sample-board/6.1/sample-board-project'
  const remoteRepo = {
    key: 'host-key::/r/.git/sample-board-project',
    projectId: 'sample-board-project',
    name: 'sample-board-project',
    hostId: remoteHostId,
    hostLabel: 'remote-server',
    path: repoPath,
    totalChanges: 2,
    branchSummary: 'develop',
    relevance: 'focused',
    main: null,
    worktrees: [
      {
        id: wsId,
        name: 'develop',
        path: repoPath,
        branch: 'develop',
        isMain: true,
        isActive: true,
        hostId: remoteHostId,
        state: null,
        repoKey: 'host-key::/r/.git/sample-board-project',
        dirtyCount: 2,
        counts: { staged: 0, unstaged: 1, untracked: 1, conflicted: 0, total: 2 },
        workspaceKnown: true,
        remoteDiscovered: true,
        relevance: 'focused',
        autoExpand: true
      }
    ]
  }
  fixture.handlers['meta.workspaces'] = () => ({
    repos: [remoteRepo],
    focusedWorkspaceId: wsId,
    scope: 'focused',
    scopeLabel: '会话 · 当前会话 · remote-server'
  })
  fixture.handlers['sc.data'] = (input: any) => ({
    repoKey: input.repoKey,
    path: input.path,
    branch: 'develop',
    detached: false,
    head: '1'.repeat(40),
    changes: [
      { path: 'sample-fs', index: ' ', worktree: 'M' },
      { path: 'sample-script.sh', index: '?', worktree: '?' }
    ],
    totalChanges: 2,
    counts: { staged: 0, unstaged: 1, untracked: 1, conflicted: 0, total: 2 },
    truncated: false,
    offset: 0,
    limit: 500,
    nextOffset: null
  })
  const openCalls: any[] = []
  fixture.handlers['sc.openDiff'] = (input: any) => {
    openCalls.push(input)
    return {
      opened: true,
      path: 'C:/Users/dev/.orca/bot-home/.orca-git-graph/diffs/sample-script.sh-x.orcdiff',
      bridged: true,
      bridgeWorkspaceId: 'folder:bot-home',
      visible: true
    }
  }
  const mock = createFrameMock({ handlers: fixture.handlers })
  const { window, document } = loadFrame('panel.html', mock)
  const untrackedRow = await waitFor(() => fileRowByName(document, 'sample-script.sh', wsId), 'remote untracked row rendered')
  untrackedRow.dispatchEvent(mouse(window, 'click'))
  await waitFor(
    () => openCalls.some((call) => call.file === 'sample-script.sh'),
    'remote untracked sc.openDiff request'
  )
  const openCall = openCalls.find((call) => call.file === 'sample-script.sh')
  assert.equal(openCall.workspaceId, wsId)
  assert.equal(openCall.path, repoPath)
  assert.equal(openCall.repoKey, 'host-key::/r/.git/sample-board-project')
  assert.equal(openCall.repoName, 'develop')
  assert.equal(openCall.hostId, remoteHostId)
  assert.equal(openCall.staged, false)
  await waitFor(
    () => /Opened diff in editor: sample-script\.sh/.test(document.getElementById('status-msg')?.textContent ?? ''),
    'bridged remote untracked diff status'
  )
  assert.equal(document.querySelector('.panel-toast.error'), null)

  // Helper/bridge failure must raise a visible sticky error toast with file and reason.
  mock.setHandler('sc.openDiff', () => ({ opened: false, reason: 'Remote helper is offline' }))
  const untrackedRowAgain = fileRowByName(document, 'sample-script.sh', wsId) as HTMLElement
  untrackedRowAgain.dispatchEvent(mouse(window, 'click'))
  const errorToast = await waitFor(
    () => {
      const node = document.querySelector('.panel-toast.error') as HTMLElement | null
      return node && /Remote helper is offline/.test(node.textContent ?? '') ? node : null
    },
    'remote untracked diff error toast'
  )
  assert.match(errorToast.textContent ?? '', /无法打开差异：sample-script\.sh/)
  assert.match(errorToast.textContent ?? '', /Remote helper is offline/)
  assert.equal(errorToast.hidden, false)
})
test('Source Control panel shows an install prompt for a remote-focused workspace', async () => {
  const mock = createFrameMock({
    handlers: {
      'meta.workspaces': () => ({
        repos: [],
        focusedWorkspaceId: 'w-remote',
        scope: 'remote-host',
        remoteHostId: 'ssh:remote-server',
        notice:
          '此工作区由 ssh:remote-server 托管，请在 ssh:remote-server 的 Orca 安装并启用 git-graph（当前 Orca 版本暂不支持跨主机插件 UI）'
      })
    }
  })
  const { document } = loadFrame('panel.html', mock)
  await waitFor(
    () => {
      const notice = document.querySelector('.remote-notice')
      return notice && notice.textContent && notice.textContent.includes('ssh:remote-server') ? notice : null
    },
    'remote install prompt'
  )
  const notice = document.querySelector('.remote-notice')
  assert.match(notice?.textContent ?? '', /此工作区由 ssh:remote-server 托管/)
  assert.match(notice?.textContent ?? '', /请在 ssh:remote-server 的 Orca 安装并启用 git-graph/)
  assert.match(notice?.textContent ?? '', /当前 Orca 版本暂不支持跨主机插件 UI/)
  assert.equal(document.querySelectorAll('.monaco-list-row').length, 0)
  assert.equal(document.querySelectorAll('.wt-row').length, 0)
})
test('Source Control popup menus close on blur, visibilitychange, Escape and outside clicks', async () => {
  const fixture = panelFixture()
  const mock = createFrameMock({ handlers: fixture.handlers })
  const { window, document } = loadFrame('panel.html', mock)
  await waitFor(() => document.querySelectorAll('.monaco-list-row.file-row').length >= 7, 'panel loaded')
  const openCommitMenu = () => {
    ;(document.querySelector('.commit-row-row[data-wt-id="w1"] .commit-menu-btn') as HTMLElement).click()
    assert.ok(document.querySelectorAll('.context-view .action-menu-item').length >= 2)
    assert.ok(document.querySelector('.context-view .monaco-menu'), 'ui-next menu rendered')
  }

  openCommitMenu()
  window.dispatchEvent(new window.Event('blur'))
  assert.equal(document.querySelector('.context-view'), null)

  openCommitMenu()
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  document.dispatchEvent(new window.Event('visibilitychange'))
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  assert.equal(document.querySelector('.context-view'), null)

  openCommitMenu()
  ;(document.querySelector('.input-row[data-wt-id="w1"] textarea') as HTMLElement).dispatchEvent(
    mouse(window, 'mousedown')
  )
  assert.equal(document.querySelector('.context-view'), null)

  openCommitMenu()
  document.dispatchEvent(key(window, 'Escape'))
  assert.equal(document.querySelector('.context-view'), null)
})
test('Git Graph dropdown, branches panel and context menus close on blur, visibilitychange and outside clicks', async () => {
  const state = { repoPaths: ['C:/repo', 'C:/other'], limitCalls: [] as number[] }
  const mock = createFrameMock({ meta: GRAPH_META, handlers: graphFixtureHandlers(state) })
  const { window, document } = loadFrame('graph-legacy.html', mock)
  await waitFor(() => document.querySelectorAll('#commit-body tr.row.commit').length === 4, 'graph rows')
  const menuLayer = document.getElementById('menu-layer') as HTMLElement

  ;(document.getElementById('repo-select') as HTMLButtonElement).click()
  assert.equal(menuLayer.hidden, false)
  assert.ok(menuLayer.querySelector('.menu'))
  window.dispatchEvent(new window.Event('blur'))
  assert.equal(menuLayer.hidden, true)
  assert.equal(menuLayer.textContent, '')

  ;(document.getElementById('branches-select') as HTMLButtonElement).click()
  assert.equal(menuLayer.hidden, false)
  assert.ok(menuLayer.querySelector('.branches-panel'))
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  document.dispatchEvent(new window.Event('visibilitychange'))
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  assert.equal(menuLayer.hidden, true)
  assert.equal(menuLayer.textContent, '')

  const row = document.querySelector('#commit-body tr.row.commit') as HTMLElement
  row.dispatchEvent(mouse(window, 'contextmenu', { clientX: 30, clientY: 40 }))
  assert.equal(menuLayer.hidden, false)
  assert.ok(menuLayer.querySelector('.menu'))
  ;(document.getElementById('commit-table') as HTMLElement).dispatchEvent(mouse(window, 'mousedown'))
  assert.equal(menuLayer.hidden, true)
})

const REMOTE_FRAME_HOST = 'runtime:00000000-0000-4000-8000-000000000001'
const REMOTE_FRAME_KEY = '11111111-1111-4111-8111-111111111111::/srv/dev/workspace/sample-workspace/sample-repo/.git'
const REMOTE_FRAME_WS = '00000000-0000-4000-8000-000000000002::/srv/dev/workspace/sample-workspace/sample-repo'
const REMOTE_FRAME_ROOT = '/srv/dev/workspace/sample-workspace/sample-repo'
const REMOTE_FRAME_MAPPING = {
  hostKey: '11111111-1111-4111-8111-111111111111',
  matchHostId: REMOTE_FRAME_HOST,
  pathPrefix: '/srv/dev/workspace/sample-workspace',
  transport: 'ssh-stdio',
  sshTarget: 'remote-server',
  nodePath: '/srv/dev/.nvm/versions/node/v20.20.2/bin/node',
  helperPath: '/srv/dev/.orca-git-graph-helper/helper/adapters/remote-helper/helper/main.js',
  allowRoots: ['/srv/dev/workspace/sample-workspace'],
  createdAt: 1798363000000
}

test('Source Control remote mapped mode shows Remote helper (SSH), routes writes remotely and edits mappings', async () => {
  const state = { failSave: false, lastConfig: null as any }
  const handlers: Record<string, (input: any) => unknown> = {
    'meta.workspaces': () => ({
      repos: [
        {
          key: REMOTE_FRAME_KEY,
          projectId: '00000000-0000-4000-8000-000000000002',
          name: 'sample-repo',
          hostId: REMOTE_FRAME_HOST,
          path: REMOTE_FRAME_ROOT,
          main: null,
          worktrees: [
            {
              id: REMOTE_FRAME_WS,
              name: 'develop',
              path: REMOTE_FRAME_ROOT,
              branch: 'develop',
              isMain: true,
              isActive: true,
              hostId: REMOTE_FRAME_HOST,
              state: null,
              repoKey: REMOTE_FRAME_KEY
            }
          ]
        }
      ],
      focusedWorkspaceId: REMOTE_FRAME_WS,
      scope: 'project'
    }),
    'sc.data': (input) => ({
      repoKey: REMOTE_FRAME_KEY,
      path: REMOTE_FRAME_ROOT,
      branch: 'develop',
      detached: false,
      head: 'a1c4fa35892e98ba1533731f1347de30ee07d10c',
      changes: [{ path: 'README.md', index: ' ', worktree: 'M' }],
      upstream: 'origin/develop',
      ahead: 1,
      behind: 0,
      repoName: input.repoName
    }),
    'sc.commit': () => ({ committed: true, hash: 'b'.repeat(40) }),
    'sc.stage': () => ({ ok: true }),
    'sc.unstage': () => ({ ok: true }),
    'sc.discard': () => ({ ok: true }),
    'sc.checkout': () => ({ ok: true }),
    'sc.sync': () => ({ ok: true }),
    'sc.openDiff': () => ({ opened: true, path: `${REMOTE_FRAME_ROOT}/.orca-git-graph/diffs/README.md-x.orcdiff` }),
    'graph.open': () => ({ opened: true, path: `${REMOTE_FRAME_ROOT}/.orca-git-graph/x.orcg` }),
    'git.op': () => ({ ok: true }),
    'git.branches': () => ({
      branches: [
        { name: 'develop', type: 'local', current: true },
        { name: 'main', type: 'local', current: false },
        { name: 'origin/develop', type: 'remote' }
      ]
    }),
    'remote.config': (input) => {
      if (!input) {
        return { mode: 'helper', hosts: [REMOTE_FRAME_MAPPING], saved: false }
      }
      if (input.reset) return { mode: 'helper', hosts: [], saved: true }
      state.lastConfig = input
      if (state.failSave) {
        return { mode: input.mode, hosts: [], saved: false, error: 'tempRemoteHosts[0].sshTarget: option injection rejected' }
      }
      return { mode: input.mode, hosts: input.hosts, saved: true }
    }
  }
  const mock = createFrameMock({ handlers })
  const { window, document } = loadFrame('panel.html', mock)
  await waitFor(
    () =>
      fileRowByName(document, 'README.md', REMOTE_FRAME_WS) &&
      document.querySelector('.repo-row .repo-name') &&
      document.querySelector('.remote-helper-notice'),
    'remote panel loaded'
  )
  assert.equal(document.querySelector('.remote-helper-badge'), null, 'repo rows no longer carry the Remote helper (SSH) badge')
  assert.equal(document.querySelector('.repo-host-label'), null, 'repo rows no longer carry the host/environment badge')
  assert.equal(document.querySelector('.repo-row .repo-header .host-badge'), null)
  assert.equal(document.querySelector('.repo-row .repo-name')?.textContent, 'sample-repo')
  const notice = document.querySelector('.remote-helper-notice') as HTMLElement
  assert.match(notice?.textContent ?? '', /Remote helper \(SSH\)/)
  assert.match(notice?.textContent ?? '', /git writes run on the remote host/)

  // Remote write controls send the remote hostId/path so the worker routes to the helper.
  const textarea = document.querySelector(
    `.monaco-list-row.input-row[data-wt-id="${REMOTE_FRAME_WS}"] textarea.scm-commit-textarea`
  ) as HTMLTextAreaElement
  textarea.value = 'remote commit from panel'
  textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
  mock.calls.length = 0
  ;(document.querySelector(`.commit-row-row[data-wt-id="${REMOTE_FRAME_WS}"] .commit-btn`) as HTMLElement).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'sc.commit'), 'remote commit request')
  const commitCall = mock.calls.find((call) => call.name === 'sc.commit')
  assert.equal(commitCall?.input.hostId, REMOTE_FRAME_HOST)
  assert.equal(commitCall?.input.workspaceId, REMOTE_FRAME_WS)
  assert.equal(commitCall?.input.path, REMOTE_FRAME_ROOT)
  await waitFor(() => fileRowByName(document, 'README.md', REMOTE_FRAME_WS), 'panel rebuild')

  mock.calls.length = 0
  ;(fileRowByName(document, 'README.md', REMOTE_FRAME_WS) as HTMLElement).dispatchEvent(mouse(window, 'click'))
  await waitFor(() => mock.calls.some((call) => call.name === 'sc.openDiff'), 'remote openDiff request')
  assert.equal(mock.calls.find((call) => call.name === 'sc.openDiff')?.input.hostId, REMOTE_FRAME_HOST)
  const remoteFileRow = fileRowByName(document, 'README.md', REMOTE_FRAME_WS) as HTMLElement
  mock.calls.length = 0
  ;(actionLabel(remoteFileRow, 'Stage Changes') as HTMLElement).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'sc.stage'), 'remote stage request')
  assert.equal(mock.calls.find((call) => call.name === 'sc.stage')?.input.hostId, REMOTE_FRAME_HOST)

  // Mapping settings dialog: loads snapshot, validates/saves, displays errors and clears.
  mock.calls.length = 0
  ;(document.getElementById('remote-settings') as HTMLElement).click()
  const modal = await waitFor(
    () => {
      const node = document.querySelector('.modal')
      return node && /Remote Mapping Settings/.test(node.textContent ?? '') && node.querySelector('.mapping-host')
        ? node
        : null
    },
    'mapping settings modal'
  )
  assert.equal((modal.querySelector('.mapping-mode') as HTMLSelectElement).value, 'helper')
  assert.equal((modal.querySelector('.mapping-host-key') as HTMLInputElement).value, REMOTE_FRAME_MAPPING.hostKey)
  assert.equal((modal.querySelector('.mapping-ssh-target') as HTMLInputElement).value, 'remote-server')
  assert.equal((modal.querySelector('.mapping-transport') as HTMLSelectElement).value, 'ssh-stdio')
  assert.equal((modal.querySelector('.mapping-allow-roots') as HTMLTextAreaElement).value, REMOTE_FRAME_MAPPING.allowRoots[0])
  assert.match(
    modal.querySelector('.mapping-allow-roots-hint')?.textContent ?? '',
    /orca\/workspaces/,
    'mapping dialog explains the bounded Orca-managed worktree allowRoot'
  )

  // Edit existing mapping and add a second host with generated UUID + newline allowRoots.
  const allowRootsArea = modal.querySelector('.mapping-allow-roots') as HTMLTextAreaElement
  allowRootsArea.value = '/srv/one\n/srv/two'
  mock.calls.length = 0
  ;(modal.querySelector('.mapping-add-host') as HTMLElement).click()
  const cards = modal.querySelectorAll('.mapping-host')
  assert.equal(cards.length, 2)
  const newKey = (cards[1].querySelector('.mapping-host-key') as HTMLInputElement).value
  assert.match(newKey, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  const newCard = cards[1] as HTMLElement
  ;(newCard.querySelector('.mapping-match-host-id') as HTMLInputElement).value = 'runtime:other'
  ;(newCard.querySelector('.mapping-path-prefix') as HTMLInputElement).value = '/srv'
  ;(newCard.querySelector('.mapping-ssh-target') as HTMLInputElement).value = 'otherHost'
  ;(newCard.querySelector('.mapping-node-path') as HTMLInputElement).value = '/usr/bin/node'
  ;(newCard.querySelector('.mapping-helper-path') as HTMLInputElement).value = '/opt/helper/main.js'
  ;(newCard.querySelector('.mapping-allow-roots') as HTMLTextAreaElement).value = '/srv'
  ;(modal.querySelector('.mapping-mode') as HTMLSelectElement).value = 'helper'
  mock.calls.length = 0
  ;(Array.from(modal.querySelectorAll('.dialog-btn')).find((btn) => btn.textContent === 'Save') as HTMLElement).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'remote.config' && call.input && call.input.hosts), 'save config request')
  const saveCall = mock.calls.find((call) => call.name === 'remote.config' && call.input && call.input.hosts)
  assert.equal(saveCall?.input.mode, 'helper')
  assert.equal(saveCall?.input.hosts.length, 2)
  assert.deepEqual(Array.from(saveCall?.input.hosts[0].allowRoots ?? []), ['/srv/one', '/srv/two'])
  assert.equal(saveCall?.input.hosts[1].sshTarget, 'otherHost')
  assert.equal(saveCall?.input.hosts[1].transport, 'ssh-stdio')
  assert.equal(typeof saveCall?.input.hosts[1].createdAt, 'number')
  await waitFor(() => /Remote mapping saved/.test(modal.querySelector('.dialog-status')?.textContent ?? ''), 'save status')

  // Server validation error is displayed clearly and nothing closes.
  state.failSave = true
  mock.calls.length = 0
  ;(Array.from(modal.querySelectorAll('.dialog-btn')).find((btn) => btn.textContent === 'Save') as HTMLElement).click()
  await waitFor(
    () => /option injection rejected/.test(modal.querySelector('.dialog-error')?.textContent ?? ''),
    'mapping save error displayed'
  )
  assert.equal(modal.querySelector('.dialog-status')?.textContent ?? '', '')

  // Clear resets mode/hosts through remote.config {reset:true}.
  state.failSave = false
  mock.calls.length = 0
  ;(Array.from(modal.querySelectorAll('.dialog-btn')).find((btn) => btn.textContent === 'Clear') as HTMLElement).click()
  await waitFor(
    () => mock.calls.some((call) => call.name === 'remote.config' && call.input && call.input.reset === true),
    'clear mapping request'
  )
  await waitFor(() => /Remote mapping cleared/.test(modal.querySelector('.dialog-status')?.textContent ?? ''), 'clear status')
  assert.equal(modal.querySelectorAll('.mapping-host').length, 0)
})
test('Source Control remote sync shows progress/success or error toast and refreshes ahead/behind and sc.data', async () => {
  let scLoads = 0
  let pulled = false
  let holdNextSc = false
  let resolveHeldSc: ((result: any) => void) | null = null
  let resolveSync: ((result: any) => void) | null = null
  let failNext = false
  const syncCalls: any[] = []
  const handlers: Record<string, (input: any) => unknown> = {
    'meta.workspaces': () => ({
      repos: [
        {
          key: REMOTE_FRAME_KEY,
          projectId: '00000000-0000-4000-8000-000000000002',
          name: 'sample-repo',
          hostId: REMOTE_FRAME_HOST,
          path: REMOTE_FRAME_ROOT,
          main: null,
          worktrees: [
            {
              id: REMOTE_FRAME_WS,
              name: 'develop',
              path: REMOTE_FRAME_ROOT,
              branch: 'develop',
              isMain: true,
              isActive: true,
              hostId: REMOTE_FRAME_HOST,
              state: null,
              repoKey: REMOTE_FRAME_KEY
            }
          ]
        }
      ],
      focusedWorkspaceId: REMOTE_FRAME_WS,
      scope: 'project'
    }),
    'sc.data': (input) => {
      scLoads += 1
      if (holdNextSc) {
        holdNextSc = false
        return new Promise((resolve) => {
          resolveHeldSc = resolve
        })
      }
      return {
        repoKey: REMOTE_FRAME_KEY,
        path: REMOTE_FRAME_ROOT,
        branch: 'develop',
        detached: false,
        head: 'a1c4fa35892e98ba1533731f1347de30ee07d10c',
        changes: pulled ? [] : [{ path: 'README.md', index: ' ', worktree: 'M' }],
        upstream: 'origin/develop',
        ahead: 0,
        behind: pulled ? 0 : 7,
        repoName: input.repoName
      }
    },
    'sc.sync': (input) => {
      syncCalls.push(input)
      if (failNext) {
        return Promise.resolve({ ok: false, reason: 'authentication failed: terminal prompts disabled (GIT_TERMINAL_PROMPT=0)' })
      }
      return new Promise((resolve) => {
        resolveSync = (result) => {
          if (result && result.ok) pulled = true
          resolve(result)
        }
      })
    }
  }
  const mock = createFrameMock({ handlers })
  const { document } = loadFrame('panel.html', mock)
  await waitFor(
    () => document.querySelector('.monaco-list-row.wt-row .sync-btn')?.getAttribute('title') === 'Pull 7 commits from origin/develop',
    'remote sync button loaded'
  )
  const syncBtn = document.querySelector('.monaco-list-row.wt-row .sync-btn') as HTMLElement
  assert.match(syncBtn.textContent ?? '', /7↓ 0↑/)
  const loadsBefore = scLoads
  syncBtn.click()
  await waitFor(() => syncCalls.length === 1, 'remote sc.sync request')
  assert.equal(
    mock.calls.find((call) => call.name === 'sc.sync')?.options?.timeoutMs,
    120000,
    'sc.sync panel request waits past 30s default'
  )
  assert.equal(syncCalls[0].hostId, REMOTE_FRAME_HOST)
  assert.equal(syncCalls[0].path, REMOTE_FRAME_ROOT)
  assert.equal(syncCalls[0].workspaceId, REMOTE_FRAME_WS)
  const progressToast = await waitFor(
    () => document.querySelector('.panel-toast.progress') as HTMLElement | null,
    'sync progress toast'
  )
  assert.match(progressToast.textContent ?? '', /正在同步/)
  assert.match(progressToast.textContent ?? '', /Pull 7 commits on|Pull 7 commits from origin\/develop/)
  assert.match(progressToast.textContent ?? '', /Remote helper \(SSH\)/)
  const busyBtn = await waitFor(
    () => {
      const label = document.querySelector('.monaco-list-row.wt-row .sync-btn') as HTMLElement | null
      return label && label.classList.contains('syncing') ? label : null
    },
    'sync busy state'
  )
  assert.ok(isActionDisabled(busyBtn), 'sync action disabled while syncing')
  assert.equal(busyBtn.getAttribute('aria-busy'), 'true')
  assert.ok(busyBtn.querySelector('.codicon-sync.codicon-modifier-spin'), 'sync codicon spins while syncing')
  assert.match(busyBtn.textContent ?? '', /Syncing/)
  const refreshDisabledDuringSync = document.querySelector('.monaco-list-row.wt-row .refresh-btn') as HTMLElement
  assert.ok(isActionDisabled(refreshDisabledDuringSync), 'refresh disabled while sync busy')
  assert.ok(document.querySelector('.monaco-progress-container.active.infinite'), 'progress bar shown while busy')
  resolveSync!({ ok: true })
  const successToast = await waitFor(
    () => document.querySelector('.panel-toast.success') as HTMLElement | null,
    'sync success toast'
  )
  assert.match(successToast.textContent ?? '', /已同步 sample-repo \/ develop/)
  assert.match(successToast.textContent ?? '', /ahead 0 \/ behind 0/)
  await waitFor(() => scLoads > loadsBefore, 'forced sc.data refresh after sync')
  assert.ok(scLoads >= loadsBefore + 1, 'forced sc.data refresh after sync')
  await waitFor(
    () => /Synchronize Changes \(origin\/develop\)/.test(document.querySelector('.monaco-list-row.wt-row .sync-btn')?.getAttribute('title') ?? ''),
    'sync button refreshed'
  )
  assert.equal(/[0-9]+[↓↑]/.test(document.querySelector('.monaco-list-row.wt-row .sync-btn')?.textContent ?? ''), false)
  assert.match(document.getElementById('status-msg')?.textContent ?? '', /Synchronized/)
  assert.equal(document.querySelector('.monaco-progress-container.active'), null, 'progress bar hidden after sync')
  // Explicit refresh click shows the refresh button busy spinner, blocks duplicate refresh, then clears.
  const loadsBeforeRefresh = scLoads
  holdNextSc = true
  const refreshBtn = document.querySelector('.monaco-list-row.wt-row .refresh-btn') as HTMLElement
  assert.equal(refreshBtn.title, 'Refresh')
  refreshBtn.click()
  const refreshingBtn = await waitFor(
    () => document.querySelector('.monaco-list-row.wt-row .refresh-btn.refreshing') as HTMLElement | null,
    'refresh button spinner'
  )
  assert.ok(isActionDisabled(refreshingBtn))
  assert.equal(refreshingBtn.getAttribute('aria-busy'), 'true')
  assert.ok(
    refreshingBtn.classList.contains('codicon-refresh') &&
      refreshingBtn.classList.contains('codicon-modifier-spin')
  )
  assert.ok(isActionDisabled(document.querySelector('.monaco-list-row.wt-row .sync-btn') as HTMLElement))
  ;(document.querySelector('.monaco-list-row.wt-row .refresh-btn') as HTMLElement).click()
  await sleep(20)
  assert.equal(scLoads, loadsBeforeRefresh + 1, 'duplicate refresh click ignored while refreshing')
  resolveHeldSc!({
    repoKey: REMOTE_FRAME_KEY,
    path: REMOTE_FRAME_ROOT,
    branch: 'develop',
    detached: false,
    head: 'a1c4fa35892e98ba1533731f1347de30ee07d10c',
    changes: [],
    upstream: 'origin/develop',
    ahead: 0,
    behind: 0,
    repoName: 'sample-repo'
  })
  await waitFor(
    () => document.querySelector('.monaco-list-row.wt-row .refresh-btn.refreshing') === null,
    'refresh spinner cleared'
  )
  const refreshedBtn = document.querySelector('.monaco-list-row.wt-row .refresh-btn') as HTMLElement
  assert.equal(isActionDisabled(refreshedBtn), false)
  assert.equal(refreshedBtn.getAttribute('aria-busy'), 'false')
  assert.equal(
    isActionDisabled(document.querySelector('.monaco-list-row.wt-row .sync-btn') as HTMLElement),
    false
  )
  // Failure path: explicit sticky error toast + status, button re-enabled, sc.data refreshed.
  const loadsBeforeError = scLoads
  failNext = true
  ;(document.querySelector('.monaco-list-row.wt-row .sync-btn') as HTMLElement).click()
  await waitFor(() => syncCalls.length === 2, 'second remote sc.sync request')
  const errorToast = await waitFor(
    () => document.querySelector('.panel-toast.error') as HTMLElement | null,
    'sync error toast'
  )
  assert.match(errorToast.textContent ?? '', /同步失败：sample-repo \/ develop/)
  assert.match(errorToast.textContent ?? '', /authentication failed/)
  assert.match(document.getElementById('status-msg')?.textContent ?? '', /Sync failed: authentication failed/)
  await waitFor(() => scLoads > loadsBeforeError, 'sc.data refresh after failed sync')
  const recoveredSync = document.querySelector('.monaco-list-row.wt-row .sync-btn') as HTMLElement
  assert.equal(isActionDisabled(recoveredSync), false)
  assert.equal(recoveredSync.getAttribute('aria-busy'), 'false')
})
test('Git Graph shows Remote helper (SSH) for mapped remote workspaces and Repository Settings clears mappings', async () => {
  const remoteMeta = {
    repoKey: REMOTE_FRAME_KEY,
    workspaceId: REMOTE_FRAME_WS,
    repoName: 'sample-repo',
    hostId: REMOTE_FRAME_HOST,
    path: REMOTE_FRAME_ROOT,
    branch: 'develop'
  }
  const baseHandlers = graphFixtureHandlers({ repoPaths: ['C:/repo', 'C:/other'], limitCalls: [] })
  let graphRemoteHosts = [REMOTE_FRAME_MAPPING]
  const handlers: Record<string, (input: any) => unknown> = {
    ...baseHandlers,
    'meta.workspaces': () => ({
      repos: [
        {
          key: REMOTE_FRAME_KEY,
          projectId: '00000000-0000-4000-8000-000000000002',
          name: 'sample-repo',
          hostId: REMOTE_FRAME_HOST,
          path: REMOTE_FRAME_ROOT,
          main: null,
          worktrees: [
            {
              id: REMOTE_FRAME_WS,
              name: 'develop',
              path: REMOTE_FRAME_ROOT,
              branch: 'develop',
              isMain: true,
              isActive: true,
              hostId: REMOTE_FRAME_HOST,
              state: null,
              repoKey: REMOTE_FRAME_KEY
            }
          ]
        }
      ],
      focusedWorkspaceId: REMOTE_FRAME_WS
    }),
    'remote.config': (input) => {
      if (!input) return { mode: 'helper', hosts: graphRemoteHosts, saved: false }
      if (input.reset) {
        graphRemoteHosts = []
        return { mode: 'helper', hosts: [], saved: true }
      }
      graphRemoteHosts = input.hosts || []
      return { mode: input.mode, hosts: graphRemoteHosts, saved: true }
    }
  }
  const mock = createFrameMock({ meta: remoteMeta, handlers })
  const { document } = loadFrame('graph-legacy.html', mock)
  await waitFor(() => document.querySelectorAll('#commit-body tr.row.commit').length === 4, 'remote graph rows')
  const badge = document.getElementById('remote-badge') as HTMLElement
  assert.equal(badge.hidden, false)
  assert.equal(badge.textContent, 'Remote helper (SSH)')
  assert.match(badge.title, /Remote helper \(SSH\)/)

  // Git Graph writes still carry the remote hostId so the worker routes to the helper.
  mock.calls.length = 0
  ;(document.getElementById('fetch-btn') as HTMLButtonElement).click()
  await waitFor(() => mock.calls.some((call) => call.name === 'git.op'), 'remote graph fetch')
  const fetchCall = mock.calls.find((call) => call.name === 'git.op')
  assert.equal(fetchCall?.input.hostId, REMOTE_FRAME_HOST)
  assert.equal(fetchCall?.input.path, REMOTE_FRAME_ROOT)

  // Repository Settings shows Remote Execution summary and can clear mappings.
  mock.calls.length = 0
  ;(document.getElementById('settings-btn') as HTMLButtonElement).click()
  await waitFor(
    () => {
      const settings = document.querySelector('.modal')
      return settings && /Remote Execution/.test(settings.textContent ?? '') && /mappings: 1/.test(settings.textContent ?? '')
        ? settings
        : null
    },
    'remote execution settings section'
  )
  const settings = document.querySelector('.modal') as HTMLElement
  assert.ok(Array.from(settings.querySelectorAll('button')).some((btn) => btn.textContent === 'Clear Mappings'))
  mock.calls.length = 0
  ;(Array.from(settings.querySelectorAll('button')).find((btn) => btn.textContent === 'Clear Mappings') as HTMLButtonElement).click()
  await waitFor(
    () => mock.calls.some((call) => call.name === 'remote.config' && call.input && call.input.reset === true),
    'graph clear mappings request'
  )
  await waitFor(
    () => /mappings: 0/.test(document.querySelector('.modal')?.textContent ?? ''),
    'graph mappings count updated'
  )

  // Local workspaces keep the badge hidden.
  const localState = { repoPaths: ['C:/repo', 'C:/other'], limitCalls: [] as number[] }
  const localMock = createFrameMock({ meta: GRAPH_META, handlers: graphFixtureHandlers(localState) })
  const localFrame = loadFrame('graph-legacy.html', localMock)
  await waitFor(() => localFrame.document.querySelectorAll('#commit-body tr.row.commit').length === 4, 'local graph rows')
  assert.equal((localFrame.document.getElementById('remote-badge') as HTMLElement).hidden, true)
})

test('Source Control session scope UI shows scope label, host badge, counts, other dirty group and session picker', async () => {
  const fixture = panelFixture()
  const remoteHostId = 'runtime:env-1'
  const sessionViewLogic = {
    key: 'host-key::/r/.git/sample-repo',
    projectId: 'sample-repo',
    name: 'sample-repo',
    hostId: remoteHostId,
    hostLabel: 'remote-server',
    path: '/remote/sample-workspace/sample-repo',
    totalChanges: 993,
    branchSummary: 'develop',
    relevance: 'session',
    main: null,
    worktrees: [
      {
        id: 'w-view',
        name: 'develop',
        path: '/remote/sample-workspace/sample-repo',
        branch: 'develop',
        isMain: true,
        isActive: false,
        hostId: remoteHostId,
        state: null,
        repoKey: 'host-key::/r/.git/sample-repo',
        dirtyCount: 993,
        counts: { staged: 0, unstaged: 0, untracked: 993, conflicted: 0, total: 993 },
        workspaceKnown: true,
        remoteDiscovered: true,
        relevance: 'session',
        autoExpand: true
      }
    ]
  }
  const sessionSubmodule = {
    key: 'host-key::/r/.git/modules/ui-manager',
    projectId: 'ui-manager',
    name: 'ui-manager',
    hostId: remoteHostId,
    hostLabel: 'remote-server',
    path: '/remote/sample-workspace/ui/ui-manager',
    totalChanges: 0,
    branchSummary: 'tmp/session',
    relevance: 'session',
    main: null,
    worktrees: [
      {
        id: 'remote-worktree:host-key::/remote/sample-workspace/ui/ui-manager',
        name: 'tmp/session',
        path: '/remote/sample-workspace/ui/ui-manager',
        branch: 'tmp/session',
        isMain: true,
        isActive: false,
        hostId: remoteHostId,
        state: null,
        repoKey: 'host-key::/r/.git/modules/ui-manager',
        dirtyCount: 0,
        counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 },
        workspaceKnown: false,
        remoteDiscovered: true,
        relevance: 'session',
        isSubmodule: true,
        autoExpand: false
      }
    ]
  }
  const otherDirty = {
    key: 'host-key::/r/.git/sample-logs',
    projectId: 'sample-logs',
    name: 'sample-logs',
    hostId: remoteHostId,
    hostLabel: 'remote-server',
    path: '/remote/sample-workspace/sample-logs',
    totalChanges: 26,
    branchSummary: 'develop',
    relevance: 'other',
    main: null,
    worktrees: [
      {
        id: 'remote-worktree:host-key::/remote/sample-workspace/sample-logs',
        name: 'develop',
        path: '/remote/sample-workspace/sample-logs',
        branch: 'develop',
        isMain: true,
        isActive: false,
        hostId: remoteHostId,
        state: null,
        repoKey: 'host-key::/r/.git/sample-logs',
        dirtyCount: 26,
        counts: { staged: 0, unstaged: 26, untracked: 0, conflicted: 0, total: 26 },
        relevance: 'other',
        autoExpand: false
      }
    ]
  }
  const choices = [
    {
      key: 'bot:host-key:Bug:chat-took-over',
      kind: 'bot-chat',
      hostKey: 'host-key',
      hostId: remoteHostId,
      hostLabel: 'remote-server',
      botName: 'bugTriage',
      chatId: 'chat-took-over',
      chatTitle: 'Sample workspace session',
      scopeRoots: ['/remote/sample-workspace'],
      baseWorkspaces: ['/remote/sample-workspace'],
      updatedAt: 10,
      running: false,
      label: 'remote-server · bugTriage · Sample workspace session'
    },
    {
      key: 'bot:local:devTeam:chat-dev',
      kind: 'bot-chat',
      hostKey: 'local',
      hostId: 'local',
      hostLabel: 'Local',
      botName: 'devTeam',
      chatId: 'chat-dev',
      chatTitle: null,
      scopeRoots: [],
      baseWorkspaces: [],
      updatedAt: 5,
      running: true,
      label: 'Local · devTeam'
    }
  ]
  let selected = choices[0].key
  const handlers: Record<string, (input: any) => unknown> = {
    ...fixture.handlers,
    'meta.workspaces': (input) => {
      if (input && typeof input.sessionKey === 'string') selected = input.sessionKey
      return {
        repos: [sessionViewLogic, sessionSubmodule],
        otherDirtyRepos: [otherDirty],
        otherDirtyCount: 1,
        focusedWorkspaceId: 'folder:bot-home',
        scope: 'session',
        scopeLabel: '会话 · bugTriage · Sample workspace session · remote-server',
        selectedSessionKey: selected,
        sessionChoices: choices,
        sessionHint: 'hint from worker',
        remoteDiscovery: { mappings: [], durationMs: 20 }
      }
    },
    'sc.data': (input) => ({
      repoKey: input.repoKey,
      path: input.path,
      branch: 'develop',
      detached: false,
      head: 'a'.repeat(40),
      changes:
        input.workspaceId === 'w-view'
          ? [{ path: 'promo.png', index: '?', worktree: '?' }]
          : []
    })
  }
  const mock = createFrameMock({ handlers })
  const { document } = loadFrame('panel.html', mock)
  await waitFor(
    () =>
      document.querySelectorAll('.repo-row .repo-name').length === 2 &&
      document.querySelector('.wt-counts'),
    'session repos rendered'
  )
  assert.match(document.querySelector('.scope-btn .scope-value')?.textContent ?? '', /Sample workspace session/)
  assert.equal(document.querySelector('.scope-hint')?.textContent, 'hint from worker')
  const headers = Array.from(document.querySelectorAll('.repo-row .repo-name')).map((n) => n.textContent)
  assert.deepEqual(headers, ['sample-repo', 'ui-manager'])
  // Row-level Remote helper/host badges are intentionally hidden; the Scope bar and
  // worktree Remote helper notice/guidance remain the remote indicators.
  assert.equal(document.querySelector('.remote-helper-badge'), null)
  assert.equal(document.querySelector('.repo-host-label'), null)
  assert.equal(document.querySelector('.repo-row .repo-header .host-badge'), null)
  assert.equal(document.querySelectorAll('.repo-row .repo-changes').length, 2)
  assert.equal(document.querySelectorAll('.repo-row .repo-branch').length, 2)
  assert.equal(document.querySelectorAll('.repo-row .actions .repo-graph-btn').length, 2)
  assert.equal(document.querySelector('.repo-changes')?.textContent, '993 changes')
  assert.equal(document.querySelector('.repo-branch')?.textContent, 'develop')
  assert.equal(
    wtRowById(document, 'w-view')?.querySelector('.wt-counts')?.textContent,
    'S0 U0 ?993 C0'
  )
  // Dirty session repo auto-expands and loads sc.data; clean submodule stays collapsed
  // with its discovery counts and the "linked/submodule" badges.
  assert.ok(wtRowById(document, 'w-view')?.classList.contains('expanded'))
  const subSection = wtRowById(document, 'remote-worktree:host-key::/remote/sample-workspace/ui/ui-manager')
  assert.ok(subSection)
  assert.equal(subSection.classList.contains('expanded'), false)
  assert.equal(mock.calls.some((call) => call.name === 'sc.data' && call.input?.workspaceId?.includes('ui-manager')), false)
  // Other dirty repos are collapsed by default and not counted in the main header/status total.
  const otherHeader = document.querySelector('.other-dirty-header') as HTMLElement
  assert.equal(otherHeader.textContent, '其他有未提交修改的仓库 (1) [展开]')
  assert.equal(document.querySelector('.repo-row .repo-name')?.textContent, 'sample-repo')
  assert.equal(document.body.textContent?.includes('sample-logs') ?? false, false)
  assert.match(document.getElementById('status-main')?.textContent ?? '', /— 1 pending changes/)
  otherHeader.click()
  await waitFor(
    () => (document.querySelector('.other-dirty-header')?.textContent ?? '').includes('[收起]'),
    'other dirty group expands'
  )
  assert.ok(document.body.textContent?.includes('sample-logs'))
  // Session picker persists the selected key and sends it to the worker.
  ;(document.querySelector('.scope-btn') as HTMLElement).click()
  const menuItems = await waitFor(
    () => (panelMenuItems(document).length >= 4 ? panelMenuItems(document) : null),
    'session picker menu'
  )
  const labels = menuItems.map((item) => item.textContent ?? '')
  assert.ok(labels.some((label) => label.includes('自动（跟随当前聚焦工作区）')))
  assert.ok(labels.some((label) => label.includes('remote-server · bugTriage · Sample workspace session')))
  assert.ok(labels.some((label) => label.includes('自定义作用域根…')))
  mock.calls.length = 0
  ;(menuItems.find((item) => (item.textContent ?? '').includes('Local · devTeam')) as HTMLElement).click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) => call.name === 'meta.workspaces' && call.input?.sessionKey === 'bot:local:devTeam:chat-dev'
      ),
    'session key sent to worker'
  )
  assert.equal(mock.storage.get('sourceControl.sessionKey'), 'bot:local:devTeam:chat-dev')
})
test('Source Control restores persisted collapsed repo groups by repoKey', async () => {
  const fixture = panelFixture()
  const mock = createFrameMock({
    handlers: fixture.handlers,
    storage: { 'sourceControl.collapsedRepos': ['local::p2'] }
  })
  const { document } = loadFrame('panel.html', mock)
  await waitFor(
    () => document.querySelectorAll('.repo-row').length === 2,
    'repo headers rendered'
  )
  // beta (local::p2) is persisted collapsed: its worktree section is not rendered.
  assert.equal(document.querySelectorAll('.monaco-list-row.wt-row').length, 2, 'only alpha worktrees rendered')
  assert.equal(wtRowById(document, 'w3'), null, 'collapsed repo hides its worktree rows')
})
test('Source Control renders repo -> worktree -> changes tree hierarchy and wires repo/worktree View Git Graph buttons', async () => {
  const fixture = panelFixture()
  const remoteHostId = 'runtime:env-1'
  const css = readSrc('panel.css')
  const baseCss = readSrc('ui-next/ui-next.css')
  assert.match(css, /\.scm-pane-header\s*\{/s, 'VSCode-derived pane header styling exists')
  assert.match(css, /\.scm-view \.monaco-list-row\.wt-row \.wt-header\s*\{/s, 'worktree header row is styled')
  assert.match(css, /\.scm-view \.scm-editor\s*\{/s, 'VSCode SCM commit input editor is styled')
  assert.match(css, /\.changes-truncated\s*\{/s, 'truncation notice styling exists')
  assert.match(css, /\.panel-toast\.error\s*\{/s, 'error toast styling exists')
  assert.match(baseCss, /\.scm-view \.monaco-list-row \.resource/, 'ported VSCode scm.css resource rules are loaded')
  assert.match(baseCss, /\.monaco-progress-container/, 'ported VSCode progress bar rules are loaded')

  const viewLogicRepo = {
    key: 'host-key::/r/.git/sample-repo',
    projectId: 'sample-repo',
    name: 'sample-repo',
    hostId: remoteHostId,
    hostLabel: 'remote-server',
    path: '/remote/sample-workspace/sample-repo',
    totalChanges: 4,
    branchSummary: 'develop',
    relevance: 'session',
    main: null,
    worktrees: [
      {
        id: 'w-view-main',
        name: 'develop',
        path: '/remote/sample-workspace/sample-repo',
        branch: 'develop',
        isMain: true,
        isActive: false,
        hostId: remoteHostId,
        state: null,
        repoKey: 'host-key::/r/.git/sample-repo',
        dirtyCount: 3,
        counts: { staged: 0, unstaged: 1, untracked: 2, conflicted: 0, total: 3 },
        workspaceKnown: true,
        remoteDiscovered: true,
        relevance: 'session',
        autoExpand: true
      },
      {
        id: 'w-view-linked',
        name: 'tmp/linked',
        path: '/remote/sample-workspace/.phase1/sample-repo',
        branch: 'tmp/linked',
        isMain: false,
        isActive: true,
        hostId: remoteHostId,
        state: null,
        repoKey: 'host-key::/r/.git/sample-repo',
        dirtyCount: 1,
        counts: { staged: 0, unstaged: 0, untracked: 1, conflicted: 0, total: 1 },
        workspaceKnown: true,
        remoteDiscovered: true,
        relevance: 'session',
        isLinkedWorktree: true,
        autoExpand: false
      }
    ]
  }
  const submoduleRepo = {
    key: 'host-key::/r/.git/modules/ui-manager',
    projectId: 'ui-manager',
    name: 'ui/ui-manager',
    hostId: remoteHostId,
    hostLabel: 'remote-server',
    path: '/remote/sample-workspace/ui/ui-manager',
    totalChanges: 0,
    branchSummary: 'tmp/session',
    relevance: 'session',
    main: null,
    worktrees: [
      {
        id: 'remote-worktree:host-key::/remote/sample-workspace/ui/ui-manager',
        name: 'tmp/session',
        path: '/remote/sample-workspace/ui/ui-manager',
        branch: 'tmp/session',
        isMain: true,
        isActive: false,
        hostId: remoteHostId,
        state: null,
        repoKey: 'host-key::/r/.git/modules/ui-manager',
        dirtyCount: 0,
        counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 },
        workspaceKnown: false,
        remoteDiscovered: true,
        relevance: 'session',
        isSubmodule: true,
        autoExpand: false
      }
    ]
  }
  const graphRequests: any[] = []
  const handlers: Record<string, (input: any) => unknown> = {
    ...fixture.handlers,
    'meta.workspaces': () => ({
      repos: [viewLogicRepo, submoduleRepo],
      focusedWorkspaceId: 'folder:bot-home',
      scope: 'session',
      scopeLabel: '会话 · bugTriage · Sample workspace session · remote-server',
      selectedSessionKey: 'bot:host-key:Bug:chat',
      sessionChoices: []
    }),
    'sc.data': (input) => ({
      repoKey: input.repoKey,
      path: input.path,
      branch: input.workspaceId === 'w-view-main' ? 'develop' : 'tmp/linked',
      detached: false,
      head: 'b'.repeat(40),
      changes:
        input.workspaceId === 'w-view-main'
          ? [
              { path: 'src/main.ts', index: ' ', worktree: 'M' },
              { path: 'new.txt', index: '?', worktree: '?' }
            ]
          : [{ path: 'linked.txt', index: '?', worktree: '?' }]
    }),
    'graph.open': (input) => {
      graphRequests.push(input)
      if (String(input.workspaceId).startsWith('remote-worktree:')) {
        return {
          opened: true,
          bridged: true,
          visible: true,
          bridgeWorkspaceId: 'w-local',
          path: '/local/.orca-git-graph/ui_ui-manager.orcg'
        }
      }
      return { opened: true, path: `/remote/.orca-git-graph/${String(input.repoName).replace(/\//g, '_')}.orcg` }
    }
  }
  const mock = createFrameMock({ handlers })
  const { window, document } = loadFrame('panel.html', mock)
  await waitFor(
    () =>
      document.querySelectorAll('.repo-row').length === 2 &&
      document.querySelector('.monaco-list-row.wt-row.expanded') &&
      document.querySelector('.monaco-list-row.file-row'),
    'tree hierarchy rendered'
  )

  // Flat VirtualList rows preserve repo -> worktree -> changes hierarchy order and scopes.
  const viewGroup = repoRowByName(document, 'sample-repo') as HTMLElement
  const subGroup = repoRowByName(document, 'ui/ui-manager') as HTMLElement
  assert.ok(viewGroup && subGroup)
  assert.equal(viewGroup.dataset.repoKey, 'host-key::/r/.git/sample-repo')
  assert.equal(viewGroup.querySelector('.monaco-provider, .scm-provider')?.querySelector('.repo-name')?.textContent, 'sample-repo')
  const mainSection = wtRowById(document, 'w-view-main') as HTMLElement
  const linkedSection = wtRowById(document, 'w-view-linked') as HTMLElement
  assert.ok(mainSection && linkedSection)
  assert.equal(mainSection.dataset.repoKey, 'host-key::/r/.git/sample-repo')
  assert.ok(mainSection.classList.contains('main'))
  assert.ok(mainSection.classList.contains('expanded'))
  assert.ok(linkedSection.classList.contains('linked'))
  assert.ok(linkedSection.classList.contains('active'))
  assert.equal(linkedSection.querySelector('.current-badge')?.textContent, '当前')
  assert.equal(linkedSection.querySelector('.wt-header .wt-badge.linked-badge')?.textContent, 'linked')
  const rows = panelRows(document)
  const repoIndex = rows.indexOf(viewGroup)
  const mainIndex = rows.indexOf(mainSection)
  const linkedIndex = rows.indexOf(linkedSection)
  assert.ok(mainIndex > repoIndex, 'worktree row renders under its repo row')
  assert.ok(linkedIndex > mainIndex, 'linked worktree renders under the same repo')
  const inputIndex = rows.findIndex((row) => row.classList.contains('input-row') && row.dataset.wtId === 'w-view-main')
  const commitIndex = rows.findIndex((row) => row.classList.contains('commit-row-row') && row.dataset.wtId === 'w-view-main')
  const groupIndex = rows.findIndex((row) => row.classList.contains('group-row') && row.dataset.wtId === 'w-view-main')
  const fileIndex = rows.findIndex((row) => row.classList.contains('file-row') && row.dataset.wtId === 'w-view-main')
  assert.ok(inputIndex > mainIndex && commitIndex > inputIndex, 'input/commit rows live under the worktree')
  assert.ok(groupIndex > commitIndex && fileIndex > groupIndex, 'changes tree lives under the worktree')
  assert.ok(document.querySelector('.monaco-list-row.input-row[data-wt-id="w-view-main"] .monaco-tl-twistie.force-no-twistie'))
  assert.ok(document.querySelector('.monaco-list-row.group-row[data-wt-id="w-view-main"] .monaco-tl-twistie.collapsible'))

  // Repo-level button picks the active worktree of that repo; worktree-level button picks the clicked row.
  const repoGraphBtn = viewGroup.querySelector('.repo-graph-btn') as HTMLElement
  assert.ok(repoGraphBtn, 'repo row has its own View Git Graph action')
  repoGraphBtn.click()
  await waitFor(() => graphRequests.length === 1, 'repo-level graph.open request')
  assert.equal(graphRequests[0].workspaceId, 'w-view-linked')
  assert.equal(graphRequests[0].path, '/remote/sample-workspace/.phase1/sample-repo')
  assert.equal(graphRequests[0].repoKey, 'host-key::/r/.git/sample-repo')
  assert.equal(graphRequests[0].repoName, 'sample-repo')
  assert.equal(graphRequests[0].hostId, remoteHostId)
  await waitFor(() => document.querySelector('.panel-toast.success'), 'success toast for real remote id')
  const success = document.querySelector('.panel-toast.success') as HTMLElement
  assert.match(success.textContent ?? '', /已打开 Git Graph：sample-repo \/ tmp\/linked/)
  assert.match(success.textContent ?? '', /远程工作区.*标签页已打开/)
  assert.match(success.textContent ?? '', /remote\/\.orca-git-graph/)

  await waitFor(() => wtRowById(document, 'w-view-main'), 'panel rebuild after graph toast')
  const mainNow = wtRowById(document, 'w-view-main') as HTMLElement
  ;(mainNow.querySelector('.action-label[title="View Git Graph (git log)"]') as HTMLElement).click()
  await waitFor(() => graphRequests.length === 2, 'worktree-level graph.open request')
  assert.equal(graphRequests[1].workspaceId, 'w-view-main')
  assert.equal(graphRequests[1].path, '/remote/sample-workspace/sample-repo')

  // Unregistered discovered remote repo (synthetic id) bridges into the local
  // visible workspace and shows success feedback with the bridge note.
  await waitFor(() => repoRowByName(document, 'ui/ui-manager'), 'panel rebuild after worktree graph')
  const subNow = repoRowByName(document, 'ui/ui-manager') as HTMLElement
  ;(subNow.querySelector('.repo-graph-btn') as HTMLElement).click()
  await waitFor(() => graphRequests.length === 3, 'unregistered repo graph.open request')
  assert.equal(graphRequests[2].workspaceId, 'remote-worktree:host-key::/remote/sample-workspace/ui/ui-manager')
  assert.equal(graphRequests[2].repoName, 'ui/ui-manager')
  await waitFor(
    () => {
      const toast = document.querySelector('.panel-toast.success') as HTMLElement | null
      return Boolean(
        toast &&
          /已打开 Git Graph：ui\/ui-manager/.test(toast.textContent ?? '') &&
          /已在当前窗口打开 Git Graph 标签页/.test(toast.textContent ?? '')
      )
    },
    'synthetic repo bridged graph success toast'
  )
  assert.equal(document.querySelector('.panel-toast.error'), null)
  const syntheticSuccess = document.querySelector('.panel-toast.success') as HTMLElement
  assert.match(syntheticSuccess.textContent ?? '', /ui_ui-manager\.orcg/)

  // Topbar Collapse All collapses repo groups (hiding worktree rows) and toggles to Expand All.
  const collapseBtn = document.getElementById('collapse-all') as HTMLElement
  assert.equal(collapseBtn.title, 'Collapse All Repositories')
  collapseBtn.click()
  await waitFor(
    () => document.querySelectorAll('.repo-row').length === 2 && document.querySelectorAll('.monaco-list-row.wt-row').length === 0,
    'collapse all remote repo groups'
  )
  assert.equal(collapseBtn.title, 'Expand All Repositories')
  assert.equal(collapseBtn.getAttribute('aria-label'), 'Expand All Repositories')
  assert.ok(collapseBtn.classList.contains('collapse-all-expand'))

  // Collapsing a repo row hides its worktree rows as a tree node.
  collapseBtn.click()
  await waitFor(() => document.querySelectorAll('.monaco-list-row.wt-row').length === 3, 'expand all remote repo groups')
  assert.equal(collapseBtn.title, 'Collapse All Repositories')
  const viewRepoNow = repoRowByName(document, 'sample-repo') as HTMLElement
  viewRepoNow.dispatchEvent(mouse(window, 'click'))
  await waitFor(
    () =>
      !Array.from(document.querySelectorAll('.monaco-list-row.wt-row')).some(
        (row) => row.getAttribute('data-repo-key') === 'host-key::/r/.git/sample-repo'
      ),
    'repo children collapsed'
  )
})
test('Collapse All toggles to Expand All, persists collapsed repoKey state and restores it across reload', async () => {
  const fixture = panelFixture()
  const mock = createFrameMock({ handlers: fixture.handlers })
  const { document } = loadFrame('panel.html', mock)
  await waitFor(
    () =>
      document.querySelectorAll('.repo-row').length === 2 &&
      document.querySelectorAll('.monaco-list-row.wt-row').length === 3 &&
      document.querySelector('.monaco-list-row.wt-row.main.expanded'),
    'panel loaded'
  )
  const button = document.getElementById('collapse-all') as HTMLElement
  assert.equal(button.title, 'Collapse All Repositories')
  assert.equal(button.getAttribute('aria-label'), 'Collapse All Repositories')
  assert.ok(!button.classList.contains('collapse-all-expand'))
  button.click()
  await waitFor(
    () => document.querySelectorAll('.repo-row').length === 2 && document.querySelectorAll('.monaco-list-row.wt-row').length === 0,
    'topbar collapse all'
  )
  assert.equal(button.title, 'Expand All Repositories')
  assert.equal(button.getAttribute('aria-label'), 'Expand All Repositories')
  assert.ok(button.classList.contains('collapse-all-expand'))
  await waitFor(
    () => JSON.stringify(Array.from((mock.storage.get('sourceControl.collapsedRepos') as string[]) ?? [])) === JSON.stringify(['local::p1', 'local::p2']),
    'collapsed repo keys persisted'
  )
  ;(document.getElementById('views') as HTMLElement).click()
  await waitFor(() => panelMenuItems(document).length === 5, 'views menu')
  assert.deepEqual(
    panelMenuItems(document).map((item) => item.textContent),
    [
      'Refresh All',
      'Expand All Repositories',
      'Open Git Graph for Focused Worktree',
      'Reuse one preview Diff tab',
      'Reuse one preview Git Graph tab'
    ]
  )
  ;(document.getElementById('views') as HTMLElement).click()
  await waitFor(() => panelMenuItems(document).length === 0, 'views menu closed')

  // Reload with persisted collapsed repo keys: repo rows stay collapsed and the button offers Expand All.
  const mock2 = createFrameMock({
    handlers: fixture.handlers,
    storage: { 'sourceControl.collapsedRepos': ['local::p1', 'local::p2'] }
  })
  const second = loadFrame('panel.html', mock2)
  await waitFor(
    () =>
      second.document.querySelectorAll('.repo-row').length === 2 &&
      second.document.querySelectorAll('.monaco-list-row.wt-row').length === 0,
    'persisted collapsed repo state restored'
  )
  const button2 = second.document.getElementById('collapse-all') as HTMLElement
  assert.equal(button2.title, 'Expand All Repositories')
  assert.ok(button2.classList.contains('collapse-all-expand'))
  button2.click()
  await waitFor(
    () => second.document.querySelectorAll('.monaco-list-row.wt-row').length === 3,
    'topbar expand all restores repo children'
  )
  assert.equal(button2.title, 'Collapse All Repositories')
  assert.ok(!button2.classList.contains('collapse-all-expand'))
  assert.deepEqual(Array.from(mock2.storage.get('sourceControl.collapsedRepos') as string[]), [])
  assert.ok(second.document.querySelector('.monaco-list-row.wt-row.main.expanded'), 'main worktree auto-expands again')
})
test('Git Graph ref folding, Find Aa/regex toggles, branch filter input and settings tabs work', async () => {
  const state = { repoPaths: ['C:/repo', 'C:/other'], limitCalls: [] as number[] }
  const baseHandlers = graphFixtureHandlers(state)
  const mock = createFrameMock({ meta: GRAPH_META, handlers: baseHandlers })
  const { window, document } = loadFrame('graph-legacy.html', mock)
  await waitFor(() => document.querySelectorAll('#commit-body tr.row.commit').length === 4, 'graph rows')

  // Find: Aa (match case) and .* (regex) inline toggles.
  ;(document.getElementById('find-btn') as HTMLButtonElement).click()
  const findInput = document.getElementById('find-input') as HTMLInputElement
  findInput.value = 'MERGE'
  findInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  await waitFor(() => /1 of 1/.test(document.getElementById('find-count')?.textContent ?? ''), 'case-insensitive find')
  const caseBtn = document.getElementById('find-case') as HTMLButtonElement
  const regexBtn = document.getElementById('find-regex') as HTMLButtonElement
  caseBtn.click()
  assert.equal(caseBtn.getAttribute('aria-pressed'), 'true')
  await waitFor(() => /0 of 0/.test(document.getElementById('find-count')?.textContent ?? ''), 'case-sensitive misses')
  caseBtn.click()
  await waitFor(() => /1 of 1/.test(document.getElementById('find-count')?.textContent ?? ''), 'case-sensitive off')
  regexBtn.click()
  assert.equal(regexBtn.getAttribute('aria-pressed'), 'true')
  findInput.value = 'merge|revert'
  findInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  await waitFor(() => /of 2/.test(document.getElementById('find-count')?.textContent ?? ''), 'regex find')
  regexBtn.click()
  ;(document.getElementById('find-close') as HTMLButtonElement).click()

  // Branch filter input inside the Branches panel.
  ;(document.getElementById('branches-select') as HTMLButtonElement).click()
  const branchPanel = await waitFor(() => document.querySelector('.branches-panel'), 'branches panel')
  const filterInput = branchPanel.querySelector('.branch-filter-input') as HTMLInputElement
  assert.ok(filterInput, 'branch filter input')
  filterInput.value = 'feature'
  filterInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  const branchRows = Array.from(branchPanel.querySelectorAll('.branch-row[data-branch]')) as HTMLElement[]
  const featureRow = branchRows.find((row) => row.dataset.branch === 'feature/x')!
  const mainRow = branchRows.find((row) => row.dataset.branch === 'main')!
  assert.equal(featureRow.hidden, false)
  assert.equal(mainRow.hidden, true)
  filterInput.value = ''
  filterInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  assert.equal(mainRow.hidden, false)
  window.dispatchEvent(key(window, 'Escape'))

  // Settings: General / User Details tabs and 1.4.6-mapped behavior options.
  ;(document.getElementById('settings-btn') as HTMLButtonElement).click()
  const modal = await waitFor(
    () => {
      const node = document.querySelector('.modal')
      return node && /General/.test(node.textContent ?? '') ? node : null
    },
    'settings modal'
  )
  const tabs = Array.from(modal.querySelectorAll('.settings-tab')).map((tab) => tab.textContent)
  assert.deepEqual(tabs, ['General', 'User Details'])
  const dateFormatSelect = modal.querySelector('.general-dateFormat') as HTMLSelectElement
  dateFormatSelect.value = 'Date Only'
  dateFormatSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
  await waitFor(
    () => {
      const saved = mock.storage.get('repoSettings:local::p1') as { dateFormat?: string } | undefined
      return saved?.dateFormat === 'Date Only'
    },
    'date format persisted'
  )
  await waitFor(
    () => (document.querySelector('#commit-body tr.row.commit .col-date')?.textContent ?? '') === '25 Dec 2026',
    'date-only table formatting'
  )

  ;(tabs.length ? (modal.querySelectorAll('.settings-tab')[1] as HTMLButtonElement).click() : null)
  await waitFor(
    () => (modal.querySelector('.user-name-input') as HTMLInputElement | null)?.value === 'Alice',
    'user details loaded'
  )
  const nameInput = modal.querySelector('.user-name-input') as HTMLInputElement
  const emailInput = modal.querySelector('.user-email-input') as HTMLInputElement
  nameInput.value = 'Bob'
  emailInput.value = 'bob@example.com'
  mock.calls.length = 0
  ;(modal.querySelector('.user-details-save') as HTMLButtonElement).click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) =>
          call.name === 'git.userDetails' &&
          call.input.save === true &&
          call.input.userName === 'Bob' &&
          call.input.userEmail === 'bob@example.com'
      ),
    'user details save request'
  )
  await waitFor(
    () => /Saved Git user details/.test(modal.textContent ?? ''),
    'user details saved status'
  )
  ;(modal.querySelectorAll('.settings-tab')[0] as HTMLButtonElement).click()
  assert.ok(modal.querySelector('.general-dateType'), 'General tab restored')
  ;(document.querySelector('.modal .dialog-btn') as HTMLButtonElement).click()

  // Fold long ref lists (4 visible + "+N") while keeping the commit subject visible.
  const manyRefs = [
    { name: 'main', type: 'head', color: '#0085d9' },
    { name: 'origin/main', type: 'remote', color: '#d9008f' },
    { name: 'v1.0', type: 'tag', color: '#e8a33d' },
    { name: 'stash@{0}', type: 'stash', color: '#8957e5' },
    { name: 'feature/a', type: 'branch', color: '#00d90a' },
    { name: 'feature/b', type: 'branch', color: '#d98500' }
  ]
  const foldHandlers = {
    ...baseHandlers,
    'graph.data': (input: any) => ({
      repoKey: input.repoKey,
      repoName: input.repoName || 'demo',
      path: input.path,
      branch: 'main',
      detached: false,
      truncated: false,
      uncommitted: { count: 0, date: null },
      commits: [
        {
          hash: HASH_MERGE,
          parents: [],
          subject: 'subject stays visible',
          author: 'Alice',
          authorEmail: 'alice@example.com',
          authorDate: new Date(2026, 11, 25, 16, 31).getTime(),
          commitDate: new Date(2026, 11, 25, 16, 31).getTime(),
          refs: manyRefs,
          lane: 0,
          inputSwimlanes: [{ id: HASH_MERGE, color: '#0085d9' }],
          outputSwimlanes: [],
          kind: 'HEAD',
          muted: false
        }
      ]
    })
  }
  const foldMock = createFrameMock({ meta: GRAPH_META, handlers: foldHandlers })
  const foldFrame = loadFrame('graph-legacy.html', foldMock)
  await waitFor(() => foldFrame.document.querySelector('#commit-body tr.row.commit'), 'fold commit row')
  const row = foldFrame.document.querySelector('#commit-body tr.row.commit') as HTMLElement
  assert.equal(row.querySelectorAll('.git-ref').length, 4, 'ref pills folded to 4')
  const more = row.querySelector('.git-ref-more') as HTMLElement
  assert.equal(more.textContent, '+2')
  assert.match(more.title, /feature\/a/)
  assert.match(more.title, /feature\/b/)
  assert.equal(row.querySelector('.desc-subject')?.textContent, 'subject stays visible')
})

test('Source Control file/dir context menus and commit menu amend/push work', async () => {
  const fixture = panelFixture()
  const mock = createFrameMock({ handlers: fixture.handlers })
  const { window, document } = loadFrame('panel.html', mock)
  await waitFor(() => document.querySelectorAll('.monaco-list-row.file-row').length >= 7, 'panel loaded')

  // File context menu on Changes: Stage Changes.
  const newRow = fileRowByName(document, 'new.txt', 'w1') as HTMLElement
  newRow.dispatchEvent(mouse(window, 'contextmenu', { clientX: 30, clientY: 30 }))
  await waitFor(() => panelMenuItems(document).length >= 4, 'file context menu')
  const fileLabels = panelMenuItems(document).map((item) => item.textContent)
  for (const expected of ['Open Changes (Diff)', 'Stage Changes', 'Discard Changes', 'Copy Path']) {
    assert.ok(fileLabels.includes(expected), 'file menu missing ' + expected)
  }
  mock.calls.length = 0
  ;(panelMenuItem(document, 'Stage Changes') as HTMLElement).click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) =>
          call.name === 'sc.stage' &&
          Array.isArray(call.input.files) &&
          call.input.files.length === 1 &&
          call.input.files[0] === 'new.txt'
      ),
    'file context stage request'
  )

  // Directory context menu on Changes (dir/sub in the feature worktree).
  await waitFor(() => document.querySelector('.monaco-list-row.folder-row[data-wt-id="w2"]'), 'panel rebuild')
  const dirRow = document.querySelector('.monaco-list-row.folder-row[data-wt-id="w2"]') as HTMLElement
  dirRow.dispatchEvent(mouse(window, 'contextmenu', { clientX: 30, clientY: 30 }))
  await waitFor(() => panelMenuItem(document, 'Stage Changes'), 'dir context menu')
  const dirLabels = panelMenuItems(document).map((item) => item.textContent)
  for (const expected of ['Stage Changes', 'Discard Changes', 'Copy Path']) {
    assert.ok(dirLabels.includes(expected), 'dir menu missing ' + expected)
  }
  mock.calls.length = 0
  ;(panelMenuItem(document, 'Stage Changes') as HTMLElement).click()
  await waitFor(
    () =>
      mock.calls.some(
        (call) =>
          call.name === 'sc.stage' &&
          Array.isArray(call.input.files) &&
          call.input.files.includes('dir/sub/file.ts')
      ),
    'dir context stage request'
  )

  // Staged directory menu uses Unstage Changes instead of Stage/Discard.
  await waitFor(() => document.querySelector('.monaco-list-row.folder-row[data-wt-id="w1"]'), 'panel rebuild after dir stage')
  const stagedDirRow = document.querySelector('.monaco-list-row.folder-row[data-wt-id="w1"]') as HTMLElement
  if (stagedDirRow) {
    stagedDirRow.dispatchEvent(mouse(window, 'contextmenu', { clientX: 30, clientY: 30 }))
    await waitFor(() => panelMenuItems(document).length > 0, 'staged dir context menu')
    const stagedLabels = panelMenuItems(document).map((item) => item.textContent)
    assert.ok(stagedLabels.includes('Unstage Changes'))
    assert.equal(stagedLabels.includes('Discard Changes'), false)
    window.dispatchEvent(key(window, 'Escape'))
    assert.equal(document.querySelector('.context-view'), null)
  }

  // Commit split-button menu: Amend Last Commit and Commit & Push.
  await waitFor(() => document.querySelector('.commit-row-row[data-wt-id="w1"] .commit-menu-btn'), 'commit menu button')
  ;(document.querySelector('.commit-row-row[data-wt-id="w1"] .commit-menu-btn') as HTMLElement).click()
  await waitFor(() => panelMenuItem(document, 'Amend Last Commit'), 'commit menu')
  mock.calls.length = 0
  ;(panelMenuItem(document, 'Amend Last Commit') as HTMLElement).click()
  await waitFor(
    () => mock.calls.some((call) => call.name === 'sc.commit' && call.input.amend === true),
    'amend request'
  )
  await waitFor(() => fileRowByName(document, 'new.txt', 'w1'), 'panel rebuild after amend')
  const textarea = document.querySelector(
    '.monaco-list-row.input-row[data-wt-id="w1"] textarea.scm-commit-textarea'
  ) as HTMLTextAreaElement
  textarea.value = 'feat: push me'
  textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
  ;(document.querySelector('.commit-row-row[data-wt-id="w1"] .commit-menu-btn') as HTMLElement).click()
  await waitFor(() => panelMenuItem(document, 'Commit & Push'), 'commit menu reopened')
  mock.calls.length = 0
  ;(panelMenuItem(document, 'Commit & Push') as HTMLElement).click()
  await waitFor(
    () =>
      mock.calls.some((call) => call.name === 'sc.commit' && call.input.message === 'feat: push me') &&
      mock.calls.some((call) => call.name === 'git.op' && call.input.action === 'push'),
    'commit & push requests'
  )
})
test('Source Control panel shows truncated count, bounded page and Load more for huge changes', async () => {
  const fixture = panelFixture()
  fixture.handlers['sc.data'] = (input: any) => {
    if (input.workspaceId === 'w1') {
      const offset = typeof input.offset === 'number' ? input.offset : 0
      const count = Math.min(3, Math.max(0, 51004 - offset))
      return {
        repoKey: 'local::p1',
        path: 'D:/alpha',
        branch: 'main',
        detached: false,
        head: '1'.repeat(40),
        upstream: 'origin/main',
        ahead: 0,
        behind: 0,
        changes: Array.from({ length: count }, (_, i) => ({
          path: `huge/dir/file-${offset + i}.txt`,
          index: '?',
          worktree: '?'
        })),
        totalChanges: 51004,
        counts: { staged: 0, unstaged: 0, untracked: 51004, conflicted: 0, total: 51004 },
        truncated: offset + count < 51004,
        offset,
        limit: 3,
        nextOffset: offset + count < 51004 ? offset + count : null
      }
    }
    return {
      repoKey: input.repoKey,
      path: input.path,
      branch: 'feature',
      detached: false,
      head: '2'.repeat(40),
      upstream: null,
      ahead: 0,
      behind: 0,
      changes: [],
      totalChanges: 0,
      counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 },
      truncated: false,
      offset: 0,
      limit: 500,
      nextOffset: null
    }
  }
  const mock = createFrameMock({ handlers: fixture.handlers })
  const { document } = loadFrame('panel.html', mock)
  await waitFor(
    () =>
      document.querySelectorAll('.monaco-list-row.file-row[data-wt-id="w1"]').length === 3 &&
      document.querySelector('.changes-truncated'),
    'truncated first page rendered'
  )
  const alphaText = () => document.querySelector('.changes-truncated-text')?.textContent ?? ''
  assert.match(alphaText(), /Showing 3 of 51004 changes/)
  assert.match(document.getElementById('status-main')?.textContent ?? '', /Source Control \(Ctrl\+Shift\+G\) — 51004 pending changes/)
  const more = document.querySelector('.load-more-changes') as HTMLElement
  assert.ok(more, 'Load more button rendered')
  mock.calls.length = 0
  more.click()
  await waitFor(
    () => document.querySelectorAll('.monaco-list-row.file-row[data-wt-id="w1"]').length === 6,
    'second page appended'
  )
  assert.ok(
    mock.calls.some(
      (call) => call.name === 'sc.data' && call.input?.workspaceId === 'w1' && call.input?.offset === 3
    ),
    'Load more requests sc.data at nextOffset'
  )
  assert.match(alphaText(), /Showing 6 of 51004 changes/)
  assert.match(document.getElementById('status-main')?.textContent ?? '', /51004 pending changes/)
})
test('Source Control sync reports stages immediately, clears busy, skips redundant sc.data and refreshes once in background', async () => {
  let scLoads = 0
  let holdNextSc = false
  let resolveHeldSc: ((value: any) => void) | null = null
  const syncResolvers: Array<(value: any) => void> = []
  const handlers: Record<string, (input: any) => unknown> = {
    'meta.workspaces': () => ({
      repos: [
        {
          key: REMOTE_FRAME_KEY,
          projectId: '00000000-0000-4000-8000-000000000002',
          name: 'sample-repo',
          hostId: REMOTE_FRAME_HOST,
          path: REMOTE_FRAME_ROOT,
          main: null,
          worktrees: [
            {
              id: REMOTE_FRAME_WS,
              name: 'develop',
              path: REMOTE_FRAME_ROOT,
              branch: 'develop',
              isMain: true,
              isActive: true,
              hostId: REMOTE_FRAME_HOST,
              state: null,
              repoKey: REMOTE_FRAME_KEY
            }
          ]
        }
      ],
      focusedWorkspaceId: REMOTE_FRAME_WS,
      scope: 'project'
    }),
    'sc.data': () => {
      scLoads += 1
      if (holdNextSc) {
        holdNextSc = false
        return new Promise((resolve) => {
          resolveHeldSc = resolve
        })
      }
      return {
        repoKey: REMOTE_FRAME_KEY,
        path: REMOTE_FRAME_ROOT,
        branch: 'develop',
        detached: false,
        head: 'a1c4fa35892e98ba1533731f1347de30ee07d10c',
        changes: [{ path: 'README.md', index: ' ', worktree: 'M' }],
        upstream: 'origin/develop',
        ahead: 1,
        behind: 0,
        repoName: 'sample-repo'
      }
    },
    'sc.sync': () =>
      new Promise((resolve) => {
        syncResolvers.push(resolve)
      })
  }
  const mock = createFrameMock({ handlers })
  const { document } = loadFrame('panel.html', mock)
  await waitFor(() => syncResolvers.length === 0 && document.querySelector('.monaco-list-row.wt-row .sync-btn'), 'sync panel loaded')
  const syncLabel = () => document.querySelector('.monaco-list-row.wt-row .sync-btn') as HTMLElement
  assert.equal(syncLabel().title, 'Push 1 commit to origin/develop')
  const loadsBeforeNoop = scLoads
  syncLabel().click()
  await waitFor(() => syncResolvers.length === 1, 'first sync request')
  const progressToast = await waitFor(
    () => document.querySelector('.panel-toast.progress') as HTMLElement | null,
    'staged progress toast'
  )
  assert.match(progressToast.textContent ?? '', /pushing 1 commit/)
  const busyBtn = document.querySelector('.monaco-list-row.wt-row .sync-btn') as HTMLElement
  assert.ok(isActionDisabled(busyBtn))
  assert.match(busyBtn.title, /Synchronizing… \(pushing 1 commit\)/)
  assert.ok(busyBtn.classList.contains('syncing'))

  // Up-to-date / push-only summary: no working-tree change => no sc.data rescan,
  // busy clears immediately and the toast shows stages + refreshed ahead/behind.
  syncResolvers.shift()!({
    ok: true,
    upstream: 'origin/develop',
    ahead: 0,
    behind: 0,
    workingTreeChanged: false,
    durationMs: 20,
    stages: [
      { name: 'fetch', durationMs: 12 },
      { name: 'pull', skipped: true, detail: 'already up to date' },
      { name: 'push', skipped: true, detail: 'nothing to push' }
    ]
  })
  const successToast = await waitFor(
    () => document.querySelector('.panel-toast.success') as HTMLElement | null,
    'summary success toast'
  )
  assert.match(successToast.textContent ?? '', /已同步 sample-repo \/ develop/)
  assert.match(successToast.textContent ?? '', /fetch 12ms/)
  assert.match(successToast.textContent ?? '', /push skipped/)
  assert.match(successToast.textContent ?? '', /ahead 0 \/ behind 0/)
  assert.equal(isActionDisabled(syncLabel()), false)
  assert.equal(document.getElementById('status-msg')?.textContent, 'Synchronized')
  assert.equal(scLoads, loadsBeforeNoop, 'unchanged working tree skips redundant sc.data')

  // Working tree changed (pull/ff): success/clear busy immediately, exactly one
  // background refresh; refresh does not hold the spinner/toast.
  await waitFor(
    () => syncLabel().getAttribute('title') === 'Synchronize Changes (origin/develop)',
    'button updated to up-to-date after summary'
  )
  const loadsBeforePull = scLoads
  holdNextSc = true
  syncLabel().click()
  await waitFor(() => syncResolvers.length === 1, 'second sync request')
  syncResolvers.shift()!({
    ok: true,
    upstream: 'origin/develop',
    ahead: 0,
    behind: 0,
    workingTreeChanged: true,
    stages: [
      { name: 'fetch', durationMs: 10 },
      { name: 'pull', durationMs: 4, detail: 'fast-forwarded' },
      { name: 'push', skipped: true, detail: 'nothing to push' }
    ]
  })
  await waitFor(() => scLoads === loadsBeforePull + 1, 'background sc.data refresh started once')
  const refreshBusyBtn = syncLabel()
  assert.equal(isActionDisabled(refreshBusyBtn), false, 'sync spinner cleared before background sc.data completes')
  assert.equal(refreshBusyBtn.classList.contains('syncing'), false)
  assert.equal(document.getElementById('status-msg')?.textContent, 'Refreshing Changes…')
  assert.match(document.querySelector('.panel-toast.success')?.textContent ?? '', /正在后台刷新 Changes…/)
  resolveHeldSc!({
    repoKey: REMOTE_FRAME_KEY,
    path: REMOTE_FRAME_ROOT,
    branch: 'develop',
    detached: false,
    head: 'b'.repeat(40),
    changes: [],
    upstream: 'origin/develop',
    ahead: 0,
    behind: 0,
    repoName: 'sample-repo'
  })
  await waitFor(() => document.getElementById('status-msg')?.textContent === 'Synchronized', 'refresh completes')
  assert.equal(scLoads, loadsBeforePull + 1, 'only one post-sync sc.data refresh')
})
test('Git Graph graph column/lanes use mhutchie geometry and expanded detail continues lanes without clipping', async () => {
  const state = { repoPaths: ['C:/repo', 'C:/other'], limitCalls: [] as number[] }
  const mock = createFrameMock({ meta: GRAPH_META, handlers: graphFixtureHandlers(state) })
  const { window, document } = loadFrame('graph-legacy.html', mock)
  const rows = (await waitFor(
    () => {
      const list = document.querySelectorAll('#commit-body tr.row.commit')
      return list.length === 4 ? list : null
    },
    'commit rows'
  )) as unknown as HTMLElement[]
  const rowFor = (hash: string) =>
    document.querySelector(`#commit-body tr.row.commit[data-hash="${hash}"]`) as HTMLElement
  const table = document.getElementById('commit-table') as HTMLElement
  const graphWidth = parseInt(table.style.getPropertyValue('--graph-width'), 10)
  assert.equal(graphWidth, 64, '2 lanes => svg 32 + 16 padding, min mhutchie column width 64')
  const graphCells = Array.from(document.querySelectorAll('#commit-body tr.row.commit td.col-graph'))
  assert.equal(graphCells.length, rows.length)
  for (const cell of graphCells) {
    const svg = cell.querySelector('svg.graph-svg') as SVGSVGElement
    assert.ok(svg)
    assert.equal(Number(svg.getAttribute('width')), graphWidth)
    assert.equal(Number(svg.getAttribute('height')), 24)
    const circle = svg.querySelector('circle.node') as SVGCircleElement
    assert.ok(circle)
    const cx = Number(circle.getAttribute('cx'))
    assert.ok(cx >= 8, 'first lane center has mhutchie offsetX=8, not clipped at left edge')
    assert.ok(cx <= graphWidth - 4, 'node stays inside graph column')
    assert.equal(Number(circle.getAttribute('r')), 4)
    for (const path of Array.from(svg.querySelectorAll('path.line'))) {
      const d = path.getAttribute('d') ?? ''
      assert.ok(d && !d.includes('NaN'))
      for (const match of d.matchAll(/-?\d+(?:\.\d+)?/g)) {
        const value = Number(match[0])
        assert.ok(value >= 0 && value <= graphWidth, 'path coordinate stays within graph column: ' + d)
      }
    }
  }
  const mergeSvg = rowFor(HASH_MERGE).querySelector('svg.graph-svg') as SVGSVGElement
  const mergeLines = Array.from(mergeSvg.querySelectorAll('path.line:not(.shaddow)')).map(
    (path) => path.getAttribute('d') ?? ''
  )
  assert.ok(mergeLines.some((d) => d.startsWith('M 8 ')), 'HEAD node line starts at offsetX=8')
  assert.ok(mergeLines.some((d) => d.includes('24')), 'second lane is spaced by grid.x=16 (x=24)')
  assert.equal(
    mergeSvg.querySelectorAll('path.shaddow').length,
    mergeSvg.querySelectorAll('path.line:not(.shaddow)').length,
    'each lane path has a mhutchie background shadow path'
  )

  rowFor(HASH_MERGE).dispatchEvent(mouse(window, 'click'))
  const inlineRow = await waitFor(
    () => {
      const row = document.querySelector(
        `#commit-body tr.inline-detail-row[data-target="${HASH_MERGE}"]`
      ) as HTMLElement | null
      return row && row.querySelector('.changed-files-tree') ? row : null
    },
    'inline detail row'
  )
  const cells = Array.from(inlineRow.querySelectorAll(':scope > td')) as HTMLTableCellElement[]
  assert.equal(cells.length, 2, 'detail row splits graph cell + description/files cell')
  assert.ok(cells[0].classList.contains('inline-detail-graph'))
  assert.equal(cells[1].colSpan, 4, 'detail content starts after the graph column, not over it')
  assert.ok(cells[1].querySelector('.inline-detail-body .changed-files-tree'))
  const continuation = cells[0].querySelector('svg.graph-continuation') as SVGSVGElement
  assert.ok(continuation)
  assert.equal(Number(continuation.getAttribute('width')), graphWidth)
  assert.equal(continuation.getAttribute('preserveAspectRatio'), 'none')
  assert.equal(continuation.querySelectorAll('path.line:not(.shaddow)').length, 2)
  assert.equal(continuation.querySelectorAll('path.shaddow').length, 2)
  assert.deepEqual(
    Array.from(continuation.querySelectorAll('path.line:not(.shaddow)'))
      .map((path) => path.getAttribute('d'))
      .sort(),
    ['M 24 0 V 100', 'M 8 0 V 100'],
    'expanded detail row continues both output lanes vertically'
  )
})

test('Git Graph graph column widens for many lanes and keeps every lane/node unclipped', async () => {
  const base = graphFixtureHandlers({ repoPaths: ['C:/repo'], limitCalls: [] })
  const hash = 'a'.repeat(40)
  const parent = 'b'.repeat(40)
  const inputLanes = Array.from({ length: 7 }, (_, index) => ({
    id: index === 0 ? hash : 'lane-' + index,
    color: index % 2 === 0 ? '#0085d9' : '#d9008f'
  }))
  const outputLanes = inputLanes.map((lane, index) => ({
    id: index === 0 ? parent : lane.id,
    color: lane.color
  }))
  const handlers = {
    ...base,
    'graph.data': (input: any) => {
      const data = (base['graph.data'] as (arg: any) => any)(input)
      return {
        ...data,
        commits: [
          {
            hash,
            parents: [parent],
            subject: 'seven lane commit',
            author: 'Alice',
            authorEmail: 'alice@example.com',
            authorDate: new Date(2026, 11, 25, 16, 31).getTime(),
            commitDate: new Date(2026, 11, 25, 16, 31).getTime(),
            refs: [{ id: 'refs/heads/main', name: 'main', type: 'branch' }],
            lane: 0,
            inputSwimlanes: inputLanes,
            outputSwimlanes: outputLanes,
            kind: 'HEAD',
            muted: false
          }
        ]
      }
    }
  }
  const mock = createFrameMock({ meta: GRAPH_META, handlers })
  const { document } = loadFrame('graph-legacy.html', mock)
  const row = (await waitFor(
    () => document.querySelector('#commit-body tr.row.commit[data-hash="' + hash + '"]'),
    'seven-lane commit row'
  )) as HTMLElement
  const table = document.getElementById('commit-table') as HTMLElement
  const expectedWidth = 7 * 16 + 16
  assert.equal(parseInt(table.style.getPropertyValue('--graph-width'), 10), expectedWidth)
  const svg = row.querySelector('svg.graph-svg') as SVGSVGElement
  assert.equal(Number(svg.getAttribute('width')), expectedWidth)
  const node = svg.querySelector('circle.node') as SVGCircleElement
  assert.equal(Number(node.getAttribute('cx')), 8)
  const paths = Array.from(svg.querySelectorAll('path.line:not(.shaddow)')).map(
    (path) => path.getAttribute('d') ?? ''
  )
  assert.ok(paths.some((d) => d.startsWith('M 104 ')), '7th lane is spaced by grid.x=16 (x=8+6*16=104)')
  for (const d of paths) {
    for (const match of d.matchAll(/-?\d+(?:\.\d+)?/g)) {
      const value = Number(match[0])
      assert.ok(value >= 0 && value <= expectedWidth, 'coordinate fits column: ' + d)
    }
  }
})
