import type {
  BranchInfo,
  CommitDetail,
  CompareResult,
  GitOpInput,
  GitOpResult,
  GitUserDetailsInput,
  GitUserDetailsOutput,
  GraphArchiveChunkInput,
  GraphArchiveChunkOutput,
  GraphArchiveCleanupInput,
  GraphArchiveCleanupOutput,
  GraphArchiveInput,
  GraphArchiveOutput,
  GraphData,
  GraphDataInput,
  GraphDetailInput,
  GraphCompareInput,
  GraphOpenInput,
  GraphOpenOutput,
  GraphOpenSourceControlInput,
  GraphOpenSourceControlOutput,
  GraphRefsContainingInput,
  GraphRef,
  GraphTerminalInput,
  GraphTerminalOutput,
  MetaWorkspacesInput,
  MetaWorkspacesOutput,
  GitBranchesInput,
  GitRemotesInput,
  GitTagDetailInput,
  OpenFileInput,
  PreviewConfigOutput,
  PreviewConfigUpdate,
  RemoteDeployHelperInput,
  RemoteDeployHelperOutput,
  RemoteInfo,
  RepoSummary,
  ScActionResult,
  ScCheckoutInput,
  ScCommitInput,
  ScCommitOutput,
  ScData,
  ScDataInput,
  ScDiffInput,
  ScFileDiff,
  ScFilesInput,
  ScOpenDiffInput,
  ScOpenDiffOutput,
  ScSyncInput,
  TagDetail
} from './model'
import type { RemoteConfigSnapshot, RemoteConfigUpdate } from './core/remote-config'

export {}

declare module 'orca' {
  interface PluginRequests {
    'meta.workspaces': {
      input: MetaWorkspacesInput | undefined
      output: MetaWorkspacesOutput
    }
    'graph.open': { input: GraphOpenInput; output: GraphOpenOutput }
    'preview.config': { input: PreviewConfigUpdate | undefined; output: PreviewConfigOutput }
    'remote.deployHelper': { input: RemoteDeployHelperInput; output: RemoteDeployHelperOutput }
    'graph.data': { input: GraphDataInput; output: GraphData }
    'graph.detail': { input: GraphDetailInput; output: CommitDetail }
    'graph.compare': { input: GraphCompareInput; output: CompareResult }
    'graph.refsContaining': { input: GraphRefsContainingInput; output: { refs: GraphRef[] } }
    'graph.archive': { input: GraphArchiveInput; output: GraphArchiveOutput }
    'graph.archiveChunk': { input: GraphArchiveChunkInput; output: GraphArchiveChunkOutput }
    'graph.archiveCleanup': { input: GraphArchiveCleanupInput; output: GraphArchiveCleanupOutput }
    'graph.openSourceControl': { input: GraphOpenSourceControlInput | undefined; output: GraphOpenSourceControlOutput }
    'graph.terminal': { input: GraphTerminalInput; output: GraphTerminalOutput }
    'git.branches': { input: GitBranchesInput; output: { branches: BranchInfo[] } }
    'git.op': { input: GitOpInput; output: GitOpResult }
    'git.userDetails': { input: GitUserDetailsInput; output: GitUserDetailsOutput }
    'git.remotes': { input: GitRemotesInput; output: { remotes: RemoteInfo[] } }
    'git.tagDetail': { input: GitTagDetailInput; output: TagDetail }
    'file.open': { input: OpenFileInput; output: { opened: boolean; reason?: string } }
    'sc.data': { input: ScDataInput; output: ScData }
    'sc.commit': { input: ScCommitInput; output: ScCommitOutput }
    'sc.stage': { input: ScFilesInput; output: ScActionResult }
    'sc.unstage': { input: ScFilesInput; output: ScActionResult }
    'sc.diff': { input: ScDiffInput; output: ScFileDiff }
    'sc.openDiff': { input: ScOpenDiffInput; output: ScOpenDiffOutput }
    'sc.discard': { input: ScFilesInput; output: ScActionResult }
    'sc.checkout': { input: ScCheckoutInput; output: ScActionResult }
    'sc.sync': { input: ScSyncInput; output: ScActionResult }
    'git.version': { output: { version: string; schemaVersion?: number } }
    'remote.config': { input: RemoteConfigUpdate | undefined; output: RemoteConfigSnapshot }
  }
  interface PluginPanelEvents {
    'meta.changed': { follow?: boolean }
    'graph.updated': { workspaceId?: string; repoKey?: string; repoName?: string; path?: string; hostId?: string | null }
  }
}
