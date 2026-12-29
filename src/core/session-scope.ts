// Pure session scope resolution and repository relevance classification.
// No Node built-ins and no Orca imports: worker composition adapters feed
// host API, optional CLI inventory snapshots and helper discovery results in.

export const SESSION_SCOPE_WINDOW_HOURS_KEY = 'sessionScope.windowHours'
export const SESSION_SCOPE_MAX_REPOS_KEY = 'sessionScope.maxRepos'
export const SESSION_SCOPE_EXTRA_ROOTS_KEY = 'sessionScope.extraRoots'
export const DEFAULT_SESSION_WINDOW_HOURS = 168
export const DEFAULT_SESSION_MAX_REPOS = 50
const GROUP_MEMBER_RECENT_MS = 72 * 3600 * 1000
const GROUP_ACTIVE_RECENT_MS = 30 * 60 * 1000

export interface SessionScopeExtraRoot {
  hostKey?: string
  path: string
}

export interface SessionScopeSettings {
  windowHours: number
  windowMs: number
  maxRepos: number
  extraRoots: SessionScopeExtraRoot[]
  errors: string[]
}

export function parseSessionScopeSettings(
  raw: Record<string, unknown> | null | undefined
): SessionScopeSettings {
  const source = raw ?? {}
  const errors: string[] = []
  const readNumber = (key: string, fallback: number, min: number, max: number): number => {
    const value = source[key]
    if (value === undefined || value === null || value === '') return fallback
    const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN
    if (!Number.isFinite(parsed)) {
      errors.push(`${key}: must be a finite number`)
      return fallback
    }
    return Math.max(min, Math.min(max, Math.floor(parsed)))
  }
  const windowHours = readNumber(SESSION_SCOPE_WINDOW_HOURS_KEY, DEFAULT_SESSION_WINDOW_HOURS, 1, 8760)
  const maxRepos = readNumber(SESSION_SCOPE_MAX_REPOS_KEY, DEFAULT_SESSION_MAX_REPOS, 1, 200)

  let rawRoots: unknown = source[SESSION_SCOPE_EXTRA_ROOTS_KEY]
  if (rawRoots === undefined || rawRoots === null || rawRoots === '') rawRoots = []
  if (typeof rawRoots === 'string') {
    try {
      rawRoots = JSON.parse(rawRoots)
    } catch (error) {
      errors.push(
        `${SESSION_SCOPE_EXTRA_ROOTS_KEY}: invalid JSON (${error instanceof Error ? error.message : String(error)})`
      )
      rawRoots = []
    }
  }
  const extraRoots: SessionScopeExtraRoot[] = []
  if (!Array.isArray(rawRoots)) {
    errors.push(`${SESSION_SCOPE_EXTRA_ROOTS_KEY}: must be an array`)
  } else if (rawRoots.length > 64) {
    errors.push(`${SESSION_SCOPE_EXTRA_ROOTS_KEY}: at most 64 entries are supported`)
  } else {
    rawRoots.forEach((entry, index) => {
      const label = `${SESSION_SCOPE_EXTRA_ROOTS_KEY}[${index}]`
      if (typeof entry === 'string') {
        const path = normalizeSessionPath(entry)
        if (!isSafeScopeRootPath(path)) {
          errors.push(`${label}: must be an absolute path without traversal`)
          return
        }
        extraRoots.push({ path })
        return
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        errors.push(`${label}: must be a path string or an object with path`)
        return
      }
      const obj = entry as Record<string, unknown>
      const path = normalizeSessionPath(typeof obj.path === 'string' ? obj.path : '')
      if (!isSafeScopeRootPath(path)) {
        errors.push(`${label}.path: must be an absolute path without traversal`)
        return
      }
      const hostKey = typeof obj.hostKey === 'string' && obj.hostKey.trim() ? obj.hostKey.trim() : undefined
      extraRoots.push(hostKey ? { hostKey, path } : { path })
    })
  }
  return { windowHours, windowMs: windowHours * 3600 * 1000, maxRepos, extraRoots, errors }
}

export function normalizeSessionPath(value: string | null | undefined): string {
  if (!value) return ''
  let path = value.replace(/\\/g, '/')
  path = path.replace(/\/+$/, '')
  if (!path) return '/'
  return path
}

function normalizedComparePath(value: string): string {
  return normalizeSessionPath(value).toLowerCase()
}

export function sessionPathEquals(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalizedComparePath(a ?? '')
  const right = normalizedComparePath(b ?? '')
  return Boolean(left) && left === right
}

export function sessionPathInside(child: string | null | undefined, parent: string | null | undefined): boolean {
  const childPath = normalizedComparePath(child ?? '')
  const parentPath = normalizedComparePath(parent ?? '')
  if (!childPath || !parentPath) return false
  if (parentPath === '/') return true
  return childPath === parentPath || childPath.startsWith(`${parentPath}/`)
}

export function isBotHomePath(value: string | null | undefined): boolean {
  const normalized = normalizedComparePath(value ?? '')
  if (!normalized) return false
  return normalized.includes('/.orca/bots/') || normalized.startsWith('.orca/bots/')
}

function hasOrcaInternalSegment(value: string): boolean {
  const normalized = normalizedComparePath(value)
  return normalized === '/.orca' || normalized.includes('/.orca/')
}

export function isSafeScopeRootPath(value: string): boolean {
  if (!value || !value.startsWith('/')) return false
  if (value.length > 4096) return false
  if (/[\x00-\x1f\x7f]/.test(value)) return false
  const segments = value.split('/')
  if (segments.some((segment) => segment === '..')) return false
  if (value === '/') return false
  if (value === '/home' || value.startsWith('/home/')) return false
  if (hasOrcaInternalSegment(value)) return false
  return true
}

export interface SessionMappingInfo {
  hostKey: string
  hostId: string
  hostLabel?: string
  environmentId?: string | null
  pathPrefix: string
  allowRoots: string[]
}

export interface SessionInventoryAgent {
  orcaSessionId?: string | null
  state?: string | null
  worktreeId?: string | null
  workspace?: string | null
  repo?: string | null
  title?: string | null
  updatedAt?: number | null
}

export interface SessionInventoryWorktree {
  hostKey: string
  worktreeId: string
  path: string
  repo?: string | null
  repoId?: string | null
  displayName?: string | null
  branch?: string | null
  workspaceKind?: string | null
  bot?: string | null
  botHome?: boolean
  botOwnerOriginChatId?: string | null
  lineageParentKey?: string | null
  lastActivityAt?: number | null
  hasAttachedPty?: boolean
  liveTerminalCount?: number
  lastOutputAt?: number | null
  status?: string | null
  sidebarStatus?: string | null
  agents?: SessionInventoryAgent[]
}

