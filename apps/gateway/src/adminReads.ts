import pkg from '../../../package.json' with { type: 'json' }
import {
  agentTokens,
  shortHash,
  type AdminContext,
  type RunRow,
} from './adminContext.ts'
import { AdminError } from './adminHttp.ts'

const PROBE_MS = 5_000

export const listProducts = (ctx: AdminContext) =>
  ctx.catalog.list().map((p) => ({
    product: p.product,
    version: p.version,
    major: p.major,
    url: p.url,
    ops: p.spec.ops.length,
  }))

export const listTokens = (ctx: AdminContext) => {
  const used = new Map(ctx.lastUsed.all().map((r) => [r.token_hash, r.last]))
  return agentTokens(ctx).map((t) => ({
    hash: shortHash(t.hash),
    label: t.label,
    scopes: t.scopes,
    expiresAt: t.expiresAt,
    expired: t.expiresAt !== null && t.expiresAt <= ctx.now(),
    revoked: t.revoked,
    createdAt: t.createdAt,
    lastUsedAt: used.get(t.hash) ?? null,
    callsPerMinute: t.callsPerMinute,
    bytesPerDay: t.bytesPerDay,
    ingress: t.ingress,
  }))
}

async function probe(ctx: AdminContext, url: string) {
  const started = performance.now()
  try {
    const res = await ctx.fetch(url, {
      signal: AbortSignal.timeout(PROBE_MS),
      headers: { accept: 'application/json' },
    })
    const ms = Math.round(performance.now() - started)
    let ok = res.ok
    try {
      const body = (await res.json()) as { ok?: unknown }
      ok = ok && body.ok === true
    } catch {
      ok = false
    }
    return { ok, status: res.status, ms, error: null }
  } catch (err) {
    const ms = Math.round(performance.now() - started)
    const timeout = err instanceof Error && err.name === 'TimeoutError'
    return {
      ok: false,
      status: null,
      ms,
      error: timeout ? 'Sin respuesta en 5 s' : 'No se pudo conectar',
    }
  }
}

export const adminHealth = async (ctx: AdminContext) => {
  let dbOk = true
  try {
    ctx.db.query('SELECT 1').get()
  } catch (err) {
    dbOk = false
    ctx.onError(err, 'admin: health db')
  }
  const list = listProducts(ctx)
  const probes = await Promise.all(
    list.map(async (p) => {
      const [h, r] = await Promise.all([
        probe(ctx, `${p.url}/health`),
        probe(ctx, `${p.url}/ready`),
      ])
      return {
        product: p.product,
        url: p.url,
        version: p.version,
        health: h,
        ready: r,
      }
    }),
  )
  return {
    gateway: {
      ok: dbOk,
      version: pkg.version,
      startedAt: ctx.startedAt,
      uptimeMs: ctx.now() - ctx.startedAt,
      db: dbOk,
      products: list.length,
    },
    products: probes,
    checkedAt: ctx.now(),
  }
}

type RunFilters = {
  product: string
  token: string
  error: string
  hours: number
  limit: number
}

const checkProductFilter = (product: string) => {
  if (product && !/^[a-z]+$/.test(product))
    throw new AdminError(
      'VALIDATION',
      'El producto tiene que ser sólo letras minúsculas',
    )
}

const checkTokenFilter = (token: string) => {
  if (token && !/^[0-9a-f]{6,64}$/.test(token))
    throw new AdminError(
      'VALIDATION',
      'El token se filtra por un prefijo de su hash (6+ caracteres hex)',
    )
}

const checkErrorFilter = (error: string) => {
  if (error && !/^(any|none|[A-Z_]{3,32})$/.test(error))
    throw new AdminError('VALIDATION', 'Filtro de error inválido')
}

const checkHoursFilter = (hours: number) => {
  if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 30)
    throw new AdminError('VALIDATION', 'La ventana va de 1 hora a 30 días')
}

const checkLimitFilter = (limit: number) => {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500)
    throw new AdminError('VALIDATION', 'El límite va de 1 a 500 runs')
}

