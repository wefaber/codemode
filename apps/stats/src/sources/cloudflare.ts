import type { Range } from '../range.ts'
import { SourceError, statusError } from './errors.ts'
import type { TrafficDay, TrafficSource } from './traffic-types.ts'

const GRAPHQL = 'https://api.cloudflare.com/client/v4/graphql'

// Per host: adaptive dataset, eyeball traffic only (no Cloudflare-internal or Worker subrequests).
const BY_HOST = `query ($zoneTag: string, $filter: ZoneHttpRequestsAdaptiveGroupsFilter_InputObject) {
  viewer {
    zones(filter: { zoneTag: $zoneTag }) {
      httpRequestsAdaptiveGroups(limit: 100, filter: $filter, orderBy: [date_ASC]) {
        count
        dimensions { date }
        sum { visits edgeResponseBytes }
      }
    }
  }
}`

// Whole zone: daily rollups, which also carry page views and unique visitors.
const BY_ZONE = `query ($zoneTag: string, $filter: ZoneHttpRequests1dGroupsFilter_InputObject) {
  viewer {
    zones(filter: { zoneTag: $zoneTag }) {
      httpRequests1dGroups(limit: 100, filter: $filter, orderBy: [date_ASC]) {
        dimensions { date }
        sum { requests pageViews bytes }
        uniq { uniques }
      }
    }
  }
}`

type Gql = {
  data?: {
    viewer?: { zones?: Record<string, unknown[]>[] }
  } | null
  errors?: { message?: string }[] | null
}

const n = (v: unknown) => {
  if (typeof v !== 'number' || !Number.isFinite(v))
    throw new SourceError('bad_response')
  return v
}

type CloudflareState = {
  token: string
  doFetch: typeof fetch
  timeoutMs: number
}

const filterFor = (host: string | null, range: Range) =>
  host
    ? {
        date_geq: range.from,
        date_leq: range.to,
        clientRequestHTTPHost: host,
        requestSource: 'eyeball',
      }
    : { date_geq: range.from, date_leq: range.to }

/** Cloudflare answers 200 with an error when the range is past the plan's retention or too wide. */
function throwForErrors(body: Gql): void {
  if (!body.errors?.length) return
  const msg = body.errors.map((e) => e.message ?? '').join(' ')
  if (/limit|range|retention|older|too far/i.test(msg))
    throw new SourceError('out_of_range')
  if (/auth|permission|access/i.test(msg)) throw new SourceError('unauthorized')
  throw new SourceError('upstream_error')
}

type Group = {
  count?: unknown
  dimensions?: { date?: unknown }
  sum?: Record<string, unknown>
  uniq?: Record<string, unknown>
}

function dateOf(group: Group): string {
  const date = group.dimensions?.date
  if (typeof date !== 'string') throw new SourceError('bad_response')
  return date
}

function hostDay(group: Group): TrafficDay {
  return {
    date: dateOf(group),
    requests: n(group.count),
    visits: n(group.sum?.visits),
    pageViews: null,
    uniques: null,
    bytes: n(group.sum?.edgeResponseBytes),
  }
}

function zoneDay(group: Group): TrafficDay {
  return {
    date: dateOf(group),
    requests: n(group.sum?.requests),
    visits: null,
    pageViews: n(group.sum?.pageViews),
    uniques: n(group.uniq?.uniques),
    bytes: n(group.sum?.bytes),
  }
}

const dayOf = (g: unknown, host: string | null): TrafficDay =>
  host ? hostDay(g as Group) : zoneDay(g as Group)

async function fetchGroups(
  state: CloudflareState,
  zoneTag: string,
  host: string | null,
  range: Range,
): Promise<unknown[]> {
  const res = await state.doFetch(GRAPHQL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${state.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      query: host ? BY_HOST : BY_ZONE,
      variables: { zoneTag, filter: filterFor(host, range) },
    }),
    signal: AbortSignal.timeout(state.timeoutMs),
  })
  if (!res.ok) throw statusError(res.status)
  const body = (await res.json()) as Gql
  throwForErrors(body)
  const zone = body.data?.viewer?.zones?.[0]
  if (!zone) throw new SourceError('bad_response')
  const groups =
    zone[host ? 'httpRequestsAdaptiveGroups' : 'httpRequests1dGroups']
  if (!Array.isArray(groups)) throw new SourceError('bad_response')
  return groups
}

/**
 * Cloudflare GraphQL Analytics with an API token (Zone > Analytics > Read). One query per range; the caller keeps
 * ranges within 30 days, which is what one adaptive query may span. Budget: 300 queries per 5 minutes per account.
 */
export function createCloudflareSource(opts: {
  token: string
  fetch?: typeof fetch
  timeoutMs?: number
}): TrafficSource {
  const state: CloudflareState = {
    token: opts.token,
    doFetch: opts.fetch ?? fetch,
    timeoutMs: opts.timeoutMs ?? 6_000,
  }
  return {
    daily: async (zoneTag, host, range) =>
      (await fetchGroups(state, zoneTag, host, range)).map((g) =>
        dayOf(g, host),
      ),
  }
}
