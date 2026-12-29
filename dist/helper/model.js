"use strict";
// Shared data model and pure helpers for the Git Graph plugin.
// No host or Node imports here so the helpers can be unit tested directly.
Object.defineProperty(exports, "__esModule", { value: true });
exports.EMOJI_SHORTCODES = void 0;
exports.repoKeyOf = repoKeyOf;
exports.shortBranch = shortBranch;
exports.groupWorkspaces = groupWorkspaces;
exports.assignLanes = assignLanes;
exports.parsePorcelainStatus = parsePorcelainStatus;
exports.statusLabel = statusLabel;
exports.statusBadge = statusBadge;
exports.splitChanges = splitChanges;
exports.parseAheadBehind = parseAheadBehind;
exports.compareGraphRefs = compareGraphRefs;
exports.sortGraphRefs = sortGraphRefs;
exports.collectRefs = collectRefs;
exports.parseStashList = parseStashList;
exports.parseNameStatusZ = parseNameStatusZ;
exports.parseRemotes = parseRemotes;
exports.parseBranchRefs = parseBranchRefs;
exports.emojify = emojify;
exports.commitTypePrefix = commitTypePrefix;
exports.formatShortHash = formatShortHash;
exports.isLocalHostId = isLocalHostId;
exports.remoteHostNotice = remoteHostNotice;
exports.filterWorkspacesForScope = filterWorkspacesForScope;
function repoKeyOf(hostId, projectId) {
    return `${hostId ?? ''}::${projectId}`;
}
function shortBranch(branch) {
    if (!branch)
        return null;
    return branch.replace(/^refs\/heads\//, '');
}
function normPath(p) {
    return p.replace(/\\/g, '/').replace(/\/+$/, '');
}
function groupWorkspaces(workspaces, projects, focusedWorkspaceId) {
    const projectById = new Map();
    for (const p of projects)
        projectById.set(p.id, p);
    const repos = new Map();
    for (const w of workspaces) {
        if (w.kind !== 'worktree')
            continue;
        const pid = w.projectId;
        if (!pid)
            continue;
        const proj = projectById.get(pid);
        if (!proj || proj.kind !== 'git')
            continue;
        const key = repoKeyOf(w.hostId, pid);
        let repo = repos.get(key);
        if (!repo) {
            repo = {
                key,
                projectId: pid,
                name: proj.name,
                hostId: w.hostId,
                path: proj.path,
                main: null,
                worktrees: []
            };
            repos.set(key, repo);
        }
        const isMain = normPath(w.path) === normPath(proj.path);
        const entry = {
            id: w.id,
            name: w.name,
            path: w.path,
            branch: shortBranch(w.branch),
            isMain,
            isActive: w.id === focusedWorkspaceId,
            hostId: w.hostId,
            state: w.status?.state ?? null,
            repoKey: key
        };
        if (isMain)
            repo.main = entry;
        repo.worktrees.push(entry);
    }
    const list = [...repos.values()];
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const repo of list) {
        repo.worktrees.sort((a, b) => {
            if (a.isMain !== b.isMain)
                return a.isMain ? -1 : 1;
            return a.name.localeCompare(b.name);
        });
    }
    return list;
}
/** Rough O(n) lane assignment kept for callers that do not use the VSCode layout. */
function assignLanes(commits) {
    const lanes = [];
    for (const commit of commits) {
        let idx = lanes.indexOf(commit.hash);
        if (idx === -1) {
            idx = lanes.length;
            lanes.push(commit.hash);
        }
        commit.lane = idx;
        const parents = commit.parents;
        if (parents.length === 0) {
            lanes.splice(idx, 1);
        }
        else {
            lanes[idx] = parents[0];
            for (let i = 1; i < parents.length; i++) {
                if (!lanes.includes(parents[i]))
                    lanes.push(parents[i]);
            }
        }
    }
    return commits;
}
/**
 * Parses `git status --porcelain=v1 -z` output.
 * Rename/copy entries carry the new path first, then the original path as the next NUL field.
 */
