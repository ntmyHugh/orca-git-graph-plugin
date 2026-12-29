// Pure helpers for the P3 Git Graph web UI.
// Date formatting, ref validation, context-menu placement, file-tree sorting,
// graph column/default palette and commit-type helpers adapted from
// mhutchie/vscode-git-graph v1.4.6 (MIT), commit
// e56379d616f8b0b8ee075497948131c31639f6b1 (web/main.ts, web/graph.ts).
// Additional helpers are carried over from this plugin's existing ui-core.js.
// See THIRD_PARTY_NOTICES.md in this directory.

import type {
  BranchFilter,
  ColumnState,
  DisplayCommit,
  GraphRef,
  GraphTarget,
  MhutchieCommitNode,
  SettingsState
} from './types'

export const INITIAL_LOAD_COMMITS = 100
export const MORE_STEP = 100
export const REVIEW_MAX_AGE_DAYS = 90
export const MAX_VISIBLE_REFS = 4

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const DEFAULT_PALETTE = [
  '#0085d9',
  '#d9008f',
  '#00d90a',
  '#d98500',
  '#a300d9',
  '#ff0000',
  '#00d9d9',
  '#d9d900'
]

export const EMOJI: Record<string, string> = {
  '+1': '👍',
  '-1': '👎',
  alien: '👽',
  art: '🎨',
  bug: '🐛',
  bulb: '💡',
  chart: '📊',
  check: '✅',
  checkered_flag: '🏁',
  construction: '🚧',
  fire: '🔥',
  gear: '⚙️',
  globe: '🌐',
  guard: '💂',
  heart: '❤️',
  heavy_check_mark: '✔️',
  hourglass: '⌛',
  information_source: 'ℹ️',
  key: '🔑',
  lock: '🔒',
  mag: '🔍',
  memo: '📝',
  package: '📦',
  pencil: '📝',
  pushpin: '📌',
  recycle: '♻️',
  rocket: '🚀',
  rotating_light: '🚨',
  shield: '🛡️',
  sparkles: '✨',
  star: '⭐',
  tada: '🎉',
  test_tube: '🧪',
  trash: '🗑️',
  triangular_flag_on_post: '🚩',
  warning: '⚠️',
  wrench: '🔧',
  x: '❌',
  zap: '⚡',
  arrow_up: '⬆️',
  arrow_down: '⬇️',
  arrow_left: '⬅️',
  arrow_right: '➡️',
  boom: '💥',
  clap: '👏',
  eyes: '👀',
  facepalm: '🤦',
  construction_worker: '👷',
  green_heart: '💚',
  broken_heart: '💔',
  white_check_mark: '✅',
  heavy_plus_sign: '➕',
  heavy_minus_sign: '➖',
  book: '📖',
  books: '📚',
  clipboard: '📋',
  computer: '💻',
  floppy_disk: '💾',
  hammer: '🔨',
  link: '🔗',
  loudspeaker: '📢',
  new: '🆕',
  question: '❓',
  speech_balloon: '💬',
  stopwatch: '⏱️',
  sunglasses: '😎',
  trophy: '🏆',
  twisted_rightwards_arrows: '🔀',
  rewind: '⏪',
  fast_forward: '⏩',
  headphones: '🎧',
  sunny: '☀️',
  rainbow: '🌈',
  coffee: '☕',
  cookie: '🍪',
  muscle: '💪',
  pray: '🙏',
  thumbsup: '👍',
  thumbsdown: '👎'
}

export const DEFAULT_COLUMNS = [
  { key: 'desc', label: 'Description', width: null as number | null, min: 120, max: 2000, hideable: false },
  { key: 'date', label: 'Date', width: 150 as number | null, min: 90, max: 600, hideable: true },
  { key: 'author', label: 'Author', width: 90 as number | null, min: 60, max: 600, hideable: true },
  { key: 'commit', label: 'Commit', width: 86 as number | null, min: 60, max: 600, hideable: true }
]

