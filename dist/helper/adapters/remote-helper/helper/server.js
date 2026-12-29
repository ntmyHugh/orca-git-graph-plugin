"use strict";
// Helper NDJSON JSON-RPC server: hello handshake, typed read/write ops,
// per-repository write serialization, chunked responses, size caps/truncation
// flags and structured errors.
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
exports.HelperServer = void 0;
exports.createHelperServer = createHelperServer;
const path = __importStar(require("node:path"));
const helper_protocol_1 = require("../../../core/helper-protocol");
const metadata_core_1 = require("../../../core/metadata-core");
const git_backend_1 = require("./git-backend");
const read_ops_1 = require("../../../core/read-ops");
const write_ops_1 = require("../../../core/write-ops");
function clampBytes(value, fallback, max) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
        return fallback;
    return Math.max(256, Math.min(Math.floor(value), max));
}
function capText(value, maxBytes) {
    if (value === null)
        return { value: null, truncated: false };
    const buffer = Buffer.from(value, 'utf8');
    if (buffer.length <= maxBytes)
        return { value, truncated: false };
    return { value: buffer.subarray(0, maxBytes).toString('utf8'), truncated: true };
}
function errorResponse(id, code, message, rpcCode = -32000) {
    const error = { code: rpcCode, message, data: { code } };
    return { jsonrpc: '2.0', id, error };
}
function classifyReadError(error) {
    if (error instanceof helper_protocol_1.RemoteHelperError)
        return error;
    if ((0, metadata_core_1.isMetadataConflictError)(error)) {
        return new helper_protocol_1.RemoteHelperError('conflict', error.message);
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/not a valid object name|unknown revision|bad revision|bad object|does not exist|not found/i.test(message)) {
        return new helper_protocol_1.RemoteHelperError('not_found', message);
    }
    if (/timed out/i.test(message))
        return new helper_protocol_1.RemoteHelperError('timeout', message);
    return new helper_protocol_1.RemoteHelperError('git_failed', message || 'git read operation failed');
}
function discoveryCacheKey(params) {
    const roots = Array.isArray(params.roots) ? params.roots.map((root) => path.resolve(String(root))).sort() : null;
    const knownPaths = Array.isArray(params.knownPaths)
        ? params.knownPaths.map((known) => path.resolve(String(known))).sort()
        : [];
    return JSON.stringify({
        roots,
        knownPaths,
        maxDepth: typeof params.maxDepth === 'number' ? Math.max(0, Math.min(4, Math.floor(params.maxDepth))) : 4,
        limit: typeof params.limit === 'number' ? Math.max(1, Math.min(200, Math.floor(params.limit))) : 200
    });
}
class HelperServer {
    backend;
    chunkBytes;
    maxFileTextBytes;
    maxPatchBytes;
    maxResponseBytes;
    discoveryCacheTtlMs;
    statusCacheTtlMs;
    helloed = false;
    writeQueues = new Map();
    discoveryCache = new Map();
    statusCache = new Map();
    readEpoch = 0;
    constructor(options) {
        this.backend = new git_backend_1.HelperGitBackend(options);
        this.chunkBytes = Math.max(256, Math.floor(options.chunkBytes ?? helper_protocol_1.HELPER_DEFAULT_CHUNK_BYTES));
        this.maxFileTextBytes = Math.max(256, Math.floor(options.maxFileTextBytes ?? helper_protocol_1.HELPER_MAX_FILE_TEXT_BYTES));
        this.maxPatchBytes = Math.max(256, Math.floor(options.maxPatchBytes ?? helper_protocol_1.HELPER_MAX_PATCH_BYTES));
        this.maxResponseBytes = Math.max(1024, Math.floor(options.maxResponseBytes ?? helper_protocol_1.HELPER_MAX_RESPONSE_BYTES));
        this.discoveryCacheTtlMs = Math.max(0, Math.floor(options.discoveryCacheTtlMs ?? 15000));
        this.statusCacheTtlMs = Math.max(0, Math.floor(options.statusCacheTtlMs ?? 15000));
    }
    helloResult() {
        return {
            protocolVersion: helper_protocol_1.HELPER_PROTOCOL_VERSION,
            helperVersion: helper_protocol_1.HELPER_VERSION,
            nodeVersion: process.version,
            platform: process.platform,
            capabilities: {
                readOnly: false,
                ops: (0, helper_protocol_1.helperOpNames)(),
                writeOps: helper_protocol_1.HELPER_WRITE_OPS.map(String)
            }
        };
    }
    /** Parses and handles one NDJSON request line; returns NDJSON lines to write. */
    async handleLine(line) {
        if (typeof line !== 'string' || line.trim().length === 0)
            return [];
        if (Buffer.byteLength(line, 'utf8') > 64 * 1024) {
            return [JSON.stringify(errorResponse(null, 'too_large', 'Request line exceeds size cap', -32600))];
        }
        let parsed;
        try {
            parsed = JSON.parse(line);
        }
        catch (error) {
            return [
                JSON.stringify(errorResponse(null, 'git_failed', `Parse error: ${error instanceof Error ? error.message : String(error)}`, -32700))
            ];
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return [JSON.stringify(errorResponse(null, 'git_failed', 'Invalid JSON-RPC request', -32600))];
        }
        const raw = parsed;
        const id = (0, helper_protocol_1.isJsonRpcId)(raw.id) ? raw.id : null;
        if (raw.id === undefined)
            return []; // JSON-RPC notification: no response
        if (raw.jsonrpc !== '2.0' || typeof raw.method !== 'string') {
            return [JSON.stringify(errorResponse(id, 'git_failed', 'Invalid JSON-RPC request', -32600))];
        }
        const request = {
            jsonrpc: '2.0',
            id: id,
            method: raw.method,
            params: raw.params
        };
        try {
            const result = await this.dispatch(request.method, request.params);
            return this.encodeSuccess(request.id, result);
        }
        catch (error) {
            const helperError = classifyReadError(error);
            return [
                JSON.stringify(errorResponse(request.id, helperError.code, helperError.message, helperError.code === 'unsupported_version' ? -32001 : -32000))
            ];
        }
    }
    async dispatch(method, rawParams) {
        if (method === 'hello') {
            const params = rawParams === undefined || rawParams === null ? {} : (0, git_backend_1.assertPlainObject)(rawParams, 'hello params');
            if (params.protocolVersion !== helper_protocol_1.HELPER_PROTOCOL_VERSION) {
                throw new helper_protocol_1.RemoteHelperError('unsupported_version', `Unsupported helper protocol version: ${String(params.protocolVersion)} (expected ${helper_protocol_1.HELPER_PROTOCOL_VERSION})`);
            }
            this.helloed = true;
            return this.helloResult();
        }
        if (!this.helloed) {
            throw new helper_protocol_1.RemoteHelperError('unauthorized', 'hello handshake is required before any operation');
        }
        if (method === 'repo.resolve') {
            const params = (0, git_backend_1.assertPlainObject)(rawParams, 'repo.resolve params');
            const workspace = await this.backend.resolveWorkspace(params.path);
            return this.backend.toRepoRef(workspace);
        }
        if (method === 'repo.discover') {
            const params = (0, git_backend_1.assertPlainObject)(rawParams, 'repo.discover params');
            if (params.fresh === true)
                this.discoveryCache.clear();
            const key = discoveryCacheKey(params);
            const cached = this.discoveryCache.get(key);
            if (this.discoveryCacheTtlMs > 0 && cached && cached.expiresAt > Date.now()) {
                return { ...cached.value, durationMs: 0 };
            }
            const epoch = this.readEpoch;
            const discovered = await this.backend.discoverRepos(params);
            if (this.discoveryCacheTtlMs > 0 && this.readEpoch === epoch) {
                this.discoveryCache.set(key, {
                    expiresAt: Date.now() + this.discoveryCacheTtlMs,
                    value: discovered
                });
            }
            return discovered;
        }
        if (method === 'status.batch') {
            const params = (0, git_backend_1.assertPlainObject)(rawParams, 'status.batch params');
            return await this.statusBatchCached(params);
        }
        if (!(0, helper_protocol_1.helperOpNames)().includes(method)) {
            // No generic shell/exec RPC: only the typed operations exist.
            throw new helper_protocol_1.RemoteHelperError('git_failed', `Method not found: ${method}`);
        }
        const params = (0, git_backend_1.assertPlainObject)(rawParams, `${method} params`);
        if ((0, helper_protocol_1.isHelperWriteMethod)(method))
            this.invalidateReadCaches();
        try {
            return await this.dispatchReadOrWrite(method, params);
        }
        finally {
            if ((0, helper_protocol_1.isHelperWriteMethod)(method))
                this.invalidateReadCaches();
        }
    }
    async dispatchReadOrWrite(method, params) {
        switch (method) {
            case 'sc.data':
                return await this.scData(params);
            case 'graph.log':
                return await this.graphLog(params);
            case 'graph.commitDetail':
                return await this.commitDetail(params);
            case 'graph.compare':
                return await this.compare(params);
            case 'graph.refsContaining':
                return await this.refsContaining(params);
            case 'diff.file':
                return await this.fileDiff(params);
            case 'refs.branches':
                return await this.branches(params);
            case 'remotes.list':
                return await this.remotes(params);
            case 'tags.detail':
                return await this.tagDetail(params);
            case 'stashes.list':
                return await this.stashes(params);
            case 'file.stat':
                return await this.fileStat(params);
            case 'sc.commit':
                return await this.scCommit(params);
            case 'sc.stage':
                return await this.scStage(params);
            case 'sc.unstage':
                return await this.scUnstage(params);
            case 'sc.discard':
                return await this.scDiscard(params);
            case 'sc.checkout':
                return await this.scCheckout(params);
            case 'sc.sync':
                return await this.scSync(params);
            case 'git.op':
                return await this.gitOp(params);
            case 'metadata.writeGraph':
                return await this.metadataWriteGraph(params);
            case 'metadata.writeDiff':
                return await this.metadataWriteDiff(params);
            default:
                throw new helper_protocol_1.RemoteHelperError('git_failed', `Method not found: ${method}`);
        }
    }
    invalidateReadCaches() {
        this.readEpoch++;
        this.discoveryCache.clear();
        this.statusCache.clear();
    }
    async statusBatchCached(params) {
        const started = Date.now();
        if (params.fresh === true)
            this.statusCache.clear();
        const rawRoots = params.roots;
        if (!Array.isArray(rawRoots)) {
            throw new helper_protocol_1.RemoteHelperError('git_failed', 'status.batch roots must be an array');
        }
        if (rawRoots.length > 200) {
            throw new helper_protocol_1.RemoteHelperError('git_failed', 'status.batch roots: at most 200 roots are supported');
        }
        // Validate roots even when a cached result could be reused.
        const roots = [];
        for (let i = 0; i < rawRoots.length; i++) {
            const value = rawRoots[i];
            if (typeof value !== 'string' || value.length === 0) {
                throw new helper_protocol_1.RemoteHelperError('forbidden_path', `status.batch roots[${i}]: must be a non-empty path`);
            }
            roots.push(this.backend.validateAllowedDirectory(value, `roots[${i}]`));
        }
        const untracked = params.untracked === 'normal' ? 'normal' : 'all';
        const unique = [...new Set(roots)];
        const now = Date.now();
        const resultsByRoot = new Map();
        const missing = [];
        for (const root of unique) {
            const cached = this.statusCacheTtlMs > 0 ? this.statusCache.get(`${root}\u0000${untracked}`) : undefined;
            if (cached && cached.expiresAt > now) {
                resultsByRoot.set(root, cached.value);
            }
            else {
                missing.push(root);
            }
        }
        let truncated = false;
        if (missing.length > 0) {
            const epoch = this.readEpoch;
            const batch = await this.backend.statusBatch({
                ...params,
                roots: missing,
                untracked
            });
            truncated = batch.truncated;
            for (const status of batch.results) {
                resultsByRoot.set(status.path, status);
                if (this.statusCacheTtlMs > 0 && status.error !== 'timeout' && this.readEpoch === epoch) {
                    this.statusCache.set(`${status.path}\u0000${untracked}`, {
                        expiresAt: Date.now() + this.statusCacheTtlMs,
                        value: status
                    });
                }
            }
        }
        const results = unique.map((root) => resultsByRoot.get(root) ?? {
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
            error: 'missing result'
        });
        return {
            results,
            truncated,
            durationMs: Date.now() - started,
            generatedAt: Date.now()
        };
    }
    async withRepo(params, fn) {
        const workspace = await this.backend.resolveWorkspace(params.repoPath ?? params.path);
        const readBackend = this.backend.createReadBackend(workspace);
        return fn(readBackend, workspace.canonicalRepoRoot, workspace.toplevel);
    }
    /** Serializes write operations per canonical repository root (in-process lock + git's own index.lock). */
    async withWriteRepo(params, fn) {
        const workspace = await this.backend.resolveWorkspace(params.repoPath ?? params.path);
        const key = workspace.canonicalRepoRoot;
        const previous = this.writeQueues.get(key) ?? Promise.resolve();
        let release;
        const gate = new Promise((resolve) => {
            release = resolve;
        });
        const tail = previous.then(() => gate);
        this.writeQueues.set(key, tail);
        await previous;
        try {
            return await fn(workspace);
        }
        finally {
            release();
            if (this.writeQueues.get(key) === tail)
                this.writeQueues.delete(key);
        }
    }
    assertWriteResult(result) {
        const code = (0, git_backend_1.classifyWriteFailure)(result);
        if (code === 'locked' || code === 'conflict') {
            throw new helper_protocol_1.RemoteHelperError(code, result.reason || `git write failed (${code})`);
        }
        return result;
    }
    async scData(params) {
        try {
            const rawOffset = params.offset;
            const offset = typeof rawOffset === 'number' && Number.isFinite(rawOffset) && rawOffset > 0
                ? Math.min(Math.floor(rawOffset), 1_000_000_000)
                : 0;
            const rawLimit = params.limit;
            const limit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit >= 1
                ? Math.max(1, Math.min(Math.floor(rawLimit), read_ops_1.SC_DATA_MAX_LIMIT))
                : read_ops_1.SC_DATA_DEFAULT_LIMIT;
            const maxBytes = clampBytes(params.maxBytes, read_ops_1.SC_DATA_MAX_BYTES, read_ops_1.SC_DATA_MAX_BYTES);
            return await this.withRepo(params, async (backend, canonicalRepoRoot) => {
                const repoKey = typeof params.repoKey === 'string' && params.repoKey ? params.repoKey : canonicalRepoRoot;
                const repoName = typeof params.repoName === 'string' ? params.repoName : undefined;
                return await (0, read_ops_1.readScData)(backend, repoKey, repoName, { offset, limit, maxBytes });
            });
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    async graphLog(params) {
        try {
            const limitRaw = params.limit ?? 100;
            if (typeof limitRaw !== 'number' || !Number.isFinite(limitRaw) || !Number.isInteger(limitRaw) || limitRaw < 1) {
                throw new helper_protocol_1.RemoteHelperError('git_failed', 'graph.log limit must be a positive integer');
            }
            if (limitRaw > helper_protocol_1.HELPER_MAX_LOG_LIMIT) {
                throw new helper_protocol_1.RemoteHelperError('too_large', `graph.log limit exceeds ${helper_protocol_1.HELPER_MAX_LOG_LIMIT}`);
            }
            const offsetRaw = params.offset ?? 0;
            if (typeof offsetRaw !== 'number' ||
                !Number.isFinite(offsetRaw) ||
                !Number.isInteger(offsetRaw) ||
                offsetRaw < 0) {
                throw new helper_protocol_1.RemoteHelperError('git_failed', 'graph.log offset must be a non-negative integer');
            }
            if (offsetRaw > helper_protocol_1.HELPER_MAX_LOG_OFFSET) {
                throw new helper_protocol_1.RemoteHelperError('too_large', `graph.log offset exceeds ${helper_protocol_1.HELPER_MAX_LOG_OFFSET}`);
            }
            const maxBytes = typeof params.maxBytes === 'number' && Number.isFinite(params.maxBytes) && params.maxBytes > 0
                ? Math.floor(params.maxBytes)
                : undefined;
            return await this.withRepo(params, async (backend, canonicalRepoRoot, toplevel) => {
                const repoKey = typeof params.repoKey === 'string' && params.repoKey ? params.repoKey : canonicalRepoRoot;
                const repoName = typeof params.repoName === 'string' && params.repoName ? params.repoName : path.basename(toplevel);
                const data = await (0, read_ops_1.readGraphData)(backend, repoKey, repoName, limitRaw, offsetRaw);
                if (maxBytes) {
                    let serialized = JSON.stringify(data);
                    while (Buffer.byteLength(serialized, 'utf8') > maxBytes && data.commits.length > 0) {
                        data.commits = data.commits.slice(0, Math.max(0, Math.floor(data.commits.length / 2)));
                        data.truncated = true;
                        serialized = JSON.stringify(data);
                    }
                }
                return data;
            });
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    async commitDetail(params) {
        try {
            const hash = (0, git_backend_1.validateCommitish)(params.hash, 'hash');
            const maxBytes = clampBytes(params.maxBytes, this.maxPatchBytes, this.maxPatchBytes);
            return await this.withRepo(params, async (backend) => {
                const detail = await (0, read_ops_1.readCommitDetail)(backend, hash);
                const capped = capText(detail.patch, maxBytes);
                if (capped.truncated) {
                    detail.patch = capped.value ?? '';
                    detail.patchTruncated = true;
                }
                return detail;
            });
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    async compare(params) {
        try {
            const from = (0, git_backend_1.validateCommitish)(params.from, 'from', true);
            const to = (0, git_backend_1.validateCommitish)(params.to, 'to', true);
            const maxBytes = clampBytes(params.maxBytes, this.maxPatchBytes, this.maxPatchBytes);
            return await this.withRepo(params, async (backend) => {
                const result = await (0, read_ops_1.readCompare)(backend, from, to);
                const capped = capText(result.patch, maxBytes);
                if (capped.truncated) {
                    result.patch = capped.value ?? '';
                    result.patchTruncated = true;
                }
                return result;
            });
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    async refsContaining(params) {
        try {
            const hash = (0, git_backend_1.validateCommitish)(params.hash, 'hash');
            return await this.withRepo(params, async (backend) => ({
                refs: await (0, read_ops_1.readRefsContaining)(backend, hash)
            }));
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    async fileDiff(params) {
        try {
            const file = (0, git_backend_1.validateRepoRelativePath)(params.file);
            const staged = params.staged === true;
            const base = params.base === undefined || params.base === null
                ? null
                : (0, git_backend_1.validateCommitish)(params.base, 'base');
            const commit = params.commit === undefined || params.commit === null
                ? undefined
                : (0, git_backend_1.validateCommitish)(params.commit, 'commit');
            const maxBytes = clampBytes(params.maxBytes, this.maxFileTextBytes, this.maxPatchBytes);
            return await this.withRepo(params, async (backend) => {
                const diff = await (0, read_ops_1.readFileDiff)(backend, file, staged, commit ? { base, commit } : undefined);
                const patch = capText(diff.patch, maxBytes);
                const oldText = capText(diff.oldText, maxBytes);
                const newText = capText(diff.newText, maxBytes);
                if (patch.truncated)
                    diff.patchTruncated = true;
                if (oldText.truncated)
                    diff.oldTextTruncated = true;
                if (newText.truncated)
                    diff.newTextTruncated = true;
                if (patch.truncated || oldText.truncated || newText.truncated)
                    diff.truncated = true;
                diff.patch = patch.value ?? '';
                diff.oldText = oldText.value;
                diff.newText = newText.value;
                return diff;
            });
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    async branches(params) {
        try {
            return await this.withRepo(params, async (backend) => ({
                branches: await (0, read_ops_1.readBranches)(backend)
            }));
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    async remotes(params) {
        try {
            return await this.withRepo(params, async (backend) => ({
                remotes: await (0, read_ops_1.readRemotes)(backend)
            }));
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    async tagDetail(params) {
        try {
            const name = (0, git_backend_1.validateTagName)(params.name);
            return await this.withRepo(params, async (backend) => {
                try {
                    return await (0, read_ops_1.readTagDetail)(backend, name);
                }
                catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    throw new helper_protocol_1.RemoteHelperError(/not found/i.test(message) ? 'not_found' : 'git_failed', message || `Cannot read tag ${name}`);
                }
            });
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    async stashes(params) {
        try {
            return await this.withRepo(params, async (backend) => ({
                stashes: await (0, read_ops_1.readStashes)(backend)
            }));
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    async fileStat(params) {
        try {
            const file = (0, git_backend_1.validateRepoRelativePath)(params.file);
            const workspace = await this.backend.resolveWorkspace(params.repoPath ?? params.path);
            return this.backend.statRepoFile(workspace, file);
        }
        catch (error) {
            throw classifyReadError(error);
        }
    }
    // ---- Phase 2 typed write operations ----
    async scCommit(params) {
        if (typeof params.message !== 'string') {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'commit message must be a string');
        }
        const message = (0, git_backend_1.validateMessage)(params.message, 'commit message');
        const mode = params.mode;
        if (mode !== 'all' && mode !== 'staged') {
            throw new helper_protocol_1.RemoteHelperError('forbidden_path', 'commit mode must be "all" or "staged"');
        }
        let expectedHead;
        if (params.expectedHead !== undefined) {
            expectedHead = params.expectedHead === null ? null : (0, git_backend_1.validateCommitish)(params.expectedHead, 'expectedHead');
        }
        let statusDigest;
        if (params.statusDigest !== undefined) {
            statusDigest = (0, git_backend_1.validateText)(params.statusDigest, 'statusDigest', 128);
        }
        return await this.withWriteRepo(params, async (workspace) => {
            const backend = this.backend.createWriteBackend(workspace);
            const result = await (0, write_ops_1.commitScCore)(backend, {
                workspaceId: '',
                path: workspace.workspaceRoot,
                message,
                mode,
                ...(expectedHead !== undefined ? { expectedHead } : {}),
                ...(statusDigest !== undefined ? { statusDigest } : {})
            });
            if (!result.committed && result.code === 'conflict') {
                throw new helper_protocol_1.RemoteHelperError('conflict', result.reason || 'commit conflict');
            }
            return this.assertWriteResult(result);
        });
    }
    async scStage(params) {
        const files = (0, git_backend_1.validateFileList)(params.files);
        return await this.withWriteRepo(params, async (workspace) => {
            const backend = this.backend.createWriteBackend(workspace);
            return this.assertWriteResult(await (0, write_ops_1.stageScCore)(backend, files));
        });
    }
    async scUnstage(params) {
        const files = (0, git_backend_1.validateFileList)(params.files);
        return await this.withWriteRepo(params, async (workspace) => {
            const backend = this.backend.createWriteBackend(workspace);
            return this.assertWriteResult(await (0, write_ops_1.unstageScCore)(backend, files.length > 0 ? files : undefined));
        });
    }
    async scDiscard(params) {
        const files = (0, git_backend_1.validateFileList)(params.files);
        return await this.withWriteRepo(params, async (workspace) => {
            const backend = this.backend.createWriteBackend(workspace);
            return this.assertWriteResult(await (0, write_ops_1.discardScCore)(backend, files));
        });
    }
    async scCheckout(params) {
        const ref = (0, git_backend_1.validateCommitish)(params.ref, 'ref');
        return await this.withWriteRepo(params, async (workspace) => {
            const backend = this.backend.createWriteBackend(workspace);
            return this.assertWriteResult(await (0, write_ops_1.checkoutScCore)(backend, ref));
        });
    }
    async scSync(params) {
        return await this.withWriteRepo(params, async (workspace) => {
            const backend = this.backend.createWriteBackend(workspace);
            return this.assertWriteResult(await (0, write_ops_1.syncScCore)(backend));
        });
    }
    async gitOp(params) {
        const op = (0, git_backend_1.validateGitOp)(params.op);
        return await this.withWriteRepo(params, async (workspace) => {
            const backend = this.backend.createWriteBackend(workspace);
            const input = { ...op, path: workspace.workspaceRoot };
            return this.assertWriteResult(await (0, write_ops_1.runGitOpCore)(backend, input));
        });
    }
    async metadataWriteGraph(params) {
        const workspaceId = (0, git_backend_1.validateText)(params.workspaceId, 'workspaceId', 512);
        const repoKey = (0, git_backend_1.validateText)(params.repoKey, 'repoKey', 2048);
        const repoName = (0, git_backend_1.validateText)(params.repoName, 'repoName', 1024, true);
        const hostId = params.hostId === null || params.hostId === undefined ? null : (0, git_backend_1.validateText)(params.hostId, 'hostId', 512);
        const branch = (0, git_backend_1.validateBranchText)(params.branch);
        const expectedEtag = (0, git_backend_1.validateEtag)(params.expectedEtag);
        const reuseTab = (0, git_backend_1.validateOptionalBoolean)(params.reuseTab, 'reuseTab') === true;
        const metadataRoot = typeof params.metadataRoot === 'string' ? params.metadataRoot : undefined;
        if (params.path !== undefined)
            (0, git_backend_1.validateText)(params.path, 'path', 4096);
        return await this.withWriteRepo(params, async (workspace) => {
            let metadataWorkspace = workspace;
            if (metadataRoot) {
                try {
                    metadataWorkspace = await this.backend.resolveWorkspace(metadataRoot);
                }
                catch {
                    metadataWorkspace = workspace;
                }
            }
            const backend = this.backend.createMetadataBackend(metadataWorkspace);
            try {
                const written = await (0, metadata_core_1.writeGraphDocumentCore)(backend, {
                    workspaceId,
                    repoKey,
                    repoName,
                    hostId,
                    path: workspace.workspaceRoot,
                    branch,
                    reuseTab,
                    repoRoot: workspace.toplevel
                }, { expectedEtag });
                return {
                    relFile: written.relFile,
                    file: written.file,
                    etag: written.etag ?? (0, metadata_core_1.etagOf)(JSON.stringify(written.payload)),
                    payload: written.payload
                };
            }
            catch (error) {
                if (error instanceof metadata_core_1.MetadataConflictError || (0, metadata_core_1.isMetadataConflictError)(error)) {
                    throw new helper_protocol_1.RemoteHelperError('conflict', error.message);
                }
                throw error;
            }
        });
    }
    async metadataWriteDiff(params) {
        const workspaceId = (0, git_backend_1.validateText)(params.workspaceId, 'workspaceId', 512);
        const file = (0, git_backend_1.validateRepoRelativePath)(params.file);
        const staged = (0, git_backend_1.validateOptionalBoolean)(params.staged, 'staged') ?? false;
        const base = params.base === undefined || params.base === null
            ? undefined
            : (0, git_backend_1.validateCommitish)(params.base, 'base');
        const commit = params.commit === undefined || params.commit === null
            ? undefined
            : (0, git_backend_1.validateCommitish)(params.commit, 'commit');
        const repoKey = params.repoKey === undefined || params.repoKey === null
            ? undefined
            : (0, git_backend_1.validateText)(params.repoKey, 'repoKey', 2048);
        const repoName = params.repoName === undefined || params.repoName === null
            ? undefined
            : (0, git_backend_1.validateText)(params.repoName, 'repoName', 1024, true);
        const hostId = params.hostId === undefined
            ? undefined
            : params.hostId === null
                ? null
                : (0, git_backend_1.validateText)(params.hostId, 'hostId', 512);
        const expectedEtag = (0, git_backend_1.validateEtag)(params.expectedEtag);
        const reuseTab = (0, git_backend_1.validateOptionalBoolean)(params.reuseTab, 'reuseTab');
        const metadataRoot = typeof params.metadataRoot === 'string' ? params.metadataRoot : undefined;
        if (params.path !== undefined)
            (0, git_backend_1.validateText)(params.path, 'path', 4096);
        return await this.withWriteRepo(params, async (workspace) => {
            let metadataWorkspace = workspace;
            if (metadataRoot) {
                try {
                    metadataWorkspace = await this.backend.resolveWorkspace(metadataRoot);
                }
                catch {
                    metadataWorkspace = workspace;
                }
            }
            const backend = this.backend.createMetadataBackend(metadataWorkspace);
            try {
                const written = await (0, metadata_core_1.writeDiffDocumentCore)(backend, {
                    workspaceId,
                    ...(repoKey !== undefined ? { repoKey } : {}),
                    ...(repoName !== undefined ? { repoName } : {}),
                    ...(hostId !== undefined ? { hostId } : {}),
                    path: workspace.workspaceRoot,
                    file,
                    staged,
                    ...(base !== undefined ? { base } : {}),
                    ...(commit !== undefined ? { commit } : {}),
                    ...(reuseTab !== undefined ? { reuseTab } : {}),
                    repoRoot: workspace.toplevel
                }, { expectedEtag });
                return {
                    relFile: written.relFile,
                    file: written.file,
                    etag: written.etag ?? (0, metadata_core_1.etagOf)(JSON.stringify(written.payload)),
                    payload: written.payload
                };
            }
            catch (error) {
                if (error instanceof metadata_core_1.MetadataConflictError || (0, metadata_core_1.isMetadataConflictError)(error)) {
                    throw new helper_protocol_1.RemoteHelperError('conflict', error.message);
                }
                throw error;
            }
        });
    }
    encodeSuccess(id, result) {
        let serialized;
        try {
            serialized = JSON.stringify(result);
        }
        catch (error) {
            return [
                JSON.stringify(errorResponse(id, 'git_failed', `Result is not JSON serializable: ${error instanceof Error ? error.message : String(error)}`))
            ];
        }
        const bytes = Buffer.byteLength(serialized, 'utf8');
        if (bytes > this.maxResponseBytes) {
            return [
                JSON.stringify(errorResponse(id, 'too_large', `Result exceeds response cap (${bytes} > ${this.maxResponseBytes})`))
            ];
        }
        const direct = { jsonrpc: '2.0', id, result };
        if (bytes <= this.chunkBytes)
            return [JSON.stringify(direct)];
        const base64 = Buffer.from(serialized, 'utf8').toString('base64');
        const total = Math.ceil(base64.length / this.chunkBytes);
        const lines = [];
        for (let seq = 0; seq < total; seq++) {
            const frame = {
                jsonrpc: '2.0',
                method: helper_protocol_1.HELPER_CHUNK_METHOD,
                params: {
                    id,
                    seq,
                    total,
                    data: base64.slice(seq * this.chunkBytes, (seq + 1) * this.chunkBytes)
                }
            };
            lines.push(JSON.stringify(frame));
        }
        const chunked = { __orcaChunked: true, total, bytes };
        lines.push(JSON.stringify({ jsonrpc: '2.0', id, result: chunked }));
        return lines;
    }
}
exports.HelperServer = HelperServer;
function createHelperServer(options) {
    return new HelperServer(options);
}
