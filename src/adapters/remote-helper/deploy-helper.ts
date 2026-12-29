// One-click/automatic remote helper deployment over the configured SSH
// connection/auth (agent/key/password askpass, IPv4/ControlMaster fallbacks).
// The helper bundle is packaged in-memory as pure Node tar.gz (no local
// tar/scp), transferred via SSH stdin, verified/extracted/backed up atomically
// by a fixed remote Node script, then verified with the normal helper hello.

import * as crypto from 'node:crypto'
import {
  RemoteConfigError,
  validateSshConnectionConfig,
  type TempRemoteHostConfig
} from '../../core/remote-config'
import { HELPER_VERSION, RemoteHelperError } from '../../core/helper-protocol'
import type { RemoteDeployHelperOutput } from '../../model'
import {
  defaultHelperPathForHome,
  helperBaseDirFromPath,
  validateRemoteHelperPathComponents,
  packageHelperBundle,
  type HelperBundle,
  type PackageHelperOptions
} from './helper-bundle'
import {
  createSshStdioTransport,
  redactSshSecrets,
  runSshCommand,
  shellQuotePosix,
  validatePosixRemotePath,
  type SshCommandConnectionOptions,
  type SshCredentialSecrets,
  type SpawnTransportChild
} from './ssh-stdio-transport'

export interface DeployHelperOptions {
  mapping: TempRemoteHostConfig
  secrets?: SshCredentialSecrets
  /** Optional override from the UI/saved form; blank means default from $HOME. */
  helperPath?: string
  /** Optional override; blank means auto-detect Node >=20 on the remote host. */
  nodePath?: string
  /** Skip the upload when the existing helper already matches the local manifest/hashes. */
  ifNeeded?: boolean
  bundleRoot?: string
  pluginRoot?: string
  /** Test hooks forwarded to the SSH runner/hello transport. */
  sshBinary?: string
  spawnImpl?: SpawnTransportChild
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  ipv4?: boolean
  controlMaster?: boolean
  controlPath?: string
  connectTimeoutSec?: number
  askpassTmpDir?: string
  askpassNodePath?: string
  commandTimeoutMs?: number
  helloTimeoutMs?: number
  verifyHello?: boolean
}

export interface DeployHelperResult extends RemoteDeployHelperOutput {
  helperWasEmpty?: boolean
  nodeWasEmpty?: boolean
  resolvedBaseDir?: string
}

interface ProbeInfo {
  uname: string
  home: string
  gitVersion: string
  nodePath: string
  nodeVersion: string
  autoDetectedNode: boolean
}

