import { isDay } from '../day.ts'
import type { Range } from '../range.ts'
import { SourceError, statusError } from './errors.ts'
import type {
  ProductDay,
  ProductSource,
  ProductStats,
  Release,
} from './product-types.ts'

const MAX_RELEASES = 200
const MAX_DAYS = 400

const count = (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null

const shortString = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.length <= max ? v : null

function parseVersion(b: Record<string, unknown>): string | null {
  return shortString(b.version, 40)
}

function parseRelease(r: unknown): Release | null {
  const rel = r as Record<string, unknown>
  const version = shortString(rel?.version, 40)
  if (version === null || typeof rel?.date !== 'string' || !isDay(rel.date))
    return null
  return {
    version,
    date: rel.date,
    title: typeof rel.title === 'string' ? rel.title.slice(0, 160) : null,
  }
}

function parseReleases(b: Record<string, unknown>): Release[] {
  if (!Array.isArray(b.releases)) return []
  return b.releases
    .slice(0, MAX_RELEASES)
    .map(parseRelease)
    .filter((r): r is Release => r !== null)
}

function parseDay(d: unknown): ProductDay | null {
  const day = d as Record<string, unknown>
  if (typeof day?.date !== 'string' || !isDay(day.date)) return null
  return {
    date: day.date,
    accounts: count(day.accounts) ?? 0,
    feedback: count(day.feedback) ?? 0,
  }
}

function parseDaily(b: Record<string, unknown>): ProductDay[] {
  if (!Array.isArray(b.daily)) return []
  return b.daily
    .slice(0, MAX_DAYS)
    .map(parseDay)
    .filter((d): d is ProductDay => d !== null)
}

function parseFeedback(b: Record<string, unknown>) {
  const fb = b.feedback as Record<string, unknown> | undefined
  const open = count(fb?.open)
  const total = count(fb?.total)
  return open !== null && total !== null ? { open, total } : null
}

function parseAccounts(b: Record<string, unknown>) {
  const acc = b.accounts as Record<string, unknown> | undefined
  const accTotal = count(acc?.total)
  return accTotal !== null ? { total: accTotal } : null
}

/**
 * Checks a product's answer against the contract and keeps only the documented fields, so nothing extra a product
 * returns (by mistake or not) reaches the agent.
 */
export function parseProductStats(body: unknown): ProductStats {
  if (!body || typeof body !== 'object') throw new SourceError('bad_response')
  const b = body as Record<string, unknown>
  const releases = parseReleases(b)
  const daily = parseDaily(b)
  releases.sort((a, c) => (a.date === c.date ? 0 : a.date < c.date ? 1 : -1))
  daily.sort((a, c) => (a.date < c.date ? -1 : 1))
  return {
    version: parseVersion(b),
    releases,
    daily,
    feedback: parseFeedback(b),
    accounts: parseAccounts(b),
  }
}

type ProductState = { doFetch: typeof fetch; timeoutMs: number }

async function fetchStats(
  state: ProductState,
  url: string,
  token: string,
  range: Range,
): Promise<ProductStats> {
  const u = new URL(url)
  u.searchParams.set('from', range.from)
  u.searchParams.set('to', range.to)
  const res = await state.doFetch(u, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(state.timeoutMs),
  })
  if (!res.ok) throw statusError(res.status)
  let body: unknown
  try {
    body = await res.json()
  } catch {
    throw new SourceError('bad_response')
  }
  return parseProductStats(body)
}

/** `GET <url>?from=YYYY-MM-DD&to=YYYY-MM-DD` with a bearer token that only that product knows. */
export function createProductSource(
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): ProductSource {
  const state: ProductState = {
    doFetch: opts.fetch ?? fetch,
    timeoutMs: opts.timeoutMs ?? 6_000,
  }
  return {
    stats: (url, token, range) => fetchStats(state, url, token, range),
  }
}
