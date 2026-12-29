import { afterEach, assert, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import * as crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as zlib from 'node:zlib'
import { HELPER_PROTOCOL_VERSION, HELPER_VERSION } from './core/helper-protocol'
import type { TempRemoteHostConfig } from './core/remote-config'
import {
  HELPER_ENTRY_ARCHIVE_PATH,
  REMOTE_DEPLOY_SCRIPT,
  REMOTE_INSPECT_SCRIPT,
  buildProbeScript,
  defaultHelperPathForHome,
  deployHelperViaSsh,
  helperBaseDirFromPath,
  packageHelperBundle,
  parseProbeOutput,
  parseTarArchive,
  runSshCommand,
  shellQuotePosix,
  type SpawnTransportChild,
  type TransportChild
} from './adapters/remote-helper'

function repoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  for (const candidate of [here, path.resolve(here, '..'), process.cwd()]) {
    if (fs.existsSync(path.join(candidate, 'orca-plugin.json'))) return candidate
  }
  throw new Error('Cannot find repository root')
}

const ROOT = repoRoot()
const HELPER_MAIN = path.join(ROOT, 'dist', 'helper', 'adapters', 'remote-helper', 'helper', 'main.js')

function ensureHelperBuilt(): void {
  if (fs.existsSync(HELPER_MAIN)) return
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  const result = spawnSync(process.execPath, [tsc, '-p', path.join(ROOT, 'tsconfig.helper.json')], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true
  })
  if (result.status !== 0) throw new Error(`build:helper failed: ${result.stderr || result.stdout}`)
  if (!fs.existsSync(HELPER_MAIN)) throw new Error('helper build output missing: ' + HELPER_MAIN)
}

const tempPaths: string[] = []

afterEach(() => {
  for (const p of tempPaths.splice(0)) {
    try {
      fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      /* best effort */
    }
  }
})

function sha256(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function localBaseDir(tag: string): string {
  const base = `/tmp/orca-auto-deploy-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${tag}`
  tempPaths.push(base)
  return base
}

function lastJsonLine(stdout: string): Record<string, any> {
  const lines = stdout
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i])
    } catch {
      /* continue */
    }
  }
  throw new Error('No JSON line in output: ' + stdout)
}

function runLocalDeployScript(
  baseDir: string,
  manifest: { helperVersion: string; files: Array<{ path: string; size: number; sha256: string }> },
  archiveBase64: string,
  stagingId = 'teststage'
): Record<string, any> {
  const manifestB64 = Buffer.from(JSON.stringify(manifest), 'utf8').toString('base64')
  const result = spawnSync(process.execPath, ['-e', REMOTE_DEPLOY_SCRIPT, baseDir, stagingId, manifestB64], {
    input: archiveBase64,
    encoding: 'utf8',
    windowsHide: true
  })
  return lastJsonLine(result.stdout || '')
}

function runLocalInspectScript(
  baseDir: string,
  manifest: { helperVersion: string; files: Array<{ path: string; size: number; sha256: string }> }
): Record<string, any> {
  const manifestB64 = Buffer.from(JSON.stringify(manifest), 'utf8').toString('base64')
  const result = spawnSync(process.execPath, ['-e', REMOTE_INSPECT_SCRIPT, baseDir, manifestB64], {
    encoding: 'utf8',
    windowsHide: true
  })
  return lastJsonLine(result.stdout || '')
}

interface RpcRequest {
  jsonrpc: string
  id: number | string
  method: string
  params?: Record<string, unknown>
}

interface FakeResponse {
  stdout?: string
  stderr?: string
  code?: number
}

interface FakeSpawnRecord {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  remoteCommand: string
  stdin: string
  isProbe: boolean
  isInspect: boolean
  isDeploy: boolean
  isHello: boolean
}

interface FakeSshChild extends TransportChild {
  stdout: EventEmitter
  stderr: EventEmitter
  stdin: { write(chunk: string): boolean; end?(): void }
  record: FakeSpawnRecord
  emitClose(code?: number | null): void
  emitError(error: Error): void
  send(frame: unknown): void
  raw(text: string): void
  stderrText(text: string): void
  killed: boolean
}

interface FakeSshConfig {
  bundle?: ReturnType<typeof packageHelperBundle>
  helperVersion?: string
  probe?: (record: FakeSpawnRecord, script: string) => FakeResponse
  inspect?: (record: FakeSpawnRecord) => FakeResponse
  deploy?: (record: FakeSpawnRecord, stdin: string) => FakeResponse
  hello?: (request: RpcRequest, child: FakeSshChild) => boolean
  onSpawn?: (record: FakeSpawnRecord) => void
}

