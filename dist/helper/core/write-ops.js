"use strict";
// Shared write logic used by the local core (through ExecutionHost) and the
// remote helper engine. Pure after the injected backend: no child_process/fs
// imports here, so the helper can compile it standalone.
Object.defineProperty(exports, "__esModule", { value: true });
exports.statusDigestOf = statusDigestOf;
exports.statusDigestOfRepo = statusDigestOfRepo;
exports.runGitOpCore = runGitOpCore;
exports.commitScCore = commitScCore;
exports.stageScCore = stageScCore;
exports.unstageScCore = unstageScCore;
exports.discardScCore = discardScCore;
exports.checkoutScCore = checkoutScCore;
exports.syncScCore = syncScCore;
exports.gitFailureReason = gitFailureReason;
const model_1 = require("../model");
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
async function headInfo(backend) {
    const branchRaw = await gitSafe(backend, ['symbolic-ref', '--short', '-q', 'HEAD']);
    const branch = branchRaw.code === 0 ? branchRaw.stdout.trim() : null;
    const headRaw = await gitSafe(backend, ['rev-parse', '--verify', '-q', 'HEAD']);
    const head = headRaw.code === 0 ? headRaw.stdout.trim() : null;
    return { branch, head };
}
/** Stable digest of `git status --porcelain=v1 -z -uall` output for conflict checks. */
function statusDigestOf(rawStatus) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < rawStatus.length; i++) {
        const code = rawStatus.charCodeAt(i);
        h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
        h2 = (Math.imul(h2, 31) + code) >>> 0;
    }
    return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}
async function statusDigestOfRepo(backend) {
    const status = await gitSafe(backend, ['status', '--porcelain=v1', '-z', '-uall']);
    if (status.code !== 0)
        return null;
    return statusDigestOf(status.stdout);
}
async function checkWriteConflict(backend, expectedHead, statusDigest) {
    if (expectedHead !== undefined) {
        const headRaw = await gitSafe(backend, ['rev-parse', '--verify', '-q', 'HEAD']);
        const actual = headRaw.code === 0 ? headRaw.stdout.trim() : null;
        if (actual !== expectedHead) {
            return `HEAD changed since it was read (expected ${String(expectedHead)}, found ${String(actual)})`;
        }
    }
    if (statusDigest !== undefined) {
        const statusRaw = await gitSafe(backend, ['status', '--porcelain=v1', '-z', '-uall']);
        if (statusRaw.code !== 0) {
            return (statusRaw.stderr || statusRaw.stdout).trim() || 'git status failed';
        }
        const actual = statusDigestOf(statusRaw.stdout);
        if (actual !== statusDigest) {
            return `Working tree status changed since it was read (expected ${statusDigest}, found ${actual})`;
        }
    }
    return null;
}
function reasonOf(result, fallback) {
    return (result.stderr || result.stdout).trim() || fallback;
}
async function aheadBehindCounts(backend) {
    const result = await gitSafe(backend, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']);
    if (result.code !== 0)
        return null;
    const parts = result.stdout.trim().split(/\s+/).map((value) => Number(value));
    if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1]))
        return null;
    return { ahead: Math.max(0, parts[0]), behind: Math.max(0, parts[1]) };
}
/**
 * Optimized sync:
 * - local tracking says ahead>0/behind=0: try push directly (one network round trip);
 *   only fetch+reconcile if the push is rejected because remote moved;
 * - otherwise fetch once, fast-forward locally if behind, and push only if still ahead.
 * Up-to-date and behind-only syncs therefore avoid the unconditional second network op
 * that git pull + git push used to perform. Returns stage timings and whether the
 * working tree changed so the panel can skip a redundant sc.data rescan.
 */
