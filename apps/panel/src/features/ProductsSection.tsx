import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Upload } from 'lucide-react'
import { useState } from 'react'
import { Button, Tile } from '@wefaber/ui'
import { Empty, Failure, Loading, Mono, Status } from '@/components/ui.tsx'
import { gql } from '@/lib/api.ts'
import { count } from '@/lib/format.ts'
import { HEALTH_QUERY, PRODUCTS_QUERY } from './queries.ts'
import type { HealthData } from '@/lib/api/health.ts'
import type { Product } from '@/lib/api/catalog.ts'
import { ICON, ICON_SM } from '@/lib/icons.ts'
import { useNotice } from '@/lib/useNotice.ts'
import { SpecDock } from './ProductSpecDock.tsx'
import { PublishDialog } from './PublishDialog.tsx'

function ProductRow({
  product: p,
  ok,
  onOpen,
}: {
  product: Product
  ok: boolean | null
  onOpen: () => void
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full min-w-0 items-center gap-3 rounded-card bg-surface-2 p-3 text-left transition-colors duration-(--dur-fast) hover:bg-surface-3"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-body-lg font-semibold">{p.product}</span>
            <Mono className="rounded-control bg-text/8 px-1.5 py-0.5">
              v{p.version}
            </Mono>
            <span className="text-meta text-muted">major {p.major}</span>
          </span>
          <span className="truncate text-meta text-muted" title={p.url}>
            {p.url}
          </span>
          <span className="flex flex-wrap items-center gap-2">
            <span className="tabular text-meta">
              {count(p.ops)} operaciones
            </span>
            {ok === null ? (
              <Status tone="unknown">Sin revisar</Status>
            ) : (
              <Status tone={ok ? 'ok' : 'bad'}>
                {ok ? 'Responde' : 'No responde'}
              </Status>
            )}
          </span>
        </div>
        <ChevronRight size={ICON} className="shrink-0 text-muted" aria-hidden />
      </button>
    </li>
  )
}

function ProductsBody({
  pending,
  isError,
  error,
  onRetry,
  products,
  health,
  onOpen,
}: {
  pending: boolean
  isError: boolean
  error: unknown
  onRetry: () => void
  products: Product[]
  health: HealthData['health']['products'] | undefined
  onOpen: (product: string) => void
}) {
  if (pending) return <Loading label="el catálogo" />
  if (isError)
    return <Failure what="cargar el catálogo" error={error} retry={onRetry} />
  if (products.length === 0)
    return (
      <Empty>
        El catálogo está vacío. Tocá Publicar versión y subí el spec.json de un
        producto con su URL; desde ese momento los agentes ven sus operaciones
        en search.
      </Empty>
    )
  return (
    <ul className="grid gap-2 md:grid-cols-2 2xl:grid-cols-3">
      {products.map((p) => {
        const h = health?.find((item) => item.product === p.product)
        const ok = h ? h.health.ok && h.ready.ok : null
        return (
          <ProductRow
            key={p.product}
            product={p}
            ok={ok}
            onOpen={() => onOpen(p.product)}
          />
        )
      })}
    </ul>
  )
}

export function ProductsSection() {
  const [open, setOpen] = useState<string | null>(null)
  const [publishing, setPublishing] = useState(false)
  const [notice, setNotice] = useNotice()
  const q = useQuery({
    queryKey: ['products'],
    queryFn: () => gql<{ products: Product[] }>(PRODUCTS_QUERY),
  })
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => gql<HealthData>(HEALTH_QUERY),
    refetchInterval: 30_000,
  })

  return (
    <>
      <Tile
        title="Catálogo"
        actions={
          <Button variant="primary" onClick={() => setPublishing(true)}>
            <Upload size={ICON_SM} aria-hidden />
            Publicar versión
          </Button>
        }
      >
        <p
          aria-live="polite"
          className={notice ? 'mb-3 text-body text-success' : 'sr-only'}
        >
          {notice}
        </p>
        <ProductsBody
          pending={q.isPending}
          isError={q.isError}
          error={q.error}
          onRetry={() => void q.refetch()}
          products={q.data?.products ?? []}
          health={health.data?.health.products}
          onOpen={setOpen}
        />
      </Tile>
      <SpecDock product={open} onClose={() => setOpen(null)} />
      <PublishDialog
        open={publishing}
        products={q.data?.products ?? []}
        onClose={() => setPublishing(false)}
        onDone={(text) => {
          setPublishing(false)
          setNotice(text)
        }}
      />
    </>
  )
}
