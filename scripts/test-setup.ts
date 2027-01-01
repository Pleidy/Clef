import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'

export default function setup() {
  for (const entry of readdirSync('/tmp', { withFileTypes: true })) {
    const match = /^clef-vt-([1-9]\d*)-[a-zA-Z0-9]{6}$/.exec(entry.name)
    if (!match || !entry.isDirectory()) continue
    try {
      process.kill(Number(match[1]), 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') rmSync('/tmp/' + entry.name, { recursive: true, force: true })
    }
  }

  const root = mkdtempSync(`/tmp/clef-vt-${process.pid}-`)
  const HOME = root + '/h', TMPDIR = root + '/t'
  mkdirSync(HOME)
  mkdirSync(TMPDIR)
  // os.homedir() in worker threads reads the process-wide HOME.
  Object.assign(process.env, { HOME, TMPDIR })
  delete process.env.CLEF_PARENT_ATTEMPT
  delete process.env.CLEF_DATA_DIR
  return () => rmSync(root, { recursive: true, force: true })
}
