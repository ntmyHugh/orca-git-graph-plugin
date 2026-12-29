import { requireLocalExecutionHost, type ExecutionHost } from './execution-host'
import {
  ensureGitGraphExcludeCore,
  writeDiffDocumentCore,
  writeGraphDocumentCore,
  type DiffDocumentInput,
  type DiffDocumentPayload,
  type GraphDocumentInput,
  type GraphDocumentPayload,
  type MetadataWriteBackend,
  type MetadataWriteOptions,
  type WrittenDocument
} from './metadata-core'

export * from './metadata-core'

let localTempCounter = 0

function localMetadataBackend(host: ExecutionHost, repoPath: string): MetadataWriteBackend {
  const writeAtomic = (target: string, content: string): void => {
    if (typeof host.fs.rename === 'function') {
      const temp = `${target}.tmp-${(localTempCounter++).toString(36)}-${Date.now().toString(36)}`
      host.fs.writeText(temp, content)
      try {
        host.fs.rename(temp, target)
      } catch (error) {
        try {
          host.fs.remove(temp)
        } catch {
          /* ignore cleanup failure */
        }
        throw error
      }
      return
    }
    host.fs.writeText(target, content)
  }
  return {
    workspacePath: host.workspacePath,
    canonicalRepoRoot: (repoPath && host.fs.realpath(repoPath)) || host.canonicalWorkspacePath,
    git: (args) => host.git(args),
    readText: (target) => host.fs.readText(target),
    writeMetadata: writeAtomic,
    writeExclude: writeAtomic,
    mkdirp: (target) => host.fs.mkdirp(target),
    realpath: (target) => host.fs.realpath(target)
  }
}

export async function ensureGitGraphExclude(host: ExecutionHost): Promise<void> {
  requireLocalExecutionHost(host)
  const backend = localMetadataBackend(host, host.workspacePath)
  await ensureGitGraphExcludeCore(backend)
}

export async function writeGraphDocument(
  host: ExecutionHost,
  input: GraphDocumentInput,
  options: MetadataWriteOptions = {}
): Promise<WrittenDocument<GraphDocumentPayload>> {
  requireLocalExecutionHost(host)
  const backend = localMetadataBackend(host, input.path)
  return await writeGraphDocumentCore(backend, input, options)
}

export async function writeDiffDocument(
  host: ExecutionHost,
  input: DiffDocumentInput,
  options: MetadataWriteOptions = {}
): Promise<WrittenDocument<DiffDocumentPayload>> {
  requireLocalExecutionHost(host)
  const backend = localMetadataBackend(host, input.path)
  return await writeDiffDocumentCore(backend, input, options)
}