export function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatDate(
  ms: number | null | undefined,
  format: SettingsState['dateFormat'] | string = 'Date & Time',
  now?: number
): string {
  if (!ms) return ''
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const dateStr = d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear()
  const timeStr = pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  if (format === 'Date Only') return dateStr
  if (format === 'Relative') {
    let diff = Math.round((typeof now === 'number' ? now : Date.now()) / 1000) - Math.round(ms / 1000)
    if (diff < 0) diff = 0
    let unit: string
    if (diff < 60) {
      unit = 'second'
    } else if (diff < 3600) {
      unit = 'minute'
      diff /= 60
    } else if (diff < 86400) {
      unit = 'hour'
      diff /= 3600
    } else if (diff < 604800) {
      unit = 'day'
      diff /= 86400
    } else if (diff < 2629800) {
      unit = 'week'
      diff /= 604800
    } else if (diff < 31557600) {
      unit = 'month'
      diff /= 2629800
    } else {
      unit = 'year'
      diff /= 31557600
    }
    diff = Math.round(diff)
    return diff + ' ' + unit + (diff !== 1 ? 's' : '') + ' ago'
  }
  return dateStr + ' ' + timeStr
}

/** mhutchie v1.4.6 getCommitDate: value per date format + full title. */
export function formatCommitDate(
  ms: number | null | undefined,
  format: SettingsState['dateFormat'] | string = 'Date & Time',
  now?: number
): { title: string; value: string } {
  if (!ms) return { title: '', value: '' }
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return { title: '', value: '' }
  const dateStr = d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear()
  const timeStr = pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  return {
    title: dateStr + ' ' + timeStr,
    value: formatDate(ms, format, now)
  }
}

export function formatFullCommitDate(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return ''
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  return date.toString()
}