async function performSync(backend) {
    const started = Date.now();
    const stages = [];
    const outputParts = [];
    const done = (fields) => ({
        ...fields,
        stages: fields.stages ?? stages,
        durationMs: Date.now() - started
    });
    const { branch, head: beforeHead } = await headInfo(backend);
    if (!branch)
        return done({ ok: false, reason: 'Detached HEAD cannot sync', head: beforeHead ?? null });
    const upstreamRaw = await gitSafe(backend, [
        'rev-parse',
        '--abbrev-ref',
        '--symbolic-full-name',
        '@{upstream}'
    ]);
    const upstream = upstreamRaw.code === 0 ? upstreamRaw.stdout.trim() || null : null;
    if (!upstream) {
        const origin = await gitSafe(backend, ['remote', 'get-url', 'origin']);
        if (origin.code !== 0) {
            return done({ ok: false, reason: 'No remote is configured', head: beforeHead ?? null });
        }
        const pushStarted = Date.now();
        const push = await gitSafe(backend, ['push', '-u', 'origin', branch]);
        const pushMs = Date.now() - pushStarted;
        const pushText = (push.stdout || push.stderr).trim();
        stages.push({
            name: 'push',
            durationMs: pushMs,
            detail: push.code === 0 ? 'pushed and set upstream' : pushText || 'git push failed'
        });
        if (push.code !== 0) {
            return done({
                ok: false,
                reason: pushText || 'git push failed',
                ...(pushText ? { output: pushText } : {}),
                head: beforeHead ?? null,
                upstream: `origin/${branch}`
            });
        }
        if (pushText)
            outputParts.push(pushText);
        const after = await aheadBehindCounts(backend);
        return done({
            ok: true,
            output: outputParts.join('\n'),
            upstream: `origin/${branch}`,
            ahead: after?.ahead ?? 0,
            behind: after?.behind ?? 0,
            head: beforeHead ?? null,
            workingTreeChanged: false
        });
    }
    let tracking = await aheadBehindCounts(backend);
    let ahead = tracking?.ahead ?? 0;
    let behind = tracking?.behind ?? 0;
    let workingTreeChanged = false;
    let fetched = false;
    if (tracking && ahead > 0 && behind === 0) {
        const pushStarted = Date.now();
        const push = await gitSafe(backend, ['push']);
        const pushMs = Date.now() - pushStarted;
        const pushText = (push.stderr || push.stdout).trim();
        if (push.code === 0) {
            stages.push({ name: 'push', durationMs: pushMs, detail: 'pushed' });
            if (pushText)
                outputParts.push(pushText);
            tracking = await aheadBehindCounts(backend);
            return done({
                ok: true,
                output: outputParts.join('\n'),
                upstream,
                ahead: tracking?.ahead ?? 0,
                behind: tracking?.behind ?? 0,
                head: beforeHead ?? null,
                workingTreeChanged: false
            });
        }
        if (!/rejected|non-fast-forward|fetch first|failed to push|updates were rejected/i.test(pushText)) {
            stages.push({ name: 'push', durationMs: pushMs, detail: pushText || 'git push failed' });
            return done({
                ok: false,
                reason: pushText || 'git push failed',
                ...(pushText ? { output: pushText } : {}),
                upstream,
                ahead,
                behind,
                head: beforeHead ?? null
            });
        }
        stages.push({
            name: 'push',
            durationMs: pushMs,
            skipped: true,
            detail: 'initial push rejected; fetching first'
        });
    }
    if (!fetched) {
        const fetchStarted = Date.now();
        const fetch = await gitSafe(backend, ['fetch']);
        const fetchMs = Date.now() - fetchStarted;
        const fetchText = (fetch.stdout || fetch.stderr).trim();
        if (fetch.code !== 0) {
            stages.push({ name: 'fetch', durationMs: fetchMs, detail: fetchText || 'git fetch failed' });
            return done({
                ok: false,
                reason: fetchText || 'git fetch failed',
                upstream,
                ahead,
                behind,
                head: beforeHead ?? null
            });
        }
        fetched = true;
        const fetchSummary = fetchText ? fetchText.split('\n')[0].trim().slice(0, 200) : '';
        stages.push({ name: 'fetch', durationMs: fetchMs, ...(fetchSummary ? { detail: fetchSummary } : {}) });
        if (fetchText)
            outputParts.push(fetchText);
    }
    tracking = await aheadBehindCounts(backend);
    if (!tracking) {
        return done({
            ok: false,
            reason: 'Cannot resolve upstream after fetch',
            upstream,
            ahead,
            behind,
            head: beforeHead ?? null
        });
    }
    ahead = tracking.ahead;
    behind = tracking.behind;
    if (behind > 0) {
        const pullStarted = Date.now();
        const merge = await gitSafe(backend, ['merge', '--ff-only', upstream]);
        const pullMs = Date.now() - pullStarted;
        const mergeText = (merge.stdout || merge.stderr).trim();
        if (merge.code !== 0) {
            stages.push({ name: 'pull', durationMs: pullMs, detail: mergeText || 'git pull --ff-only failed' });
            return done({
                ok: false,
                reason: mergeText || 'git pull --ff-only failed',
                ...(mergeText ? { output: mergeText } : {}),
                upstream,
                ahead,
                behind,
                head: beforeHead ?? null
            });
        }
        workingTreeChanged = true;
        stages.push({ name: 'pull', durationMs: pullMs, detail: 'fast-forwarded' });
        if (mergeText)
            outputParts.push(mergeText);
        tracking = await aheadBehindCounts(backend);
        ahead = tracking?.ahead ?? ahead;
        behind = tracking?.behind ?? 0;
    }
    else {
        stages.push({ name: 'pull', skipped: true, detail: 'already up to date' });
    }
    if (ahead > 0) {
        const pushStarted = Date.now();
        const push = await gitSafe(backend, ['push']);
        const pushMs = Date.now() - pushStarted;
        const pushText = (push.stderr || push.stdout).trim();
        if (push.code !== 0) {
            stages.push({ name: 'push', durationMs: pushMs, detail: pushText || 'git push failed' });
            return done({
                ok: false,
                reason: pushText || 'git push failed',
                ...(pushText ? { output: pushText } : {}),
                upstream,
                ahead,
                behind,
                head: beforeHead ?? null,
                workingTreeChanged
            });
        }
        stages.push({ name: 'push', durationMs: pushMs, detail: 'pushed' });
        if (pushText)
            outputParts.push(pushText);
    }
    else {
        stages.push({ name: 'push', skipped: true, detail: 'nothing to push' });
    }
    tracking = await aheadBehindCounts(backend);
    const { head: afterHead } = await headInfo(backend);
    if (afterHead !== beforeHead)
        workingTreeChanged = true;
    return done({
        ok: true,
        output: outputParts.join('\n'),
        upstream,
        ahead: tracking?.ahead ?? 0,
        behind: tracking?.behind ?? 0,
        head: afterHead ?? beforeHead ?? null,
        workingTreeChanged
    });
}
async function runGitOpCore(backend, input) {
    const runOp = async (args) => {
        const result = await gitSafe(backend, args);
        const output = (result.stdout || result.stderr).trim();
        return result.code === 0
            ? { ok: true, ...(output ? { output } : {}) }
            : { ok: false, reason: output || `git ${args[0] ?? ''} failed`, output };
    };
    switch (input.action) {
        case 'checkout-branch': {
            const ref = input.branch;
            const local = await gitSafe(backend, ['rev-parse', '--verify', '-q', `refs/heads/${ref}`]);
            if (local.code === 0)
                return runOp(['checkout', ref]);
            const remote = await gitSafe(backend, ['rev-parse', '--verify', '-q', `refs/remotes/${ref}`]);
            if (remote.code === 0) {
                const localName = ref.includes('/') ? ref.slice(ref.indexOf('/') + 1) : ref;
                const exists = await gitSafe(backend, ['rev-parse', '--verify', '-q', `refs/heads/${localName}`]);
                if (exists.code === 0)
                    return runOp(['checkout', localName]);
                const track = await gitSafe(backend, ['checkout', '-b', localName, '--track', ref]);
                if (track.code === 0)
                    return { ok: true, output: (track.stdout || track.stderr).trim() };
                return { ok: false, reason: (track.stderr || track.stdout).trim() || 'checkout failed' };
            }
            const tag = await gitSafe(backend, ['rev-parse', '--verify', '-q', `refs/tags/${ref}`]);
            if (tag.code === 0)
                return runOp(['checkout', '--detach', ref]);
            return { ok: false, reason: `Ref not found: ${ref}` };
        }
        case 'create-branch': {
            const args = input.checkout ? ['checkout', '-b', input.name] : ['branch', input.name];
            if (input.at)
                args.push(input.at);
            return runOp(args);
        }
        case 'delete-branch':
            return runOp(['branch', input.force ? '-D' : '-d', input.name]);
        case 'rename-branch':
            return runOp(['branch', '-m', input.oldName, input.newName]);
        case 'reset-branch':
            return runOp(['branch', '-f', input.branch, input.to]);
        case 'checkout-commit':
            return runOp(['checkout', '--detach', input.hash]);
        case 'cherry-pick':
            return runOp(['cherry-pick', input.hash]);
        case 'revert': {
            const parentsRaw = await gitSafe(backend, ['rev-list', '--parents', '-n', '1', input.hash]);
            const parentCount = parentsRaw.code === 0 ? Math.max(0, parentsRaw.stdout.trim().split(/\s+/).length - 1) : 0;
            const args = ['revert', '--no-edit'];
            if (parentCount > 1)
                args.push('-m', '1');
            args.push(input.hash);
            return runOp(args);
        }
        case 'drop-commit': {
            const parentsRaw = await gitSafe(backend, ['rev-list', '--parents', '-n', '1', input.hash]);
            if (parentsRaw.code !== 0)
                return { ok: false, reason: 'Commit not found' };
            const parts = parentsRaw.stdout.trim().split(/\s+/);
            if (parts.length < 2)
                return { ok: false, reason: 'Cannot drop a root commit' };
            const headRaw = await gitSafe(backend, ['rev-parse', 'HEAD']);
            if (headRaw.code === 0 && headRaw.stdout.trim() === input.hash) {
                return runOp(['reset', '--hard', 'HEAD~1']);
            }
            return runOp(['rebase', '--onto', `${input.hash}^`, input.hash]);
        }
        case 'merge':
            return runOp(['merge', '--no-edit', input.ref]);
        case 'rebase':
            return runOp(['rebase', input.ref]);
        case 'fetch': {
            const args = ['fetch'];
            if (input.prune)
                args.push('--prune');
            if (input.remote)
                args.push(input.remote);
            return runOp(args);
        }
        case 'pull': {
            const args = ['pull', '--ff-only'];
            if (input.remote)
                args.push(input.remote);
            if (input.branch)
                args.push(input.branch);
            return runOp(args);
        }
        case 'push': {
            const { branch } = await headInfo(backend);
            const branchName = input.branch ?? branch;
            if (!branchName)
                return { ok: false, reason: 'Detached HEAD: specify a branch to push' };
            const remote = input.remote ?? 'origin';
            const remoteCheck = await gitSafe(backend, ['remote', 'get-url', remote]);
            if (remoteCheck.code !== 0)
                return { ok: false, reason: `Remote not found: ${remote}` };
            const args = ['push'];
            if (input.force)
                args.push('--force');
            let setup = Boolean(input.setUpstream);
            if (!setup) {
                const upstreamRaw = await gitSafe(backend, [
                    'rev-parse',
                    '--abbrev-ref',
                    '--symbolic-full-name',
                    '@{upstream}'
                ]);
                if (upstreamRaw.code !== 0)
                    setup = true;
            }
            if (setup)
                args.push('-u');
            args.push(remote, branchName);
            return runOp(args);
        }
        case 'sync':
            return await performSync(backend);
        case 'add-tag': {
            const args = ['tag'];
            if (input.message)
                args.push('-a', input.name, '-m', input.message);
            else
                args.push(input.name);
            if (input.at)
                args.push(input.at);
            return runOp(args);
        }
        case 'delete-tag':
            return runOp(['tag', '-d', input.name]);
        case 'push-tag':
            return runOp(['push', input.remote ?? 'origin', `refs/tags/${input.name}`]);
        case 'stash': {
            const args = ['stash', 'push'];
            if (input.message)
                args.push('-m', input.message);
            if (input.stagedOnly)
                args.push('--staged');
            else if (input.includeUntracked)
                args.push('-u');
            return runOp(args);
        }
        case 'stash-apply':
            return runOp(['stash', 'apply', input.ref]);
        case 'stash-pop':
            return runOp(['stash', 'pop', input.ref]);
        case 'stash-drop':
            return runOp(['stash', 'drop', input.ref]);
        case 'stash-branch':
            return runOp(['stash', 'branch', input.name, input.ref]);
        case 'clean':
            return runOp(['clean', '-fd']);
        case 'reset-hard':
            return runOp(['reset', '--hard', 'HEAD']);
        case 'add-remote':
            return runOp(['remote', 'add', input.name, input.url]);
        case 'remove-remote':
            return runOp(['remote', 'remove', input.name]);
        case 'rename-remote':
            return runOp(['remote', 'rename', input.oldName, input.newName]);
        case 'set-remote-url':
            return runOp(['remote', 'set-url', input.name, input.url]);
        case 'prune-remote':
            return runOp(['remote', 'prune', input.name]);
    }
}
async function commitScCore(backend, input) {
    const amend = input.amend === true;
    if (!amend && (typeof input.message !== 'string' || !input.message.trim())) {
        return { committed: false, reason: 'Commit message is empty' };
    }
    if (input.mode !== 'all' && input.mode !== 'staged') {
        return { committed: false, reason: 'Invalid commit mode', code: 'forbidden_path' };
    }
    const conflict = await checkWriteConflict(backend, input.expectedHead, input.statusDigest);
    if (conflict)
        return { committed: false, reason: conflict, code: 'conflict' };
    if (input.mode === 'all') {
        const add = await gitSafe(backend, ['add', '-A']);
        if (add.code !== 0) {
            return { committed: false, reason: add.stderr.trim() || add.stdout.trim() || 'git add failed' };
        }
    }
    const commitArgs = ['commit'];
    if (amend)
        commitArgs.push('--amend');
    if (typeof input.message === 'string' && input.message.trim())
        commitArgs.push('-m', input.message);
    else if (amend)
        commitArgs.push('--no-edit');
    const commit = await gitSafe(backend, commitArgs);
    if (commit.code !== 0) {
        return {
            committed: false,
            reason: (commit.stderr || commit.stdout).trim() || 'git commit failed'
        };
    }
    const head = await gitSafe(backend, ['rev-parse', 'HEAD']);
    return { committed: true, hash: head.stdout.trim() };
}
async function stageScCore(backend, files) {
    const args = files && files.length > 0 ? ['add', '-A', '--', ...files] : ['add', '-A'];
    const result = await gitSafe(backend, args);
    return { ok: result.code === 0, reason: result.code === 0 ? undefined : result.stderr.trim() };
}
async function unstageScCore(backend, files) {
    const targets = files && files.length > 0 ? files : ['.'];
    let result = await gitSafe(backend, ['reset', '-q', 'HEAD', '--', ...targets]);
    if (result.code !== 0) {
        result = await gitSafe(backend, ['rm', '--cached', '-r', '-q', '--', ...targets]);
    }
    return { ok: result.code === 0, reason: result.code === 0 ? undefined : result.stderr.trim() };
}
async function discardScCore(backend, files) {
    const statusRaw = await gitSafe(backend, ['status', '--porcelain=v1', '-z', '-uall']);
    const changes = statusRaw.code === 0 ? (0, model_1.parsePorcelainStatus)(statusRaw.stdout) : [];
    const byPath = new Map();
    for (const change of changes) {
        byPath.set(change.path, change);
        if (change.origPath)
            byPath.set(change.origPath, change);
    }
    const hasHead = (await gitSafe(backend, ['rev-parse', '--verify', '-q', 'HEAD'])).code === 0;
    const targets = files.length > 0 ? files : changes.map((change) => change.path);
    const reasons = [];
    for (const file of targets) {
        const item = byPath.get(file);
        const untracked = item && (item.index === '?' || item.worktree === '?');
        if (untracked) {
            const removeError = backend.removeRepoFile(file);
            if (removeError)
                reasons.push(removeError);
            continue;
        }
        if (item && item.index === 'A') {
            const rm = await gitSafe(backend, ['rm', '--cached', '-f', '--', file]);
            if (rm.code !== 0 && hasHead) {
                const co = await gitSafe(backend, ['checkout', 'HEAD', '--', file]);
                if (co.code !== 0) {
                    reasons.push((co.stderr || co.stdout).trim());
                }
            }
            else if (rm.code === 0) {
                backend.removeRepoFile(file);
            }
            continue;
        }
        const restorePaths = item && item.origPath ? [item.origPath, file] : [file];
        const restore = hasHead
            ? await gitSafe(backend, ['checkout', 'HEAD', '--', ...restorePaths])
            : await gitSafe(backend, ['rm', '--cached', '-f', '--', file]);
        if (restore.code !== 0) {
            reasons.push((restore.stderr || restore.stdout).trim() || `discard failed for ${file}`);
        }
        else if (item && item.origPath && item.origPath !== file) {
            backend.removeRepoFile(file);
        }
    }
    return reasons.length > 0 ? { ok: false, reason: reasons.join('\n') } : { ok: true };
}
async function checkoutScCore(backend, ref) {
    const result = await runGitOpCore(backend, { path: '', action: 'checkout-branch', branch: ref });
    return { ok: result.ok, reason: result.reason };
}
async function syncScCore(backend) {
    return await performSync(backend);
}
/** Exported for tests and error classifiers that need consistent fallback text. */
function gitFailureReason(result, fallback) {
    return reasonOf(result, fallback);
}
