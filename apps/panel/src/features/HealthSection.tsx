import { useQuery } from '@tanstack/react-query'
import { RotateCw } from 'lucide-react'
import { Button, Tile } from '@wefaber/ui'
import {
  Empty,
  Failure,
  Loading,
  Mono,
  Stat,
  Status,
  type Tone,
} from '@/components/ui.tsx'
import { gql } from '@/lib/api.ts'
import { duration, ms, relative } from '@/lib/format.ts'
import { useNow } from '@/lib/useNow.ts'
import { HEALTH_QUERY } from './queries.ts'
import type { HealthData, Probe } from '@/lib/api/health.ts'
import { ICON_SM } from '@/lib/icons.ts'

const probeTone = (p: Probe): Tone =>
  p.ok ? (p.ms > 1500 ? 'warn' : 'ok') : 'bad'

function ProbeBadge({ name, probe }: { name: string; probe: Probe }) {
  const text = probe.ok ? ms(probe.ms) : (probe.error ?? `HTTP ${probe.status}`)
  return (
    <Status
      tone={probeTone(probe)}
      title={`${name}: ${probe.ok ? 'responde ok' : 'falla'} en ${ms(probe.ms)}`}
    >
      <span className="font-mono">{name}</span>
      <span className="tabular">{text}</span>
    </Status>
  )
}

function RecheckButton({
  busy,
  onRetry,
}: {
  busy: boolean
  onRetry: () => void
}) {
  return (
    <Button onClick={onRetry} disabled={busy}>
      <RotateCw size={ICON_SM} aria-hidden />
      {busy ? 'Revisando…' : 'Revisar de nuevo'}
    </Button>
  )
}

function GatewayTile({
  gateway,
  products,
  down,
  checkedAt,
  now,
  busy,
  onRetry,
}: {
  gateway: HealthData['health']['gateway']
  products: HealthData['health']['products']
  down: HealthData['health']['products']
  checkedAt: number
  now: number
  busy: boolean
  onRetry: () => void
}) {
  return (
    <Tile
      title="Gateway"
      actions={
        <div className="flex items-center gap-2">
          <span className="hidden text-meta text-muted sm:inline">
            Revisado {relative(checkedAt, now)}
          </span>
          <RecheckButton busy={busy} onRetry={onRetry} />
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat
          label="Estado"
          value={
            <Status tone={gateway.ok ? 'ok' : 'bad'}>
              {gateway.ok ? 'Responde' : 'Con problemas'}
            </Status>
          }
        />
        <Stat
          label="Versión"
          value={<Mono className="text-h3">{gateway.version}</Mono>}
        />
        <Stat label="Activo hace" value={duration(gateway.uptimeMs)} />
        <Stat
          label="Base de datos"
          value={
            <Status tone={gateway.db ? 'ok' : 'bad'}>
              {gateway.db ? 'Responde' : 'Sin acceso'}
            </Status>
          }
          hint="SQLite, un solo escritor: el gateway"
        />
        <Stat
          label="Productos sanos"
          value={`${products.length - down.length} de ${products.length}`}
          hint={
            down.length
              ? `Revisá: ${down.map((p) => p.product).join(', ')}`
              : 'Todos responden'
          }
        />
      </div>
    </Tile>
  )
}

function ProductRow({
  product,
}: {
  product: HealthData['health']['products'][number]
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-1 basis-60 flex-col">
        <span className="flex items-center gap-2">
          <span className="text-body-lg font-semibold">{product.product}</span>
          <Mono className="text-muted">v{product.version}</Mono>
        </span>
        <span className="truncate text-meta text-muted" title={product.url}>
          {product.url}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <ProbeBadge name="/health" probe={product.health} />
        <ProbeBadge name="/ready" probe={product.ready} />
      </div>
    </li>
  )
}

function ProductsTile({
  products,
}: {
  products: HealthData['health']['products']
}) {
  return (
    <Tile title="Productos">
      {products.length === 0 ? (
        <Empty>
          No hay productos en el catálogo. Publicá el primero desde Productos
          con su spec.json; acá vas a ver su /health y su /ready.
        </Empty>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {products.map((product) => (
            <ProductRow key={product.product} product={product} />
          ))}
        </ul>
      )}
      <p className="mt-3 text-meta text-muted">
        El gateway consulta /health y /ready de cada producto en el momento, con
        5 s de límite. Se actualiza solo cada 30 s.
      </p>
    </Tile>
  )
}

export function HealthSection() {
  const now = useNow()
  const q = useQuery({
    queryKey: ['health'],
    queryFn: () => gql<HealthData>(HEALTH_QUERY),
    refetchInterval: 30_000,
  })

  if (q.isPending)
    return (
      <Tile title="Salud">
        <Loading label="la salud del gateway" rows={4} />
      </Tile>
    )
  if (q.isError)
    return (
      <Tile title="Salud">
        <Failure
          what="revisar la salud"
          error={q.error}
          retry={() => void q.refetch()}
        />
      </Tile>
    )

  const { gateway, products, checkedAt } = q.data.health
  const down = products.filter((p) => !p.health.ok || !p.ready.ok)

  return (
    <div className="flex flex-col gap-(--gutter)">
      <GatewayTile
        gateway={gateway}
        products={products}
        down={down}
        checkedAt={checkedAt}
        now={now}
        busy={q.isFetching}
        onRetry={() => void q.refetch()}
      />
      <ProductsTile products={products} />
    </div>
  )
}
