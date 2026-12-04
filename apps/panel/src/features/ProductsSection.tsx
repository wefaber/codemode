import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  ChevronRight,
  FileJson,
  Search,
  Upload,
  X,
} from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { Button, Dialog, Dock, Field, IconButton, Tile } from '@wefaber/ui'
import {
  Empty,
  Failure,
  Label,
  Loading,
  Missing,
  Mono,
  Status,
} from '@/components/ui.tsx'
import { ApiError, gql } from '@/lib/api.ts'
import { count } from '@/lib/format.ts'
import {
  HEALTH_QUERY,
  PRODUCTS_QUERY,
  type HealthData,
  type Op,
  type Product,
} from './queries.ts'

export function ProductsSection() {
  const [open, setOpen] = useState<string | null>(null)
  const [publishing, setPublishing] = useState(false)
  const [notice, setNotice] = useState('')
  const q = useQuery({
    queryKey: ['products'],
    queryFn: () => gql<{ products: Product[] }>(PRODUCTS_QUERY),
  })
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => gql<HealthData>(HEALTH_QUERY),
    refetchInterval: 30_000,
  })
  const healthOf = (name: string) =>
    health.data?.health.products.find((p) => p.product === name)

  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(''), 6_000)
    return () => clearTimeout(id)
  }, [notice])

  return (
    <>
      <Tile
        title="Catálogo"
        actions={
          <Button variant="primary" onClick={() => setPublishing(true)}>
            <Upload size={14} aria-hidden />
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
        {q.isPending ? (
          <Loading label="el catálogo" />
        ) : q.isError ? (
          <Failure
            what="cargar el catálogo"
            error={q.error}
            retry={() => void q.refetch()}
          />
        ) : q.data.products.length === 0 ? (
          <Empty>
            El catálogo está vacío. Tocá Publicar versión y subí el spec.json de
            un producto con su URL; desde ese momento los agentes ven sus
            operaciones en search.
          </Empty>
        ) : (
          <ul className="grid gap-2 md:grid-cols-2 2xl:grid-cols-3">
            {q.data.products.map((p) => {
              const h = healthOf(p.product)
              const ok = h ? h.health.ok && h.ready.ok : null
              return (
                <li key={p.product}>
                  <button
                    type="button"
                    onClick={() => setOpen(p.product)}
                    className="flex w-full min-w-0 items-center gap-3 rounded-card bg-surface-2 p-3 text-left transition-colors duration-(--dur-fast) hover:bg-surface-3"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-body-lg font-semibold">
                          {p.product}
                        </span>
                        <Mono className="rounded-control bg-text/8 px-1.5 py-0.5">
                          v{p.version}
                        </Mono>
                        <span className="text-meta text-muted">
                          major {p.major}
                        </span>
                      </span>
                      <span
                        className="truncate text-meta text-muted"
                        title={p.url}
                      >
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
                    <ChevronRight
                      size={16}
                      className="shrink-0 text-muted"
                      aria-hidden
                    />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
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

function SpecDock({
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
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-h2 font-semibold">{product}</h2>
            {q.data && (
              <Mono className="text-muted">
                v{q.data.productOps.version} · {q.data.productOps.ops.length}{' '}
                operaciones
              </Mono>
            )}
          </div>
          <IconButton label="Cerrar" icon={<X size={18} />} onClick={onClose} />
        </header>
        <div className="relative max-w-md">
          <label htmlFor={filterId} className="sr-only">
            Filtrar operaciones
          </label>
          <Search
            size={14}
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
        <div className="min-h-0 flex-1 overflow-y-auto">
          {q.isPending ? (
            <Loading label="las operaciones" />
          ) : q.isError ? (
            <Failure
              what="cargar el spec"
              error={q.error}
              retry={() => void q.refetch()}
            />
          ) : ops.length === 0 ? (
            <Empty>
              Ninguna operación coincide con "{filter}". Probá con otra palabra.
            </Empty>
          ) : (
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
          )}
        </div>
      </div>
    </Dock>
  )
}

type Parsed = {
  spec: Record<string, unknown>
  product: string
  version: string
  major: number
  ops: number
}

function readSpec(text: string): Parsed | string {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return 'El archivo no es JSON válido'
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return 'El spec tiene que ser un objeto JSON'
  const spec = raw as Record<string, unknown>
  const m =
    typeof spec.version === 'string'
      ? /^(\d+)\.\d+\.\d+$/.exec(spec.version)
      : null
  if (typeof spec.product !== 'string' || !/^[a-z]+$/.test(spec.product))
    return 'Falta spec.product (sólo letras minúsculas)'
  if (!m) return 'spec.version tiene que ser semver (x.y.z)'
  if (!Array.isArray(spec.ops) || spec.ops.length === 0)
    return 'spec.ops tiene que tener al menos una operación'
  return {
    spec,
    product: spec.product,
    version: spec.version as string,
    major: Number(m[1]),
    ops: spec.ops.length,
  }
}

type PublishProps = {
  products: Product[]
  onClose: () => void
  onDone: (text: string) => void
}

function PublishDialog({ open, ...rest }: PublishProps & { open: boolean }) {
  return (
    <Dialog
      open={open}
      onClose={rest.onClose}
      title="Publicar una versión"
      closeLabel="Cerrar"
    >
      <PublishBody {...rest} />
    </Dialog>
  )
}

/** Mounted only while the dialog is open, so every opening starts clean. */
function PublishBody({ products, onClose, onDone }: PublishProps) {
  const qc = useQueryClient()
  const fileId = useId()
  const urlId = useId()
  const confirmId = useId()
  const [fileName, setFileName] = useState('')
  const [parsed, setParsed] = useState<Parsed | string | null>(null)
  const [url, setUrl] = useState('')
  const [urlTouched, setUrlTouched] = useState(false)
  const [accept, setAccept] = useState(false)
  const [tried, setTried] = useState(false)

  const spec = parsed && typeof parsed === 'object' ? parsed : null
  const known = spec
    ? products.find((p) => p.product === spec.product)
    : undefined
  const majorChange =
    spec && known && known.major !== spec.major ? known : undefined

  const publish = useMutation({
    mutationFn: () =>
      gql<{
        publishProduct: {
          product: string
          version: string
          previous: string | null
          ops: number
        }
      }>(
        'mutation($s: JSON!, $u: String!, $a: Boolean) { publishProduct(spec: $s, url: $u, acceptMajor: $a) { product version previous ops } }',
        { s: spec!.spec, u: url.trim(), a: accept },
      ),
    onSuccess: ({ publishProduct: p }) => {
      void qc.invalidateQueries({ queryKey: ['products'] })
      void qc.invalidateQueries({ queryKey: ['health'] })
      void qc.invalidateQueries({ queryKey: ['ops', p.product] })
      onDone(
        p.previous
          ? `Publicado ${p.product}@${p.version} (antes ${p.previous}), ${p.ops} operaciones.`
          : `Publicado ${p.product}@${p.version}, ${p.ops} operaciones.`,
      )
    },
  })
  const serverMismatch =
    publish.error instanceof ApiError && publish.error.code === 'SPEC_MISMATCH'

  const urlError = !url.trim()
    ? 'Falta la URL del producto'
    : !/^https?:\/\/[^\s/]+/.test(url.trim())
      ? 'La URL tiene que empezar con https:// (o http:// en desarrollo)'
      : null
  const missing = [
    ...(!spec
      ? [
          {
            id: fileId,
            text:
              typeof parsed === 'string' ? parsed : 'Falta elegir el spec.json',
          },
        ]
      : []),
    ...(urlError && (urlTouched || tried)
      ? [{ id: urlId, text: urlError }]
      : []),
    ...((majorChange || serverMismatch) && !accept
      ? [{ id: confirmId, text: 'Falta confirmar el cambio de major' }]
      : []),
  ]

  const onFile = async (file: File | undefined) => {
    if (!file) return
    setFileName(file.name)
    setAccept(false)
    publish.reset()
    if (file.size > 1024 * 1024)
      return setParsed('El spec no puede pasar de 1 MB')
    const result = readSpec(await file.text())
    setParsed(result)
    if (typeof result === 'object' && !url) {
      const existing = products.find((p) => p.product === result.product)
      if (existing) setUrl(existing.url)
    }
  }

  const submit = () => {
    setTried(true)
    setUrlTouched(true)
    const first = [
      ...missing,
      ...(urlError ? [{ id: urlId, text: urlError }] : []),
    ][0]
    if (first) {
      document.getElementById(first.id)?.focus()
      return
    }
    publish.mutate()
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <p className="text-body text-muted">
        Pasa por las mismas validaciones que <Mono>catalog publish</Mono>: ids,
        scopes y semver. El spec queda en el catálogo del gateway; el producto
        no se toca.
      </p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fileId}>spec.json</Label>
        <label
          htmlFor={fileId}
          className="flex cursor-pointer items-center gap-3 rounded-card border-[1.5px] border-dashed border-border p-3 hover:bg-text/4"
        >
          <FileJson size={18} className="shrink-0 text-muted" aria-hidden />
          <span className="min-w-0 truncate text-body-lg">
            {fileName || 'Elegí el archivo generado por el producto'}
          </span>
        </label>
        <input
          id={fileId}
          type="file"
          accept="application/json,.json"
          className="sr-only"
          aria-invalid={typeof parsed === 'string' || undefined}
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
        {spec && (
          <p className="text-body">
            <Mono>
              {spec.product}@{spec.version}
            </Mono>{' '}
            · {spec.ops} operaciones
            {known ? (
              <span className="text-muted">
                {' '}
                · hoy publicado {known.version}
              </span>
            ) : (
              <span className="text-muted">
                {' '}
                · producto nuevo en el catálogo
              </span>
            )}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={urlId}>URL del producto</Label>
        <Field
          id={urlId}
          className="max-w-md"
          inputMode="url"
          placeholder="https://checklist.wefaber.net"
          value={url}
          invalid={Boolean(urlError && (urlTouched || tried))}
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => setUrlTouched(true)}
        />
        <span className="text-meta text-muted">
          Base del producto: el gateway llama a /codemode/execute, /health y
          /ready debajo. Los agentes nunca la ven.
        </span>
      </div>
      {(majorChange || serverMismatch) && (
        <div className="flex flex-col gap-2 rounded-card border border-warning/60 bg-warning/8 p-3">
          <p className="flex items-start gap-2 text-body-lg">
            <AlertTriangle
              size={16}
              className="mt-0.5 shrink-0 text-warning"
              aria-hidden
            />
            <span>
              Cambia la major de {spec?.product}:{' '}
              {majorChange
                ? `${majorChange.version} → ${spec?.version}`
                : 'el gateway la rechazó'}
              . Los agentes programan contra la forma vieja y van a fallar hasta
              adaptarse.
            </span>
          </p>
          <label
            htmlFor={confirmId}
            className="flex items-center gap-2 text-body"
          >
            <input
              id={confirmId}
              type="checkbox"
              checked={accept}
              onChange={(e) => setAccept(e.target.checked)}
            />
            Confirmo el cambio de major
          </label>
        </div>
      )}
      {publish.isError && !serverMismatch && (
        <p
          role="alert"
          className="rounded-card border border-danger/50 bg-danger/8 p-3 text-body"
        >
          No se pudo publicar (
          {publish.error instanceof ApiError
            ? publish.error.message
            : 'error inesperado'}
          ).
        </p>
      )}
      <Missing items={missing} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancelar</Button>
        <Button type="submit" variant="primary">
          <Upload size={14} aria-hidden />
          {publish.isPending ? 'Publicando…' : 'Publicar'}
        </Button>
      </div>
    </form>
  )
}
