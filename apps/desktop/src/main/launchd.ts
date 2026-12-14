import { join } from 'node:path'
import { build } from 'plist'
import { bundleId, dataVariable, launchAgentLabel } from '../resources.ts'

// Only describe the job. No launchd registration or filesystem access.
export function clefdPlist(resourcesPath: string, dataPath: string): string {
  return build({
    Label: launchAgentLabel,
    ProgramArguments: [
      join(resourcesPath, 'node-runtime', 'bin', 'node'),
      join(resourcesPath, 'clefd', 'index.js')
    ],
    WorkingDirectory: dataPath,
    // Never pass Electron switches, Node IPC descriptors or app secrets to launchd.
    EnvironmentVariables: { [dataVariable]: dataPath },
    AssociatedBundleIdentifiers: [bundleId],
    AbandonProcessGroup: true,
    RunAtLoad: true,
    KeepAlive: { SuccessfulExit: false },
    ProcessType: 'Interactive',
    MaterializeDatalessFiles: true
  })
}
