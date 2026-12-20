import { expect, it, vi } from 'vitest'
import { pairingLabel } from '@clef/client-runtime'
import { phoneLabel, savePhoneNote } from '../src/renderer/phone-label'

it('matches the phone pairing label, keeps notes per pairing and falls back to the updated model', () => {
  const notes = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (id: string) => notes.get(id),
    setItem: (id: string, note: string) => notes.set(id, note),
    removeItem: (id: string) => notes.delete(id),
  })
  try {
    const a = 'a-b_cd12more', b = 'bcde34more'
    expect(pairingLabel(a)).toBe('ABCD12')
    expect(phoneLabel(a, 'iPhone')).toBe('iPhone · #ABCD12')
    savePhoneNote(a, '  主力机  ')
    expect(phoneLabel(a, 'iPhone 13 Pro')).toBe('主力机 · #ABCD12')
    expect(phoneLabel(b, 'iPhone')).toBe('iPhone · #BCDE34')
    savePhoneNote(a, ' ')
    expect(phoneLabel(a, 'iPhone 13 Pro')).toBe('iPhone 13 Pro · #ABCD12')
  } finally {
    vi.unstubAllGlobals()
  }
})
