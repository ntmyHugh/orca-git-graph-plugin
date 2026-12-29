// Pure Node bundling of the deployable remote helper (dist/helper).
// No child_process/tar/scp dependency: creates an in-memory ustar gzip archive
// with the exact `helper/...` directory layout and a sha256 manifest.

import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as zlib from 'node:zlib'
import { HELPER_VERSION } from '../../core/helper-protocol'

export const HELPER_BUNDLE_REL_DIR = 'dist/helper'
export const HELPER_ENTRY_REL_PATH = 'adapters/remote-helper/helper/main.js'
export const HELPER_ENTRY_ARCHIVE_PATH = `helper/${HELPER_ENTRY_REL_PATH}`
export const HELPER_ENTRY_SUFFIX = `/helper/${HELPER_ENTRY_REL_PATH}`
export const DEFAULT_HELPER_BASE_REL = '.local/share/orca-git-graph'

export interface HelperBundleFile {
  /** Archive/layout path including the leading `helper/` directory. */
  path: string
  /** Path relative to the deployed helper directory. */
  relativePath: string
  size: number
  bytes: number
  sha256: string
  mode: number
}

export interface HelperBundleManifest {
  helperVersion: string
  files: Array<{ path: string; size: number; sha256: string }>
}

export interface HelperBundle {
  bundleDir: string
  helperVersion: string
  files: HelperBundleFile[]
  fileCount: number
  bytes: number
  archive: Buffer
  archiveSha256: string
  manifest: HelperBundleManifest
}

export interface PackageHelperOptions {
  /** Direct path to dist/helper (mostly tests). */
  bundleRoot?: string
  /** Plugin root containing dist/helper. */
  pluginRoot?: string
  cwd?: string
  expectedVersion?: string
}

const POSIX_ABS_RE = /^\/[^\0\r\n]*$/

function hasControlChars(value: string): boolean {
  return /[\x00-\x1f\x7f]/.test(value)
}

export function validateRemoteHelperPathComponents(value: string, label: string): string | null {
  if (typeof value !== 'string' || !value) return `${label} must be a non-empty absolute POSIX path`
  if (value.length > 4096) return `${label}: path is too long`
  if (hasControlChars(value)) return `${label}: path contains control characters`
  if (!POSIX_ABS_RE.test(value) || value.includes('\\')) {
    return `${label}: must be an absolute POSIX path using forward slashes`
  }
  if (value.split('/').some((segment) => segment === '..')) {
    return `${label}: path traversal ("..") is not allowed`
  }
  return null
}

/** Validates a helperPath and strips `/helper/adapters/remote-helper/helper/main.js`. */
export function helperBaseDirFromPath(
  helperPath: string
): { ok: true; baseDir: string; helperPath: string } | { ok: false; error: string } {
  const pathError = validateRemoteHelperPathComponents(helperPath, 'helperPath')
  if (pathError) return { ok: false, error: pathError }
  if (!helperPath.endsWith(HELPER_ENTRY_SUFFIX)) {
    return {
      ok: false,
      error: `helperPath must end with ${HELPER_ENTRY_SUFFIX} (got ${helperPath})`
    }
  }
  const baseDir = helperPath.slice(0, -HELPER_ENTRY_SUFFIX.length).replace(/\/+$/, '')
  if (!baseDir || baseDir === '/' || !baseDir.startsWith('/')) {
    return {
      ok: false,
      error: `helperPath must include a deployment base directory before ${HELPER_ENTRY_SUFFIX}`
    }
  }
  return { ok: true, baseDir, helperPath: `${baseDir}${HELPER_ENTRY_SUFFIX}` }
}

export function defaultHelperPathForHome(home: string): { baseDir: string; helperPath: string } {
  const base = `${home.replace(/\/+$/, '')}/${DEFAULT_HELPER_BASE_REL}`
  return { baseDir: base, helperPath: `${base}${HELPER_ENTRY_SUFFIX}` }
}

function isDirectory(value: string): boolean {
  try {
    return fs.statSync(value).isDirectory()
  } catch {
    return false
  }
}