export const REMOTE_PROBE_SCRIPT_BODY = String.raw`
if [ -z "\${HOME:-}" ]; then
  printf 'error=HOME is not set on the remote host\n'
  exit 0
fi
uname_s=$(uname -s 2>/dev/null || printf 'unknown')
printf 'uname=%s\n' "$uname_s"
case "$uname_s" in
  MINGW*|MSYS*|CYGWIN*|Windows_NT*)
    printf 'error=Remote host must be POSIX; got uname=%s\n' "$uname_s"
    exit 0
    ;;
esac
printf 'home=%s\n' "$HOME"
if ! command -v git >/dev/null 2>&1; then
  printf 'error=git is required on the remote host\n'
  exit 0
fi
git_v=$(git --version 2>/dev/null | head -n 1 | tr -d '\r')
printf 'gitVersion=%s\n' "$git_v"
explicit_node=__EXPLICIT_NODE__
auto=1
if [ -n "$explicit_node" ]; then auto=0; fi
best_path=""
best_major=0
best_version=""
old_path=""
old_major=0
old_version=""
check_node() {
  p="$1"
  [ -n "$p" ] || return 0
  [ -x "$p" ] || return 0
  v=$("$p" --version 2>/dev/null | head -n 1 | tr -d '\r')
  [ -n "$v" ] || return 0
  major=$(printf '%s' "$v" | sed -E 's/^v?([0-9]+).*/\1/')
  case "$major" in ''|*[!0-9]*) return 0;; esac
  if [ "$major" -ge 20 ]; then
    if [ -z "$best_path" ] || [ "$major" -gt "$best_major" ]; then
      best_path="$p"
      best_major="$major"
      best_version="$v"
    fi
  else
    if [ -z "$old_path" ] || [ "$major" -gt "$old_major" ]; then
      old_path="$p"
      old_major="$major"
      old_version="$v"
    fi
  fi
  return 0
}
if [ "$auto" = "0" ]; then
  check_node "$explicit_node"
  if [ -z "$best_path" ]; then
    if [ -n "$old_path" ]; then
      printf 'error=Configured nodePath %s is %s; Node.js >=20 is required for the helper. Install Node >=20 or update nodePath.\n' "$explicit_node" "$old_version"
    else
      printf 'error=Configured nodePath %s is missing or not executable; install Node.js >=20 at that path or clear nodePath to auto-detect.\n' "$explicit_node"
    fi
    exit 0
  fi
else
  if command -v node >/dev/null 2>&1; then check_node "$(command -v node)"; fi
  if [ -d "$HOME/.nvm/versions/node" ]; then
    for d in "$HOME"/.nvm/versions/node/*; do
      [ -d "$d" ] || continue
      check_node "$d/bin/node"
    done
  fi
  for p in "$HOME/.local/bin/node" "$HOME/.volta/bin/node" "/usr/local/bin/node" "/usr/bin/node"; do
    [ -x "$p" ] && check_node "$p"
  done
  if [ -z "$best_path" ]; then
    if [ -n "$old_path" ]; then
      printf 'error=Node.js >=20 is required, but only %s (%s) was found on the remote host. Install Node >=20 (for example with nvm) or set nodePath in the mapping.\n' "$old_path" "$old_version"
    else
      printf 'error=Node.js >=20 was not found on the remote host (checked PATH, ~/.nvm/versions/node, ~/.local/bin, ~/.volta/bin, /usr/local/bin, /usr/bin). Install Node >=20 or set nodePath in the mapping.\n'
    fi
    exit 0
  fi
fi
printf 'nodePath=%s\n' "$best_path"
printf 'nodeVersion=%s\n' "$best_version"
if [ "$auto" = "1" ]; then printf 'autoDetectedNode=1\n'; else printf 'autoDetectedNode=0\n'; fi
printf 'ok=1\n'
`

export function buildProbeScript(explicitNodePath?: string): string {
  const explicit = explicitNodePath ? shellQuotePosix(explicitNodePath) : "''"
  return `#!/bin/sh\n${REMOTE_PROBE_SCRIPT_BODY.replace('__EXPLICIT_NODE__', explicit)}`
}

export function parseProbeOutput(
  stdout: string
): { ok: true; info: ProbeInfo } | { ok: false; error: string } {
  const fields: Record<string, string> = {}
  for (const line of stdout.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    fields[line.slice(0, eq)] = line.slice(eq + 1)
  }
  if (fields.error) return { ok: false, error: fields.error }
  if (fields.ok !== '1') return { ok: false, error: 'Remote probe did not complete successfully' }
  const uname = fields.uname || ''
  if (!uname || /^(MINGW|MSYS|CYGWIN|Windows_NT)/i.test(uname)) {
    return { ok: false, error: `Remote host must be POSIX; got uname=${uname || 'unknown'}` }
  }
  const home = fields.home || ''
  const homeError = validateRemoteHelperPathComponents(home, 'Remote HOME')
  if (homeError) return { ok: false, error: homeError }
  const gitVersion = fields.gitVersion || ''
  if (!gitVersion) return { ok: false, error: 'git is required on the remote host' }
  const nodePathError = validatePosixRemotePath(fields.nodePath || '', 'Remote nodePath')
  if (nodePathError) return { ok: false, error: nodePathError }
  const nodeVersion = fields.nodeVersion || ''
  const majorMatch = nodeVersion.match(/^v?(\d+)/)
  const major = majorMatch ? Number(majorMatch[1]) : NaN
  if (!Number.isFinite(major) || major < 20) {
    return {
      ok: false,
      error: `Node.js >=20 is required on the remote host; resolved ${fields.nodePath || 'node'} (${nodeVersion || 'unknown version'})`
    }
  }
  return {
    ok: true,
    info: {
      uname,
      home,
      gitVersion,
      nodePath: fields.nodePath!,
      nodeVersion,
      autoDetectedNode: fields.autoDetectedNode === '1'
    }
  }
}