// Ref-name validation adapted from mhutchie v1.4.6 web/main.ts refInvalid.
export const REF_INVALID = /^[-\/]|[\\" ><~^:?*[\]]|\.\.|\/\/|\/\.|@\{|[.\/]$|\.lock$|^@$/

export function validateRefName(name: string): boolean {
  const value = String(name === undefined || name === null ? '' : name)
  if (!value.trim()) return false
  return !REF_INVALID.test(value)
}

export function emojify(text: string): string {
  if (!text || text.indexOf(':') === -1) return text
  return String(text).replace(/:([a-z0-9_+-]+):/gi, (full, code: string) => {
    return EMOJI[code] || EMOJI[code.toLowerCase()] || full
  })
}

export function commitTypePrefix(commit: { parents?: string[]; parentHashes?: string[]; subject?: string }): string {
  const subject = String(commit.subject || '').trim()
  const parents = commit.parents || commit.parentHashes || []
  if (parents.length > 1) return subject.indexOf('🔀') === 0 ? '' : '🔀 '
  if (/^revert(\(|:|\s|$)/i.test(subject) || /^Revert "/.test(subject) || /^revert\b/i.test(subject)) {
    return subject.indexOf('⏪') === 0 ? '' : '⏪ '
  }
  return ''
}

const STATUS_LABELS: Record<string, string> = {
  U: 'Untracked',
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type Changed',
  '?': 'Untracked'
}

export function statusLabel(code: string): string {
  return STATUS_LABELS[code] || 'Modified'
}

export function statusBadge(
  item: { index?: string; worktree?: string },
  staged: boolean
): { code: string; label: string } {
  if (item.index === '?' || item.worktree === '?') return { code: 'U', label: 'Untracked' }
  const raw = staged ? item.index : item.worktree
  const letter = String(raw || 'M').trim() || 'M'
  return { code: letter, label: statusLabel(letter) }
}

// HTML escape/unescape from mhutchie v1.4.6 web/main.ts.
const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#x27;',
  '/': '&#x2F;'
}
const HTML_UNESCAPES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#x27;': "'",
  '&#x2F;': '/'
}
const HTML_ESCAPER = /[&<>"'/]/g
const HTML_UNESCAPER = /&lt;|&gt;|&amp;|&quot;|&#x27;|&#x2F;/g

export function escapeHtml(value: unknown): string {
  return String(value === undefined || value === null ? '' : value).replace(
    HTML_ESCAPER,
    (match) => HTML_ESCAPES[match]
  )
}

export function unescapeHtml(value: string): string {
  return String(value).replace(HTML_UNESCAPER, (match) => HTML_UNESCAPES[match])
}

export function escapeRegExp(value: string): string {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function findMatches(
  text: string,
  query: string,
  options?: { caseSensitive?: boolean; regex?: boolean }
): { start: number; end: number }[] {
  const haystack = String(text || '')
  const needle = String(query || '')
  if (!needle) return []
  const opts = options || {}
  const matches: { start: number; end: number }[] = []
  if (opts.regex) {
    const flags = opts.caseSensitive ? 'g' : 'gi'
    let re: RegExp
    try {
      re = new RegExp(needle, flags)
    } catch {
      return []
    }
    let m: RegExpExecArray | null
    while ((m = re.exec(haystack)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1
        if (re.lastIndex > haystack.length) break
        continue
      }
      matches.push({ start: m.index, end: m.index + m[0].length })
    }
    return matches
  }
  const hay = opts.caseSensitive ? haystack : haystack.toLowerCase()
  const queryValue = opts.caseSensitive ? needle : needle.toLowerCase()
  let from = 0
  while (from <= hay.length - queryValue.length) {
    const idx = hay.indexOf(queryValue, from)
    if (idx === -1) break
    matches.push({ start: idx, end: idx + needle.length })
    from = idx + Math.max(1, needle.length)
  }
  return matches
}

export function commitSearchFields(
  commit: { subject?: string; author?: string; hash?: string; authorDate?: number; refs?: { name?: string; fullName?: string }[] },
  dateText?: string
): string[] {
  const fields: string[] = []
  fields.push(String(commit.subject || ''))
  fields.push(dateText || formatDate(commit.authorDate))
  fields.push(String(commit.author || ''))
  fields.push(String(commit.hash || ''))
  for (const ref of commit.refs || []) {
    fields.push(String(ref.name || ''))
    if (ref.fullName) fields.push(String(ref.fullName))
  }
  return fields
}

export function commitMatches(
  commit: { subject?: string; author?: string; hash?: string; authorDate?: number; refs?: { name?: string; fullName?: string }[] },
  query: string,
  dateText?: string,
  options?: { caseSensitive?: boolean; regex?: boolean }
): boolean {
  const needle = String(query || '').trim()
  if (!needle) return false
  const opts = options || {}
  for (const field of commitSearchFields(commit, dateText)) {
    if (findMatches(field, needle, opts).length > 0) return true
  }
  return false
}

// Context-menu placement adapted from mhutchie v1.4.6 showContextMenu.
export function menuPosition(
  anchor: { left: number; top: number },
  menu: { width: number; height: number },
  viewport: { width: number; height: number } = { width: 1024, height: 768 }
): { left: number; top: number } {
  const a = anchor || { left: 0, top: 0 }
  const m = menu || { width: 0, height: 0 }
  const v = viewport || { width: 1024, height: 768 }
  let left = a.left + 2
  if (left + m.width > v.width - 4) left = a.left - m.width - 2
  left = Math.max(4, Math.min(left, Math.max(4, v.width - m.width - 4)))
  let top = a.top + 2
  if (top + m.height > v.height - 4) top = a.top - m.height - 2
  top = Math.max(4, Math.min(top, Math.max(4, v.height - m.height - 4)))
  return { left, top }
}

export function foldRefs<T>(refs: T[], maxVisible?: number): { visible: T[]; hidden: T[] } {
  const list = Array.isArray(refs) ? refs : []
  const max = typeof maxVisible === 'number' && maxVisible > 0 ? maxVisible : MAX_VISIBLE_REFS
  if (list.length <= max) return { visible: list.slice(), hidden: [] }
  return { visible: list.slice(0, max), hidden: list.slice(max) }
}

export function refVisible(ref: { type: string }, showRemote: boolean): boolean {
  if (ref.type !== 'remote') return true
  return showRemote !== false
}

export function globToRegExp(pattern: string): RegExp {
  let escaped = String(pattern || '').replace(/[.+^${}()|[\]\\]/g, '\\$&')
  escaped = escaped.replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp('^' + escaped + '$')
}

export function matchBranchGlob(name: string, patterns: string | string[]): boolean {
  const list = Array.isArray(patterns) ? patterns : String(patterns || '').split(/[\s,]+/)
  const cleaned = list.map((p) => String(p || '').trim()).filter(Boolean)
  if (cleaned.length === 0) return true
  for (const pattern of cleaned) {
    try {
      if (globToRegExp(pattern).test(name)) return true
    } catch {
      /* ignore invalid pattern */
    }
  }
  return false
}

export function reachableHashes(
  commits: { hash: string; parents?: string[] }[],
  roots: string[]
): Set<string> {
  const byHash = new Map<string, { hash: string; parents?: string[] }>()
  for (const commit of commits || []) byHash.set(commit.hash, commit)
  const seen = new Set<string>()
  const stack: string[] = []
  for (const root of roots || []) {
    if (!seen.has(root)) {
      seen.add(root)
      stack.push(root)
    }
  }
  while (stack.length) {
    const hash = stack.pop() as string
    const commit = byHash.get(hash)
    if (!commit) continue
    for (const parent of commit.parents || []) {
      if (!seen.has(parent)) {
        seen.add(parent)
        stack.push(parent)
      }
    }
  }
  return seen
}

export function filterCommitsByBranches<T extends { hash: string; parents?: string[]; refs?: { type: string; name: string }[] }>(
  commits: T[],
  config: BranchFilter | { mode?: string; patterns?: string[]; selected?: string[] } | null | undefined,
  showRemote: boolean
): T[] {
  const list = commits || []
  const cfg = config || { mode: 'all' }
  if (!cfg.mode || cfg.mode === 'all') return list.slice()
  const roots: string[] = []
  for (const commit of list) {
    for (const ref of commit.refs || []) {
      if (!refVisible(ref, showRemote)) continue
      let match = false
      if (cfg.mode === 'glob') match = matchBranchGlob(ref.name, cfg.patterns || [])
      else if (cfg.mode === 'selected') match = (cfg.selected || []).indexOf(ref.name) !== -1
      if (match) roots.push(commit.hash)
    }
  }
  if (roots.length === 0) return []
  const reachable = reachableHashes(list, roots)
  return list.filter((commit) => reachable.has(commit.hash))
}

export function normalizeBranchFilter(raw: unknown): BranchFilter {
  if (!raw || typeof raw !== 'object') return { mode: 'all', patterns: [], selected: [] }
  const value = raw as Record<string, unknown>
  const mode = value.mode === 'glob' || value.mode === 'selected' ? value.mode : 'all'
  return {
    mode,
    patterns: Array.isArray(value.patterns)
      ? value.patterns.filter((item): item is string => typeof item === 'string')
      : [],
    selected: Array.isArray(value.selected)
      ? value.selected.filter((item): item is string => typeof item === 'string')
      : []
  }
}

export function defaultColumnState(): ColumnState {
  const state: ColumnState = { widths: {}, hidden: {}, graphWidth: null }
  for (const col of DEFAULT_COLUMNS) {
    if (col.width !== null) state.widths[col.key] = col.width
    state.hidden[col.key] = false
  }
  return state
}

export function clampColumnWidth(key: string, width: unknown): number {
  const def = DEFAULT_COLUMNS.find((c) => c.key === key)
  const min = def ? def.min : 60
  const max = def ? def.max : 600
  let n = Number(width)
  if (!Number.isFinite(n)) n = def && def.width !== null ? def.width : min
  return Math.max(min, Math.min(max, Math.round(n)))
}

export function normalizeColumnState(raw: unknown): ColumnState {
  const state = defaultColumnState()
  if (!raw || typeof raw !== 'object') return state
  const value = raw as Record<string, unknown>
  if (value.widths && typeof value.widths === 'object') {
    for (const key of Object.keys(value.widths as Record<string, unknown>)) {
      const def = DEFAULT_COLUMNS.find((c) => c.key === key)
      if (def) {
        state.widths[key] = clampColumnWidth(key, (value.widths as Record<string, unknown>)[key])
      }
    }
  }
  if (value.hidden && typeof value.hidden === 'object') {
    for (const key of Object.keys(value.hidden as Record<string, unknown>)) {
      const def = DEFAULT_COLUMNS.find((c) => c.key === key)
      if (def && def.hideable) state.hidden[key] = Boolean((value.hidden as Record<string, unknown>)[key])
    }
  }
  if (value.graphWidth !== undefined && value.graphWidth !== null) {
    const n = Number(value.graphWidth)
    if (Number.isFinite(n) && n > 0) state.graphWidth = Math.max(40, Math.min(1200, Math.round(n)))
  }
  return state
}

export function nextColumnWidth(start: number, delta: number, key: string): number {
  return clampColumnWidth(key, start + delta)
}

export function pruneReviewState(state: unknown, now: number, maxAgeDays = REVIEW_MAX_AGE_DAYS): Record<string, number> {
  const maxAge = maxAgeDays * 24 * 60 * 60 * 1000
  const out: Record<string, number> = {}
  if (!state || typeof state !== 'object') return out
  for (const path of Object.keys(state as Record<string, unknown>)) {
    const ts = Number((state as Record<string, unknown>)[path])
    if (Number.isFinite(ts) && now - ts <= maxAge) out[path] = ts
  }
  return out
}

export function remapPaletteColor(color: string, palette: string[] | null | undefined): string {
  if (!palette || !palette.length) return color
  const idx = DEFAULT_PALETTE.indexOf(String(color || '').toLowerCase())
  if (idx === -1) return color
  return palette[idx % palette.length] || color
}

export function linkifyIssues(
  text: string,
  config: { enabled?: boolean; template?: string } | null | undefined
): { type: 'text' | 'link'; text: string; url?: string }[] {
  const value = String(text || '')
  if (!config || !config.enabled) return [{ type: 'text', text: value }]
  const template = config.template || ''
  if (template.indexOf('{issue}') === -1) return [{ type: 'text', text: value }]
  const parts: { type: 'text' | 'link'; text: string; url?: string }[] = []
  const re = /(^|[^\w])#(\d+)\b/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(value)) !== null) {
    const start = m.index + (m[1] ? m[1].length : 0)
    if (start > last) parts.push({ type: 'text', text: value.slice(last, start) })
    const issue = m[2]
    parts.push({
      type: 'link',
      text: '#' + issue,
      url: template.split('{issue}').join(issue)
    })
    last = start + m[0].length - (m[1] ? m[1].length : 0)
  }
  if (last < value.length) parts.push({ type: 'text', text: value.slice(last) })
  return parts.length ? parts : [{ type: 'text', text: value }]
}

export function buildPrUrl(
  config: { enabled?: boolean; template?: string } | null | undefined,
  branch: string,
  baseBranch: string
): string | null {
  if (!config || !config.enabled) return null
  const template = config.template || ''
  if (!template) return null
  return template
    .split('{branch}')
    .join(encodeURIComponent(branch || ''))
    .split('{base}')
    .join(encodeURIComponent(baseBranch || 'main'))
}

export function defaultSettings(): SettingsState {
  return {
    dateFormat: 'Date & Time',
    dateType: 'Author Date',
    graphStyle: 'rounded',
    initialLoadCommits: INITIAL_LOAD_COMMITS,
    loadMoreCommits: MORE_STEP,
    showCurrentBranchByDefault: false,
    showUncommittedChanges: true,
    autoCenterCommitDetailsView: true,
    fetchAvatars: false,
    maxDepthOfRepoSearch: 0,
    showStatusBarItem: true,
    tabIconColourTheme: 'colour',
    issueLink: {
      enabled: false,
      template: 'https://github.com/{owner}/{repo}/issues/{issue}'
    },
    pr: {
      enabled: false,
      template: 'https://github.com/{owner}/{repo}/compare/{base}...{branch}?expand=1',
      baseBranch: 'main'
    },
    palette: null
  }
}

export function normalizeSettings(raw: unknown): SettingsState {
  const base = defaultSettings()
  if (!raw || typeof raw !== 'object') return base
  const value = raw as Record<string, unknown>
  if (value.dateFormat === 'Date Only' || value.dateFormat === 'Relative' || value.dateFormat === 'Date & Time') {
    base.dateFormat = value.dateFormat
  }
  if (value.dateType === 'Commit Date' || value.dateType === 'Author Date') base.dateType = value.dateType
  if (value.graphStyle === 'angular' || value.graphStyle === 'rounded') base.graphStyle = value.graphStyle
  const intIn = (input: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(input)
    if (!Number.isFinite(n)) return fallback
    return Math.max(min, Math.min(max, Math.round(n)))
  }
  base.initialLoadCommits = intIn(value.initialLoadCommits, base.initialLoadCommits, 10, 5000)
  base.loadMoreCommits = intIn(value.loadMoreCommits, base.loadMoreCommits, 10, 5000)
  base.maxDepthOfRepoSearch = intIn(value.maxDepthOfRepoSearch, base.maxDepthOfRepoSearch, 0, 10)
  for (const key of [
    'showCurrentBranchByDefault',
    'showUncommittedChanges',
    'autoCenterCommitDetailsView',
    'fetchAvatars',
    'showStatusBarItem'
  ] as const) {
    if (typeof value[key] === 'boolean') base[key] = value[key] as boolean
  }
  if (value.tabIconColourTheme === 'grey' || value.tabIconColourTheme === 'colour') {
    base.tabIconColourTheme = value.tabIconColourTheme
  }
  if (value.issueLink && typeof value.issueLink === 'object') {
    const issue = value.issueLink as Record<string, unknown>
    base.issueLink.enabled = Boolean(issue.enabled)
    if (typeof issue.template === 'string') base.issueLink.template = issue.template
  }
  if (value.pr && typeof value.pr === 'object') {
    const pr = value.pr as Record<string, unknown>
    base.pr.enabled = Boolean(pr.enabled)
    if (typeof pr.template === 'string') base.pr.template = pr.template
    if (typeof pr.baseBranch === 'string') base.pr.baseBranch = pr.baseBranch
  }
  if (Array.isArray(value.palette) && value.palette.length === DEFAULT_PALETTE.length) {
    const colors = value.palette.filter(
      (color): color is string => typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)
    )
    if (colors.length === DEFAULT_PALETTE.length) base.palette = colors
  }
  return base
}