export interface SessionInventoryChat {
  id: string
  title: string
  lastActivityAt?: number | null
  home?: boolean
  closed?: boolean
  lastAsked?: string | null
  lastTurnState?: string | null
}

export interface SessionInventoryWorkItem {
  id?: string | null
  title?: string | null
  state?: string | null
  workspace?: string | null
  sourceTitle?: string | null
  startedAt?: number | null
}

export interface SessionInventoryHost {
  hostKey: string
  hostId: string | null
  hostLabel: string
  environmentId: string | null
  worktrees: SessionInventoryWorktree[]
  chatsByBot: Record<string, SessionInventoryChat[]>
  workItemsByBot: Record<string, SessionInventoryWorkItem[]>
  agents: SessionInventoryAgent[]
  errors?: string[]
}

export type SessionChoiceKind = 'bot-chat' | 'group-chat' | 'scope-root'

export interface SessionChoice {
  key: string
  kind: SessionChoiceKind
  hostKey: string
  hostId: string | null
  hostLabel: string
  environmentId: string | null
  botName: string | null
  chatId: string | null
  chatTitle: string | null
  baseWorkspaces: string[]
  scopeRoots: string[]
  activeWorktrees: string[]
  activeWorktreeIds: string[]
  updatedAt: number
  running: boolean
  label: string
  ambiguousChat?: boolean
  groupName?: string | null
  groupMembers?: string[]
  groupHomePath?: string | null
  groupHomeWorktreeId?: string | null
  groupActive?: boolean
}

export interface SessionChoiceSummary {
  key: string
  kind: SessionChoiceKind
  hostKey: string
  hostId: string | null
  hostLabel: string
  botName: string | null
  chatId: string | null
  chatTitle: string | null
  scopeRoots: string[]
  baseWorkspaces: string[]
  updatedAt: number
  running: boolean
  label: string
  groupName?: string | null
  groupMembers?: string[]
  groupHomePath?: string | null
  groupHomeWorktreeId?: string | null
  groupActive?: boolean
}

export function choiceSummary(choice: SessionChoice): SessionChoiceSummary {
  return {
    key: choice.key,
    kind: choice.kind,
    hostKey: choice.hostKey,
    hostId: choice.hostId,
    hostLabel: choice.hostLabel,
    botName: choice.botName,
    chatId: choice.chatId,
    chatTitle: choice.chatTitle,
    scopeRoots: choice.scopeRoots.slice(),
    baseWorkspaces: choice.baseWorkspaces.slice(),
    updatedAt: choice.updatedAt,
    running: choice.running,
    label: choice.label,
    ...(choice.groupName !== undefined ? { groupName: choice.groupName } : {}),
    ...(choice.groupMembers !== undefined ? { groupMembers: choice.groupMembers.slice() } : {}),
    ...(choice.groupHomePath !== undefined ? { groupHomePath: choice.groupHomePath } : {}),
    ...(choice.groupHomeWorktreeId !== undefined ? { groupHomeWorktreeId: choice.groupHomeWorktreeId } : {}),
    ...(choice.groupActive !== undefined ? { groupActive: choice.groupActive } : {})
  }
}

export interface ResolveSessionInput {
  now: number
  focusedWorkspaceId: string | null
  focusedLocalPath?: string | null
  localWorkspaceRows: Array<{ id: string; kind: string; path: string; name?: string; projectId?: string | null; hostId?: string | null; lastActivityAt?: number | null }>
  localProjects?: Array<{ id: string; name: string; kind: string; path: string; hostId?: string | null }>
  mappings: SessionMappingInfo[]
  inventories: SessionInventoryHost[]
  selectedKey?: string | null
  extraScopeRoots?: SessionScopeExtraRoot[]
  nowWindowMs?: number
}

export interface ResolvedSession {
  key: string | null
  source: 'selected' | 'readContext' | 'recent-active' | 'fallback'
  hostKey: string | null
  hostId: string | null
  hostLabel: string | null
  environmentId: string | null
  botName: string | null
  chatId: string | null
  chatTitle: string | null
  baseWorkspaces: string[]
  scopeRoots: string[]
  activeWorktrees: string[]
  activeWorktreeIds: string[]
  focusedWorkspaceId: string | null
  choices: SessionChoice[]
  hint: string | null
  ambiguousChat: boolean
  groupName?: string | null
  groupMembers?: string[]
  groupHomePath?: string | null
  groupHomeWorktreeId?: string | null
  groupActive?: boolean
}

