// node-pty 1.1.0 ships the Darwin helper with mode 0644.
import { chmodSync } from 'node:fs'

if (process.platform === 'darwin') {
  const helper = new URL(`../prebuilds/darwin-${process.arch}/spawn-helper`, import.meta.resolve('node-pty'))
  chmodSync(helper, 0o755)
}
