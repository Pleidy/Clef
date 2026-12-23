import { createContext, useContext } from 'react'
import { Columns2 } from '@clef/desktop-ui'
import type { SessionRow } from '../ports'
import { t } from './language'

export const Alongside = createContext<((row: SessionRow) => void) | undefined>(undefined)

export function OpenBeside({ row }: { row: SessionRow }) {
  const open = useContext(Alongside)
  const label = t('并排打开', 'Open side by side')
  return open && <button className="open-beside" title={label} aria-label={label + ' · ' + row.title}
    onClick={() => open(row)}><Columns2 size={15}/></button>
}
