// Disposable remote-helper adapter composition (imported only by the worker
// composition root and tests). Feature gate and mapping selection live in
// core/remote-config; this module only builds clients for a matched mapping.

import type { TempRemoteHostConfig, WorkspaceRef } from '../../core/remote-config'
import { createHash } from 'node:crypto'
import { SshRemoteHelperClient, type RemoteHelperClient } from './remote-execution-host'
import {
  createSshStdioTransport,
  validateTransportTarget,
  type RemoteHelperTransport,
  type SshCredentialSecrets,
  type SshStdioTransportOptions
} from './ssh-stdio-transport'

export type {
  RemoteCallOptions,
  RemoteHelperClient
} from './remote-execution-host'
export {
  SshRemoteHelperClient
} from './remote-execution-host'
export {
  SshStdioTransport,
  buildSshArgs,
  buildSshCommandArgs,
  buildSshConnectionArgs,
  buildSshAskpassEnv,
  cleanupSshAskpassBundle,
  createSshStdioTransport,
  createSshAskpassBundle,
  redactSshSecrets,
  runSshCommand,
  shellQuotePosix,
  validatePosixRemotePath,
  validateTransportTarget
} from './ssh-stdio-transport'
export type {
  AskpassBundle,
  RemoteHelperTransport,
  SpawnTransportChild,
  SshCredentialSecrets,
  SshAskpassOptions,
  SshCommandConnectionOptions,
  SshCommandOptions,
  SshCommandResult,
  SshStdioTransportOptions,
  TransportChild,
  TransportRequestOptions
} from './ssh-stdio-transport'

export interface RemoteHelperFactory {
  /** Creates or returns the persistent per-workspace client for a matched mapping. */
  createClient(
    mapping: TempRemoteHostConfig,
    workspace: WorkspaceRef,
    secrets?: SshCredentialSecrets
  ): RemoteHelperClient
  /** Optional shared discovery client for the mapping (same persistent SSH helper). */
  createDiscoveryClient?(mapping: TempRemoteHostConfig, secrets?: SshCredentialSecrets): RemoteHelperClient
  /** Closes every transport created by this factory. */
  dispose(): Promise<void>
}

export interface CreateRemoteHelperFactoryOptions {
  /** Test hook: replace the SSH transport per (mapping, workspace). */
  transportFactory?: (mapping: TempRemoteHostConfig, workspace: WorkspaceRef) => RemoteHelperTransport
  /** Extra options forwarded to the default SSH stdio transport (tests). */
  transportOptions?: Partial<
    Pick<
      SshStdioTransportOptions,
      | 'spawnImpl'
      | 'requestTimeoutMs'
      | 'connectTimeoutSec'
      | 'maxRetries'
      | 'retryBackoffMs'
      | 'sleep'
      | 'env'
      | 'platform'
      | 'ipv4'
      | 'controlMaster'
      | 'controlPath'
      | 'askpassTmpDir'
      | 'askpassNodePath'
      | 'sshBinary'
    >
  >
}

/**
 * Cache identity includes connection/auth/host fields (and a non-reversible
 * secret fingerprint) so changing alias/host/user/port/auth/key never reuses a
 * transport created for a different SSH identity.
 */
function mappingTransportKey(
  mapping: TempRemoteHostConfig,
  secrets: SshCredentialSecrets = {}
): string {
  const credentialFingerprint = createHash('sha256')
    .update(JSON.stringify([secrets.password ?? '', secrets.keyPassphrase ?? '']))
    .digest('hex')
    .slice(0, 16)
  return JSON.stringify([
    mapping.hostKey,
    mapping.sshTarget ?? '',
    mapping.sshHost ?? '',
    mapping.sshPort ?? 22,
    mapping.sshUser ?? '',
    mapping.authMethod ?? 'agent',
    mapping.keyPath ?? '',
    mapping.nodePath,
    mapping.helperPath,
    mapping.allowRoots,
    mapping.pathPrefix,
    credentialFingerprint
  ])
}

