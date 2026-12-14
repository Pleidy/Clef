import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import manifest from '../package.json' with { type: 'json' }
import { domain, loaded, resources, run, locations, verify } from './install.mjs'

const source = join(process.env.CLEF_RELEASE_DIR || '/private/tmp/clef-release', 'Clef.app')
const directory = join(locations(source).data, 'updates', manifest.series + '-' + manifest.buildNumber)
const staged = join(directory, 'Clef.app')
const res = resources(staged)

// RunAtLoad alone runs once. Only the long-lived engine has a KeepAlive policy.
export function activationJob(entry = join(res, 'clefd/install.mjs')) {
  const log = join(directory, 'activation.log')
  return {
    Label: 'com.clef.activate.' + manifest.series + '.' + manifest.buildNumber,
    ProgramArguments: [join(res, 'node-runtime/bin/node'), entry, '--activation-job', 'com.clef.activate.' + manifest.series + '.' + manifest.buildNumber],
    RunAtLoad: true, StandardOutPath: log, StandardErrorPath: log,
  }
}

export function scheduleActivation(entry) {
  const job = activationJob(entry)
  if (loaded(job.Label)) return
  verify(source)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  run('/usr/bin/ditto', [source, staged])
  verify(staged)
  const file = join(directory, job.Label + '.plist')
  writeFileSync(file, JSON.stringify(job))
  run('/usr/bin/plutil', ['-convert', 'xml1', file])
  run('/bin/launchctl', ['bootstrap', domain, file])
}

if (import.meta.main) scheduleActivation()
