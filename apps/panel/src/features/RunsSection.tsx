import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Tile } from '@wefaber/ui'
import { Empty, Failure, Loading } from '@/components/ui.tsx'
import { gql } from '@/lib/api.ts'
import { PRODUCTS_QUERY, RUNS_QUERY, TOKENS_QUERY } from './queries.ts'
import type { Product } from '@/lib/api/catalog.ts'
import type { RunsData } from '@/lib/api/runs.ts'
import type { Token } from '@/lib/api/tokens.ts'
import { RunsFilters } from './RunsFilters.tsx'
import { RunsProducts, RunsStats } from './RunsSummary.tsx'
import { RunsTables } from './RunsTable.tsx'

function RunsContent({
  data,
  hours,
  openRun,
  onToggleRun,
  filtered,
}: {
  data: RunsData['runs']
  hours: number
  openRun: string | null
  onToggleRun: (id: string | null) => void
  filtered: boolean
}) {
  return (
    <>
      <RunsStats stats={data.stats} hours={hours} />
      {data.products.length > 1 && <RunsProducts products={data.products} />}
      <Tile title="Últimos runs">
        {data.runs.length === 0 ? (
          <Empty>
            {filtered
              ? 'Ningún run coincide con estos filtros. Probá con una ventana más larga o sacá un filtro.'
              : 'No hubo runs en esta ventana. Cuando un agente use search o execute, aparece acá con su duración y sus bytes.'}
          </Empty>
        ) : (
          <RunsTables
            runs={data.runs}
            hours={hours}
            openRun={openRun}
            onToggleRun={onToggleRun}
          />
        )}
      </Tile>
    </>
  )
}

export function RunsSection() {
  const [product, setProduct] = useState('')
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [hours, setHours] = useState(24)
  const [openRun, setOpenRun] = useState<string | null>(null)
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
      <RunsFilters
        filters={{ product, token, error, hours }}
        onChange={{
          product: setProduct,
          token: setToken,
          error: setError,
          hours: setHours,
        }}
        products={products.data?.products}
        tokens={tokens.data?.tokens}
        errorCodes={data?.errorCodes}
        data={data}
        fetching={q.isFetching}
      />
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
        <RunsContent
          data={data!}
          hours={hours}
          openRun={openRun}
          onToggleRun={setOpenRun}
          filtered={Boolean(product || token || error)}
        />
      )}
    </div>
  )
}
