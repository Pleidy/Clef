import { execFileSync, spawn } from 'node:child_process'
import { sign } from 'node:crypto'
import { once } from 'node:events'
import {
  copyFileSync, cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { ProcessRegistry } from '@clef/host/ownership'
import { PROTOCOL_VERSION, type ServiceStatus } from '@clef/contracts'
import { watchService } from '../src/client.ts'
import { manifest, resources } from '../src/sign.ts'

export function signingIdentity(dir: string) {
  // Ephemeral signing inputs for this offline test, never imported into macOS.
  const key = join(dir, 'test.pem')
  const cert = join(dir, 'update.pem')
  execFileSync('/usr/bin/openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
    '-subj', '/CN=Clef Test', '-keyout', key, '-out', cert], { stdio: 'pipe' })
  return async (name: string, version: string, fail?: 'trial' | 'writer' | 'protocol') => {
    const app = join(dir, name + '.app')
    const contents = join(app, 'Contents')
    const engine = join(resources(app), 'clefd')
    const bin = join(resources(app), 'node-runtime', 'bin')
    mkdirSync(join(contents, 'MacOS'), { recursive: true })
    mkdirSync(bin, { recursive: true })
    copyFileSync('/bin/echo', join(contents, 'MacOS', 'test'))
    copyFileSync(process.execPath, join(bin, 'node'))
    cpSync(join(import.meta.dirname, '../../engine/dist'), engine, { recursive: true })
    copyFileSync(cert, join(engine, 'update.pem'))
    writeFileSync(join(engine, 'package.json'), JSON.stringify({ type: 'module', version, protocolVersion: fail === 'protocol' ? PROTOCOL_VERSION - 1 : PROTOCOL_VERSION }))
    writeFileSync(join(contents, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>' +
      '<plist version="1.0"><dict><key>CFBundleExecutable</key><string>test</string>' +
      '<key>CFBundlePackageType</key><string>APPL</string>' +
      '<key>CFBundleIdentifier</key><string>com.clef.app</string>' +
      '<key>ClefReleaseSeries</key><string>r2</string><key>CFBundleVersion</key><string>' + (10000 + Number(version.split('.')[2])) + '</string>' +
      '<key>CFBundleShortVersionString</key><string>' + version + '</string></dict></plist>')
    const entry = join(engine, 'index.js')
    const built = readFileSync(entry, 'utf8')
    writeFileSync(entry, built.replace(/var buildNumber = version_default.buildNumber;/,
      'var buildNumber = ' + (10000 + Number(version.split('.')[2])) + ';'))
    if (fail === 'trial') writeFileSync(entry, "if (process.argv[2] === '--trial') process.exit(1)\n")
    if (fail === 'writer') {
      // Fail after promotion and a database change, before opening for business.
      const path = join(engine, 'index.js')
      writeFileSync(path, readFileSync(path, 'utf8').replace(/^#!.*\n/, `
if (process.argv[2] === '--writer') {
  const { DatabaseSync } = await import('node:sqlite')
  const test = new DatabaseSync(process.env.CLEF_DATA_DIR + '/clef.sqlite')
  test.exec('PRAGMA user_version=99')
  const fs = await import('node:fs')
  fs.writeFileSync(process.env.CLEF_DATA_DIR + '/settings.json', '{"modified":true}')
  test.close()
  // Report an invalid candidate and ignore the supervisor's close request.
  process.on('message', () => {})
  process.send({version: 'wrong'})
  await new Promise(() => {})
}
`))
    }
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'pipe' })
    const { bytes } = await manifest(app)
    writeFileSync(app + '.sig', sign('sha256', bytes, readFileSync(key)))
    return app
  }
}

export function provider(dir: string) {
  symlinkSync(process.execPath, join(dir, 'node'))
  // Inspect the synthetic Gemini installation even when the runner has no CLI.
  writeFileSync(join(dir, 'gemini'), `#!/bin/sh
case "$1" in
  --version) echo 1.0.0 ;;
  --help) echo --acp ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 })
  writeFileSync(join(dir, 'codex'), `#!/usr/bin/env node
const { createInterface } = require('node:readline')
const { appendFileSync } = require('node:fs')
if (process.env.GEMINI_API_KEY || process.env.GEMINI_CLI_HOME) throw Error('Gemini environment leaked to Codex')
const emit = frame => console.log(JSON.stringify(frame))
createInterface({ input: process.stdin }).on('line', line => {
  const { method } = JSON.parse(line)
  if (method === 'initialize') emit({ id: method, result: {} })
  if (method === 'thread/start') emit({ id: method, result: { thread: { id: 'native-id' } } })
  if (method === 'turn/start') {
    emit({ method: 'turn/started', params: { threadId: 'native-id', turn: { id: 'active' } } })
    appendFileSync('fixture.pids', process.pid + ' ' + process.ppid + '\\n')
  }
})
`, { mode: 0o700 })
}

export async function launch(dir: string, app: string, registry: ProcessRegistry, TMPDIR = dir) {
  const data = join(dir, 'data')
  const child = spawn(join(resources(app), 'node-runtime/bin/node'), [join(resources(app), 'clefd/index.js')], {
    cwd: dir, detached: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { PATH: dir, HOME: dir, TMPDIR, CLEF_DATA_DIR: data, GEMINI_API_KEY: 'fixture', GEMINI_CLI_HOME: dir },
  })
  registry.registerGroup(child.pid!)
  const exited = once(child, 'exit')
  await Promise.race([once(child.stdout, 'data'), exited.then(() => { throw new Error('engine failed') })])
  let latest: ServiceStatus
  let signal = Promise.withResolvers<void>()
  const client = watchService(data, value => {
    latest = value
    signal.resolve()
    signal = Promise.withResolvers<void>()
  }, () => () => {})
  return {
    update: client.update,
    async wait(phase: ServiceStatus['phase'], attention = 0) {
      while (latest?.phase !== phase || latest.attention.length < attention) await signal.promise
      return latest
    },
    async close() {
      client.close()
      child.kill('SIGTERM')
      const [code] = await exited
      if (code !== 0) throw new Error('unexpected exit')
    },
  }
}
