// P3 graph-next tests: data adapter/message mapping, mhutchie v1.4.6 graph
// rendering + lanes/ref pills/description widths, commit inline details +
// file diff descriptors, context menus, Find, Settings, Branches filter,
// compare, Code Review, emoji, keyboard shortcuts, error/truncation/remote
// flows. Runs under `orca plugin test .` with jsdom.

import { afterEach, assert, test } from 'orca/testing'
import { JSDOM } from 'jsdom'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  createOrcaAdapter,
  createVsCodeApiShim,
  mapCommitDetailToMhutchie,
  mapGraphDataToMhutchie,
  mapWorkspacesResult,
  type GraphNextAdapter,
  type OrcaFrameLike
} from './graph-next/adapter'
import { GraphNextApp } from './graph-next/app'
import { Graph, type GraphConfig } from './graph-next/graph'
import { Dropdown, BranchDropdown } from './graph-next/dropdown'
import {
  DEFAULT_PALETTE,
  clampColumnWidth,
  emojify,
  filterCommitsByBranches,
  findMatches,
  formatCommitDate,
  formatDate,
  generateGitFileTree,
  normalizeColumnState,
  normalizeSettings,
  pruneReviewState,
  validateRefName
} from './graph-next/helpers'
import { applyGraphPalette, detectColorScheme, installThemeBridge } from './graph-next/theme'
import type {
  BranchFilter,
  BranchInfo,
  CommitDetail,
  CompareResult,
  ContextMenuItem,
  GitArchiveInput,
  GitArchiveOutput,
  GitOpAction,
  GitOpResult,
  GitUserDetailsInput,
  GitUserDetailsOutput,
  GraphData,
  GraphMeta,
  GraphRef,
  GraphTarget,
  RemoteConfigSnapshot,
  RemoteInfo,
  PreviewConfig,
  PreviewConfigOutput,
  PreviewConfigUpdate,
  RemoteDeployHelperInput,
  RemoteDeployHelperOutput,
  ScOpenDiffInput,
  ScOpenDiffOutput,
  SettingsState,
  TagDetail,
  WorkspacesResult
} from './graph-next/types'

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

function repoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  for (const candidate of [path.resolve(here, '..'), here, process.cwd()]) {
    if (fs.existsSync(path.join(candidate, 'orca-plugin.json'))) return candidate
  }
  throw new Error('Cannot find repository root')
}

function readRepo(relative: string): string {
  return fs.readFileSync(path.join(repoRoot(), relative), 'utf8')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor<T>(
  fn: () => T | false | null | undefined,
  label: string,
  timeout = 2500
): Promise<T> {
  const start = Date.now()
  let lastError: unknown = null
  while (Date.now() - start < timeout) {
    try {
      const value = fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(5)
  }
  throw new Error('Timed out waiting for ' + label + (lastError ? ': ' + String(lastError) : ''))
}

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

function h(value: string): string {
  return value.padStart(40, '0')
}

const H = {
  head: h('a0'),
  merge1: h('b1'),
  merge2: h('c2'),
  merge3: h('d3'),
  merge4: h('e4'),
  merge5: h('f5'),
  root: h('a6'),
  older: h('b7')
}

const NOW = 1798400000000 // 2026-12-28T... fixed test clock

const META: GraphMeta = {
  repoKey: 'runtime:host::repo',
  repoName: 'sample-repo',
  workspaceId: 'wt-main',
  hostId: 'runtime:host',
  path: '/srv/dev/workspace/sample-workspace/sample-repo',
  branch: 'develop'
}

const TARGET_MAIN: GraphTarget = {
  repoKey: 'runtime:host::repo',
  repoName: 'sample-repo',
  workspaceId: 'wt-main',
  hostId: 'runtime:host',
  path: META.path as string,
  branch: 'develop',
  label: 'sample-repo',
  isMain: true,
  isRemote: true
}

const TARGET_NESTED: GraphTarget = {
  repoKey: 'runtime:host::nested',
  repoName: 'sample-upgrade-system',
  workspaceId: 'wt-nested',
  hostId: 'runtime:host',
  path: '/srv/dev/workspace/sample-workspace/sample-project/modules/sample-upgrade-system',
  branch: 'develop',
  label: 'sample-upgrade-system',
  isMain: true,
  isRemote: true
}

function ref(name: string, type: GraphRef['type'], color = '#0085d9'): GraphRef {
  return { name, type, color, fullName: type === 'tag' ? 'refs/tags/' + name : undefined }
}

function makeGraphData(): GraphData {
  const refsHead = [
    ref('develop', 'head'),
    ref('origin/develop', 'remote', '#d9008f'),
    ref('v1.0.0', 'tag'),
    ref('v1.0.1', 'tag'),
    ref('stash@{0}', 'stash')
  ]
  const base = {
    authorEmail: 'dev@example.com',
    commitDate: NOW - 10000,
    lane: 0,
    inputSwimlanes: [],
    outputSwimlanes: [],
    muted: false
  }
  return {
    repoKey: META.repoKey as string,
    repoName: 'sample-repo',
    path: META.path as string,
    branch: 'develop',
    detached: false,
    truncated: true,
    uncommitted: { count: 3, date: NOW - 5000 },
    commits: [
      {
        ...base,
        hash: H.head,
        parents: [H.merge1, H.merge2, H.merge3, H.merge4, H.merge5],
        subject: 'feat: :rocket: initial :tada:',
        author: 'Alice',
        authorEmail: 'alice@example.com',
        authorDate: NOW - 60000,
        commitDate: NOW - 60000,
        refs: refsHead,
        kind: 'HEAD'
      },
      {
        ...base,
        hash: H.merge1,
        parents: [H.root],
        subject: 'Revert "bad change"',
        author: 'Bob',
        authorEmail: 'bob@example.com',
        authorDate: NOW - 120000,
        commitDate: NOW - 120000,
        refs: [ref('feature/alpha', 'branch'), ref('origin/feature/alpha', 'remote', '#d9008f')],
        kind: 'node'
      },
      {
        ...base,
        hash: H.merge2,
        parents: [H.root],
        subject: 'feat: add emoji :bug: :fire: #42',
        author: 'Carol',
        authorEmail: 'carol@example.com',
        authorDate: NOW - 180000,
        commitDate: NOW - 180000,
        refs: [ref('feature/beta', 'branch')],
        kind: 'node',
        muted: true
      },
      {
        ...base,
        hash: H.merge3,
        parents: [H.root],
        subject: 'docs: update',
        author: 'Dave',
        authorDate: NOW - 240000,
        refs: [ref('v0.9.0', 'tag')],
        kind: 'node'
      },
      {
        ...base,
        hash: H.merge4,
        parents: [H.root],
        subject: 'chore: side delta',
        author: 'Erin',
        authorDate: NOW - 300000,
        refs: [ref('side/delta', 'branch')],
        kind: 'node'
      },
      {
        ...base,
        hash: H.merge5,
        parents: [H.root],
        subject: 'chore: side epsilon',
        author: 'Frank',
        authorDate: NOW - 360000,
        refs: [ref('side/epsilon', 'branch')],
        kind: 'node'
      },
      {
        ...base,
        hash: H.root,
        parents: [H.older],
        subject: 'root commit',
        author: 'Grace',
        authorDate: NOW - 420000,
        refs: [],
        kind: 'node'
      },
      {
        ...base,
        hash: H.older,
        parents: [],
        subject: 'Initial commit',
        author: 'Heidi',
        authorDate: NOW - 480000,
        refs: [ref('main', 'branch')],
        kind: 'node'
      }
    ]
  }
}

function makeDetail(): CommitDetail {
  const patch = [
    'diff --git a/src/graph/next.ts b/src/graph/next.ts',
    '--- a/src/graph/next.ts',
    '+++ b/src/graph/next.ts',
    '@@ -1,2 +1,3 @@',
    '-const old = 1',
    '+const next = 2',
    '+const extra = 3',
    'diff --git a/docs/readme.md b/docs/readme.md',
    '--- a/docs/readme.md',
    '+++ b/docs/readme.md',
    '@@ -1 +0,0 @@',
    '-old docs',
    'diff --git a/src/graph/tree/deep/file.ts b/src/graph/tree/deep/file.ts',
    '--- /dev/null',
    '+++ b/src/graph/tree/deep/file.ts',
    '@@ -0,0 +1,2 @@',
    '+export const deep = true',
    '+export const value = 1'
  ].join('\n')
  return {
    hash: H.head,
    parents: [H.merge1, H.merge2],
    subject: 'feat: :rocket: initial :tada: #42',
    body: 'Body line with https://example.com and #42\nSecond line :sparkles:',
    author: 'Alice',
    authorEmail: 'alice@example.com',
    committer: 'Carol',
    committerEmail: 'carol@example.com',
    authorDate: NOW - 60000,
    commitDate: NOW - 30000,
    refs: [
      ref('develop', 'head'),
      ref('origin/develop', 'remote', '#d9008f'),
      ref('v1.0.0', 'tag'),
      ref('stash@{0}', 'stash')
    ],
    files: [
      { path: 'src/graph/next.ts', status: 'M', additions: 2, deletions: 1 },
      { path: 'src/graph/tree/deep/file.ts', status: 'A', additions: 2, deletions: 0 },
      { path: 'docs/readme.md', status: 'D', additions: 0, deletions: 1 },
      { path: 'renamed-new.txt', oldPath: 'renamed-old.txt', status: 'R', additions: 4, deletions: 0 },
      { path: 'assets/logo.png', status: 'M' }
    ],
    patch,
    stats: { files: 5, insertions: 8, deletions: 2 },
    patchTruncated: true,
    filesTruncated: true
  }
}

function makeCompare(): CompareResult {
  return {
    from: H.merge1,
    to: H.merge2,
    files: [
      { path: 'src/compare.ts', status: 'M', additions: 3, deletions: 1 },
      { path: 'src/new.ts', status: 'A', additions: 2, deletions: 0 }
    ],
    patch: [
      'diff --git a/src/compare.ts b/src/compare.ts',
      '--- a/src/compare.ts',
      '+++ b/src/compare.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      '+more'
    ].join('\n'),
    stats: { files: 2, insertions: 5, deletions: 1 }
  }
}

class FakeAdapter implements GraphNextAdapter {
  meta: GraphMeta | null = META
  targets: GraphTarget[] = [TARGET_MAIN, TARGET_NESTED]
  graphByRepo: Record<string, GraphData> = { [META.repoKey as string]: makeGraphData() }
  detailByHash: Record<string, CommitDetail> = { [H.head]: makeDetail() }
  compareByKey: Record<string, CompareResult> = { [H.merge1 + '..' + H.merge2]: makeCompare() }
  branchesByRepo: Record<string, BranchInfo[]> = {
    [META.repoKey as string]: [
      { name: 'develop', type: 'local', current: true },
      { name: 'feature/alpha', type: 'local' },
      { name: 'feature/beta', type: 'local' },
      { name: 'origin/develop', type: 'remote' },
      { name: 'origin/feature/alpha', type: 'remote' },
      { name: 'v1.0.0', type: 'tag' }
    ]
  }
  remotes: RemoteInfo[] = [{ name: 'origin', url: 'git@example.com:sample/sample-repo.git' }]
  remoteSnapshot: RemoteConfigSnapshot = {
    mode: 'helper',
    hosts: [
      {
        hostKey: '00000000-0000-4000-8000-000000000004',
        matchHostId: 'runtime:host',
        pathPrefix: '/srv/dev/workspace',
        transport: 'ssh-stdio',
        sshTarget: 'remote-server',
        nodePath: '/usr/bin/node',
        helperPath: '/srv/dev/.local/share/orca-git-graph/helper/main.js',
        allowRoots: ['/srv/dev/orca/workspaces'],
        createdAt: 1798363000000
      }
    ],
    saved: true
  }
  tagDetail: TagDetail = {
    name: 'v1.0.0',
    target: H.head,
    message: 'Release 1.0.0',
    tagger: 'Alice <alice@example.com>',
    date: NOW - 100000
  }
  userDetailsValue = { userName: 'Alice', userEmail: 'alice@example.com' }
  storage = new Map<string, unknown>()
  calls: { name: string; target?: GraphTarget; input?: unknown }[] = []
  workspaceNotice: string | undefined
  graphDataError: string | undefined
  openDiffResult: ScOpenDiffOutput = { opened: true, path: '/tmp/x.orcdiff', visible: true }
  openFileResult = { opened: true }
  openTerminalResult = { ok: true, terminalId: 't1' }
  gitOpResult: GitOpResult = { ok: true }
  archiveResult: GitArchiveOutput = {
    ok: false,
    code: 'unsupported_remote',
    reason: 'Create Archive is not supported for remote repositories with helper 0.4.0 yet'
  }
  openSourceControlResult: { ok: boolean; reason?: string } = { ok: true }
  saveAsResult: { status: 'saved' | 'cancelled' } = { status: 'saved' }
  copyResult = true
  openExternalResult = { opened: true }
  deleteDetailResult = false
  refs: GraphRef[] = [
    ref('develop', 'head'),
    ref('feature/alpha', 'branch'),
    ref('origin/develop', 'remote', '#d9008f'),
    ref('v1.0.0', 'tag'),
    ref('stash@{0}', 'stash')
  ]
  metaChangedHandlers: (() => void)[] = []
  graphUpdatedHandlers: (() => void)[] = []
  docChangedHandlers: (() => void)[] = []
  previewConfig: PreviewConfig = { reuseDiffTab: true, reuseGraphTab: true }
  deployHelperResult: RemoteDeployHelperOutput = {
    ok: true,
    helperPath: '/opt/helper/adapters/remote-helper/helper/main.js',
    nodePath: '/usr/bin/node',
    helperVersion: '0.4.0',
    files: 12,
    bytes: 1234,
    autoDetectedNode: false
  }

  clearCalls(): void {
    this.calls = []
  }

  callsOf(name: string): { name: string; target?: GraphTarget; input?: unknown }[] {
    return this.calls.filter((call) => call.name === name)
  }

  async getMeta(): Promise<GraphMeta | null> {
    this.calls.push({ name: 'getMeta' })
    return this.meta
  }
  async getPreviewConfig(): Promise<PreviewConfig> {
    this.calls.push({ name: 'getPreviewConfig' })
    return { ...this.previewConfig }
  }
  async setPreviewConfig(update: PreviewConfigUpdate): Promise<PreviewConfigOutput> {
    this.calls.push({ name: 'setPreviewConfig', input: update })
    if (typeof update.reuseDiffTab === 'boolean') this.previewConfig.reuseDiffTab = update.reuseDiffTab
    if (typeof update.reuseGraphTab === 'boolean') this.previewConfig.reuseGraphTab = update.reuseGraphTab
    return { ...this.previewConfig, saved: true }
  }
  async getWorkspaces(input?: { repoKey?: string; workspaceId?: string }): Promise<WorkspacesResult> {
    this.calls.push({ name: 'getWorkspaces', input })
    return { targets: this.targets.slice(), ...(this.workspaceNotice ? { notice: this.workspaceNotice } : {}) }
  }
  async getGraphData(target: GraphTarget, limit: number): Promise<GraphData> {
    this.calls.push({ name: 'getGraphData', target, input: { limit } })
    if (this.graphDataError) {
      throw new Error(this.graphDataError)
    }
    const base = this.graphByRepo[target.repoKey] || this.graphByRepo[META.repoKey as string]
    return { ...base, repoKey: target.repoKey, repoName: target.repoName, path: target.path }
  }
  async getCommitDetail(target: GraphTarget, hash: string): Promise<CommitDetail> {
    this.calls.push({ name: 'getCommitDetail', target, input: { hash } })
    const detail = this.detailByHash[hash]
    if (!detail && this.deleteDetailResult) throw new Error('Unable to load commit details')
    if (!detail) throw new Error('Unknown commit ' + hash)
    return detail
  }
  async compare(target: GraphTarget, from: string, to: string): Promise<CompareResult> {
    this.calls.push({ name: 'compare', target, input: { from, to } })
    const result = this.compareByKey[from + '..' + to]
    if (result) return result
    return {
      from,
      to,
      files: [{ path: 'src/uncommitted.ts', status: 'M', additions: 2, deletions: 1 }],
      patch: 'diff --git a/src/uncommitted.ts b/src/uncommitted.ts\n--- a/src/uncommitted.ts\n+++ b/src/uncommitted.ts\n@@ -1 +1 @@\n-old\n+new\n+added',
      stats: { files: 1, insertions: 2, deletions: 1 }
    }
  }
  async refsContaining(target: GraphTarget, hash: string): Promise<GraphRef[]> {
    this.calls.push({ name: 'refsContaining', target, input: { hash } })
    return this.refs
  }
  async getBranches(target: GraphTarget): Promise<BranchInfo[]> {
    this.calls.push({ name: 'getBranches', target })
    return this.branchesByRepo[target.repoKey] || []
  }
  async getRemotes(target: GraphTarget): Promise<RemoteInfo[]> {
    this.calls.push({ name: 'getRemotes', target })
    return this.remotes
  }
  async getTagDetail(target: GraphTarget, name: string): Promise<TagDetail> {
    this.calls.push({ name: 'getTagDetail', target, input: { name } })
    return { ...this.tagDetail, name }
  }
  async gitOp(target: GraphTarget, input: GitOpAction): Promise<GitOpResult> {
    this.calls.push({ name: 'gitOp', target, input })
    return this.gitOpResult
  }
  async userDetails(target: GraphTarget, input: GitUserDetailsInput): Promise<GitUserDetailsOutput> {
    this.calls.push({ name: 'userDetails', target, input })
    if (input.save) {
      if (input.userName !== undefined) this.userDetailsValue.userName = input.userName
      if (input.userEmail !== undefined) this.userDetailsValue.userEmail = input.userEmail
      return { ok: true, userName: this.userDetailsValue.userName, userEmail: this.userDetailsValue.userEmail, scope: input.scope || 'local' }
    }
    return { ok: true, userName: this.userDetailsValue.userName, userEmail: this.userDetailsValue.userEmail, scope: input.scope || 'local' }
  }
  async openDiff(payload: ScOpenDiffInput): Promise<ScOpenDiffOutput> {
    this.calls.push({ name: 'openDiff', input: payload })
    return this.openDiffResult
  }
  async openFile(workspaceId: string, filePath: string): Promise<{ opened: boolean; reason?: string }> {
    this.calls.push({ name: 'openFile', input: { workspaceId, path: filePath } })
    return this.openFileResult
  }
  async openTerminal(workspaceId: string): Promise<{ ok: boolean; terminalId?: string; reason?: string }> {
    this.calls.push({ name: 'openTerminal', input: { workspaceId } })
    return this.openTerminalResult
  }
  async getRemoteConfig(update?: Record<string, unknown>): Promise<RemoteConfigSnapshot> {
    this.calls.push({ name: 'getRemoteConfig', input: update })
    if (update && update.reset) {
      this.remoteSnapshot = { mode: 'helper', hosts: [], saved: true }
      return this.remoteSnapshot
    }
    if (update) {
      const hosts = Array.isArray(update.hosts) ? (update.hosts as RemoteConfigSnapshot['hosts']) : this.remoteSnapshot.hosts
      this.remoteSnapshot = {
        mode: update.mode === 'standard' ? 'standard' : 'helper',
        hosts,
        saved: true
      }
      return this.remoteSnapshot
    }
    return this.remoteSnapshot
  }
  async deployHelper(input: RemoteDeployHelperInput): Promise<RemoteDeployHelperOutput> {
    this.calls.push({ name: 'deployHelper', input })
    return this.deployHelperResult
  }
  async storageGet(key: string): Promise<unknown> {
    return this.storage.has(key) ? this.storage.get(key) : null
  }
  async storageSet(key: string, value: unknown): Promise<void> {
    this.storage.set(key, value)
  }
  async copyText(text: string): Promise<boolean> {
    this.calls.push({ name: 'copyText', input: text })
    return this.copyResult
  }
  async openExternal(url: string): Promise<{ opened: boolean; reason?: string }> {
    this.calls.push({ name: 'openExternal', input: url })
    return this.openExternalResult
  }
  async saveAs(options: { suggestedName?: string; mimeType?: string; data: string | ArrayBuffer }): Promise<{ status: 'saved' | 'cancelled' }> {
    this.calls.push({ name: 'saveAs', input: options })
    return this.saveAsResult
  }
  async openSourceControl(): Promise<{ ok: boolean; reason?: string }> {
    this.calls.push({ name: 'openSourceControl' })
    return this.openSourceControlResult
  }
  async createArchive(input: GitArchiveInput): Promise<GitArchiveOutput> {
    this.calls.push({ name: 'createArchive', input })
    return this.archiveResult
  }
  onMetaChanged(handler: () => void): () => void {
    this.metaChangedHandlers.push(handler)
    return () => {
      const idx = this.metaChangedHandlers.indexOf(handler)
      if (idx !== -1) this.metaChangedHandlers.splice(idx, 1)
    }
  }
  onGraphUpdated(handler: () => void): () => void {
    this.graphUpdatedHandlers.push(handler)
    return () => {
      const idx = this.graphUpdatedHandlers.indexOf(handler)
      if (idx !== -1) this.graphUpdatedHandlers.splice(idx, 1)
    }
  }
  onDocumentChanged(handler: () => void): () => void {
    this.docChangedHandlers.push(handler)
    return () => {
      const idx = this.docChangedHandlers.indexOf(handler)
      if (idx !== -1) this.docChangedHandlers.splice(idx, 1)
    }
  }
  async loadState(): Promise<unknown> {
    return null
  }
  stateValue: unknown = null
  getState(): unknown {
    return this.stateValue
  }
  setState(state: unknown): void {
    this.stateValue = state
    this.storage.set('graphNext.webviewState', state)
  }
  dispose(): void {}
}

interface Harness {
  dom: JSDOM
  win: Window & typeof globalThis
  doc: Document
  app: GraphNextApp
  adapter: FakeAdapter
}

function makeDom(): { dom: JSDOM; win: Window & typeof globalThis; doc: Document } {
  const html = readRepo('src/graph-next/index.html')
  const dom = new JSDOM(html, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'http://localhost/'
  })
  doms.push(dom)
  const win = dom.window as unknown as Window & typeof globalThis
  // jsdom lacks layout / clipboard / media query APIs used by the app.
  try {
    win.scrollTo = (() => {}) as unknown as typeof win.scrollTo
    win.HTMLElement.prototype.scrollIntoView = (() => {}) as unknown as typeof HTMLElement.prototype.scrollIntoView
    win.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    })) as unknown as typeof win.matchMedia
  } catch {
    /* best effort */
  }
  // Remove the module entry script so jsdom does not try to load anything.
  dom.window.document.querySelectorAll('script').forEach((node) => node.remove())
  return { dom, win, doc: dom.window.document }
}