function workspaceCacheKey(
  mapping: TempRemoteHostConfig,
  workspace: WorkspaceRef,
  secrets: SshCredentialSecrets = {}
): string {
  return `${mappingTransportKey(mapping, secrets)}\u0000${workspace.workspaceId}\u0000${workspace.rootPath}`
}

export function createRemoteHelperFactory(
  options: CreateRemoteHelperFactoryOptions = {}
): RemoteHelperFactory {
  const clients = new Map<string, RemoteHelperClient>()
  const transportsByMapping = new Map<string, RemoteHelperTransport>()
  const createClient = (
    mapping: TempRemoteHostConfig,
    workspace: WorkspaceRef,
    secrets: SshCredentialSecrets = {}
  ): RemoteHelperClient => {
    const key = workspaceCacheKey(mapping, workspace, secrets)
    const existing = clients.get(key)
    if (existing) return existing
    const transportKey = mappingTransportKey(mapping, secrets)
    let transport = transportsByMapping.get(transportKey)
    if (!transport) {
      if (options.transportFactory) {
        transport = options.transportFactory(mapping, workspace)
      } else {
        validateTransportTarget({
          ...mapping,
          nodePath: mapping.nodePath ?? '',
          helperPath: mapping.helperPath ?? ''
        })
        transport = createSshStdioTransport({
          sshTarget: mapping.sshTarget,
          sshHost: mapping.sshHost,
          sshPort: mapping.sshPort,
          sshUser: mapping.sshUser,
          authMethod: mapping.authMethod ?? 'agent',
          keyPath: mapping.keyPath,
          password: secrets.password,
          keyPassphrase: secrets.keyPassphrase,
          nodePath: mapping.nodePath ?? '',
          helperPath: mapping.helperPath ?? '',
          allowRoots: mapping.allowRoots,
          ...options.transportOptions
        })
      }
      transportsByMapping.set(transportKey, transport)
    }
    const client = new SshRemoteHelperClient(mapping, workspace, transport)
    clients.set(key, client)
    return client
  }
  return {
    createClient,
    createDiscoveryClient(mapping, secrets = {}): RemoteHelperClient {
      const rootPath = mapping.pathPrefix || mapping.allowRoots[0] || '/'
      return createClient(
        mapping,
        {
          hostKey: mapping.hostKey,
          workspaceId: '__discover__',
          rootPath
        },
        secrets
      )
    },
    async dispose(): Promise<void> {
      const current = [...transportsByMapping.values()]
      transportsByMapping.clear()
      clients.clear()
      await Promise.all(
        current.map(async (transport) => {
          try {
            await transport.close()
          } catch {
            /* best effort */
          }
        })
      )
    }
  }
}

export {
  REMOTE_DEPLOY_SCRIPT,
  REMOTE_INSPECT_SCRIPT,
  buildProbeScript,
  deployHelperViaSsh,
  parseProbeOutput
} from './deploy-helper'
export type { DeployHelperOptions, DeployHelperResult } from './deploy-helper'
export {
  DEFAULT_HELPER_BASE_REL,
  HELPER_BUNDLE_REL_DIR,
  HELPER_ENTRY_ARCHIVE_PATH,
  HELPER_ENTRY_REL_PATH,
  HELPER_ENTRY_SUFFIX,
  buildHelperArchive,
  createHelperArchive,
  createTarGz,
  defaultHelperPathForHome,
  helperBaseDirFromPath,
  packageHelperBundle,
  parseTarArchive,
  resolveHelperBundleDir,
  resolvePluginRoot,
  validateRemoteHelperPathComponents
} from './helper-bundle'
export type { HelperBundle, HelperBundleFile, HelperBundleManifest, PackageHelperOptions } from './helper-bundle'

export function createClient(
  mapping: TempRemoteHostConfig,
  workspace: WorkspaceRef,
  transport: RemoteHelperTransport
): RemoteHelperClient {
  return new SshRemoteHelperClient(mapping, workspace, transport)
}
