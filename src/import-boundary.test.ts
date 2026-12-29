import { assert, test } from 'orca/testing'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HELPER_READ_OPS, HELPER_WRITE_OPS } from './core/helper-protocol'

function repoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  for (const candidate of [here, path.resolve(here, '..'), process.cwd()]) {
    if (fs.existsSync(path.join(candidate, 'orca-plugin.json'))) return candidate
  }
  throw new Error('Cannot find repository root')
}

function read(relative: string): string {
  return fs.readFileSync(path.join(repoRoot(), relative), 'utf8')
}

function listSourceFiles(dir: string, result: string[] = []): string[] {
  const full = path.join(repoRoot(), dir)
  if (!fs.existsSync(full)) return result
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const relative = path.join(dir, entry.name).replace(/\\/g, '/')
    if (entry.isDirectory()) listSourceFiles(relative, result)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) result.push(relative)
  }
  return result
}

test('core and UI never import the remote helper adapter', () => {
  const protectedFiles = [
    ...listSourceFiles('src/core'),
    'src/model.ts',
    'src/graph-layout.ts',
    'src/ui-core.js',
    'src/ui-core.d.ts',
    'src/panel.js',
    'src/graph.js',
    'src/graph-legacy.js',
    'src/editor/main.ts',
    'src/editor/state.ts',
    'src/editor/theme.ts',
    'src/protocol.ts'
  ]
  for (const file of protectedFiles) {
    const source = read(file)
    assert.equal(
      source.includes('adapters/remote-helper') || source.includes('remote-execution-host') || source.includes('ssh-stdio-transport'),
      false,
      `${file} must not import the remote-helper adapter`
    )
  }
  // Non-test source files importing the adapter: only the worker composition helper.
  const importers = listSourceFiles('src').filter((file) => {
    if (file.startsWith('src/adapters/remote-helper/')) return false
    const source = read(file)
    return /from\s+['"][^'"]*adapters\/remote-helper/.test(source)
  })
  assert.deepEqual(importers, ['src/worker-remote.ts'])
  assert.match(read('src/worker.ts'), /from '\.\/worker-remote'/)
  // The V1 CLI session inventory adapter is also isolated to the worker composition root.
  for (const file of protectedFiles) {
    const source = read(file)
    assert.equal(
      source.includes('adapters/session-inventory') || source.includes('orca-cli'),
      false,
      `${file} must not import the CLI session inventory adapter`
    )
  }
  const cliImporters = listSourceFiles('src').filter((file) => {
    if (file.startsWith('src/adapters/session-inventory/')) return false
    const source = read(file)
    return /from\s+['"][^'"]*adapters\/session-inventory/.test(source)
  })
  assert.deepEqual(cliImporters, ['src/worker-remote.ts'])
})

test('core read/config/protocol modules use no child_process or fs directly', () => {
  const pureCore = [
    'src/core/git.ts',
    'src/core/read-ops.ts',
    'src/core/write-ops.ts',
    'src/core/helper-protocol.ts',
    'src/core/remote-config.ts',
    'src/core/metadata.ts',
    'src/core/metadata-core.ts',
    'src/core/session-scope.ts',
    'src/core/status-v2.ts',
    'src/core/index.ts'
  ]
  for (const file of pureCore) {
    const source = read(file)
    assert.equal(/from\s+['"]node:child_process['"]/.test(source), false, `${file} must not import child_process`)
    assert.equal(/from\s+['"]node:fs['"]/.test(source), false, `${file} must not import node:fs`)
    assert.equal(/from\s+['"]node:fs\/promises['"]/.test(source), false, `${file} must not import node:fs/promises`)
  }
  const localHost = read('src/core/execution-host.ts')
  assert.match(localHost, /from 'node:child_process'/)
  assert.match(localHost, /from 'node:fs'/)
  // read-ops stays free of ExecutionHost/adapter imports so the helper can share it.
  const readOps = read('src/core/read-ops.ts')
  assert.equal(readOps.includes('execution-host'), false)
  assert.equal(readOps.includes('../adapters'), false)
  for (const file of ['src/core/write-ops.ts', 'src/core/metadata-core.ts']) {
    const source = read(file)
    assert.equal(source.includes('execution-host'), false, `${file} must stay shareable with the helper`)
    assert.equal(source.includes('../adapters'), false, `${file} must not import adapters`)
  }
})

test('helper exposes only typed read/write operations and no generic shell/exec RPC', () => {
  const ops = HELPER_READ_OPS.map(String)
  assert.deepEqual(ops, [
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
  ])
  const writes = HELPER_WRITE_OPS.map(String)
  assert.deepEqual(writes, [
    'sc.commit',
    'sc.stage',
    'sc.unstage',
    'sc.discard',
    'sc.checkout',
    'sc.sync',
    'git.op',
    'metadata.writeGraph',
    'metadata.writeDiff'
  ])
  for (const forbidden of ['exec', 'shell', 'git.exec', 'run', 'eval', 'spawn', 'write', 'git.run']) {
    assert.equal(ops.includes(forbidden) || writes.includes(forbidden), false, `generic op ${forbidden} must not exist`)
  }
  const all = [...ops, ...writes]
  assert.equal(all.length, new Set(all).size, 'helper ops are unique and typed')
  const protocol = read('src/core/helper-protocol.ts')
  assert.equal(/writeText|writeFile|child_process|node:fs/.test(protocol), false)
  const server = read('src/adapters/remote-helper/helper/server.ts')
  assert.match(server, /Method not found/)
  assert.match(server, /hello handshake is required/)
  const backend = read('src/adapters/remote-helper/helper/git-backend.ts')
  assert.match(backend, /shell: false/)
  assert.match(backend, /GIT_TERMINAL_PROMPT = '0'/)
  assert.match(backend, /GIT_PAGER = 'cat'/)
  assert.match(backend, /PAGER = 'cat'/)
  assert.match(backend, /LC_ALL = 'C'/)
  assert.match(backend, /core\.quotepath/)
  assert.match(backend, /GIT_OPTIONAL_LOCKS = '0'/)
})

test('manifest declares remote settings and plugin capabilities', () => {
  const manifest = JSON.parse(read('orca-plugin.json')) as {
    contributes: { settings?: { key: string; type: string; default: unknown }[] }
    capabilities: { kind: string }[]
  }
  const keys = (manifest.contributes.settings ?? []).map((item) => item.key)
  assert.ok(keys.includes('remoteExecution.mode'))
  assert.ok(keys.includes('tempRemoteHosts'))
  assert.ok(keys.includes('preview.reuseDiffTab'))
  assert.ok(keys.includes('preview.reuseGraphTab'))
  const previewSettings = (manifest.contributes.settings ?? []).filter((item) =>
    item.key.startsWith('preview.')
  )
  for (const setting of previewSettings) {
    assert.equal(setting.type, 'boolean')
    assert.equal(setting.default, true)
  }
  for (const key of ['settings:own', 'storage:own', 'secrets:own']) {
    assert.ok(manifest.capabilities.some((capability) => capability.kind === key))
  }
  const tempRemoteHostsSetting = (manifest.contributes.settings ?? []).find(
    (item) => item.key === 'tempRemoteHosts'
  ) as { description?: string } | undefined
  assert.match(tempRemoteHostsSetting?.description ?? '', /authMethod|secrets API/i)
})