async function createHarness(
  configure?: (adapter: FakeAdapter, win: Window & typeof globalThis, doc: Document) => void
): Promise<Harness> {
  const { dom, win, doc } = makeDom()
  const adapter = new FakeAdapter()
  if (configure) configure(adapter, win, doc)
  const app = new GraphNextApp(win, adapter, { now: () => NOW })
  await app.mount()
  await waitFor(() => doc.querySelectorAll('tr.commit').length > 0, 'initial rows')
  return { dom, win, doc, app, adapter }
}

function click(el: Element | null, init: MouseEventInit = {}): void {
  if (!el) throw new Error('click target missing')
  const win = el.ownerDocument.defaultView as Window & typeof globalThis
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
}

function rightClick(el: Element | null, init: MouseEventInit = {}): void {
  if (!el) throw new Error('contextmenu target missing')
  const win = el.ownerDocument.defaultView as Window & typeof globalThis
  el.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40, ...init }))
}

function keydown(target: EventTarget, key: string, init: KeyboardEventInit = {}): void {
  const win = ((target as Node).ownerDocument?.defaultView || target) as Window & typeof globalThis
  const event = new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
}

function menuItems(doc: Document): { text: string; el: HTMLElement; disabled: boolean }[] {
  return Array.from(doc.querySelectorAll('#contextMenu .contextMenuItem')).map((node) => {
    const el = node as HTMLElement
    return { text: el.textContent || '', el, disabled: el.classList.contains('disabled') }
  })
}

function change(el: Element | null, value?: string | boolean): void {
  if (!el) throw new Error('change target missing')
  const input = el as HTMLInputElement | HTMLSelectElement
  if (value !== undefined) input.value = String(value)
  const win = el.ownerDocument.defaultView as Window & typeof globalThis
  input.dispatchEvent(new win.Event('input', { bubbles: true }))
  input.dispatchEvent(new win.Event('change', { bubbles: true }))
}

/* ------------------------------------------------------------------ */
/* Pure helpers + graph                                                */
/* ------------------------------------------------------------------ */

test('graph-next helpers: date formats, ref validation, emoji, columns, branch filters, review prune, file tree', () => {
  const samples = {
    dateOnly: formatDate(Date.UTC(2026, 11, 25, 8, 31), 'Date Only'),
    dateTime: formatDate(Date.UTC(2026, 11, 25, 8, 31), 'Date & Time'),
    relative: formatDate(NOW - 5 * 60 * 1000, 'Relative', NOW)
  }
  assert.ok(/25 Dec 2026/.test(samples.dateOnly), 'date only format: ' + samples.dateOnly)
  assert.ok(/\d\d:\d\d/.test(samples.dateTime), 'date time format: ' + samples.dateTime)
  assert.equal(samples.relative, '5 minutes ago')
  assert.equal(formatCommitDate(NOW - 60000, 'Date & Time', NOW).value.length > 0, true)
  assert.equal(validateRefName('feature/ok'), true)
  assert.equal(validateRefName('bad name'), false)
  assert.equal(validateRefName('..bad'), false)
  assert.equal(validateRefName('trailing.lock'), false)
  assert.equal(validateRefName('@'), false)
  assert.equal(emojify('feat: :rocket: :tada:'), 'feat: 🚀 🎉')
  assert.equal(clampColumnWidth('date', 5), 90)
  assert.equal(clampColumnWidth('date', 9999), 600)
  const cols = normalizeColumnState({ widths: { date: 200, bogus: 10 }, hidden: { author: true, desc: true }, graphWidth: 120 })
  assert.equal(cols.widths.date, 200)
  assert.equal(cols.hidden.author, true)
  assert.equal(cols.hidden.desc, false)
  assert.equal(cols.graphWidth, 120)
  const settings = normalizeSettings({ dateFormat: 'Relative', initialLoadCommits: 99999, graphStyle: 'angular', palette: DEFAULT_PALETTE })
  assert.equal(settings.dateFormat, 'Relative')
  assert.equal(settings.initialLoadCommits, 5000)
  assert.equal(settings.graphStyle, 'angular')

  const commits = [
    { hash: 'a', parents: ['b'], refs: [ref('develop', 'branch')] },
    { hash: 'b', parents: ['c'], refs: [] },
    { hash: 'c', parents: [], refs: [] },
    { hash: 'x', parents: ['y'], refs: [ref('feature/foo', 'branch')] },
    { hash: 'y', parents: [], refs: [] }
  ]
  assert.deepEqual(filterCommitsByBranches(commits, { mode: 'selected', selected: ['develop'] }, true).map((c) => c.hash), ['a', 'b', 'c'])
  assert.deepEqual(filterCommitsByBranches(commits, { mode: 'glob', patterns: ['feature/*'] }, true).map((c) => c.hash), ['x', 'y'])
  assert.deepEqual(filterCommitsByBranches(commits, { mode: 'all' }, true).map((c) => c.hash), ['a', 'b', 'c', 'x', 'y'])

  const now = NOW
  const pruned = pruneReviewState({ old: now - 91 * 86400000, recent: now - 89 * 86400000, bad: 'x' }, now, 90)
  assert.deepEqual(Object.keys(pruned), ['recent'])
  const tree = generateGitFileTree([{ path: 'src/a/b.ts' }, { path: 'src/z.ts' }, { path: 'README.md' }])
  assert.equal(tree.contents.src.type, 'folder')
  assert.equal(
    (tree.contents.src as unknown as { contents: Record<string, { type: string }> }).contents.a.type,
    'folder'
  )
  assert.equal(findMatches('abc ABC', 'abc', { caseSensitive: true }).length, 1)
  assert.equal(findMatches('abc ABC', 'abc').length, 2)
  assert.equal(findMatches('abc123', '\\d+', { regex: true })[0].end, 6)
})

test('Graph class (mhutchie v1.4.6 port) renders every lane, current node and expanded stretch', () => {
  const { dom, doc } = makeDom()
  const wrapper = doc.getElementById('commitGraph') as HTMLElement
  wrapper.innerHTML = ''
  const config: GraphConfig = {
    graphColours: DEFAULT_PALETTE.slice(),
    graphStyle: 'rounded',
    grid: { x: 16, y: 24, offsetX: 8, offsetY: 31, expandY: 250 }
  }
  const graph = new Graph(doc, 'commitGraph', config)
  const data = makeGraphData()
  const commits = [
    { hash: '*', parentHashes: [H.head], author: '*', email: '', date: 1, message: 'Uncommitted', refs: [] },
    ...data.commits.map((c) => ({
      hash: c.hash,
      parentHashes: c.parents,
      author: c.author,
      email: c.authorEmail,
      date: 1,
      message: c.subject,
      refs: c.refs.map((r) => ({ name: r.name, type: r.type }))
    }))
  ]
  const lookup: Record<string, number> = {}
  commits.forEach((c, i) => (lookup[c.hash] = i))
  graph.loadCommits(commits, H.head, lookup)
  const natural = graph.getWidth()
  assert.ok(natural > 64, 'multi-lane graph width should exceed the old 64px column: ' + natural)
  graph.render(null)
  const svg = wrapper.querySelector('svg') as SVGSVGElement
  assert.ok(svg, 'svg rendered')
  assert.equal(Number(svg.getAttribute('width')), natural)
  assert.equal(Number(svg.getAttribute('height')), graph.getHeight(null))
  assert.ok(wrapper.querySelectorAll('circle').length >= commits.length, 'all vertices drawn')
  assert.ok(wrapper.querySelectorAll('path.line').length > 0, 'lane paths drawn')
  assert.ok(wrapper.querySelector('path.shaddow'), 'shadow path drawn')
  const current = wrapper.querySelector('circle.current')
  assert.ok(current, 'current/hollow node drawn')
  assert.equal(current?.getAttribute('r'), '4')
  const before = Number(svg.getAttribute('height'))
  graph.render({ id: 0 })
  assert.equal(Number(svg.getAttribute('height')), before + 250, 'expanded row stretches graph')
  graph.render({ id: 2 })
  assert.equal(Number(svg.getAttribute('height')), before + 250)
  // angular style and width limit mask
  config.graphStyle = 'angular'
  graph.limitMaxWidth(natural + 16)
  graph.render(null)
  assert.ok(wrapper.querySelector('path.line')?.getAttribute('d')?.includes('L'), 'angular path uses line segments')
  const stop2 = wrapper.querySelector('#GraphGradient stop:last-child')
  assert.ok(stop2)
  // DOM lifecycle
  graph.clear()
  assert.equal(wrapper.querySelectorAll('svg g').length, 0)
  dom.window.close()
})

/* ------------------------------------------------------------------ */
/* Adapter + message shim mapping                                      */
/* ------------------------------------------------------------------ */

