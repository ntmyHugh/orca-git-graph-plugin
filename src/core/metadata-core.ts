// Pure metadata document logic shared by local core and the remote helper:
// payload builders, path allowlist helpers, CAS etags, atomic-write contract
// and idempotent git info/exclude updates over an injected backend.

import { createHash } from 'node:crypto'
import * as path from 'node:path'
import type { HostId } from '../model'
import type { GitRunResult } from './read-ops'

export const GRAPH_METADATA_SCHEMA = 'orca-git-graph.graph'
export const DIFF_METADATA_SCHEMA = 'orca-git-graph.diff'
/** Bumped when metadata fields change; readers remain tolerant of older docs without these keys. */
export const METADATA_VERSION = 2
export const LOCAL_METADATA_NAMESPACE = 'local'
export const EXCLUDE_RULE = '/.orca-git-graph/'

export function hashString(value: string): number {
  let hash = 0
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0
  }
  return Math.abs(hash)
}

/** Content etag (CAS token) for metadata documents. */
export function etagOf(content: string): string {
  return `sha256:${createHash('sha256').update(content, 'utf8').digest('hex')}`
}

export class MetadataConflictError extends Error {
  readonly code = 'conflict'
  readonly currentEtag: string | null

  constructor(message: string, currentEtag: string | null) {
    super(message)
    this.name = 'MetadataConflictError'
    this.currentEtag = currentEtag
  }
}

export function isMetadataConflictError(value: unknown): value is MetadataConflictError {
  return (
    value instanceof MetadataConflictError ||
    (typeof value === 'object' &&
      value !== null &&
      (value as { name?: string }).name === 'MetadataConflictError' &&
      (value as { code?: string }).code === 'conflict')
  )
}

export function sanitizeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9._-]+/g, '_')
}

/** Stable preview Git Graph descriptor reused across repos/worktrees in the owning/bridge workspace. */
export const PREVIEW_GRAPH_DOCUMENT_REL_PATH = '.orca-git-graph/preview.orcg'

export function graphDocumentRelPath(repoKey: string, reuseTab = false): string {
  return reuseTab ? PREVIEW_GRAPH_DOCUMENT_REL_PATH : `.orca-git-graph/${sanitizeKey(repoKey)}.orcg`
}

/**
 * Stable preview descriptor opened by Git Diff editor tabs. Every diff click
 * for the owning workspace/bridge overwrites this one document and re-opens
 * the same path so Orca reuses/focuses one tab instead of accumulating
 * per-file/per-revision tabs. The document payload still carries the exact
 * target file, scope, base/commit and repo path for the current click.
 */
export const PREVIEW_DIFF_DOCUMENT_REL_PATH = '.orca-git-graph/diffs/preview.orcdiff'

export function diffDocumentRelPath(
  pathValue: string,
  file: string,
  staged: boolean,
  base?: string | null,
  commit?: string,
  options: { reuseTab?: boolean; hostId?: string | null } = {}
): string {
  if (options.reuseTab !== false) return PREVIEW_DIFF_DOCUMENT_REL_PATH
  const scope = commit ? `commit-${base ?? 'root'}-${commit}` : staged ? 'staged' : 'unstaged'
  const fileSlug = sanitizeKey(file.replace(/[\\/]+/g, '_'))
  const digest = hashString(
    `${pathValue}|${options.hostId ?? ''}|${file}|${scope}`
  ).toString(16)
  return `.orca-git-graph/diffs/${fileSlug}-${digest}.orcdiff`
}

export interface GraphDocumentInput {
  workspaceId: string
  repoKey: string
  repoName: string
  hostId: HostId
  path: string
  branch: string | null
  /** Reuse one stable preview graph descriptor/tab instead of per-repo .orcg. */
  reuseTab?: boolean
  /** Optional canonical repo root override for descriptors bridged into another workspace. */
  repoRoot?: string
}

