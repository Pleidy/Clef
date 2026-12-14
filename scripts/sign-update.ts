import { sign } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import root from '../package.json' with { type: 'json' }
import { manifest, verifyPackage } from '../packages/updater/src/sign.ts'

const app = process.argv[2]
const { bytes, version, buildNumber, series } = await manifest(app)
if (version !== root.version || buildNumber !== root.buildNumber || series !== root.series) throw new Error('更新包与根清单版本不一致')
const signature = sign('sha256', bytes, readFileSync(0))
await verifyPackage(app, app, signature)
writeFileSync(app + '.sig', signature)