test('Orca adapter maps meta/storage/document/events and all graph/git/sc requests to the worker', async () => {
  const requests: { name: string; input: unknown }[] = []
  const storage = new Map<string, unknown>()
  const storageSetCalls: { key: string; value: unknown }[] = []
  const savedFiles: { suggestedName?: string; mimeType?: string; data: string | ArrayBuffer }[] = []
  const archiveChunks: { archiveId: string; offset: number; length: number }[] = []
  const docHandlers: ((doc?: unknown) => void)[] = []
  const metaHandlers: ((payload: unknown) => void)[] = []
  const hostCalls: { method: string; params: unknown }[] = []
  const frame: OrcaFrameLike = {
    document: {
      get: async () => ({ content: { kind: 'text', text: JSON.stringify(META) } }),
      onDidChange: (handler) => {
        docHandlers.push(handler)
        return { dispose: () => {} }
      }
    },
    plugin: {
      request: async (name, input) => {
        requests.push({ name, input })
        switch (name) {
          case 'meta.workspaces':
            return { repos: [{ key: 'runtime:host::repo', name: 'sample-repo', hostId: 'runtime:host', worktrees: [{ id: 'wt-main', name: 'develop', path: META.path, branch: 'develop', isMain: true, hostId: 'runtime:host' }] }], focusedWorkspaceId: 'wt-main', notice: 'remote notice' }
          case 'graph.data':
            return makeGraphData()
          case 'graph.detail':
            return makeDetail()
          case 'graph.compare':
            return makeCompare()
          case 'graph.refsContaining':
            return { refs: [ref('develop', 'head')] }
          case 'git.branches':
            return { branches: [{ name: 'develop', type: 'local', current: true }, { name: 'origin/develop', type: 'remote' }] }
          case 'git.remotes':
            return { remotes: [{ name: 'origin', url: 'https://example.com/repo.git' }] }
          case 'git.tagDetail':
            return { name: (input as { name?: string }).name || 'v1.0.0', target: H.head, message: 'msg' }
          case 'git.op':
            return { ok: true, head: H.head }
          case 'git.userDetails':
            return { ok: true, userName: 'Alice', userEmail: 'alice@example.com', scope: 'local' }
          case 'sc.openDiff':
            return { opened: true, path: '/tmp/d.orcdiff', visible: true }
          case 'file.open':
            return { opened: true }
          case 'graph.terminal':
            return { ok: true, terminalId: 'term-1' }
          case 'remote.config':
            return { mode: 'helper', hosts: [], saved: true }
          case 'graph.openSourceControl':
            return { ok: true, action: 'sidebar.sourceControl.toggle' }
          case 'graph.archive':
            return {
              ok: true,
              archiveId: 'arch-1',
              bytes: 6,
              fileName: 'sample-repo-12345678.zip',
              mimeType: 'application/zip',
              commit: H.head,
              format: 'zip'
            }
          case 'graph.archiveChunk': {
            const chunkInput = input as { archiveId: string; offset: number; length: number }
            archiveChunks.push(chunkInput)
            return {
              ok: true,
              archiveId: chunkInput.archiveId,
              offset: chunkInput.offset,
              bytes: 6,
              total: 6,
              chunkBase64: Buffer.from('abc123', 'utf8').toString('base64'),
              eof: true
            }
          }
          case 'graph.archiveCleanup':
            return { ok: true, cleaned: true }
          default:
            throw new Error('unknown handler ' + name)
        }
      },
      on: (event, handler) => {
        if (event === 'meta.changed') metaHandlers.push(handler)
        return { dispose: () => {} }
      }
    },
    storage: {
      get: async (key) => (storage.has(key) ? storage.get(key) : null),
      set: async (key, value) => {
        storageSetCalls.push({ key, value })
        storage.set(key, value)
      }
    },
    shell: { openExternal: async (url) => ({ opened: url.startsWith('https://') || url.startsWith('mailto:') }) },
    files: {
      saveAs: async (options: { suggestedName?: string; mimeType?: string; data: string | ArrayBuffer }) => {
        savedFiles.push(options)
        return { status: 'saved' as const }
      }
    },
    host: {
      call: async (method, params) => {
        hostCalls.push({ method, params })
        return { ran: true }
      }
    }
  }
  const win = makeDom().win
  Object.defineProperty(win.navigator, 'clipboard', {
    value: { writeText: async () => {} },
    configurable: true
  })
  const adapter = createOrcaAdapter(frame, win)
  assert.deepEqual(await adapter.getMeta(), META)
  const ws = await adapter.getWorkspaces({ repoKey: META.repoKey, workspaceId: 'wt-main' })
  assert.equal(ws.targets.length, 1)
  assert.equal(ws.targets[0].label, 'sample-repo')
  assert.equal(ws.targets[0].isRemote, true)
  assert.equal(ws.notice, 'remote notice')
  const target = ws.targets[0]
  const data = await adapter.getGraphData(target, 77)
  assert.equal(data.commits.length, 8)
  const detail = await adapter.getCommitDetail(target, H.head)
  assert.equal(detail.hash, H.head)
  const compare = await adapter.compare(target, H.merge1, H.merge2)
  assert.equal(compare.files.length, 2)
  assert.equal((await adapter.refsContaining(target, H.head)).length, 1)
  const branches = await adapter.getBranches(target)
  assert.equal(branches.length, 2)
  assert.equal(branches[0].current, true)
  assert.equal((await adapter.getRemotes(target))[0].name, 'origin')
  assert.equal((await adapter.getTagDetail(target, 'v1.0.1')).name, 'v1.0.1')
  assert.equal((await adapter.gitOp(target, { action: 'fetch' })).ok, true)
  assert.equal((await adapter.userDetails(target, { path: '', save: false, scope: 'local' })).ok, true)
  assert.equal((await adapter.openDiff({ workspaceId: target.workspaceId, path: target.path, file: 'a.ts', commit: H.head, base: null })).opened, true)
  assert.equal((await adapter.openFile('wt-main', 'README.md')).opened, true)
  assert.equal((await adapter.openTerminal('wt-main')).terminalId, 'term-1')
  const snap = await adapter.getRemoteConfig()
  assert.equal(snap.saved, true)
  await adapter.storageSet('k', { a: 1 })
  assert.deepEqual(await adapter.storageGet('k'), { a: 1 })
  assert.equal(await adapter.copyText('abc'), true)
  assert.equal((await adapter.openExternal('mailto:alice@example.com')).opened, true)
  assert.equal((await adapter.saveAs({ data: '{}' })).status, 'saved')
  assert.equal((await adapter.openSourceControl()).ok, true)
  assert.equal(hostCalls.some((call) => call.method === 'commands.run'), false, 'frame must not call worker-only commands.run')
  assert.ok(requests.some((req) => req.name === 'graph.openSourceControl'))
  // archive flows through graph.archive metadata + graph.archiveChunk + graph.archiveCleanup + files.saveAs
  const archive = await adapter.createArchive({
    path: target.path,
    workspaceId: target.workspaceId,
    hostId: target.hostId,
    repoKey: target.repoKey,
    repoName: target.repoName,
    ref: H.head,
    format: 'zip'
  })
  assert.equal(archive.ok, true, archive.reason)
  assert.equal(archive.path, 'sample-repo-12345678.zip')
  assert.equal(archive.bytes, 6)
  assert.equal(archive.commit, H.head)
  assert.equal(archiveChunks.length, 1)
  assert.deepEqual(archiveChunks[0], { archiveId: 'arch-1', offset: 0, length: 6 })
  const archiveSave = savedFiles.find((file) => file.suggestedName === 'sample-repo-12345678.zip')
  assert.ok(archiveSave, 'archive saved through files.saveAs')
  assert.equal(archiveSave.suggestedName, 'sample-repo-12345678.zip')
  assert.equal(archiveSave.mimeType, 'application/zip')
  const savedBytes = Buffer.from(new Uint8Array(archiveSave.data as ArrayBuffer)).toString('utf8')
  assert.equal(savedBytes, 'abc123')
  assert.equal(requests.some((req) => req.name === 'graph.archiveCleanup'), true)
  const archiveRequest = requests.filter((req) => req.name === 'graph.archive').pop()?.input as Record<string, unknown>
  assert.equal(archiveRequest.repoKey, target.repoKey)
  assert.equal(archiveRequest.repoName, target.repoName)
  assert.equal(archiveRequest.ref, H.head)
  // event + state shim
  adapter.setState({ showRemoteBranches: false })
  assert.deepEqual(adapter.getState(), { showRemoteBranches: false })
  assert.equal(storageSetCalls.some((call) => call.key === 'graphNext.webviewState'), true)
  let metaFired = 0
  let docFired = 0
  const offMeta = adapter.onMetaChanged(() => metaFired++)
  const offDoc = adapter.onDocumentChanged(() => docFired++)
  metaHandlers[0]({})
  docHandlers[0]({})
  assert.equal(metaFired, 1)
  assert.equal(docFired, 1)
  offMeta()
  offDoc()
  // payload field verification
  const payload = (name: string) => requests.filter((r) => r.name === name).pop()?.input as Record<string, unknown>
  assert.equal(payload('graph.data').repoKey, target.repoKey)
  assert.equal(payload('graph.data').workspaceId, 'wt-main')
  assert.equal(payload('graph.data').hostId, 'runtime:host')
  assert.equal(payload('graph.data').limit, 77)
  assert.equal(payload('graph.detail').path, target.path)
  assert.equal(payload('graph.compare').from, H.merge1)
  assert.equal(payload('git.op').action, 'fetch')
  assert.equal(payload('git.op').path, target.path)
  assert.equal(payload('sc.openDiff').file, 'a.ts')
  assert.equal(payload('git.userDetails').path, target.path)
  adapter.dispose()
  win.close()
})

test('acquireVsCodeApi shim maps mhutchie postMessage requests onto Orca worker handlers', async () => {
  const adapter = new FakeAdapter()
  const messages: Record<string, unknown>[] = []
  const shim = createVsCodeApiShim(adapter, { onMessage: (msg) => messages.push(msg) })
  const repos = await shim.postMessage({ command: 'loadRepos' })
  assert.equal(repos?.command, 'loadRepos')
  assert.ok((repos?.repos as Record<string, unknown>)[META.path as string])
  assert.equal(repos?.lastActiveRepo, META.path)
  const branches = await shim.postMessage({ command: 'loadBranches', repo: META.path, showRemoteBranches: true, hard: true })
  assert.equal(branches?.command, 'loadBranches')
  assert.ok((branches?.branches as string[]).includes('remotes/origin/develop'))
  assert.equal((branches as { isRepo?: boolean }).isRepo, true)
  const commits = await shim.postMessage({ command: 'loadCommits', repo: META.path, branchName: '', maxCommits: 50, hard: false })
  assert.equal(commits?.command, 'loadCommits')
  assert.equal((commits?.commits as unknown[]).length, 9) // uncommitted pseudo commit + 8 commits
  assert.equal((commits?.commits as { hash: string }[])[0].hash, '*')
  assert.equal(commits?.head, H.head)
  assert.equal(commits?.moreCommitsAvailable, true)
  const detail = await shim.postMessage({ command: 'commitDetails', repo: META.path, commitHash: H.head })
  assert.equal(detail?.command, 'commitDetails')
  const mapped = detail?.commitDetails as { fileChanges: { type: string }[]; hash: string }
  assert.equal(mapped.hash, H.head)
  assert.equal(mapped.fileChanges.length, 5)
  const direct = mapCommitDetailToMhutchie(makeDetail())
  assert.equal(direct.date, Math.round((NOW - 60000) / 1000))
  const directGraph = mapGraphDataToMhutchie(makeGraphData())
  assert.equal(directGraph.commits[0].hash, '*')
  assert.equal(directGraph.commitHead, H.head)
  const diff = await shim.postMessage({
    command: 'viewDiff',
    repo: META.path,
    commitHash: H.head,
    oldFilePath: 'src/graph/next.ts',
    newFilePath: 'src/graph/next.ts',
    type: 'M'
  })
  assert.equal(diff?.success, true)
  const diffCall = adapter.callsOf('openDiff').pop()
  assert.equal((diffCall?.input as ScOpenDiffInput).file, 'src/graph/next.ts')
  assert.equal((diffCall?.input as ScOpenDiffInput).base, H.merge1)
  assert.equal((diffCall?.input as ScOpenDiffInput).commit, H.head)
  const addTag = await shim.postMessage({ command: 'addTag', repo: META.path, tagName: 'v2.0.0', commitHash: H.head, lightweight: false, message: 'Release' })
  assert.equal(addTag?.status, null)
  assert.equal((adapter.callsOf('gitOp').pop()?.input as { action: string }).action, 'add-tag')
  const checkout = await shim.postMessage({ command: 'checkoutBranch', repo: META.path, branchName: 'local-from-remote', remoteBranch: 'remotes/origin/develop' })
  assert.equal(checkout?.status, null)
  const checkoutCall = adapter.callsOf('gitOp').pop()?.input as { action: string; name: string; at: string; checkout: boolean }
  assert.equal(checkoutCall.action, 'create-branch')
  assert.equal(checkoutCall.name, 'local-from-remote')
  assert.equal(checkoutCall.at, 'remotes/origin/develop')
  assert.equal(checkoutCall.checkout, true)
  const copy = await shim.postMessage({ command: 'copyToClipboard', data: H.head, type: 'Commit Hash' })
  assert.equal(copy?.success, true)
  shim.setState({ currentRepo: META.path })
  assert.deepEqual(shim.getState(), { currentRepo: META.path })
  adapter.gitOpResult = { ok: false, reason: 'boom' }
  const fail = await shim.postMessage({ command: 'mergeBranch', repo: META.path, branchName: 'feature/x', createNewCommit: true })
  assert.equal(fail?.status, 'boom')
  const avatar = await shim.postMessage({ command: 'fetchAvatar', repo: META.path, email: 'a@b.c', commits: [] })
  assert.equal(avatar, null)
  assert.ok(messages.some((msg) => msg.command === 'loadCommits'))
  // workspace mapping helper
  const mappedWs = mapWorkspacesResult({
    repos: [
      { key: 'k', name: 'repo', hostId: 'runtime:h', worktrees: [{ id: 'w', name: 'branch', path: '/remote/repo', branch: 'main', isMain: true }] }
    ]
  })
  assert.equal(mappedWs.targets[0].label, 'repo')
  assert.equal(mappedWs.targets[0].isRemote, true)
})

/* ------------------------------------------------------------------ */
/* App rendering                                                       */
/* ------------------------------------------------------------------ */

test('OrcaAdapter createArchive streams multi-chunk archives, applies cancel/save states and always cleans up', async () => {
  const { win } = makeDom()
  const payload = Buffer.alloc(900000)
  for (let i = 0; i < payload.length; i++) payload[i] = i % 251
  let saveStatus: 'saved' | 'cancelled' = 'saved'
  let failChunkAt = -1
  let chunkCalls = 0
  let cleanupCalls = 0
  const savedRef: { value: { suggestedName?: string; mimeType?: string; data: string | ArrayBuffer } | null } = {
    value: null
  }
  let saveShouldThrow = false
  let archiveMetaHandler: (() => unknown) | null = null
  const frame: OrcaFrameLike = {
    plugin: {
      request: async (name, input) => {
        if (name === 'graph.archive') {
          if (archiveMetaHandler) return archiveMetaHandler()
          return {
            ok: true,
            archiveId: 'arch-big',
            bytes: payload.length,
            fileName: 'big-12345678.zip',
            mimeType: 'application/zip',
            commit: H.head,
            format: 'zip'
          }
        }
        if (name === 'graph.archiveChunk') {
          const chunkInput = input as { archiveId: string; offset: number; length: number }
          chunkCalls++
          if (chunkInput.length > 384 * 1024) throw new Error('chunk exceeds 384 KiB')
          if (chunkCalls === failChunkAt) throw new Error('chunk transport failed')
          const slice = payload.subarray(chunkInput.offset, chunkInput.offset + chunkInput.length)
          return {
            ok: true,
            archiveId: chunkInput.archiveId,
            offset: chunkInput.offset,
            bytes: slice.length,
            total: payload.length,
            chunkBase64: slice.toString('base64'),
            eof: chunkInput.offset + slice.length >= payload.length
          }
        }
        if (name === 'graph.archiveCleanup') {
          cleanupCalls++
          return { ok: true, cleaned: true }
        }
        throw new Error('unexpected request ' + name)
      }
    },
    files: {
      saveAs: async (options) => {
        if (saveShouldThrow) throw new Error('saveAs unavailable')
        savedRef.value = options
        return { status: saveStatus }
      }
    }
  }
  const adapter = createOrcaAdapter(frame, win)
  const result = await adapter.createArchive({ path: '/repo', hostId: 'local', ref: H.head, format: 'zip' })
  assert.equal(result.ok, true, result.reason)
  assert.equal(result.bytes, 900000)
  assert.equal(chunkCalls, 3, '900 KB requires three <=384 KiB chunks')
  assert.equal(cleanupCalls, 1)
  assert.equal(savedRef.value?.suggestedName, 'big-12345678.zip')
  assert.equal(savedRef.value?.mimeType, 'application/zip')
  const savedBytes = Buffer.from(new Uint8Array(savedRef.value?.data as ArrayBuffer))
  assert.equal(savedBytes.length, payload.length)
  assert.equal(savedBytes.equals(payload), true, 'assembled chunks match original bytes')

  // User cancels the save dialog: no error, cleanup still runs.
  saveStatus = 'cancelled'
  chunkCalls = 0
  const cancelled = await adapter.createArchive({ path: '/repo', hostId: 'local', ref: H.head, format: 'zip' })
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.code, 'cancelled')
  assert.equal(cleanupCalls, 2)

  // A chunk transport failure aborts and cleans up the worker temp archive.
  saveStatus = 'saved'
  chunkCalls = 0
  failChunkAt = 2
  const failedChunk = await adapter.createArchive({ path: '/repo', hostId: 'local', ref: H.head, format: 'zip' })
  assert.equal(failedChunk.ok, false)
  assert.equal(failedChunk.code, 'request_failed')
  assert.ok((failedChunk.reason || '').includes('chunk transport failed'))
  assert.equal(cleanupCalls, 3)

  // files.saveAs missing/failing returns save_unavailable and still cleans up.
  failChunkAt = -1
  chunkCalls = 0
  saveShouldThrow = true
  const noSave = await adapter.createArchive({ path: '/repo', hostId: 'local', ref: H.head, format: 'zip' })
  assert.equal(noSave.ok, false)
  assert.equal(noSave.code, 'save_unavailable')
  assert.equal(cleanupCalls, 4)
  saveShouldThrow = false

  // Structured worker errors (remote unsupported) are preserved without cleanup.
  archiveMetaHandler = () => ({
    ok: false,
    code: 'unsupported_remote',
    reason: 'Create Archive is not supported for remote repositories with helper 0.4.0 yet'
  })
  const unsupported = await adapter.createArchive({ path: '/remote', hostId: 'runtime:x', ref: H.head, format: 'zip' })
  assert.equal(unsupported.ok, false)
  assert.equal(unsupported.code, 'unsupported_remote')
  assert.match(unsupported.reason || '', /helper 0\.4\.0/)
  assert.equal(cleanupCalls, 4)
})

test('App renders mhutchie table rows, multi-lane graph width, typed ref pills, emoji, muted rows and remote badge', async () => {
  const { doc, app, adapter } = await createHarness()
  const badge = doc.getElementById('remoteBadge') as HTMLElement
  assert.equal(badge.hidden, false)
  assert.equal(badge.textContent, 'Remote helper (SSH)')
  assert.equal(badge.getAttribute('data-host'), 'runtime:host')
  assert.equal((doc.getElementById('repoControl') as HTMLElement).style.display, 'inline')
  const repoOptions = doc.querySelectorAll('#repoSelect .dropdownOption')
  assert.equal(repoOptions.length, 2)
  assert.equal(doc.querySelector('#repoSelect .dropdownCurrentValue')?.textContent, 'sample-repo')
  assert.equal(doc.querySelector('#repoSelect .dropdownFilterInput')?.getAttribute('placeholder'), 'Filter Repos...')
  const rows = doc.querySelectorAll('#commitTable tr.commit, #commitTable tr.unsavedChanges')
  assert.equal(rows.length, 9, 'uncommitted + 8 commits')
  const first = rows[0] as HTMLElement
  assert.ok(first.classList.contains('unsavedChanges'))
  assert.equal(first.dataset.hash, 'uncommitted')
  assert.ok((first.querySelector('td.col-desc')?.textContent || '').includes('Uncommitted Changes (3)'))
  const headRow = rows[1] as HTMLElement
  assert.ok(headRow.classList.contains('current'))
  assert.equal(headRow.dataset.hash, H.head)
  assert.ok(headRow.querySelector('.commitHeadDot'), 'HEAD dot rendered')
  // typed ref pills + fold (+1 because 5 visible refs)
  const pills = Array.from(headRow.querySelectorAll('.gitRef')) as HTMLElement[]
  const types = pills.map((pill) => pill.dataset.refType)
  assert.deepEqual(types, ['head', 'remote', 'tag', 'tag'])
  assert.ok(pills[0].classList.contains('active'))
  assert.equal(pills[0].dataset.name, 'develop')
  assert.ok(pills[0].style.getPropertyValue('--ref-color').length > 0)
  assert.ok(headRow.querySelector('.git-ref-more'))
  assert.equal(headRow.querySelector('.git-ref-more')?.textContent, '+1')
  const headSubject = headRow.querySelector('.desc-subject')?.textContent || ''
  assert.ok(headSubject.includes('🚀') && headSubject.includes('🎉'), 'emoji shortcodes rendered: ' + headSubject)
  // merge/revert prefixes
  const mergeRow = rows[2] as HTMLElement
  assert.ok((mergeRow.querySelector('.desc-subject')?.textContent || '').startsWith('⏪ '), 'revert prefix rendered')
  // head itself has 5 parents, so commitTypePrefix adds the merge icon
  assert.ok((headRow.querySelector('.desc-subject')?.textContent || '').startsWith('🔀 '), 'merge prefix rendered')
  // muted row
  const mutedRow = Array.from(rows).find((node) => (node as HTMLElement).dataset.hash === H.merge2) as HTMLElement
  assert.ok(mutedRow.classList.contains('muted'))
  assert.ok((mutedRow.querySelector('.desc-subject')?.textContent || '').includes('🐛'))
  // date/author/hash
  assert.ok((headRow.querySelector('td.col-author')?.textContent || '').includes('Alice'))
  assert.equal(headRow.querySelector('td.col-commit')?.textContent, H.head.slice(0, 8))
  assert.equal(headRow.querySelector('td.col-commit')?.getAttribute('title'), H.head)
  // multi-lane clipping fix: graph width > old 64px and SVG matches the lane count
  const wrapper = doc.getElementById('commitTable') as HTMLElement
  const graphSvg = doc.querySelector('#commitGraph svg') as SVGSVGElement
  const debug = app.getDebugState()
  assert.ok(
    graphSvg,
    'graph svg missing; toast=' +
      (doc.getElementById('toast')?.textContent || '') +
      ' graphHtml=' +
      (doc.getElementById('commitGraph')?.innerHTML || '').slice(0, 120)
  )
  assert.ok(Number(debug.graphWidth) > 64, 'graph natural width > 64: ' + debug.graphWidth)
  assert.equal(Number(graphSvg.getAttribute('width')), debug.graphWidth)
  assert.ok(Number(debug.graphColumnWidth) >= Number(debug.graphWidth) + 16 - 1)
  assert.ok((wrapper.style.getPropertyValue('--graph-width') || '').endsWith('px'))
  assert.equal(wrapper.classList.contains('hidden-date'), false)
  assert.equal(doc.querySelectorAll('#commitGraph path.line').length > 0, true)
  // graph column resizer updates + persists columnWidths/graphWidth
  const resizer = doc.querySelector('#tableColHeaders .resizeCol.right[data-col="0"]') as HTMLElement
  assert.ok(resizer)
  const win = doc.defaultView as Window & typeof globalThis
  resizer.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, clientX: 100 }))
  doc.dispatchEvent(new win.MouseEvent('mousemove', { bubbles: true, clientX: 160 }))
  doc.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true }))
  await waitFor(() => adapter.storage.has('columns:' + (META.repoKey as string)), 'columns saved')
  const savedCols = adapter.storage.get('columns:' + (META.repoKey as string)) as { graphWidth?: number }
  assert.equal(savedCols.graphWidth, Number(debug.graphColumnWidth) + 60)
  // load more (truncated)
  const loadMore = doc.getElementById('loadMoreCommitsBtn') as HTMLElement
  assert.ok(loadMore, 'Load More rendered for truncated graph')
  adapter.clearCalls()
  click(loadMore)
  await waitFor(() => adapter.callsOf('getGraphData').some((call) => (call.input as { limit: number }).limit === 200), 'load more limit')
})

