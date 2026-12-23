import { expect, it } from 'vitest'
import { terminalLabels } from '../src/renderer/terminal-tabs'

const tab = { id: 'one', shell: 'bash', cwd: '/Users/dev/Clef', pid: 1, cols: 80, rows: 24 }

it('shows the program title until it is cleared or the process exits', () => {
  expect(terminalLabels([tab], { one: 'vim' })[0].name).toBe('vim')
  expect(terminalLabels([tab], { one: '' })[0].name).toBe('bash')
  const exited = { ...tab, exit: { code: 0, signal: null } }
  expect(terminalLabels([exited], { one: 'vim' })[0].name).toBe('bash')
})

it('removes control characters and keeps title text literal', () => {
  expect(terminalLabels([tab], { one: '\x07<日志>\n\x7f\x9b' })[0].name).toBe('<日志>')
  expect(terminalLabels([tab], { one: '\r\t' })[0].name).toBe('bash')
})

it('numbers only matching visible names and directories in tab order', () => {
  const tabs = [tab, { ...tab, id: 'two', cwd: '/Users/dev' }, { ...tab, id: 'three' },
    { ...tab, id: 'four', cwd: '/work/Clef' }]
  const labels = terminalLabels(tabs, { three: 'vim', four: 'bash' })
  expect(labels.map(label => label.directory)).toEqual(['Clef', '~', 'Clef', 'Clef'])
  expect(labels.map(label => label.number)).toEqual([1, undefined, undefined, 2])
})
