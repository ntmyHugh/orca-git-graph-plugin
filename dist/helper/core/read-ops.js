"use strict";
// Shared read-only git logic used by both the local core (through
// ExecutionHost) and the remote helper engine. Pure after the injected backend:
// no child_process/fs imports here, so the helper can compile it standalone.
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.ORCA_RESPONSE_MAX_BYTES = exports.GRAPH_DATA_MAX_BYTES = exports.SC_DATA_MAX_BYTES = exports.SC_DATA_MAX_LIMIT = exports.SC_DATA_DEFAULT_LIMIT = exports.DEFAULT_LIMIT = void 0;
exports.countScChanges = countScChanges;
exports.scDataTotalChanges = scDataTotalChanges;
exports.capScDataPage = capScDataPage;
exports.capGraphDataPayload = capGraphDataPayload;
exports.capFileDiffForResponse = capFileDiffForResponse;
exports.capCommitDetailForResponse = capCommitDetailForResponse;
exports.capCompareForResponse = capCompareForResponse;
exports.scDataWithError = scDataWithError;
exports.graphDataWithError = graphDataWithError;
exports.readScData = readScData;
exports.readStashes = readStashes;
exports.readGraphData = readGraphData;
exports.statsOf = statsOf;
exports.applyPatchFileStats = applyPatchFileStats;
exports.readCommitDetail = readCommitDetail;
exports.readCompare = readCompare;
exports.readRefsContaining = readRefsContaining;
exports.readBranches = readBranches;
exports.readRemotes = readRemotes;
exports.readTagDetail = readTagDetail;
exports.resolveInRepo = resolveInRepo;
exports.readFileDiff = readFileDiff;
exports.capFileDiff = capFileDiff;
const path = __importStar(require("node:path"));
const model_1 = require("../model");
const graph_layout_1 = require("../graph-layout");
const helper_protocol_1 = require("./helper-protocol");
exports.DEFAULT_LIMIT = 100;
exports.SC_DATA_DEFAULT_LIMIT = 500;
exports.SC_DATA_MAX_LIMIT = 1000;
exports.SC_DATA_MAX_BYTES = 512 * 1024;
exports.GRAPH_DATA_MAX_BYTES = 512 * 1024;
/** Keep worker handler responses safely under Orca's 1 MB plugin response limit. */
exports.ORCA_RESPONSE_MAX_BYTES = 768 * 1024;
function clampInt(value, fallback, min, max) {
    const num = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
    return Math.max(min, Math.min(max, num));
}
function byteLengthOfJson(value) {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
}
function countScChanges(changes) {
    let staged = 0;
    let unstaged = 0;
    let untracked = 0;
    let conflicted = 0;
    for (const item of changes) {
        const index = item.index || ' ';
        const worktree = item.worktree || ' ';
        if (index === '?' || worktree === '?') {
            untracked++;
            continue;
        }
        const code = `${index}${worktree}`;
        const isConflict = index === 'U' ||
            worktree === 'U' ||
            code === 'AA' ||
            code === 'DD' ||
            code === 'AU' ||
            code === 'UA' ||
            code === 'DU' ||
            code === 'UD';
        if (isConflict) {
            conflicted++;
            continue;
        }
        if (index !== ' ' && index !== '!')
            staged++;
        if (worktree !== ' ' && worktree !== '!')
            unstaged++;
    }
    return { staged, unstaged, untracked, conflicted, total: changes.length };
}
function scDataTotalChanges(data) {
    if (typeof data.totalChanges === 'number' && Number.isFinite(data.totalChanges)) {
        return Math.max(0, Math.floor(data.totalChanges));
    }
    if (data.counts && typeof data.counts.total === 'number' && Number.isFinite(data.counts.total)) {
        return Math.max(0, Math.floor(data.counts.total));
    }
    return Array.isArray(data.changes) ? data.changes.length : 0;
}
/**
 * Paginates/caps an ScData payload under the plugin response budget.
 * Accepts either a full unpaginated changes list (data.offset undefined) or a
 * page already returned by the helper (data.offset defined); counts/total are
 * preserved from full status parsing so the UI can show the real total.
 */
