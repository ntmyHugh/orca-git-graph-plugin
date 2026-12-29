// Pure helpers for the isolated Monaco Git Diff editor. No DOM or Monaco imports here so
// Node tests can verify descriptor handling, labels, request payloads, raw patch parsing and
// change-counter math without running Monaco.

export interface GitDiffDescriptor {
  kind?: string
  workspaceId?: string
  path?: string
  file?: string
  staged?: boolean
  base?: string | null
  commit?: string
  hostId?: string
  repoKey?: string
  repoName?: string
}

export interface GitDiffData {
  path?: string
  oldPath?: string
  staged?: boolean
  status?: string
  oldText: string | null
  newText: string | null
  patch?: string
  binary?: boolean
  error?: string
  truncated?: boolean
  patchTruncated?: boolean
  oldTextTruncated?: boolean
  newTextTruncated?: boolean
}

export interface DiffContext {
  scopePill: string
  scopeText: string
  oldLabel: string
  newLabel: string
  oldPath: string
  newPath: string
}

export interface DiffNotice {
  kind: 'error' | 'truncation' | 'rename' | 'nochange' | 'large'
  text: string
}

export interface PatchSection {
  path: string
  oldPath?: string
  header: string
  lines: string[]
}

export interface PatchLine {
  type: 'meta' | 'hunk' | 'add' | 'del' | 'context'
  text: string
}

export interface LineChangeLike {
  modifiedStartLineNumber: number
  modifiedEndLineNumber?: number
  originalStartLineNumber?: number
  originalEndLineNumber?: number
}

export function parseDescriptor(text: string): GitDiffDescriptor {
  let parsed: unknown
  try {
    parsed = JSON.parse(String(text || ''))
  } catch (error) {
    throw new Error('Invalid Git Diff metadata: ' + (error instanceof Error ? error.message : String(error)))
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid Git Diff metadata: expected a JSON object')
  }
  return parsed as GitDiffDescriptor
}

export function descriptorChanged(
  previous: GitDiffDescriptor | null | undefined,
  next: GitDiffDescriptor
): boolean {
  if (!previous) return true
  return (
    previous.workspaceId !== next.workspaceId ||
    previous.path !== next.path ||
    previous.file !== next.file ||
    Boolean(previous.staged) !== Boolean(next.staged) ||
    previous.base !== next.base ||
    previous.commit !== next.commit ||
    previous.hostId !== next.hostId
  )
}

export function scDiffPayload(meta: GitDiffDescriptor): Record<string, unknown> {
  return {
    workspaceId: meta.workspaceId,
    path: meta.path,
    file: meta.file,
    staged: Boolean(meta.staged),
    ...(meta.commit
      ? { base: meta.base ?? null, commit: meta.commit }
      : meta.base !== undefined
        ? { base: meta.base }
        : {}),
    hostId: meta.hostId
  }
}

export function shortRev(value: string | null | undefined): string {
  return String(value || '').slice(0, 8)
}

export function scopePill(meta: GitDiffDescriptor): string {
  if (meta.commit) return `Commit ${shortRev(meta.commit)}`
  if (meta.staged) return 'Staged Changes'
  return 'Changes'
}

export function compareContext(
  meta: GitDiffDescriptor,
  data: GitDiffData | null | undefined
): DiffContext {
  const filePath = (data && data.path) || meta.file || ''
  const oldPathBase = (data && data.oldPath) || filePath
  const isBinary = Boolean(data && data.binary)
  const isEmptyOld = !isBinary && Boolean(data) && data!.oldText === null
  const isEmptyNew = !isBinary && Boolean(data) && data!.newText === null
  if (meta.commit) {
    const root = !meta.base
    return {
      scopePill: `Commit ${shortRev(meta.commit)}`,
      scopeText: `commit ${meta.base ? shortRev(meta.base) : 'root'} → ${shortRev(meta.commit)}`,
      oldLabel: root ? 'root (empty)' : 'base ' + shortRev(meta.base),
      newLabel: 'commit ' + shortRev(meta.commit),
      oldPath: root || isEmptyOld ? '(empty)' : oldPathBase,
      newPath: isEmptyNew ? '(deleted)' : filePath
    }
  }
  if (meta.staged) {
    return {
      scopePill: 'Staged Changes',
      scopeText: 'HEAD → index',
      oldLabel: isEmptyOld ? 'new file (empty)' : 'HEAD',
      newLabel: isEmptyNew ? 'index (deleted)' : 'index (staged)',
      oldPath: isEmptyOld ? '(empty)' : oldPathBase,
      newPath: isEmptyNew ? '(deleted)' : filePath
    }
  }
  if (data && data.status === 'U') {
    return {
      scopePill: 'Changes',
      scopeText: 'untracked file',
      oldLabel: 'new file (empty)',
      newLabel: 'working tree (untracked)',
      oldPath: '(empty)',
      newPath: filePath
    }
  }
  return {
    scopePill: 'Changes',
    scopeText: 'index → working tree',
    oldLabel: isEmptyOld ? 'new file (empty)' : 'index',
    newLabel: isEmptyNew ? 'working tree (deleted)' : 'working tree',
    oldPath: isEmptyOld ? '(empty)' : oldPathBase,
    newPath: isEmptyNew ? '(deleted)' : filePath
  }
}