export const REMOTE_INSPECT_SCRIPT = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const baseDir = process.argv[1];
const manifest = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
const helperDir = path.join(baseDir, 'helper');
try {
  if (!fs.existsSync(helperDir) || !fs.statSync(helperDir).isDirectory()) {
    process.stdout.write(JSON.stringify({ upToDate: false, exists: false }));
    process.exit(0);
  }
  for (const entry of manifest.files) {
    const rel = entry.path.startsWith('helper/') ? entry.path.slice(7) : entry.path;
    if (!rel || rel.includes('..') || rel.startsWith('/') || rel.includes('\\')) {
      process.stdout.write(JSON.stringify({ upToDate: false, error: 'invalid manifest path' }));
      process.exit(0);
    }
    const dest = path.join(helperDir, ...rel.split('/'));
    if (!fs.existsSync(dest) || !fs.statSync(dest).isFile()) {
      process.stdout.write(JSON.stringify({ upToDate: false, exists: false }));
      process.exit(0);
    }
    const data = fs.readFileSync(dest);
    const sha = crypto.createHash('sha256').update(data).digest('hex');
    if (sha !== entry.sha256) {
      process.stdout.write(JSON.stringify({ upToDate: false, exists: true }));
      process.exit(0);
    }
  }
  process.stdout.write(JSON.stringify({ upToDate: true, exists: true, files: manifest.files.length, helperVersion: manifest.helperVersion }));
} catch (error) {
  process.stdout.write(JSON.stringify({ upToDate: false, error: error && error.message ? error.message : String(error) }));
}
`

export const REMOTE_DEPLOY_SCRIPT = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const baseDir = process.argv[1];
const stagingId = process.argv[2];
const manifest = JSON.parse(Buffer.from(process.argv[3], 'base64').toString('utf8'));
const stagingDir = path.join(baseDir, '.helper.tmp-' + stagingId);
const stagedHelper = path.join(stagingDir, 'helper');
let backupPath = null;
function cleanup() {
  try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
}
try {
  if (!baseDir || !baseDir.startsWith('/') || baseDir.includes('\\') || baseDir.split('/').includes('..')) {
    throw new Error('Deployment base directory must be an absolute POSIX path');
  }
  if (!/^[A-Za-z0-9-]+$/.test(stagingId)) throw new Error('Invalid staging id');
  if (!manifest || typeof manifest.helperVersion !== 'string' || !Array.isArray(manifest.files)) {
    throw new Error('Invalid helper manifest');
  }
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o755 });
  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o755 });
  const encoded = fs.readFileSync(0, 'utf8').trim();
  if (!encoded) throw new Error('Empty helper archive upload');
  const tar = zlib.gunzipSync(Buffer.from(encoded, 'base64'));
  let offset = 0;
  let files = 0;
  let bytes = 0;
  const seen = new Set();
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    let headerAllZero = true;
    for (let i = 0; i < 512; i++) { if (header[i] !== 0) { headerAllZero = false; break; } }
    if (headerAllZero) break;
    const storedChecksum = parseInt(header.subarray(148, 156).toString('ascii').replace(/\0.*$/, '').trim(), 8);
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += (i >= 148 && i < 156) ? 0x20 : header[i];
    if (!Number.isFinite(storedChecksum) || storedChecksum !== checksum) {
      throw new Error('Helper archive is corrupt (tar checksum mismatch)');
    }
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const name = prefix ? prefix + '/' + rawName : rawName;
    const sizeRaw = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeRaw, 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('Invalid helper tar entry size');
    const type = String.fromCharCode(header[156] || 0x30);
    const data = Buffer.from(tar.subarray(offset + 512, offset + 512 + size));
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type !== '0' && type !== '\0') continue;
    if (!name.startsWith('helper/')) throw new Error('Unexpected helper archive entry: ' + name);
    const rel = name.slice('helper/'.length);
    if (!rel || rel.includes('\\') || rel.startsWith('/') || rel.split('/').includes('..') || rel.split('/').includes('')) {
      throw new Error('Unsafe helper archive path: ' + name);
    }
    if (seen.has(rel)) throw new Error('Duplicate helper archive entry: ' + rel);
    seen.add(rel);
    const dest = path.join(stagedHelper, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o755 });
    fs.writeFileSync(dest, data, { mode: 0o644 });
    files++;
    bytes += data.length;
  }
  if (files !== manifest.files.length) {
    throw new Error('Helper file count mismatch: expected ' + manifest.files.length + ', got ' + files);
  }
  for (const entry of manifest.files) {
    const rel = entry.path.startsWith('helper/') ? entry.path.slice(7) : entry.path;
    const dest = path.join(stagedHelper, ...rel.split('/'));
    if (!fs.existsSync(dest) || !fs.statSync(dest).isFile()) {
      throw new Error('Missing deployed helper file: ' + entry.path);
    }
    const data = fs.readFileSync(dest);
    const sha = crypto.createHash('sha256').update(data).digest('hex');
    if (sha !== entry.sha256 || data.length !== entry.size) {
      throw new Error('Helper file verification failed: ' + entry.path);
    }
  }
  const mainPath = path.join(stagedHelper, 'adapters', 'remote-helper', 'helper', 'main.js');
  if (!fs.existsSync(mainPath)) throw new Error('Deployed helper main.js is missing');
  const protocolPath = path.join(stagedHelper, 'core', 'helper-protocol.js');
  const protocol = fs.readFileSync(protocolPath, 'utf8');
  const versionMatch = protocol.match(/HELPER_VERSION\s*=\s*['"]([^'"]+)['"]/);
  if (!versionMatch || versionMatch[1] !== manifest.helperVersion) {
    throw new Error('Helper version verification failed: expected ' + manifest.helperVersion);
  }
  const helperDir = path.join(baseDir, 'helper');
  if (fs.existsSync(helperDir)) {
    const d = new Date();
    const pad = function (n) { return String(n).padStart(2, '0'); };
    const stamp = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    const baseBackup = path.join(baseDir, 'helper.bak-' + stamp);
    backupPath = baseBackup;
    let suffix = 2;
    while (fs.existsSync(backupPath)) {
      backupPath = baseBackup + '-' + suffix;
      suffix++;
    }
    fs.renameSync(helperDir, backupPath);
  }
  try {
    fs.renameSync(stagedHelper, helperDir);
  } catch (renameError) {
    if (backupPath) {
      try {
        if (fs.existsSync(backupPath) && !fs.existsSync(helperDir)) fs.renameSync(backupPath, helperDir);
      } catch {}
      backupPath = null;
    }
    throw renameError;
  }
  cleanup();
  process.stdout.write(JSON.stringify({
    ok: true,
    helperPath: path.join(helperDir, 'adapters', 'remote-helper', 'helper', 'main.js'),
    helperVersion: manifest.helperVersion,
    files: files,
    bytes: bytes,
    backup: backupPath || undefined
  }));
} catch (error) {
  cleanup();
  process.stdout.write(JSON.stringify({ ok: false, error: error && error.message ? error.message : String(error) }));
  process.exitCode = 1;
}
`