export function shortHash(hash: string): string {
  return String(hash || '').slice(0, 8)
}

export function abbrevCommit(commitHash: string): string {
  return String(commitHash || '').substring(0, 8)
}

export function arraysEqual<T>(a: T[], b: T[], equalElements: (a: T, b: T) => boolean): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!equalElements(a[i], b[i])) return false
  }
  return true
}

export function sameRefList(
  a: { name: string; type: string }[],
  b: { name: string; type: string }[]
): boolean {
  return arraysEqual(a, b, (x, y) => x.name === y.name && x.type === y.type)
}

// mhutchie v1.4.6 git file tree generation + folding helpers.
export interface GitTreeFile {
  type: 'file'
  name: string
  index: number
}

export interface GitTreeFolder {
  type: 'folder'
  name: string
  folderPath: string
  contents: Record<string, GitTreeFolder | GitTreeFile>
  open: boolean
}

export function generateGitFileTree(gitFiles: { path: string }[]): GitTreeFolder {
  const contents: Record<string, GitTreeFolder | GitTreeFile> = {}
  const files: GitTreeFolder = { type: 'folder', name: '', folderPath: '', contents, open: true }
  for (let i = 0; i < gitFiles.length; i++) {
    let cur = files
    const path = String(gitFiles[i].path || '').replace(/\\/g, '/').split('/')
    for (let j = 0; j < path.length; j++) {
      if (j < path.length - 1) {
        if (typeof cur.contents[path[j]] === 'undefined') {
          cur.contents[path[j]] = {
            type: 'folder',
            name: path[j],
            folderPath: path.slice(0, j + 1).join('/'),
            contents: {},
            open: true
          }
        }
        cur = cur.contents[path[j]] as GitTreeFolder
      } else {
        cur.contents[path[j]] = { type: 'file', name: path[j], index: i }
      }
    }
  }
  return files
}