function trimString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function numeric(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function pathBasename(value: string): string {
  const normalized = normalizeSessionPath(value)
  const index = normalized.lastIndexOf('/')
  return index >= 0 ? normalized.slice(index + 1) : normalized
}

function shortBranchName(branch: string | null | undefined): string {
  return (branch ?? '').replace(/^refs\/heads\//, '')
}

function uniquePaths(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const normalized = normalizeSessionPath(value)
    if (!normalized) continue
    const key = normalizedComparePath(normalized)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
  }
  return result
}

function isAnchorPath(value: string): boolean {
  return isBotHomePath(value) || hasOrcaInternalSegment(value)
}

function botHomeNameFromPath(value: string): string | null {
  const normalized = normalizedComparePath(value)
  const marker = '/.orca/bots/'
  const index = normalized.indexOf(marker)
  if (index < 0) return null
  const rest = normalized.slice(index + marker.length)
  const segment = rest.split('/')[0] ?? ''
  return segment || null
}

function mappingForPath(
  mappings: SessionMappingInfo[],
  hostKey: string | null,
  path: string
): SessionMappingInfo | null {
  for (const mapping of mappings) {
    if (hostKey && mapping.hostKey !== hostKey) continue
    if (sessionPathInside(path, mapping.pathPrefix)) return mapping
  }
  return null
}

function filterRemoteRoots(
  roots: string[],
  mapping: SessionMappingInfo | null,
  hostKey: string
): string[] {
  const result: string[] = []
  for (const raw of roots) {
    const path = normalizeSessionPath(raw)
    if (!path || isAnchorPath(path)) continue
    if (!mapping) {
      if (hostKey !== 'local' || !path) continue
      result.push(path)
      continue
    }
    if (!isSafeScopeRootPath(path)) continue
    if (!sessionPathInside(path, mapping.pathPrefix)) continue
    if (!mapping.allowRoots.some((root) => sessionPathInside(path, root))) continue
    result.push(path)
  }
  return uniquePaths(result)
}

function rowMatchesWorkspaceName(row: SessionInventoryWorktree, name: string): boolean {
  if (!name) return false
  if (row.worktreeId === name) return true
  if (row.repo && row.repo === name) return true
  if (pathBasename(row.path) === name) return true
  if (row.displayName && row.displayName === name) return true
  if (shortBranchName(row.branch) === name) return true
  return false
}

function resolveWorkItemRows(
  allRows: SessionInventoryWorktree[],
  botRows: SessionInventoryWorktree[],
  name: string
): SessionInventoryWorktree[] {
  if (!name) return []
  // Prefer rows already owned by this bot; display names such as "master" are
  // not unique across repositories, so never match a generic name globally when
  // several rows share it.
  const inBotPool = botRows.filter((row) => rowMatchesWorkspaceName(row, name))
  if (inBotPool.length > 0) return inBotPool
  const global = allRows.filter((row) => rowMatchesWorkspaceName(row, name))
  if (global.length === 1) return global
  // Orca work items often encode a worktree as "<repo> (<displayName>)" or just
  // the worktree display name (for example "sample-repo (t5-release)").
  const spec = /^(.+?)\s+\(([^()]+)\)\s*$/.exec(name.trim())
  if (spec) {
    const repoToken = spec[1].trim()
    const displayToken = spec[2].trim()
    const matchRow = (row: SessionInventoryWorktree): boolean =>
      trimString(row.repo) === repoToken &&
      (trimString(row.displayName) === displayToken ||
        pathBasename(row.path) === displayToken ||
        shortBranchName(row.branch) === displayToken)
    const inBot = botRows.filter(matchRow)
    if (inBot.length > 0) return inBot
    const everywhere = allRows.filter(matchRow)
    return everywhere.length === 1 ? everywhere : []
  }
  const token = name.trim()
  if (!token) return []
  const inBotByDisplay = botRows.filter(
    (row) => trimString(row.displayName) === token || pathBasename(row.path) === token
  )
  if (inBotByDisplay.length > 0) return inBotByDisplay
  const globalByDisplay = allRows.filter(
    (row) => trimString(row.displayName) === token || pathBasename(row.path) === token
  )
  return globalByDisplay.length === 1 ? globalByDisplay : []
}

function isGroupAnchorRow(row: SessionInventoryWorktree): boolean {
  if (!row || !row.worktreeId || !row.path) return false
  if (!isBotHomePath(row.path)) return false
  if (trimString(row.bot)) return false
  if (row.workspaceKind === 'git') return false
  const name = trimString(row.displayName) || botHomeNameFromPath(row.path) || ''
  if (!name) return false
  if (name.toLowerCase() === 'home') return false
  return isAnchorPath(row.path)
}

function isGroupMemberChat(chat: SessionInventoryChat): boolean {
  if (!chat) return false
  if (chat.id && chat.id.startsWith('bot-group-member-')) return true
  if (chat.lastAsked && /shared group/i.test(chat.lastAsked)) return true
  return false
}

function rowAgentRunning(row: SessionInventoryWorktree): boolean {
  return (row.agents ?? []).some(agentIsRunning)
}

function isGroupRowRecentlyActive(row: SessionInventoryWorktree, now: number): boolean {
  if (rowAgentRunning(row)) return true
  const status = trimString(row.status).toLowerCase()
  if (status === 'working' || status === 'active') return true
  if (row.hasAttachedPty === true || (row.liveTerminalCount ?? 0) > 0) return true
  const activity = numeric(row.lastActivityAt)
  return activity > 0 && now > 0 && activity >= now - GROUP_MEMBER_RECENT_MS
}

function parentSessionDirectory(value: string): string {
  const normalized = normalizeSessionPath(value)
  const index = normalized.lastIndexOf('/')
  if (index <= 0) return '/'
  return normalized.slice(0, index)
}

function taskFolderRootForRow(row: SessionInventoryWorktree): string | null {
  if (!row || !row.path) return null
  const rowPath = normalizeSessionPath(row.path)
  const parent = parentSessionDirectory(rowPath)
  if (!parent || parent === '/' || parent === rowPath) return null
  if (isAnchorPath(parent) || isBotHomePath(parent)) return null
  const parentName = pathBasename(parent)
  const memberName = pathBasename(rowPath)
  const display = trimString(row.displayName)
  // Multi-repo task folders (for example
  // <workspaces>/task/sample-release/sample-repo) place each member repo in a
  // sibling directory and expose the task folder name as the member worktree's
  // displayName. Every repo worktree inside that task folder belongs to the same
  // session/task even when it has no bot owner or activity timestamp.
  if (
    display &&
    parentName &&
    display.toLowerCase() === parentName.toLowerCase() &&
    memberName.toLowerCase() !== display.toLowerCase()
  ) {
    return parent
  }
  return null
}

function agentIsRunning(agent: SessionInventoryAgent): boolean {
  const state = (agent.state ?? '').toLowerCase()
  return state === 'working' || state === 'blocked' || state === 'waiting'
}

export function buildSessionChoices(
  inventories: SessionInventoryHost[],
  extraScopeRoots: SessionScopeExtraRoot[] = [],
  mappings: SessionMappingInfo[] = [],
  options: { now?: number; windowMs?: number } = {}
): SessionChoice[] {
  const choices: SessionChoice[] = []
  const now = numeric(options.now) || Date.now()
  for (const host of inventories) {
    const rows = host.worktrees.filter(
      (row) => row.worktreeId && row.path && !isAnchorPath(row.path)
    )
    const allRows = host.worktrees.filter((row) => row.worktreeId && row.path)
    type GroupDraft = {
      name: string
      homeRow?: SessionInventoryWorktree
      memberBots: Set<string>
      chatsByBot: Map<string, SessionInventoryChat[]>
      workItemsByBot: Map<string, SessionInventoryWorkItem[]>
    }
    const groupDrafts = new Map<string, GroupDraft>()
    const ensureGroup = (name: string): GroupDraft | null => {
      const groupName = name.trim()
      if (!groupName || groupName.toLowerCase() === 'home') return null
      let draft = groupDrafts.get(groupName)
      if (!draft) {
        draft = {
          name: groupName,
          memberBots: new Set<string>(),
          chatsByBot: new Map<string, SessionInventoryChat[]>(),
          workItemsByBot: new Map<string, SessionInventoryWorkItem[]>()
        }
        groupDrafts.set(groupName, draft)
      }
      return draft
    }
    for (const row of allRows) {
      if (!isGroupAnchorRow(row)) continue
      const name = trimString(row.displayName) || botHomeNameFromPath(row.path) || ''
      const draft = ensureGroup(name)
      if (!draft) continue
      if (!draft.homeRow || numeric(row.lastActivityAt) > numeric(draft.homeRow.lastActivityAt)) {
        draft.homeRow = row
      }
    }
    for (const [bot, chats] of Object.entries(host.chatsByBot)) {
      for (const chat of chats) {
        if (chat.closed || !isGroupMemberChat(chat)) continue
        const title = trimString(chat.title)
        if (!title) continue
        const draft = ensureGroup(title)
        if (!draft) continue
        draft.memberBots.add(bot)
        const list = draft.chatsByBot.get(bot) ?? []
        list.push(chat)
        draft.chatsByBot.set(bot, list)
      }
    }
    for (const [bot, items] of Object.entries(host.workItemsByBot)) {
      for (const item of items) {
        const title = trimString(item.sourceTitle)
        const draft = groupDrafts.get(title)
        if (!draft) continue
        draft.memberBots.add(bot)
        const list = draft.workItemsByBot.get(bot) ?? []
        list.push(item)
        draft.workItemsByBot.set(bot, list)
      }
    }

    for (const draft of groupDrafts.values()) {
      const memberBots = [...draft.memberBots].sort((a, b) => a.localeCompare(b))
      const memberBotRows = rows.filter((row) => memberBots.includes(trimString(row.bot)))
      const memberChats = [...draft.chatsByBot.values()].flat()
      const groupChatIds = new Set(memberChats.map((chat) => chat.id).filter(Boolean))
      const selectedRowMap = new Map<string, SessionInventoryWorktree>()
      for (const draftItems of draft.workItemsByBot.values()) {
        for (const item of draftItems) {
          const name = trimString(item.workspace)
          if (!name) continue
          for (const row of resolveWorkItemRows(rows, memberBotRows, name)) {
            if (!row.botHome && !isAnchorPath(row.path)) selectedRowMap.set(row.worktreeId, row)
          }
        }
      }
      for (const row of memberBotRows) {
        const originChatId = trimString(row.botOwnerOriginChatId)
        const ownedByGroupChat = Boolean(originChatId && groupChatIds.has(originChatId))
        if (isGroupRowRecentlyActive(row, now) || ownedByGroupChat) {
          selectedRowMap.set(row.worktreeId, row)
        }
      }
      const taskRoots = new Set<string>()
      for (const row of selectedRowMap.values()) {
        const taskRoot = taskFolderRootForRow(row)
        if (taskRoot) taskRoots.add(taskRoot)
      }
      if (taskRoots.size > 0) {
        for (const row of rows) {
          if (row.botHome || isAnchorPath(row.path)) continue
          const rowKind = trimString(row.workspaceKind).toLowerCase()
          if (rowKind && rowKind !== 'git' && !trimString(row.repo)) continue
          const rowPath = normalizeSessionPath(row.path)
          for (const taskRoot of taskRoots) {
            if (sessionPathInside(rowPath, taskRoot) && !sessionPathEquals(rowPath, taskRoot)) {
              selectedRowMap.set(row.worktreeId, row)
              break
            }
          }
        }
      }
      const selectedRows = [...selectedRowMap.values()]
      const paths = uniquePaths(selectedRows.map((row) => row.path))
      const home = draft.homeRow
      const groupAgents = host.agents.filter(
        (agent) =>
          Boolean(agent.orcaSessionId && groupChatIds.has(agent.orcaSessionId)) ||
          memberBots.includes(trimString(agent.workspace))
      )
      const groupItems = [...draft.workItemsByBot.values()].flat()
      const running =
        memberChats.some((chat) => {
          const state = trimString(chat.lastTurnState).toLowerCase()
          return state === 'open' || state === 'working' || state === 'blocked' || state === 'waiting'
        }) ||
        groupAgents.some(agentIsRunning) ||
        selectedRows.some(
          (row) =>
            rowAgentRunning(row) ||
            trimString(row.status).toLowerCase() === 'working'
        ) ||
        groupItems.some((item) => trimString(item.state).toLowerCase() === 'working')
      const updatedAt = Math.max(
        0,
        numeric(home?.lastActivityAt),
        numeric(home?.lastOutputAt),
        ...memberChats.map((chat) => numeric(chat.lastActivityAt)),
        ...selectedRows.map((row) => numeric(row.lastActivityAt)),
        ...groupAgents.map((agent) => numeric(agent.updatedAt)),
        ...groupItems.map((item) => numeric(item.startedAt))
      )
      const homeLive = Boolean(
        home &&
          (home.hasAttachedPty === true ||
            (home.liveTerminalCount ?? 0) > 0 ||
            trimString(home.status).toLowerCase() === 'active')
      )
      const recent = updatedAt > 0 && now > 0 && updatedAt >= now - GROUP_ACTIVE_RECENT_MS
      const groupActive = recent && (homeLive || running)
      choices.push({
        key: `group:${host.hostKey}:${encodeURIComponent(draft.name)}`,
        kind: 'group-chat',
        hostKey: host.hostKey,
        hostId: host.hostId,
        hostLabel: host.hostLabel,
        environmentId: host.environmentId,
        botName: null,
        chatId: null,
        chatTitle: draft.name,
        baseWorkspaces: paths,
        scopeRoots: paths,
        activeWorktrees: paths,
        activeWorktreeIds: selectedRows.map((row) => row.worktreeId),
        updatedAt,
        running,
        label: `${host.hostLabel} · 群聊 · ${draft.name}`,
        groupName: draft.name,
        groupMembers: memberBots,
        groupHomePath: home?.path ? normalizeSessionPath(home.path) : null,
        groupHomeWorktreeId: home?.worktreeId ?? null,
        groupActive
      })
    }
    const botNames = new Set<string>()
    for (const row of allRows) {
      if (trimString(row.bot)) botNames.add(trimString(row.bot))
    }
    for (const bot of Object.keys(host.chatsByBot)) if (bot.trim()) botNames.add(bot.trim())
    for (const bot of Object.keys(host.workItemsByBot)) if (bot.trim()) botNames.add(bot.trim())

    for (const botName of [...botNames].sort((a, b) => a.localeCompare(b))) {
      const botHomeRows = allRows.filter(
        (row) => trimString(row.bot) === botName && (row.botHome === true || isBotHomePath(row.path))
      )
      const botRows = rows.filter((row) => trimString(row.bot) === botName)
      const allChats = (host.chatsByBot[botName] ?? [])
        .filter((chat) => !chat.closed && !isGroupMemberChat(chat))
        .slice()
        .sort((a, b) => numeric(b.lastActivityAt) - numeric(a.lastActivityAt))
      const homeChat = allChats.find((chat) => chat.home)
      const nonHomeChats = allChats.filter((chat) => !chat.home).slice(0, 5)
      const chats = [...nonHomeChats, ...(homeChat ? [homeChat] : [])].sort(
        (a, b) => numeric(b.lastActivityAt) - numeric(a.lastActivityAt)
      )
      const chatList: SessionInventoryChat[] =
        chats.length > 0
          ? chats
          : [{ id: '', title: '', lastActivityAt: 0, home: true }]
      const workItems = (host.workItemsByBot[botName] ?? []).filter(
        (item) => !groupDrafts.has(trimString(item.sourceTitle))
      )
      const multipleChats = chatList.filter((chat) => !chat.home && chat.id).length > 1
      for (const chat of chatList) {
        let matchingItems = workItems
        if (chat.title) {
          const byTitle = workItems.filter((item) => trimString(item.sourceTitle) === chat.title)
          if (byTitle.length > 0) matchingItems = byTitle
          else if (chatList.length > 1) matchingItems = []
        }
        if (chatList.length === 1) matchingItems = workItems
        const itemNames = new Set<string>()
        for (const item of matchingItems) {
          const workspace = trimString(item.workspace)
          if (workspace) itemNames.add(workspace)
        }
        const itemRows: SessionInventoryWorktree[] = []
        if (itemNames.size > 0) {
          for (const name of itemNames) {
            for (const row of resolveWorkItemRows(rows, botRows, name)) {
              if (!itemRows.some((existing) => existing.worktreeId === row.worktreeId)) itemRows.push(row)
            }
          }
        }
        const baseRowMap = new Map<string, SessionInventoryWorktree>()
        for (const row of [...botRows, ...itemRows]) {
          if (row.botHome === true || isAnchorPath(row.path)) continue
          baseRowMap.set(row.worktreeId, row)
        }
        const baseRows = [...baseRowMap.values()]
        const paths = uniquePaths(baseRows.map((row) => row.path))
        const chatAgents = chat.id
          ? host.agents.filter((agent) => agent.orcaSessionId === chat.id)
          : []
        const homeAgents = botHomeRows.flatMap((row) => row.agents ?? [])
        const allBotAgents = [...chatAgents, ...host.agents.filter((agent) => botHomeRows.some((row) => row.worktreeId === agent.worktreeId)), ...homeAgents]
        const running = allBotAgents.some(agentIsRunning)
        const agentUpdatedAt = Math.max(
          0,
          ...chatAgents.map((agent) => numeric(agent.updatedAt)),
          ...homeAgents
            .filter((agent) => !chat.id || agent.orcaSessionId === chat.id)
            .map((agent) => numeric(agent.updatedAt))
        )
        const rowUpdatedAt = Math.max(0, ...baseRows.map((row) => numeric(row.lastActivityAt)))
        const updatedAt = Math.max(numeric(chat.lastActivityAt), agentUpdatedAt, rowUpdatedAt)
        const title = trimString(chat.title)
        const displayTitle = title && title.toLowerCase() !== 'home' ? title : null
        const label = `${host.hostLabel} · ${botName}${displayTitle ? ` · ${displayTitle}` : ''}`
        const key = `bot:${host.hostKey}:${encodeURIComponent(botName)}:${chat.id || 'home'}`
        choices.push({
          key,
          kind: 'bot-chat',
          hostKey: host.hostKey,
          hostId: host.hostId,
          hostLabel: host.hostLabel,
          environmentId: host.environmentId,
          botName,
          chatId: chat.id || null,
          chatTitle: displayTitle,
          baseWorkspaces: paths,
          scopeRoots: paths,
          activeWorktrees: paths,
          activeWorktreeIds: baseRows.map((row) => row.worktreeId),
          updatedAt,
          running,
          label,
          ...(multipleChats ? { ambiguousChat: true } : {})
        })
      }
    }
  }

  // Explicit scope-root choices (extraScopeRoots) so the picker can select a base
  // workspace or configured root even when no bot/chat association exists.
  for (const extra of extraScopeRoots) {
    const path = normalizeSessionPath(extra.path)
    if (!isSafeScopeRootPath(path)) continue
    if (extra.hostKey) {
      const host = inventories.find((entry) => entry.hostKey === extra.hostKey)
      const mapping = mappings.find((entry) => entry.hostKey === extra.hostKey) ?? null
      if (!host && !mapping) continue
      if (mapping && !filterRemoteRoots([path], mapping, extra.hostKey).length) continue
      const hostLabel = host?.hostLabel ?? mapping?.hostLabel ?? extra.hostKey
      const hostId = host?.hostId ?? mapping?.hostId ?? null
      choices.push({
        key: `root:${extra.hostKey}:${path}`,
        kind: 'scope-root',
        hostKey: extra.hostKey,
        hostId,
        hostLabel,
        environmentId: host?.environmentId ?? mapping?.environmentId ?? null,
        botName: null,
        chatId: null,
        chatTitle: null,
        baseWorkspaces: [path],
        scopeRoots: [path],
        activeWorktrees: [path],
        activeWorktreeIds: [],
        updatedAt: 0,
        running: false,
        label: `${hostLabel} · ${path}`
      })
      continue
    }
    for (const mapping of mappings) {
      if (!filterRemoteRoots([path], mapping, mapping.hostKey).length) continue
      const host = inventories.find((entry) => entry.hostKey === mapping.hostKey)
      choices.push({
        key: `root:${mapping.hostKey}:${path}`,
        kind: 'scope-root',
        hostKey: mapping.hostKey,
        hostId: mapping.hostId,
        hostLabel: host?.hostLabel ?? mapping.hostLabel ?? mapping.hostId,
        environmentId: host?.environmentId ?? mapping.environmentId ?? null,
        botName: null,
        chatId: null,
        chatTitle: null,
        baseWorkspaces: [path],
        scopeRoots: [path],
        activeWorktrees: [path],
        activeWorktreeIds: [],
        updatedAt: 0,
        running: false,
        label: `${host?.hostLabel ?? mapping.hostLabel ?? mapping.hostId} · ${path}`
      })
    }
  }

  choices.sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
    return a.label.localeCompare(b.label)
  })
  return choices
}