function probeOutput(overrides: Record<string, string> = {}): string {
  const fields: Record<string, string> = {
    uname: 'Linux',
    home: '/home/tester',
    gitVersion: 'git version 2.43.0',
    nodePath: '/home/tester/.nvm/versions/node/v20.20.2/bin/node',
    nodeVersion: 'v20.20.2',
    autoDetectedNode: '1',
    ok: '1',
    ...overrides
  }
  return (
    Object.entries(fields)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n') + '\n'
  )
}

function createFakeSsh(config: FakeSshConfig = {}) {
  const spawns: FakeSpawnRecord[] = []
  const children: FakeSshChild[] = []
  const askpassDirs = new Set<string>()
  const bundle = config.bundle ?? packageHelperBundle()
  const defaultHelperPath = '/home/tester/.local/share/orca-git-graph/helper/adapters/remote-helper/helper/main.js'
  const spawnImpl: SpawnTransportChild = (command, args, options) => {
    const remoteCommand = args[args.length - 1] ?? ''
    const record: FakeSpawnRecord = {
      command,
      args: [...args],
      env: { ...(options?.env ?? {}) },
      remoteCommand,
      stdin: '',
      isProbe: remoteCommand === 'sh -s',
      isHello: remoteCommand.includes('--stdio'),
      isInspect: remoteCommand.includes('upToDate'),
      isDeploy: remoteCommand.includes('.helper.tmp-')
    }
    spawns.push(record)
    if (record.env.SSH_ASKPASS) {
      const dir = path.dirname(record.env.SSH_ASKPASS)
      askpassDirs.add(dir)
    }
    config.onSpawn?.(record)

    const events = new EventEmitter()
    let closed = false
    let buf = ''
    const child: FakeSshChild = {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      record,
      killed: false,
      stdin: {
        write(chunk: string) {
          record.stdin += chunk
          if (record.isHello) {
            buf += chunk
            for (;;) {
              const nl = buf.indexOf('\n')
              if (nl === -1) break
              const line = buf.slice(0, nl)
              buf = buf.slice(nl + 1)
              if (!line.trim()) continue
              const request = JSON.parse(line) as RpcRequest
              if (request.method !== 'hello') continue
              const handled = config.hello?.(request, child)
              if (handled === false) continue
              child.send({
                jsonrpc: '2.0',
                id: request.id,
                result: {
                  protocolVersion: HELPER_PROTOCOL_VERSION,
                  helperVersion: config.helperVersion ?? '0.4.0',
                  nodeVersion: 'v20.20.2',
                  platform: 'linux',
                  capabilities: { readOnly: true, ops: ['sc.data'] }
                }
              })
            }
          }
          return true
        },
        end() {
          if (record.isHello) return
          let response: FakeResponse = {}
          if (record.isProbe) {
            response = config.probe ? config.probe(record, record.stdin) : { stdout: probeOutput(), code: 0 }
          } else if (record.isInspect) {
            response = config.inspect
              ? config.inspect(record)
              : { stdout: JSON.stringify({ upToDate: false, exists: false }) + '\n', code: 0 }
          } else if (record.isDeploy) {
            response = config.deploy
              ? config.deploy(record, record.stdin)
              : {
                  stdout:
                    JSON.stringify({
                      ok: true,
                      helperPath: defaultHelperPath,
                      helperVersion: bundle.helperVersion,
                      files: bundle.fileCount,
                      bytes: bundle.bytes
                    }) + '\n',
                  code: 0
                }
          }
          queueMicrotask(() => {
            if (response.stdout) child.raw(response.stdout)
            if (response.stderr) child.stderrText(response.stderr)
            child.emitClose(response.code ?? 0)
          })
        }
      },
      on(event: 'error' | 'close' | 'exit', listener: (...args: unknown[]) => void) {
        events.on(event, listener)
        return child
      },
      kill() {
        child.killed = true
        if (!closed) {
          closed = true
          queueMicrotask(() => events.emit('close', null))
        }
        return true
      },
      emitClose(code = 0) {
        if (closed) return
        closed = true
        events.emit('close', code)
      },
      emitError(error: Error) {
        events.emit('error', error)
      },
      send(frame: unknown) {
        child.raw(JSON.stringify(frame) + '\n')
      },
      raw(text: string) {
        child.stdout.emit('data', Buffer.from(text, 'utf8'))
      },
      stderrText(text: string) {
        child.stderr.emit('data', Buffer.from(text, 'utf8'))
      }
    }
    children.push(child)
    return child
  }
  return { spawnImpl, spawns, children, askpassDirs, bundle, defaultHelperPath }
}

