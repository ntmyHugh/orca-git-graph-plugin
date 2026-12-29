"use strict";
// Typed NDJSON JSON-RPC protocol shared by the helper engine, the SSH stdio
// transport and tests. Pure contract: no Node built-ins, no Orca imports.
Object.defineProperty(exports, "__esModule", { value: true });
exports.HELPER_ALL_OPS = exports.HELPER_WRITE_OPS = exports.HELPER_READ_OPS = exports.RemoteHelperError = exports.REMOTE_HELPER_ERROR_CODES = exports.HELPER_MAX_REF_LENGTH = exports.HELPER_MAX_PATH_LENGTH = exports.HELPER_MAX_LOG_OFFSET = exports.HELPER_MAX_LOG_LIMIT = exports.HELPER_MAX_RESPONSE_BYTES = exports.HELPER_MAX_FILE_TEXT_BYTES = exports.HELPER_MAX_PATCH_BYTES = exports.HELPER_MAX_REQUEST_BYTES = exports.HELPER_MAX_FRAME_BYTES = exports.HELPER_DEFAULT_CHUNK_BYTES = exports.HELPER_CHUNK_METHOD = exports.HELPER_VERSION = exports.HELPER_PROTOCOL_VERSION = void 0;
exports.isRemoteHelperErrorCode = isRemoteHelperErrorCode;
exports.isRemoteHelperError = isRemoteHelperError;
exports.remoteHelperError = remoteHelperError;
exports.isHelperWriteMethod = isHelperWriteMethod;
exports.helperOpNames = helperOpNames;
exports.isJsonRpcId = isJsonRpcId;
exports.isChunkNotification = isChunkNotification;
exports.HELPER_PROTOCOL_VERSION = 2;
exports.HELPER_VERSION = '0.4.0';
/** JSON-RPC method used for chunk frames before a chunked response. */
exports.HELPER_CHUNK_METHOD = 'orca/chunk';
/** Hard protocol caps (payloads above these are truncated or refused). */
exports.HELPER_DEFAULT_CHUNK_BYTES = 32 * 1024;
exports.HELPER_MAX_FRAME_BYTES = 16 * 1024 * 1024;
exports.HELPER_MAX_REQUEST_BYTES = 64 * 1024;
exports.HELPER_MAX_PATCH_BYTES = 2 * 1024 * 1024;
exports.HELPER_MAX_FILE_TEXT_BYTES = 1024 * 1024;
exports.HELPER_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
exports.HELPER_MAX_LOG_LIMIT = 5000;
exports.HELPER_MAX_LOG_OFFSET = 100000;
exports.HELPER_MAX_PATH_LENGTH = 4096;
exports.HELPER_MAX_REF_LENGTH = 1024;
exports.REMOTE_HELPER_ERROR_CODES = [
    'unauthorized',
    'forbidden_path',
    'not_a_repo',
    'not_found',
    'git_failed',
    'timeout',
    'too_large',
    'disconnected',
    'unsupported_version',
    'cancelled',
    'conflict',
    'locked',
    'uncertain'
];
function isRemoteHelperErrorCode(value) {
    return typeof value === 'string' && exports.REMOTE_HELPER_ERROR_CODES.includes(value);
}
class RemoteHelperError extends Error {
    code;
    retryable;
    detail;
    constructor(code, message, options = {}) {
        super(message);
        this.name = 'RemoteHelperError';
        this.code = code;
        this.retryable = options.retryable ?? (code === 'disconnected' || code === 'timeout');
        this.detail = options.detail;
    }
}
exports.RemoteHelperError = RemoteHelperError;
function isRemoteHelperError(value) {
    return value instanceof RemoteHelperError || (typeof value === 'object' && value !== null && value.name === 'RemoteHelperError' && isRemoteHelperErrorCode(value.code));
}
function remoteHelperError(code, message, detail) {
    return new RemoteHelperError(code, message, { detail });
}
exports.HELPER_READ_OPS = [
    'repo.resolve',
    'repo.discover',
    'status.batch',
    'sc.data',
    'graph.log',
    'graph.commitDetail',
    'graph.compare',
    'graph.refsContaining',
    'diff.file',
    'refs.branches',
    'remotes.list',
    'tags.detail',
    'stashes.list',
    'file.stat'
];
exports.HELPER_WRITE_OPS = [
    'sc.commit',
    'sc.stage',
    'sc.unstage',
    'sc.discard',
    'sc.checkout',
    'sc.sync',
    'git.op',
    'metadata.writeGraph',
    'metadata.writeDiff'
];
exports.HELPER_ALL_OPS = [...exports.HELPER_READ_OPS, ...exports.HELPER_WRITE_OPS];
function isHelperWriteMethod(method) {
    return exports.HELPER_WRITE_OPS.includes(method);
}
function helperOpNames() {
    return exports.HELPER_ALL_OPS.map(String);
}
function isJsonRpcId(value) {
    return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}
function isChunkNotification(value) {
    if (!value || typeof value !== 'object')
        return false;
    const frame = value;
    if (frame.method !== exports.HELPER_CHUNK_METHOD)
        return false;
    const params = frame.params;
    return Boolean(params &&
        isJsonRpcId(params.id) &&
        typeof params.seq === 'number' &&
        typeof params.total === 'number' &&
        typeof params.data === 'string');
}