function findPluginRootFrom(start: string): string | null {
  let current = path.resolve(start)
  for (let i = 0; i < 8; i++) {
    if (isDirectory(path.join(current, HELPER_BUNDLE_REL_DIR))) return current
    if (fs.existsSync(path.join(current, 'orca-plugin.json')) && isDirectory(path.join(current, HELPER_BUNDLE_REL_DIR))) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

/** Locates the plugin root containing dist/helper without assuming cwd. */
export function resolvePluginRoot(options: { pluginRoot?: string; cwd?: string } = {}): string | null {
  const candidates: string[] = []
  if (options.pluginRoot) candidates.push(path.resolve(options.pluginRoot))
  if (options.cwd) candidates.push(path.resolve(options.cwd))
  if (process.env.ORCA_GIT_GRAPH_PLUGIN_ROOT) {
    candidates.push(path.resolve(process.env.ORCA_GIT_GRAPH_PLUGIN_ROOT))
  }
  try {
    const here = path.dirname(fileURLToPath(import.meta.url))
    candidates.push(here, path.resolve(here, '..', '..', '..'))
  } catch {
    /* import.meta.url unavailable in some loaders */
  }
  candidates.push(process.cwd())
  for (const candidate of candidates) {
    const root = findPluginRootFrom(candidate)
    if (root) return root
  }
  return null
}

export function resolveHelperBundleDir(options: PackageHelperOptions = {}): string {
  if (options.bundleRoot) {
    const resolved = path.resolve(options.bundleRoot)
    if (isDirectory(resolved)) return resolved
    throw new Error(
      `Bundled remote helper directory was not found at ${resolved}. Run "npm run build:helper" in the plugin folder and reload the plugin.`
    )
  }
  const root = resolvePluginRoot(options)
  if (root) {
    const dir = path.join(root, HELPER_BUNDLE_REL_DIR)
    if (isDirectory(dir)) return dir
  }
  throw new Error(
    `Bundled remote helper (${HELPER_BUNDLE_REL_DIR}) was not found in the plugin folder. Run "npm run build:helper" and reload the plugin before deploying.`
  )
}

function listFilesRecursive(root: string, relDir = ''): string[] {
  const absDir = relDir ? path.join(root, ...relDir.split('/')) : root
  const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  const files: string[] = []
  for (const entry of entries) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name
    const abs = path.join(absDir, entry.name)
    if (entry.isSymbolicLink()) {
      throw new Error(`Bundled helper contains a symlink (${rel}); refusing to package it`)
    }
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(root, rel))
    } else if (entry.isFile()) {
      files.push(rel)
    }
  }
  return files
}

function tarOct(value: number, length: number): Buffer {
  const digits = Math.max(0, Math.floor(value)).toString(8)
  const padded = digits.padStart(length - 1, '0').slice(-(length - 1))
  return Buffer.from(`${padded}\0`, 'ascii')
}

function splitTarPath(archivePath: string): { name: string; prefix: string } {
  if (Buffer.byteLength(archivePath, 'utf8') <= 100) return { name: archivePath, prefix: '' }
  // Split at a slash so prefix <=155 and name <=100.
  const parts = archivePath.split('/')
  for (let i = parts.length - 1; i > 0; i--) {
    const prefix = parts.slice(0, i).join('/')
    const name = parts.slice(i).join('/')
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix }
  }
  throw new Error(`Helper archive path is too long: ${archivePath}`)
}

export function createTarGz(
  entries: Array<{ path: string; data: Buffer; mode?: number; mtime?: number }>
): Buffer {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const data = entry.data
    const header = Buffer.alloc(512, 0)
    const { name, prefix } = splitTarPath(entry.path)
    header.write(name, 0, 100, 'utf8')
    tarOct(entry.mode ?? 0o644, 8).copy(header, 100)
    tarOct(0, 8).copy(header, 108)
    tarOct(0, 8).copy(header, 116)
    tarOct(data.length, 12).copy(header, 124)
    tarOct(entry.mtime ?? 0, 12).copy(header, 136)
    header.fill(0x20, 148, 156)
    header.write('0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    header.write('orca', 265, 4, 'ascii')
    header.write('orca', 297, 4, 'ascii')
    tarOct(0, 8).copy(header, 329)
    tarOct(0, 8).copy(header, 337)
    if (prefix) header.write(prefix, 345, 155, 'utf8')
    let checksum = 0
    for (const byte of header) checksum += byte
    const check = checksum.toString(8).padStart(6, '0').slice(-6)
    header.write(`${check}\0 `, 148, 8, 'ascii')
    chunks.push(header)
    chunks.push(data)
    const padding = (512 - (data.length % 512)) % 512
    if (padding) chunks.push(Buffer.alloc(padding, 0))
  }
  chunks.push(Buffer.alloc(1024, 0))
  const tar = Buffer.concat(chunks)
  return zlib.gzipSync(tar, { level: 9 })
}