export function sortedTreeKeys(folder: GitTreeFolder): string[] {
  return Object.keys(folder.contents).sort((a, b) => {
    const ca = folder.contents[a]
    const cb = folder.contents[b]
    if (ca.type === 'folder' && cb.type === 'file') return -1
    if (ca.type === 'file' && cb.type === 'folder') return 1
    return ca.name < cb.name ? -1 : ca.name > cb.name ? 1 : 0
  })
}

export function alterGitFileTree(folder: GitTreeFolder, folderPath: string, open: boolean): void {
  const path = folderPath.split('/')
  let cur: GitTreeFolder | GitTreeFile = folder
  for (let i = 0; i < path.length; i++) {
    if (cur.type !== 'folder' || typeof cur.contents[path[i]] === 'undefined') return
    cur = cur.contents[path[i]]
    if (i === path.length - 1 && cur.type === 'folder') {
      cur.open = open
      return
    }
  }
}

export function parsePatchSections(patch: string): {
  path: string
  oldPath?: string
  header: string
  lines: string[]
  additions: number
  deletions: number
}[] {
  const sections: {
    path: string
    oldPath?: string
    header: string
    lines: string[]
    additions: number
    deletions: number
  }[] = []
  if (!patch) return sections
  let current: (typeof sections)[number] | null = null
  for (const line of String(patch).split(/\r?\n/)) {
    if (line.indexOf('diff --git ') === 0) {
      const m = /^diff --git a\/(.*?) b\/(.*)$/.exec(line)
      current = {
        path: m ? m[2] : line.slice(11),
        oldPath: m ? m[1] : undefined,
        header: line,
        lines: [],
        additions: 0,
        deletions: 0
      }
      sections.push(current)
      continue
    }
    if (!current) {
      current = { path: '', oldPath: undefined, header: '', lines: [], additions: 0, deletions: 0 }
      sections.push(current)
    }
    current.lines.push(line)
    if (line.indexOf('rename from ') === 0) current.oldPath = line.slice('rename from '.length)
    if (line.indexOf('rename to ') === 0) current.path = line.slice('rename to '.length)
    if (line[0] === '+' && line.indexOf('+++') !== 0) current.additions++
    else if (line[0] === '-' && line.indexOf('---') !== 0) current.deletions++
  }
  return sections
}