function baseMapping(overrides: Partial<TempRemoteHostConfig> = {}): TempRemoteHostConfig {
  return {
    hostKey: '11111111-1111-4111-8111-111111111111',
    matchHostId: 'runtime:00000000-0000-4000-8000-000000000001',
    pathPrefix: '/srv/work',
    transport: 'ssh-stdio',
    sshTarget: 'remote-server',
    authMethod: 'agent',
    nodePath: '',
    helperPath: '',
    allowRoots: ['/srv/work'],
    createdAt: 1,
    autoDeployHelper: true,
    ...overrides
  }
}

test('helper bundle packaging creates a pure Node tar.gz with all files, layout, hashes and version', () => {
  ensureHelperBuilt()
  const bundle = packageHelperBundle()
  assert.equal(bundle.helperVersion, HELPER_VERSION)
  assert.equal(bundle.helperVersion, '0.4.0')
  const layoutPaths = bundle.files.map((file) => file.path)
  assert.ok(layoutPaths.includes(HELPER_ENTRY_ARCHIVE_PATH))
  assert.ok(layoutPaths.includes('helper/core/helper-protocol.js'))
  assert.ok(layoutPaths.includes('helper/adapters/remote-helper/helper/server.js'))
  assert.ok(layoutPaths.every((p) => p.startsWith('helper/')))
  assert.equal(bundle.fileCount, bundle.files.length)
  assert.ok(bundle.bytes > 0)
  const actualDistFiles: string[] = []
  const walk = (dir: string, rel = ''): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(dir, entry.name), nextRel)
      else if (entry.isFile()) actualDistFiles.push(`helper/${nextRel}`)
    }
  }
  walk(path.join(ROOT, 'dist', 'helper'))
  assert.deepEqual(layoutPaths.slice().sort(), actualDistFiles.sort())
  assert.ok(bundle.files.length >= 12)
  for (const file of bundle.files) {
    const abs = path.join(ROOT, 'dist', 'helper', ...file.relativePath.split('/'))
    const data = fs.readFileSync(abs)
    assert.equal(file.sha256, sha256(data), file.path)
    assert.equal(file.size, data.length)
    assert.equal(file.bytes, data.length)
  }
  assert.equal(bundle.manifest.helperVersion, bundle.helperVersion)
  assert.equal(bundle.manifest.files.length, bundle.fileCount)
  const tarEntries = parseTarArchive(zlib.gunzipSync(bundle.archive))
  assert.deepEqual(tarEntries.map((entry) => entry.path).sort(), layoutPaths.slice().sort())
  for (const entry of tarEntries) {
    const file = bundle.files.find((item) => item.path === entry.path)!
    assert.equal(sha256(entry.data), file.sha256)
  }
  assert.equal(sha256(bundle.archive), bundle.archiveSha256)
})

test('helper path validation resolves default base and rejects unexpected helperPath shapes/missing bundle', () => {
  const defaultPaths = defaultHelperPathForHome('/home/tester/')
  assert.equal(defaultPaths.baseDir, '/home/tester/.local/share/orca-git-graph')
  assert.equal(
    defaultPaths.helperPath,
    '/home/tester/.local/share/orca-git-graph/helper/adapters/remote-helper/helper/main.js'
  )
  const parsed = helperBaseDirFromPath('/opt/orca-git-graph/helper/adapters/remote-helper/helper/main.js')
  assert.equal(parsed.ok, true)
  if (parsed.ok) assert.equal(parsed.baseDir, '/opt/orca-git-graph')
  assert.equal(helperBaseDirFromPath('/opt/helper/main.js').ok, false)
  assert.equal(helperBaseDirFromPath('/helper/adapters/remote-helper/helper/main.js').ok, false)
  assert.equal(helperBaseDirFromPath('relative/helper/adapters/remote-helper/helper/main.js').ok, false)
  const missingRoot = path.join(os.tmpdir(), `gg-missing-helper-${Date.now()}`)
  let caught: unknown
  try {
    packageHelperBundle({ bundleRoot: missingRoot })
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof Error)
  assert.match((caught as Error).message, /build:helper/i)
})