export function parseTarArchive(tar: Buffer): Array<{ path: string; data: Buffer; mode: number }> {
  const out: Array<{ path: string; data: Buffer; mode: number }> = []
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const storedChecksum = parseInt(
      header.subarray(148, 156).toString('ascii').replace(/\0.*$/, '').trim(),
      8
    )
    let checksum = 0
    for (let i = 0; i < 512; i++) checksum += i >= 148 && i < 156 ? 0x20 : header[i]
    if (!Number.isFinite(storedChecksum) || storedChecksum !== checksum) {
      throw new Error('Helper archive is corrupt (tar checksum mismatch)')
    }
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const name = prefix ? `${prefix}/${rawName}` : rawName
    const sizeRaw = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim()
    const size = parseInt(sizeRaw, 8)
    if (!Number.isFinite(size) || size < 0) throw new Error('Helper archive entry has an invalid size')
    const mode = parseInt(header.subarray(100, 108).toString('ascii').replace(/\0.*$/, '').trim() || '644', 8)
    const type = String.fromCharCode(header[156] || 0x30)
    const data = Buffer.from(tar.subarray(offset + 512, offset + 512 + size))
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === '0' || type === '\0') out.push({ path: name, data, mode: mode || 0o644 })
  }
  return out
}

/**
 * Reads every file under dist/helper, verifies the helper entrypoint/version,
 * computes sha256 hashes, and returns an in-memory cross-platform tar.gz bundle.
 */
export function packageHelperBundle(options: PackageHelperOptions = {}): HelperBundle {
  const bundleDir = resolveHelperBundleDir(options)
  const relativeFiles = listFilesRecursive(bundleDir)
  if (relativeFiles.length === 0) {
    throw new Error(`Bundled helper directory is empty: ${bundleDir}. Run "npm run build:helper".`)
  }
  const archiveEntries: Array<{ path: string; data: Buffer; mode: number; mtime: number }> = []
  const files: HelperBundleFile[] = []
  let bytes = 0
  for (const relativePath of relativeFiles) {
    if (relativePath.includes('\\') || relativePath.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      throw new Error(`Bundled helper contains an invalid relative path: ${relativePath}`)
    }
    const abs = path.join(bundleDir, ...relativePath.split('/'))
    const data = fs.readFileSync(abs)
    const stat = fs.statSync(abs)
    const mode = (stat.mode & 0o777) || 0o644
    const sha256 = crypto.createHash('sha256').update(data).digest('hex')
    const archivePath = `helper/${relativePath}`
    files.push({
      path: archivePath,
      relativePath,
      size: data.length,
      bytes: data.length,
      sha256,
      mode
    })
    bytes += data.length
    archiveEntries.push({ path: archivePath, data, mode, mtime: 0 })
  }
  if (!files.some((file) => file.relativePath === HELPER_ENTRY_REL_PATH)) {
    throw new Error(
      `Bundled helper is missing ${HELPER_ENTRY_REL_PATH} under ${bundleDir}. Run "npm run build:helper".`
    )
  }
  const protocolPath = path.join(bundleDir, 'core', 'helper-protocol.js')
  const protocolSource = fs.readFileSync(protocolPath, 'utf8')
  const versionMatch = protocolSource.match(/HELPER_VERSION\s*=\s*['"]([^'"]+)['"]/)
  const helperVersion = versionMatch ? versionMatch[1] : ''
  const expectedVersion = options.expectedVersion ?? HELPER_VERSION
  if (!helperVersion) {
    throw new Error(`Could not read HELPER_VERSION from ${protocolPath}. Run "npm run build:helper".`)
  }
  if (helperVersion !== expectedVersion) {
    throw new Error(
      `Bundled helper version ${helperVersion} does not match worker helper version ${expectedVersion}. Run "npm run build:helper" and reload the plugin.`
    )
  }
  const archive = createTarGz(archiveEntries)
  const archiveSha256 = crypto.createHash('sha256').update(archive).digest('hex')
  return {
    bundleDir,
    helperVersion,
    files,
    fileCount: files.length,
    bytes,
    archive,
    archiveSha256,
    manifest: {
      helperVersion,
      files: files.map((file) => ({ path: file.path, size: file.size, sha256: file.sha256 }))
    }
  }
}

export const buildHelperArchive = packageHelperBundle
export const createHelperArchive = packageHelperBundle