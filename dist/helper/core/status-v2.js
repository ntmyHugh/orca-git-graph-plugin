"use strict";
// Pure parser for `git status --porcelain=v2 -z --branch` output shared by the
// local host scan and the remote helper status.batch RPC.
Object.defineProperty(exports, "__esModule", { value: true });
exports.parsePorcelainV2 = parsePorcelainV2;
function isIgnoredMetadataPath(filePath) {
    const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
    return normalized === '.orca-git-graph' || normalized.startsWith('.orca-git-graph/');
}
function pathAfterSpaces(record, spaces) {
    let index = -1;
    for (let i = 0; i < spaces; i++) {
        index = record.indexOf(' ', index + 1);
        if (index < 0)
            return null;
    }
    return record.slice(index + 1);
}
function parsePorcelainV2(raw) {
    const status = {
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
        total: 0
    };
    if (!raw)
        return status;
    const fields = raw.split('\0');
    for (let i = 0; i < fields.length; i++) {
        const record = fields[i];
        if (!record)
            continue;
        if (record.startsWith('# ')) {
            if (record.startsWith('# branch.oid ')) {
                const value = record.slice('# branch.oid '.length).trim();
                status.head = value === '(initial)' || value === '' ? null : value;
            }
            else if (record.startsWith('# branch.head ')) {
                const value = record.slice('# branch.head '.length).trim();
                if (value === '(detached)') {
                    status.detached = true;
                    status.branch = null;
                }
                else {
                    status.detached = false;
                    status.branch = value && value !== '(unknown)' ? value : null;
                }
            }
            else if (record.startsWith('# branch.upstream ')) {
                const value = record.slice('# branch.upstream '.length).trim();
                status.upstream = value || null;
            }
            else if (record.startsWith('# branch.ab ')) {
                const match = /\+(\d+)\s+-(\d+)/.exec(record.slice('# branch.ab '.length));
                if (match) {
                    status.ahead = Number(match[1]) || 0;
                    status.behind = Number(match[2]) || 0;
                }
            }
            continue;
        }
        const kind = record[0];
        if (kind === '?') {
            const filePath = record.slice(2);
            if (!isIgnoredMetadataPath(filePath)) {
                status.untracked++;
                status.total++;
            }
            continue;
        }
        if (kind === '!')
            continue;
        if (kind === '1' || kind === '2' || kind === 'u') {
            let filePath = null;
            let origPath = null;
            if (kind === '1')
                filePath = pathAfterSpaces(record, 8);
            else if (kind === '2') {
                filePath = pathAfterSpaces(record, 9);
                if (i + 1 < fields.length) {
                    origPath = fields[i + 1];
                    i++;
                }
            }
            else {
                filePath = pathAfterSpaces(record, 10);
            }
            if (!filePath)
                continue;
            if (isIgnoredMetadataPath(filePath) || (origPath !== null && isIgnoredMetadataPath(origPath))) {
                continue;
            }
            if (kind === 'u') {
                status.conflicted++;
                status.total++;
                continue;
            }
            const xy = record.slice(2, 4);
            const x = xy[0] ?? '.';
            const y = xy[1] ?? '.';
            if (x !== '.' && x !== ' ')
                status.staged++;
            if (y !== '.' && y !== ' ')
                status.unstaged++;
            status.total++;
            continue;
        }
    }
    return status;
}
