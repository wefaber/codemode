import { isDay } from '../dates.ts'
import {
  SourceError,
  statusError,
  type ProductDay,
  type ProductSource,
  type ProductStats,
  type Release,
} from './types.ts'

const MAX_RELEASES = 200
const MAX_DAYS = 400

const count = (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null

/**
 * Checks a product's answer against the contract and keeps only the documented fields, so nothing extra a product
 * returns (by mistake or not) reaches the agent.
 */
export function parseProductStats(body: unknown): ProductStats {
  if (!body || typeof body !== 'object') throw new SourceError('bad_response')
  const b = body as Record<string, unknown>
  const version =
    typeof b.version === 'string' && b.version.length <= 40 ? b.version : null
  const releases: Release[] = []
  if (Array.isArray(b.releases))
    for (const r of b.releases.slice(0, MAX_RELEASES)) {
      const rel = r as Record<string, unknown>
      if (
        typeof rel?.version !== 'string' ||
        rel.version.length > 40 ||
        typeof rel.date !== 'string' ||
        !isDay(rel.date)
      )
        continue
      releases.push({
        version: rel.version,
        date: rel.date,
        title: typeof rel.title === 'string' ? rel.title.slice(0, 160) : null,
      })
    }
  const daily: ProductDay[] = []
  if (Array.isArray(b.daily))
    for (const d of b.daily.slice(0, MAX_DAYS)) {
      const day = d as Record<string, unknown>
      if (typeof day?.date !== 'string' || !isDay(day.date)) continue
      daily.push({
        date: day.date,
        accounts: count(day.accounts) ?? 0,
        feedback: count(day.feedback) ?? 0,
      })
    }
  const fb = b.feedback as Record<string, unknown> | undefined
  const open = count(fb?.open)
  const total = count(fb?.total)
  const acc = b.accounts as Record<string, unknown> | undefined
  const accTotal = count(acc?.total)
  releases.sort((a, c) => (a.date === c.date ? 0 : a.date < c.date ? 1 : -1))
  daily.sort((a, c) => (a.date < c.date ? -1 : 1))
  return {
    version,
    releases,
    daily,
    feedback: open !== null && total !== null ? { open, total } : null,
    accounts: accTotal !== null ? { total: accTotal } : null,
  }
}

/** `GET <url>?from=YYYY-MM-DD&to=YYYY-MM-DD` with a bearer token that only that product knows. */
export function createProductSource(
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): ProductSource {
  const doFetch = opts.fetch ?? fetch
  const timeoutMs = opts.timeoutMs ?? 6_000
  return {
    async stats(url, token, range) {
      const u = new URL(url)
      u.searchParams.set('from', range.from)
      u.searchParams.set('to', range.to)
      const res = await doFetch(u, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) throw statusError(res.status)
      let body: unknown
      try {
        body = await res.json()
      } catch {
        throw new SourceError('bad_response')
      }
      return parseProductStats(body)
    },
  }
}