function choiceFromSession(
  choice: SessionChoice,
  source: ResolvedSession['source'],
  focusedWorkspaceId: string | null,
  extraScopeRoots: SessionScopeExtraRoot[],
  mappings: SessionMappingInfo[],
  choices: SessionChoice[]
): ResolvedSession {
  const mapping = mappings.find((entry) => entry.hostKey === choice.hostKey) ?? null
  let scopeRoots = choice.scopeRoots.slice()
  if (mapping) {
    scopeRoots = filterRemoteRoots(scopeRoots, mapping, choice.hostKey)
    for (const extra of extraScopeRoots) {
      if (extra.hostKey && extra.hostKey !== choice.hostKey) continue
      const filtered = filterRemoteRoots([extra.path], mapping, choice.hostKey)
      for (const root of filtered) {
        if (!scopeRoots.some((existing) => sessionPathEquals(existing, root))) scopeRoots.push(root)
      }
    }
  }
  const activeWorktrees = uniquePaths(choice.activeWorktrees)
  return {
    key: choice.key,
    source,
    hostKey: choice.hostKey,
    hostId: choice.hostId,
    hostLabel: choice.hostLabel,
    environmentId: choice.environmentId,
    botName: choice.botName,
    chatId: choice.chatId,
    chatTitle: choice.chatTitle,
    baseWorkspaces: uniquePaths(choice.baseWorkspaces),
    scopeRoots,
    activeWorktrees,
    activeWorktreeIds: choice.activeWorktreeIds.slice(),
    focusedWorkspaceId,
    choices,
    hint: null,
    ambiguousChat: Boolean(choice.ambiguousChat),
    groupName: choice.groupName ?? null,
    groupMembers: choice.groupMembers ? choice.groupMembers.slice() : [],
    groupHomePath: choice.groupHomePath ?? null,
    groupHomeWorktreeId: choice.groupHomeWorktreeId ?? null,
    groupActive: Boolean(choice.groupActive)
  }
}

