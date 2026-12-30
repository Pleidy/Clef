import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import manifest from '../package.json' with { type: 'json' }
import { domain, loaded, resources, run, locations, release, verify } from './install.mjs'

// RunAtLoad alone runs once. Only the long-lived engine has a KeepAlive policy.
export function activationJob(entry, data = locations().data) {
  const directory = join(data, 'updates', manifest.series + '-' + manifest.buildNumber)
  const res = resources(join(directory, 'Clef.app'))
  const log = join(directory, 'activation.log')
  return {
    Label: 'com.clef.activate.' + manifest.series + '.' + manifest.buildNumber,
    ProgramArguments: [join(res, 'node-runtime/bin/node'), entry ?? join(res, 'clefd/install.mjs'), '--activation-job', 'com.clef.activate.' + manifest.series + '.' + manifest.buildNumber],
    RunAtLoad: true, StandardOutPath: log, StandardErrorPath: log,
  }
}

export function scheduleActivation(entry, system = { run, loaded, verify, renameSync, locations }) {
  const { source, data, applications } = system.locations(resolve(process.env.CLEF_RELEASE_DIR || '/private/tmp/clef-release', 'Clef.app'))
  const job = activationJob(entry, data)
  if (system.loaded(job.Label)) return
  const directory = dirname(job.StandardOutPath)
  const staged = join(directory, 'Clef.app')
  const candidate = existsSync(source) ? source : staged
  if (realpathSync(candidate) === join(applications, 'Clef.app')) throw Error('不能移动已安装的应用')
  system.verify(candidate)
  const { series, build } = release(candidate)
  if (series !== manifest.series || build !== manifest.buildNumber) throw Error('安装包构建号不匹配')
  if (candidate !== staged) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    rmSync(staged, { recursive: true, force: true })
    try {
      system.renameSync(source, staged)
    } catch (error) {
      if (error.code !== 'EXDEV') throw error
      system.run('/usr/bin/ditto', [source, staged])
      system.verify(staged)
      rmSync(source, { recursive: true })
    }
    if (!readdirSync(dirname(source)).length) rmdirSync(dirname(source))
  }
  const file = join(directory, job.Label + '.plist')
  writeFileSync(file, JSON.stringify(job))
  system.run('/usr/bin/plutil', ['-convert', 'xml1', file])
  system.run('/bin/launchctl', ['bootstrap', domain, file])
}

if (import.meta.main) scheduleActivation()
