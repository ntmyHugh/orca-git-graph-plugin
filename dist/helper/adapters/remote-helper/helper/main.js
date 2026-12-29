"use strict";
// Deployable helper entrypoint (Node >= 20, zero runtime dependencies).
// Usage: node main.js --stdio --allow-root <absolute path> [--allow-root ...]
// Protocol: NDJSON JSON-RPC 2.0 on stdin/stdout; diagnostics only on stderr.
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
const readline = __importStar(require("node:readline"));
const helper_protocol_1 = require("../../../core/helper-protocol");
const server_1 = require("./server");
function parseCliArgs(argv) {
    const parsed = { stdio: false, allowRoots: [] };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--stdio') {
            parsed.stdio = true;
        }
        else if (arg === '--allow-root') {
            const value = argv[++i];
            if (!value)
                throw new Error('--allow-root requires a path');
            parsed.allowRoots.push(value);
        }
        else if (arg === '--chunk-bytes') {
            const value = Number(argv[++i]);
            if (!Number.isFinite(value) || value <= 0)
                throw new Error('--chunk-bytes requires a positive integer');
            parsed.chunkBytes = Math.floor(value);
        }
        else if (arg === '--network-timeout-ms') {
            const value = Number(argv[++i]);
            if (!Number.isFinite(value) || value <= 0) {
                throw new Error('--network-timeout-ms requires a positive integer');
            }
            parsed.networkTimeoutMs = Math.floor(value);
        }
        else if (arg === '--version') {
            process.stderr.write(`orca-git-graph-helper ${helper_protocol_1.HELPER_VERSION}\n`);
            process.exit(0);
        }
        else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }
    if (!parsed.stdio)
        throw new Error('--stdio is required');
    if (parsed.allowRoots.length === 0)
        throw new Error('at least one --allow-root is required');
    return parsed;
}
async function run() {
    let args;
    try {
        args = parseCliArgs(process.argv.slice(2));
    }
    catch (error) {
        process.stderr.write(`orca-git-graph-helper: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(2);
        return;
    }
    let networkTimeoutMs = args.networkTimeoutMs;
    if (networkTimeoutMs === undefined) {
        const raw = process.env.ORCA_GIT_GRAPH_NETWORK_TIMEOUT_MS;
        if (typeof raw === 'string' && raw.trim()) {
            const value = Number(raw);
            if (Number.isFinite(value) && value > 0)
                networkTimeoutMs = Math.floor(value);
        }
    }
    const options = {
        allowRoots: args.allowRoots,
        ...(args.chunkBytes !== undefined ? { chunkBytes: args.chunkBytes } : {}),
        ...(networkTimeoutMs !== undefined ? { networkTimeoutMs } : {})
    };
    let server;
    try {
        server = new server_1.HelperServer(options);
    }
    catch (error) {
        process.stderr.write(`orca-git-graph-helper: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(2);
        return;
    }
    process.stdout.on('error', () => {
        /* client went away (EPIPE): exit quietly */
        process.exit(0);
    });
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    const MAX_CONCURRENT_READS = 6;
    const inFlight = new Set();
    let writeTail = Promise.resolve();
    const readQueue = [];
    let activeReads = 0;
    let closing = false;
    const execute = async (line) => {
        try {
            const responses = await server.handleLine(line);
            if (responses.length > 0) {
                // Write every frame of one response batch in a single stdout write so
                // concurrent responses cannot interleave chunk frames and final result.
                process.stdout.write(responses.join('\n') + '\n');
            }
        }
        catch (error) {
            // handleLine maps expected failures; this is only a last-resort guard.
            process.stderr.write(`orca-git-graph-helper: internal error: ${error instanceof Error ? error.message : String(error)}\n`);
        }
    };
    const track = (promise) => {
        inFlight.add(promise);
        void promise.finally(() => inFlight.delete(promise));
    };
    const scheduleRead = (line) => {
        const run = (async () => {
            if (activeReads >= MAX_CONCURRENT_READS) {
                await new Promise((resolve) => readQueue.push(resolve));
            }
            activeReads++;
            try {
                await execute(line);
            }
            finally {
                activeReads--;
                const next = readQueue.shift();
                if (next)
                    next();
            }
        })();
        track(run);
    };
    const scheduleWrite = (line) => {
        // Writes stay ordered (sync/commit/stage/...); reads and network ops can run
        // concurrently instead of blocking the entire helper request stream.
        writeTail = writeTail.then(() => execute(line), () => execute(line));
        track(writeTail);
    };
    rl.on('line', (line) => {
        if (!line.trim())
            return;
        let method = '';
        try {
            const frame = JSON.parse(line);
            if (frame && typeof frame.method === 'string')
                method = frame.method;
        }
        catch {
            /* execute() maps malformed frames */
        }
        if (method && (0, helper_protocol_1.isHelperWriteMethod)(method))
            scheduleWrite(line);
        else
            scheduleRead(line);
    });
    const finish = () => {
        if (closing)
            return;
        closing = true;
        void Promise.allSettled([...inFlight]).finally(() => process.exit(0));
    };
    rl.on('close', finish);
    process.on('SIGINT', finish);
    process.on('SIGTERM', finish);
}
void run();