test('remote deploy script extracts, verifies hashes/version, backs up atomically and keeps old backups', () => {
  ensureHelperBuilt()
  const bundle = packageHelperBundle()
  const archiveB64 = bundle.archive.toString('base64')
  const baseDir = localBaseDir('success')
  fs.mkdirSync(path.join(baseDir, 'helper', 'adapters', 'remote-helper', 'helper'), { recursive: true })
  fs.writeFileSync(path.join(baseDir, 'helper', 'adapters', 'remote-helper', 'helper', 'main.js'), 'old helper\n')
  const oldBackup = path.join(baseDir, 'helper.bak-20200101-000000')
  fs.mkdirSync(oldBackup, { recursive: true })
  fs.writeFileSync(path.join(oldBackup, 'marker.txt'), 'keep me\n')
  const first = runLocalDeployScript(baseDir, bundle.manifest, archiveB64)
  assert.equal(first.ok, true, first.error)
  assert.equal(first.helperVersion, bundle.helperVersion)
  assert.equal(first.files, bundle.fileCount)
  assert.equal(first.bytes, bundle.bytes)
  assert.ok(String(first.helperPath).endsWith('main.js'))
  assert.match(String(first.backup), /helper\.bak-\d{8}-\d{6}/)
  assert.ok(fs.existsSync(oldBackup), 'existing backups are kept')
  assert.ok(fs.existsSync(path.join(oldBackup, 'marker.txt')))
  assert.ok(fs.existsSync(path.join(baseDir, 'helper', 'adapters', 'remote-helper', 'helper', 'main.js')))
  assert.ok(fs.existsSync(path.join(baseDir, 'helper', 'core', 'helper-protocol.js')))
  assert.equal(
    sha256(fs.readFileSync(path.join(baseDir, 'helper', 'adapters', 'remote-helper', 'helper', 'main.js'))),
    bundle.files.find((file) => file.relativePath === 'adapters/remote-helper/helper/main.js')!.sha256
  )
  assert.deepEqual(
    fs.readdirSync(baseDir).filter((name) => name.startsWith('.helper.tmp-')),
    []
  )

  const second = runLocalDeployScript(baseDir, bundle.manifest, archiveB64)
  assert.equal(second.ok, true, second.error)
  const backups = fs.readdirSync(baseDir).filter((name) => name.startsWith('helper.bak-'))
  assert.ok(backups.length >= 2, 'previous backup + new backup are both kept: ' + backups.join(','))
  assert.ok(fs.existsSync(oldBackup))
  assert.deepEqual(
    fs.readdirSync(baseDir).filter((name) => name.startsWith('.helper.tmp-')),
    []
  )
})

test('remote deploy script cleans staging and preserves existing helper on corrupt archive/hash mismatch/write failure', () => {
  ensureHelperBuilt()
  const bundle = packageHelperBundle()
  const baseDir = localBaseDir('fail')
  const existingMain = path.join(baseDir, 'helper', 'adapters', 'remote-helper', 'helper', 'main.js')
  fs.mkdirSync(path.dirname(existingMain), { recursive: true })
  fs.writeFileSync(existingMain, 'existing-good-helper\n')

  const corrupt = runLocalDeployScript(baseDir, bundle.manifest, Buffer.from('not-a-gzip').toString('base64'))
  assert.equal(corrupt.ok, false)
  assert.ok(String(corrupt.error).length > 0)
  assert.equal(fs.readFileSync(existingMain, 'utf8'), 'existing-good-helper\n')
  assert.deepEqual(
    fs.readdirSync(baseDir).filter((name) => name.startsWith('.helper.tmp-')),
    []
  )

  const badManifest = JSON.parse(JSON.stringify(bundle.manifest))
  badManifest.files[0].sha256 = '0'.repeat(64)
  const mismatch = runLocalDeployScript(baseDir, badManifest, bundle.archive.toString('base64'))
  assert.equal(mismatch.ok, false)
  assert.match(String(mismatch.error), /verification failed/i)
  assert.equal(fs.readFileSync(existingMain, 'utf8'), 'existing-good-helper\n')
  assert.deepEqual(
    fs.readdirSync(baseDir).filter((name) => name.startsWith('.helper.tmp-')),
    []
  )

  const fileAsBase = localBaseDir('filebase')
  fs.mkdirSync(path.dirname(fileAsBase), { recursive: true })
  fs.writeFileSync(fileAsBase, 'not a directory')
  const writeFailure = runLocalDeployScript(fileAsBase, bundle.manifest, bundle.archive.toString('base64'))
  assert.equal(writeFailure.ok, false)
  assert.ok(String(writeFailure.error).length > 0)
  fs.rmSync(fileAsBase, { force: true })
})

test('remote inspect script verifies current/outdated helpers and probe parser/quoting is safe', () => {
  ensureHelperBuilt()
  const bundle = packageHelperBundle()
  const baseDir = localBaseDir('inspect')
  const deploy = runLocalDeployScript(baseDir, bundle.manifest, bundle.archive.toString('base64'))
  assert.equal(deploy.ok, true, deploy.error)
  assert.equal(runLocalInspectScript(baseDir, bundle.manifest).upToDate, true)
  const main = path.join(baseDir, 'helper', 'adapters', 'remote-helper', 'helper', 'main.js')
  fs.appendFileSync(main, '\n// changed\n')
  assert.equal(runLocalInspectScript(baseDir, bundle.manifest).upToDate, false)
  assert.equal(runLocalInspectScript(localBaseDir('missing-inspect'), bundle.manifest).upToDate, false)

  const script = buildProbeScript("/home/o'neil/bin/node")
  assert.ok(script.includes("'/home/o'\\''neil/bin/node'"), 'explicit nodePath is POSIX single-quote escaped')
  assert.ok(!script.includes('--stdio'))
  const parsed = parseProbeOutput(probeOutput({ autoDetectedNode: '0' }))
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(parsed.info.home, '/home/tester')
    assert.equal(parsed.info.autoDetectedNode, false)
    assert.equal(parsed.info.nodePath, '/home/tester/.nvm/versions/node/v20.20.2/bin/node')
  }
  const old = parseProbeOutput('error=Node.js >=20 is required, but only /usr/bin/node (v12.22.0) was found\n')
  assert.equal(old.ok, false)
  if (!old.ok) assert.match(old.error, /Node\.js >=20/)
  assert.equal(shellQuotePosix("a'b"), "'a'\\''b'")
})

