import { ArrowUpRight, GitBranch, StatusDot } from '@clef/desktop-ui'
import type { SessionRow } from '../ports'
import { t } from './language'
import { status } from './model'
import { type RunNode, stateName } from './master-run'
import { dot } from './tree'

export function Dependencies({ nodes, selected, select, open }: {
  nodes: RunNode[]; selected: SessionRow; select(row: SessionRow): void; open(row: SessionRow): void
}) {
  const columns = Map.groupBy(nodes, node => node.level)
  const height = Math.max(384, ...Array.from(columns, ([level, list]) => 54 + list.length * (level ? 138 : 110)))
  const width = 300 + (columns.size - 1) * 418
  const positions = new Map<SessionRow, { x: number; y: number }>()
  for (const [level, list] of columns) {
    list.forEach(({ row }, index) => positions.set(row, {
      x: 32 + level * 418, y: height / 2 + 15 + (index - (list.length - 1) / 2) * (level ? 138 : 110)
    }))
  }
  return <div className="master-graph">
    <div style={{ width, height: height - 2 }}>
      {Array.from(columns.keys(), level => <small key={level} style={{ left: 32 + level * 418 }}>
        {level ? t('依赖完成后执行', 'Runs after prerequisites') : t('并行执行', 'Parallel sessions')}
      </small>)}
      <svg width={width} height={height - 2} fill="none" stroke="currentColor" aria-hidden>
        {nodes.flatMap(({ row, before }) => before.map((parent, index) => {
          const from = positions.get(parent)!
          const to = positions.get(row)!
          const start = from.x + 236
          const end = to.x - 3
          const y = to.y + (index - (before.length - 1) / 2) * Math.min(24, 80 / before.length)
          const mid = (start + end) / 2
          const bend = Math.sign(y - from.y) * Math.min(18, Math.abs(y - from.y) / 2)
          const r = Math.abs(bend)
          return <g key={JSON.stringify([parent.session, row.session])} className={dot(parent)}>
            <path strokeDasharray={parent.state === 'completed' ? undefined : '5 5'}
              d={`M${start} ${from.y}H${mid - r}q${r} 0 ${r} ${bend}V${y - bend}q0 ${bend} ${r} ${bend}H${end}`}/>
            <circle cx={start} cy={from.y} r="3" fill="var(--clef-surface)"/>
            <path d={`M${end - 6} ${y - 5}l6 5-6 5`}/>
          </g>
        }))}
      </svg>
      {nodes.map(({ row, before, done }) => {
        const { x, y } = positions.get(row)!
        const count = done + '/' + before.length
        return <div key={row.session} className="master-node" data-selected={selected === row} style={{ left: x, top: y }}>
          <button aria-pressed={selected === row} onClick={() => select(row)}>
            <b className="m-line"><StatusDot state={dot(row)}/><span className="clip">{row.title}</span></b>
            <small className="m-line"><span className="clip stretch">{row.provider}</span>
              <span className={dot(row)}>{stateName(status(row.state))}</span></small>
            {!!before.length && <small className="m-line"><GitBranch size={13}/>
              {t('前置子会话完成 ' + count, count + ' prerequisites done')}</small>}
          </button>
          <button aria-label={t('打开 ', 'Open ') + row.title} onClick={() => open(row)}><ArrowUpRight size={14}/></button>
        </div>
      })}
    </div>
  </div>
}
