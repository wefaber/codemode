import type { Database } from 'bun:sqlite'
import type { WcmErrorCode } from '@wefaber/codemode'
import pkg from '../../../package.json' with { type: 'json' }
import { majorOf, parseSpec, type Catalog } from './catalog.ts'
import type { GatewayConfig } from './config.ts'
import {
  ADMIN_SCOPE,
  MAX_BYTES_PER_DAY,
  MAX_CALLS_PER_MINUTE,
  parseIngress,
  INGRESSES,
  type Ingress,
  type TokenStore,
} from './tokens.ts'

/**
 * Operator surface of the gateway (`/admin/*`, D6): plain JSON for the panel process, loopback only, behind a
 * `wcm_admin_…` token that agents can never use. Mutations go through the same catalog and token store as the CLI, so
 * the gateway stays the only writer of its database and there is one mutation path.
 */
export type AdminDeps = {
  db: Database
  config: GatewayConfig
  catalog: Catalog
  tokens: TokenStore
  fetch: typeof fetch
  now: () => number
  startedAt: number
  onError: (err: unknown, where: string) => void
}

export const MAX_ADMIN_BODY = 1024 * 1024
const PROBE_MS = 5_000
const HASH_SHOWN = 12

const STATUS: Partial<Record<WcmErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION: 400,
  NOT_FOUND: 404,
  SPEC_MISMATCH: 409,
  LIMIT_REACHED: 413,
  RATE_LIMITED: 429,
}

class AdminError extends Error {
  constructor(
    readonly code: WcmErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

/** Marks a request that arrived on the admin unix socket (`WCM_ADMIN_SOCKET`): local by construction. */
export const UNIX_PEER = 'unix'
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', UNIX_PEER])
/** Set by Nginx or Cloudflare: a request that carries any of them came from outside, even if the socket is loopback. */
const PROXIED = [
  'x-forwarded-for',
  'x-real-ip',
  'forwarded',
  'cf-connecting-ip',
]

/**
 * Only a process on this host, talking to the slot directly (loopback TCP or the admin unix socket), reaches
 * `/admin`. Anything else sees a plain 404.
 */
export const fromLoopback = (request: Request, peer: string | undefined) =>
  peer !== undefined &&
  LOOPBACK.has(peer) &&
  !PROXIED.some((h) => request.headers.has(h))

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}

const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
  Response.json(body, { status, headers: { ...SECURITY_HEADERS, ...headers } })

const fail = (err: AdminError) =>
  json(
    {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    },
    STATUS[err.code] ?? 500,
  )

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > MAX_ADMIN_BODY)
    throw new AdminError('LIMIT_REACHED', 'El cuerpo no puede pasar de 1 MB')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new AdminError('VALIDATION', 'El cuerpo no es JSON válido')
  }
  if (!isObject(body))
    throw new AdminError('VALIDATION', 'El cuerpo tiene que ser un objeto')
  return body
}

type RunRow = {
  run_id: string
  products: string
  token_hash: string
  label: string | null
  kind: string
  ops: string
  calls: number
  ms: number
  result_bytes: number
  truncated: number
  error_code: string | null
  via: string
  created_at: number
}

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