function makeCommandChild(response: FakeResponse): TransportChild {
  const events = new EventEmitter()
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  let closed = false
  const stdinEnd = (): void => {
    queueMicrotask(() => {
      if (response.stdout) stdout.emit('data', Buffer.from(response.stdout))
      if (response.stderr) stderr.emit('data', Buffer.from(response.stderr))
      if (!closed) {
        closed = true
        events.emit('close', response.code ?? 0)
      }
    })
  }
  return {
    stdout,
    stderr,
    stdin: { write: () => true, end: stdinEnd },
    on(event: string, listener: (...args: unknown[]) => void) {
      events.on(event, listener)
      return this
    },
    kill() {
      if (!closed) {
        closed = true
        queueMicrotask(() => events.emit('close', null))
      }
      return true
    }
  } as unknown as TransportChild
}

test('runSshCommand uses askpass/auth args, redacts secrets and falls back ControlMaster/IPv4 once', async () => {
  const secret = 'ssh-command-super-secret'
  const dirs = new Set<string>()
  const attempts: { args: string[]; env: NodeJS.ProcessEnv }[] = []
  const fallbackSpawn: SpawnTransportChild = (_command, args, options) => {
    const env = { ...(options?.env ?? {}) }
    attempts.push({ args: [...args], env })
    if (env.SSH_ASKPASS) dirs.add(path.dirname(env.SSH_ASKPASS))
    const n = attempts.length
    return makeCommandChild(
      n === 1
        ? { stderr: `getsockname failed: Not a socket ${secret}\n`, code: 255 }
        : { stdout: 'ok\n', code: 0 }
    )
  }
  const result = await runSshCommand(
    {
      sshTarget: 'remote-server',
      authMethod: 'password',
      password: secret,
      platform: 'linux',
      spawnImpl: fallbackSpawn,
      ipv4: true,
      controlMaster: true
    },
    'sh -s',
    { stdin: 'echo hi\n' }
  )
  assert.equal(result.code, 0)
  assert.equal(result.stdout.trim(), 'ok')
  assert.equal(attempts.length, 2)
  assert.ok(attempts[0].args.includes('ControlMaster=auto'))
  assert.equal(attempts[1].args.includes('ControlMaster=auto'), false)
  assert.ok(attempts[0].args.includes('-4') && attempts[1].args.includes('-4'))
  assert.ok(!attempts.flatMap((a) => a.args).join(' ').includes(secret))
  assert.equal(attempts[0].env.SSH_ASKPASS_REQUIRE, 'force')
  assert.equal(attempts[1].env.SSH_ASKPASS_REQUIRE, 'force')
  assert.ok(!JSON.stringify(attempts).includes(secret), 'askpass secret never in argv/env values')
  for (const dir of dirs) assert.equal(fs.existsSync(dir), false, 'askpass temp dir cleaned: ' + dir)

  const failedCommand = await runSshCommand(
    {
      sshTarget: 'remote-server',
      authMethod: 'password',
      password: secret,
      platform: 'linux',
      spawnImpl: () => makeCommandChild({ stderr: `ssh: auth failed for ${secret}\n`, code: 255 }),
      controlMaster: false
    },
    'sh -s'
  )
  assert.equal(failedCommand.code, 255)
  assert.ok(!failedCommand.stderr.includes(secret))
  assert.match(failedCommand.stderr, /\[redacted\]/)

  let ipv4Attempts = 0
  const ipv4Args: string[][] = []
  const ipv4Spawn: SpawnTransportChild = (_command, args) => {
    ipv4Attempts++
    ipv4Args.push([...args])
    return makeCommandChild(
      ipv4Attempts === 1
        ? { stderr: 'ssh: Network is unreachable\n', code: 255 }
        : { stdout: 'ok-ipv6\n', code: 0 }
    )
  }
  const ipv4Result = await runSshCommand(
    {
      sshTarget: 'remote-server',
      authMethod: 'agent',
      platform: 'linux',
      spawnImpl: ipv4Spawn,
      ipv4: true,
      controlMaster: false
    },
    'sh -s'
  )
  assert.equal(ipv4Result.code, 0)
  assert.equal(ipv4Attempts, 2)
  assert.ok(ipv4Args[0].includes('-4'))
  assert.equal(ipv4Args[1].includes('-4'), false)
})