export function statusLabel(code: string | null | undefined): string {
  switch (code) {
    case 'U':
      return 'Untracked'
    case 'M':
      return 'Modified'
    case 'A':
      return 'Added'
    case 'D':
      return 'Deleted'
    case 'R':
      return 'Renamed'
    case 'C':
      return 'Copied'
    case 'T':
      return 'Type Changed'
    default:
      return ''
  }
}

export function diffSignature(value: GitDiffData | null | undefined): string {
  if (!value) return ''
  return [
    value.path,
    value.oldPath,
    value.status,
    Boolean(value.staged),
    Boolean(value.binary),
    Boolean(value.truncated),
    Boolean(value.oldTextTruncated),
    Boolean(value.newTextTruncated),
    Boolean(value.patchTruncated),
    value.error,
    value.oldText,
    value.newText,
    value.patch
  ].join('\u0000')
}

export function normalizeText(value: string | null | undefined): string {
  return typeof value === 'string' ? value : ''
}

export function diffMode(data: GitDiffData): 'binary' | 'source' | 'empty' {
  if (data.binary) return 'binary'
  if (data.oldText === null && data.newText === null) return 'empty'
  const oldText = normalizeText(data.oldText)
  const newText = normalizeText(data.newText)
  if (oldText === '' && newText === '') return 'empty'
  return 'source'
}

export function noTextMessage(data: GitDiffData): string {
  if (data.oldText === null && data.newText === null && data.patch) {
    return 'Source contents are not available for this diff; use Raw patch.'
  }
  return 'No textual changes'
}

export function binaryDetail(patch: string | null | undefined): string {
  for (const line of parseDiffLines(patch || '')) {
    if (/^Binary files /.test(line.text)) return line.text
  }
  return ''
}

export function noticesFor(meta: GitDiffDescriptor, data: GitDiffData): DiffNotice[] {
  const notices: DiffNotice[] = []
  if (data.error) notices.push({ kind: 'error', text: data.error })
  if (data.oldTextTruncated || data.newTextTruncated) {
    notices.push({
      kind: 'truncation',
      text: 'File contents were truncated (old text / new text) — the source diff may be incomplete.'
    })
  }
  if (data.patchTruncated) {
    notices.push({ kind: 'truncation', text: 'Raw patch was truncated by the remote helper.' })
  } else if (data.truncated && !(data.oldTextTruncated || data.newTextTruncated)) {
    notices.push({ kind: 'truncation', text: 'Diff data was truncated by the remote helper.' })
  }
  const oldText = normalizeText(data.oldText)
  const newText = normalizeText(data.newText)
  if (!data.binary && data.oldText !== null && data.newText !== null && oldText === newText && oldText !== '') {
    if (data.oldPath && data.oldPath !== data.path) {
      notices.push({ kind: 'rename', text: 'File renamed with no content changes.' })
    } else {
      notices.push({ kind: 'nochange', text: 'No textual changes.' })
    }
  }
  if (!data.binary && oldText.length + newText.length > 500000) {
    notices.push({
      kind: 'large',
      text: 'Large file — Monaco diff may take a moment; unchanged regions can be folded.'
    })
  }
  return notices
}

export function patchStats(patch: string | null | undefined): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of parseDiffLines(patch || '')) {
    if (line.type === 'add') additions++
    else if (line.type === 'del') deletions++
  }
  return { additions, deletions }
}

export function parsePatchSections(patch: string | null | undefined): PatchSection[] {
  const sections: PatchSection[] = []
  if (!patch) return sections
  let current: PatchSection | null = null
  for (const line of String(patch).split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.*?) b\/(.*)$/.exec(line)
      current = {
        path: match ? match[2] : line.slice(11),
        oldPath: match ? match[1] : undefined,
        header: line,
        lines: []
      }
      sections.push(current)
      continue
    }
    if (!current) {
      current = { path: '', header: '', lines: [] }
      sections.push(current)
    }
    current.lines.push(line)
    if (line.startsWith('rename from ')) current.oldPath = line.slice('rename from '.length)
    if (line.startsWith('rename to ')) current.path = line.slice('rename to '.length)
  }
  return sections
}

