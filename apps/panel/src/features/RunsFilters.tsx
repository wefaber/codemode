import { Select } from '@/components/form.tsx'
import { count } from '@/lib/format.ts'
import type { Product } from '@/lib/api/catalog.ts'
import type { RunsData } from '@/lib/api/runs.ts'
import type { Token } from '@/lib/api/tokens.ts'

const WINDOWS = [
  { hours: 1, label: 'Última hora' },
  { hours: 24, label: 'Últimas 24 h' },
  { hours: 24 * 7, label: 'Últimos 7 días' },
]

type Filters = { product: string; token: string; error: string; hours: number }

type FilterChange = {
  product: (value: string) => void
  token: (value: string) => void
  error: (value: string) => void
  hours: (value: number) => void
}

function RunsCounter({
  data,
  fetching,
}: {
  data: RunsData['runs'] | undefined
  fetching: boolean
}) {
  return (
    <p
      aria-live="polite"
      className="col-span-2 text-body text-muted md:col-span-1 md:text-right"
    >
      {data
        ? `${count(data.stats.runs)} runs${data.stats.runs > data.runs.length ? `, se muestran los últimos ${data.runs.length}` : ''}`
        : ' '}
      {fetching && data ? ' · actualizando' : ''}
    </p>
  )
}

export function RunsFilters({
  filters,
  onChange,
  products,
  tokens,
  errorCodes,
  data,
  fetching,
}: {
  filters: Filters
  onChange: FilterChange
  products: Product[] | undefined
  tokens: Token[] | undefined
  errorCodes: string[] | undefined
  data: RunsData['runs'] | undefined
  fetching: boolean
}) {
  return (
    <div className="sticky top-[6.25rem] z-20 -mx-1 rounded-panel border border-border bg-surface px-3 py-3 shadow-float">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-[repeat(4,minmax(0,14rem))_1fr] md:items-end">
        <Select
          label="Producto"
          value={filters.product}
          onChange={(e) => onChange.product(e.target.value)}
        >
          <option value="">Todos</option>
          {products?.map((p) => (
            <option key={p.product} value={p.product}>
              {p.product}
            </option>
          ))}
        </Select>
        <Select
          label="Token"
          value={filters.token}
          onChange={(e) => onChange.token(e.target.value)}
        >
          <option value="">Todos</option>
          {tokens?.map((t) => (
            <option key={t.hash} value={t.hash}>
              {t.label} · {t.hash.slice(0, 6)}
            </option>
          ))}
        </Select>
        <Select
          label="Errores"
          value={filters.error}
          onChange={(e) => onChange.error(e.target.value)}
        >
          <option value="">Con y sin error</option>
          <option value="any">Sólo con error</option>
          <option value="none">Sólo sin error</option>
          {errorCodes?.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <Select
          label="Ventana"
          value={filters.hours}
          onChange={(e) => onChange.hours(Number(e.target.value))}
        >
          {WINDOWS.map((w) => (
            <option key={w.hours} value={w.hours}>
              {w.label}
            </option>
          ))}
        </Select>
        <RunsCounter data={data} fetching={fetching} />
      </div>
    </div>
  )
}
