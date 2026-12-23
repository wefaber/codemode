import { Tile } from '@wefaber/ui'
import { Stat } from '@/components/ui.tsx'
import { count, ms, percent } from '@/lib/format.ts'
import type { RunStats, RunsData } from '@/lib/api/runs.ts'

const WINDOWS = [
  { hours: 1, label: 'Última hora' },
  { hours: 24, label: 'Últimas 24 h' },
  { hours: 24 * 7, label: 'Últimos 7 días' },
]

export function RunsStats({
  stats,
  hours,
}: {
  stats: RunStats
  hours: number
}) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat
        label="Runs"
        value={count(stats.runs)}
        hint={WINDOWS.find((w) => w.hours === hours)?.label}
      />
      <Stat
        label="Con error"
        value={percent(stats.errorRate)}
        hint={`${count(stats.errors)} de ${count(stats.runs)}`}
      />
      <Stat
        label="Latencia p50"
        value={ms(stats.p50)}
        hint="La mitad de los runs tarda menos"
      />
      <Stat
        label="Latencia p95"
        value={ms(stats.p95)}
        hint="El 95 % tarda menos"
      />
    </div>
  )
}

export function RunsProducts({
  products,
}: {
  products: RunsData['runs']['products']
}) {
  return (
    <Tile title="Por producto">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] text-left text-body">
          <thead className="text-meta text-muted">
            <tr>
              <th className="py-1.5 pr-4 font-medium">Producto</th>
              <th className="py-1.5 pr-4 text-right font-medium">Runs</th>
              <th className="py-1.5 pr-4 text-right font-medium">Con error</th>
              <th className="py-1.5 pr-4 text-right font-medium">p50</th>
              <th className="py-1.5 text-right font-medium">p95</th>
            </tr>
          </thead>
          <tbody className="tabular divide-y divide-border">
            {products.map((p) => (
              <tr key={p.product}>
                <td className="py-2 pr-4">{p.product}</td>
                <td className="py-2 pr-4 text-right">{count(p.runs)}</td>
                <td className="py-2 pr-4 text-right">{percent(p.errorRate)}</td>
                <td className="py-2 pr-4 text-right">{ms(p.p50)}</td>
                <td className="py-2 text-right">{ms(p.p95)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Tile>
  )
}
