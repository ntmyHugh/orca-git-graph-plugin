"use strict";
// Pure metadata document logic shared by local core and the remote helper:
// payload builders, path allowlist helpers, CAS etags, atomic-write contract
// and idempotent git info/exclude updates over an injected backend.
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
exports.PREVIEW_DIFF_DOCUMENT_REL_PATH = exports.PREVIEW_GRAPH_DOCUMENT_REL_PATH = exports.MetadataConflictError = exports.EXCLUDE_RULE = exports.LOCAL_METADATA_NAMESPACE = exports.METADATA_VERSION = exports.DIFF_METADATA_SCHEMA = exports.GRAPH_METADATA_SCHEMA = void 0;
exports.hashString = hashString;
exports.etagOf = etagOf;
exports.isMetadataConflictError = isMetadataConflictError;
exports.sanitizeKey = sanitizeKey;
exports.graphDocumentRelPath = graphDocumentRelPath;
exports.diffDocumentRelPath = diffDocumentRelPath;
exports.buildGraphDocumentPayload = buildGraphDocumentPayload;
exports.buildDiffDocumentPayload = buildDiffDocumentPayload;
exports.ensureGitGraphExcludeCore = ensureGitGraphExcludeCore;
exports.writeGraphDocumentCore = writeGraphDocumentCore;
exports.writeDiffDocumentCore = writeDiffDocumentCore;
const node_crypto_1 = require("node:crypto");
const path = __importStar(require("node:path"));
exports.GRAPH_METADATA_SCHEMA = 'orca-git-graph.graph';
exports.DIFF_METADATA_SCHEMA = 'orca-git-graph.diff';
/** Bumped when metadata fields change; readers remain tolerant of older docs without these keys. */
exports.METADATA_VERSION = 2;
exports.LOCAL_METADATA_NAMESPACE = 'local';
exports.EXCLUDE_RULE = '/.orca-git-graph/';
function hashString(value) {
    let hash = 0;
    for (let i = 0; i < value.length; i++) {
        hash = (hash * 31 + value.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
}
/** Content etag (CAS token) for metadata documents. */
function etagOf(content) {
    return `sha256:${(0, node_crypto_1.createHash)('sha256').update(content, 'utf8').digest('hex')}`;
}
class MetadataConflictError extends Error {
    code = 'conflict';
    currentEtag;
    constructor(message, currentEtag) {
        super(message);
        this.name = 'MetadataConflictError';
        this.currentEtag = currentEtag;
    }
}
exports.MetadataConflictError = MetadataConflictError;
function isMetadataConflictError(value) {
    return (value instanceof MetadataConflictError ||
        (typeof value === 'object' &&
            value !== null &&
            value.name === 'MetadataConflictError' &&
            value.code === 'conflict'));
}
function sanitizeKey(key) {
    return key.replace(/[^a-zA-Z0-9._-]+/g, '_');
}
/** Stable preview Git Graph descriptor reused across repos/worktrees in the owning/bridge workspace. */
exports.PREVIEW_GRAPH_DOCUMENT_REL_PATH = '.orca-git-graph/preview.orcg';
function graphDocumentRelPath(repoKey, reuseTab = false) {
    return reuseTab ? exports.PREVIEW_GRAPH_DOCUMENT_REL_PATH : `.orca-git-graph/${sanitizeKey(repoKey)}.orcg`;
}
/**
 * Stable preview descriptor opened by Git Diff editor tabs. Every diff click
 * for the owning workspace/bridge overwrites this one document and re-opens
 * the same path so Orca reuses/focuses one tab instead of accumulating
 * per-file/per-revision tabs. The document payload still carries the exact
 * target file, scope, base/commit and repo path for the current click.
 */
exports.PREVIEW_DIFF_DOCUMENT_REL_PATH = '.orca-git-graph/diffs/preview.orcdiff';
function diffDocumentRelPath(pathValue, file, staged, base, commit, options = {}) {
    if (options.reuseTab !== false)
        return exports.PREVIEW_DIFF_DOCUMENT_REL_PATH;
    const scope = commit ? `commit-${base ?? 'root'}-${commit}` : staged ? 'staged' : 'unstaged';
    const fileSlug = sanitizeKey(file.replace(/[\\/]+/g, '_'));
    const digest = hashString(`${pathValue}|${options.hostId ?? ''}|${file}|${scope}`).toString(16);
    return `.orca-git-graph/diffs/${fileSlug}-${digest}.orcdiff`;
}
function resolveMetadataTarget(workspacePath, relFile) {
    const root = path.resolve(workspacePath);
    const file = path.resolve(root, relFile);
    const rel = path.relative(root, file);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(`Refusing metadata path outside workspace: ${relFile}`);
    }
    return { relFile, file };
}
function buildGraphDocumentPayload(input, canonicalRepoRoot) {
    return {
        schema: exports.GRAPH_METADATA_SCHEMA,
        version: exports.METADATA_VERSION,
        namespace: exports.LOCAL_METADATA_NAMESPACE,
        kind: 'git-graph',
        repoKey: input.repoKey,
        workspaceId: input.workspaceId,
        repoName: input.repoName,
        hostId: input.hostId,
        path: input.path,
        branch: input.branch,
        repoRoot: input.repoRoot ?? canonicalRepoRoot,
        updatedAt: Date.now()
    };
}
function buildDiffDocumentPayload(input, canonicalRepoRoot) {
    return {
        schema: exports.DIFF_METADATA_SCHEMA,
        version: exports.METADATA_VERSION,
        namespace: exports.LOCAL_METADATA_NAMESPACE,
        kind: 'git-diff',
        workspaceId: input.workspaceId,
        ...(input.repoKey !== undefined ? { repoKey: input.repoKey } : {}),
        ...(input.repoName !== undefined ? { repoName: input.repoName } : {}),
        ...(input.hostId !== undefined ? { hostId: input.hostId } : {}),
        path: input.path,
        file: input.file,
        staged: Boolean(input.staged),
        ...(input.base !== undefined ? { base: input.base } : {}),
        ...(input.commit !== undefined ? { commit: input.commit } : {}),
        repoRoot: input.repoRoot ?? canonicalRepoRoot
    };
}
function checkExpectedEtag(backend, target, expectedEtag) {
    if (expectedEtag === undefined)
        return;
    const existing = backend.readText(target.file);
    const currentEtag = existing === null ? null : etagOf(existing);
    if (currentEtag !== expectedEtag) {
        throw new MetadataConflictError(`Metadata conflict for ${target.relFile}: expected etag ${String(expectedEtag)}, current ${String(currentEtag)}`, currentEtag);
    }
}
/**
 * Ensures `/.orca-git-graph/` is present in the repository's shared exclude
 * file discovered through `git rev-parse --git-path info/exclude`. Idempotent
 * and workspace-relative (never writes `.gitignore`).
 */
async function ensureGitGraphExcludeCore(backend) {
    try {
        const excludeRaw = (await backend.git(['rev-parse', '--git-path', 'info/exclude'])).stdout.trim();
        if (!excludeRaw)
            return;
        const excludePath = backend.prepareExcludeTarget
            ? backend.prepareExcludeTarget(excludeRaw)
            : path.isAbsolute(excludeRaw)
                ? excludeRaw
                : path.resolve(backend.workspacePath, excludeRaw);
        if (!excludePath)
            return;
        const text = backend.readText(excludePath) ?? '';
        const hasRule = text.split(/\r?\n/).some((line) => line.trim() === exports.EXCLUDE_RULE);
        if (!hasRule) {
            backend.mkdirp(path.dirname(excludePath));
            const prefix = text.length > 0 && !text.endsWith('\n') ? `${text}\n` : text;
            backend.writeExclude(excludePath, `${prefix}${exports.EXCLUDE_RULE}\n`);
        }
    }
    catch (error) {
        const code = error?.code;
        if (code === 'forbidden_path' || code === 'conflict' || code === 'locked')
            throw error;
        /* exclude is best effort for ordinary fs errors */
    }
}
async function writeGraphDocumentCore(backend, input, options = {}) {
    const relFile = graphDocumentRelPath(input.repoKey, Boolean(input.reuseTab));
    const target = backend.prepareMetadataTarget
        ? backend.prepareMetadataTarget(relFile)
        : resolveMetadataTarget(backend.workspacePath, relFile);
    const payload = buildGraphDocumentPayload(input, backend.canonicalRepoRoot);
    const content = JSON.stringify(payload);
    const etag = etagOf(content);
    checkExpectedEtag(backend, target, options.expectedEtag);
    backend.mkdirp(path.dirname(target.file));
    backend.writeMetadata(target.file, content);
    await ensureGitGraphExcludeCore(backend);
    return { relFile, file: target.file, payload, etag };
}
async function writeDiffDocumentCore(backend, input, options = {}) {
    const stagedScope = Boolean(input.staged);
    const relFile = diffDocumentRelPath(input.path, input.file, stagedScope, input.base, input.commit, { reuseTab: input.reuseTab, hostId: input.hostId ?? null });
    const target = backend.prepareMetadataTarget
        ? backend.prepareMetadataTarget(relFile)
        : resolveMetadataTarget(backend.workspacePath, relFile);
    const payload = buildDiffDocumentPayload(input, backend.canonicalRepoRoot);
    const content = JSON.stringify(payload);
    const etag = etagOf(content);
    checkExpectedEtag(backend, target, options.expectedEtag);
    backend.mkdirp(path.dirname(target.file));
    backend.writeMetadata(target.file, content);
    await ensureGitGraphExcludeCore(backend);
    return { relFile, file: target.file, payload, etag };
}