function parseRunFilters(params: URLSearchParams): RunFilters {
  const product = params.get('product') ?? ''
  const token = params.get('token') ?? ''
  const error = params.get('error') ?? ''
  const hours = Number(params.get('hours') ?? 24)
  const limit = Number(params.get('limit') ?? 100)
  checkProductFilter(product)
  checkTokenFilter(token)
  checkErrorFilter(error)
  checkHoursFilter(hours)
  checkLimitFilter(limit)
  return { product, token, error, hours, limit }
}

const matchesError = (code: string | null, error: string) => {
  if (!error) return true
  if (error === 'any') return code !== null
  if (error === 'none') return code === null
  return code === error
}

const matchesRun = (r: RunRow, filters: RunFilters) =>
  (!filters.product || r.products.split(',').includes(filters.product)) &&
  (!filters.token || r.token_hash.startsWith(filters.token)) &&
  matchesError(r.error_code, filters.error)

const percentile = (sorted: number[], p: number) =>
  sorted.length === 0
    ? null
    : sorted[
        Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
      ]!

const stats = (rows: { ms: number; error_code: string | null }[]) => {
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b)
  const errors = rows.filter((r) => r.error_code !== null).length
  return {
    runs: rows.length,
    errors,
    errorRate: rows.length ? errors / rows.length : 0,
    p50: percentile(ms, 50),
    p95: percentile(ms, 95),
  }
}

export const adminRuns = (ctx: AdminContext, params: URLSearchParams) => {
  const filters = parseRunFilters(params)
  const all = ctx.runsSince.all(ctx.now() - filters.hours * 3_600_000)
  const filtered = all.filter((r) => matchesRun(r, filters))
  const byProduct = new Map<string, RunRow[]>()
  for (const r of filtered)
    for (const p of r.products ? r.products.split(',') : ['(ninguno)'])
      byProduct.set(p, [...(byProduct.get(p) ?? []), r])
  return {
    window: { hours: filters.hours },
    stats: stats(filtered),
    products: [...byProduct].map(([name, rows]) => ({
      product: name,
      ...stats(rows),
    })),
    errorCodes: [
      ...new Set(all.map((r) => r.error_code).filter((c) => c !== null)),
    ].sort(),
    runs: filtered.slice(0, filters.limit).map((r) => ({
      runId: r.run_id,
      createdAt: r.created_at,
      kind: r.kind,
      products: r.products ? r.products.split(',') : [],
      token: { hash: shortHash(r.token_hash), label: r.label },
      ops: JSON.parse(r.ops) as string[],
      calls: r.calls,
      ms: r.ms,
      resultBytes: r.result_bytes,
      truncated: r.truncated === 1,
      errorCode: r.error_code,
      via: r.via,
    })),
  }
}

export const adminBudgets = (ctx: AdminContext) => {
  const minute = Math.floor(ctx.now() / 60_000)
  const day = new Date(ctx.now()).toISOString().slice(0, 10)
  const calls = new Map(
    ctx.callsAt.all(minute).map((r) => [r.token_hash, r.calls]),
  )
  const bytes = new Map(
    ctx.bytesOn.all(day).map((r) => [r.token_hash, r.bytes]),
  )
  const dayEnd = Date.parse(`${day}T00:00:00Z`) + 86_400_000
  return {
    limits: {
      runsPerMinute: ctx.config.perMinute,
      callsPerMinute: ctx.config.callsPerMinute,
      bytesPerDay: ctx.config.maxBytesPerDay,
    },
    day,
    resetsAt: dayEnd,
    tokens: agentTokens(ctx)
      .filter((t) => !t.revoked)
      .map((t) => {
        const used = bytes.get(t.hash) ?? 0
        // Effective caps (#30): the token's own when set, the global otherwise.
        const bytesPerDay = t.bytesPerDay ?? ctx.config.maxBytesPerDay
        return {
          hash: shortHash(t.hash),
          label: t.label,
          expired: t.expiresAt !== null && t.expiresAt <= ctx.now(),
          callsThisMinute: calls.get(t.hash) ?? 0,
          callsPerMinute: t.callsPerMinute ?? ctx.config.callsPerMinute,
          bytesToday: used,
          bytesPerDay,
          bytesLeft: Math.max(0, bytesPerDay - used),
        }
      }),
  }
}
