import { pairingLabel } from '@clef/client-runtime'

// Notes belong to this Mac and this specific pairing, even if two phones
// report the same name. Never change the name sent by the paired device.
const key = (id: string) => 'clef:phone-note:' + id

export function phoneNote(id: string) {
  return localStorage.getItem(key(id)) ?? ''
}

export function savePhoneNote(id: string, value: string) {
  const note = value.trim()
  if (note) localStorage.setItem(key(id), note)
  else localStorage.removeItem(key(id))
}

export function phoneLabel(id: string, name: string) {
  return (phoneNote(id) || name) + ' · #' + pairingLabel(id)
}
