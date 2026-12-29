import {
  type BranchInfo,
  type CommitDetail,
  type CompareResult,
  type GitOpInput,
  type GitOpResult,
  type GraphData,
  type GraphRef,
  type HostId,
  type RemoteInfo,
  type ScActionResult,
  type ScCommitInput,
  type ScCommitOutput,
  type ScData,
  type ScFileDiff,
  type TagDetail
} from '../model'
import {
  remoteUnsupportedMessage,
  requireLocalExecutionHost,
  type ExecutionHost
} from './execution-host'
import {
  DEFAULT_LIMIT,
  graphDataWithError,
  readBranches,
  readCommitDetail,
  readCompare,
  readFileDiff,
  readGraphData,
  readRefsContaining,
  readRemotes,
  readScData,
  readTagDetail,
  resolveInRepo,
  scDataWithError,
  type ScDataPageOptions,
  type ReadBackend
} from './read-ops'
import {
  commitScCore,
  discardScCore,
  runGitOpCore,
  stageScCore,
  unstageScCore,
  type WriteBackend
} from './write-ops'

export { DEFAULT_LIMIT, graphDataWithError, resolveInRepo, scDataWithError }

function backendFromHost(host: ExecutionHost): ReadBackend {
  return {
    workspacePath: host.workspacePath,
    git: (args: string[]) => host.git(args),
    statFile: (target: string) => host.fs.stat(target),
    readFile: (target: string) => host.fs.readBuffer(target)
  }
}

function writeBackendFromHost(host: ExecutionHost): WriteBackend {
  return {
    ...backendFromHost(host),
    removeRepoFile: (file: string) => {
      const resolved = resolveInRepo(host.workspacePath, file)
      if (!resolved) return `Refusing path outside repository: ${file}`
      try {
        host.fs.remove(resolved)
        return null
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }
  }
}

export function remoteScData(
  repoKey: string,
  repoPath: string,
  repoName: string | undefined,
  hostId: HostId | undefined
): ScData {
  return scDataWithError(repoKey, repoPath, repoName, remoteUnsupportedMessage(hostId))
}

export function remoteGraphData(
  repoKey: string,
  repoName: string,
  repoPath: string,
  hostId: HostId | undefined
): GraphData {
  return graphDataWithError(repoKey, repoName, repoPath, remoteUnsupportedMessage(hostId))
}

export async function loadScData(
  host: ExecutionHost,
  repoKey: string,
  repoName?: string,
  options: ScDataPageOptions = {}
): Promise<ScData> {
  requireLocalExecutionHost(host)
  return readScData(backendFromHost(host), repoKey, repoName, options)
}

export async function loadGraphData(
  host: ExecutionHost,
  repoKey: string,
  repoName: string,
  limit: number = DEFAULT_LIMIT
): Promise<GraphData> {
  requireLocalExecutionHost(host)
  return readGraphData(backendFromHost(host), repoKey, repoName, limit)
}

export async function loadCommitDetail(host: ExecutionHost, hash: string): Promise<CommitDetail> {
  requireLocalExecutionHost(host)
  return readCommitDetail(backendFromHost(host), hash)
}

export async function compareCommits(
  host: ExecutionHost,
  from: string,
  to: string
): Promise<CompareResult> {
  requireLocalExecutionHost(host)
  return readCompare(backendFromHost(host), from, to)
}

export async function refsContainingCommit(host: ExecutionHost, hash: string): Promise<GraphRef[]> {
  requireLocalExecutionHost(host)
  return readRefsContaining(backendFromHost(host), hash)
}

export async function listBranches(host: ExecutionHost): Promise<BranchInfo[]> {
  requireLocalExecutionHost(host)
  return readBranches(backendFromHost(host))
}

export async function listRemotes(host: ExecutionHost): Promise<RemoteInfo[]> {
  requireLocalExecutionHost(host)
  return readRemotes(backendFromHost(host))
}

export async function loadTagDetail(host: ExecutionHost, name: string): Promise<TagDetail> {
  requireLocalExecutionHost(host)
  return readTagDetail(backendFromHost(host), name)
}

export async function loadFileDiff(
  host: ExecutionHost,
  file: string,
  staged: boolean,
  options?: { base?: string | null; commit?: string }
): Promise<ScFileDiff> {
  requireLocalExecutionHost(host)
  return readFileDiff(backendFromHost(host), file, staged, options)
}

export async function runGitOp(host: ExecutionHost, input: GitOpInput): Promise<GitOpResult> {
  requireLocalExecutionHost(host)
  return runGitOpCore(writeBackendFromHost(host), input)
}

export async function discardChanges(
  host: ExecutionHost,
  files: string[]
): Promise<ScActionResult> {
  requireLocalExecutionHost(host)
  return discardScCore(writeBackendFromHost(host), files)
}

export async function commitChanges(
  host: ExecutionHost,
  input: ScCommitInput
): Promise<ScCommitOutput> {
  requireLocalExecutionHost(host)
  return commitScCore(writeBackendFromHost(host), input)
}

export async function stageFiles(host: ExecutionHost, files?: string[]): Promise<ScActionResult> {
  requireLocalExecutionHost(host)
  return stageScCore(writeBackendFromHost(host), files)
}

export async function unstageFiles(host: ExecutionHost, files?: string[]): Promise<ScActionResult> {
  requireLocalExecutionHost(host)
  return unstageScCore(writeBackendFromHost(host), files)
}
