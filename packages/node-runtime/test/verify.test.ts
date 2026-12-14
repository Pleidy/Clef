import { expect, it } from 'vitest'
import pin from '../node-runtime-pin.json' with { type: 'json' }
import { archiveName, verify } from '../src/verify.ts'

it('按目标平台选择固定的 Node 发布归档', () => {
  expect(archiveName('darwin-arm64')).toBe(`node-v${pin.version}-darwin-arm64.tar.gz`)
  expect(archiveName('linux-x64')).toBe(`node-v${pin.version}-linux-x64.tar.gz`)
  expect(archiveName('win32-x64')).toBe(`node-v${pin.version}-win-x64.zip`)
})

it('拒绝文件名正确但内容已损坏的归档', () => {
  expect(() => verify(archiveName('darwin-arm64'), Buffer.from('truncated'))).toThrow('SHA-256')
})