function mostRecentChoice(choices: SessionChoice[]): SessionChoice | null {
  if (choices.length === 0) return null
  const botChoices = choices.filter((choice) => choice.kind === 'bot-chat')
  const pool = botChoices.length > 0 ? botChoices : choices
  return pool
    .slice()
    .sort((a, b) => {
      if (a.running !== b.running) return a.running ? -1 : 1
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
      return a.label.localeCompare(b.label)
    })[0]
}

function parseLegacyRemoteId(value: string): { repoId: string; path: string } | null {
  if (!value) return null
  const sep = value.indexOf('::/')
  if (sep <= 0) return null
  const path = normalizeSessionPath(value.slice(sep + 2))
  if (!path.startsWith('/')) return null
  return { repoId: value.slice(0, sep), path }
}

export function resolveSession(input: ResolveSessionInput): ResolvedSession {
  const mappings = input.mappings
  const extraRoots = input.extraScopeRoots ?? []
  const choices = buildSessionChoices(input.inventories, extraRoots, mappings, {
    now: input.now,
    windowMs: input.nowWindowMs
  })
  const focusedId = input.focusedWorkspaceId
  const emptyResult = (hint: string | null): ResolvedSession => ({
    key: null,
    source: 'fallback',
    hostKey: null,
    hostId: null,
    hostLabel: null,
    environmentId: null,
    botName: null,
    chatId: null,
    chatTitle: null,
    baseWorkspaces: [],
    scopeRoots: [],
    activeWorktrees: [],
    activeWorktreeIds: [],
    focusedWorkspaceId: focusedId,
    choices,
    hint,
    ambiguousChat: false
  })

  const selectedKey = trimString(input.selectedKey)
  if (selectedKey && selectedKey !== 'auto') {
    const selected = choices.find((choice) => choice.key === selectedKey)
    if (selected) {
      return choiceFromSession(
        selected,
        'selected',
        focusedId,
        extraRoots,
        mappings,
        choices
      )
    }
  }

  const allInventoryRows = input.inventories.flatMap((host) => host.worktrees)
  let focusedHostRow = focusedId
    ? allInventoryRows.find((row) => row.worktreeId === focusedId)
    : undefined
  if (!focusedHostRow && focusedId) {
    const parsedFocus = parseLegacyRemoteId(focusedId)
    if (parsedFocus) {
      focusedHostRow = allInventoryRows.find((row) => sessionPathEquals(row.path, parsedFocus.path))
    }
  }
  const localRow = focusedId
    ? input.localWorkspaceRows.find((row) => row.id === focusedId)
    : undefined
  const groupChoices = choices.filter((choice) => choice.kind === 'group-chat')
  const sortGroups = (groups: SessionChoice[]): SessionChoice[] =>
    groups.slice().sort((a, b) => {
      if (a.running !== b.running) return a.running ? -1 : 1
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
      return a.label.localeCompare(b.label)
    })
  const groupForHomeRow = (row: SessionInventoryWorktree): SessionChoice | null =>
    groupChoices.find(
      (group) =>
        (group.groupHomeWorktreeId && group.groupHomeWorktreeId === row.worktreeId) ||
        (group.groupHomePath && sessionPathEquals(group.groupHomePath, row.path))
    ) ?? null
  const groupForBot = (bot: string): SessionChoice | null => {
    if (!bot) return null
    const groups = groupChoices.filter((group) => (group.groupMembers ?? []).includes(bot))
    return sortGroups(groups)[0] ?? null
  }
  const activeGroups = sortGroups(groupChoices.filter((group) => group.groupActive))
  const focusedRowPath = focusedHostRow?.path ?? localRow?.path ?? ''
  const focusedActivity = Math.max(
    numeric(focusedHostRow?.lastActivityAt),
    numeric(localRow?.lastActivityAt),
    numeric(
      focusedRowPath
        ? allInventoryRows.find((row) => sessionPathEquals(row.path, focusedRowPath))?.lastActivityAt
        : null
    )
  )
  // Focused group home (the non-git bot-group anchor row) resolves directly to
  // that group session, never to the anchor as a repo or to an unrelated local repo.
  if (focusedHostRow && isGroupAnchorRow(focusedHostRow)) {
    const group = groupForHomeRow(focusedHostRow)
    if (group) {
      return choiceFromSession(group, 'readContext', focusedId, extraRoots, mappings, choices)
    }
  }
  if (localRow && localRow.kind === 'folder' && isBotHomePath(localRow.path)) {
    const group = groupChoices.find(
      (entry) => entry.groupHomePath && sessionPathEquals(entry.groupHomePath, localRow.path)
    )
    if (group) {
      return choiceFromSession(group, 'readContext', focusedId, extraRoots, mappings, choices)
    }
  }

  // Member bot home ids resolve to their group when the bot belongs to one.
  if (focusedHostRow && isBotHomePath(focusedHostRow.path) && !trimString(focusedHostRow.bot)) {
    const group = groupForHomeRow(focusedHostRow)
    if (group) {
      return choiceFromSession(group, 'readContext', focusedId, extraRoots, mappings, choices)
    }
  }
  const focusedBotHomeName = focusedHostRow
    ? trimString(focusedHostRow.bot) || botHomeNameFromPath(focusedHostRow.path) || ''
    : localRow && isBotHomePath(localRow.path)
      ? botHomeNameFromPath(localRow.path) || ''
      : ''
  if (focusedBotHomeName && isBotHomePath(focusedHostRow?.path ?? localRow?.path ?? '')) {
    const group = groupForBot(focusedBotHomeName)
    if (group) {
      return choiceFromSession(group, 'readContext', focusedId, extraRoots, mappings, choices)
    }
  }

  // When a group chat is live/active in Orca (its group-bot terminal/home is
  // attached and active recently), host workspace.readContext can still point at
  // the previously focused workspace (often an unrelated local repo). Prefer the
  // active group unless the focused workspace is a newer group/member workspace.
  if (activeGroups.length > 0) {
    const chosen = activeGroups[0]
    if (!focusedActivity || chosen.updatedAt >= focusedActivity) {
      return choiceFromSession(chosen, 'recent-active', focusedId, extraRoots, mappings, choices)
    }
  }

  if (focusedHostRow) {
    const host = input.inventories.find((entry) =>
      entry.worktrees.some((row) => row.worktreeId === focusedHostRow.worktreeId)
    )
    const hostKey = host?.hostKey ?? focusedHostRow.hostKey
    let botName = trimString(focusedHostRow.bot)
    if (!botName && (focusedHostRow.botHome === true || isBotHomePath(focusedHostRow.path))) {
      const botHomeRow = allInventoryRows.find(
        (row) =>
          (row.botHome === true || isBotHomePath(row.path)) &&
          (row.path === focusedHostRow.path || row.worktreeId === focusedHostRow.worktreeId)
      )
      botName = trimString(botHomeRow?.bot)
    }
    if (!botName) {
      const parentKey = trimString(focusedHostRow.lineageParentKey)
      if (parentKey) {
        const parent = allInventoryRows.find((row) => row.worktreeId === parentKey)
        botName = trimString(parent?.bot)
      }
    }
    if (!botName && localRow?.kind === 'folder' && isBotHomePath(localRow.path)) {
      const match = choices.find(
        (choice) =>
          choice.kind === 'bot-chat' &&
          choice.activeWorktreeIds.length === 0 &&
          choice.hostKey === 'local'
      )
      void match
    }
    if (botName) {
      const botChoices = choices.filter(
        (choice) => choice.kind === 'bot-chat' && choice.hostKey === hostKey && choice.botName === botName
      )
      if (botChoices.length > 0) {
        const chosen =
          botChoices.find((choice) => choice.running) ??
          botChoices
            .slice()
            .sort((a, b) => {
              if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
              return a.label.localeCompare(b.label)
            })[0]
        return choiceFromSession(chosen, 'readContext', focusedId, extraRoots, mappings, choices)
      }
    }
    const rowPath = normalizeSessionPath(focusedHostRow.path)
    if (rowPath && !isAnchorPath(rowPath)) {
      const mapping = mappings.find((entry) => entry.hostKey === hostKey) ?? null
      // A focused git worktree is not a bot/chat session with a parent scope root:
      // scan only that repository (not its sibling directories). Clean current
      // workspaces stay visible because focused records are always retained.
      const directRoots = mapping ? filterRemoteRoots([rowPath], mapping, hostKey) : [rowPath]
      const scopeRoots = uniquePaths(directRoots)
      return {
        key: null,
        source: 'readContext',
        hostKey,
        hostId: host?.hostId ?? mapping?.hostId ?? null,
        hostLabel: host?.hostLabel ?? mapping?.hostLabel ?? mapping?.hostId ?? null,
        environmentId: host?.environmentId ?? mapping?.environmentId ?? null,
        botName: null,
        chatId: null,
        chatTitle: null,
        baseWorkspaces: [rowPath],
        scopeRoots,
        activeWorktrees: [rowPath],
        activeWorktreeIds: [focusedHostRow.worktreeId],
        focusedWorkspaceId: focusedId,
        choices,
        hint: null,
        ambiguousChat: false
      }
    }
  }

  if (focusedId && !localRow) {
    const parsed = parseLegacyRemoteId(focusedId)
    if (parsed && isSafeScopeRootPath(parsed.path)) {
      const mapping = mappingForPath(mappings, null, parsed.path)
      if (mapping) {
        const host = input.inventories.find((entry) => entry.hostKey === mapping.hostKey)
        const roots = filterRemoteRoots([parsed.path], mapping, mapping.hostKey)
        return {
          key: null,
          source: 'readContext',
          hostKey: mapping.hostKey,
          hostId: mapping.hostId,
          hostLabel: host?.hostLabel ?? mapping.hostLabel ?? mapping.hostId,
          environmentId: host?.environmentId ?? mapping.environmentId ?? null,
          botName: null,
          chatId: null,
          chatTitle: null,
          baseWorkspaces: [parsed.path],
          scopeRoots: uniquePaths(roots),
          activeWorktrees: [parsed.path],
          activeWorktreeIds: [focusedId],
          focusedWorkspaceId: focusedId,
          choices,
          hint: null,
          ambiguousChat: false
        }
      }
    }
  }

  if (localRow && localRow.kind === 'worktree' && localRow.path && !isAnchorPath(localRow.path)) {
    const localPath = normalizeSessionPath(localRow.path)
    if (localPath) {
      return {
        key: null,
        source: 'readContext',
        hostKey: 'local',
        hostId: null,
        hostLabel: null,
        environmentId: null,
        botName: null,
        chatId: null,
        chatTitle: null,
        baseWorkspaces: [localPath],
        scopeRoots: [localPath],
        activeWorktrees: [localPath],
        activeWorktreeIds: [localRow.id],
        focusedWorkspaceId: focusedId,
        choices,
        hint: null,
        ambiguousChat: false
      }
    }
  }

  if (focusedHostRow || localRow) {
    // Focused local workspace without a bot association (or a non-git folder): keep
    // legacy focused/local behavior while still exposing session choices.
    return emptyResult(null)
  }

  // readContext did not match any local workspace or inventory row (for example a
  // remote bot chat whose focus is not visible locally). Default to the most
  // recent active session choice; the UI picker persists explicit choices.
  const recentGroup = focusedId ? sortGroups(groupChoices)[0] : null
  const recent = recentGroup ?? mostRecentChoice(choices)
  if (recent) {
    return choiceFromSession(recent, 'recent-active', focusedId, extraRoots, mappings, choices)
  }
  if (focusedId) {
    return emptyResult(
      '未识别到会话工作区：请选择会话/作用域根，或在插件设置 sessionScope.extraRoots 中配置远程 scope root'
    )
  }
  return emptyResult(null)
}

