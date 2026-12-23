import type { QueryClient } from '@tanstack/react-query'
import { gql } from '@/lib/api.ts'
import type { Product } from '@/lib/api/catalog.ts'

export type Parsed = {
  spec: Record<string, unknown>
  product: string
  version: string
  major: number
  ops: number
}

export type PublishProps = {
  products: Product[]
  onClose: () => void
  onDone: (text: string) => void
}

export type MissingItem = { id: string; text: string }

export function readSpec(text: string): Parsed | string {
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

export const urlErrorOf = (url: string): string | null => {
  if (!url.trim()) return 'Falta la URL del producto'
  if (!/^https?:\/\/[^\s/]+/.test(url.trim()))
    return 'La URL tiene que empezar con https:// (o http:// en desarrollo)'
  return null
}

export const publishOptions = ({
  qc,
  onDone,
  url,
  accept,
  spec,
}: {
  qc: QueryClient
  onDone: (text: string) => void
  url: string
  accept: boolean
  spec: Parsed | null
}) => ({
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
  onSuccess: ({
    publishProduct: p,
  }: {
    publishProduct: {
      product: string
      version: string
      previous: string | null
      ops: number
    }
  }) => {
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

type MissingItemsContext = {
  spec: Parsed | null
  parsed: Parsed | string | null
  fileId: string
  urlError: string | null
  urlTouched: boolean
  tried: boolean
  urlId: string
  majorChange: Product | undefined
  serverMismatch: boolean
  accept: boolean
  confirmId: string
}

export const missingItems = (ctx: MissingItemsContext): MissingItem[] => {
  const items: MissingItem[] = []
  if (!ctx.spec)
    items.push({
      id: ctx.fileId,
      text:
        typeof ctx.parsed === 'string'
          ? ctx.parsed
          : 'Falta elegir el spec.json',
    })
  if (ctx.urlError && (ctx.urlTouched || ctx.tried))
    items.push({ id: ctx.urlId, text: ctx.urlError })
  if ((ctx.majorChange || ctx.serverMismatch) && !ctx.accept)
    items.push({
      id: ctx.confirmId,
      text: 'Falta confirmar el cambio de major',
    })
  return items
}

export const chooseSpecFile = async (
  file: File | undefined,
  ctx: {
    products: Product[]
    url: string
    setFileName: (value: string) => void
    setAccept: (value: boolean) => void
    reset: () => void
    setParsed: (value: Parsed | string | null) => void
    setUrl: (value: string) => void
  },
) => {
  if (!file) return
  ctx.setFileName(file.name)
  ctx.setAccept(false)
  ctx.reset()
  if (file.size > 1024 * 1024)
    return ctx.setParsed('El spec no puede pasar de 1 MB')
  const result = readSpec(await file.text())
  ctx.setParsed(result)
  if (typeof result === 'object' && !ctx.url) {
    const existing = ctx.products.find((p) => p.product === result.product)
    if (existing) ctx.setUrl(existing.url)
  }
}