export interface DiffDocumentInput {
  workspaceId: string
  repoKey?: string
  repoName?: string
  hostId?: HostId
  path: string
  file: string
  staged?: boolean
  /** Commit-diff base revision (parent commit); null means the empty tree for a root commit. */
  base?: string | null
  /** Commit-diff target revision. Absent for working-tree/index diffs. */
  commit?: string
  /** Reuse one stable preview diff descriptor/tab; false creates a unique per-target document/tab. */
  reuseTab?: boolean
  /** Optional canonical repo root override for descriptors bridged into another workspace. */
  repoRoot?: string
}

export interface GraphDocumentPayload extends Record<string, unknown> {
  schema: string
  version: number
  namespace: string
  kind: 'git-graph'
  repoKey: string
  workspaceId: string
  repoName: string
  hostId: HostId
  path: string
  branch: string | null
  repoRoot: string
  updatedAt?: number
}

export interface DiffDocumentPayload extends Record<string, unknown> {
  schema: string
  version: number
  namespace: string
  kind: 'git-diff'
  workspaceId: string
  repoKey?: string
  repoName?: string
  hostId?: HostId
  path: string
  file: string
  staged: boolean
  base?: string | null
  commit?: string
  repoRoot: string
}

export interface WrittenDocument<TPayload> {
  /** Workspace-relative document path using forward slashes (e.g. `.orca-git-graph/...`). */
  relFile: string
  /** Absolute local path inside the explicit workspace. */
  file: string
  payload: TPayload
  /** Content etag for optimistic concurrency (CAS). */
  etag?: string
}

export interface MetadataWriteOptions {
  /** CAS guard: undefined = unconditional, null = only when absent, string = must equal current etag. */
  expectedEtag?: string | null
}

/**
 * Injected storage contract shared by local metadata writes (ExecutionHost) and
 * the remote helper. Implementations enforce their own write allowlist:
 * local only inside the explicit workspace, helper only inside the workspace
 * `.orca-git-graph/` directory and the git-provided `info/exclude` path.
 */
export interface MetadataWriteBackend {
  workspacePath: string
  canonicalRepoRoot: string
  git(args: string[]): Promise<GitRunResult>
  readText(target: string): string | null
  writeMetadata(target: string, content: string): void
  writeExclude(target: string, content: string): void
  mkdirp(target: string): void
  realpath(target: string): string | null
  prepareMetadataTarget?(relFile: string): { relFile: string; file: string }
  /** Returns a validated exclude target, or null to skip updating exclude. */
  prepareExcludeTarget?(excludeRaw: string): string | null
}