export function patchSectionsByPath(patch: string): Map<string, ReturnType<typeof parsePatchSections>[number]> {
  const map = new Map<string, ReturnType<typeof parsePatchSections>[number]>()
  for (const section of parsePatchSections(patch || '')) {
    map.set(section.path, section)
    if (section.oldPath) map.set(section.oldPath, section)
  }
  return map
}

export function effectiveFileStats(
  file: { path: string; oldPath?: string; additions?: number; deletions?: number },
  patchMap: Map<string, { additions: number; deletions: number }>
): { additions: number; deletions: number } {
  const section = patchMap.get(file.path) || (file.oldPath ? patchMap.get(file.oldPath) : undefined)
  return {
    additions: typeof file.additions === 'number' ? file.additions : section ? section.additions : 0,
    deletions: typeof file.deletions === 'number' ? file.deletions : section ? section.deletions : 0
  }
}

export function refColorFor(ref: GraphRef, palette?: string[] | null): string {
  let color: string
  if (ref.type === 'tag') color = '#e8a33d'
  else if (ref.type === 'stash') color = '#8957e5'
  else if (ref.type === 'remote') color = ref.color || '#d9008f'
  else color = ref.color || '#0085d9'
  return palette && palette.length ? remapPaletteColor(color, palette) : color
}