export type SessionRelevance = 'focused' | 'nested' | 'active' | 'session' | 'other' | 'recent'

export interface DiscoveredRepoRecord {
  hostKey: string
  hostId: string | null
  path: string
  canonicalRepoRoot: string
  commonGitDir: string
  name: string
  isLinkedWorktree: boolean
  isSubmodule: boolean
  branch: string | null
  head: string | null
  detached: boolean
  upstream: string | null
  ahead: number
  behind: number
  staged: number
  unstaged: number
  untracked: number
  conflicted: number
  total: number
  error?: string
  lastCommitAt: number | null
  lastRefCommitAt: number | null
  lastActivityAt: number | null
  scopeRoot?: string
  orcaWorkspaceId?: string | null
  orcaDisplayName?: string | null
  orcaRepoName?: string | null
  orcaLastActivityAt?: number | null
  workspaceKnown?: boolean
  focused?: boolean
  active?: boolean
}

export interface RepoGroupRecord {
  key: string
  hostKey: string
  hostId: string | null
  canonicalRepoRoot: string
  name: string
  path: string
  relevance: SessionRelevance
  totalChanges: number
  staged: number
  unstaged: number
  untracked: number
  conflicted: number
  lastActivityAt: number
  branchSummary: string
  worktrees: DiscoveredRepoRecord[]
}