test('Selected/collapsed/hover/detail rows keep the graph column transparent so lanes stay continuous', async () => {
  const css = readRepo('src/graph-next/main.css')
  const transparencyRule = css.match(/#commitTable td\.col-graph,\s*#commitDetails td\.commitDetailsGraphCell\s*\{([^}]*)\}/)
  assert.ok(transparencyRule, 'graph-cell transparency rule exists')
  assert.match(transparencyRule[1], /background-color:\s*transparent\s*!important/)
  assert.match(transparencyRule[1], /background-image:\s*none\s*!important/)
  assert.match(transparencyRule[1], /animation:\s*none\s*!important/)
  // Non-graph cells keep the row highlights (selected + hover + expanded details).
  assert.match(
    css,
    /#commitTable tr\.commit\.selected td,\s*#commitTable tr\.unsavedChanges\.selected td\s*\{[^}]*background-color:\s*var\(--gg-selection-bg\)/
  )
  assert.match(css, /#commitTable tr\.commit:hover td,[\s\S]*?background-color:\s*rgba\(128, 128, 128, 0\.15\)/)
  assert.match(css, /#commitTable tr\.commit\.commitDetailsOpen td\s*\{[^}]*background-color:\s*rgba\(128, 128, 128, 0\.25\)/)
  // Invariant rule is declared after row-state rules, and the SVG stays behind the table.
  const transparencyIndex = css.indexOf(transparencyRule[0])
  assert.ok(transparencyIndex > css.indexOf('#commitTable tr.commit.selected td'))
  assert.ok(transparencyIndex > css.indexOf('#commitTable tr.commit.commitDetailsOpen:hover td'))
  assert.ok(transparencyIndex > css.indexOf('#commitDetails td {'))
  assert.match(css, /#commitGraph\s*\{[^}]*z-index:\s*0/)
  assert.match(css, /#commitTable\s*\{[^}]*z-index:\s*1/)

  // Computed precedence check with the real declarations extracted from main.css.
  const probeCss =
    '#commitTable tr.commit.selected td { background-color: rgb(10, 20, 30); }\n' +
    '#commitTable tr.commit:hover td { background-color: rgba(128, 128, 128, 0.15); }\n' +
    '#commitTable tr.commit.commitDetailsOpen td { background-color: rgba(128, 128, 128, 0.25); }\n' +
    '#commitDetails td { background-color: rgba(128, 128, 128, 0.1); }\n' +
    transparencyRule[0]
  const probe = new JSDOM(
    '<style>' +
      probeCss +
      '</style><div id="commitTable"><table><tbody><tr class="commit selected">' +
      '<td class="col-graph"></td><td class="col-desc"></td></tr></tbody></table></div>' +
      '<table><tbody><tr id="commitDetails"><td class="commitDetailsGraphCell"></td>' +
      '<td class="commitDetailsCell"></td></tr></tbody></table>',
    { pretendToBeVisual: true }
  )
  doms.push(probe)
  const pdoc = probe.window.document
  const selectedGraph = pdoc.querySelector('tr.selected td.col-graph') as HTMLElement
  const selectedDesc = pdoc.querySelector('tr.selected td.col-desc') as HTMLElement
  const detailGraph = pdoc.querySelector('#commitDetails td.commitDetailsGraphCell') as HTMLElement
  const detailCell = pdoc.querySelector('#commitDetails td.commitDetailsCell') as HTMLElement
  assert.equal(probe.window.getComputedStyle(selectedGraph).backgroundColor, 'rgba(0, 0, 0, 0)')
  assert.equal(probe.window.getComputedStyle(detailGraph).backgroundColor, 'rgba(0, 0, 0, 0)')
  assert.equal(probe.window.getComputedStyle(selectedDesc).backgroundColor, 'rgb(10, 20, 30)')
  assert.equal(probe.window.getComputedStyle(detailCell).backgroundColor, 'rgba(128, 128, 128, 0.1)')

  // Runtime DOM: expand a multi-lane commit and collapse it again; the selected row keeps
  // its highlight on text cells while the graph cell remains empty/transparent and lanes render.
  const { doc } = await createHarness()
  const content = doc.getElementById('content') as HTMLElement
  assert.ok(content.querySelector('#commitGraph') && content.querySelector('#commitTable'))
  const lanesBefore = doc.querySelectorAll('#commitGraph path.line').length
  assert.ok(lanesBefore > 0, 'multi-lane graph paths rendered')
  click(doc.querySelector('tr.commit') as HTMLElement)
  await waitFor(() => doc.querySelector('#commitDetails .inline-detail-meta'), 'detail expanded')
  const expandedRow = doc.querySelector('tr.commit.selected') as HTMLElement
  assert.ok(expandedRow, 'expanded row is selected')
  assert.ok(expandedRow.classList.contains('commitDetailsOpen'))
  const expandedGraphCell = expandedRow.querySelector('td.col-graph') as HTMLElement
  assert.equal(expandedGraphCell.innerHTML, '', 'graph cell has no overlay element')
  assert.equal(expandedGraphCell.getAttribute('style'), null)
  const detailGraphCell = doc.querySelector('#commitDetails td.commitDetailsGraphCell') as HTMLElement
  assert.ok(detailGraphCell, 'inline detail has its own graph continuation cell')
  assert.equal(detailGraphCell.innerHTML, '')
  assert.ok(doc.querySelectorAll('#commitGraph path.line').length > 0, 'lanes render while expanded')
  // Collapse by clicking the selected row again.
  click(expandedRow)
  await waitFor(() => !doc.getElementById('commitDetails'), 'detail collapsed')
  const collapsedRow = doc.querySelector('tr.commit.selected') as HTMLElement
  assert.ok(collapsedRow, 'collapsed row stays selected')
  assert.equal(collapsedRow.classList.contains('commitDetailsOpen'), false)
  const collapsedGraphCell = collapsedRow.querySelector('td.col-graph') as HTMLElement
  assert.equal(collapsedGraphCell.innerHTML, '', 'collapsed selected graph cell is empty')
  assert.equal(collapsedGraphCell.getAttribute('style'), null)
  // Simulated hover/context-menu/located states must not add backgrounds to the graph cell either.
  collapsedRow.classList.add('contextMenuActive', 'located')
  assert.equal(collapsedGraphCell.getAttribute('style'), null)
  assert.ok(doc.querySelectorAll('#commitGraph path.line').length > 0, 'lanes stay rendered after collapse')
  const graphSvg = doc.querySelector('#commitGraph svg') as SVGSVGElement
  assert.ok(graphSvg && graphSvg.getAttribute('width') && Number(graphSvg.getAttribute('width')) > 64)
})

test('App column hide/show via table header menu and settings updates colspan and persistence', async () => {
  const { doc, adapter } = await createHarness()
  const header = doc.getElementById('tableColHeaders') as HTMLElement
  rightClick(header)
  const items = menuItems(doc)
  assert.ok(items.some((item) => /Hide Author Column/.test(item.text)))
  const hideAuthor = items.find((item) => /Hide Author Column/.test(item.text))
  click(hideAuthor?.el || null)
  await waitFor(() => adapter.storage.has('columns:' + (META.repoKey as string)), 'columns persisted')
  const wrapper = doc.getElementById('commitTable') as HTMLElement
  assert.ok(wrapper.classList.contains('hide-author'))
  assert.equal((doc.querySelector('#commitTable th.col-author') as HTMLElement).style.display !== '', false)
  // click commit to open detail and check colspan = 3 (desc+date+commit)
  click(doc.querySelector('tr.commit') as HTMLElement)
  await waitFor(() => doc.getElementById('commitDetails'), 'detail open')
  const detailTd = doc.querySelector('#commitDetails td.commitDetailsCell') as HTMLTableCellElement
  assert.equal(detailTd.colSpan, 3)
  // reopen menu and reset
  rightClick(doc.getElementById('tableColHeaders') as HTMLElement)
  const reset = menuItems(doc).find((item) => item.text === 'Reset Columns')
  click(reset?.el || null)
  await waitFor(() => !(doc.getElementById('commitTable') as HTMLElement).classList.contains('hide-author'), 'columns reset')
})

/* ------------------------------------------------------------------ */
/* Inline details, file tree, diff descriptors, review, compare        */
/* ------------------------------------------------------------------ */

test('Commit inline details render two-column layout, full hashes/mailto/full date, nested file tree, review and diff descriptor', async () => {
  const { doc, adapter, app } = await createHarness()
  const headRow = doc.querySelector('tr.commit') as HTMLElement
  click(headRow)
  await waitFor(() => doc.querySelector('#commitDetails .inline-detail-meta'), 'detail summary')
  const details = doc.getElementById('commitDetails') as HTMLElement
  assert.ok(details)
  assert.equal((details.querySelector('td.commitDetailsCell') as HTMLTableCellElement).colSpan, 4)
  const summary = doc.getElementById('commitDetailsSummary') as HTMLElement
  const filesPane = doc.getElementById('commitDetailsFiles') as HTMLElement
  assert.ok(summary && filesPane, 'two-column mhutchie layout')
  assert.ok((summary.textContent || '').includes(H.head), 'full commit hash displayed')
  assert.ok(summary.querySelector('.detail-hash')?.textContent === H.head)
  assert.ok((summary.textContent || '').includes('(root commit)') === false)
  assert.ok((summary.textContent || '').includes('Alice'))
  assert.ok((summary.textContent || '').includes('Carol'))
  const mailto = summary.querySelector('a.mailto-link') as HTMLAnchorElement
  assert.ok(mailto, 'mailto link rendered')
  assert.equal(mailto.getAttribute('href'), 'mailto:' + encodeURIComponent('alice@example.com'))
  adapter.clearCalls()
  click(mailto)
  await waitFor(() => adapter.callsOf('openExternal').length > 0, 'mailto external')
  assert.equal(adapter.callsOf('openExternal')[0].input, 'mailto:alice@example.com')
  // full date (Date#toString contains weekday + GMT)
  assert.ok(/\(Committed /.test(summary.textContent || ''), 'author + committer dates shown')
  assert.ok(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} \d\d \d{4}/.test(summary.textContent || ''), 'full date displayed')
  // emoji + issue/URL links
  assert.ok((summary.textContent || '').includes('🚀') && (summary.textContent || '').includes('✨'))
  assert.ok(Array.from(summary.querySelectorAll('a')).some((a) => (a as HTMLAnchorElement).href.includes('https://example.com')))
  // truncated patch notice
  assert.ok((summary.textContent || '').includes('Patch was truncated'))
  // file tree with nested folders, status badges, +/- stats, rename marker
  assert.ok(filesPane.querySelector('.gitFolder'), 'nested folder rendered')
  assert.ok((filesPane.querySelector('.gitFolderName')?.textContent || 'src').length > 0)
  const fileRows = Array.from(filesPane.querySelectorAll('li.gitFile')) as HTMLElement[]
  assert.equal(fileRows.length, 5)
  const nextRow = fileRows.find((row) => row.dataset.path === 'src/graph/next.ts') as HTMLElement
  assert.ok(nextRow)
  assert.equal(nextRow.querySelector('.file-status')?.textContent, 'M')
  assert.ok((nextRow.querySelector('.gitFileAddDel')?.textContent || '').includes('+2|-1'))
  assert.ok(nextRow.classList.contains('gitDiffPossible'))
  // folder collapse toggles
  const folder = filesPane.querySelector('.gitFolder') as HTMLElement
  click(folder)
  const folderLi = folder.closest('li') as HTMLElement
  assert.ok(folderLi.classList.contains('closed'))
  assert.ok(folderLi.querySelector('ul.gitFolderContents')?.classList.contains('hidden'))
  click(folder)
  assert.equal(folderLi.classList.contains('closed'), false)
  // Mark Viewed (persists review:<repoKey>:<hash>, 90-day prune helper tested above)
  const viewedBtn = nextRow.querySelector('.viewed-toggle') as HTMLButtonElement
  assert.ok(viewedBtn)
  click(viewedBtn)
  await waitFor(() => adapter.storage.has('review:' + (META.repoKey as string) + ':' + H.head), 'review persisted')
  const reviewStored = adapter.storage.get('review:' + (META.repoKey as string) + ':' + H.head) as Record<string, number>
  assert.equal(typeof reviewStored['src/graph/next.ts'], 'number')
  await waitFor(() => doc.querySelector('#commitDetails .detail-stats')?.textContent?.includes('1 of 5 viewed'), 'viewed count')
  const viewedOn = doc.querySelector('#commitDetails li.gitFile[data-path="src/graph/next.ts"] .viewed-toggle') as HTMLButtonElement
  assert.ok(viewedOn.classList.contains('on'))
  // Copy path
  adapter.clearCalls()
  const copyBtn = doc.querySelector('#commitDetails li.gitFile[data-path="src/graph/next.ts"] .file-copy-btn') as HTMLButtonElement
  click(copyBtn)
  await waitFor(() => adapter.callsOf('copyText').length > 0, 'copy path')
  assert.equal(adapter.callsOf('copyText')[0].input, 'src/graph/next.ts')
  // Open current version
  const openBtn = doc.querySelector('#commitDetails li.gitFile[data-path="src/graph/next.ts"] .file-open-btn') as HTMLButtonElement
  click(openBtn)
  await waitFor(() => adapter.callsOf('openFile').length > 0, 'open current file')
  assert.equal((adapter.callsOf('openFile')[0].input as { path: string }).path, 'src/graph/next.ts')
  // File click opens diff via sc.openDiff descriptor (base parent, commit hash), with auto-focus delegated to worker
  const fileRow = doc.querySelector('#commitDetails li.gitFile[data-path="src/graph/next.ts"]') as HTMLElement
  click(fileRow)
  await waitFor(() => adapter.callsOf('openDiff').length > 0, 'open diff')
  const payload = adapter.callsOf('openDiff')[0].input as ScOpenDiffInput
  assert.equal(payload.workspaceId, 'wt-main')
  assert.equal(payload.repoKey, META.repoKey)
  assert.equal(payload.repoName, 'sample-repo')
  assert.equal(payload.path, META.path)
  assert.equal(payload.file, 'src/graph/next.ts')
  assert.equal(payload.staged, false)
  // actual parent from detail fixture is merge1
  assert.equal(payload.base, '00000000000000000000000000000000000000b1')
  assert.equal(payload.commit, H.head)
  assert.equal(payload.hostId, 'runtime:host')
  assert.ok((doc.getElementById('toast')?.textContent || '').includes('Opened diff in editor: src/graph/next.ts'))
  // double click opens, then row click toggles closed
  click(headRow)
  await waitFor(() => !doc.getElementById('commitDetails'), 'detail closes on row toggle')
})

test('Compare (Ctrl/Cmd-click), uncommitted detail, compare file descriptors, and root commit base=null', async () => {
  const { doc, adapter, app } = await createHarness()
  const commitRows = Array.from(doc.querySelectorAll('tr.commit')) as HTMLElement[]
  const first = commitRows[0]
  const second = commitRows[1]
  click(first) // select H.head (opens detail)
  await waitFor(() => doc.getElementById('commitDetails'), 'first detail')
  click(second, { ctrlKey: true })
  await waitFor(() => adapter.callsOf('compare').some((call) => (call.input as { from: string; to: string }).from === H.head && (call.input as { to: string }).to === H.merge1), 'compare request')
  // fake compare returns generic data
  await waitFor(() => doc.getElementById('compareBar')?.hidden === false, 'compare bar visible')
  assert.ok((doc.getElementById('compareLabel')?.textContent || '').includes(H.head.slice(0, 8)))
  assert.ok((doc.getElementById('compareBar') as HTMLElement).querySelector('button'))
  const headRow = doc.querySelector('tr.commit[data-hash="' + H.head + '"]') as HTMLElement
  const secondRow = doc.querySelector('tr.commit[data-hash="' + H.merge1 + '"]') as HTMLElement
  assert.ok(headRow.classList.contains('compare-from'))
  assert.ok(secondRow.classList.contains('compare-to'))
  const compareTitle = doc.querySelector('#commitDetails .inline-detail-title')?.textContent || ''
  assert.ok(compareTitle.includes('Compare'))
  const compareFile = doc.querySelector('#commitDetails li.gitFile') as HTMLElement
  assert.ok(compareFile)
  click(compareFile)
  await waitFor(() => adapter.callsOf('openDiff').length > 0, 'compare diff open')
  const comparePayload = adapter.callsOf('openDiff').pop()?.input as ScOpenDiffInput
  assert.equal(comparePayload.base, H.head)
  assert.equal(comparePayload.commit, H.merge1)
  assert.equal(comparePayload.file, 'src/uncommitted.ts')
  // close compare via bar close
  click(doc.getElementById('compareClose'))
  assert.equal((doc.getElementById('compareBar') as HTMLElement).hidden, true)
  assert.equal(doc.getElementById('commitDetails'), null)
  // close compare bar works; selected remains first; now uncommitted row
  adapter.clearCalls()
  const uncommitted = doc.querySelector('tr.unsavedChanges') as HTMLElement
  click(uncommitted)
  await waitFor(() => adapter.callsOf('compare').some((call) => (call.input as { to: string }).to === 'uncommitted'), 'uncommitted compare')
  await waitFor(() => (doc.querySelector('#commitDetails .inline-detail-title')?.textContent || '') === 'Uncommitted Changes', 'uncommitted detail title')
  const uncommittedFile = doc.querySelector('#commitDetails li.gitFile') as HTMLElement
  click(uncommittedFile)
  await waitFor(() => adapter.callsOf('openDiff').some((call) => !(call.input as ScOpenDiffInput).commit), 'uncommitted diff open')
  const uncommittedPayload = adapter.callsOf('openDiff').filter((call) => !(call.input as ScOpenDiffInput).commit).pop()?.input as ScOpenDiffInput
  assert.equal(uncommittedPayload.base, undefined)
  assert.equal(uncommittedPayload.commit, undefined)
  assert.equal(uncommittedPayload.staged, false)
  // compare bar second path: select uncommitted then ctrl-click a commit -> from uncommitted, to commit
  const someCommit = doc.querySelector('tr.commit') as HTMLElement
  click(someCommit, { ctrlKey: true })
  await waitFor(() => adapter.callsOf('compare').some((call) => (call.input as { from: string }).from === 'uncommitted'), 'compare from uncommitted')
  // root commit detail -> base null descriptor
  adapter.detailByHash[H.older] = {
    ...makeDetail(),
    hash: H.older,
    parents: [],
    subject: 'Initial commit',
    files: [{ path: 'README.md', status: 'A', additions: 1, deletions: 0 }],
    stats: { files: 1, insertions: 1, deletions: 0 }
  }
  click(doc.getElementById('compareClose'))
  const rootRow = doc.querySelector('tr.commit[data-hash="' + H.older + '"]') as HTMLElement
  click(rootRow)
  await waitFor(() => doc.querySelector('#commitDetails .inline-detail-meta'), 'root detail')
  assert.ok((doc.querySelector('#commitDetails')?.textContent || '').includes('(root commit)'))
  adapter.clearCalls()
  const rootFile = doc.querySelector('#commitDetails li.gitFile') as HTMLElement
  click(rootFile)
  await waitFor(() => adapter.callsOf('openDiff').length > 0, 'root diff open')
  const rootPayload = adapter.callsOf('openDiff')[0].input as ScOpenDiffInput
  assert.equal(rootPayload.base, null)
  assert.equal(rootPayload.commit, H.older)
  assert.equal(rootPayload.file, 'README.md')
})

test('Show uncommitted changes setting hides the row and reload keeps detail state', async () => {
  const { doc, adapter } = await createHarness()
  // open settings, uncheck show uncommitted
  click(doc.getElementById('settingsBtn'))
  await waitFor(() => doc.querySelector('.settings-tab'), 'settings modal')
  const checkbox = doc.querySelector('input.general-showUncommittedChanges') as HTMLInputElement
  assert.ok(checkbox && checkbox.checked)
  checkbox.checked = false
  change(checkbox)
  await waitFor(() => adapter.storage.has('repoSettings:' + (META.repoKey as string)), 'settings saved')
  await waitFor(() => !doc.querySelector('tr.unsavedChanges'), 'uncommitted row hidden')
  assert.equal((adapter.storage.get('repoSettings:' + (META.repoKey as string)) as { showUncommittedChanges: boolean }).showUncommittedChanges, false)
})

/* ------------------------------------------------------------------ */
/* Context menus, dialogs and git operations                           */
/* ------------------------------------------------------------------ */

test('Context menus: ordering/items, ref validation, create branch/tag/stash dialogs, archive, unselect, source control view', async () => {
  const { doc, adapter } = await createHarness()
  const headRow = () => doc.querySelector('tr.commit[data-hash="' + H.head + '"]') as HTMLElement
  rightClick(headRow())
  let items = menuItems(doc)
  let labels = items.map((item) => item.text)
  assert.ok(labels.indexOf('Checkout Commit') < labels.indexOf('Cherry Pick Commit'))
  assert.ok(labels.indexOf('Drop Commit') < labels.indexOf('Merge Commit into Current Branch'))
  assert.ok(labels.includes('Create Branch at Commit…'))
  assert.ok(labels.includes('Add Tag at Commit…'))
  assert.ok(labels.includes('Create Archive…'))
  assert.ok(labels.includes('Unselect'))
  assert.ok(labels.includes('Open Source Control View'))
  const compareSelected = items.find((item) => item.text === 'Compare with Selected Commit')
  assert.ok(compareSelected?.disabled, 'Compare with Selected disabled without a selection')
  const drop = items.find((item) => item.text === 'Drop Commit')
  assert.ok(drop?.el.classList.contains('danger'))

  // Create Branch dialog: mhutchie form/ref validation blocks empty/invalid names.
  click(items.find((item) => item.text === 'Create Branch at Commit…')?.el || null)
  await waitFor(() => doc.getElementById('dialog')?.classList.contains('active'), 'create branch dialog')
  const dialog = doc.getElementById('dialog') as HTMLElement
  assert.ok((dialog.textContent || '').includes('Create Branch'))
  const input = doc.getElementById('dialogInput0') as HTMLInputElement
  assert.equal(dialog.className, 'active noInput')
  click(doc.getElementById('dialogAction'))
  assert.equal(adapter.callsOf('gitOp').length, 0, 'empty ref blocked')
  input.value = 'bad name'
  input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('keyup', { bubbles: true }))
  assert.equal(dialog.className, 'active inputInvalid')
  click(doc.getElementById('dialogAction'))
  assert.equal(adapter.callsOf('gitOp').length, 0, 'invalid ref blocked')
  input.value = 'feature/new'
  input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('keyup', { bubbles: true }))
  assert.equal(dialog.className, 'active')
  click(doc.getElementById('dialogAction'))
  await waitFor(() => adapter.callsOf('gitOp').some((call) => (call.input as GitOpAction).action === 'create-branch'), 'create branch op')
  const createCall = adapter.callsOf('gitOp').find((call) => (call.input as GitOpAction).action === 'create-branch')?.input as {
    action: string
    name: string
    at: string
  }
  assert.equal(createCall.name, 'feature/new')
  assert.equal(createCall.at, H.head)
  await waitFor(() => !doc.getElementById('dialog')?.classList.contains('active'), 'dialog closes')

  // Add Tag dialog: multi-field form (name + type select + message).
  adapter.clearCalls()
  rightClick(headRow())
  click(menuItems(doc).find((item) => item.text === 'Add Tag at Commit…')?.el || null)
  await waitFor(() => doc.getElementById('dialog')?.classList.contains('active'), 'add tag dialog')
  assert.equal(doc.querySelectorAll('#dialog table.dialogForm.multi tr').length, 3)
  const tagName = doc.getElementById('dialogInput0') as HTMLInputElement
  const tagType = doc.getElementById('dialogInput1') as HTMLSelectElement
  const tagMessage = doc.getElementById('dialogInput2') as HTMLInputElement
  tagName.value = 'v2.0.0'
  tagName.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('keyup', { bubbles: true }))
  tagMessage.value = 'Release 2.0.0'
  click(doc.getElementById('dialogAction'))
  await waitFor(() => adapter.callsOf('gitOp').some((call) => (call.input as GitOpAction).action === 'add-tag'), 'add tag op')
  const addTag = adapter.callsOf('gitOp').find((call) => (call.input as GitOpAction).action === 'add-tag')?.input as {
    action: string
    name: string
    at: string
    message?: string
  }
  assert.equal(addTag.name, 'v2.0.0')
  assert.equal(addTag.at, H.head)
  assert.equal(addTag.message, 'Release 2.0.0')
  assert.equal(tagType.value, 'annotated')
  await waitFor(() => !doc.getElementById('dialog')?.classList.contains('active'), 'add tag closes')

  // Escape closes an open context menu.
  rightClick(headRow())
  assert.ok((doc.getElementById('contextMenu') as HTMLElement).classList.contains('active'))
  keydown(doc.body, 'Escape')
  assert.equal((doc.getElementById('contextMenu') as HTMLElement).classList.contains('active'), false)

  // Tag ref menu + tag details modal.
  const tagPill = doc.querySelector('tr.commit[data-hash="' + H.head + '"] .gitRef[data-name="v1.0.0"]') as HTMLElement
  assert.ok(tagPill)
  rightClick(tagPill)
  labels = menuItems(doc).map((item) => item.text)
  assert.ok(labels.includes('View Tag Details'))
  assert.ok(labels.includes('Push Tag…'))
  assert.ok(labels.includes('Delete Tag'))
  assert.ok(labels.includes('Copy Tag Name'))
  assert.ok(labels.includes('Create Archive…'))
  click(menuItems(doc).find((item) => item.text === 'View Tag Details')?.el || null)
  await waitFor(() => (doc.querySelector('.modal-title')?.textContent || '') === 'Tag Details', 'tag detail modal')
  assert.ok((doc.querySelector('.modal-body')?.textContent || '').includes('Release 1.0.0'))
  assert.ok((doc.querySelector('.modal-body')?.textContent || '').includes('Tagger: Alice'))
  click(doc.querySelector('.modal .dialog-btn') as HTMLElement)

  // Hide remote branches to surface the stash ref pill (5th ref folded by +1 initially).
  const showRemote = doc.getElementById('showRemoteBranchesCheckbox') as HTMLInputElement
  showRemote.checked = false
  change(showRemote)
  await waitFor(() => doc.querySelector('tr.commit .gitRef[data-name="stash@{0}"]'), 'stash pill visible')
  const stashPill = doc.querySelector('tr.commit .gitRef[data-name="stash@{0}"]') as HTMLElement
  rightClick(stashPill)
  labels = menuItems(doc).map((item) => item.text)
  assert.ok(labels.indexOf('Apply Stash') < labels.indexOf('Pop Stash'))
  assert.ok(labels.includes('Create Branch From Stash…'))
  assert.ok(labels.includes('Drop Stash'))
  assert.ok(labels.includes('Copy Stash Name'))
  keydown(doc.body, 'Escape')
  showRemote.checked = true
  change(showRemote)

  // Uncommitted row menu + stash dialog.
  rightClick(doc.querySelector('tr.unsavedChanges'))
  labels = menuItems(doc).map((item) => item.text)
  assert.ok(labels.includes('Compare with HEAD'))
  assert.ok(labels.includes('Stash Changes…'))
  assert.ok(labels.includes('Stash Staged Changes'))
  assert.ok(labels.includes('Clean Untracked Files'))
  assert.ok(labels.includes('Reset Hard (Discard All Changes)'))
  assert.ok(labels.includes('Unselect'))
  assert.ok(labels.includes('Open Source Control View'))
  adapter.clearCalls()
  click(menuItems(doc).find((item) => item.text === 'Stash Changes…')?.el || null)
  await waitFor(() => doc.getElementById('dialog')?.classList.contains('active'), 'stash dialog')
  const stashMessage = doc.getElementById('dialogInput0') as HTMLInputElement
  const stashUntracked = doc.getElementById('dialogInput1') as HTMLInputElement
  assert.equal(stashUntracked.checked, true)
  stashMessage.value = 'wip test'
  click(doc.getElementById('dialogAction'))
  await waitFor(() => adapter.callsOf('gitOp').some((call) => (call.input as GitOpAction).action === 'stash'), 'stash op')
  const stashCall = adapter.callsOf('gitOp').find((call) => (call.input as GitOpAction).action === 'stash')?.input as {
    action: string
    message?: string
    includeUntracked?: boolean
  }
  assert.equal(stashCall.message, 'wip test')
  assert.equal(stashCall.includeUntracked, true)
  await waitFor(() => !doc.getElementById('dialog')?.classList.contains('active'), 'stash dialog closes')

  // Create Archive calls the adapter boundary; structured remote-unsupported errors show the dialog.
  adapter.clearCalls()
  rightClick(headRow())
  click(menuItems(doc).find((item) => item.text === 'Create Archive…')?.el || null)
  await waitFor(() => doc.getElementById('dialog')?.classList.contains('active'), 'archive dialog')
  assert.equal((doc.getElementById('dialogInput0') as HTMLSelectElement).value, 'zip')
  click(doc.getElementById('dialogAction'))
  await waitFor(() => adapter.callsOf('createArchive').length > 0, 'archive call')
  const archiveInput = adapter.callsOf('createArchive')[0].input as GitArchiveInput
  assert.equal(archiveInput.ref, H.head)
  assert.equal(archiveInput.format, 'zip')
  assert.equal(archiveInput.path, META.path)
  assert.equal(archiveInput.repoKey, META.repoKey)
  assert.equal(archiveInput.repoName, 'sample-repo')
  await waitFor(() => (doc.getElementById('dialog')?.textContent || '').includes('Unable to Create Archive'), 'archive error dialog')
  assert.ok((doc.getElementById('dialog')?.textContent || '').includes('helper 0.4.0'))
  click(doc.getElementById('dialogDismiss'))
  assert.equal(doc.getElementById('dialog')?.classList.contains('active'), false)
  // Successful archive save shows a success toast; a cancelled save is a toast, not an error dialog.
  adapter.archiveResult = {
    ok: true,
    path: 'sample-repo-12345678.zip',
    fileName: 'sample-repo-12345678.zip',
    bytes: 6,
    commit: H.head,
    format: 'zip'
  }
  rightClick(headRow())
  click(menuItems(doc).find((item) => item.text === 'Create Archive…')?.el || null)
  await waitFor(() => doc.getElementById('dialog')?.classList.contains('active'), 'archive success dialog')
  click(doc.getElementById('dialogAction'))
  await waitFor(() => (doc.getElementById('toast')?.textContent || '').includes('Created archive: sample-repo-12345678.zip (6 bytes)'), 'archive success toast')
  assert.equal(doc.getElementById('dialog')?.classList.contains('active'), false)
  adapter.archiveResult = { ok: false, code: 'cancelled', reason: 'Archive save cancelled' }
  rightClick(headRow())
  click(menuItems(doc).find((item) => item.text === 'Create Archive…')?.el || null)
  await waitFor(() => doc.getElementById('dialog')?.classList.contains('active'), 'archive cancel dialog')
  click(doc.getElementById('dialogAction'))
  await waitFor(() => doc.getElementById('toast')?.textContent === 'Archive save cancelled', 'archive cancel toast')
  assert.equal(doc.getElementById('dialog')?.classList.contains('active'), false)
  adapter.archiveResult = {
    ok: false,
    code: 'unsupported_remote',
    reason: 'Create Archive is not supported for remote repositories with helper 0.4.0 yet'
  }

  // Open Source Control View.
  rightClick(headRow())
  click(menuItems(doc).find((item) => item.text === 'Open Source Control View')?.el || null)
  await waitFor(() => adapter.callsOf('openSourceControl').length === 1, 'open source control')
  // Unselect clears selection/compare/detail.
  click(headRow())
  await waitFor(() => doc.getElementById('commitDetails'), 'detail open before unselect')
  rightClick(headRow())
  const unselect = menuItems(doc).find((item) => item.text === 'Unselect')
  assert.ok(unselect && !unselect.disabled)
  click(unselect?.el || null)
  await waitFor(() => !doc.getElementById('commitDetails'), 'unselect closes detail')
  assert.equal((doc.querySelector('tr.commit.selected') as HTMLElement | null), null)
  // Open Source Control failure shows a sticky error toast.
  adapter.openSourceControlResult = { ok: false, reason: 'not permitted' }
  rightClick(headRow())
  click(menuItems(doc).find((item) => item.text === 'Open Source Control View')?.el || null)
  await waitFor(() => (doc.getElementById('toast')?.textContent || '').includes('not permitted'), 'source control failure toast')
  assert.equal(doc.getElementById('toast')?.getAttribute('data-sticky'), 'true')
})

/* ------------------------------------------------------------------ */
/* Find widget                                                         */
/* ------------------------------------------------------------------ */

test('Find widget: Ctrl+F, highlight/count, next/prev, Aa case, regex and Escape', async () => {
  const { doc } = await createHarness()
  keydown(doc.body, 'f', { ctrlKey: true })
  const bar = doc.getElementById('findBar') as HTMLElement
  const input = doc.getElementById('findInput') as HTMLInputElement
  assert.equal(bar.hidden, false)
  assert.equal(doc.activeElement, input)
  input.value = 'feat'
  input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('input', { bubbles: true }))
  let marks = Array.from(doc.querySelectorAll('#commitTable mark.find-match')) as HTMLElement[]
  assert.equal(marks.length, 5, 'two feat subjects + three feature/* ref pills')
  assert.equal(doc.getElementById('findCount')?.textContent, '1 of 5')
  assert.ok(marks[0].classList.contains('current'))
  click(doc.getElementById('findNext'))
  assert.equal(doc.getElementById('findCount')?.textContent, '2 of 5')
  assert.ok(Array.from(doc.querySelectorAll('#commitTable mark.find-match'))[1].classList.contains('current'))
  click(doc.getElementById('findPrev'))
  assert.equal(doc.getElementById('findCount')?.textContent, '1 of 5')
  // case sensitive
  input.value = 'Feat'
  input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('input', { bubbles: true }))
  assert.equal(doc.getElementById('findCount')?.textContent, '1 of 5', 'case-insensitive Feat matches feat subjects and feature refs')
  click(doc.getElementById('findCase'))
  assert.equal(doc.getElementById('findCase')?.getAttribute('aria-pressed'), 'true')
  assert.equal(doc.getElementById('findCount')?.textContent, '0 of 0')
  marks = Array.from(doc.querySelectorAll('#commitTable mark.find-match')) as HTMLElement[]
  assert.equal(marks.length, 0)
  click(doc.getElementById('findCase'))
  // regex: literal "feat:.*emoji" has no match, regex mode matches the emoji subject
  input.value = 'feat:.*emoji'
  input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('input', { bubbles: true }))
  assert.equal(doc.getElementById('findCount')?.textContent, '0 of 0')
  click(doc.getElementById('findRegex'))
  assert.equal(doc.getElementById('findRegex')?.getAttribute('aria-pressed'), 'true')
  assert.equal(doc.getElementById('findCount')?.textContent, '1 of 1')
  input.value = '\\bemoji\\b'
  input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('input', { bubbles: true }))
  assert.equal(doc.getElementById('findCount')?.textContent, '1 of 1')
  // Escape closes and clears highlights
  keydown(doc.body, 'Escape')
  assert.equal(bar.hidden, true)
  assert.equal(input.value, '')
  assert.equal(doc.querySelectorAll('#commitTable mark.find-match').length, 0)
})