test('deployHelperViaSsh succeeds via fake SSH harness with auto-detected node/default path and hello verification', async () => {
  ensureHelperBuilt()
  const bundle = packageHelperBundle()
  const harness = createFakeSsh({ bundle })
  const mapping = baseMapping()
  const result = await deployHelperViaSsh({
    mapping,
    spawnImpl: harness.spawnImpl,
    commandTimeoutMs: 5000,
    helloTimeoutMs: 2000
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(
    result.helperPath,
    '/home/tester/.local/share/orca-git-graph/helper/adapters/remote-helper/helper/main.js'
  )
  assert.equal(result.nodePath, '/home/tester/.nvm/versions/node/v20.20.2/bin/node')
  assert.equal(result.autoDetectedNode, true)
  assert.equal(result.helperVersion, '0.4.0')
  assert.equal(result.files, bundle.fileCount)
  assert.equal(result.bytes, bundle.bytes)
  const probe = harness.spawns.filter((spawn) => spawn.isProbe)
  const deploy = harness.spawns.filter((spawn) => spawn.isDeploy)
  const hello = harness.spawns.filter((spawn) => spawn.isHello)
  assert.equal(probe.length, 1)
  assert.equal(deploy.length, 1)
  assert.equal(hello.length, 1)
  assert.equal(deploy[0].stdin, bundle.archive.toString('base64'))
  assert.equal(probe[0].remoteCommand, 'sh -s')
  assert.ok(hello[0].remoteCommand.includes(result.helperPath!))
  assert.equal(deploy[0].remoteCommand.includes('.helper.tmp-'), true)
  assert.equal(harness.askpassDirs.size, 0, 'agent auth does not create askpass files')
})

test('deployHelperViaSsh uses password askpass, never leaks secrets, and redacts stderr/errors', async () => {
  ensureHelperBuilt()
  const bundle = packageHelperBundle()
  const secret = 'deploy-password-super-secret'
  const helperPath = '/home/tester/custom/helper/adapters/remote-helper/helper/main.js'
  const harness = createFakeSsh({
    bundle,
    probe: (record) => {
      const secretFile = record.env.ORCA_GIT_GRAPH_ASKPASS_SECRET_FILE
      assert.ok(secretFile, 'password auth provides askpass secret file')
      assert.equal(fs.readFileSync(secretFile, 'utf8'), secret)
      assert.ok(fs.existsSync(record.env.SSH_ASKPASS!))
      assert.equal(record.env.SSH_ASKPASS_REQUIRE, 'force')
      return {
        stdout: probeOutput({
          nodePath: '/usr/bin/node',
          nodeVersion: 'v20.20.2',
          autoDetectedNode: '0'
        }),
        code: 0
      }
    },
    deploy: (_record, stdin) => {
      assert.equal(stdin, bundle.archive.toString('base64'))
      return {
        stdout:
          JSON.stringify({
            ok: true,
            helperPath,
            helperVersion: bundle.helperVersion,
            files: bundle.fileCount,
            bytes: bundle.bytes
          }) + '\n',
        code: 0
      }
    }
  })
  const result = await deployHelperViaSsh({
    mapping: baseMapping({
      authMethod: 'password',
      nodePath: '/usr/bin/node',
      helperPath
    }),
    secrets: { password: secret },
    spawnImpl: harness.spawnImpl,
    commandTimeoutMs: 5000,
    helloTimeoutMs: 2000
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.helperPath, helperPath)
  assert.equal(result.autoDetectedNode, false)
  for (const spawn of harness.spawns) {
    assert.ok(!spawn.args.join(' ').includes(secret), 'secret not in ssh argv/remote command')
    assert.ok(!spawn.stdin.includes(secret), 'secret not in uploaded archive/script stdin')
    assert.ok(!spawn.remoteCommand.includes(secret))
  }
  assert.ok(!JSON.stringify(result).includes(secret))
  for (const dir of harness.askpassDirs) assert.equal(fs.existsSync(dir), false, 'askpass temp cleaned: ' + dir)

  const redactHarness = createFakeSsh({
    bundle,
    probe: () => ({ stderr: `ssh: authentication failed for ${secret}\n`, code: 255 })
  })
  const failed = await deployHelperViaSsh({
    mapping: baseMapping({
      authMethod: 'password',
      nodePath: '/usr/bin/node',
      helperPath
    }),
    secrets: { password: secret },
    spawnImpl: redactHarness.spawnImpl,
    commandTimeoutMs: 5000,
    helloTimeoutMs: 1000
  })
  assert.equal(failed.ok, false)
  assert.ok(!String(failed.error).includes(secret))
  assert.match(String(failed.error), /\[redacted\]/)
  for (const dir of redactHarness.askpassDirs) assert.equal(fs.existsSync(dir), false)
})

test('deployHelperViaSsh reports actionable missing/old node, git, POSIX, invalid helperPath and missing bundle errors before upload', async () => {
  ensureHelperBuilt()
  const bundle = packageHelperBundle()
  const cases: Array<{
    name: string
    probe: FakeResponse
    expectedCode: string
    expected: RegExp
  }> = [
    {
      name: 'old node',
      probe: {
        stdout:
          'error=Node.js >=20 is required, but only /usr/bin/node (v12.22.0) was found on the remote host. Install Node >=20 (for example with nvm) or set nodePath in the mapping.\n',
        code: 0
      },
      expectedCode: 'node_old',
      expected: /v12\.22\.0|Node\.js >=20/
    },
    {
      name: 'missing node',
      probe: {
        stdout:
          'error=Node.js >=20 was not found on the remote host (checked PATH, ~/.nvm/versions/node, ~/.local/bin, ~/.volta/bin, /usr/local/bin, /usr/bin). Install Node >=20 or set nodePath in the mapping.\n',
        code: 0
      },
      expectedCode: 'node_missing',
      expected: /Node\.js >=20/
    },
    {
      name: 'git',
      probe: { stdout: 'error=git is required on the remote host\n', code: 0 },
      expectedCode: 'git_missing',
      expected: /git is required/
    },
    {
      name: 'posix',
      probe: { stdout: 'error=Remote host must be POSIX; got uname=MINGW64_NT\n', code: 0 },
      expectedCode: 'platform_unsupported',
      expected: /POSIX/
    }
  ]
  for (const item of cases) {
    const harness = createFakeSsh({ bundle, probe: () => item.probe })
    const result = await deployHelperViaSsh({
      mapping: baseMapping(),
      spawnImpl: harness.spawnImpl,
      commandTimeoutMs: 5000,
      helloTimeoutMs: 1000
    })
    assert.equal(result.ok, false, item.name)
    assert.equal(result.code, item.expectedCode, item.name)
    assert.match(String(result.error), item.expected, item.name)
    assert.equal(harness.spawns.filter((spawn) => spawn.isDeploy).length, 0, item.name + ' does not upload')
    assert.equal(harness.spawns.filter((spawn) => spawn.isHello).length, 0, item.name + ' does not hello')
  }

  const invalidHarness = createFakeSsh({ bundle })
  const invalid = await deployHelperViaSsh({
    mapping: baseMapping(),
    helperPath: '/opt/helper/main.js',
    spawnImpl: invalidHarness.spawnImpl
  })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'invalid_helper_path')
  assert.equal(invalidHarness.spawns.length, 0)

  const missingBundleHarness = createFakeSsh({ bundle })
  const missingBundle = await deployHelperViaSsh({
    mapping: baseMapping(),
    bundleRoot: path.join(os.tmpdir(), `missing-helper-${Date.now()}`),
    spawnImpl: missingBundleHarness.spawnImpl
  })
  assert.equal(missingBundle.ok, false)
  assert.equal(missingBundle.code, 'helper_bundle_missing')
  assert.match(String(missingBundle.error), /build:helper/i)
  assert.equal(missingBundleHarness.spawns.length, 0)
})

test('deployHelperViaSsh skips up-to-date helpers, propagates backups, and surfaces deploy/hello failures', async () => {
  ensureHelperBuilt()
  const bundle = packageHelperBundle()
  const helperPath = '/home/tester/old/helper/adapters/remote-helper/helper/main.js'

  const skipHarness = createFakeSsh({
    bundle,
    inspect: () => ({
      stdout:
        JSON.stringify({
          upToDate: true,
          exists: true,
          files: bundle.fileCount,
          helperVersion: bundle.helperVersion
        }) + '\n',
      code: 0
    })
  })
  const skipped = await deployHelperViaSsh({
    mapping: baseMapping({ nodePath: '/usr/bin/node', helperPath }),
    ifNeeded: true,
    spawnImpl: skipHarness.spawnImpl,
    commandTimeoutMs: 5000
  })
  assert.equal(skipped.ok, true, skipped.error)
  assert.equal(skipped.skipped, true)
  assert.equal(skipHarness.spawns.filter((spawn) => spawn.isInspect).length, 1)
  assert.equal(skipHarness.spawns.filter((spawn) => spawn.isDeploy).length, 0)
  assert.equal(skipHarness.spawns.filter((spawn) => spawn.isHello).length, 0)

  const backup = '/home/tester/old/helper.bak-20261229-101010'
  const backupHarness = createFakeSsh({
    bundle,
    probe: () => ({
      stdout: probeOutput({ nodePath: '/usr/bin/node', autoDetectedNode: '0' }),
      code: 0
    }),
    deploy: () => ({
      stdout:
        JSON.stringify({
          ok: true,
          helperPath,
          helperVersion: bundle.helperVersion,
          files: bundle.fileCount,
          bytes: bundle.bytes,
          backup
        }) + '\n',
      code: 0
    })
  })
  const withBackup = await deployHelperViaSsh({
    mapping: baseMapping({ nodePath: '/usr/bin/node', helperPath }),
    ifNeeded: true,
    spawnImpl: backupHarness.spawnImpl,
    commandTimeoutMs: 5000,
    helloTimeoutMs: 2000
  })
  assert.equal(withBackup.ok, true, withBackup.error)
  assert.equal(withBackup.backup, backup)
  assert.equal(backupHarness.spawns.filter((spawn) => spawn.isInspect).length, 1)
  assert.equal(backupHarness.spawns.filter((spawn) => spawn.isDeploy).length, 1)

  const deployFailHarness = createFakeSsh({
    bundle,
    deploy: () => ({
      stdout: JSON.stringify({ ok: false, error: 'EACCES: permission denied, mkdir /home/tester/old' }) + '\n',
      code: 1
    })
  })
  const deployFailed = await deployHelperViaSsh({
    mapping: baseMapping({ nodePath: '/usr/bin/node', helperPath }),
    spawnImpl: deployFailHarness.spawnImpl,
    commandTimeoutMs: 5000
  })
  assert.equal(deployFailed.ok, false)
  assert.equal(deployFailed.code, 'deploy_failed')
  assert.match(String(deployFailed.error), /EACCES/)
  assert.equal(deployFailHarness.spawns.filter((spawn) => spawn.isHello).length, 0)

  const helloFailHarness = createFakeSsh({
    bundle,
    probe: () => ({
      stdout: probeOutput({ nodePath: '/usr/bin/node', autoDetectedNode: '0' }),
      code: 0
    }),
    deploy: () => ({
      stdout:
        JSON.stringify({
          ok: true,
          helperPath,
          helperVersion: bundle.helperVersion,
          files: bundle.fileCount,
          bytes: bundle.bytes
        }) + '\n',
      code: 0
    }),
    hello: (_request, child) => {
      child.emitClose(1)
      return false
    }
  })
  const helloFailed = await deployHelperViaSsh({
    mapping: baseMapping({ nodePath: '/usr/bin/node', helperPath }),
    spawnImpl: helloFailHarness.spawnImpl,
    commandTimeoutMs: 5000,
    helloTimeoutMs: 100
  })
  assert.equal(helloFailed.ok, false)
  assert.equal(helloFailed.code, 'hello_failed')
  assert.match(String(helloFailed.error), /hello handshake failed/i)
  assert.equal(helloFailed.helperPath, helperPath)
  assert.equal(helloFailed.nodePath, '/usr/bin/node')
})

test('deployHelperViaSsh validates connection/password and mapping-local paths without spawning', async () => {
  ensureHelperBuilt()
  const harness = createFakeSsh()
  const missingPwd = await deployHelperViaSsh({
    mapping: baseMapping({
      authMethod: 'password',
      nodePath: '/usr/bin/node',
      helperPath: '/home/tester/custom/helper/adapters/remote-helper/helper/main.js'
    }),
    spawnImpl: harness.spawnImpl
  })
  assert.equal(missingPwd.ok, false)
  assert.equal(missingPwd.code, 'missing_password')
  assert.equal(harness.spawns.length, 0)

  const badNode = await deployHelperViaSsh({
    mapping: baseMapping({
      nodePath: 'relative/node',
      helperPath: '/home/tester/custom/helper/adapters/remote-helper/helper/main.js'
    }),
    spawnImpl: harness.spawnImpl
  })
  assert.equal(badNode.ok, false)
  assert.equal(badNode.code, 'invalid_node_path')
  assert.equal(harness.spawns.length, 0)

  const badConnection = await deployHelperViaSsh({
    mapping: baseMapping({
      sshTarget: '',
      sshHost: '',
      helperPath: '/home/tester/custom/helper/adapters/remote-helper/helper/main.js'
    }),
    spawnImpl: harness.spawnImpl
  })
  assert.equal(badConnection.ok, false)
  assert.equal(badConnection.code, 'invalid_config')
  assert.equal(harness.spawns.length, 0)
})
