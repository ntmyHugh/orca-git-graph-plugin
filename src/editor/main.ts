import * as monaco from 'monaco-editor/editor/editor.api.js'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import 'monaco-editor/languages/definitions/javascript/register.js'
import 'monaco-editor/languages/definitions/typescript/register.js'
import 'monaco-editor/languages/definitions/css/register.js'
import 'monaco-editor/languages/definitions/scss/register.js'
import 'monaco-editor/languages/definitions/html/register.js'
import 'monaco-editor/languages/definitions/xml/register.js'
import 'monaco-editor/languages/definitions/markdown/register.js'
import 'monaco-editor/languages/definitions/python/register.js'
import 'monaco-editor/languages/definitions/go/register.js'
import 'monaco-editor/languages/definitions/rust/register.js'
import 'monaco-editor/languages/definitions/java/register.js'
import 'monaco-editor/languages/definitions/kotlin/register.js'
import 'monaco-editor/languages/definitions/cpp/register.js'
import 'monaco-editor/languages/definitions/csharp/register.js'
import 'monaco-editor/languages/definitions/shell/register.js'
import 'monaco-editor/languages/definitions/sql/register.js'
import 'monaco-editor/languages/definitions/yaml/register.js'
import 'monaco-editor/languages/definitions/ini/register.js'
import 'monaco-editor/languages/definitions/dockerfile/register.js'
import './styles.css'
import { syncMonacoTheme } from './theme'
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
  type DiffContext,
  withTimeout
} from './state'

;(globalThis as typeof globalThis & { MonacoEnvironment?: unknown }).MonacoEnvironment = {
  getWorker: () => new EditorWorker()
}

// JSON uses a small Monarch tokenizer instead of Monaco's JSON language service, avoiding
// a second language-service worker and its large bundle in this read-only diff editor.
monaco.languages.register({ id: 'json', extensions: ['.json', '.jsonc'] })
monaco.languages.setLanguageConfiguration('json', {
  comments: { lineComment: '//', blockComment: ['/*', '*/'] },
  brackets: [
    ['{', '}'],
    ['[', ']']
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '"', close: '"' }
  ]
})
monaco.languages.setMonarchTokensProvider('json', {
  defaultToken: '',
  tokenizer: {
    root: [
      [/\s+/, ''],
      [/\/\/.*$/, 'comment'],
      [/\/\*/, 'comment', '@blockComment'],
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'key'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/[{}[\]]/, '@brackets'],
      [/[,:]/, 'delimiter']
    ],
    blockComment: [
      [/[^*/]+/, 'comment'],
      [/\*\//, 'comment', '@pop'],
      [/[*/]/, 'comment']
    ]
  }
})

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (!node) throw new Error(`Missing Git Diff element #${id}`)
  return node as T
}

const fileEl = byId<HTMLSpanElement>('diff-file')
const statusEl = byId<HTMLSpanElement>('diff-status')
const scopeEl = byId<HTMLSpanElement>('diff-scope')
const statsEl = byId<HTMLSpanElement>('diff-stats')
const renameEl = byId<HTMLDivElement>('diff-rename')
const oldLabelEl = byId<HTMLSpanElement>('diff-old-label')
const newLabelEl = byId<HTMLSpanElement>('diff-new-label')
const oldPathEl = byId<HTMLSpanElement>('diff-old-path')
const newPathEl = byId<HTMLSpanElement>('diff-new-path')
const noticesEl = byId<HTMLDivElement>('diff-notices')
const stateEl = byId<HTMLDivElement>('diff-state')
const stateTitleEl = byId<HTMLDivElement>('diff-state-title')
const stateDetailEl = byId<HTMLDivElement>('diff-state-detail')
const monacoContainer = byId<HTMLDivElement>('monaco-container')
const rawEl = byId<HTMLElement>('raw-patch')
const inlineBtn = byId<HTMLButtonElement>('mode-inline')
const splitBtn = byId<HTMLButtonElement>('mode-split')
const foldBtn = byId<HTMLButtonElement>('fold-toggle')
const ignoreSpaceBtn = byId<HTMLButtonElement>('ignore-space-toggle')
const rawToggleBtn = byId<HTMLButtonElement>('raw-toggle')
const prevChangeBtn = byId<HTMLButtonElement>('prev-change')
const nextChangeBtn = byId<HTMLButtonElement>('next-change')
const changeCounterEl = byId<HTMLSpanElement>('change-counter')
const refreshBtn = byId<HTMLButtonElement>('refresh-btn')
const stateRetryBtn = byId<HTMLButtonElement>('state-retry')
const documentApi = orca.document

