// Ambient declaration for the plain browser script src/ui-core.js (loaded directly by the
// HTML panel/editor frames and imported by the parity tests in Node).
declare const UI: {
  MONTHS: string[]
  DEFAULT_PALETTE: string[]
  EMOJI: Record<string, string>
  DEFAULT_COLUMNS: {
    key: string
    label: string
    width: number | null
    min: number
    max: number
    hideable: boolean
  }[]
  pad2(n: number): string
  formatDate(ms: number | null | undefined, format?: 'Date & Time' | 'Date Only' | 'Relative', now?: number): string
  validateRefName(name: string): boolean
  emojify(text: string): string
  commitTypePrefix(commit: { parents?: string[]; subject?: string }): string
  statusLabel(code: string): string
  statusBadge(item: { index: string; worktree: string }, staged: boolean): { code: string; label: string }
  splitChanges<T extends { index: string; worktree: string }>(changes: T[]): { staged: T[]; unstaged: T[] }
  buildFileTree<T extends { path: string; code: string; label: string }>(items: T[]): {
    name: string
    dirs: Map<string, { name: string; dirs: Map<string, unknown>; files: unknown[] }>
    files: { name: string; path: string; code: string; label: string }[]
  }
  parsePatchSections(patch: string): {
    path: string
    oldPath?: string
    header: string
    lines: string[]
    additions: number
    deletions: number
  }[]
  parseDiffLines(patch: string): { type: string; text: string }[]
  escapeRegExp(value: string): string
  findMatches(
    text: string,
    query: string,
    options?: { caseSensitive?: boolean; regex?: boolean }
  ): { start: number; end: number }[]
  commitSearchFields(
    commit: { subject?: string; author?: string; hash?: string; authorDate?: number; refs?: { name?: string; fullName?: string }[] },
    dateText?: string
  ): string[]
  commitMatches(
    commit: { subject?: string; author?: string; hash?: string; authorDate?: number; refs?: { name?: string; fullName?: string }[] },
    query: string,
    dateText?: string,
    options?: { caseSensitive?: boolean; regex?: boolean }
  ): boolean
  menuPosition(
    anchor: { left: number; top: number },
    menu: { width: number; height: number },
    viewport?: { width: number; height: number }
  ): { left: number; top: number }
  foldRefs<T>(refs: T[], maxVisible?: number): { visible: T[]; hidden: T[] }
  globToRegExp(pattern: string): RegExp
  matchBranchGlob(name: string, patterns: string | string[]): boolean
  splitDiffLines(text: string | null | undefined): string[]
  computeLineDiff(
    oldText: string | null | undefined,
    newText: string | null | undefined
  ): { type: 'equal' | 'del' | 'add'; text: string; oldLine?: number; newLine?: number }[]
  buildSideBySide(
    oldText: string | null | undefined,
    newText: string | null | undefined
  ): {
    left: { type: 'equal' | 'del' | 'empty'; text: string; line: number | null }
    right: { type: 'equal' | 'add' | 'empty'; text: string; line: number | null }
  }[]
  detectLanguage(filePath: string): string
  tokenizeSourceLines(lines: string[], language?: string): { text: string; cls: string }[][]
  computeInlineDiffParts(
    oldLine: string | null | undefined,
    newLine: string | null | undefined
  ): {
    oldParts: { text: string; changed: boolean }[]
    newParts: { text: string; changed: boolean }[]
  }
  segmentDiffLine(
    text: string,
    tokens: { text: string; cls?: string }[] | null | undefined,
    parts: { text: string; changed?: boolean }[] | null | undefined,
    emphasisClass?: string
  ): { text: string; cls: string }[]
  buildSourceDiff(
    oldText: string | null | undefined,
    newText: string | null | undefined,
    options?: { maxRows?: number }
  ): {
    inlineRows: {
      type: 'equal' | 'del' | 'add'
      oldLine: number | null
      newLine: number | null
      text: string
      parts: { text: string; changed: boolean }[] | null
      changeIndex: number | null
    }[]
    splitRows: {
      type: 'equal' | 'change'
      changeIndex: number | null
      left: {
        type: 'equal' | 'del' | 'empty'
        text: string
        line: number | null
        parts: { text: string; changed: boolean }[] | null
      }
      right: {
        type: 'equal' | 'add' | 'empty'
        text: string
        line: number | null
        parts: { text: string; changed: boolean }[] | null
      }
    }[]
    changes: {
      index: number
      inlineStart: number
      inlineEnd: number
      splitStart: number
      splitEnd: number
      oldStart: number | null
      oldEnd: number | null
      newStart: number | null
      newEnd: number | null
      additions: number
      deletions: number
    }[]
    stats: { additions: number; deletions: number; changes: number }
    truncated: boolean
    totalRows: number
  }
  refVisible(ref: { type: string }, showRemote: boolean): boolean
  reachableHashes(
    commits: { hash: string; parents?: string[] }[],
    roots: string[]
  ): Set<string>
  filterCommitsByBranches<T extends { hash: string; parents?: string[]; refs?: { type: string; name: string }[] }>(
    commits: T[],
    config: { mode?: string; patterns?: string[]; selected?: string[] },
    showRemote?: boolean
  ): T[]
  defaultColumnState(): { widths: Record<string, number>; hidden: Record<string, boolean> }
  clampColumnWidth(key: string, width: unknown): number
  normalizeColumnState(raw: unknown): { widths: Record<string, number>; hidden: Record<string, boolean> }
  nextColumnWidth(start: number, delta: number, key: string): number
  pruneReviewState(state: unknown, now: number, maxAgeDays?: number): Record<string, number>
  remapPaletteColor(color: string, palette: string[] | null): string
  linkifyIssues(text: string, config: { enabled?: boolean; template?: string } | null): { type: string; text: string; url?: string }[]
  buildPrUrl(config: { enabled?: boolean; template?: string } | null, branch: string, baseBranch: string): string | null
}
export default UI