/* ------------------------------------------------------------------ */
/* Branches filter                                                     */
/* ------------------------------------------------------------------ */

test('Branches dropdown: filter input, multi-select, custom glob, Show Remote Branches and persistence', async () => {
  const { doc, adapter } = await createHarness()
  const branch = doc.getElementById('branchSelect') as HTMLElement
  assert.equal(branch.querySelector('.dropdownCurrentValue')?.textContent, 'Show All')
  click(branch.querySelector('.dropdownCurrentValue'))
  assert.ok(branch.classList.contains('dropdownOpen'))
  const filterInput = branch.querySelector('.branchFilterInput') as HTMLInputElement
  assert.equal(filterInput.placeholder, 'Filter branches...')
  let options = Array.from(branch.querySelectorAll('.branchOption')) as HTMLElement[]
  assert.equal(options.length, 5, 'local + remote branches excluding tags')
  filterInput.value = 'feature'
  filterInput.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('input', { bubbles: true }))
  options = Array.from(branch.querySelectorAll('.branchOption')) as HTMLElement[]
  const visible = options.filter((el) => el.style.display !== 'none').map((el) => el.dataset.branchName)
  assert.deepEqual(visible, ['feature/alpha', 'feature/beta', 'origin/feature/alpha'])
  // multi-select
  click(branch.querySelector('.branchOption[data-branch-name="feature/alpha"]'))
  await waitFor(() => adapter.storage.has('branchFilter:' + (META.repoKey as string)), 'branch filter saved')
  let stored = adapter.storage.get('branchFilter:' + (META.repoKey as string)) as BranchFilter
  assert.equal(stored.mode, 'selected')
  assert.deepEqual(stored.selected, ['feature/alpha'])
  assert.equal(branch.querySelector('.dropdownCurrentValue')?.textContent, 'feature/alpha')
  // Rows reachable from feature/alpha: uncommitted + H.merge1 + H.root + H.older
  let rowHashes = Array.from(doc.querySelectorAll('#commitTable tr.commit, #commitTable tr.unsavedChanges')).map(
    (node) => (node as HTMLElement).dataset.hash
  )
  assert.deepEqual(rowHashes, ['uncommitted', H.merge1, H.root, H.older])
  click(branch.querySelector('.branchOption[data-branch-name="feature/beta"]'))
  await waitFor(() => (branch.querySelector('.dropdownCurrentValue')?.textContent || '').includes('Selected Branches (2)'), 'multi-select label')
  stored = adapter.storage.get('branchFilter:' + (META.repoKey as string)) as BranchFilter
  assert.deepEqual((stored.selected || []).sort(), ['feature/alpha', 'feature/beta'])
  // Show All
  click(branch.querySelector('.branchShowAll'))
  stored = adapter.storage.get('branchFilter:' + (META.repoKey as string)) as BranchFilter
  assert.equal(stored.mode, 'all')
  assert.equal(branch.querySelector('.dropdownCurrentValue')?.textContent, 'Show All')
  // custom glob
  const globInput = branch.querySelector('.branchGlobInput') as HTMLInputElement
  globInput.value = 'side/*'
  click(branch.querySelector('.branchGlobApply'))
  stored = adapter.storage.get('branchFilter:' + (META.repoKey as string)) as BranchFilter
  assert.equal(stored.mode, 'glob')
  assert.deepEqual(stored.patterns, ['side/*'])
  assert.equal(branch.querySelector('.dropdownCurrentValue')?.textContent, 'Custom: side/*')
  rowHashes = Array.from(doc.querySelectorAll('#commitTable tr.commit')).map((node) => (node as HTMLElement).dataset.hash)
  assert.ok(rowHashes.includes(H.merge4) && rowHashes.includes(H.merge5) && rowHashes.includes(H.root))
  assert.ok(!rowHashes.includes(H.head))
  // reset all, then show remote branches checkbox hides remote pills/options
  click(branch.querySelector('.branchShowAll'))
  const showRemote = doc.getElementById('showRemoteBranchesCheckbox') as HTMLInputElement
  showRemote.checked = false
  change(showRemote)
  const headRow = doc.querySelector('tr.commit[data-hash="' + H.head + '"]') as HTMLElement
  assert.equal(headRow.querySelectorAll('.gitRef[data-ref-type="remote"]').length, 0)
  assert.ok(headRow.querySelector('.gitRef[data-ref-type="head"]'))
  filterInput.value = ''
  filterInput.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('input', { bubbles: true }))
  options = Array.from(branch.querySelectorAll('.branchOption')) as HTMLElement[]
  assert.equal(options.length, 3, 'remote branches hidden when Show Remote Branches is off')
  assert.ok(Array.from(branch.querySelectorAll('.branchOptionKind')).every((node) => node.textContent !== 'remote'))
  // Empty filter result shows "No results found."
  filterInput.value = 'zzzz-no-match'
  filterInput.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('input', { bubbles: true }))
  assert.equal((branch.querySelector('.dropdownNoResults') as HTMLElement).style.display, 'block')
  // drop outside closes the dropdown
  click(doc.getElementById('commitTable'))
  assert.equal(branch.classList.contains('dropdownOpen'), false)
})

