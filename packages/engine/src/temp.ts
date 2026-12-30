import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The host, Chromium and Electron create Unix sockets. macOS allows 103 bytes for the path.
export function shortTempRoot() {
  const temp = tmpdir()
  return temp.startsWith('/tmp/') || temp.startsWith('/private/tmp/') ? temp : '/private/tmp'
}

export function trialPrefix() {
  return join(shortTempRoot(), 'clef-trial-')
}