export interface RepoClassification {
  main: RepoGroupRecord[]
  otherDirty: RepoGroupRecord[]
  otherRecent: RepoGroupRecord[]
  truncated: boolean
}

export function classifyDiscoveredRepos(
  records: DiscoveredRepoRecord[],
  options: {
    now: number
    windowMs: number
    maxRepos: number
    focusedPaths?: string[]
    activePaths?: string[]
  }
): RepoClassification {
  const focusedSet = new Set((options.focusedPaths ?? []).map((path) => normalizedComparePath(path)))
  const activeSet = new Set((options.activePaths ?? []).map((path) => normalizedComparePath(path)))
  const groups = new Map<string, DiscoveredRepoRecord[]>()
  const recordPaths = new Set(records.map((record) => normalizedComparePath(record.path)))
  for (const record of records) {
    const key = `${record.hostKey}\u0000${normalizedComparePath(record.canonicalRepoRoot)}`
    const list = groups.get(key) ?? []
    list.push(record)
    groups.set(key, list)
  }
  const result: RepoGroupRecord[] = []
  for (const [groupKey, list] of groups) {
    const worktrees = list.slice().sort((a, b) => {
      if (a.isLinkedWorktree !== b.isLinkedWorktree) return a.isLinkedWorktree ? 1 : -1
      if (a.isSubmodule !== b.isSubmodule) return a.isSubmodule ? 1 : -1
      return a.path.localeCompare(b.path)
    })
    const mainWorktree =
      worktrees.find((record) => !record.isLinkedWorktree) ?? worktrees[0]
    const first = worktrees[0]
    const totalChanges = worktrees.reduce((sum, record) => sum + (record.total || 0), 0)
    const staged = worktrees.reduce((sum, record) => sum + (record.staged || 0), 0)
    const unstaged = worktrees.reduce((sum, record) => sum + (record.unstaged || 0), 0)
    const untracked = worktrees.reduce((sum, record) => sum + (record.untracked || 0), 0)
    const conflicted = worktrees.reduce((sum, record) => sum + (record.conflicted || 0), 0)
    let lastActivityAt = 0
    let isFocused = false
    let isActive = false
    let isNested = false
    for (const record of worktrees) {
      const activity = Math.max(
        record.lastActivityAt ?? 0,
        record.lastRefCommitAt ?? 0,
        record.lastCommitAt ?? 0
      )
      if (activity > lastActivityAt) lastActivityAt = activity
      if (focusedSet.has(normalizedComparePath(record.path)) || record.focused === true) isFocused = true
      if (activeSet.has(normalizedComparePath(record.path)) || record.active === true) isActive = true
      const recordPath = normalizedComparePath(record.path)
      const insideAny = (paths: Set<string>): boolean => {
        for (const parent of paths) {
          if (recordPath !== parent && recordPath.startsWith(parent + '/') && recordPaths.has(parent)) {
            return true
          }
        }
        return false
      }
      if (insideAny(focusedSet) || insideAny(activeSet)) isNested = true
    }
    let relevance: SessionRelevance | null = null
    const hasBranch = worktrees.some((record) => Boolean(record.branch))
    if (isFocused) relevance = 'focused'
    else if (isNested) relevance = 'nested'
    else if (isActive) relevance = 'active'
    else if (lastActivityAt >= options.now - options.windowMs) {
      if (totalChanges > 0) relevance = 'session'
      else if (hasBranch) relevance = 'recent'
    }
    else if (totalChanges > 0) relevance = 'other'
    if (!relevance) continue
    const branches = [...new Set(worktrees.map((record) => record.branch).filter((b): b is string => Boolean(b)))]
    const mainBranch = mainWorktree?.branch ?? null
    const branchSummary = mainBranch
      ? branches.length > 1
        ? `${mainBranch} (+${branches.length - 1})`
        : mainBranch
      : branches[0] ?? ''
    const name = mainWorktree ? displayRepoName(mainWorktree) : first.name
    const canonicalRepoRoot = mainWorktree?.canonicalRepoRoot ?? first.canonicalRepoRoot
    result.push({
      key: `${first.hostKey}::${normalizeSessionPath(canonicalRepoRoot)}`,
      hostKey: first.hostKey,
      hostId: mainWorktree?.hostId ?? first.hostId ?? null,
      canonicalRepoRoot: normalizeSessionPath(canonicalRepoRoot),
      name,
      path: mainWorktree?.path ?? first.path,
      relevance,
      totalChanges,
      staged,
      unstaged,
      untracked,
      conflicted,
      lastActivityAt,
      branchSummary,
      worktrees
    })
    void groupKey
  }
  const rank: Record<SessionRelevance, number> = {
    focused: 0,
    nested: 1,
    active: 2,
    session: 3,
    other: 4,
    recent: 5
  }
  const compare = (a: RepoGroupRecord, b: RepoGroupRecord): number => {
    if (rank[a.relevance] !== rank[b.relevance]) return rank[a.relevance] - rank[b.relevance]
    if (b.lastActivityAt !== a.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
    if (b.totalChanges !== a.totalChanges) return b.totalChanges - a.totalChanges
    return a.name.localeCompare(b.name)
  }
  const mainAll = result
    .filter((group) => group.relevance !== 'other' && group.relevance !== 'recent')
    .sort(compare)
  const otherAll = result.filter((group) => group.relevance === 'other').sort(compare)
  const recentAll = result.filter((group) => group.relevance === 'recent').sort(compare)
  const main = mainAll.slice(0, options.maxRepos)
  const truncated = mainAll.length > main.length
  return {
    main,
    otherDirty: otherAll.slice(0, Math.max(options.maxRepos * 4, 200)),
    otherRecent: recentAll.slice(0, Math.max(options.maxRepos * 4, 200)),
    truncated
  }
}

function displayRepoName(record: DiscoveredRepoRecord): string {
  const repoPath = normalizeSessionPath(record.path)
  const scopeRoot = normalizeSessionPath(record.scopeRoot ?? '')
  if (scopeRoot && sessionPathInside(repoPath, scopeRoot) && !sessionPathEquals(repoPath, scopeRoot)) {
    const relative = repoPath.slice(scopeRoot.length).replace(/^\/+/, '')
    if (relative) return relative
  }
  if (record.orcaRepoName) return record.orcaRepoName
  return record.name || repoPath.split('/').filter(Boolean).pop() || repoPath
}