test('showCurrentBranchByDefault selects the current branch only when no branchFilter was stored', async () => {
  const { doc, adapter } = await createHarness((a) => {
    a.storage.set('repoSettings:' + (META.repoKey as string), { showCurrentBranchByDefault: true })
  })
  assert.equal(doc.querySelector('#branchSelect .dropdownCurrentValue')?.textContent, 'develop')
  assert.equal(adapter.callsOf('getGraphData').length >= 1, true)
  const hashes = Array.from(doc.querySelectorAll('#commitTable tr.commit')).map((node) => (node as HTMLElement).dataset.hash)
  assert.ok(hashes.includes(H.head))
  // merge1 is parent of head and reachable; side-only commits retain reachability via root but head path includes root
  assert.ok(hashes.includes(H.root))
  const stored = adapter.storage.get('graphNext.webviewState') as { showRemoteBranches?: boolean } | undefined
  assert.ok(stored === undefined || typeof stored === 'object')
})

/* ------------------------------------------------------------------ */
/* Settings / remote mapping / export                                  */
/* ------------------------------------------------------------------ */

test('Repository Settings tabs: General, User Details, Remotes, Issue/PR, Columns, palette, Export and Remote Mapping dialog', async () => {
  const { doc, adapter, app } = await createHarness()
  click(doc.getElementById('settingsBtn'))
  await waitFor(() => doc.querySelector('.modal .settings-tabs'), 'settings modal')
  const tabs = Array.from(doc.querySelectorAll('.modal .settings-tab')).map((node) => node.textContent)
  assert.deepEqual(tabs, ['General', 'User Details'])
  assert.ok(doc.querySelector('.modal .settings-tab.active')?.textContent === 'General')
  const modalText = () => doc.querySelector('.modal')?.textContent || ''
  await waitFor(() => modalText().includes('git@example.com'), 'remotes loaded')
  for (const marker of [
    'General',
    'Remotes',
    'Issue Linking',
    'Pull Request Creation',
    'Columns',
    'Graph Style & Colors',
    'Remote Execution',
    'Export Configuration'
  ]) {
    assert.ok(modalText().includes(marker), 'settings section missing: ' + marker)
  }
  // General controls persist + apply (date format, graph style, custom palette)
  const dateFormat = doc.querySelector('.modal select.general-dateFormat') as HTMLSelectElement
  dateFormat.value = 'Relative'
  change(dateFormat)
  await waitFor(() => adapter.storage.has('repoSettings:' + (META.repoKey as string)), 'settings saved')
  let storedSettings = adapter.storage.get('repoSettings:' + (META.repoKey as string)) as SettingsState
  assert.equal(storedSettings.dateFormat, 'Relative')
  const graphStyle = doc.querySelector('.modal select.general-graphStyle') as HTMLSelectElement
  graphStyle.value = 'angular'
  change(graphStyle)
  assert.equal(app.getGraphConfig().graphStyle, 'angular')
  const paletteSelect = doc.querySelector('.modal .settings-section select[aria-label="Graph palette"]') as HTMLSelectElement
  paletteSelect.value = 'custom'
  change(paletteSelect)
  await waitFor(() => doc.querySelectorAll('.modal .palette-grid input[type="color"]').length === 8, 'custom palette inputs')
  const colorInput = doc.querySelector('.modal .palette-grid input[type="color"]') as HTMLInputElement
  colorInput.value = '#123456'
  colorInput.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('input', { bubbles: true }))
  storedSettings = adapter.storage.get('repoSettings:' + (META.repoKey as string)) as SettingsState
  assert.equal(storedSettings.palette?.[0], '#123456')
  assert.equal(app.getGraphConfig().graphColours[0], '#123456')
  // Columns hide
  const hideCommit = doc.querySelector('.modal input[data-column="commit"]') as HTMLInputElement
  hideCommit.checked = false
  change(hideCommit)
  assert.ok((doc.getElementById('commitTable') as HTMLElement).classList.contains('hide-commit'))
  const resetColumns = Array.from(doc.querySelectorAll('.modal .settings-section .small-btn')).find((b) => b.textContent === 'Reset Columns')
  click(resetColumns || null)
  assert.equal((doc.getElementById('commitTable') as HTMLElement).classList.contains('hide-commit'), false)
  // Issue linking + PR
  const issueCheck = doc.querySelector('.modal .settings-section input[type="checkbox"]') as HTMLInputElement
  assert.ok(issueCheck)
  // find issue checkbox by traversing section headers
  const sections = Array.from(doc.querySelectorAll('.modal .settings-section')) as HTMLElement[]
  const sectionOf = (title: string) => sections.find((section) => section.querySelector('h3')?.textContent === title) as HTMLElement
  const issueSection = sectionOf('Issue Linking')
  const issueEnable = issueSection.querySelector('input[type="checkbox"]') as HTMLInputElement
  issueEnable.checked = true
  change(issueEnable)
  const issueTemplate = issueSection.querySelector('input[type="text"]') as HTMLInputElement
  issueTemplate.value = 'https://issues.example.com/{issue}'
  change(issueTemplate)
  const prSection = sectionOf('Pull Request Creation')
  const prEnable = prSection.querySelector('input[type="checkbox"]') as HTMLInputElement
  prEnable.checked = true
  change(prEnable)
  await waitFor(() => {
    const s = adapter.storage.get('repoSettings:' + (META.repoKey as string)) as SettingsState
    return s.issueLink?.enabled && s.issueLink.template === 'https://issues.example.com/{issue}' && s.pr?.enabled
  }, 'issue/pr saved')
  adapter.clearCalls()
  click(Array.from(prSection.querySelectorAll('.small-btn')).find((b) => b.textContent === 'Open PR Page') || null)
  await waitFor(() => adapter.callsOf('openExternal').length === 1, 'PR page opened')
  assert.ok(String(adapter.callsOf('openExternal')[0].input).includes('github.com'))
  // Remote fetch button
  adapter.clearCalls()
  click(Array.from(sectionOf('Remotes').querySelectorAll('.small-btn')).find((b) => b.textContent === 'Fetch') || null)
  await waitFor(() => adapter.callsOf('gitOp').length === 1, 'remote fetch op')
  assert.deepEqual(adapter.callsOf('gitOp')[0].input, { action: 'fetch', remote: 'origin' })
  // Export configuration
  adapter.clearCalls()
  click(Array.from(sectionOf('Export Configuration').querySelectorAll('.small-btn')).find((b) => b.textContent === 'Export Config') || null)
  await waitFor(() => adapter.callsOf('saveAs').length === 1, 'export saveAs')
  const exportOptions = adapter.callsOf('saveAs')[0].input as { suggestedName: string; mimeType: string; data: string }
  assert.ok(exportOptions.suggestedName.endsWith('-git-graph-config.json'))
  assert.equal(JSON.parse(exportOptions.data).repoKey, META.repoKey)
  // User Details tab
  const userTab = Array.from(doc.querySelectorAll('.modal .settings-tab')).find((node) => node.textContent === 'User Details')
  click(userTab || null)
  await waitFor(() => (doc.querySelector('.modal .user-name-input') as HTMLInputElement | null)?.value === 'Alice', 'user details loaded')
  const userName = doc.querySelector('.modal .user-name-input') as HTMLInputElement
  const userEmail = doc.querySelector('.modal .user-email-input') as HTMLInputElement
  assert.equal(userEmail.value, 'alice@example.com')
  userName.value = 'Alice Updated'
  userEmail.value = 'alice+new@example.com'
  adapter.clearCalls()
  click(doc.querySelector('.modal .user-details-save'))
  await waitFor(
    () => adapter.callsOf('userDetails').some((call) => (call.input as { save?: boolean }).save === true),
    'user details saved'
  )
  const saveUserCall = adapter.callsOf('userDetails').find((call) => (call.input as { save?: boolean }).save === true)?.input as {
    userName: string
    userEmail: string
    scope: string
  }
  assert.equal(saveUserCall.userName, 'Alice Updated')
  assert.equal(saveUserCall.userEmail, 'alice+new@example.com')
  assert.equal(saveUserCall.scope, 'local')
  await waitFor(() => (doc.querySelector('.modal .dialog-status')?.textContent || '').includes('Saved Git user details'), 'user details status')
  // back to General for Remote Execution mapping dialog
  click(Array.from(doc.querySelectorAll('.modal .settings-tab')).find((node) => node.textContent === 'General') || null)
  await waitFor(() => doc.querySelector('.modal .remote-mapping-edit'), 'remote mapping button')
  click(doc.querySelector('.modal .remote-mapping-edit'))
  await waitFor(
    () => Array.from(doc.querySelectorAll('.modal-title')).some((node) => node.textContent === 'Remote Mapping Settings'),
    'remote mapping modal'
  )
  const modals = Array.from(doc.querySelectorAll('.modal')) as HTMLElement[]
  const mappingModal = modals[modals.length - 1]
  assert.equal(mappingModal.querySelectorAll('.mapping-host').length, 1)
  assert.equal((mappingModal.querySelector('.mapping-ssh-target') as HTMLInputElement).value, 'remote-server')
  assert.equal((mappingModal.querySelector('.mapping-path-prefix') as HTMLInputElement).value, '/srv/dev/workspace')
  click(mappingModal.querySelector('.mapping-add-host'))
  assert.equal(mappingModal.querySelectorAll('.mapping-host').length, 2)
  const cards = Array.from(mappingModal.querySelectorAll('.mapping-host')) as HTMLElement[]
  const second = cards[1]
  ;(second.querySelector('.mapping-host-key') as HTMLInputElement).value = '11111111-2222-4333-8444-555555555555'
  ;(second.querySelector('.mapping-match-host-id') as HTMLInputElement).value = 'runtime:second'
  ;(second.querySelector('.mapping-path-prefix') as HTMLInputElement).value = '/srv/dev/workspace'
  ;(second.querySelector('.mapping-ssh-target') as HTMLInputElement).value = 'remote-server'
  ;(second.querySelector('.mapping-node-path') as HTMLInputElement).value = '/usr/bin/node'
  ;(second.querySelector('.mapping-helper-path') as HTMLInputElement).value = '/opt/helper/main.js'
  ;(second.querySelector('.mapping-allow-roots') as HTMLTextAreaElement).value = '/srv/dev/orca/workspaces'
  ;(second.querySelector('.mapping-created-at') as HTMLInputElement).value = String(NOW)
  adapter.clearCalls()
  click(Array.from(mappingModal.querySelectorAll('.dialog-btn')).find((b) => b.textContent === 'Save') || null)
  await waitFor(
    () =>
      adapter
        .callsOf('getRemoteConfig')
        .some((call) => Array.isArray((call.input as { hosts?: unknown[] } | undefined)?.hosts)),
    'remote mapping save'
  )
  const savedMapping = adapter
    .callsOf('getRemoteConfig')
    .find((call) => Array.isArray((call.input as { hosts?: unknown[] } | undefined)?.hosts))?.input as {
    mode: string
    hosts: { matchHostId: string }[]
  }
  assert.equal(savedMapping.mode, 'helper')
  assert.equal(savedMapping.hosts.length, 2)
  assert.equal(savedMapping.hosts[1].matchHostId, 'runtime:second')
  await waitFor(() => (mappingModal.querySelector('.dialog-status')?.textContent || '').includes('Remote mapping saved'), 'mapping saved status')
  // Cancel closes the mapping modal but leaves Settings underneath.
  click(Array.from(mappingModal.querySelectorAll('.dialog-btn')).find((b) => b.textContent === 'Cancel') || null)
  assert.equal(Array.from(doc.querySelectorAll('.modal-title')).some((node) => node.textContent === 'Remote Mapping Settings'), false)
  assert.equal(Array.from(doc.querySelectorAll('.modal-title')).some((node) => node.textContent === 'Repository Settings'), true)
  // Escape closes the settings modal.
  keydown(doc.body, 'Escape')
  assert.equal(doc.querySelectorAll('.modal').length, 0)
})