function parseJsonLine(stdout: string): Record<string, unknown> | null {
  const lines = stdout.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue
    try {
      const parsed = JSON.parse(lines[i])
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch {
      /* keep looking */
    }
  }
  return null
}

function connectionOptions(
  mapping: TempRemoteHostConfig,
  secrets: SshCredentialSecrets | undefined,
  options: DeployHelperOptions
): SshCommandConnectionOptions {
  return {
    sshTarget: mapping.sshTarget,
    sshHost: mapping.sshHost,
    sshPort: mapping.sshPort,
    sshUser: mapping.sshUser,
    authMethod: mapping.authMethod ?? 'agent',
    keyPath: mapping.keyPath,
    password: secrets?.password,
    keyPassphrase: secrets?.keyPassphrase,
    sshBinary: options.sshBinary,
    spawnImpl: options.spawnImpl,
    env: options.env,
    platform: options.platform,
    ipv4: options.ipv4,
    controlMaster: options.controlMaster,
    controlPath: options.controlPath,
    connectTimeoutSec: options.connectTimeoutSec,
    askpassTmpDir: options.askpassTmpDir,
    askpassNodePath: options.askpassNodePath
  }
}

function authHint(redacted: string, authHintNeeded: boolean): string {
  if (!authHintNeeded || /SSH_ASKPASS_REQUIRE=force support/.test(redacted)) return redacted
  if (!/askpass|Permission denied|passphrase|tty|CreateProcessW|posix_spawn|No such file|timed out/i.test(redacted)) {
    return redacted
  }
  return `${redacted} (SSH password/key-passphrase auth requires OpenSSH SSH_ASKPASS_REQUIRE=force support: OpenSSH 8.4+, Windows OpenSSH 8.6+; use Agent/SSH config or a key without passphrase if unsupported)`
}

