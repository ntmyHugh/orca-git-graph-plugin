"use strict";
// Helper-side local git execution with fixed argv, sanitized env and strict
// allow-root / repository containment. Runs on Node >= 20 with no dependencies.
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
exports.HelperGitBackend = void 0;
exports.sanitizeGitEnv = sanitizeGitEnv;
exports.validateRepoRelativePath = validateRepoRelativePath;
exports.validateCommitish = validateCommitish;
exports.validateTagName = validateTagName;
exports.validateBranchName = validateBranchName;
exports.validateStashRef = validateStashRef;
exports.validateRemoteName = validateRemoteName;
exports.validateRemoteUrl = validateRemoteUrl;
exports.validateMessage = validateMessage;
exports.validateFileList = validateFileList;
exports.validateOptionalBoolean = validateOptionalBoolean;
exports.validateEtag = validateEtag;
exports.validateText = validateText;
exports.validateBranchText = validateBranchText;
exports.validateGitOp = validateGitOp;
exports.classifyWriteFailure = classifyWriteFailure;
exports.assertPlainObject = assertPlainObject;
exports.parsePorcelainV2Status = parsePorcelainV2Status;
const node_child_process_1 = require("node:child_process");
const fs = __importStar(require("node:fs"));
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
const helper_protocol_1 = require("../../../core/helper-protocol");
const status_v2_1 = require("../../../core/status-v2");
const NETWORK_GIT_COMMANDS = new Set(['fetch', 'pull', 'push', 'ls-remote']);
const ENV_ALLOWLIST = [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SystemRoot',
    'SYSTEMROOT',
    'ComSpec',
    'COMSPEC',
    'PATHEXT',
    'SYSTEMDRIVE',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'WINDIR'
];
/**
 * Builds a minimal sanitized env for git read operations:
 * GIT_TERMINAL_PROMPT=0, GIT_PAGER=cat, PAGER=cat, LC_ALL=C,
 * core.quotepath=false and GIT_OPTIONAL_LOCKS=0; dangerous GIT_* variables
 * (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_EXTERNAL_DIFF, GIT_SSH*, ...)
 * are dropped because only the allowlist is forwarded.
 */