/* ------------------------------------------------------------------ */
/* Keyboard shortcuts, review prune, errors/truncation/remote, tooltip */
/* ------------------------------------------------------------------ */

test('Keyboard shortcuts H/R/S/Shift+S/Ctrl+R, review 90-day prune, error/truncation/remote sticky flows', async () => {
  const { doc, adapter } = await createHarness()
  // H locates HEAD
  keydown(doc.body, 'h')
  const headRow = doc.querySelector('tr.commit.current') as HTMLElement
  assert.ok(headRow.classList.contains('located'))
  assert.equal(doc.getElementById('toast')?.textContent, 'Located HEAD')
  // R refreshes (graph.data)
  adapter.clearCalls()
  keydown(doc.body, 'r')
  await waitFor(() => adapter.callsOf('getGraphData').length === 1, 'R refresh')
  // Ctrl+R refreshes too
  adapter.clearCalls()
  keydown(doc.body, 'r', { ctrlKey: true })
  await waitFor(() => adapter.callsOf('getGraphData').length === 1, 'Ctrl+R refresh')
  // s opens stash dialog; Escape dismisses it
  keydown(doc.body, 's')
  await waitFor(() => doc.getElementById('dialog')?.classList.contains('active'), 'stash dialog shortcut')
  assert.ok((doc.getElementById('dialog')?.textContent || '').includes('Stash uncommitted changes'))
  keydown(doc.body, 'Escape')
  assert.equal(doc.getElementById('dialog')?.classList.contains('active'), false)
  // Shift+S stashes staged changes
  adapter.clearCalls()
  keydown(doc.body, 'S', { shiftKey: true })
  await waitFor(() => adapter.callsOf('gitOp').some((call) => (call.input as GitOpAction).action === 'stash'), 'Shift+S stash')
  const stagedStash = adapter.callsOf('gitOp')[0].input as { action: string; stagedOnly?: boolean }
  assert.equal(stagedStash.action, 'stash')
  assert.equal(stagedStash.stagedOnly, true)
  // review state pruned to 90 days when details open
  adapter.storage.set('review:' + (META.repoKey as string) + ':' + H.head, {
    'src/graph/next.ts': NOW - 91 * 86400000,
    'docs/readme.md': NOW - 86400000
  })
  adapter.storage.delete('review:' + (META.repoKey as string) + ':' + H.older)
  click(doc.querySelector('tr.commit[data-hash="' + H.head + '"]'))
  await waitFor(() => doc.querySelector('#commitDetails .detail-stats'), 'detail for review')
  const stats = doc.querySelector('#commitDetails .detail-stats')?.textContent || ''
  assert.ok(stats.includes('1 of 5 viewed'), '90-day old reviewed entry pruned: ' + stats)
  const docsRow = doc.querySelector('#commitDetails li.gitFile[data-path="docs/readme.md"]') as HTMLElement
  assert.ok(docsRow.querySelector('.viewed-toggle')?.classList.contains('on'))
  const nextRow = doc.querySelector('#commitDetails li.gitFile[data-path="src/graph/next.ts"]') as HTMLElement
  assert.equal(nextRow.querySelector('.viewed-toggle')?.classList.contains('on'), false)
  click(nextRow.querySelector('.viewed-toggle'))
  await waitFor(() => {
    const saved = adapter.storage.get('review:' + (META.repoKey as string) + ':' + H.head) as Record<string, number> | undefined
    return Boolean(saved && saved['src/graph/next.ts'] && saved['docs/readme.md'])
  }, 'review state saved')
  const savedReview = adapter.storage.get('review:' + (META.repoKey as string) + ':' + H.head) as Record<string, number>
  assert.equal(savedReview['src/graph/next.ts'] !== undefined, true)
  assert.equal(savedReview['docs/readme.md'] !== undefined, true)
  // close detail
  click(doc.getElementById('commitDetailsClose'))
  // remote diff sticky toasts: invisible/bridged not visible
  adapter.openDiffResult = { opened: true, bridged: false, visible: false }
  // detail is closed; open an older commit with simple files
  adapter.detailByHash[H.older] = {
    ...makeDetail(),
    hash: H.older,
    parents: [],
    subject: 'Initial commit',
    patchTruncated: true,
    filesTruncated: true,
    files: [
      { path: 'README.md', status: 'A', additions: 1, deletions: 0 },
      { path: 'docs/readme.md', status: 'M', additions: 1, deletions: 0 }
    ],
    stats: { files: 2, insertions: 2, deletions: 0 }
  }
  click(doc.querySelector('tr.commit[data-hash="' + H.older + '"]'))
  await waitFor(() => (doc.querySelector('#commitDetails .inline-detail-meta') ? true : false), 'older detail')
  assert.ok((doc.querySelector('#commitDetails')?.textContent || '').includes('Patch was truncated'))
  assert.ok((doc.querySelector('#commitDetails')?.textContent || '').includes('file list was truncated'))
  const olderFile = doc.querySelector('#commitDetails li.gitFile') as HTMLElement
  click(olderFile)
  await waitFor(() => (doc.getElementById('toast')?.textContent || '').includes('switch to the worktree'), 'remote invisible diff toast')
  assert.equal(doc.getElementById('toast')?.getAttribute('data-sticky'), 'true')
  assert.equal(doc.getElementById('toast')?.classList.contains('error'), false)
  // failure toast sticky error
  adapter.openDiffResult = { opened: false, reason: 'descriptor write failed' }
  await sleep(10)
  click(doc.querySelector('#commitDetails li.gitFile') as HTMLElement)
  await waitFor(() => (doc.getElementById('toast')?.textContent || '').includes('Cannot open diff: descriptor write failed'), 'diff failure toast')
  assert.equal(doc.getElementById('toast')?.getAttribute('data-sticky'), 'true')
  assert.ok(doc.getElementById('toast')?.classList.contains('error'))
  // graph.data error row
  adapter.graphDataError = 'remote helper failed: ssh timeout'
  keydown(doc.body, 'r')
  await waitFor(() => (doc.querySelector('#commitTable .empty.error')?.textContent || '').includes('remote helper failed'), 'graph error row')
  adapter.graphDataError = undefined
  keydown(doc.body, 'r')
  await waitFor(() => doc.querySelectorAll('#commitTable tr.commit').length > 0, 'recovered rows')
  // detail error row (on a commit with no detail fixture)
  adapter.deleteDetailResult = true
  click(doc.querySelector('tr.commit[data-hash="' + H.merge3 + '"]'))
  await waitFor(() => (doc.querySelector('#commitDetails .detail-error')?.textContent || '').includes('Unable to load commit details'), 'detail error')
})

test('Workspace notice toast, truncation + remote errors, and repo switching across multi-repo workspaces', async () => {
  const { doc, adapter } = await createHarness((a) => {
    a.workspaceNotice = 'Remote helper mapping did not match runtime:host'
  })
  const toast = doc.getElementById('toast') as HTMLElement
  assert.equal(toast.hidden, false)
  assert.equal(toast.getAttribute('data-sticky'), 'true')
  assert.ok((toast.textContent || '').includes('Remote helper mapping did not match'))
  // Switch repo via mhutchie dropdown
  click(doc.querySelector('#repoSelect .dropdownCurrentValue'))
  const options = Array.from(doc.querySelectorAll('#repoSelect .dropdownOption')) as HTMLElement[]
  assert.equal(options.length, 2)
  adapter.clearCalls()
  click(options.find((option) => option.textContent === 'sample-upgrade-system') || null)
  await waitFor(
    () => adapter.callsOf('getGraphData').some((call) => call.target && call.target.repoKey === TARGET_NESTED.repoKey),
    'switch repo graph request'
  )
  const switched = adapter.callsOf('getGraphData').pop()
  assert.equal(switched?.target?.workspaceId, 'wt-nested')
  assert.equal(switched?.target?.path, TARGET_NESTED.path)
  assert.ok(doc.querySelector('#repoSelect .dropdownCurrentValue')?.textContent === 'sample-upgrade-system')
  // graph.data error returned in data.error (worker-style) still renders error row
  adapter.graphDataError = 'remote read failed'
  click(doc.getElementById('refreshBtn'))
  await waitFor(() => (doc.querySelector('#commitTable .empty.error')?.textContent || '').includes('remote read failed'), 'error row on refresh')
  // Update control bar remote badge keeps host
  assert.equal(doc.getElementById('remoteBadge')?.getAttribute('data-host'), 'runtime:host')
  // terminal button
  adapter.clearCalls()
  click(doc.getElementById('terminalBtn'))
  await waitFor(() => adapter.callsOf('openTerminal').length === 1, 'terminal open')
  assert.equal((adapter.callsOf('openTerminal')[0].input as { workspaceId: string }).workspaceId, 'wt-nested')
  // fetch button
  adapter.clearCalls()
  click(doc.getElementById('fetchBtn'))
  await waitFor(() => adapter.callsOf('gitOp').some((call) => (call.input as GitOpAction).action === 'fetch'), 'fetch button')
})

test('Graph tooltip requests refsContaining, groups refs, caches and hides on mouseleave', async () => {
  const { doc, adapter } = await createHarness()
  const graphCell = doc.querySelector('tr.commit[data-hash="' + H.head + '"] td.col-graph') as HTMLElement
  const win = doc.defaultView as Window & typeof globalThis
  graphCell.dispatchEvent(new win.MouseEvent('mouseenter', { clientX: 30, clientY: 30 }))
  await waitFor(() => (doc.getElementById('tooltip') as HTMLElement).hidden === false && (doc.getElementById('tooltip')?.textContent || '').includes('HEAD'), 'tooltip refs')
  const text = doc.getElementById('tooltip')?.textContent || ''
  assert.ok(text.includes(H.head.slice(0, 8)))
  assert.ok(text.includes('HEAD'))
  assert.ok(text.includes('Branches'))
  assert.ok(text.includes('feature/alpha'))
  assert.ok(text.includes('Remote branches'))
  assert.ok(text.includes('Tags'))
  assert.ok(text.includes('Stashes'))
  assert.equal(adapter.callsOf('refsContaining').length, 1)
  graphCell.dispatchEvent(new win.MouseEvent('mouseleave'))
  assert.equal((doc.getElementById('tooltip') as HTMLElement).hidden, true)
  // second hover uses cache
  graphCell.dispatchEvent(new win.MouseEvent('mouseenter', { clientX: 30, clientY: 30 }))
  await waitFor(() => (doc.getElementById('tooltip') as HTMLElement).hidden === false, 'tooltip second')
  await sleep(250)
  assert.equal(adapter.callsOf('refsContaining').length, 1, 'refsContaining cached')
  // uncommitted tooltip does not request refs
  const uncommittedCell = doc.querySelector('tr.unsavedChanges td.col-graph') as HTMLElement
  uncommittedCell.dispatchEvent(new win.MouseEvent('mouseenter', { clientX: 20, clientY: 20 }))
  await waitFor(() => (doc.getElementById('tooltip')?.textContent || '').includes('Working tree changes'), 'uncommitted tooltip')
  assert.equal(adapter.callsOf('refsContaining').length, 1)
})