function parsePorcelainStatus(raw) {
    const items = [];
    const parts = raw.split('\0');
    for (let i = 0; i < parts.length; i++) {
        const entry = parts[i];
        if (!entry || entry.length < 3)
            continue;
        const index = entry[0] ?? ' ';
        const worktree = entry[1] ?? ' ';
        const path = entry.slice(3);
        if (!path)
            continue;
        const item = { path, index, worktree };
        if (index === 'R' || index === 'C' || worktree === 'R' || worktree === 'C') {
            const orig = parts[i + 1];
            if (orig) {
                item.origPath = orig;
                i++;
            }
        }
        items.push(item);
    }
    return items;
}
const STATUS_LABELS = {
    U: 'Untracked',
    M: 'Modified',
    A: 'Added',
    D: 'Deleted',
    R: 'Renamed',
    C: 'Copied',
    T: 'Type Changed',
    '?': 'Untracked'
};
function statusLabel(code) {
    return STATUS_LABELS[code] ?? 'Modified';
}
/** Badge shown in the Source Control file tree. */
function statusBadge(item, staged) {
    if (item.index === '?' || item.worktree === '?')
        return { code: 'U', label: 'Untracked' };
    const raw = staged ? item.index : item.worktree;
    const letter = (raw || 'M').trim() || 'M';
    return { code: letter, label: statusLabel(letter) };
}
function splitChanges(changes) {
    const staged = [];
    const unstaged = [];
    for (const change of changes) {
        const isUntracked = change.index === '?' || change.worktree === '?';
        if (isUntracked) {
            unstaged.push(change);
            continue;
        }
        if (change.index !== ' ' && change.index !== '!')
            staged.push(change);
        if (change.worktree !== ' ' && change.worktree !== '!')
            unstaged.push(change);
    }
    return { staged, unstaged };
}
/** `git rev-list --left-right --count HEAD...@{upstream}` prints `<ahead>\t<behind>`. */
function parseAheadBehind(raw) {
    const parts = raw.trim().split(/\s+/);
    const ahead = Number(parts[0] ?? '0');
    const behind = Number(parts[1] ?? '0');
    return {
        ahead: Number.isFinite(ahead) && ahead > 0 ? ahead : 0,
        behind: Number.isFinite(behind) && behind > 0 ? behind : 0
    };
}
const REF_ORDER = { head: 0, branch: 1, remote: 2, tag: 3, stash: 4 };
function compareGraphRefs(a, b) {
    const order = REF_ORDER[a.type] - REF_ORDER[b.type];
    if (order !== 0)
        return order;
    return a.name.localeCompare(b.name);
}
function sortGraphRefs(refs) {
    return [...refs].sort(compareGraphRefs);
}
/** Parses `git for-each-ref` with `%(objectname) %(refname) %(*objectname) %(*objecttype)` lines. */
function collectRefs(raw, colorFor) {
    const map = new Map();
    for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        const parts = trimmed.split(' ');
        const objectname = parts[0];
        const refname = parts[1];
        const deref = parts[2] ?? '';
        const derefType = parts[3] ?? '';
        if (!objectname || !refname)
            continue;
        if (refname === 'refs/remotes/origin/HEAD' || refname.endsWith('/HEAD')) {
            if (refname.startsWith('refs/remotes/'))
                continue;
        }
        let kind = null;
        if (refname.startsWith('refs/heads/')) {
            kind = { type: 'branch', name: refname.slice('refs/heads/'.length), fullName: refname };
        }
        else if (refname.startsWith('refs/remotes/')) {
            kind = { type: 'remote', name: refname.slice('refs/remotes/'.length), fullName: refname };
        }
        else if (refname.startsWith('refs/tags/')) {
            kind = { type: 'tag', name: refname.slice('refs/tags/'.length), fullName: refname };
        }
        else if (refname === 'refs/stash') {
            kind = { type: 'stash', name: 'stash@{0}', fullName: refname };
        }
        if (!kind)
            continue;
        // Annotated tags: the dereferenced commit is the ref's peeled object name.
        let hash = objectname;
        if (kind.type === 'tag') {
            if (derefType === 'commit' && deref)
                hash = deref;
            else if (deref && derefType !== 'tag')
                hash = deref;
        }
        const list = map.get(hash) ?? [];
        list.push({ name: kind.name, type: kind.type, color: colorFor(kind.name), fullName: kind.fullName });
        map.set(hash, list);
    }
    return map;
}
/** Parses `git stash list --format=%H%x00%gd%x00%s%x00%ct` output. */
function parseStashList(raw) {
    const out = [];
    for (const line of raw.split('\n')) {
        if (!line.trim())
            continue;
        const fields = line.split('\0');
        const hash = fields[0] ?? '';
        const name = fields[1] ?? '';
        if (!hash || !name)
            continue;
        const ct = Number(fields[3] ?? '0');
        out.push({
            hash,
            name,
            subject: fields[2] ?? '',
            date: ct > 0 ? ct * 1000 : null
        });
    }
    return out;
}
/** Parses `git diff --name-status -z` output. */
function parseNameStatusZ(raw) {
    const files = [];
    const parts = raw.split('\0');
    for (let i = 0; i < parts.length; i++) {
        const statusToken = parts[i];
        if (!statusToken)
            continue;
        const status = statusToken[0] ?? 'M';
        if (status === 'R' || status === 'C') {
            const oldPath = parts[i + 1];
            const newPath = parts[i + 2];
            if (!oldPath || !newPath)
                break;
            files.push({ status, oldPath, path: newPath });
            i += 2;
        }
        else {
            const filePath = parts[i + 1];
            if (!filePath)
                break;
            files.push({ status, path: filePath });
            i += 1;
        }
    }
    return files;
}
/** Parses `git remote -v` output into unique remotes. */
function parseRemotes(raw) {
    const byName = new Map();
    for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        const match = /^(\S+)\t(.+?)\s+\((fetch|push)\)$/.exec(trimmed);
        if (!match)
            continue;
        const name = match[1];
        const url = match[2];
        const kind = match[3];
        let info = byName.get(name);
        if (!info) {
            info = { name, url };
            byName.set(name, info);
        }
        if (kind === 'fetch')
            info.url = url;
        else if (url !== info.url)
            info.pushUrl = url;
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
/** Parses `git for-each-ref --format=%(refname)` output into branch/tag choices. */
function parseBranchRefs(raw, currentBranch) {
    const locals = [];
    const remotes = [];
    const tags = [];
    for (const line of raw.split('\n')) {
        const ref = line.trim();
        if (!ref)
            continue;
        if (ref.startsWith('refs/heads/')) {
            const name = ref.slice('refs/heads/'.length);
            locals.push({ name, type: 'local', current: name === currentBranch });
        }
        else if (ref.startsWith('refs/remotes/')) {
            const name = ref.slice('refs/remotes/'.length);
            if (name.endsWith('/HEAD'))
                continue;
            remotes.push({ name, type: 'remote' });
        }
        else if (ref.startsWith('refs/tags/')) {
            tags.push({ name: ref.slice('refs/tags/'.length), type: 'tag' });
        }
    }
    locals.sort((a, b) => a.name.localeCompare(b.name));
    remotes.sort((a, b) => a.name.localeCompare(b.name));
    tags.sort((a, b) => a.name.localeCompare(b.name));
    return [...locals, ...remotes, ...tags];
}
/** Common GitHub-style emoji shortcodes used in commit messages. */
exports.EMOJI_SHORTCODES = {
    '+1': '👍',
    '-1': '👎',
    alien: '👽',
    art: '🎨',
    bug: '🐛',
    bulb: '💡',
    chart: '📊',
    check: '✅',
    'checkered_flag': '🏁',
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
};
function emojify(text) {
    if (!text || text.indexOf(':') === -1)
        return text;
    return text.replace(/:([a-z0-9_+-]+):/gi, (full, code) => {
        const emoji = exports.EMOJI_SHORTCODES[code] ?? exports.EMOJI_SHORTCODES[code.toLowerCase()];
        return emoji ?? full;
    });
}
/** Short label for commit type: merge commits get 🔀, reverts get ⏪. */
function commitTypePrefix(commit) {
    const subject = commit.subject.trim();
    if (commit.parents.length > 1)
        return subject.startsWith('🔀') ? '' : '🔀 ';
    if (/^revert(\(|:|\s|$)/i.test(subject) || /^Revert "/.test(subject) || /^revert\b/i.test(subject)) {
        return subject.startsWith('⏪') ? '' : '⏪ ';
    }
    return '';
}
function formatShortHash(hash, length = 8) {
    return hash.slice(0, length);
}
function isLocalHostId(hostId) {
    return !hostId || hostId === 'local' || hostId === 'null';
}
function remoteHostNotice(hostId) {
    const host = hostId && hostId !== 'null' ? hostId : 'remote';
    return `此工作区由 ${host} 托管，请在 ${host} 的 Orca 安装并启用 git-graph（当前 Orca 版本暂不支持跨主机插件 UI）`;
}
function normHostId(hostId) {
    if (!hostId || hostId === 'null')
        return '';
    return hostId;
}
function normComparePath(value) {
    return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
function pathInside(child, parent) {
    const childPath = normComparePath(child);
    const parentPath = normComparePath(parent);
    if (!childPath || !parentPath)
        return false;
    return childPath === parentPath || childPath.startsWith(parentPath + '/');
}
/**
 * Scopes the full workspace list to the current Orca context:
 * - explicit repoKey / projectId / workspaceId
 * - the focused workspace's git project and all of its worktrees (main pinned first later)
 * - git projects contained inside a focused folder workspace
 * - otherwise git worktrees with active workers ("worker-related worktrees")
 */
function filterWorkspacesForScope(workspaces, projects, options = {}) {
    const projectById = new Map();
    for (const project of projects)
        projectById.set(project.id, project);
    const gitWorktrees = workspaces.filter((workspace) => workspace.kind === 'worktree' &&
        workspace.projectId &&
        projectById.get(workspace.projectId)?.kind === 'git');
    const gitProjects = projects.filter((project) => project.kind === 'git');
    const projectKey = (workspace) => `${normHostId(workspace.hostId)}::${workspace.projectId ?? ''}`;
    const selectByKeys = (keys, mode) => {
        if (keys.size === 0)
            return { workspaces: [], projects: [], mode: 'none' };
        const selected = gitWorktrees.filter((workspace) => keys.has(projectKey(workspace)));
        if (selected.length === 0)
            return { workspaces: [], projects: [], mode: 'none' };
        const projectIds = new Set(selected.map((workspace) => workspace.projectId));
        return {
            workspaces: selected,
            projects: projects.filter((project) => projectIds.has(project.id)),
            mode
        };
    };
    if (options.scope === 'all') {
        return { workspaces: gitWorktrees, projects: gitProjects, mode: 'all' };
    }
    if (options.repoKey) {
        const sep = options.repoKey.indexOf('::');
        const host = sep >= 0 ? options.repoKey.slice(0, sep) : '';
        const projectId = sep >= 0 ? options.repoKey.slice(sep + 2) : options.repoKey;
        return selectByKeys(new Set([`${normHostId(host)}::${projectId}`]), 'explicit');
    }
    if (options.projectId) {
        const keys = new Set();
        for (const workspace of gitWorktrees) {
            if (workspace.projectId !== options.projectId)
                continue;
            if (options.hostId !== undefined && normHostId(workspace.hostId) !== normHostId(options.hostId)) {
                continue;
            }
            keys.add(projectKey(workspace));
        }
        return selectByKeys(keys, 'explicit');
    }
    const targetId = options.workspaceId || options.focusedWorkspaceId || undefined;
    if (targetId) {
        const row = workspaces.find((workspace) => workspace.id === targetId);
        if (row) {
            if (row.kind === 'worktree' && row.projectId) {
                const scoped = selectByKeys(new Set([`${normHostId(row.hostId)}::${row.projectId}`]), 'project');
                if (scoped.workspaces.length > 0)
                    return scoped;
            }
            else if (row.kind === 'folder' && row.path) {
                const keys = new Set();
                for (const workspace of gitWorktrees) {
                    if (pathInside(workspace.path, row.path)) {
                        keys.add(projectKey(workspace));
                        continue;
                    }
                    const project = workspace.projectId ? projectById.get(workspace.projectId) : undefined;
                    if (project && pathInside(project.path, row.path))
                        keys.add(projectKey(workspace));
                }
                const scoped = selectByKeys(keys, 'folder');
                if (scoped.workspaces.length > 0)
                    return scoped;
            }
        }
    }
    const workingKeys = new Set();
    for (const workspace of gitWorktrees) {
        const state = workspace.status?.state;
        if (state === 'working' || state === 'permission')
            workingKeys.add(projectKey(workspace));
    }
    if (workingKeys.size > 0) {
        const scoped = selectByKeys(workingKeys, 'working');
        if (scoped.workspaces.length > 0)
            return scoped;
    }
    // Owner often works in a bot/chat folder workspace while workers are idle
    // between turns. In that case keep the most recently active git project so
    // Source Control still shows the relevant worker repo instead of an empty list.
    let recent = null;
    let recentActivity = 0;
    for (const workspace of gitWorktrees) {
        const activity = workspace.status?.lastActivityAt;
        if (typeof activity !== 'number' || !Number.isFinite(activity))
            continue;
        if (activity > recentActivity) {
            recent = workspace;
            recentActivity = activity;
        }
    }
    if (recent && recentActivity > 0) {
        const scoped = selectByKeys(new Set([projectKey(recent)]), 'recent');
        if (scoped.workspaces.length > 0)
            return scoped;
    }
    return { workspaces: [], projects: [], mode: 'none' };
}