function capScDataPage(data, options = {}) {
    const all = Array.isArray(data.changes) ? data.changes : [];
    const dataHasOffset = typeof data.offset === 'number' && Number.isFinite(data.offset) && data.offset >= 0;
    const requestedOffset = clampInt(options.offset ?? data.offset ?? 0, 0, 0, 1_000_000_000);
    const effectiveOffset = dataHasOffset ? Math.floor(data.offset) : requestedOffset;
    const total = scDataTotalChanges(data);
    const counts = data.counts
        ? { ...data.counts, total: data.counts.total ?? total }
        : { ...countScChanges(all), total };
    const limit = clampInt(options.limit ?? data.limit ?? exports.SC_DATA_DEFAULT_LIMIT, exports.SC_DATA_DEFAULT_LIMIT, 1, exports.SC_DATA_MAX_LIMIT);
    const maxBytes = clampInt(options.maxBytes, exports.SC_DATA_MAX_BYTES, 1024, exports.SC_DATA_MAX_BYTES);
    let changes = dataHasOffset ? all.slice() : all.slice(effectiveOffset);
    let truncated = Boolean(data.truncated);
    if (changes.length > limit) {
        changes = changes.slice(0, limit);
        truncated = true;
    }
    const finish = () => {
        const next = effectiveOffset + changes.length;
        const hasMore = next < total;
        return {
            ...data,
            changes,
            totalChanges: total,
            counts,
            truncated: truncated || hasMore,
            offset: effectiveOffset,
            limit,
            nextOffset: hasMore ? next : null
        };
    };
    let result = finish();
    let size = byteLengthOfJson(result);
    while (size > maxBytes && changes.length > 0) {
        const remove = Math.max(1, Math.ceil(changes.length / 4));
        changes = changes.slice(0, Math.max(0, changes.length - remove));
        truncated = true;
        result = finish();
        size = byteLengthOfJson(result);
    }
    if (changes.length === 0 && size > maxBytes) {
        result = {
            ...result,
            changes: [],
            truncated: true,
            nextOffset: effectiveOffset < total ? effectiveOffset : null
        };
    }
    return result;
}
function capGraphDataPayload(data, maxBytes = exports.GRAPH_DATA_MAX_BYTES) {
    const result = { ...data, commits: Array.isArray(data.commits) ? data.commits.slice() : [] };
    let size = byteLengthOfJson(result);
    while (size > maxBytes && result.commits.length > 0) {
        result.commits = result.commits.slice(0, Math.max(0, result.commits.length - Math.max(1, Math.ceil(result.commits.length / 4))));
        result.truncated = true;
        size = byteLengthOfJson(result);
    }
    return result;
}
function capUtf8Bytes(value, maxBytes) {
    if (value === null || value === undefined)
        return { value: null, truncated: false };
    const buffer = Buffer.from(value, 'utf8');
    if (buffer.length <= maxBytes)
        return { value, truncated: false };
    return { value: buffer.subarray(0, maxBytes).toString('utf8'), truncated: true };
}
function capFileDiffForResponse(diff, maxBytes = exports.ORCA_RESPONSE_MAX_BYTES) {
    if (byteLengthOfJson(diff) <= maxBytes)
        return diff;
    let textBudget = Math.floor(maxBytes / 4);
    let patchBudget = Math.floor(maxBytes / 2);
    let result = capFileDiff(diff, textBudget, patchBudget);
    while (byteLengthOfJson(result) > maxBytes && (textBudget > 256 || patchBudget > 512)) {
        textBudget = Math.max(256, Math.floor(textBudget / 2));
        patchBudget = Math.max(512, Math.floor(patchBudget / 2));
        result = capFileDiff(result, textBudget, patchBudget);
    }
    if (byteLengthOfJson(result) > maxBytes) {
        result = { ...capFileDiff(result, 256, 512), truncated: true };
    }
    return result;
}
function capCommitDetailForResponse(detail, maxBytes = exports.ORCA_RESPONSE_MAX_BYTES) {
    let result = { ...detail };
    if (result.files.length > 1000) {
        result = { ...result, files: result.files.slice(0, 1000), filesTruncated: true };
    }
    if (byteLengthOfJson(result) <= maxBytes)
        return result;
    let budget = Math.max(512, Math.floor(maxBytes / 2));
    while (budget >= 512) {
        const patch = capUtf8Bytes(result.patch, budget);
        result = { ...result, patch: patch.value ?? '', patchTruncated: result.patchTruncated || patch.truncated };
        if (byteLengthOfJson(result) <= maxBytes)
            return result;
        budget = Math.floor(budget / 2);
    }
    const patch = capUtf8Bytes(result.patch, 512);
    return {
        ...result,
        patch: patch.value ?? '',
        patchTruncated: true,
        files: result.files.slice(0, 1000),
        ...(result.filesTruncated ? { filesTruncated: true } : {})
    };
}
function capCompareForResponse(compare, maxBytes = exports.ORCA_RESPONSE_MAX_BYTES) {
    let result = { ...compare };
    if (result.files.length > 1000) {
        result = { ...result, files: result.files.slice(0, 1000), filesTruncated: true };
    }
    if (byteLengthOfJson(result) <= maxBytes)
        return result;
    let budget = Math.max(512, Math.floor(maxBytes / 2));
    while (budget >= 512) {
        const patch = capUtf8Bytes(result.patch, budget);
        result = { ...result, patch: patch.value ?? '', patchTruncated: result.patchTruncated || patch.truncated };
        if (byteLengthOfJson(result) <= maxBytes)
            return result;
        budget = Math.floor(budget / 2);
    }
    const patch = capUtf8Bytes(result.patch, 512);
    return {
        ...result,
        patch: patch.value ?? '',
        patchTruncated: true,
        files: result.files.slice(0, 1000),
        ...(result.filesTruncated ? { filesTruncated: true } : {})
    };
}
function hashString(value) {
    let hash = 0;
    for (let i = 0; i < value.length; i++) {
        hash = (hash * 31 + value.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
}
function colorFor(name) {
    return graph_layout_1.GRAPH_COLORS[hashString(name) % graph_layout_1.GRAPH_COLORS.length];
}
function refsForHashMap(raw) {
    return (0, model_1.collectRefs)(raw, colorFor);
}
async function gitSafe(backend, args) {
    try {
        return await backend.git(args);
    }
    catch (error) {
        return {
            code: -1,
            stdout: '',
            stderr: error instanceof Error ? error.message : String(error)
        };
    }
}
function scDataWithError(repoKey, repoPath, repoName, error) {
    const base = {
        repoKey,
        path: repoPath,
        branch: null,
        detached: false,
        head: null,
        changes: [],
        upstream: null,
        ahead: 0,
        behind: 0,
        error
    };
    if (repoName)
        base.repoName = repoName;
    return base;
}
function graphDataWithError(repoKey, repoName, repoPath, error) {
    return {
        repoKey,
        repoName,
        path: repoPath,
        branch: null,
        detached: false,
        commits: [],
        truncated: false,
        uncommitted: { count: 0, date: null },
        error
    };
}
async function headInfo(backend) {
    const branchRaw = await gitSafe(backend, ['symbolic-ref', '--short', '-q', 'HEAD']);
    const branch = branchRaw.code === 0 ? branchRaw.stdout.trim() : null;
    const headRaw = await gitSafe(backend, ['rev-parse', '--verify', '-q', 'HEAD']);
    const head = headRaw.code === 0 ? headRaw.stdout.trim() : null;
    return { branch, head };
}
async function upstreamInfo(backend) {
    const upstreamRaw = await gitSafe(backend, [
        'rev-parse',
        '--abbrev-ref',
        '--symbolic-full-name',
        '@{upstream}'
    ]);
    if (upstreamRaw.code !== 0 || !upstreamRaw.stdout.trim()) {
        return { upstream: null, ahead: 0, behind: 0 };
    }
    const upstream = upstreamRaw.stdout.trim();
    const countsRaw = await gitSafe(backend, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']);
    const counts = countsRaw.code === 0 ? (0, model_1.parseAheadBehind)(countsRaw.stdout) : { ahead: 0, behind: 0 };
    return { upstream, ahead: counts.ahead, behind: counts.behind };
}
async function readScData(backend, repoKey, repoName, options = {}) {
    const { branch, head } = await headInfo(backend);
    const statusRaw = await gitSafe(backend, ['status', '--porcelain=v1', '-z', '-uall']);
    const changes = statusRaw.code === 0 ? (0, model_1.parsePorcelainStatus)(statusRaw.stdout) : [];
    const upstream = head ? await upstreamInfo(backend) : { upstream: null, ahead: 0, behind: 0 };
    const base = {
        repoKey,
        path: backend.workspacePath,
        branch,
        detached: branch === null && head !== null,
        head,
        changes,
        upstream: upstream.upstream,
        ahead: upstream.ahead,
        behind: upstream.behind
    };
    if (repoName)
        base.repoName = repoName;
    if (statusRaw.code !== 0) {
        base.error = (statusRaw.stderr || statusRaw.stdout).trim() || 'git status failed';
    }
    return capScDataPage(base, options);
}
async function readStashes(backend) {
    const raw = await gitSafe(backend, ['stash', 'list', '--format=%H%x00%gd%x00%s%x00%ct']);
    if (raw.code !== 0)
        return [];
    return (0, model_1.parseStashList)(raw.stdout);
}
async function collectAllRefs(backend) {
    const refRaw = await gitSafe(backend, [
        'for-each-ref',
        '--format=%(objectname) %(refname) %(*objectname) %(*objecttype)',
        'refs/heads',
        'refs/remotes',
        'refs/tags',
        'refs/stash'
    ]);
    const refsByHash = refsForHashMap(refRaw.code === 0 ? refRaw.stdout : '');
    const stashes = await readStashes(backend);
    for (const stash of stashes) {
        const list = refsByHash.get(stash.hash) ?? [];
        if (!list.some((ref) => ref.type === 'stash' && ref.name === stash.name)) {
            list.push({
                name: stash.name,
                type: 'stash',
                color: colorFor(stash.name),
                fullName: 'refs/stash'
            });
            refsByHash.set(stash.hash, list);
        }
    }
    return { refsByHash, stashes };
}
async function readGraphData(backend, repoKey, repoName, limit = exports.DEFAULT_LIMIT, offset = 0) {
    const repoPath = backend.workspacePath;
    const empty = (error) => ({
        repoKey,
        repoName,
        path: repoPath,
        branch: null,
        detached: false,
        commits: [],
        truncated: false,
        uncommitted: { count: 0, date: null },
        ...(error ? { error } : {})
    });
    const { branch, head } = await headInfo(backend);
    if (!head) {
        const status = await readScData(backend, repoKey, repoName);
        const data = empty(status.error);
        data.branch = branch;
        data.uncommitted = { count: scDataTotalChanges(status), date: null };
        return data;
    }
    const { refsByHash, stashes } = await collectAllRefs(backend);
    const stashIndexes = stashes.map((stash) => {
        const match = /^stash@\{(\d+)\}$/.exec(stash.name);
        return match ? `refs/stash@{${match[1]}}` : null;
    });
    const stashRevArgs = stashIndexes.filter((item) => item !== null);
    const safeOffset = Math.max(0, Math.floor(offset));
    const logArgs = [
        'log',
        '--topo-order',
        '--exclude=refs/orca/*',
        '--all',
        ...stashRevArgs,
        '-n',
        String(limit + safeOffset + 1),
        '--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%ct%x00%s'
    ];
    const logRaw = await gitSafe(backend, logArgs);
    if (logRaw.code !== 0) {
        const message = (logRaw.stderr || logRaw.stdout).trim();
        if (/does not have any commits yet|unknown revision|bad revision/i.test(message)) {
            return empty();
        }
        return empty(message || 'git log failed');
    }
    const reachableRaw = await gitSafe(backend, ['rev-list', 'HEAD', '-n', '5000']);
    const headReachable = new Set(reachableRaw.code === 0 ? reachableRaw.stdout.split('\n').filter(Boolean) : []);
    const allLines = logRaw.stdout.split('\n').filter((line) => line.length > 0);
    const truncated = allLines.length > limit + safeOffset || safeOffset > 0;
    const lines = allLines.slice(safeOffset, safeOffset + limit);
    const seen = new Set();
    const commits = [];
    for (const line of lines) {
        const fields = line.split('\x00');
        const hash = fields[0] ?? '';
        if (!hash || seen.has(hash))
            continue;
        seen.add(hash);
        const parentsRaw = fields[1] ?? '';
        commits.push({
            hash,
            parents: parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [],
            author: fields[2] ?? '',
            authorEmail: fields[3] ?? '',
            authorDate: Number(fields[4] ?? '0') * 1000,
            commitDate: Number(fields[5] ?? '0') * 1000,
            subject: fields[6] ?? '',
            refs: [],
            lane: 0,
            inputSwimlanes: [],
            outputSwimlanes: [],
            kind: 'node',
            muted: !headReachable.has(hash)
        });
    }
    for (const commit of commits) {
        const refs = refsByHash.get(commit.hash);
        if (refs && refs.length > 0)
            commit.refs = refs.map((ref) => ({ ...ref }));
        if (head && commit.hash === head) {
            const branchRef = branch
                ? commit.refs.find((ref) => ref.type === 'branch' && ref.name === branch)
                : undefined;
            if (branchRef) {
                branchRef.type = 'head';
                branchRef.fullName = `refs/heads/${branch}`;
            }
            else {
                commit.refs = [
                    {
                        name: branch ?? 'HEAD',
                        type: 'head',
                        color: colorFor(branch ?? 'HEAD'),
                        fullName: branch ? `refs/heads/${branch}` : 'HEAD'
                    },
                    ...commit.refs
                ];
            }
        }
        commit.refs = (0, model_1.sortGraphRefs)(commit.refs);
    }
    const colorMap = new Map();
    for (const commit of commits) {
        for (const ref of commit.refs)
            colorMap.set(ref.name, ref.color);
    }
    const layout = (0, graph_layout_1.computeGraphLayout)(commits.map((commit) => ({
        hash: commit.hash,
        parents: commit.parents,
        refs: commit.refs.map((ref) => ({ id: ref.name })),
        isHead: head !== null && commit.hash === head
    })), colorMap);
    layout.forEach((item, index) => {
        const commit = commits[index];
        if (!commit)
            return;
        commit.inputSwimlanes = item.inputSwimlanes;
        commit.outputSwimlanes = item.outputSwimlanes;
        commit.kind = item.kind;
        const inputIndex = item.inputSwimlanes.findIndex((node) => node.id === commit.hash);
        commit.lane = inputIndex !== -1 ? inputIndex : item.inputSwimlanes.length;
    });
    const status = await readScData(backend, repoKey, repoName);
    let latest = 0;
    for (const change of status.changes) {
        const stat = backend.statFile(path.join(repoPath, change.path));
        if (stat && stat.mtimeMs > latest)
            latest = stat.mtimeMs;
    }
    return {
        repoKey,
        repoName,
        path: repoPath,
        branch,
        detached: branch === null && head !== null,
        commits,
        truncated,
        uncommitted: { count: scDataTotalChanges(status), date: latest > 0 ? latest : null }
    };
}
function statsOf(patch, files) {
    let insertions = 0;
    let deletions = 0;
    for (const line of patch.split('\n')) {
        if (line.startsWith('+') && !line.startsWith('+++'))
            insertions++;
        else if (line.startsWith('-') && !line.startsWith('---'))
            deletions++;
    }
    return { files: files.length, insertions, deletions };
}
/** Fill per-file additions/deletions by scanning unified diff sections. */
function applyPatchFileStats(files, patch) {
    const stats = new Map();
    let current = null;
    for (const line of patch.split('\n')) {
        const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
        if (header) {
            current = header[2];
            stats.set(current, { additions: 0, deletions: 0 });
            continue;
        }
        if (line.startsWith('+++ b/') || line.startsWith('+++ ')) {
            const next = line.startsWith('+++ b/') ? line.slice(6) : line.slice(4);
            if (next && next !== '/dev/null') {
                current = next;
                if (!stats.has(current))
                    stats.set(current, { additions: 0, deletions: 0 });
            }
            continue;
        }
        if (!current)
            continue;
        const entry = stats.get(current);
        if (!entry)
            continue;
        if (line.startsWith('+') && !line.startsWith('+++'))
            entry.additions++;
        else if (line.startsWith('-') && !line.startsWith('---'))
            entry.deletions++;
    }
    for (const file of files) {
        const entry = stats.get(file.path) ?? (file.oldPath ? stats.get(file.oldPath) : undefined);
        if (entry) {
            file.additions = entry.additions;
            file.deletions = entry.deletions;
        }
        else if (file.additions === undefined && file.deletions === undefined && file.status !== 'U') {
            file.additions = 0;
            file.deletions = 0;
        }
    }
}
async function refsForCommit(backend, hash, branch) {
    const raw = await gitSafe(backend, [
        'for-each-ref',
        '--format=%(objectname) %(refname) %(*objectname) %(*objecttype)',
        '--points-at',
        hash,
        'refs/heads',
        'refs/remotes',
        'refs/tags'
    ]);
    const map = refsForHashMap(raw.code === 0 ? raw.stdout : '');
    const refs = (map.get(hash) ?? []).map((ref) => ({ ...ref }));
    const headRaw = await gitSafe(backend, ['rev-parse', '--verify', '-q', 'HEAD']);
    if (headRaw.code === 0 && headRaw.stdout.trim() === hash) {
        const branchRef = branch
            ? refs.find((ref) => ref.type === 'branch' && ref.name === branch)
            : undefined;
        if (branchRef)
            branchRef.type = 'head';
        else
            refs.unshift({
                name: branch ?? 'HEAD',
                type: 'head',
                color: colorFor(branch ?? 'HEAD'),
                fullName: branch ? `refs/heads/${branch}` : 'HEAD'
            });
    }
    return (0, model_1.sortGraphRefs)(refs);
}
async function readCommitDetail(backend, hash) {
    const metaRaw = await gitSafe(backend, [
        'show',
        '-s',
        '--format=%H%x00%P%x00%an%x00%ae%x00%cn%x00%ce%x00%at%x00%ct%x00%s%x00%b',
        hash
    ]);
    if (metaRaw.code !== 0) {
        throw new Error((metaRaw.stderr || metaRaw.stdout).trim() || `Cannot read commit ${hash}`);
    }
    const fields = metaRaw.stdout.split('\x00');
    const parentsRaw = (fields[1] ?? '').trim();
    const parents = parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [];
    const subject = (fields[8] ?? '').trim();
    const body = (fields[9] ?? '').replace(/\s+$/, '');
    const { branch } = await headInfo(backend);
    let filesRaw;
    let patchRaw;
    if (parents.length > 0) {
        filesRaw = await gitSafe(backend, ['diff', '--name-status', '-z', '-M', parents[0], hash]);
        patchRaw = await gitSafe(backend, [
            'diff',
            '--no-color',
            '--no-ext-diff',
            '-M',
            parents[0],
            hash
        ]);
    }
    else {
        filesRaw = await gitSafe(backend, [
            'diff-tree',
            '--root',
            '-r',
            '--no-commit-id',
            '--name-status',
            '-z',
            '-M',
            hash
        ]);
        patchRaw = await gitSafe(backend, [
            'show',
            '--no-color',
            '--no-ext-diff',
            '--format=',
            '--patch',
            '--root',
            hash
        ]);
    }
    const files = filesRaw.code === 0 ? (0, model_1.parseNameStatusZ)(filesRaw.stdout) : [];
    const patch = patchRaw.code === 0 ? patchRaw.stdout : '';
    applyPatchFileStats(files, patch);
    const refs = await refsForCommit(backend, hash, branch);
    return {
        hash: fields[0] ?? hash,
        parents,
        subject,
        body,
        author: fields[2] ?? '',
        authorEmail: fields[3] ?? '',
        committer: fields[4] ?? '',
        committerEmail: fields[5] ?? '',
        authorDate: Number(fields[6] ?? '0') * 1000,
        commitDate: Number(fields[7] ?? '0') * 1000,
        refs,
        files,
        patch,
        stats: statsOf(patch, files)
    };
}
async function readCompare(backend, from, to) {
    let base = from;
    let target = to;
    if (base === 'uncommitted' && target !== 'uncommitted') {
        base = target;
        target = 'uncommitted';
    }
    const uncommitted = target === 'uncommitted';
    const filesArgs = ['diff', '--name-status', '-z', '-M', base];
    const patchArgs = ['diff', '--no-color', '--no-ext-diff', '-M', base];
    if (!uncommitted) {
        filesArgs.push(target);
        patchArgs.push(target);
    }
    const filesRaw = await gitSafe(backend, filesArgs);
    const patchRaw = await gitSafe(backend, patchArgs);
    if (filesRaw.code !== 0) {
        throw new Error((filesRaw.stderr || filesRaw.stdout).trim() || 'git diff failed');
    }
    const files = (0, model_1.parseNameStatusZ)(filesRaw.stdout);
    const patch = patchRaw.code === 0 ? patchRaw.stdout : '';
    if (uncommitted) {
        const statusRaw = await gitSafe(backend, ['status', '--porcelain=v1', '-z', '-uall']);
        const changes = statusRaw.code === 0 ? (0, model_1.parsePorcelainStatus)(statusRaw.stdout) : [];
        for (const change of changes) {
            if (change.index === '?' || change.worktree === '?') {
                if (!files.some((file) => file.path === change.path)) {
                    const disk = readWorkingFile(backend, change.path);
                    const lineCount = disk.text === null || disk.text.length === 0
                        ? 0
                        : disk.text.replace(/\r?\n$/, '').split(/\r?\n/).length;
                    files.push({
                        status: 'U',
                        path: change.path,
                        additions: disk.binary ? 0 : lineCount,
                        deletions: 0
                    });
                }
            }
        }
    }
    applyPatchFileStats(files, patch);
    return {
        from: base,
        to: target,
        files,
        patch,
        stats: statsOf(patch, files)
    };
}
async function readRefsContaining(backend, hash) {
    const raw = await gitSafe(backend, [
        'for-each-ref',
        '--contains',
        hash,
        '--format=%(objectname) %(refname) %(*objectname) %(*objecttype)',
        'refs/heads',
        'refs/remotes',
        'refs/tags',
        'refs/stash'
    ]);
    const map = refsForHashMap(raw.code === 0 ? raw.stdout : '');
    const refs = [];
    for (const list of map.values()) {
        for (const ref of list) {
            if (!refs.some((item) => item.type === ref.type && item.name === ref.name)) {
                refs.push({ ...ref });
            }
        }
    }
    const headRaw = await gitSafe(backend, ['rev-parse', '--verify', '-q', 'HEAD']);
    if (headRaw.code === 0) {
        const ancestor = await gitSafe(backend, ['merge-base', '--is-ancestor', hash, 'HEAD']);
        if (ancestor.code === 0) {
            const { branch } = await headInfo(backend);
            refs.push({
                name: 'HEAD',
                type: 'head',
                color: colorFor(branch ?? 'HEAD'),
                fullName: branch ? `refs/heads/${branch}` : 'HEAD'
            });
        }
    }
    const stashes = await readStashes(backend);
    for (const stash of stashes) {
        if (refs.some((item) => item.type === 'stash' && item.name === stash.name))
            continue;
        const ancestor = await gitSafe(backend, ['merge-base', '--is-ancestor', hash, stash.hash]);
        if (ancestor.code === 0) {
            refs.push({
                name: stash.name,
                type: 'stash',
                color: colorFor(stash.name),
                fullName: 'refs/stash'
            });
        }
    }
    return refs.sort(model_1.compareGraphRefs);
}
async function readBranches(backend) {
    const { branch } = await headInfo(backend);
    const raw = await gitSafe(backend, [
        'for-each-ref',
        '--format=%(refname)',
        'refs/heads',
        'refs/remotes',
        'refs/tags'
    ]);
    if (raw.code !== 0)
        throw new Error((raw.stderr || raw.stdout).trim() || 'git for-each-ref failed');
    return (0, model_1.parseBranchRefs)(raw.stdout, branch);
}
async function readRemotes(backend) {
    const raw = await gitSafe(backend, ['remote', '-v']);
    if (raw.code !== 0)
        return [];
    return (0, model_1.parseRemotes)(raw.stdout);
}
async function readTagDetail(backend, name) {
    const raw = await gitSafe(backend, [
        'for-each-ref',
        '--format=%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(contents)%00%(taggername)%00%(taggerdate:unix)',
        `refs/tags/${name}`
    ]);
    if (raw.code !== 0)
        throw new Error((raw.stderr || raw.stdout).trim() || `Cannot read tag ${name}`);
    const line = raw.stdout.replace(/\n$/, '');
    if (!line.trim())
        throw new Error(`Tag ${name} not found`);
    const f = line.split('\x00');
    const objectType = f[1] ?? '';
    const deref = f[2] ?? '';
    const annotated = objectType === 'tag';
    const taggerDate = Number(f[6] ?? '0');
    return {
        name,
        target: annotated && deref ? deref : (f[0] ?? ''),
        message: annotated ? (f[4] ?? '').replace(/\s+$/, '') : '',
        tagger: annotated && f[5] ? f[5] : undefined,
        date: annotated && taggerDate > 0 ? taggerDate * 1000 : null
    };
}
function resolveInRepo(repoPath, file) {
    const root = path.resolve(repoPath);
    const resolved = path.resolve(root, file);
    const rel = path.relative(root, resolved);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel))
        return null;
    return resolved;
}
async function gitShowText(backend, spec) {
    const result = await gitSafe(backend, ['show', spec]);
    if (result.code !== 0)
        return null;
    if (result.stdout.includes('\u0000'))
        return null;
    return result.stdout;
}
function readWorkingFile(backend, file) {
    const resolved = resolveInRepo(backend.workspacePath, file);
    if (!resolved)
        return { exists: false, binary: false, text: null };
    const stat = backend.statFile(resolved);
    if (!stat || !stat.isFile)
        return { exists: false, binary: false, text: null };
    const buffer = backend.readFile(resolved);
    if (!buffer)
        return { exists: false, binary: false, text: null };
    const scan = Math.min(buffer.length, 8000);
    for (let i = 0; i < scan; i++) {
        if (buffer[i] === 0)
            return { exists: true, binary: true, text: null };
    }
    return { exists: true, binary: false, text: buffer.toString('utf8') };
}
function syntheticNewFilePatch(file, text) {
    const lines = text.length > 0 ? text.replace(/\r?\n$/, '').split(/\r?\n/) : [];
    const header = [
        `diff --git a/${file} b/${file}`,
        'new file mode 100644',
        '--- /dev/null',
        `+++ b/${file}`
    ];
    if (lines.length > 0) {
        header.push(`@@ -0,0 +1,${lines.length} @@`);
        for (const line of lines)
            header.push('+' + line);
    }
    return header.join('\n') + '\n';
}
async function readCommitFileDiff(backend, file, base, commit) {
    const commitCheck = await gitSafe(backend, ['rev-parse', '--verify', `${commit}^{commit}`]);
    if (commitCheck.code !== 0) {
        throw new Error((commitCheck.stderr || commitCheck.stdout).trim() || `Cannot resolve commit ${commit}`);
    }
    const resolvedCommit = commitCheck.stdout.trim();
    let resolvedBase = null;
    if (base) {
        const baseCheck = await gitSafe(backend, ['rev-parse', '--verify', `${base}^{commit}`]);
        if (baseCheck.code !== 0) {
            throw new Error((baseCheck.stderr || baseCheck.stdout).trim() || `Cannot resolve base commit ${base}`);
        }
        resolvedBase = baseCheck.stdout.trim();
    }
    let filesRaw;
    if (resolvedBase) {
        filesRaw = await gitSafe(backend, [
            'diff',
            '--name-status',
            '-z',
            '-M',
            resolvedBase,
            resolvedCommit
        ]);
    }
    else {
        filesRaw = await gitSafe(backend, [
            'diff-tree',
            '--root',
            '-r',
            '--no-commit-id',
            '--name-status',
            '-z',
            '-M',
            resolvedCommit
        ]);
    }
    const files = filesRaw.code === 0 ? (0, model_1.parseNameStatusZ)(filesRaw.stdout) : [];
    const item = files.find((entry) => entry.path === file) ??
        files.find((entry) => entry.oldPath === file);
    if (!item) {
        return {
            path: file,
            staged: false,
            status: ' ',
            oldText: null,
            newText: null,
            patch: '',
            error: 'No changes for this file in this commit'
        };
    }
    const pathArgs = item.oldPath && item.oldPath !== item.path ? [item.oldPath, item.path] : [item.path];
    const patchRaw = resolvedBase
        ? await gitSafe(backend, [
            'diff',
            '--no-color',
            '--no-ext-diff',
            '-M',
            resolvedBase,
            resolvedCommit,
            '--',
            ...pathArgs
        ])
        : await gitSafe(backend, [
            'diff-tree',
            '-p',
            '--root',
            '-r',
            '--no-commit-id',
            '--no-color',
            '--no-ext-diff',
            '-M',
            resolvedCommit,
            '--',
            ...pathArgs
        ]);
    const patch = patchRaw.code === 0 ? patchRaw.stdout : '';
    const binary = /^Binary files|GIT binary patch/m.test(patch);
    const oldPath = item.oldPath || item.path;
    const oldText = binary || !resolvedBase ? null : await gitShowText(backend, `${resolvedBase}:${oldPath}`);
    const newText = binary || item.status === 'D' ? null : await gitShowText(backend, `${resolvedCommit}:${item.path}`);
    return {
        path: item.path,
        ...(item.oldPath ? { oldPath: item.oldPath } : {}),
        staged: false,
        status: item.status || 'M',
        oldText: binary ? null : oldText,
        newText: binary ? null : newText,
        patch,
        ...(binary ? { binary: true } : {})
    };
}
async function readFileDiff(backend, file, staged, options) {
    if (options && options.commit) {
        return await readCommitFileDiff(backend, file, options.base, options.commit);
    }
    // Only ask git about the requested path: avoid scanning huge repos/submodules
    // (e.g. a 51k-change nested worktree) just to open one file diff.
    const statusRaw = await gitSafe(backend, ['status', '--porcelain=v1', '-z', '-uall', '--', file]);
    const changes = statusRaw.code === 0 ? (0, model_1.parsePorcelainStatus)(statusRaw.stdout) : [];
    const item = changes.find((change) => change.path === file) ?? changes.find((change) => change.origPath === file);
    if (!item) {
        return {
            path: file,
            staged,
            status: ' ',
            oldText: null,
            newText: null,
            patch: '',
            error: 'No changes for this file'
        };
    }
    const badge = (0, model_1.statusBadge)(item, staged);
    const untracked = item.index === '?' || item.worktree === '?';
    const hasHead = (await gitSafe(backend, ['rev-parse', '--verify', '-q', 'HEAD'])).code === 0;
    let patch = '';
    let oldText = null;
    let newText = null;
    let binary = false;
    if (untracked) {
        const disk = readWorkingFile(backend, item.path);
        binary = disk.binary;
        oldText = null;
        newText = disk.text;
        if (!disk.binary && disk.text !== null) {
            patch = syntheticNewFilePatch(item.path, disk.text);
        }
    }
    else {
        const diffArgs = staged
            ? ['diff', '--cached', '--no-color', '--no-ext-diff', '-M', '--', item.path]
            : ['diff', '--no-color', '--no-ext-diff', '-M', '--', item.path];
        const diffRaw = await gitSafe(backend, diffArgs);
        patch = diffRaw.code === 0 ? diffRaw.stdout : '';
        if (/^Binary files|GIT binary patch/m.test(patch))
            binary = true;
        if (staged) {
            const oldPath = item.origPath || item.path;
            oldText = hasHead ? await gitShowText(backend, `HEAD:${oldPath}`) : null;
            newText = await gitShowText(backend, `:${item.path}`);
        }
        else {
            oldText = await gitShowText(backend, `:${item.path}`);
            if (oldText === null && item.origPath) {
                oldText = await gitShowText(backend, `:${item.origPath}`);
            }
            const disk = readWorkingFile(backend, item.path);
            if (disk.binary) {
                binary = true;
                newText = null;
            }
            else {
                newText = disk.exists ? disk.text : null;
            }
        }
    }
    return {
        path: item.path,
        ...(item.origPath ? { oldPath: item.origPath } : {}),
        staged,
        status: badge.code,
        oldText,
        newText,
        patch,
        ...(binary ? { binary: true } : {})
    };
}
function capUtf8Text(value, maxBytes) {
    if (value === null || value === undefined)
        return { value: null, truncated: false };
    const buffer = Buffer.from(value, 'utf8');
    if (buffer.length <= maxBytes)
        return { value, truncated: false };
    return { value: buffer.subarray(0, maxBytes).toString('utf8'), truncated: true };
}
/** Apply the same response caps/flags to local diffs as the remote helper does. */
function capFileDiff(diff, maxTextBytes = helper_protocol_1.HELPER_MAX_FILE_TEXT_BYTES, maxPatchBytes = helper_protocol_1.HELPER_MAX_PATCH_BYTES) {
    const patch = capUtf8Text(diff.patch, maxPatchBytes);
    const oldText = capUtf8Text(diff.oldText, maxTextBytes);
    const newText = capUtf8Text(diff.newText, maxTextBytes);
    if (!patch.truncated && !oldText.truncated && !newText.truncated)
        return diff;
    const capped = {
        ...diff,
        patch: patch.value ?? '',
        oldText: oldText.value,
        newText: newText.value
    };
    if (patch.truncated)
        capped.patchTruncated = true;
    if (oldText.truncated)
        capped.oldTextTruncated = true;
    if (newText.truncated)
        capped.newTextTruncated = true;
    capped.truncated = true;
    return capped;
}