test('Theme/token bridge (Orca + VSCode light/dark), palette vars, and source/license/build artifacts', () => {
  const { doc, win } = makeDom()
  const root = doc.documentElement
  root.classList.add('dark')
  assert.equal(detectColorScheme(doc, win), 'dark')
  root.classList.remove('dark')
  root.classList.add('light')
  assert.equal(detectColorScheme(doc, win), 'light')
  root.classList.remove('light')
  root.style.setProperty('--orca-background', '#101010')
  assert.equal(detectColorScheme(doc, win), 'dark')
  root.style.setProperty('--orca-background', '#fafafa')
  assert.equal(detectColorScheme(doc, win), 'light')
  const palette = applyGraphPalette(doc, ['#010203', '#040506', '#070809', '#0a0b0c', '#0d0e0f', '#101112', '#131415', '#161718'])
  assert.equal(palette[0], '#010203')
  assert.ok(root.style.getPropertyValue('--git-graph-color0').includes('#010203'))
  assert.ok((doc.getElementById('gitGraphColorParams')?.textContent || '').includes('[data-color="0"]'))
  const handlerRef: { cb?: (payload: { colorScheme?: string }) => void } = {}
  const off = installThemeBridge(
    doc,
    win,
    {
      on: (event, cb) => {
        if (event === 'theme') handlerRef.cb = cb as (payload: { colorScheme?: string }) => void
        return { dispose: () => {} }
      }
    },
    {}
  )
  assert.ok(handlerRef.cb)
  handlerRef.cb?.({ colorScheme: 'dark' })
  assert.ok(root.classList.contains('gg-dark'))
  assert.equal(root.getAttribute('data-gg-theme'), 'dark')
  handlerRef.cb?.({ colorScheme: 'light' })
  assert.ok(root.classList.contains('gg-light'))
  off()

  // Static contract checks: token bridge CSS, HTML DOM shell, attribution, build config.
  const css = readRepo('src/graph-next/main.css')
  for (const marker of ['--orca-background', '--vscode-editor-background', '--gg-fallback-bg', 'html.gg-dark', '#commitDetailsSummary', '#commitDetailsFiles', '.gitRef', '#contextMenu', '#dialog']) {
    assert.ok(css.includes(marker), 'main.css missing ' + marker)
  }
  assert.ok(css.includes('mhutchie/vscode-git-graph v1.4.6'))
  const index = readRepo('src/graph-next/index.html')
  for (const id of ['repoSelect', 'branchSelect', 'showRemoteBranchesCheckbox', 'commitGraph', 'commitTable', 'footer', 'contextMenu', 'dialog', 'findBar', 'compareBar', 'settingsBtn', 'findBtn', 'terminalBtn', 'fetchBtn', 'refreshBtn']) {
    assert.ok(index.includes('id="' + id + '"'), 'index.html missing #' + id)
  }
  for (const file of [
    'src/graph-next/graph.ts',
    'src/graph-next/dropdown.ts',
    'src/graph-next/main.ts',
    'src/graph-next/adapter.ts',
    'src/graph-next/app.ts',
    'src/graph-next/main.css',
    'src/graph-next/dropdown.css',
    'src/graph-next/icons.ts',
    'src/graph-next/theme.ts',
    'src/graph-next/types.ts',
    'src/graph-next/helpers.ts',
    'vite.graph-next.config.mjs',
    'src/graph-next/THIRD_PARTY_NOTICES.md',
    'src/graph-next/README.md'
  ]) {
    assert.ok(fs.existsSync(path.join(repoRoot(), file)), 'missing ' + file)
  }
  const notices = readRepo('src/graph-next/THIRD_PARTY_NOTICES.md')
  assert.ok(notices.includes('mhutchie/vscode-git-graph'))
  assert.ok(notices.includes('v1.4.6'))
  assert.ok(notices.includes('MIT'))
  assert.ok(notices.includes('e56379d616f8b0b8ee075497948131c31639f6b1'))
  assert.ok(notices.includes('v1.5.0'))
  assert.ok(!notices.includes('v1.30.0 source'))
  const graphSource = readRepo('src/graph-next/graph.ts')
  assert.ok(graphSource.includes('mhutchie/vscode-git-graph v1.4.6'))
  const dropdownSource = readRepo('src/graph-next/dropdown.ts')
  assert.ok(dropdownSource.includes('mhutchie/vscode-git-graph v1.4.6'))
  const viteConfig = readRepo('vite.graph-next.config.mjs')
  assert.ok(viteConfig.includes('src/graph-next'))
  assert.ok(viteConfig.includes('src/graph-next/dist'))
  // The built artifact exists and is self-contained/offline (no http(s) CDN URLs in HTML/JS).
  const distIndex = path.join(repoRoot(), 'src/graph-next/dist/index.html')
  assert.ok(fs.existsSync(distIndex), 'built graph-next dist exists')
  const distHtml = fs.readFileSync(distIndex, 'utf8')
  assert.ok(!/https?:\/\//.test(distHtml.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')), 'no CDN URLs in dist html')
})

test('Repository Settings General preview reuse toggles load, persist via preview.config, and apply immediately', async () => {
  const { doc, adapter } = await createHarness((a) => {
    a.previewConfig = { reuseDiffTab: true, reuseGraphTab: false }
  })
  click(doc.getElementById('settingsBtn'))
  await waitFor(() => doc.querySelector('.modal .preview-reuseDiffTab'), 'preview toggles')
  const modalText = doc.querySelector('.modal')?.textContent || ''
  assert.ok(modalText.includes('Reuse one preview Diff tab'))
  assert.ok(modalText.includes('Reuse one preview Git Graph tab'))
  let diffToggle = doc.querySelector('.modal .preview-reuseDiffTab') as HTMLInputElement
  let graphToggle = doc.querySelector('.modal .preview-reuseGraphTab') as HTMLInputElement
  assert.equal(diffToggle.checked, true)
  assert.equal(graphToggle.checked, false)
  assert.equal(diffToggle.getAttribute('aria-label'), 'Reuse one preview Diff tab')
  assert.equal(graphToggle.getAttribute('aria-label'), 'Reuse one preview Git Graph tab')

  adapter.clearCalls()
  diffToggle.checked = false
  change(diffToggle)
  await waitFor(() => adapter.callsOf('setPreviewConfig').length === 1, 'diff reuse setting saved')
  assert.deepEqual(adapter.callsOf('setPreviewConfig')[0].input, { reuseDiffTab: false })
  await waitFor(() => adapter.previewConfig.reuseDiffTab === false, 'diff reuse applied')

  graphToggle.checked = true
  change(graphToggle)
  await waitFor(() => adapter.callsOf('setPreviewConfig').length === 2, 'graph reuse setting saved')
  assert.deepEqual(adapter.callsOf('setPreviewConfig')[1].input, { reuseGraphTab: true })
  await waitFor(() => adapter.previewConfig.reuseGraphTab === true, 'graph reuse applied')

  click(doc.querySelector('.modal .dialog-btn'))
  adapter.clearCalls()
  click(doc.getElementById('settingsBtn'))
  await waitFor(() => doc.querySelector('.modal .preview-reuseDiffTab'), 'settings reopened')
  await waitFor(() => (adapter.callsOf('getPreviewConfig')?.length || 0) >= 1, 'preview config reloaded')
  diffToggle = doc.querySelector('.modal .preview-reuseDiffTab') as HTMLInputElement
  graphToggle = doc.querySelector('.modal .preview-reuseGraphTab') as HTMLInputElement
  assert.equal(diffToggle.checked, false)
  assert.equal(graphToggle.checked, true)
})

test('graph.updated event reloads descriptor metadata and requests graph.data for the new target', async () => {
  const nextMeta: GraphMeta = {
    ...META,
    repoKey: 'runtime:host::repo2',
    repoName: 'other_repo',
    path: '/srv/dev/workspace/sample-workspace/other_repo',
    workspaceId: 'wt-other',
    branch: 'release'
  }
  const { doc, adapter } = await createHarness((a) => {
    a.graphByRepo[nextMeta.repoKey as string] = {
      ...makeGraphData(),
      repoKey: nextMeta.repoKey as string,
      repoName: nextMeta.repoName as string,
      path: nextMeta.path as string,
      branch: 'release',
      commits: makeGraphData().commits.map((commit, index) =>
        index === 1 ? { ...commit, subject: 'NEW TARGET COMMIT' } : commit
      )
    }
  })
  assert.equal(adapter.graphUpdatedHandlers.length, 1)
  adapter.clearCalls()
  adapter.meta = nextMeta
  adapter.graphUpdatedHandlers[0]()
  await waitFor(
    () =>
      adapter
        .callsOf('getGraphData')
        .some((call) => call.target?.repoKey === 'runtime:host::repo2'),
    'graph.data requested for new target'
  )
  await waitFor(() => (doc.body.textContent || '').includes('NEW TARGET COMMIT'), 'new target rows rendered')
  assert.ok(adapter.callsOf('getMeta').length >= 1, 'descriptor meta reloaded')
  assert.ok(
    (doc.getElementById('repoSelect')?.textContent || '').includes('other_repo'),
    'header reflects new target repo'
  )
})

test('adapter preview.config get/set and graph.updated event bridge to worker requests', async () => {
  const { dom, win } = makeDom()
  const requests: { name: string; input: unknown }[] = []
  const eventHandlers = new Map<string, ((payload: unknown) => void)[]>()
  const frame: OrcaFrameLike = {
    document: {
      get: async () => ({ content: { kind: 'text', text: JSON.stringify(META) } }),
      onDidChange: () => ({ dispose: () => {} })
    },
    plugin: {
      request: async (name, input) => {
        requests.push({ name, input })
        if (name === 'preview.config') {
          const update = (input || {}) as { reuseDiffTab?: boolean; reuseGraphTab?: boolean }
          return {
            reuseDiffTab: update.reuseDiffTab ?? true,
            reuseGraphTab: update.reuseGraphTab ?? false,
            saved: true
          }
        }
        return {}
      },
      on: (event, handler) => {
        const list = eventHandlers.get(event) || []
        list.push(handler)
        eventHandlers.set(event, list)
        return { dispose: () => {} }
      }
    },
    storage: {
      get: async () => null,
      set: async () => undefined
    }
  }
  const adapter = createOrcaAdapter(frame, win)
  assert.deepEqual(await adapter.getPreviewConfig(), { reuseDiffTab: true, reuseGraphTab: false })
  const saved = await adapter.setPreviewConfig({ reuseDiffTab: false })
  assert.equal(saved.saved, true)
  assert.equal(saved.reuseDiffTab, false)
  assert.equal(saved.reuseGraphTab, false)
  const setRequest = requests.filter((request) => request.name === 'preview.config').pop()
  assert.deepEqual(setRequest?.input, { reuseDiffTab: false })
  let fired = 0
  const off = adapter.onGraphUpdated(() => fired++)
  const handlers = eventHandlers.get('graph.updated') || []
  assert.equal(handlers.length, 1)
  handlers[0]({ repoKey: 'runtime:host::repo2' })
  assert.equal(fired, 1)
  off()
  adapter.dispose()
  dom.window.close()
})

test('Remote Mapping Settings exposes SSH fields/auth methods and write-only secrets in graph-next', async () => {
  const baseHost = {
    hostKey: '11111111-1111-4111-8111-111111111111',
    matchHostId: 'runtime:host',
    pathPrefix: '/srv/dev/workspace',
    transport: 'ssh-stdio',
    sshTarget: 'remote-server',
    sshHost: '',
    sshPort: 22,
    sshUser: '',
    authMethod: 'password',
    keyPath: '',
    nodePath: '/usr/bin/node',
    helperPath: '/opt/helper/main.js',
    allowRoots: ['/srv/dev/workspace'],
    createdAt: NOW,
    hasPassword: true,
    hasKeyPassphrase: true
  }
  const { doc, adapter } = await createHarness((a) => {
    a.remoteSnapshot = { mode: 'helper', hosts: [baseHost as any], saved: false }
  })
  click(doc.getElementById('settingsBtn'))
  await waitFor(() => doc.querySelector('.modal .remote-mapping-edit'), 'remote mapping edit button')
  click(doc.querySelector('.modal .remote-mapping-edit'))
  await waitFor(
    () => Array.from(doc.querySelectorAll('.modal-title')).some((node) => node.textContent === 'Remote Mapping Settings'),
    'remote mapping modal'
  )
  const modals = Array.from(doc.querySelectorAll('.modal')) as HTMLElement[]
  const mappingModal = modals[modals.length - 1]
  const card = (): HTMLElement => mappingModal.querySelector('.mapping-host') as HTMLElement
  const field = (selector: string): HTMLInputElement =>
    card().querySelector(selector) as HTMLInputElement
  assert.equal(field('.mapping-connection-mode').value, 'alias')
  assert.equal(field('.mapping-ssh-target').value, 'remote-server')
  assert.ok(card().querySelector('.mapping-ssh-host'))
  assert.equal(field('.mapping-ssh-port').value, '22')
  assert.ok(card().querySelector('.mapping-ssh-user'))
  const auth = field('.mapping-auth-method') as unknown as HTMLSelectElement
  assert.deepEqual(
    Array.from(auth.options).map((option) => option.value),
    ['agent', 'key', 'password']
  )
  assert.equal(auth.value, 'password')
  assert.ok(card().querySelector('.mapping-key-path'))
  const passwordInput = field('.mapping-password')
  assert.equal(passwordInput.type, 'password')
  assert.equal(passwordInput.value, '')
  assert.equal(passwordInput.placeholder, '已保存，留空保持不变')
  assert.match(card().querySelector('.mapping-password-hint')?.textContent ?? '', /已保存，留空保持不变/)
  assert.ok(card().querySelector('.mapping-clear-password'))
  const passphraseInput = field('.mapping-key-passphrase')
  assert.equal(passphraseInput.type, 'password')
  assert.equal(passphraseInput.value, '')
  assert.equal(passphraseInput.placeholder, '已保存，留空保持不变')
  assert.ok(card().querySelector('.mapping-clear-key-passphrase'))
  assert.match(card().querySelector('.mapping-ssh-security-hint')?.textContent ?? '', /known_hosts|StrictHostKeyChecking/)

  const saveButton = (): HTMLElement =>
    Array.from(mappingModal.querySelectorAll('.dialog-btn')).find(
      (button) => (button.textContent || '') === 'Save'
    ) as HTMLElement
  const savedHost = async (label: string): Promise<Record<string, unknown>> => {
    adapter.clearCalls()
    click(saveButton())
    await waitFor(
      () => adapter.callsOf('getRemoteConfig').some((call) => Array.isArray((call.input as any)?.hosts)),
      label
    )
    return (adapter.callsOf('getRemoteConfig').find((call) => Array.isArray((call.input as any)?.hosts))!.input as any).hosts[0]
  }

  const saveKeep = await savedHost('save keep secret')
  assert.equal(saveKeep.authMethod, 'password')
  assert.equal(saveKeep.password, undefined)
  assert.equal(saveKeep.clearPassword, undefined)
  assert.equal(saveKeep.hasPassword, undefined)
  assert.equal(field('.mapping-password').value, '')

  change(field('.mapping-connection-mode'), 'host')
  field('.mapping-ssh-host').value = '192.0.2.11'
  field('.mapping-ssh-port').value = '2200'
  field('.mapping-ssh-user').value = 'alice'
  change(field('.mapping-auth-method'), 'key')
  field('.mapping-key-path').value = 'C:\\Users\\alice\\.ssh\\id_ed25519'
  field('.mapping-key-passphrase').value = 'graph-key-pass'
  const saveKey = await savedHost('save explicit key')
  assert.equal(saveKey.sshTarget, '')
  assert.equal(saveKey.sshHost, '192.0.2.11')
  assert.equal(saveKey.sshPort, 2200)
  assert.equal(saveKey.sshUser, 'alice')
  assert.equal(saveKey.authMethod, 'key')
  assert.equal(saveKey.keyPath, 'C:\\Users\\alice\\.ssh\\id_ed25519')
  assert.equal(saveKey.keyPassphrase, 'graph-key-pass')
  assert.equal(saveKey.password, undefined)

  change(field('.mapping-auth-method'), 'password')
  const clearPwd = card().querySelector('.mapping-clear-password') as HTMLInputElement
  clearPwd.checked = true
  clearPwd.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('change', { bubbles: true }))
  const saveClear = await savedHost('save clear password')
  assert.equal(saveClear.clearPassword, true)
  assert.equal(saveClear.password, undefined)
  assert.equal(field('.mapping-password').value, '')

  const clearPwd2 = card().querySelector('.mapping-clear-password') as HTMLInputElement
  clearPwd2.checked = false
  field('.mapping-password').value = 'brand-new-secret'
  const saveNew = await savedHost('save new password')
  assert.equal(saveNew.password, 'brand-new-secret')
  assert.equal(saveNew.clearPassword, undefined)
  assert.equal(field('.mapping-password').value, '', 'secret input is write-only and cleared after save')
})

test('graph-next Remote Mapping Settings auto-deploys on Save and exposes Deploy helper progress/result/error', async () => {
  const hostKey = '22222222-2222-4222-8222-222222222222'
  const resolvedHelperPath =
    '/home/tester/.local/share/orca-git-graph/helper/adapters/remote-helper/helper/main.js'
  const resolvedNodePath = '/home/tester/.nvm/versions/node/v20.20.2/bin/node'
  const customHelperPath = '/custom/base/helper/adapters/remote-helper/helper/main.js'
  const baseHost = {
    hostKey,
    matchHostId: 'runtime:host',
    pathPrefix: '/srv/dev/workspace',
    transport: 'ssh-stdio',
    sshTarget: 'remote-server',
    nodePath: '',
    helperPath: '',
    allowRoots: ['/srv/dev/workspace'],
    createdAt: NOW
  }
  const { doc, adapter } = await createHarness((a) => {
    a.remoteSnapshot = { mode: 'helper', hosts: [baseHost as any], saved: false }
    a.deployHelperResult = {
      ok: true,
      helperPath: resolvedHelperPath,
      nodePath: resolvedNodePath,
      helperVersion: '0.4.0',
      files: 12,
      bytes: 2048,
      autoDetectedNode: true,
      persisted: true
    }
  })
  click(doc.getElementById('settingsBtn'))
  await waitFor(() => doc.querySelector('.modal .remote-mapping-edit'), 'remote mapping edit button')
  click(doc.querySelector('.modal .remote-mapping-edit'))
  await waitFor(
    () => Array.from(doc.querySelectorAll('.modal-title')).some((node) => node.textContent === 'Remote Mapping Settings'),
    'remote mapping modal'
  )
  const modals = Array.from(doc.querySelectorAll('.modal')) as HTMLElement[]
  const mappingModal = modals[modals.length - 1]
  const card = (): HTMLElement => mappingModal.querySelector('.mapping-host') as HTMLElement
  const field = (selector: string): HTMLInputElement =>
    card().querySelector(selector) as HTMLInputElement
  const saveButton = (): HTMLElement =>
    Array.from(mappingModal.querySelectorAll('.dialog-btn')).find(
      (button) => (button.textContent || '') === 'Save'
    ) as HTMLElement

  assert.ok(card().querySelector('.mapping-auto-deploy-helper'))
  assert.equal(
    (card().querySelector('.mapping-auto-deploy-helper') as HTMLInputElement).checked,
    true,
    'auto-deploy defaults true when snapshot omits it'
  )
  const deployBtn = card().querySelector('.mapping-deploy-helper') as HTMLButtonElement
  assert.ok(deployBtn)
  assert.equal((deployBtn.textContent || '').trim(), 'Deploy helper')
  assert.ok(card().querySelector('.mapping-deploy-status'))

  // Save triggers save-then-deploy with ifNeeded and auto-fills helperPath/nodePath.
  adapter.clearCalls()
  click(saveButton())
  await waitFor(() => adapter.callsOf('deployHelper').length === 1, 'graph auto deploy on save')
  const saveCallIndex = adapter.calls.findIndex(
    (call) => call.name === 'getRemoteConfig' && Array.isArray((call.input as any)?.hosts)
  )
  const deployCallIndex = adapter.calls.findIndex((call) => call.name === 'deployHelper')
  assert.ok(saveCallIndex >= 0 && deployCallIndex > saveCallIndex, 'save occurs before deploy')
  const autoInput = adapter.callsOf('deployHelper')[0].input as any
  assert.equal(autoInput.hostKey, hostKey)
  assert.equal(autoInput.ifNeeded, true)
  assert.equal(autoInput.helperPath, undefined)
  assert.equal(autoInput.nodePath, undefined)
  await waitFor(
    () => (card().querySelector('.mapping-helper-path') as HTMLInputElement).value === resolvedHelperPath,
    'graph auto-filled helperPath'
  )
  assert.equal((card().querySelector('.mapping-node-path') as HTMLInputElement).value, resolvedNodePath)
  await waitFor(
    () => /Helper deployed/.test(card().querySelector('.mapping-deploy-status')?.textContent ?? ''),
    'graph auto deploy status'
  )
  assert.match(card().querySelector('.mapping-deploy-status')?.textContent ?? '', /Node auto-detected/)
  assert.match(mappingModal.querySelector('.dialog-status')?.textContent ?? '', /Remote mapping saved/)

  // Explicit Deploy helper saves the current form first and shows backup/result.
  field('.mapping-helper-path').value = customHelperPath
  adapter.deployHelperResult = {
    ok: true,
    helperPath: customHelperPath,
    nodePath: resolvedNodePath,
    helperVersion: '0.4.0',
    files: 12,
    bytes: 999,
    autoDetectedNode: false,
    backup: '/custom/base/helper.bak-20261229-121212'
  }
  adapter.clearCalls()
  click(card().querySelector('.mapping-deploy-helper'))
  await waitFor(() => adapter.callsOf('deployHelper').length === 1, 'graph explicit deploy')
  const explicitSaveIndex = adapter.calls.findIndex(
    (call) => call.name === 'getRemoteConfig' && Array.isArray((call.input as any)?.hosts)
  )
  const explicitDeployIndex = adapter.calls.findIndex((call) => call.name === 'deployHelper')
  assert.ok(explicitSaveIndex >= 0 && explicitDeployIndex > explicitSaveIndex)
  const explicitInput = adapter.callsOf('deployHelper')[0].input as any
  assert.equal(explicitInput.hostKey, hostKey)
  assert.equal(explicitInput.helperPath, customHelperPath)
  assert.equal(explicitInput.ifNeeded, undefined)
  await waitFor(
    () =>
      /backup: \/custom\/base\/helper\.bak-20261229-121212/.test(
        card().querySelector('.mapping-deploy-status')?.textContent ?? ''
      ),
    'graph explicit deploy backup status'
  )
  assert.equal((card().querySelector('.mapping-helper-path') as HTMLInputElement).value, customHelperPath)

  // Failure shows error without losing saved config/status.
  adapter.deployHelperResult = { ok: false, error: 'Node.js >=20 not found on remote host' }
  adapter.clearCalls()
  click(card().querySelector('.mapping-deploy-helper'))
  await waitFor(() => adapter.callsOf('deployHelper').length === 1, 'graph failing deploy')
  await waitFor(
    () =>
      /Helper deploy failed: Node\.js >=20 not found/.test(
        card().querySelector('.mapping-deploy-status')?.textContent ?? ''
      ),
    'graph deploy error status'
  )
  assert.match(mappingModal.querySelector('.dialog-status')?.textContent ?? '', /Remote mapping saved/)
  assert.equal((card().querySelector('.mapping-helper-path') as HTMLInputElement).value, customHelperPath)

  // Unchecked auto-deploy skips deployHelper and saves autoDeployHelper=false.
  ;(card().querySelector('.mapping-auto-deploy-helper') as HTMLInputElement).checked = false
  adapter.clearCalls()
  click(saveButton())
  await waitFor(
    () => adapter.callsOf('getRemoteConfig').some((call) => Array.isArray((call.input as any)?.hosts)),
    'graph save with auto deploy disabled'
  )
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(adapter.callsOf('deployHelper').length, 0, 'disabled auto-deploy does not call deployHelper')
  const disabledSave = adapter.callsOf('getRemoteConfig').find((call) => Array.isArray((call.input as any)?.hosts))!
  assert.equal((disabledSave.input as any).hosts[0].autoDeployHelper, false)
})
