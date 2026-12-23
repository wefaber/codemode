import { useQuery } from '@tanstack/react-query'
import { Search, X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { Dock, Field, IconButton } from '@wefaber/ui'
import { Empty, Failure, Loading, Mono } from '@/components/ui.tsx'
import { gql } from '@/lib/api.ts'
import { ICON_SM } from '@/lib/icons.ts'
import type { Op } from '@/lib/api/catalog.ts'

function SpecOpList({
  pending,
  isError,
  error,
  onRetry,
  ops,
  filter,
}: {
  pending: boolean
  isError: boolean
  error: unknown
  onRetry: () => void
  ops: Op[]
  filter: string
}) {
  if (pending)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Loading label="las operaciones" />
      </div>
    )
  if (isError)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Failure what="cargar el spec" error={error} retry={onRetry} />
      </div>
    )
  if (ops.length === 0)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Empty>
          Ninguna operación coincide con "{filter}". Probá con otra palabra.
        </Empty>
      </div>
    )
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <ul className="flex flex-col divide-y divide-border">
        {ops.map((op) => (
          <li key={op.id} className="flex flex-col gap-1 py-2.5">
            <span className="flex flex-wrap items-center gap-2">
              <Mono className="font-semibold">{op.id}</Mono>
              <Mono className="rounded-control bg-text/8 px-1.5 py-0.5 text-muted">
                {op.scope}
              </Mono>
            </span>
            <p className="text-body text-muted">
              {op.summary || 'Sin resumen.'}
            </p>
          </li>
        ))}
      </ul>
    </div>
  )
}

function SpecHeader({
  product,
  version,
  opCount,
  onClose,
}: {
  product: string | null
  version: string | undefined
  opCount: number | undefined
  onClose: () => void
}) {
  return (
    <header className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="font-display text-h2 font-semibold">{product}</h2>
        {version && (
          <Mono className="text-muted">
            v{version} · {opCount} operaciones
          </Mono>
        )}
      </div>
      <IconButton label="Cerrar" icon={<X size={18} />} onClick={onClose} />
    </header>
  )
}

function SpecFilter({
  filterId,
  filter,
  setFilter,
}: {
  filterId: string
  filter: string
  setFilter: (value: string) => void
}) {
  return (
    <div className="relative max-w-md">
      <label htmlFor={filterId} className="sr-only">
        Filtrar operaciones
      </label>
      <Search
        size={ICON_SM}
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
        aria-hidden
      />
      <Field
        id={filterId}
        density="compact"
        className="pl-8"
        placeholder="Filtrar por id, scope o resumen"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
    </div>
  )
}

export function SpecDock({
  product,
  onClose,
}: {
  product: string | null
  onClose: () => void
}) {
  const [filter, setFilter] = useState('')
  const filterId = useId()
  const q = useQuery({
    queryKey: ['ops', product],
    enabled: product !== null,
    queryFn: () =>
      gql<{ productOps: { product: string; version: string; ops: Op[] } }>(
        'query($p: String!) { productOps(product: $p) { product version ops { id scope summary } } }',
        { p: product },
      ),
  })
  useEffect(() => {
    if (!product) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [product, onClose])
  const ops = (q.data?.productOps.ops ?? []).filter((op) =>
    `${op.id} ${op.summary} ${op.scope}`
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  )
  const width = Math.min(
    560,
    typeof window === 'undefined' ? 560 : window.innerWidth,
  )
  return (
    <Dock open={product !== null} width={width}>
      <div
        role="dialog"
        aria-label={`Spec de ${product ?? ''}`}
        className="flex min-h-0 flex-1 flex-col gap-3 rounded-panel border border-border bg-surface p-4 shadow-float"
      >
        <SpecHeader
          product={product}
          version={q.data?.productOps.version}
          opCount={q.data?.productOps.ops.length}
          onClose={onClose}
        />
        <SpecFilter filterId={filterId} filter={filter} setFilter={setFilter} />
        <SpecOpList
          pending={q.isPending}
          isError={q.isError}
          error={q.error}
          onRetry={() => void q.refetch()}
          ops={ops}
          filter={filter}
        />
      </div>
    </Dock>
  )
}