export function targetRepoKey(target: GraphTarget | null | undefined): string {
  return target && target.repoKey ? target.repoKey : 'repo'
}

/** Convert our GraphData to the mhutchie v1.4.6 GitCommitNode list. */
export function toMhutchieCommits(
  commits: { hash: string; parents: string[]; subject: string; author: string; authorEmail: string; authorDate: number; commitDate: number; refs: GraphRef[] }[],
  uncommitted?: { count: number; date: number | null; headHash?: string | null }
): MhutchieCommitNode[] {
  const out: MhutchieCommitNode[] = []
  if (uncommitted && uncommitted.count > 0) {
    const head = uncommitted.headHash || (commits[0] ? commits[0].hash : null)
    out.push({
      hash: '*',
      parentHashes: head ? [head] : [],
      author: '*',
      email: '',
      date: Math.round((uncommitted.date || Date.now()) / 1000),
      message: 'Uncommitted Changes (' + uncommitted.count + ')',
      refs: []
    })
  }
  for (const commit of commits) {
    out.push({
      hash: commit.hash,
      parentHashes: commit.parents || [],
      author: commit.author,
      email: commit.authorEmail,
      date: Math.round((commit.commitDate || commit.authorDate || 0) / 1000),
      message: commit.subject || '',
      refs: (commit.refs || []).map((ref) => ({ hash: commit.hash, name: ref.name, type: ref.type }))
    })
  }
  return out
}

export function displayCommitFromGraph(commit: {
  hash: string
  parents: string[]
  subject: string
  author: string
  authorEmail: string
  authorDate: number
  commitDate: number
  refs: GraphRef[]
  kind: 'HEAD' | 'node'
  muted: boolean
}): DisplayCommit {
  return {
    target: commit.hash,
    graphHash: commit.hash,
    parentHashes: commit.parents || [],
    author: commit.author || '',
    email: commit.authorEmail || '',
    authorDate: commit.authorDate || 0,
    commitDate: commit.commitDate || commit.authorDate || 0,
    subject: commit.subject || '',
    refs: commit.refs || [],
    kind: commit.kind === 'HEAD' ? 'HEAD' : 'node',
    muted: Boolean(commit.muted),
    isUncommitted: false
  }
}
