import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Scissors } from 'lucide-react'
import { useState } from 'react'
import { Tile } from '@wefaber/ui'
import {
  Empty,
  Failure,
  Loading,
  Mono,
  Select,
  Stat,
  Status,
} from '@/components/ui.tsx'
import { gql } from '@/lib/api.ts'
import { bytes, count, ms, percent, time, dateTime } from '@/lib/format.ts'
import {
  PRODUCTS_QUERY,
  RUNS_QUERY,
  TOKENS_QUERY,
  type Product,
  type RunsData,
  type Token,
} from './queries.ts'

const WINDOWS = [
  { hours: 1, label: 'Última hora' },
  { hours: 24, label: 'Últimas 24 h' },
  { hours: 24 * 7, label: 'Últimos 7 días' },
]

export function RunsSection() {
  const [product, setProduct] = useState('')
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [hours, setHours] = useState(24)
  const products = useQuery({
    queryKey: ['products'],
    queryFn: () => gql<{ products: Product[] }>(PRODUCTS_QUERY),
  })
  const tokens = useQuery({
    queryKey: ['tokens'],
    queryFn: () => gql<{ tokens: Token[] }>(TOKENS_QUERY),
  })
  const q = useQuery({
    queryKey: ['runs', product, token, error, hours],
    queryFn: () =>
      gql<RunsData>(RUNS_QUERY, {
        product: product || null,
        token: token || null,
        error: error || null,
        hours,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  })
  const data = q.data?.runs

  return (
    <div className="flex flex-col gap-(--gutter)">
      <div className="sticky top-[6.25rem] z-20 -mx-1 rounded-panel border border-border bg-surface px-3 py-3 shadow-float">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-[repeat(4,minmax(0,14rem))_1fr] md:items-end">
          <Select
            label="Producto"
            value={product}
            onChange={(e) => setProduct(e.target.value)}
          >
            <option value="">Todos</option>
            {products.data?.products.map((p) => (
              <option key={p.product} value={p.product}>
                {p.product}
              </option>
            ))}
          </Select>
          <Select
            label="Token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          >
            <option value="">Todos</option>
            {tokens.data?.tokens.map((t) => (
              <option key={t.hash} value={t.hash}>
                {t.label} · {t.hash.slice(0, 6)}
              </option>
            ))}
          </Select>
          <Select
            label="Errores"
            value={error}
            onChange={(e) => setError(e.target.value)}
          >
            <option value="">Con y sin error</option>
            <option value="any">Sólo con error</option>
            <option value="none">Sólo sin error</option>
            {data?.errorCodes.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <Select
            label="Ventana"
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
          >
            {WINDOWS.map((w) => (
              <option key={w.hours} value={w.hours}>
                {w.label}
              </option>
            ))}
          </Select>
          <p
            aria-live="polite"
            className="col-span-2 text-body text-muted md:col-span-1 md:text-right"
          >
            {data
              ? `${count(data.stats.runs)} runs${data.stats.runs > data.runs.length ? `, se muestran los últimos ${data.runs.length}` : ''}`
              : ' '}
            {q.isFetching && data ? ' · actualizando' : ''}
          </p>
        </div>
      </div>

      {q.isPending ? (
        <Tile>
          <Loading label="los runs" rows={5} />
        </Tile>
      ) : q.isError ? (
        <Tile>
          <Failure
            what="cargar los runs"
            error={q.error}
            retry={() => void q.refetch()}
          />
        </Tile>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat
              label="Runs"
              value={count(data!.stats.runs)}
              hint={WINDOWS.find((w) => w.hours === hours)?.label}
            />
            <Stat
              label="Con error"
              value={percent(data!.stats.errorRate)}
              hint={`${count(data!.stats.errors)} de ${count(data!.stats.runs)}`}
            />
            <Stat
              label="Latencia p50"
              value={ms(data!.stats.p50)}
              hint="La mitad de los runs tarda menos"
            />
            <Stat
              label="Latencia p95"
              value={ms(data!.stats.p95)}
              hint="El 95 % tarda menos"
            />
          </div>

          {data!.products.length > 1 && (
            <Tile title="Por producto">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[32rem] text-left text-body">
                  <thead className="text-meta text-muted">
                    <tr>
                      <th className="py-1.5 pr-4 font-medium">Producto</th>
                      <th className="py-1.5 pr-4 text-right font-medium">
                        Runs
                      </th>
                      <th className="py-1.5 pr-4 text-right font-medium">
                        Con error
                      </th>
                      <th className="py-1.5 pr-4 text-right font-medium">
                        p50
                      </th>
                      <th className="py-1.5 text-right font-medium">p95</th>
                    </tr>
                  </thead>
                  <tbody className="tabular divide-y divide-border">
                    {data!.products.map((p) => (
                      <tr key={p.product}>
                        <td className="py-2 pr-4">{p.product}</td>
                        <td className="py-2 pr-4 text-right">
                          {count(p.runs)}
                        </td>
                        <td className="py-2 pr-4 text-right">
                          {percent(p.errorRate)}
                        </td>
                        <td className="py-2 pr-4 text-right">{ms(p.p50)}</td>
                        <td className="py-2 text-right">{ms(p.p95)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Tile>
          )}

          <Tile title="Últimos runs">
            {data!.runs.length === 0 ? (
              <Empty>
                {product || token || error
                  ? 'Ningún run coincide con estos filtros. Probá con una ventana más larga o sacá un filtro.'
                  : 'No hubo runs en esta ventana. Cuando un agente use search o execute, aparece acá con su duración y sus bytes.'}
              </Empty>
            ) : (
              <div className="-mx-1 overflow-x-auto px-1">
                <table className="w-full min-w-[60rem] text-left text-body">
                  <thead className="text-meta text-muted">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Hora</th>
                      <th className="py-1.5 pr-3 font-medium">Producto</th>
                      <th className="py-1.5 pr-3 font-medium">Token</th>
                      <th className="py-1.5 pr-3 font-medium">Operación</th>
                      <th className="py-1.5 pr-3 text-right font-medium">
                        Duración
                      </th>
                      <th className="py-1.5 pr-3 text-right font-medium">
                        Bytes
                      </th>
                      <th className="py-1.5 font-medium">Resultado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data!.runs.map((r) => (
                      <tr key={r.runId} className="align-top">
                        <td
                          className="tabular py-2 pr-3 whitespace-nowrap"
                          title={dateTime(r.createdAt)}
                        >
                          {hours > 24
                            ? dateTime(r.createdAt)
                            : time(r.createdAt)}
                        </td>
                        <td className="py-2 pr-3">
                          {r.products.length ? (
                            r.products.join(', ')
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <div className="flex flex-col">
                            <span className="max-w-40 truncate">
                              {r.token.label ?? 'Desconocido'}
                            </span>
                            <Mono className="text-muted">{r.token.hash}</Mono>
                          </div>
                        </td>
                        <td className="py-2 pr-3">
                          <div className="flex flex-col gap-0.5">
                            <Mono>
                              {r.kind === 'search'
                                ? 'search'
                                : (r.ops[0] ?? 'execute')}
                            </Mono>
                            {r.ops.length > 1 && (
                              <span
                                className="text-meta text-muted"
                                title={r.ops.join('\n')}
                              >
                                y {r.ops.length - 1} llamada
                                {r.ops.length > 2 ? 's' : ''} más
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="tabular py-2 pr-3 text-right whitespace-nowrap">
                          {ms(r.ms)}
                        </td>
                        <td className="tabular py-2 pr-3 text-right whitespace-nowrap">
                          {bytes(r.resultBytes)}
                        </td>
                        <td className="py-2">
                          <div className="flex flex-wrap gap-1">
                            {r.errorCode ? (
                              <Status tone="bad">
                                <span className="font-mono">{r.errorCode}</span>
                              </Status>
                            ) : (
                              <Status tone="ok">Ok</Status>
                            )}
                            {r.truncated && (
                              <span
                                className="inline-flex h-6 items-center gap-1 rounded-full bg-warning/10 px-2 text-meta text-warning"
                                title="El resultado pasó el límite y se recortó"
                              >
                                <Scissors size={12} aria-hidden />
                                Truncado
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Tile>
        </>
      )}
    </div>
  )
}
