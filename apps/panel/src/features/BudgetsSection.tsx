import { useQuery } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { Tile } from '@wefaber/ui'
import {
  Bar,
  Empty,
  Failure,
  Loading,
  Mono,
  Stat,
  Status,
} from '@/components/ui.tsx'
import { gql } from '@/lib/api.ts'
import { bytes, count, hourMinute, relative, usage } from '@/lib/format.ts'
import { useNow } from '@/lib/useNow.ts'
import { BUDGETS_QUERY, type BudgetsData } from './queries.ts'

export function BudgetsSection() {
  const now = useNow()
  const q = useQuery({
    queryKey: ['budgets'],
    queryFn: () => gql<BudgetsData>(BUDGETS_QUERY),
    refetchInterval: 15_000,
  })
  if (q.isPending)
    return (
      <Tile title="Presupuestos">
        <Loading label="los presupuestos" rows={4} />
      </Tile>
    )
  if (q.isError)
    return (
      <Tile title="Presupuestos">
        <Failure
          what="cargar los presupuestos"
          error={q.error}
          retry={() => void q.refetch()}
        />
      </Tile>
    )
  const { limits, resetsAt, tokens } = q.data.budgets

  return (
    <div className="flex flex-col gap-(--gutter)">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat
          label="Llamadas a productos"
          value={`${count(limits.callsPerMinute)} / min`}
          hint="Por token, ventana de un minuto calendario"
        />
        <Stat
          label="Bytes de resultado"
          value={`${bytes(limits.bytesPerDay)} / día`}
          hint={`Se reinicia a las ${hourMinute(resetsAt)} (00:00 UTC), ${relative(resetsAt, now)}`}
        />
        <Stat
          label="Runs"
          value={`${count(limits.runsPerMinute)} / min`}
          hint="En memoria de cada slot; no se ve el consumo"
        />
      </div>
      <Tile title="Consumo por token">
        {tokens.length === 0 ? (
          <Empty>
            No hay tokens activos. Cuando un agente use el gateway, acá se ve
            cuánto le queda del minuto y del día.
          </Empty>
        ) : (
          <ul className="flex flex-col gap-2">
            {tokens.map((t) => {
              const calls = usage(t.callsThisMinute, limits.callsPerMinute)
              const day = usage(t.bytesToday, limits.bytesPerDay)
              const worst =
                calls.tone === 'full' || day.tone === 'full'
                  ? 'full'
                  : calls.tone === 'high' || day.tone === 'high'
                    ? 'high'
                    : 'ok'
              return (
                <li
                  key={t.hash}
                  className="grid grid-cols-1 gap-x-6 gap-y-3 rounded-card bg-surface-2 p-3 md:grid-cols-[minmax(10rem,1fr)_minmax(0,2fr)_minmax(0,2fr)_auto] md:items-center"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-body-lg font-semibold">
                      {t.label}
                    </span>
                    <Mono className="text-muted">{t.hash}</Mono>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex justify-between gap-2 text-meta">
                      <span className="text-muted">Llamadas este minuto</span>
                      <span className="tabular">
                        {count(t.callsThisMinute)} de{' '}
                        {count(limits.callsPerMinute)}
                      </span>
                    </div>
                    <Bar
                      share={calls.share}
                      label={`Llamadas de ${t.label} este minuto`}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex justify-between gap-2 text-meta">
                      <span className="text-muted">Bytes hoy</span>
                      <span className="tabular">
                        quedan {bytes(t.bytesLeft)}
                      </span>
                    </div>
                    <Bar share={day.share} label={`Bytes de ${t.label} hoy`} />
                    <span className="tabular text-meta text-muted">
                      {bytes(t.bytesToday)} de {bytes(limits.bytesPerDay)}
                    </span>
                  </div>
                  <div className="flex md:justify-end">
                    {t.expired ? (
                      <Status tone="warn">Vencido</Status>
                    ) : worst === 'full' ? (
                      <Status tone="bad">Sin presupuesto</Status>
                    ) : worst === 'high' ? (
                      <Status tone="warn">Cerca del límite</Status>
                    ) : (
                      <Status tone="ok">Con margen</Status>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <p className="mt-3 flex items-start gap-1.5 text-meta text-muted">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
          Los límites son los mismos para todos los tokens y se cambian en el
          env del gateway (WCM_CALLS_PER_MINUTE, WCM_MAX_BYTES_PER_DAY,
          WCM_RUNS_PER_MINUTE). Pasado el límite, el agente recibe RATE_LIMITED.
        </p>
      </Tile>
    </div>
  )
}
