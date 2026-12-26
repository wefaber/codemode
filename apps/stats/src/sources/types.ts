import type { Day, Range } from '../dates.ts'

/** One day of Search Console data for a property. `position` is Google's average for that day. */
export type SearchDay = {
  date: Day
  clicks: number
  impressions: number
  ctr: number
  position: number
}

export type SearchRow = {
  key: string
  clicks: number
  impressions: number
  ctr: number
  position: number
}

export type SearchSource = {
  daily(property: string, range: Range): Promise<SearchDay[]>
  top(
    property: string,
    range: Range,
    dimension: 'query' | 'page',
    limit: number,
  ): Promise<SearchRow[]>
}

/**
 * One day of Cloudflare traffic. `visits` comes from the per-host (adaptive) dataset, `pageViews` and `uniques` from the
 * zone dataset; the other one is null.
 */
export type TrafficDay = {
  date: Day
  requests: number
  visits: number | null
  pageViews: number | null
  uniques: number | null
  bytes: number
}

export type TrafficSource = {
  daily(
    zoneTag: string,
    host: string | null,
    range: Range,
  ): Promise<TrafficDay[]>
}

export type SeoReport = {
  checkedAt: string
  url: string
  status: number
  responseMs: number
  https: boolean
  title: string | null
  titleLength: number
  description: string | null
  descriptionLength: number
  canonical: string | null
  lang: string | null
  h1Count: number
  noindex: boolean
  openGraph: boolean
  structuredData: boolean
  robots: { found: boolean; blocksAll: boolean; sitemaps: number }
  sitemap: { url: string | null; found: boolean; urls: number | null }
  issues: string[]
}

export type SeoSource = {
  check(url: string): Promise<SeoReport>
}

export type Release = { version: string; date: Day; title: string | null }

export type ProductDay = { date: Day; accounts: number; feedback: number }

/** What a product's stats endpoint answers (see README: "Product source contract"). Aggregates only. */
export type ProductStats = {
  version: string | null
  releases: Release[]
  daily: ProductDay[]
  feedback: { open: number; total: number } | null
  accounts: { total: number } | null
}

export type ProductSource = {
  stats(url: string, token: string, range: Range): Promise<ProductStats>
}

/** A failure a section can report without leaking upstream text. */
export class SourceError extends Error {
  constructor(
    readonly kind:
      | 'not_configured'
      | 'timeout'
      | 'unauthorized'
      | 'rate_limited'
      | 'upstream_error'
      | 'bad_response'
      | 'out_of_range'
      | 'not_requested',
    message?: string,
  ) {
    super(message ?? kind)
    this.name = 'SourceError'
  }
}

/** Maps a thrown value to the kind the section reports. Anything unknown is `upstream_error`. */
export function errorKind(err: unknown): SourceError['kind'] {
  if (err instanceof SourceError) return err.kind
  const name = (err as Error)?.name
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout'
  return 'upstream_error'
}

/** Status code to kind, for fetch-based sources. */
export function statusError(status: number): SourceError {
  if (status === 401 || status === 403) return new SourceError('unauthorized')
  if (status === 429) return new SourceError('rate_limited')
  return new SourceError('upstream_error', `HTTP ${status}`)
}