export function parseDiffLines(patch: string | null | undefined): PatchLine[] {
  const out: PatchLine[] = []
  if (!patch) return out
  for (const line of String(patch).split(/\r?\n/)) {
    let type: PatchLine['type'] = 'context'
    if (line.startsWith('diff --git ') || line.startsWith('index ')) type = 'meta'
    else if (
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file') ||
      line.startsWith('deleted file') ||
      line.startsWith('similarity index') ||
      line.startsWith('rename from ') ||
      line.startsWith('rename to ') ||
      line.startsWith('Binary files') ||
      line.startsWith('old mode') ||
      line.startsWith('new mode') ||
      line.startsWith('\\ No newline')
    )
      type = 'meta'
    else if (line.startsWith('@@')) type = 'hunk'
    else if (line.startsWith('+') && !line.startsWith('+++')) type = 'add'
    else if (line.startsWith('-') && !line.startsWith('---')) type = 'del'
    out.push({ type, text: line })
  }
  return out
}

export function monacoLanguageForPath(filePath: string | null | undefined): string {
  const p = String(filePath || '').toLowerCase()
  const base = p.split(/[\\/]/).pop() || ''
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile'
  const dot = base.lastIndexOf('.')
  const ext = dot > 0 ? base.slice(dot + 1) : ''
  if (ext === 'ts' || ext === 'tsx' || ext === 'mts' || ext === 'cts') return 'typescript'
  if (ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') return 'javascript'
  if (ext === 'json' || ext === 'jsonc') return 'json'
  if (ext === 'css') return 'css'
  if (ext === 'scss' || ext === 'less') return 'scss'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'xml' || ext === 'svg' || ext === 'xsd' || ext === 'xsl') return 'xml'
  if (ext === 'md' || ext === 'mdx' || ext === 'markdown') return 'markdown'
  if (ext === 'py' || ext === 'pyi') return 'python'
  if (ext === 'go') return 'go'
  if (ext === 'rs') return 'rust'
  if (ext === 'java') return 'java'
  if (ext === 'kt' || ext === 'kts') return 'kotlin'
  if (ext === 'c' || ext === 'h') return 'c'
  if (ext === 'cpp' || ext === 'cc' || ext === 'cxx' || ext === 'hpp' || ext === 'hh' || ext === 'hxx') return 'cpp'
  if (ext === 'cs') return 'csharp'
  if (ext === 'sh' || ext === 'bash' || ext === 'zsh' || ext === 'fish') return 'shell'
  if (ext === 'yml' || ext === 'yaml') return 'yaml'
  if (ext === 'toml' || ext === 'ini' || ext === 'cfg' || ext === 'properties' || ext === 'conf') return 'ini'
  if (ext === 'sql') return 'sql'
  return 'plaintext'
}

/**
 * Which change block (0-based) contains or is nearest to a modified line. Monaco's
 * `goToDiff('next'|'previous')` moves the modified cursor to a change's start line, so this
 * maps the cursor back to the 1-based "current / total" counter.
 */
export function changeIndexForCursor(
  changes: readonly LineChangeLike[],
  modifiedLine: number,
  fallback = 0
): number {
  if (!changes.length) return -1
  const line = Number.isFinite(modifiedLine) ? modifiedLine : 0
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i]
    const start = change.modifiedStartLineNumber
    const end = Math.max(start, change.modifiedEndLineNumber ?? start)
    if (line >= start && line <= end) return i
  }
  for (let i = 0; i < changes.length; i++) {
    if (changes[i].modifiedStartLineNumber === line) return i
  }
  let best = -1
  let bestDistance = Infinity
  for (let i = 0; i < changes.length; i++) {
    const distance = Math.abs(changes[i].modifiedStartLineNumber - line)
    if (distance < bestDistance) {
      bestDistance = distance
      best = i
    }
  }
  if (best < 0) return fallback >= 0 && fallback < changes.length ? fallback : 0
  // Before the first change (for example line 1 while the first change is lower down),
  // prefer the first change rather than reporting an index outside the list.
  return best
}
/** Time budget for reading the .orcdiff metadata descriptor in the editor frame. */
export const DIFF_META_TIMEOUT_MS = 10000
/** Time budget for an sc.diff request; keeps Loading diff… from spinning forever. */
export const DIFF_REQUEST_TIMEOUT_MS = 20000
export const DIFF_REQUEST_RETRY_HINT =
  'Click Retry or re-click the file in Source Control to reload the diff.'

/**
 * Rejects with `message` when `promise` does not settle within `timeoutMs`.
 * The underlying promise is left running (plugin requests have no abort API);
 * callers guard stale results with their version counter.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs)
      })
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