export function createAdmin(deps: AdminDeps) {
  const { db, config, catalog, tokens, now } = deps

  const lastUsed = db.prepare<{ token_hash: string; last: number }, []>(
    'SELECT token_hash, MAX(created_at) AS last FROM runs GROUP BY token_hash',
  )
  const callsAt = db.prepare<{ token_hash: string; calls: number }, [number]>(
    'SELECT token_hash, calls FROM call_usage WHERE minute = ?',
  )
  const bytesOn = db.prepare<{ token_hash: string; bytes: number }, [string]>(
    'SELECT token_hash, bytes FROM usage WHERE day = ?',
  )
  const runsSince = db.prepare<RunRow, [number]>(
    `SELECT r.*, t.label FROM runs r LEFT JOIN tokens t ON t.token_hash = r.token_hash
     WHERE r.created_at >= ? ORDER BY r.created_at DESC`,
  )
  const insertRun = db.prepare(
    `INSERT INTO runs (run_id, products, token_hash, agent_label, kind, ops, calls, ms, result_bytes, truncated,
       error_code, spec_versions, via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  /**
   * Audits an admin token mutation in `runs` (#30): kind `admin`, no products, target token as subject, so it
   * shows up in the runs list/filter by that token instead of vanishing. Best-effort: the mutation already landed.
   */
  const auditTokenMutation = (tokenHash: string, label: string, op: string) => {
    try {
      insertRun.run(
        crypto.randomUUID(),
        '',
        tokenHash,
        label,
        'admin',
        JSON.stringify([op]),
        0,
        0,
        0,
        0,
        null,
        '',
        'admin',
        now(),
      )
    } catch (err) {
      deps.onError(err, 'admin: audit token mutation')
    }
  }

  const short = (hash: string) => hash.slice(0, HASH_SHOWN)
  /** Admin tokens are managed from the host (CLI), never from the panel they unlock. */
  const agentTokens = () =>
    tokens.list().filter((t) => !t.scopes.includes(ADMIN_SCOPE))

  const tokenList = () => {
    const used = new Map(lastUsed.all().map((r) => [r.token_hash, r.last]))
    return agentTokens().map((t) => ({
      hash: short(t.hash),
      label: t.label,
      scopes: t.scopes,
      expiresAt: t.expiresAt,
      expired: t.expiresAt !== null && t.expiresAt <= now(),
      revoked: t.revoked,
      createdAt: t.createdAt,
      lastUsedAt: used.get(t.hash) ?? null,
      callsPerMinute: t.callsPerMinute,
      bytesPerDay: t.bytesPerDay,
      ingress: t.ingress,
    }))
  }

  const products = () =>
    catalog.list().map((p) => ({
      product: p.product,
      version: p.version,
      major: p.major,
      url: p.url,
      ops: p.spec.ops.length,
    }))

  async function probe(url: string) {
    const started = performance.now()
    try {
      const res = await deps.fetch(url, {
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

  const health = async () => {
    let dbOk = true
    try {
      db.query('SELECT 1').get()
    } catch (err) {
      dbOk = false
      deps.onError(err, 'admin: health db')
    }
    const list = products()
    const probes = await Promise.all(
      list.map(async (p) => {
        const [h, r] = await Promise.all([
          probe(`${p.url}/health`),
          probe(`${p.url}/ready`),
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
        startedAt: deps.startedAt,
        uptimeMs: now() - deps.startedAt,
        db: dbOk,
        products: list.length,
      },
      products: probes,
      checkedAt: now(),
    }
  }

  const runs = (params: URLSearchParams) => {
    const product = params.get('product') ?? ''
    const token = params.get('token') ?? ''
    const error = params.get('error') ?? ''
    const hours = Number(params.get('hours') ?? 24)
    const limit = Number(params.get('limit') ?? 100)
    if (product && !/^[a-z]+$/.test(product))
      throw new AdminError(
        'VALIDATION',
        'El producto tiene que ser sólo letras minúsculas',
      )
    if (token && !/^[0-9a-f]{6,64}$/.test(token))
      throw new AdminError(
        'VALIDATION',
        'El token se filtra por un prefijo de su hash (6+ caracteres hex)',
      )
    if (error && !/^(any|none|[A-Z_]{3,32})$/.test(error))
      throw new AdminError('VALIDATION', 'Filtro de error inválido')
    if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 30)
      throw new AdminError('VALIDATION', 'La ventana va de 1 hora a 30 días')
    if (!Number.isInteger(limit) || limit < 1 || limit > 500)
      throw new AdminError('VALIDATION', 'El límite va de 1 a 500 runs')
    const all = runsSince.all(now() - hours * 3_600_000)
    const filtered = all.filter(
      (r) =>
        (!product || r.products.split(',').includes(product)) &&
        (!token || r.token_hash.startsWith(token)) &&
        (!error ||
          (error === 'any'
            ? r.error_code !== null
            : error === 'none'
              ? r.error_code === null
              : r.error_code === error)),
    )
    const byProduct = new Map<string, RunRow[]>()
    for (const r of filtered)
      for (const p of r.products ? r.products.split(',') : ['(ninguno)'])
        byProduct.set(p, [...(byProduct.get(p) ?? []), r])
    return {
      window: { hours },
      stats: stats(filtered),
      products: [...byProduct].map(([name, rows]) => ({
        product: name,
        ...stats(rows),
      })),
      errorCodes: [
        ...new Set(all.map((r) => r.error_code).filter((c) => c !== null)),
      ].sort(),
      runs: filtered.slice(0, limit).map((r) => ({
        runId: r.run_id,
        createdAt: r.created_at,
        kind: r.kind,
        products: r.products ? r.products.split(',') : [],
        token: { hash: short(r.token_hash), label: r.label },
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

  const budgets = () => {
    const minute = Math.floor(now() / 60_000)
    const day = new Date(now()).toISOString().slice(0, 10)
    const calls = new Map(
      callsAt.all(minute).map((r) => [r.token_hash, r.calls]),
    )
    const bytes = new Map(bytesOn.all(day).map((r) => [r.token_hash, r.bytes]))
    const dayEnd = Date.parse(`${day}T00:00:00Z`) + 86_400_000
    return {
      limits: {
        runsPerMinute: config.perMinute,
        callsPerMinute: config.callsPerMinute,
        bytesPerDay: config.maxBytesPerDay,
      },
      day,
      resetsAt: dayEnd,
      tokens: agentTokens()
        .filter((t) => !t.revoked)
        .map((t) => {
          const used = bytes.get(t.hash) ?? 0
          // Effective caps (#30): the token's own when set, the global otherwise.
          const bytesPerDay = t.bytesPerDay ?? config.maxBytesPerDay
          return {
            hash: short(t.hash),
            label: t.label,
            expired: t.expiresAt !== null && t.expiresAt <= now(),
            callsThisMinute: calls.get(t.hash) ?? 0,
            callsPerMinute: t.callsPerMinute ?? config.callsPerMinute,
            bytesToday: used,
            bytesPerDay,
            bytesLeft: Math.max(0, bytesPerDay - used),
          }
        }),
    }
  }

  const publish = (body: Record<string, unknown>) => {
    const { spec, url, acceptMajor } = body
    if (typeof url !== 'string' || url.trim() === '')
      throw new AdminError('VALIDATION', 'Falta la URL del producto')
    if (acceptMajor !== undefined && typeof acceptMajor !== 'boolean')
      throw new AdminError(
        'VALIDATION',
        'acceptMajor tiene que ser true o false',
      )
    let parsed
    try {
      parsed = parseSpec(spec)
    } catch (err) {
      throw new AdminError(
        'VALIDATION',
        `El spec no es válido: ${(err as Error).message}`,
      )
    }
    const known = catalog.get(parsed.product)
    const major = majorOf(parsed.version)!
    if (known && known.major !== major && acceptMajor !== true)
      throw new AdminError(
        'SPEC_MISMATCH',
        `${parsed.product} está en la major ${known.major} y este spec es ${parsed.version}. Los agentes programan contra la forma vieja: confirmá el cambio de major para publicarlo.`,
        {
          product: parsed.product,
          current: known.version,
          next: parsed.version,
        },
      )
    try {
      const entry = catalog.publish(spec, url.trim(), {
        acceptMajor: acceptMajor === true,
      })
      return {
        product: entry.product,
        version: entry.version,
        major: entry.major,
        url: entry.url,
        ops: entry.spec.ops.length,
        previous: known?.version ?? null,
      }
    } catch (err) {
      throw new AdminError(
        'VALIDATION',
        `No se pudo publicar: ${(err as Error).message}`,
      )
    }
  }

  /** `undefined` = field absent (keep / no cap), `null` = clear to the global, number = cap. Validated at the edge. */
  const limitField = (
    body: Record<string, unknown>,
    key: 'callsPerMinute' | 'bytesPerDay',
  ): number | null | undefined => {
    if (!(key in body) || body[key] === undefined) return undefined
    const value = body[key]
    if (value === null) return null
    const max =
      key === 'callsPerMinute' ? MAX_CALLS_PER_MINUTE : MAX_BYTES_PER_DAY
    if (
      !Number.isInteger(value) ||
      (value as number) < 1 ||
      (value as number) > max
    )
      throw new AdminError(
        'VALIDATION',
        key === 'callsPerMinute'
          ? `Las llamadas por minuto van de 1 a ${max}, o vacías para usar el límite global`
          : `Los bytes por día van de 1 a ${max}, o vacíos para usar el límite global`,
      )
    return value as number
  }

  const ingressField = (
    body: Record<string, unknown>,
  ): Ingress | null | undefined => {
    if (!('ingress' in body) || body.ingress === undefined) return undefined
    if (body.ingress === null) return null
    if (
      typeof body.ingress !== 'string' ||
      !(INGRESSES as readonly string[]).includes(body.ingress)
    )
      throw new AdminError(
        'VALIDATION',
        'El ingress tiene que ser public o tailnet (o vacío si no se registra)',
      )
    return parseIngress(body.ingress)
  }

  const createToken = (body: Record<string, unknown>) => {
    const { label, scopes, days } = body
    const callsPerMinute = limitField(body, 'callsPerMinute')
    const bytesPerDay = limitField(body, 'bytesPerDay')
    const ingress = ingressField(body)
    if (typeof label !== 'string' || label.trim() === '' || label.length > 80)
      throw new AdminError('VALIDATION', 'El nombre va de 1 a 80 caracteres')
    if (!Array.isArray(scopes) || scopes.some((s) => typeof s !== 'string'))
      throw new AdminError(
        'VALIDATION',
        'Los scopes tienen que ser una lista de textos',
      )
    if (
      days !== undefined &&
      days !== null &&
      (!Number.isInteger(days) ||
        (days as number) < 1 ||
        (days as number) > 3650)
    )
      throw new AdminError(
        'VALIDATION',
        'La duración va de 1 a 3650 días, o vacía para que no venza',
      )
    try {
      const { token, hash } = tokens.create({
        label: label.trim(),
        scopes: scopes as string[],
        expiresAt: typeof days === 'number' ? now() + days * 86_400_000 : null,
        // Absent and null both mean "no per-token cap" at creation.
        callsPerMinute: callsPerMinute ?? null,
        bytesPerDay: bytesPerDay ?? null,
        ingress: ingress ?? null,
      })
      return {
        token,
        hash: short(hash),
        callsPerMinute: callsPerMinute ?? null,
        bytesPerDay: bytesPerDay ?? null,
        ingress: ingress ?? null,
      }
    } catch (err) {
      throw new AdminError(
        'VALIDATION',
        `No se pudo crear: ${(err as Error).message}`,
      )
    }
  }

  const setTokenLimits = (body: Record<string, unknown>) => {
    const { prefix } = body
    if (typeof prefix !== 'string' || !/^[0-9a-f]{6,64}$/.test(prefix))
      throw new AdminError(
        'VALIDATION',
        'El prefijo del hash tiene que tener 6 o más caracteres hex',
      )
    const callsPerMinute = limitField(body, 'callsPerMinute')
    const bytesPerDay = limitField(body, 'bytesPerDay')
    const ingress = ingressField(body)
    if (
      callsPerMinute === undefined &&
      bytesPerDay === undefined &&
      ingress === undefined
    )
      throw new AdminError('VALIDATION', 'No hay ningún límite para cambiar')
    const matches = agentTokens().filter((t) => t.hash.startsWith(prefix))
    if (matches.length !== 1)
      throw new AdminError(
        'NOT_FOUND',
        'El prefijo tiene que coincidir con exactamente un token de agente',
      )
    try {
      const t = tokens.setLimits(prefix, {
        callsPerMinute,
        bytesPerDay,
        ingress,
      })
      auditTokenMutation(t.hash, t.label, 'tokens.limits')
      return {
        hash: short(t.hash),
        label: t.label,
        callsPerMinute: t.callsPerMinute,
        bytesPerDay: t.bytesPerDay,
        ingress: t.ingress,
      }
    } catch (err) {
      throw new AdminError(
        'VALIDATION',
        `No se pudieron cambiar los límites: ${(err as Error).message}`,
      )
    }
  }

  /**
   * Verifies the gateway half of a product+gateway token pair (#32) instead of a mute UNAUTHENTICATED later:
   * revoked/expired here, and the ingress recorded at provision time against the ingress the caller expects
   * for the path the product is reached on (`public` vs `tailnet`). The product half lives in the product repo.
   */
  const checkToken = (params: URLSearchParams) => {
    const selector =
      params.get('selector') ??
      params.get('prefix') ??
      params.get('label') ??
      ''
    if (!selector)
      throw new AdminError(
        'VALIDATION',
        'Falta selector: token, hash, prefijo de hash o label exacto',
      )
    const expectedRaw = params.get('ingress')
    let expected: Ingress | null = null
    if (expectedRaw !== null && expectedRaw !== '') {
      if (!(INGRESSES as readonly string[]).includes(expectedRaw))
        throw new AdminError(
          'VALIDATION',
          'El ingress esperado tiene que ser public o tailnet',
        )
      expected = parseIngress(expectedRaw)
    }
    let found
    try {
      found = tokens.inspect(selector)
    } catch (err) {
      throw new AdminError('VALIDATION', (err as Error).message)
    }
    if (!found)
      throw new AdminError(
        'NOT_FOUND',
        'Ese token no está en el gateway (ni por hash, prefijo ni label)',
      )
    const problems: string[] = []
    if (found.scopes.includes(ADMIN_SCOPE))
      problems.push(
        'Es un token admin del panel, no un token de agente de un producto',
      )
    if (found.revoked)
      problems.push(
        'El token está revocado en el gateway: el agente recibe UNAUTHENTICATED; hay que provisionar uno nuevo',
      )
    if (found.expiresAt !== null && found.expiresAt <= now())
      problems.push('El token está vencido en el gateway')
    if (expected !== null && found.ingress === null)
      problems.push(
        `El gateway no tiene ingress registrado para este token: reprovisionarlo con --ingress ${expected} (el mismo que pide el producto)`,
      )
    else if (expected !== null && found.ingress !== expected)
      problems.push(
        `Ingress distinto: el gateway registró "${found.ingress}" y se esperaba "${expected}" para la ruta por la que llega el producto; el producto responde UNAUTHENTICATED`,
      )
    return {
      token: {
        hash: short(found.hash),
        label: found.label,
        scopes: found.scopes,
        expiresAt: found.expiresAt,
        expired: found.expiresAt !== null && found.expiresAt <= now(),
        revoked: found.revoked,
        callsPerMinute: found.callsPerMinute,
        bytesPerDay: found.bytesPerDay,
        ingress: found.ingress,
      },
      expectedIngress: expected,
      ok: problems.length === 0,
      problems,
    }
  }

  const revokeToken = (body: Record<string, unknown>) => {
    const { prefix } = body
    if (typeof prefix !== 'string' || !/^[0-9a-f]{6,64}$/.test(prefix))
      throw new AdminError(
        'VALIDATION',
        'El prefijo del hash tiene que tener 6 o más caracteres hex',
      )
    const matches = agentTokens().filter((t) => t.hash.startsWith(prefix))
    if (matches.length !== 1)
      throw new AdminError(
        'NOT_FOUND',
        'El prefijo tiene que coincidir con exactamente un token de agente',
      )
    try {
      const t = tokens.revoke(prefix)
      return { hash: short(t.hash), label: t.label }
    } catch {
      throw new AdminError(
        'NOT_FOUND',
        'El prefijo tiene que coincidir con exactamente un token',
      )
    }
  }

  type Route = {
    method: 'GET' | 'POST'
    run: (request: Request, url: URL) => unknown
  }
  const routes: Record<string, Route> = {
    '/admin/products': { method: 'GET', run: () => ({ products: products() }) },
    '/admin/products/ops': {
      method: 'GET',
      run: (_, url) => {
        const entry = catalog.get(url.searchParams.get('product') ?? '')
        if (!entry)
          throw new AdminError(
            'NOT_FOUND',
            'Ese producto no está en el catálogo',
          )
        return {
          product: entry.product,
          version: entry.version,
          ops: entry.spec.ops.map((op) => ({
            id: op.id,
            scope: op.scope,
            summary: op.summary,
          })),
        }
      },
    },
    '/admin/products/publish': {
      method: 'POST',
      run: async (request) => publish(await readBody(request)),
    },
    '/admin/tokens': { method: 'GET', run: () => ({ tokens: tokenList() }) },
    '/admin/tokens/create': {
      method: 'POST',
      run: async (request) => createToken(await readBody(request)),
    },
    '/admin/tokens/revoke': {
      method: 'POST',
      run: async (request) => revokeToken(await readBody(request)),
    },
    '/admin/tokens/limits': {
      method: 'POST',
      run: async (request) => setTokenLimits(await readBody(request)),
    },
    '/admin/tokens/check': {
      method: 'GET',
      run: (_, url) => checkToken(url.searchParams),
    },
    '/admin/runs': { method: 'GET', run: (_, url) => runs(url.searchParams) },
    '/admin/budgets': { method: 'GET', run: () => budgets() },
    '/admin/health': { method: 'GET', run: () => health() },
  }

  /** `null` when the path is not under `/admin`; the gateway keeps routing it. */
  async function handle(
    request: Request,
    peer: string | undefined,
  ): Promise<Response | null> {
    const url = new URL(request.url)
    const { pathname } = url
    if (pathname !== '/admin' && !pathname.startsWith('/admin/')) return null
    if (!fromLoopback(request, peer)) return new Response(null, { status: 404 })
    try {
      const admin = tokens.authenticateAdmin(request)
      if (!admin)
        throw new AdminError(
          'UNAUTHENTICATED',
          'Hace falta un token admin válido',
        )
      if (pathname === '/admin/whoami')
        return json({ ok: true, label: admin.label })
      const route = routes[pathname]
      if (!route)
        throw new AdminError(
          'NOT_FOUND',
          'No existe esa ruta de administración',
        )
      if (request.method !== route.method)
        return new Response(null, {
          status: 405,
          headers: { allow: route.method },
        })
      return json({ ok: true, ...((await route.run(request, url)) as object) })
    } catch (err) {
      if (err instanceof AdminError) return fail(err)
      deps.onError(err, `admin: ${pathname}`)
      return json(
        {
          ok: false,
          error: {
            code: 'HOST_ERROR',
            message:
              'Error interno del gateway; el detalle quedó en el log del servidor',
          },
        },
        500,
      )
    }
  }

  return { handle }
}