let meta: GitDiffDescriptor | null = null
let data: GitDiffData | null = null
let metaVersion = 0
let refreshing: Promise<void> | null = null
let refreshQueued = false
let mode: 'inline' | 'split' = 'inline'
let foldUnchanged = false
let ignoreWhitespace = false
let rawOpen = false
let currentChangePos = 0
let changeCount = 0
let diffEditor: monaco.editor.IStandaloneDiffEditor | null = null
let originalModel: monaco.editor.ITextModel | null = null
let modifiedModel: monaco.editor.ITextModel | null = null
let resizeObserver: ResizeObserver | null = null
let themeCleanup: (() => void) | null = null

function el(tag: string, cls?: string, text?: string): HTMLElement {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function toStringError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function clearNotices(): void {
  noticesEl.textContent = ''
}

function showNotices(items: { kind: string; text: string }[]): void {
  clearNotices()
  for (const item of items) {
    const cls = [
      'notice',
      `notice-${item.kind}`,
      item.kind === 'truncation' ? 'diff-truncated' : '',
      item.kind === 'large' ? 'diff-large' : '',
      item.kind === 'error' ? 'error' : ''
    ]
      .filter(Boolean)
      .join(' ')
    noticesEl.appendChild(el('div', cls, item.text))
  }
}

function showState(title: string, detail?: string, showRetry = false): void {
  stateEl.hidden = false
  stateTitleEl.textContent = title
  stateDetailEl.textContent = detail || ''
  stateDetailEl.hidden = !detail
  stateRetryBtn.hidden = !showRetry
  monacoContainer.hidden = true
  resetNavUi()
}

function hideState(): void {
  stateEl.hidden = true
  stateRetryBtn.hidden = true
  monacoContainer.hidden = false
}

function resetNavUi(): void {
  changeCount = 0
  currentChangePos = -1
  changeCounterEl.textContent = '0 / 0'
  prevChangeBtn.disabled = true
  nextChangeBtn.disabled = true
}

function updateNavUi(): void {
  if (!changeCount) {
    currentChangePos = -1
    changeCounterEl.textContent = '0 / 0'
    prevChangeBtn.disabled = true
    nextChangeBtn.disabled = true
    return
  }
  if (currentChangePos < 0 || currentChangePos >= changeCount) currentChangePos = 0
  changeCounterEl.textContent = `${currentChangePos + 1} / ${changeCount}`
  prevChangeBtn.disabled = false
  nextChangeBtn.disabled = false
}

function clearLabels(): void {
  oldLabelEl.textContent = ''
  oldPathEl.textContent = ''
  oldPathEl.title = ''
  newLabelEl.textContent = ''
  newPathEl.textContent = ''
  newPathEl.title = ''
}

function applyLabels(context: DiffContext): void {
  oldLabelEl.textContent = context.oldLabel
  oldPathEl.textContent = context.oldPath
  oldPathEl.title = context.oldPath
  newLabelEl.textContent = context.newLabel
  newPathEl.textContent = context.newPath
  newPathEl.title = context.newPath
}

function renderHeader(): void {
  const filePath = (data && data.path) || (meta && meta.file) || 'Diff'
  fileEl.textContent = filePath
  fileEl.title = filePath
  if (data && data.status) {
    statusEl.hidden = false
    statusEl.textContent = data.status
    statusEl.className = `file-status status-${data.status}`
    statusEl.title = statusLabel(data.status)
  } else {
    statusEl.hidden = true
    statusEl.textContent = ''
    statusEl.className = 'file-status'
    statusEl.title = ''
  }
  if (!meta) {
    scopeEl.textContent = ''
    statsEl.textContent = ''
    clearLabels()
    renameEl.hidden = true
    return
  }
  if (!data) {
    scopeEl.textContent = scopePill(meta)
    statsEl.textContent = ''
    clearLabels()
    renameEl.hidden = true
    return
  }
  const context = compareContext(meta, data)
  scopeEl.textContent = context.scopePill
  applyLabels(context)
  if (data.oldPath && data.oldPath !== data.path) {
    renameEl.hidden = false
    renameEl.textContent = `${data.oldPath} → ${data.path}`
  } else {
    renameEl.hidden = true
  }
  const stats = patchStats(data.patch)
  statsEl.textContent = `+${stats.additions} −${stats.deletions} · ${context.scopeText}`
}

function resetRawPatch(): void {
  rawOpen = false
  rawEl.hidden = true
  rawEl.textContent = ''
  rawToggleBtn.setAttribute('aria-expanded', 'false')
  rawToggleBtn.textContent = 'Raw patch'
}

function closeRawPatch(): void {
  rawOpen = false
  rawEl.hidden = true
  rawEl.textContent = ''
  rawToggleBtn.setAttribute('aria-expanded', 'false')
  rawToggleBtn.textContent = 'Raw patch'
}

function renderRawPatch(): void {
  rawEl.textContent = ''
  if (!data || !data.patch) {
    rawEl.appendChild(el('div', 'empty', 'No raw patch available'))
    return
  }
  rawEl.appendChild(el('div', 'diff-raw-head', 'Raw patch (unified diff)'))
  const body = el('div', 'diff-raw-body')
  const sections = parsePatchSections(data.patch || '')
  if (!sections.length) {
    for (const line of parseDiffLines(data.patch || '')) {
      body.appendChild(el('div', `diff-line ${line.type}`, line.text))
    }
  } else {
    for (const section of sections) {
      if (section.header) body.appendChild(el('div', 'diff-file-header', section.header))
      for (const line of parseDiffLines(section.lines.join('\n'))) {
        body.appendChild(el('div', `diff-line ${line.type}`, line.text))
      }
    }
  }
  rawEl.appendChild(body)
}

function editorOptions(): monaco.editor.IStandaloneDiffEditorConstructionOptions {
  const options = {
    readOnly: true,
    originalEditable: false,
    domReadOnly: true,
    automaticLayout: false,
    renderSideBySide: mode === 'split',
    useInlineViewWhenSpaceIsLimited: false,
    renderSideBySideInlineBreakpoint: 0,
    renderOverviewRuler: false,
    renderIndicators: false,
    renderMarginRevertIcon: false,
    renderGutterMenu: false,
    enableSplitViewResizing: true,
    diffAlgorithm: 'advanced',
    ignoreTrimWhitespace: ignoreWhitespace,
    hideUnchangedRegions: foldUnchanged
      ? { enabled: true, contextLineCount: 3, minimumLineCount: 8, revealLineCount: 10 }
      : { enabled: false },
    theme: 'orca-git-diff',
    fontSize: 12.5,
    lineHeight: 19,
    fontFamily: 'var(--orca-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)',
    fontLigatures: false,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    wordWrap: 'off',
    lineNumbers: 'on',
    lineNumbersMinChars: 3,
    glyphMargin: false,
    folding: false,
    padding: { top: 4, bottom: 6 },
    renderLineHighlight: 'none',
    renderWhitespace: 'none',
    smoothScrolling: false,
    fixedOverflowWidgets: true,
    experimental: { useTrueInlineView: true },
    // Monaco's inline diff otherwise renders both original and modified line
    // number columns; the built-in Orca diff uses one source line-number column.
    hideOriginalLineNumbers: true
  }
  return options as monaco.editor.IStandaloneDiffEditorConstructionOptions
}

function layoutEditor(): void {
  if (!diffEditor || monacoContainer.hidden) return
  const width = monacoContainer.clientWidth
  const height = monacoContainer.clientHeight
  if (width > 0 && height > 0) diffEditor.layout({ width, height })
  else diffEditor.layout()
}

function ensureEditor(): void {
  if (diffEditor) return
  monacoContainer.hidden = false
  diffEditor = monaco.editor.createDiffEditor(monacoContainer, editorOptions())
  diffEditor.getOriginalEditor().updateOptions({ ariaLabel: 'Old version (read-only)' })
  diffEditor.getModifiedEditor().updateOptions({ ariaLabel: 'New version (read-only)' })
  diffEditor.onDidUpdateDiff(() => {
    syncChangeNav()
  })
  resizeObserver = new ResizeObserver(() => layoutEditor())
  resizeObserver.observe(monacoContainer)
}

function updateEditorOptions(): void {
  if (!diffEditor) return
  diffEditor.updateOptions({
    renderSideBySide: mode === 'split',
    ignoreTrimWhitespace: ignoreWhitespace,
    hideUnchangedRegions: foldUnchanged
      ? { enabled: true, contextLineCount: 3, minimumLineCount: 8, revealLineCount: 10 }
      : { enabled: false }
  })
  layoutEditor()
  requestAnimationFrame(() => {
    layoutEditor()
    syncChangeNav()
  })
}

function setSourceModels(
  oldText: string,
  newText: string,
  oldPath: string,
  newPath: string
): void {
  if (!diffEditor) return
  const oldLanguage = monacoLanguageForPath(oldPath)
  const newLanguage = monacoLanguageForPath(newPath)
  if (!originalModel) {
    originalModel = monaco.editor.createModel(oldText, oldLanguage)
  } else {
    if (originalModel.getLanguageId() !== oldLanguage) {
      monaco.editor.setModelLanguage(originalModel, oldLanguage)
    }
    if (originalModel.getValue() !== oldText) originalModel.setValue(oldText)
  }
  if (!modifiedModel) {
    modifiedModel = monaco.editor.createModel(newText, newLanguage)
  } else {
    if (modifiedModel.getLanguageId() !== newLanguage) {
      monaco.editor.setModelLanguage(modifiedModel, newLanguage)
    }
    if (modifiedModel.getValue() !== newText) modifiedModel.setValue(newText)
  }
  const current = diffEditor.getModel()
  if (!current || current.original !== originalModel || current.modified !== modifiedModel) {
    diffEditor.setModel({ original: originalModel, modified: modifiedModel })
  }
}

function syncChangeNav(): void {
  if (!diffEditor) {
    resetNavUi()
    return
  }
  const changes = diffEditor.getLineChanges() || []
  changeCount = changes.length
  if (!changeCount) {
    currentChangePos = -1
    updateNavUi()
    return
  }
  const cursorLine = diffEditor.getModifiedEditor().getPosition()?.lineNumber ?? 0
  currentChangePos = changeIndexForCursor(changes, cursorLine, currentChangePos)
  if (currentChangePos < 0 || currentChangePos >= changeCount) currentChangePos = 0
  updateNavUi()
}

function navigateChange(direction: number): void {
  if (!diffEditor || changeCount === 0) return
  diffEditor.goToDiff(direction > 0 ? 'next' : 'previous')
  syncChangeNav()
  requestAnimationFrame(() => {
    syncChangeNav()
    layoutEditor()
  })
}

function renderModeButtons(): void {
  inlineBtn.classList.toggle('active', mode === 'inline')
  splitBtn.classList.toggle('active', mode === 'split')
  foldBtn.setAttribute('aria-pressed', foldUnchanged ? 'true' : 'false')
  ignoreSpaceBtn.setAttribute('aria-pressed', ignoreWhitespace ? 'true' : 'false')
}

function setMode(next: 'inline' | 'split'): void {
  if (mode === next) return
  mode = next
  renderModeButtons()
  updateEditorOptions()
}

function render(): void {
  renderHeader()
  if (!meta) return
  if (!data) {
    clearNotices()
    rawToggleBtn.disabled = true
    closeRawPatch()
    showState('Loading diff…')
    return
  }
  showNotices(noticesFor(meta, data))
  const hasPatch = Boolean(data.patch && data.patch.length)
  rawToggleBtn.disabled = !hasPatch
  if (!hasPatch) closeRawPatch()
  else if (rawOpen) renderRawPatch()
  const kind = diffMode(data)
  if (kind === 'binary') {
    showState('Binary file — source diff is not available', binaryDetail(data.patch))
    return
  }
  if (kind === 'empty') {
    showState(noTextMessage(data))
    return
  }
  hideState()
  ensureEditor()
  const oldPath = data.oldPath || data.path || meta.file || ''
  const newPath = data.path || meta.file || ''
  setSourceModels(normalizeText(data.oldText), normalizeText(data.newText), oldPath, newPath)
  if (diffEditor) {
    diffEditor.updateOptions({
      renderSideBySide: mode === 'split',
      ignoreTrimWhitespace: ignoreWhitespace,
      hideUnchangedRegions: foldUnchanged
        ? { enabled: true, contextLineCount: 3, minimumLineCount: 8, revealLineCount: 10 }
        : { enabled: false }
    })
  }
  requestAnimationFrame(() => {
    layoutEditor()
    syncChangeNav()
  })
}

function showFatal(message: string): void {
  fileEl.textContent = 'Git Diff error'
  statusEl.hidden = true
  scopeEl.textContent = ''
  statsEl.textContent = ''
  clearLabels()
  renameEl.hidden = true
  clearNotices()
  rawToggleBtn.disabled = true
  closeRawPatch()
  showState('Git Diff error', `${message} ${DIFF_REQUEST_RETRY_HINT}`, true)
  console.error('Git Diff error: ' + message)
}

function renderRequestError(message: string): void {
  data = null
  renderHeader()
  clearNotices()
  rawToggleBtn.disabled = true
  closeRawPatch()
  showState('Git Diff error', `${message} ${DIFF_REQUEST_RETRY_HINT}`, true)
}

async function loadMeta(): Promise<void> {
  try {
    if (!documentApi) throw new Error('This Orca version does not expose the custom editor document API.')
    const doc = await withTimeout(
      documentApi.get(),
      DIFF_META_TIMEOUT_MS,
      `Timed out reading diff metadata after ${Math.round(DIFF_META_TIMEOUT_MS / 1000)}s.`
    )
    const text = doc.content && doc.content.kind === 'text' ? doc.content.text : ''
    const parsed = parseDescriptor(text)
    const previous = meta
    const changed = descriptorChanged(previous, parsed)
    meta = parsed
    if (changed) {
      metaVersion++
      data = null
      currentChangePos = 0
      resetRawPatch()
    }
  } catch (error) {
    meta = null
    metaVersion++
    data = null
    currentChangePos = 0
    resetRawPatch()
    showFatal('Cannot read diff metadata: ' + toStringError(error))
  }
}

function refresh(): Promise<void> {
  if (refreshing) {
    refreshQueued = true
    return refreshing
  }
  const run = (async () => {
    try {
      // Always reload metadata so a re-clicked/recreated descriptor (or a stale
      // tab whose file was cleaned up) is picked up instead of spinning on old state.
      await loadMeta()
      if (!meta) return
      const version = metaVersion
      const current = meta
      if (!data) render()
      try {
        const request = orca.plugin.request('sc.diff', scDiffPayload(current) as never, {
          timeoutMs: DIFF_REQUEST_TIMEOUT_MS
        }) as unknown as Promise<GitDiffData>
        const result = await withTimeout(
          request,
          DIFF_REQUEST_TIMEOUT_MS,
          `Diff request timed out after ${Math.round(DIFF_REQUEST_TIMEOUT_MS / 1000)}s.`
        )
        if (version !== metaVersion) return
        const changed = !data || diffSignature(data) !== diffSignature(result)
        data = result
        if (changed) {
          currentChangePos = 0
          if (rawOpen) resetRawPatch()
        }
        render()
      } catch (error) {
        if (version !== metaVersion) return
        renderRequestError(toStringError(error))
      }
    } catch (error) {
      showFatal(toStringError(error))
    }
  })()
  refreshing = run
  void run.then(() => {
    if (refreshing !== run) return
    refreshing = null
    if (refreshQueued) {
      refreshQueued = false
      void refresh()
    }
  })
  return run
}

inlineBtn.addEventListener('click', () => setMode('inline'))
splitBtn.addEventListener('click', () => setMode('split'))
foldBtn.addEventListener('click', () => {
  foldUnchanged = !foldUnchanged
  renderModeButtons()
  updateEditorOptions()
})
ignoreSpaceBtn.addEventListener('click', () => {
  ignoreWhitespace = !ignoreWhitespace
  currentChangePos = 0
  renderModeButtons()
  updateEditorOptions()
})
rawToggleBtn.addEventListener('click', () => {
  if (rawToggleBtn.disabled) return
  if (rawOpen) {
    closeRawPatch()
    return
  }
  rawOpen = true
  rawEl.hidden = false
  rawToggleBtn.setAttribute('aria-expanded', 'true')
  rawToggleBtn.textContent = 'Hide raw patch'
  renderRawPatch()
})
prevChangeBtn.addEventListener('click', () => navigateChange(-1))
nextChangeBtn.addEventListener('click', () => navigateChange(1))
refreshBtn.addEventListener('click', () => {
  void refresh()
})
document.addEventListener('keydown', (event) => {
  const mod = event.ctrlKey || event.metaKey
  if (mod && event.key.toLowerCase() === 'r') {
    event.preventDefault()
    void refresh()
  } else if (event.altKey && event.key === 'ArrowUp') {
    event.preventDefault()
    navigateChange(-1)
  } else if (event.altKey && event.key === 'ArrowDown') {
    event.preventDefault()
    navigateChange(1)
  }
})
window.addEventListener('resize', () => layoutEditor())
window.addEventListener('beforeunload', () => {
  themeCleanup?.()
  resizeObserver?.disconnect()
  diffEditor?.dispose()
  originalModel?.dispose()
  modifiedModel?.dispose()
})

stateRetryBtn.addEventListener('click', () => {
  void refresh()
})
documentApi?.onDidChange(() => {
  void refresh()
})
orca.plugin.on('meta.changed', () => {
  void refresh()
})
orca.plugin.on('diff.updated', () => {
  void refresh()
})

void (async () => {
  themeCleanup = syncMonacoTheme()
  renderModeButtons()
  await refresh()
})().catch((error) => {
  showFatal(toStringError(error))
})
