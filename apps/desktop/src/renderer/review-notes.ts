import { patchRows } from '@clef/desktop-ui'
import { t } from './language'

export type Note = {
  turn: string; path: string; number: number; side: 'before' | 'after'; code: string; text: string
}
const prefix = 'desktop-ui.review.'
export const reviewNotes = new Map<string, Note[]>(typeof localStorage === 'undefined' ? [] :
  Object.keys(localStorage).filter(key => key.startsWith(prefix)).map(key => [key.slice(prefix.length), JSON.parse(localStorage[key])]))

export function saveNotes(session: string, notes: Note[]) {
  if (notes.length) {
    reviewNotes.set(session, notes)
    localStorage.setItem(prefix + session, JSON.stringify(notes))
  } else {
    reviewNotes.delete(session)
    localStorage.removeItem(prefix + session)
  }
}

export function staleNotes(notes: Note[], turn: string, files: { path: string }[], patches: string[]) {
  const lines = new Map<string, ReturnType<typeof patchRows>['rows']>()
  return notes.filter(note => {
    if (turn !== note.turn) return true
    if (!lines.has(note.path)) {
      const patch = patches[files.findIndex(f => f.path === note.path)]
      lines.set(note.path, patch ? patchRows(patch, false).rows : [])
    }
    return !lines.get(note.path)!.some(row => {
      if ('note' in row) return false
      const edit = note.side === 'before' ? row.left : row.right
      return edit?.[note.side] === note.number && edit.text === note.code
    })
  })
}

export function reviewPrompt(notes: Note[], stale: Note[]) {
  return notes.map((note, i) => {
    const side = note.side === 'before' ? t('修改前', 'Before') : t('修改后', 'After')
    const warning = stale.includes(note) ? t(' · 原行已变动', ' · Original line changed') : ''
    return (i+1) + '. ' + note.path + ':' + note.number + ' · ' + side + warning + '\n> ' + note.code + '\n' + note.text
  }).join('\n\n')
}