function resolveMetadataTarget(workspacePath: string, relFile: string): { relFile: string; file: string } {
  const root = path.resolve(workspacePath)
  const file = path.resolve(root, relFile)
  const rel = path.relative(root, file)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Refusing metadata path outside workspace: ${relFile}`)
  }
  return { relFile, file }
}

export function buildGraphDocumentPayload(
  input: GraphDocumentInput,
  canonicalRepoRoot: string
): GraphDocumentPayload {
  return {
    schema: GRAPH_METADATA_SCHEMA,
    version: METADATA_VERSION,
    namespace: LOCAL_METADATA_NAMESPACE,
    kind: 'git-graph',
    repoKey: input.repoKey,
    workspaceId: input.workspaceId,
    repoName: input.repoName,
    hostId: input.hostId,
    path: input.path,
    branch: input.branch,
    repoRoot: input.repoRoot ?? canonicalRepoRoot,
    updatedAt: Date.now()
  }
}

export function buildDiffDocumentPayload(
  input: DiffDocumentInput,
  canonicalRepoRoot: string
): DiffDocumentPayload {
  return {
    schema: DIFF_METADATA_SCHEMA,
    version: METADATA_VERSION,
    namespace: LOCAL_METADATA_NAMESPACE,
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
  }
}

function checkExpectedEtag(
  backend: MetadataWriteBackend,
  target: { relFile: string; file: string },
  expectedEtag: string | null | undefined
): void {
  if (expectedEtag === undefined) return
  const existing = backend.readText(target.file)
  const currentEtag = existing === null ? null : etagOf(existing)
  if (currentEtag !== expectedEtag) {
    throw new MetadataConflictError(
      `Metadata conflict for ${target.relFile}: expected etag ${String(expectedEtag)}, current ${String(currentEtag)}`,
      currentEtag
    )
  }
}

/**
 * Ensures `/.orca-git-graph/` is present in the repository's shared exclude
 * file discovered through `git rev-parse --git-path info/exclude`. Idempotent
 * and workspace-relative (never writes `.gitignore`).
 */
export async function ensureGitGraphExcludeCore(backend: MetadataWriteBackend): Promise<void> {
  try {
    const excludeRaw = (await backend.git(['rev-parse', '--git-path', 'info/exclude'])).stdout.trim()
    if (!excludeRaw) return
    const excludePath = backend.prepareExcludeTarget
      ? backend.prepareExcludeTarget(excludeRaw)
      : path.isAbsolute(excludeRaw)
        ? excludeRaw
        : path.resolve(backend.workspacePath, excludeRaw)
    if (!excludePath) return
    const text = backend.readText(excludePath) ?? ''
    const hasRule = text.split(/\r?\n/).some((line) => line.trim() === EXCLUDE_RULE)
    if (!hasRule) {
      backend.mkdirp(path.dirname(excludePath))
      const prefix = text.length > 0 && !text.endsWith('\n') ? `${text}\n` : text
      backend.writeExclude(excludePath, `${prefix}${EXCLUDE_RULE}\n`)
    }
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    if (code === 'forbidden_path' || code === 'conflict' || code === 'locked') throw error
    /* exclude is best effort for ordinary fs errors */
  }
}

export async function writeGraphDocumentCore(
  backend: MetadataWriteBackend,
  input: GraphDocumentInput,
  options: MetadataWriteOptions = {}
): Promise<WrittenDocument<GraphDocumentPayload>> {
  const relFile = graphDocumentRelPath(input.repoKey, Boolean(input.reuseTab))
  const target = backend.prepareMetadataTarget
    ? backend.prepareMetadataTarget(relFile)
    : resolveMetadataTarget(backend.workspacePath, relFile)
  const payload = buildGraphDocumentPayload(input, backend.canonicalRepoRoot)
  const content = JSON.stringify(payload)
  const etag = etagOf(content)
  checkExpectedEtag(backend, target, options.expectedEtag)
  backend.mkdirp(path.dirname(target.file))
  backend.writeMetadata(target.file, content)
  await ensureGitGraphExcludeCore(backend)
  return { relFile, file: target.file, payload, etag }
}

export async function writeDiffDocumentCore(
  backend: MetadataWriteBackend,
  input: DiffDocumentInput,
  options: MetadataWriteOptions = {}
): Promise<WrittenDocument<DiffDocumentPayload>> {
  const stagedScope = Boolean(input.staged)
  const relFile = diffDocumentRelPath(
    input.path,
    input.file,
    stagedScope,
    input.base,
    input.commit,
    { reuseTab: input.reuseTab, hostId: input.hostId ?? null }
  )
  const target = backend.prepareMetadataTarget
    ? backend.prepareMetadataTarget(relFile)
    : resolveMetadataTarget(backend.workspacePath, relFile)
  const payload = buildDiffDocumentPayload(input, backend.canonicalRepoRoot)
  const content = JSON.stringify(payload)
  const etag = etagOf(content)
  checkExpectedEtag(backend, target, options.expectedEtag)
  backend.mkdirp(path.dirname(target.file))
  backend.writeMetadata(target.file, content)
  await ensureGitGraphExcludeCore(backend)
  return { relFile, file: target.file, payload, etag }
}