function sanitizeGitEnv(source = process.env) {
    const env = {};
    for (const key of ENV_ALLOWLIST) {
        const value = source[key];
        if (typeof value === 'string' && value.length > 0)
            env[key] = value;
    }
    env.GIT_TERMINAL_PROMPT = '0';
    env.GIT_PAGER = 'cat';
    env.PAGER = 'cat';
    env.LC_ALL = 'C';
    env.LANG = 'C';
    env.GIT_OPTIONAL_LOCKS = '0';
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'core.quotepath';
    env.GIT_CONFIG_VALUE_0 = 'false';
    return env;
}
function sshFamilyRetryNeeded(result) {
    const text = `${result.stderr}\n${result.stdout}`;
    return /Could not resolve hostname|Name or service not known|Temporary failure in name resolution|Network is unreachable|No route to host/i.test(text);
}
function hasControlChars(value) {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code < 0x20 || code === 0x7f)
            return true;
    }
    return false;
}
function isInsideRoot(child, root) {
    const rel = path.relative(root, child);
    if (rel === '')
        return true;
    if (rel.startsWith('..') || path.isAbsolute(rel))
        return false;
    return true;
}
function realpathOrNull(target) {
    try {
        return fs.realpathSync(target);
    }
    catch {
        return null;
    }
}
function isDirectory(target) {
    try {
        return fs.statSync(target).isDirectory();
    }
    catch {
        return false;
    }
}
class HelperGitBackend {
    allowRoots;
    gitBinary;
    gitTimeoutMs;
    networkTimeoutMs;
    maxGitBytes;
    env;
    sshMultiplexingProbe = new Map();
    constructor(options) {
        if (!Array.isArray(options.allowRoots) || options.allowRoots.length === 0) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'Helper requires at least one --allow-root');
        }
        const roots = [];
        for (const root of options.allowRoots) {
            const resolved = realpathOrNull(path.resolve(root));
            if (!resolved)
                throw new helper_protocol_1.RemoteHelperError('not_found', `Allow root does not exist: ${root}`);
            if (!isDirectory(resolved))
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `Allow root is not a directory: ${root}`);
            roots.push(resolved);
        }
        this.allowRoots = [...new Set(roots)];
        this.gitBinary = options.gitBinary ?? 'git';
        this.gitTimeoutMs = options.gitTimeoutMs ?? 30000;
        this.networkTimeoutMs = options.networkTimeoutMs ?? 90000;
        this.maxGitBytes = options.maxGitBytes ?? 64 * 1024 * 1024;
        this.env = sanitizeGitEnv(process.env);
    }
    /** Validates an absolute path lexically (rejecting traversal/control chars). */
    validateAbsolutePath(value, label) {
        if (typeof value !== 'string' || value.length === 0) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: must be a non-empty absolute path`);
        }
        if (value.length > 4096) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: path is too long`);
        }
        if (hasControlChars(value)) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: path contains control characters`);
        }
        if (!path.isAbsolute(value)) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: must be an absolute path`);
        }
        const segments = value.split(/[\\/]+/);
        if (segments.some((segment) => segment === '..')) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: path traversal ("..") is not allowed`);
        }
        return path.resolve(value);
    }
    /**
     * Realpath + allow-root containment check. Missing path => not_found;
     * traversal, symlink escape, non-directory => forbidden_path.
     */
    validateAllowedDirectory(value, label = 'path') {
        const lexical = this.validateAbsolutePath(value, label);
        const real = realpathOrNull(lexical);
        if (!real)
            throw new helper_protocol_1.RemoteHelperError('not_found', `${label}: path does not exist`);
        if (!this.allowRoots.some((root) => isInsideRoot(real, root))) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: path escapes allow-root (symlink or prefix mismatch): ${value}`);
        }
        if (!isDirectory(real)) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: not a directory`);
        }
        return real;
    }
    /**
     * Reuse an OpenSSH ControlMaster for network git commands when the user has not
     * configured core.sshCommand themselves. On hosts whose resolver stalls on AAAA
     * queries (for example a v2rayA DNS proxy that drops AAAA), the SSH client's
     * getaddrinfo(AF_UNSPEC) can wait ~15s before reaching the A answer; forcing
     * IPv4 (`ssh -4`) avoids that AAAA wait (an IPv6-only remote is retried once
     * without -4). ControlMaster then reuses the connection (~0.07s) across
     * fetch/push/ls-remote and repos for the ControlPersist window.
     */
    canReuseSshConnection(repoRoot) {
        if (process.platform === 'win32')
            return Promise.resolve(false);
        if (this.env.GIT_SSH_COMMAND)
            return Promise.resolve(false);
        const existing = this.sshMultiplexingProbe.get(repoRoot);
        if (existing)
            return existing;
        const probe = new Promise((resolve) => {
            let child;
            try {
                child = (0, node_child_process_1.spawn)(this.gitBinary, ['-C', repoRoot, 'config', '--get', 'core.sshCommand'], {
                    cwd: repoRoot,
                    shell: false,
                    windowsHide: true,
                    env: this.env
                });
            }
            catch {
                resolve(false);
                return;
            }
            let stdout = '';
            let settled = false;
            const finish = (value) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                resolve(value);
            };
            const timer = setTimeout(() => {
                try {
                    child.kill('SIGKILL');
                }
                catch {
                    /* ignore */
                }
                finish(false);
            }, 3000);
            child.stdout.on('data', (chunk) => {
                stdout += chunk.toString('utf8');
            });
            child.on('error', () => finish(false));
            child.on('close', (code) => {
                // code 1 / empty stdout means core.sshCommand is not configured.
                finish(code !== 0 || stdout.trim() === '');
            });
        });
        this.sshMultiplexingProbe.set(repoRoot, probe);
        return probe;
    }
    async runGit(repoRoot, args, options = {}) {
        const network = NETWORK_GIT_COMMANDS.has(args[0] ?? '');
        const canReuse = network && (await this.canReuseSshConnection(repoRoot));
        const runWithFamily = async (forceIpv4) => {
            const gitArgs = ['-C', repoRoot];
            if (canReuse) {
                const controlPath = path.join(os.tmpdir(), 'orca-git-graph-ssh-%C');
                const family = forceIpv4 ? ' -4' : '';
                const sshCommand = `ssh${family} -o BatchMode=yes -o ControlMaster=auto -o ControlPath=${controlPath} -o ControlPersist=120`;
                gitArgs.push('-c', `core.sshCommand=${sshCommand}`);
            }
            gitArgs.push(...args);
            return await this.runGitProcess(repoRoot, gitArgs, args, options);
        };
        const first = await runWithFamily(true);
        if (canReuse && first.code !== 0 && sshFamilyRetryNeeded(first)) {
            // IPv6-only or IPv4-unreachable remote: retry once with the system AddressFamily=any.
            return await runWithFamily(false);
        }
        return first;
    }
    async runGitProcess(repoRoot, gitArgs, args, options = {}) {
        return await new Promise((resolve, reject) => {
            let child;
            try {
                child = (0, node_child_process_1.spawn)(this.gitBinary, gitArgs, {
                    cwd: repoRoot,
                    shell: false,
                    windowsHide: true,
                    env: this.env
                });
            }
            catch (error) {
                reject(new helper_protocol_1.RemoteHelperError('git_failed', `Failed to spawn git: ${error instanceof Error ? error.message : String(error)}`));
                return;
            }
            let stdout = '';
            let stderr = '';
            let settled = false;
            let truncatedOutput = false;
            const finish = (fn) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                fn();
            };
            const timeoutMs = options.timeoutMs ?? this.gitTimeoutMs;
            const timer = setTimeout(() => {
                if (options.write) {
                    // Never kill a dispatched write: it may already have mutated the repository.
                    finish(() => reject(new helper_protocol_1.RemoteHelperError('uncertain', `git ${args[0] ?? ''} timed out after ${timeoutMs}ms; the write may still complete — refresh to verify`)));
                    return;
                }
                try {
                    child.kill('SIGKILL');
                }
                catch {
                    /* already gone */
                }
                finish(() => reject(new helper_protocol_1.RemoteHelperError('timeout', `git ${args[0] ?? ''} timed out`)));
            }, Math.max(1, timeoutMs));
            const append = (cur, chunk) => {
                const total = Buffer.byteLength(cur, 'utf8') + chunk.length;
                if (total > this.maxGitBytes) {
                    truncatedOutput = true;
                    if (!settled) {
                        try {
                            child.kill('SIGKILL');
                        }
                        catch {
                            /* ignore */
                        }
                    }
                    return cur;
                }
                return cur + chunk.toString('utf8');
            };
            child.stdout.on('data', (chunk) => {
                stdout = append(stdout, chunk);
            });
            child.stderr.on('data', (chunk) => {
                stderr = append(stderr, chunk);
            });
            child.on('error', (error) => {
                finish(() => reject(new helper_protocol_1.RemoteHelperError('git_failed', `Failed to run git: ${error.message}`)));
            });
            child.on('close', (code) => {
                if (truncatedOutput) {
                    finish(() => reject(new helper_protocol_1.RemoteHelperError('too_large', `git ${args[0] ?? ''} output exceeded limit`)));
                    return;
                }
                finish(() => resolve({ code, stdout, stderr }));
            });
        });
    }
    async resolveWorkspace(repoPathInput) {
        const workspaceRoot = this.validateAllowedDirectory(repoPathInput, 'repoPath');
        const isBareRaw = await this.runGit(workspaceRoot, ['rev-parse', '--is-bare-repository']);
        if (isBareRaw.code !== 0) {
            const message = (isBareRaw.stderr || isBareRaw.stdout).trim();
            if (/not a git repository/i.test(message)) {
                throw new helper_protocol_1.RemoteHelperError('not_a_repo', `Not a git repository: ${repoPathInput}`);
            }
            throw new helper_protocol_1.RemoteHelperError('git_failed', message || 'git rev-parse failed');
        }
        const isBare = isBareRaw.stdout.trim() === 'true';
        let toplevel;
        let commonGitDir;
        if (isBare) {
            const gitDirRaw = await this.runGit(workspaceRoot, ['rev-parse', '--absolute-git-dir']);
            if (gitDirRaw.code !== 0) {
                throw new helper_protocol_1.RemoteHelperError('not_a_repo', (gitDirRaw.stderr || gitDirRaw.stdout).trim() || 'Not a git repository');
            }
            const realGitDir = realpathOrNull(gitDirRaw.stdout.trim());
            if (!realGitDir)
                throw new helper_protocol_1.RemoteHelperError('not_found', 'Git directory does not exist');
            toplevel = workspaceRoot;
            commonGitDir = realGitDir;
        }
        else {
            const topRaw = await this.runGit(workspaceRoot, ['rev-parse', '--show-toplevel']);
            if (topRaw.code !== 0) {
                const message = (topRaw.stderr || topRaw.stdout).trim();
                throw new helper_protocol_1.RemoteHelperError(/not a git repository/i.test(message) ? 'not_a_repo' : 'git_failed', message || 'Not a git repository');
            }
            const topReal = realpathOrNull(topRaw.stdout.trim());
            if (!topReal)
                throw new helper_protocol_1.RemoteHelperError('not_found', 'Repository toplevel does not exist');
            if (!this.allowRoots.some((root) => isInsideRoot(topReal, root))) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `Repository toplevel escapes allow-root: ${topRaw.stdout.trim()}`);
            }
            const commonRaw = await this.runGit(workspaceRoot, ['rev-parse', '--git-common-dir']);
            const commonValue = commonRaw.code === 0 ? commonRaw.stdout.trim() : '';
            const commonResolved = commonValue
                ? path.resolve(workspaceRoot, commonValue)
                : path.join(topReal, '.git');
            const commonReal = realpathOrNull(commonResolved) ?? commonResolved;
            toplevel = topReal;
            commonGitDir = commonReal;
        }
        return {
            workspaceRoot,
            toplevel,
            commonGitDir,
            canonicalRepoRoot: commonGitDir || toplevel,
            isBare
        };
    }
    /**
     * Read-only bounded repository discovery. Walks the requested roots (default:
     * every allow-root), prunes heavy/build/VCS-internal directories, never follows
     * symlinks and never descends into `.git`. Each candidate `.git` entry is
     * resolved through git so `.git` files (linked worktrees, submodule worktrees)
     * with relative or absolute gitdir paths are handled safely, and `.git/modules`
     * gitdirs are never reported as repositories.
     */
    async discoverRepos(input = {}) {
        const started = Date.now();
        const rawRoots = input?.roots;
        let roots;
        if (rawRoots === undefined || rawRoots === null) {
            roots = this.allowRoots.slice();
        }
        else {
            if (!Array.isArray(rawRoots)) {
                throw new helper_protocol_1.RemoteHelperError('git_failed', 'repo.discover roots must be an array');
            }
            if (rawRoots.length > 64) {
                throw new helper_protocol_1.RemoteHelperError('git_failed', 'repo.discover roots: at most 64 roots are supported');
            }
            const validated = rawRoots.map((root, index) => this.validateAllowedDirectory(root, `roots[${index}]`));
            roots = validated.length === 0 ? this.allowRoots.slice() : [...new Set(validated)];
        }
        const maxDepth = clampInt(input.maxDepth, 4, 0, 4);
        const limit = clampInt(input.limit, 200, 1, 200);
        const rawKnown = input.knownPaths;
        const knownPaths = [];
        if (rawKnown !== undefined && rawKnown !== null) {
            if (!Array.isArray(rawKnown)) {
                throw new helper_protocol_1.RemoteHelperError('git_failed', 'repo.discover knownPaths must be an array');
            }
            if (rawKnown.length > 200) {
                throw new helper_protocol_1.RemoteHelperError('git_failed', 'repo.discover knownPaths: at most 200 paths are supported');
            }
            for (let i = 0; i < rawKnown.length; i++) {
                const value = rawKnown[i];
                if (typeof value !== 'string' || value.length === 0)
                    continue;
                const lexical = this.validateAbsolutePath(value, `knownPaths[${i}]`);
                const real = realpathOrNull(lexical);
                if (!real || !isDirectory(real))
                    continue;
                if (!this.allowRoots.some((root) => isInsideRoot(real, root)))
                    continue;
                knownPaths.push(real);
            }
        }
        const candidates = new Map();
        let skipped = 0;
        let truncated = false;
        const addCandidate = (real, scopeRoot) => {
            if (candidates.has(real))
                return;
            if (candidates.size >= limit) {
                truncated = true;
                return;
            }
            candidates.set(real, { path: real, scopeRoot });
        };
        // Known paths first: resolve their repository toplevel so worktrees deeper than
        // maxDepth (or outside the scanned roots) are still merged.
        for (const known of knownPaths) {
            if (candidates.size >= limit) {
                truncated = true;
                break;
            }
            try {
                const topRaw = await this.runGit(known, ['rev-parse', '--show-toplevel']);
                if (topRaw.code !== 0)
                    continue;
                const topReal = realpathOrNull(topRaw.stdout.trim());
                if (!topReal)
                    continue;
                if (!this.allowRoots.some((root) => isInsideRoot(topReal, root)))
                    continue;
                addCandidate(topReal, known);
            }
            catch {
                /* known path resolution is best effort */
            }
        }
        const stack = roots.map((root) => ({ dir: root, depth: 0 }));
        const visitedDirs = new Set();
        while (stack.length > 0 && candidates.size < limit) {
            const item = stack.pop();
            const real = realpathOrNull(item.dir);
            if (!real || visitedDirs.has(real))
                continue;
            visitedDirs.add(real);
            if (!this.allowRoots.some((root) => isInsideRoot(real, root))) {
                skipped++;
                continue;
            }
            let entries;
            try {
                entries = fs.readdirSync(real, { withFileTypes: true });
            }
            catch {
                skipped++;
                continue;
            }
            entries.sort((a, b) => b.name.localeCompare(a.name));
            const gitEntry = entries.find((entry) => entry.name === '.git');
            if (gitEntry && !gitEntry.isSymbolicLink()) {
                addCandidate(real, findScopeRoot(roots, real));
            }
            if (item.depth >= maxDepth)
                continue;
            for (const entry of entries) {
                if (entry.name === '.git')
                    continue;
                if (entry.isSymbolicLink())
                    continue;
                if (!entry.isDirectory())
                    continue;
                if (DISCOVERY_PRUNE_DIRS.has(entry.name))
                    continue;
                stack.push({ dir: path.join(real, entry.name), depth: item.depth + 1 });
            }
        }
        if (candidates.size >= limit && stack.length > 0)
            truncated = true;
        const candidatesList = [...candidates.values()];
        const inspected = await mapLimit(candidatesList, 6, async (candidate) => {
            try {
                return await this.inspectDiscoveredRepo(candidate.path, candidate.scopeRoot);
            }
            catch {
                return null;
            }
        });
        const repos = [];
        const seenPaths = new Set();
        for (const repo of inspected) {
            if (!repo) {
                skipped++;
                continue;
            }
            if (seenPaths.has(repo.path))
                continue;
            seenPaths.add(repo.path);
            repos.push(repo);
        }
        repos.sort((a, b) => a.path.localeCompare(b.path));
        return {
            roots,
            repos,
            scanned: candidatesList.length,
            skipped,
            truncated,
            durationMs: Date.now() - started,
            generatedAt: Date.now()
        };
    }
    async inspectDiscoveredRepo(candidatePath, scopeRoot) {
        const realCandidate = realpathOrNull(candidatePath);
        if (!realCandidate)
            return null;
        const identity = await this.runGit(realCandidate, [
            'rev-parse',
            '--show-toplevel',
            '--absolute-git-dir',
            '--git-common-dir',
            '--is-bare-repository'
        ]);
        if (identity.code !== 0)
            return null;
        const lines = identity.stdout.split('\n').map((line) => line.trim());
        if (lines.length < 4)
            return null;
        const topRaw = lines[0];
        const realTop = realpathOrNull(topRaw);
        if (!realTop || realTop !== realCandidate)
            return null;
        if (!this.allowRoots.some((root) => isInsideRoot(realTop, root)))
            return null;
        const isBare = lines[3] === 'true';
        if (isBare)
            return null;
        const gitDirRaw = lines[1];
        const realGitDir = realpathOrNull(gitDirRaw) ?? gitDirRaw;
        const commonRaw = lines[2];
        const commonResolved = path.isAbsolute(commonRaw)
            ? commonRaw
            : path.resolve(realTop, commonRaw);
        const commonGitDir = realpathOrNull(commonResolved) ?? commonResolved;
        if (!this.allowRoots.some((root) => isInsideRoot(commonGitDir, root)))
            return null;
        const isLinkedWorktree = realGitDir !== commonGitDir;
        let isGitFile = false;
        try {
            isGitFile = fs.lstatSync(path.join(realTop, '.git')).isFile();
        }
        catch {
            isGitFile = false;
        }
        const normalizedCommon = commonGitDir.replace(/\\/g, '/');
        const isSubmodule = isGitFile && !isLinkedWorktree && /\/\.git\/modules\//.test(normalizedCommon);
        let lastCommitAt = null;
        try {
            const head = await this.runGit(realTop, ['log', '-1', '--format=%ct']);
            if (head.code === 0) {
                const seconds = Number(head.stdout.trim());
                if (Number.isFinite(seconds) && seconds > 0)
                    lastCommitAt = Math.floor(seconds * 1000);
            }
        }
        catch {
            lastCommitAt = null;
        }
        let lastRefCommitAt = null;
        try {
            const refs = await this.runGit(realTop, [
                'for-each-ref',
                '--sort=-committerdate',
                '--count=1',
                '--format=%(committerdate:unix)',
                'refs/heads'
            ]);
            if (refs.code === 0) {
                const seconds = Number(refs.stdout.trim());
                if (Number.isFinite(seconds) && seconds > 0)
                    lastRefCommitAt = Math.floor(seconds * 1000);
            }
        }
        catch {
            lastRefCommitAt = null;
        }
        const activity = Math.max(lastCommitAt ?? 0, lastRefCommitAt ?? 0);
        return {
            path: realTop,
            name: path.basename(realTop),
            gitDir: realGitDir,
            commonGitDir,
            canonicalRepoRoot: commonGitDir || realTop,
            isBare: false,
            isLinkedWorktree,
            isSubmodule,
            scopeRoot,
            lastCommitAt,
            lastRefCommitAt,
            lastActivityAt: activity > 0 ? activity : null
        };
    }
    /**
     * Batched read-only `git status --porcelain=v2 -z --branch`. Runs at a bounded
     * concurrency with per-repository timeouts and never writes the index
     * (GIT_OPTIONAL_LOCKS=0 plus --no-optional-locks).
     */
    async statusBatch(input) {
        const started = Date.now();
        const rawRoots = input?.roots;
        if (!Array.isArray(rawRoots)) {
            throw new helper_protocol_1.RemoteHelperError('git_failed', 'status.batch roots must be an array');
        }
        if (rawRoots.length > 200) {
            throw new helper_protocol_1.RemoteHelperError('git_failed', 'status.batch roots: at most 200 roots are supported');
        }
        const validated = [];
        for (let i = 0; i < rawRoots.length; i++) {
            const value = rawRoots[i];
            if (typeof value !== 'string' || value.length === 0) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `status.batch roots[${i}]: must be a non-empty path`);
            }
            validated.push(this.validateAllowedDirectory(value, `roots[${i}]`));
        }
        const roots = [...new Set(validated)];
        const concurrency = clampInt(input.concurrency, 6, 1, 6);
        const timeoutMs = clampInt(input.timeoutMs, 5000, 1000, 15000);
        const untracked = input.untracked === 'normal' ? 'normal' : 'all';
        let truncated = false;
        const results = await mapLimit(roots, concurrency, async (root) => {
            const args = [
                '--no-optional-locks',
                'status',
                '--porcelain=v2',
                '-z',
                '--branch',
                `--untracked-files=${untracked}`
            ];
            try {
                const raw = await this.runGit(root, args, { timeoutMs });
                const parsed = parsePorcelainV2Status(raw.stdout, root);
                if (raw.code !== 0 && !parsed.branch && !parsed.head) {
                    parsed.error = (raw.stderr || raw.stdout).trim() || 'git status failed';
                }
                return parsed;
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                const isTimeout = error instanceof helper_protocol_1.RemoteHelperError && error.code === 'timeout';
                if (isTimeout)
                    truncated = true;
                return emptyRepoStatus(root, isTimeout ? 'timeout' : message);
            }
        });
        return {
            results,
            truncated,
            durationMs: Date.now() - started,
            generatedAt: Date.now()
        };
    }
    createReadBackend(workspace) {
        const repoReal = realpathOrNull(workspace.toplevel) ?? workspace.toplevel;
        const workspacePath = workspace.isBare ? workspace.workspaceRoot : repoReal;
        const assertInsideRepo = (target) => {
            const real = realpathOrNull(target);
            if (!real)
                return null;
            if (!isInsideRoot(real, repoReal) || !this.allowRoots.some((root) => isInsideRoot(real, root))) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `Working file escapes repository root: ${target}`);
            }
            return real;
        };
        return {
            workspacePath,
            git: (args) => this.runGit(workspacePath, args),
            statFile: (target) => {
                const real = assertInsideRepo(target);
                if (!real)
                    return null;
                try {
                    const stat = fs.statSync(real);
                    return { isFile: stat.isFile(), mtimeMs: stat.mtimeMs };
                }
                catch {
                    return null;
                }
            },
            readFile: (target) => {
                const real = assertInsideRepo(target);
                if (!real)
                    return null;
                try {
                    return fs.readFileSync(real);
                }
                catch {
                    return null;
                }
            }
        };
    }
    createWriteBackend(workspace) {
        const repoReal = realpathOrNull(workspace.toplevel) ?? workspace.toplevel;
        const workspacePath = workspace.isBare ? workspace.workspaceRoot : repoReal;
        const readBackend = this.createReadBackend(workspace);
        return {
            ...readBackend,
            workspacePath,
            git: (args) => this.runGit(workspacePath, args, {
                write: true,
                ...(NETWORK_GIT_COMMANDS.has(args[0] ?? '') ? { timeoutMs: this.networkTimeoutMs } : {})
            }),
            removeRepoFile: (file) => {
                const rel = validateRepoRelativePath(file);
                const lexical = path.resolve(repoReal, ...rel.split('/'));
                const relToRepo = path.relative(repoReal, lexical);
                if (!relToRepo || relToRepo.startsWith('..') || path.isAbsolute(relToRepo)) {
                    throw new helper_protocol_1.RemoteHelperError('forbidden_path', `Refusing path outside repository: ${file}`);
                }
                let stat = null;
                try {
                    stat = fs.lstatSync(lexical);
                }
                catch {
                    stat = null;
                }
                if (stat) {
                    let real = null;
                    try {
                        real = fs.realpathSync(lexical);
                    }
                    catch {
                        real = null;
                    }
                    if (stat.isSymbolicLink() && !real) {
                        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `Refusing to remove symlink: ${file}`);
                    }
                    if (real) {
                        if (!isInsideRoot(real, repoReal) || !this.allowRoots.some((root) => isInsideRoot(real, root))) {
                            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `Refusing symlink escape: ${file}`);
                        }
                    }
                }
                try {
                    fs.rmSync(lexical, { recursive: stat?.isDirectory() === true, force: true });
                    return null;
                }
                catch (error) {
                    return error instanceof Error ? error.message : String(error);
                }
            }
        };
    }
    createMetadataBackend(workspace) {
        const baseRoot = realpathOrNull(workspace.workspaceRoot) ?? workspace.workspaceRoot;
        const metadataDir = path.join(baseRoot, '.orca-git-graph');
        const preparedExcludes = new Set();
        const allowRoots = this.allowRoots;
        let tempCounter = 0;
        const assertRealInside = (real, roots, label) => {
            if (!roots.some((root) => isInsideRoot(real, root))) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: path escapes allow-root (${real})`);
            }
        };
        const existingAncestorReal = (target, label) => {
            const lexical = path.resolve(target);
            if (hasControlChars(lexical)) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: invalid path`);
            }
            let current = lexical;
            for (;;) {
                const real = realpathOrNull(current);
                if (real) {
                    assertRealInside(real, allowRoots, label);
                    return real;
                }
                const parent = path.dirname(current);
                if (parent === current) {
                    throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: no existing ancestor under allow-root`);
                }
                current = parent;
            }
        };
        const assertMetadataDir = (create) => {
            if (create) {
                try {
                    const stat = fs.lstatSync(metadataDir);
                    if (stat.isSymbolicLink()) {
                        throw new helper_protocol_1.RemoteHelperError('forbidden_path', '.orca-git-graph must not be a symlink');
                    }
                    if (!stat.isDirectory()) {
                        throw new helper_protocol_1.RemoteHelperError('forbidden_path', '.orca-git-graph must be a directory');
                    }
                }
                catch (error) {
                    if (error instanceof helper_protocol_1.RemoteHelperError)
                        throw error;
                    if (error.code !== 'ENOENT')
                        throw error;
                    fs.mkdirSync(metadataDir, { recursive: true });
                }
            }
            const existing = realpathOrNull(metadataDir);
            if (!existing)
                return metadataDir;
            if (!isInsideRoot(existing, baseRoot)) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', '.orca-git-graph escapes the workspace (symlink)');
            }
            assertRealInside(existing, allowRoots, 'metadata directory');
            if (!isDirectory(existing)) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', '.orca-git-graph is not a directory');
            }
            return existing;
        };
        const prepareMetadataTarget = (relFile) => {
            if (typeof relFile !== 'string' || relFile.length === 0 || relFile.length > 1024) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'metadata path is invalid');
            }
            if (hasControlChars(relFile) || relFile.includes('\\') || relFile.includes('..')) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `metadata path is not allowed: ${relFile}`);
            }
            if (!/^\.orca-git-graph\/(?:[A-Za-z0-9._-]+\.orcg|diffs\/[A-Za-z0-9._-]+\.orcdiff)$/.test(relFile)) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `metadata path is not in the allowlist: ${relFile}`);
            }
            const file = path.resolve(baseRoot, ...relFile.split('/'));
            const rel = path.relative(baseRoot, file);
            if (!rel.startsWith(`.orca-git-graph${path.sep}`)) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `metadata path escapes workspace: ${relFile}`);
            }
            const metadataReal = assertMetadataDir(false);
            if (isInsideRoot(metadataReal, baseRoot)) {
                assertRealInside(metadataReal, allowRoots, 'metadata directory');
            }
            // Validate every existing ancestor directory is inside the real metadata root.
            const parts = relFile.split('/').slice(0, -1);
            let cursor = baseRoot;
            for (const part of parts) {
                cursor = path.join(cursor, part);
                const real = realpathOrNull(cursor);
                if (real) {
                    if (!isInsideRoot(real, baseRoot) || !isInsideRoot(real, metadataReal)) {
                        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `metadata path escapes allowlist (symlink): ${relFile}`);
                    }
                }
            }
            if (fs.existsSync(file)) {
                try {
                    if (fs.lstatSync(file).isSymbolicLink()) {
                        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `metadata file is a symlink: ${relFile}`);
                    }
                }
                catch (error) {
                    if (error instanceof helper_protocol_1.RemoteHelperError)
                        throw error;
                }
                const real = realpathOrNull(file);
                if (!real || !isInsideRoot(real, baseRoot) || !isInsideRoot(real, metadataReal)) {
                    throw new helper_protocol_1.RemoteHelperError('forbidden_path', `metadata file escapes allowlist (symlink): ${relFile}`);
                }
                try {
                    if (fs.lstatSync(file).isDirectory()) {
                        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `metadata target is a directory: ${relFile}`);
                    }
                }
                catch (error) {
                    if (error instanceof helper_protocol_1.RemoteHelperError)
                        throw error;
                }
            }
            return { relFile, file };
        };
        const atomicWrite = (target, content, label, baseRootOverride) => {
            const lexical = path.resolve(target);
            if (hasControlChars(lexical))
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: invalid path`);
            const parent = path.dirname(lexical);
            existingAncestorReal(parent, label);
            fs.mkdirSync(parent, { recursive: true });
            const parentReal = realpathOrNull(parent);
            if (!parentReal)
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: parent missing`);
            assertRealInside(parentReal, allowRoots, label);
            if (baseRootOverride && !isInsideRoot(parentReal, baseRootOverride)) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: path escapes allowlist`);
            }
            if (fs.existsSync(lexical)) {
                if (fs.lstatSync(lexical).isSymbolicLink()) {
                    throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: refusing to write through a symlink`);
                }
                const realTarget = realpathOrNull(lexical);
                if (!realTarget) {
                    throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: symlink target cannot be resolved`);
                }
                assertRealInside(realTarget, allowRoots, label);
                try {
                    if (fs.lstatSync(lexical).isDirectory()) {
                        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: target is a directory`);
                    }
                }
                catch (error) {
                    if (error instanceof helper_protocol_1.RemoteHelperError)
                        throw error;
                }
            }
            const temp = `${lexical}.tmp-${process.pid}-${(tempCounter++).toString(36)}-${Date.now().toString(36)}`;
            let fd = null;
            try {
                fd = fs.openSync(temp, 'wx', 0o600);
                fs.writeSync(fd, content, null, 'utf8');
                fs.fsyncSync(fd);
                fs.closeSync(fd);
                fd = null;
                try {
                    fs.renameSync(temp, lexical);
                }
                catch (renameError) {
                    // Windows may refuse replacing an existing file.
                    if (fs.existsSync(lexical)) {
                        fs.rmSync(lexical, { force: true });
                        fs.renameSync(temp, lexical);
                    }
                    else {
                        throw renameError;
                    }
                }
            }
            catch (error) {
                if (fd !== null) {
                    try {
                        fs.closeSync(fd);
                    }
                    catch {
                        /* ignore */
                    }
                }
                try {
                    fs.rmSync(temp, { force: true });
                }
                catch {
                    /* ignore */
                }
                if (error instanceof helper_protocol_1.RemoteHelperError)
                    throw error;
                throw new helper_protocol_1.RemoteHelperError('git_failed', `${label}: atomic write failed (${error instanceof Error ? error.message : String(error)})`);
            }
        };
        const writeMetadata = (target, content) => {
            const lexical = path.resolve(target);
            const rel = path.relative(baseRoot, lexical);
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !rel.startsWith(`.orca-git-graph${path.sep}`)) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `Refusing metadata write outside .orca-git-graph allowlist: ${target}`);
            }
            // Re-run the allowlist/realpath validation before creating directories/files.
            const normalizedRel = rel.split(path.sep).join('/');
            prepareMetadataTarget(normalizedRel);
            const metadataReal = assertMetadataDir(true);
            atomicWrite(lexical, content, 'metadata write', metadataReal);
            const parentReal = realpathOrNull(path.dirname(lexical));
            if (!parentReal || !isInsideRoot(parentReal, metadataReal)) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `metadata write escaped allowlist: ${target}`);
            }
        };
        const prepareExcludeTarget = (excludeRaw) => {
            if (typeof excludeRaw !== 'string' || !excludeRaw || excludeRaw.length > 4096 || hasControlChars(excludeRaw)) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'git info/exclude path is invalid');
            }
            if (excludeRaw.split(/[\\/]+/).some((segment) => segment === '..')) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'git info/exclude path must not traverse');
            }
            const resolved = path.isAbsolute(excludeRaw)
                ? path.resolve(excludeRaw)
                : path.resolve(workspace.workspaceRoot, excludeRaw);
            if (path.basename(resolved) !== 'exclude' || path.basename(path.dirname(resolved)) !== 'info') {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `git info/exclude path is unexpected: ${excludeRaw}`);
            }
            if (!allowRoots.some((root) => isInsideRoot(resolved, root))) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `git info/exclude escapes allow-root: ${excludeRaw}`);
            }
            existingAncestorReal(path.dirname(resolved), 'git info/exclude');
            if (fs.existsSync(resolved)) {
                const real = realpathOrNull(resolved);
                if (!real)
                    throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'git info/exclude symlink cannot be resolved');
                assertRealInside(real, allowRoots, 'git info/exclude');
            }
            preparedExcludes.add(resolved);
            return resolved;
        };
        const writeExclude = (target, content) => {
            const resolved = path.resolve(target);
            if (!preparedExcludes.has(resolved)) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'Refusing exclude write outside git info/exclude path');
            }
            atomicWrite(resolved, content, 'git info/exclude');
        };
        const readText = (target) => {
            const resolved = path.resolve(target);
            if (!allowRoots.some((root) => isInsideRoot(resolved, root)))
                return null;
            existingAncestorReal(resolved, 'metadata read');
            try {
                return fs.readFileSync(resolved, 'utf8');
            }
            catch {
                return null;
            }
        };
        return {
            workspacePath: baseRoot,
            canonicalRepoRoot: workspace.toplevel,
            git: (args) => this.runGit(workspace.workspaceRoot, args),
            readText,
            writeMetadata,
            writeExclude,
            mkdirp: (target) => {
                const resolved = path.resolve(target);
                if (!allowRoots.some((root) => isInsideRoot(resolved, root))) {
                    throw new helper_protocol_1.RemoteHelperError('forbidden_path', `Refusing mkdir outside allow-root: ${target}`);
                }
                existingAncestorReal(resolved, 'mkdir');
                fs.mkdirSync(resolved, { recursive: true });
                const real = realpathOrNull(resolved);
                if (!real)
                    throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'mkdir path missing');
                assertRealInside(real, allowRoots, 'mkdir');
            },
            realpath: (target) => realpathOrNull(target),
            prepareMetadataTarget,
            prepareExcludeTarget
        };
    }
    toRepoRef(workspace) {
        return {
            workspaceRoot: workspace.workspaceRoot,
            toplevel: workspace.toplevel,
            commonGitDir: workspace.commonGitDir,
            canonicalRepoRoot: workspace.canonicalRepoRoot,
            isBare: workspace.isBare
        };
    }
    statRepoFile(workspace, file) {
        const repoReal = realpathOrNull(workspace.toplevel) ?? workspace.toplevel;
        const lexical = path.resolve(repoReal, ...file.split('/'));
        const rel = path.relative(repoReal, lexical);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `file path escapes repository root: ${file}`);
        }
        let real;
        try {
            real = fs.realpathSync(lexical);
        }
        catch {
            return { exists: false, isFile: false, size: null };
        }
        if (!isInsideRoot(real, repoReal) || !this.allowRoots.some((root) => isInsideRoot(real, root))) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `file path escapes repository root (symlink): ${file}`);
        }
        try {
            const stat = fs.statSync(real);
            return {
                exists: true,
                isFile: stat.isFile(),
                size: stat.isFile() ? stat.size : null
            };
        }
        catch {
            return { exists: false, isFile: false, size: null };
        }
    }
}
exports.HelperGitBackend = HelperGitBackend;
// ---- input validation for typed ops (option-injection hardening) ----
function validateRepoRelativePath(value) {
    if (typeof value !== 'string' || value.length === 0) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'file path is required');
    }
    if (value.length > 4096 || hasControlChars(value) || value.includes('\u0000')) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'file path is invalid');
    }
    if (value.startsWith('-')) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'file path must not start with "-"');
    }
    if (path.isAbsolute(value) || value.startsWith('/') || value.startsWith('\\')) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'file path must be repository-relative');
    }
    if (/^[A-Za-z]:/.test(value)) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'file path must not contain a drive prefix');
    }
    const normalized = value.replace(/\\/g, '/');
    const segments = normalized.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'file path must not contain traversal or empty segments');
    }
    return segments.join('/');
}
/** Validates a commit hash / safe ref-like argument; rejects option injection. */
function validateCommitish(value, label, allowUncommitted = false) {
    if (typeof value !== 'string' || value.length === 0) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: required`);
    }
    if (value.length > helper_protocol_1.HELPER_MAX_REF_LENGTH) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: too long`);
    }
    if (allowUncommitted && value === 'uncommitted')
        return value;
    if (value.startsWith('-')) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: must not start with "-"`);
    }
    if (/[\x00-\x20\x7f]/.test(value)) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: contains whitespace or control characters`);
    }
    if (value.includes('..') || value.includes('@{') || value.includes('\\')) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: invalid revision syntax`);
    }
    if (/[~^:?*\[\]<>|"';`$&]/.test(value)) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: contains forbidden characters`);
    }
    if (value.endsWith('/') || value.endsWith('.') || value.endsWith('.lock')) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: invalid revision syntax`);
    }
    return value;
}
/** Validates a tag name used in `refs/tags/<name>`. */
function validateTagName(value) {
    const name = validateCommitish(value, 'tag name');
    if (name.startsWith('/') || name.includes('//')) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'tag name: invalid ref syntax');
    }
    return name;
}
function validateBranchName(value, label = 'branch name') {
    const name = validateCommitish(value, label);
    if (name.startsWith('/') || name.includes('//')) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: invalid ref syntax`);
    }
    return name;
}
function validateStashRef(value) {
    if (typeof value === 'string' && /^stash@\{\d+\}$/.test(value))
        return value;
    return validateCommitish(value, 'stash ref');
}
const REMOTE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
function validateRemoteName(value, label = 'remote name') {
    if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: required (max 256 chars)`);
    }
    if (value.startsWith('-') ||
        value.includes('..') ||
        value.includes('@{') ||
        !REMOTE_NAME_RE.test(value)) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: invalid characters or option injection`);
    }
    return value;
}
function validateRemoteUrl(value, label = 'remote url') {
    if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: required (max 4096 chars)`);
    }
    if (value.startsWith('-') || hasControlChars(value) || /\s/.test(value)) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: invalid characters or option injection`);
    }
    return value;
}
function validateMessage(value, label = 'message') {
    if (typeof value !== 'string') {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: must be a string`);
    }
    if (value.length > 65536) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: too long`);
    }
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code === 0x09 || code === 0x0a || code === 0x0d)
            continue;
        if (code < 0x20 || code === 0x7f) {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: contains control characters`);
        }
    }
    return value;
}
function validateFileList(value, label = 'files') {
    if (value === undefined)
        return [];
    if (!Array.isArray(value)) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: must be an array of repository-relative paths`);
    }
    if (value.length > 10000) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: too many paths`);
    }
    return value.map((item) => validateRepoRelativePath(item));
}
function validateOptionalBoolean(value, label) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'boolean') {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: must be a boolean`);
    }
    return value;
}
function validateEtag(value, label = 'expectedEtag') {
    if (value === undefined)
        return undefined;
    if (value === null)
        return null;
    if (typeof value !== 'string' || value.length === 0 || value.length > 256 || hasControlChars(value)) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: invalid etag`);
    }
    return value;
}
function validateText(value, label, max = 2048, allowEmpty = false) {
    if (typeof value !== 'string' || (!allowEmpty && value.length === 0) || value.length > max) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: must be a string (max ${max} chars)`);
    }
    if (hasControlChars(value)) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `${label}: contains control characters`);
    }
    return value;
}
function validateBranchText(value, label = 'branch') {
    if (value === null || value === undefined)
        return null;
    return validateText(value, label, 1024, true);
}
const GIT_OP_ACTIONS = new Set([
    'checkout-branch',
    'create-branch',
    'delete-branch',
    'rename-branch',
    'reset-branch',
    'checkout-commit',
    'cherry-pick',
    'revert',
    'drop-commit',
    'merge',
    'rebase',
    'fetch',
    'pull',
    'push',
    'sync',
    'add-tag',
    'delete-tag',
    'push-tag',
    'stash',
    'stash-apply',
    'stash-pop',
    'stash-drop',
    'stash-branch',
    'clean',
    'reset-hard',
    'add-remote',
    'remove-remote',
    'rename-remote',
    'set-remote-url',
    'prune-remote'
]);
function optionalCommitish(value, label) {
    if (value === undefined || value === null || value === '')
        return undefined;
    return validateCommitish(value, label);
}
function optionalRemote(value) {
    if (value === undefined || value === null || value === '')
        return undefined;
    return validateRemoteName(value, 'remote');
}
/** Validates every field of a typed git.op payload; rejects unknown actions and option injection. */
function validateGitOp(raw) {
    const input = assertPlainObject(raw, 'git.op params');
    const action = input.action;
    if (typeof action !== 'string' || !GIT_OP_ACTIONS.has(action)) {
        throw new helper_protocol_1.RemoteHelperError('forbidden_path', `git.op: unsupported action ${String(action)}`);
    }
    switch (action) {
        case 'checkout-branch':
            return { action, branch: validateCommitish(input.branch, 'branch') };
        case 'create-branch': {
            const result = {
                action,
                name: validateBranchName(input.name)
            };
            const at = optionalCommitish(input.at, 'at');
            if (at !== undefined)
                result.at = at;
            const checkout = validateOptionalBoolean(input.checkout, 'checkout');
            if (checkout !== undefined)
                result.checkout = checkout;
            return result;
        }
        case 'delete-branch': {
            const result = {
                action,
                name: validateBranchName(input.name)
            };
            const force = validateOptionalBoolean(input.force, 'force');
            if (force !== undefined)
                result.force = force;
            return result;
        }
        case 'rename-branch':
            return {
                action,
                oldName: validateBranchName(input.oldName, 'old branch name'),
                newName: validateBranchName(input.newName, 'new branch name')
            };
        case 'reset-branch':
            return {
                action,
                branch: validateBranchName(input.branch, 'branch'),
                to: validateCommitish(input.to, 'to')
            };
        case 'checkout-commit':
        case 'cherry-pick':
        case 'revert':
        case 'drop-commit':
            return { action, hash: validateCommitish(input.hash, 'hash') };
        case 'merge':
        case 'rebase':
            return { action, ref: validateCommitish(input.ref, 'ref') };
        case 'fetch': {
            const result = { action };
            const remote = optionalRemote(input.remote);
            if (remote !== undefined)
                result.remote = remote;
            const prune = validateOptionalBoolean(input.prune, 'prune');
            if (prune !== undefined)
                result.prune = prune;
            return result;
        }
        case 'pull': {
            const result = { action };
            const remote = optionalRemote(input.remote);
            if (remote !== undefined)
                result.remote = remote;
            const branchRaw = input.branch;
            if (branchRaw !== undefined && branchRaw !== null && branchRaw !== '') {
                ;
                result.branch = validateBranchName(branchRaw, 'branch');
            }
            return result;
        }
        case 'push': {
            const result = { action };
            const remote = optionalRemote(input.remote);
            if (remote !== undefined)
                result.remote = remote;
            const branchRaw = input.branch;
            if (branchRaw !== undefined && branchRaw !== null && branchRaw !== '') {
                ;
                result.branch = validateBranchName(branchRaw, 'branch');
            }
            const setUpstream = validateOptionalBoolean(input.setUpstream, 'setUpstream');
            if (setUpstream !== undefined)
                result.setUpstream = setUpstream;
            const force = validateOptionalBoolean(input.force, 'force');
            if (force !== undefined)
                result.force = force;
            return result;
        }
        case 'sync':
        case 'clean':
        case 'reset-hard':
            return { action };
        case 'add-tag': {
            const result = {
                action,
                name: validateTagName(input.name)
            };
            const at = optionalCommitish(input.at, 'at');
            if (at !== undefined)
                result.at = at;
            if (input.message !== undefined && input.message !== null) {
                const message = validateMessage(input.message, 'tag message');
                if (message.length > 0)
                    result.message = message;
            }
            return result;
        }
        case 'delete-tag':
            return { action, name: validateTagName(input.name) };
        case 'push-tag': {
            const result = {
                action,
                name: validateTagName(input.name)
            };
            const remote = optionalRemote(input.remote);
            if (remote !== undefined)
                result.remote = remote;
            return result;
        }
        case 'stash': {
            const result = { action };
            if (input.message !== undefined && input.message !== null) {
                const message = validateMessage(input.message, 'stash message');
                if (message.length > 0)
                    result.message = message;
            }
            const includeUntracked = validateOptionalBoolean(input.includeUntracked, 'includeUntracked');
            if (includeUntracked !== undefined) {
                result.includeUntracked = includeUntracked;
            }
            const stagedOnly = validateOptionalBoolean(input.stagedOnly, 'stagedOnly');
            if (stagedOnly !== undefined)
                result.stagedOnly = stagedOnly;
            return result;
        }
        case 'stash-apply':
        case 'stash-pop':
        case 'stash-drop':
            return { action, ref: validateStashRef(input.ref) };
        case 'stash-branch':
            return { action, ref: validateStashRef(input.ref), name: validateBranchName(input.name) };
        case 'add-remote':
            return {
                action,
                name: validateRemoteName(input.name),
                url: validateRemoteUrl(input.url)
            };
        case 'remove-remote':
        case 'prune-remote':
            return { action, name: validateRemoteName(input.name) };
        case 'rename-remote':
            return {
                action,
                oldName: validateRemoteName(input.oldName, 'old remote name'),
                newName: validateRemoteName(input.newName, 'new remote name')
            };
        case 'set-remote-url':
            return {
                action,
                name: validateRemoteName(input.name),
                url: validateRemoteUrl(input.url)
            };
        default:
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', `git.op: unsupported action ${String(action)}`);
    }
}
/** Classifies a failed write result into a structured helper error code (locked/conflict) or null. */
function classifyWriteFailure(result) {
    if (result.ok === true || result.committed === true)
        return null;
    const reason = result.reason ?? '';
    if (/Unable to create .*\.lock|index\.lock|Another git process seems to be running|lock file already exists/i.test(reason)) {
        return 'locked';
    }
    if (/CONFLICT|Automatic merge failed|fix conflicts|needs merge|unmerged files|could not apply|You are in the middle of (a merge|a rebase|a cherry-pick|a revert)|error: could not revert/i.test(reason)) {
        return 'conflict';
    }
    return null;
}
function assertPlainObject(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new helper_protocol_1.RemoteHelperError('git_failed', `${label} must be an object`);
    }
    return value;
}
const DISCOVERY_PRUNE_DIRS = new Set([
    '.git',
    '.hg',
    '.svn',
    '.cache',
    '.venv',
    'venv',
    'node_modules',
    '__pycache__',
    'dist',
    'build',
    'out',
    'target',
    'vendor',
    '.idea',
    '.vscode',
    '.next',
    '.nuxt',
    'coverage',
    '.orca',
    '.orca-git-graph',
    '.orca-preparing'
]);
function clampInt(value, fallback, min, max) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return fallback;
    return Math.max(min, Math.min(max, Math.floor(value)));
}
function findScopeRoot(roots, real) {
    for (const root of roots) {
        const realRoot = realpathOrNull(root) ?? root;
        if (isInsideRoot(real, realRoot))
            return root;
    }
    return roots[0] ?? real;
}
async function mapLimit(items, concurrency, worker) {
    const results = new Array(items.length);
    let next = 0;
    const runners = new Array(Math.max(1, Math.min(concurrency, items.length)))
        .fill(0)
        .map(async () => {
        for (;;) {
            const index = next++;
            if (index >= items.length)
                return;
            results[index] = await worker(items[index], index);
        }
    });
    await Promise.all(runners);
    return results;
}
function emptyRepoStatus(root, error) {
    return {
        path: root,
        branch: null,
        head: null,
        detached: false,
        upstream: null,
        ahead: 0,
        behind: 0,
        staged: 0,
        unstaged: 0,
        untracked: 0,
        conflicted: 0,
        total: 0,
        ...(error ? { error } : {})
    };
}
/**
 * Parses `git status --porcelain=v2 -z --branch` output. Entries under the
 * plugin metadata directory `.orca-git-graph/` are ignored so discovery counts
 * match Source Control changes.
 */
function parsePorcelainV2Status(raw, root = '') {
    const status = { ...emptyRepoStatus(root), ...(0, status_v2_1.parsePorcelainV2)(raw) };
    return status;
}