export async function deployHelperViaSsh(options: DeployHelperOptions): Promise<DeployHelperResult> {
  const mapping = options.mapping
  const secrets = options.secrets
  const helperWasEmpty = !(options.helperPath?.trim() || mapping.helperPath?.trim())
  const nodeWasEmpty = !(options.nodePath?.trim() || mapping.nodePath?.trim())
  const secretValues = [secrets?.password, secrets?.keyPassphrase]
  const redact = (text: string): string => redactSshSecrets(text, secretValues)
  const fail = (error: string, code: string, extra: Partial<DeployHelperResult> = {}): DeployHelperResult => ({
    ok: false,
    code,
    error: redact(error),
    helperWasEmpty,
    nodeWasEmpty,
    ...extra
  })

  let bundle: HelperBundle
  try {
    bundle = packageHelperBundle({
      bundleRoot: options.bundleRoot,
      pluginRoot: options.pluginRoot
    } satisfies PackageHelperOptions)
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error), 'helper_bundle_missing')
  }

  const connectionCheck = validateSshConnectionConfig(mapping as unknown as Record<string, unknown>)
  if (connectionCheck.errors.length > 0) {
    return fail(connectionCheck.errors.join('; '), 'invalid_config')
  }
  const authMethod = mapping.authMethod ?? 'agent'
  if (authMethod === 'password' && (!secrets?.password || secrets.password.length === 0)) {
    return fail(
      `SSH password authentication requires a saved password for mapping ${mapping.hostKey}; enter it in Remote Mapping Settings and save before deploying`,
      'missing_password'
    )
  }

  const requestedNodePath = (options.nodePath !== undefined ? options.nodePath : mapping.nodePath ?? '').trim()
  if (requestedNodePath) {
    const nodeError = validatePosixRemotePath(requestedNodePath, 'nodePath')
    if (nodeError) return fail(nodeError, 'invalid_node_path')
  }
  const requestedHelperPath = (options.helperPath !== undefined ? options.helperPath : mapping.helperPath ?? '').trim()
  let explicitBaseDir: string | null = null
  let explicitHelperPath: string | null = null
  if (requestedHelperPath) {
    const checked = helperBaseDirFromPath(requestedHelperPath)
    if (!checked.ok) return fail(checked.error, 'invalid_helper_path')
    explicitBaseDir = checked.baseDir
    explicitHelperPath = checked.helperPath
  }

  const conn = connectionOptions(mapping, secrets, options)
  const needsAuthHint = authMethod === 'password' || (authMethod === 'key' && Boolean(secrets?.keyPassphrase))
  const commandTimeoutMs = Math.max(1000, options.commandTimeoutMs ?? 120000)

  // 1) Probe POSIX/git/HOME/Node (explicit nodePath or auto-detect >=20).
  let probeResult: Awaited<ReturnType<typeof runSshCommand>>
  try {
    probeResult = await runSshCommand(conn, 'sh -s', {
      stdin: buildProbeScript(requestedNodePath || undefined),
      timeoutMs: Math.min(commandTimeoutMs, 30000)
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const code = error instanceof RemoteConfigError ? 'invalid_config' : 'ssh_failed'
    return fail(authHint(redact(message), needsAuthHint), code)
  }
  if (probeResult.code !== 0 && !probeResult.stdout.includes('error=')) {
    return fail(
      authHint(
        redact(probeResult.stderr.trim() || `Remote SSH probe failed (exit code ${String(probeResult.code)})`),
        needsAuthHint
      ),
      'ssh_failed'
    )
  }
  const parsedProbe = parseProbeOutput(probeResult.stdout)
  if (!parsedProbe.ok) {
    const message = parsedProbe.error || probeResult.stderr.trim() || 'Remote SSH probe failed'
    const code = /POSIX/i.test(message)
      ? 'platform_unsupported'
      : /git is required/i.test(message)
        ? 'git_missing'
        : /Node\.js >=20|Node >=20|nodePath/i.test(message)
          ? /missing or not executable|was not found/i.test(message) && !/only /i.test(message)
            ? 'node_missing'
            : 'node_old'
          : /HOME is not set/i.test(message)
            ? 'probe_failed'
            : 'probe_failed'
    return fail(authHint(redact(message), needsAuthHint), code)
  }
  const probe = parsedProbe.info
  const nodePath = probe.nodePath
  let baseDir: string
  let helperPath: string
  if (explicitBaseDir && explicitHelperPath) {
    baseDir = explicitBaseDir
    helperPath = explicitHelperPath
  } else {
    const defaults = defaultHelperPathForHome(probe.home)
    baseDir = defaults.baseDir
    helperPath = defaults.helperPath
  }
  if (helperBaseDirFromPath(helperPath).ok === false) {
    return fail(`Invalid resolved helperPath: ${helperPath}`, 'invalid_helper_path', {
      resolvedBaseDir: baseDir
    })
  }
  const baseResult = {
    helperWasEmpty,
    nodeWasEmpty,
    resolvedBaseDir: baseDir
  }
  const manifestB64 = Buffer.from(JSON.stringify(bundle.manifest), 'utf8').toString('base64')

  // 2) With auto-deploy, skip when the existing helper matches every local
  //    file hash and version already; otherwise deploy (missing/outdated).
  if (options.ifNeeded) {
    try {
      const inspectCommand = `${shellQuotePosix(nodePath)} -e ${shellQuotePosix(REMOTE_INSPECT_SCRIPT)} ${shellQuotePosix(baseDir)} ${shellQuotePosix(manifestB64)}`
      const inspect = await runSshCommand(conn, inspectCommand, {
        timeoutMs: Math.min(commandTimeoutMs, 30000)
      })
      const parsed = parseJsonLine(inspect.stdout)
      if (inspect.code === 0 && parsed && parsed.upToDate === true) {
        return {
          ok: true,
          skipped: true,
          helperPath,
          nodePath,
          helperVersion: bundle.helperVersion,
          files: bundle.fileCount,
          bytes: bundle.bytes,
          autoDetectedNode: probe.autoDetectedNode,
          ...baseResult
        }
      }
    } catch {
      // Inspection is an optimization; fall through to deploy (which reports
      // any real connection/permission failure).
    }
  }

  // 3) Upload archive via stdin and run fixed remote Node extraction/verify/
  //    backup/atomic-rename script (temp cleanup happens in its catch/finally).
  const stagingId = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`
  const deployCommand = `${shellQuotePosix(nodePath)} -e ${shellQuotePosix(REMOTE_DEPLOY_SCRIPT)} ${shellQuotePosix(baseDir)} ${shellQuotePosix(stagingId)} ${shellQuotePosix(manifestB64)}`
  let deployRun: Awaited<ReturnType<typeof runSshCommand>>
  try {
    deployRun = await runSshCommand(conn, deployCommand, {
      stdin: bundle.archive.toString('base64'),
      timeoutMs: commandTimeoutMs
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const code = error instanceof RemoteHelperError && error.code === 'timeout' ? 'timeout' : 'ssh_failed'
    return fail(authHint(redact(message), needsAuthHint), code, baseResult)
  }
  const deployJson = parseJsonLine(deployRun.stdout)
  if (deployRun.code !== 0 || !deployJson || deployJson.ok !== true) {
    const remoteError =
      (deployJson && typeof deployJson.error === 'string' && deployJson.error) ||
      deployRun.stderr.trim() ||
      `Helper deployment failed (exit code ${String(deployRun.code)})`
    return fail(`Helper deployment failed: ${remoteError}`, 'deploy_failed', baseResult)
  }
  const deployedHelperPath = typeof deployJson.helperPath === 'string' ? deployJson.helperPath : helperPath
  const deployedVersion = typeof deployJson.helperVersion === 'string' ? deployJson.helperVersion : ''
  const deployedFiles = typeof deployJson.files === 'number' ? deployJson.files : -1
  const deployedBytes = typeof deployJson.bytes === 'number' ? deployJson.bytes : -1
  const backup = typeof deployJson.backup === 'string' && deployJson.backup ? deployJson.backup : undefined
  if (
    deployedHelperPath !== helperPath ||
    deployedVersion !== bundle.helperVersion ||
    deployedFiles !== bundle.fileCount ||
    deployedBytes !== bundle.bytes
  ) {
    return fail(
      `Helper deployment verification mismatch (expected ${bundle.helperVersion}/${bundle.fileCount} files/${bundle.bytes} bytes at ${helperPath}; got ${deployedVersion || '?'}/${String(deployedFiles)} files/${String(deployedBytes)} bytes at ${deployedHelperPath})`,
      'verify_failed',
      { ...baseResult, helperPath, nodePath, backup }
    )
  }

  // 4) Verify hello/connection through the normal helper stdio transport.
  if (options.verifyHello !== false) {
    try {
      const transport = createSshStdioTransport({
        sshTarget: mapping.sshTarget,
        sshHost: mapping.sshHost,
        sshPort: mapping.sshPort,
        sshUser: mapping.sshUser,
        authMethod,
        keyPath: mapping.keyPath,
        password: secrets?.password,
        keyPassphrase: secrets?.keyPassphrase,
        nodePath,
        helperPath,
        allowRoots: mapping.allowRoots,
        sshBinary: options.sshBinary,
        spawnImpl: options.spawnImpl,
        env: options.env,
        platform: options.platform,
        ipv4: options.ipv4,
        controlMaster: options.controlMaster,
        controlPath: options.controlPath,
        connectTimeoutSec: options.connectTimeoutSec,
        askpassTmpDir: options.askpassTmpDir,
        askpassNodePath: options.askpassNodePath,
        maxRetries: 0,
        requestTimeoutMs: Math.max(1000, options.helloTimeoutMs ?? 15000)
      })
      try {
        const hello = await transport.hello()
        if (hello.helperVersion !== bundle.helperVersion) {
          throw new Error(
            `helper hello reported version ${hello.helperVersion || 'unknown'}, expected ${bundle.helperVersion}`
          )
        }
      } finally {
        try {
          await transport.close()
        } catch {
          /* best effort */
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return fail(
        `Helper deployed at ${helperPath}, but hello handshake failed: ${authHint(redact(message), needsAuthHint)}`,
        'hello_failed',
        {
          ...baseResult,
          helperPath,
          nodePath,
          helperVersion: bundle.helperVersion,
          files: bundle.fileCount,
          bytes: bundle.bytes,
          backup
        }
      )
    }
  }

  return {
    ok: true,
    helperPath,
    nodePath,
    helperVersion: bundle.helperVersion,
    files: bundle.fileCount,
    bytes: bundle.bytes,
    ...(backup ? { backup } : {}),
    autoDetectedNode: probe.autoDetectedNode,
    ...baseResult
  }
}
