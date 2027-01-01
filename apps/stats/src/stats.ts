import { OpError } from '@wefaber/codemode'
import type { Cache } from './cache.ts'
import type { Site } from './config.ts'
import { addDays, maxDay, minDay, spanDays, toDay, type Day } from './day.ts'
import { inRange, lastDays, previousRange, type Range } from './range.ts'
import { errorKind, SourceError } from './sources/errors.ts'
import type { ProductStats, Release } from './sources/product-types.ts'
import type { SearchDay } from './sources/search-types.ts'
import type { SeoReport } from './sources/seo-types.ts'
import {
  delta,
  round,
  searchTotals,
  trafficTotals,
  type SearchTotals,
} from './stats-totals.ts'
import type { Failure, SectionName, Sources } from './stats-types.ts'

/** Search Console's final data trails by about 2 to 3 days; the last days read as a false drop. */
export const GSC_LAG_DAYS = 3
/** Cloudflare keeps per-host (adaptive) data 31 days on every plan, and one query spans at most 30 days. */
export const CF_RETENTION_DAYS = 31
export const CF_MAX_SPAN = 30

const HOUR = 3_600_000
export const TTL = {
  search: 6 * HOUR,
  seo: 6 * HOUR,
  traffic: HOUR,
  product: 10 * 60_000,
} as const

type Section<T> = ({ ok: true } & T) | Failure

type State = {
  sites: readonly Site[]
  sources: Sources
  cache: Cache
  now: () => number
}

async function section<T>(load: () => Promise<T>): Promise<Section<T>> {
  try {
    return { ok: true, ...(await load()) }
  } catch (err) {
    return { ok: false, error: errorKind(err) }
  }
}

const notConfigured = (): Failure => ({ ok: false, error: 'not_configured' })

const todayOf = (state: State) => toDay(state.now())

function siteOf(state: State, id: string): Site {
  const s = state.sites.find((x) => x.id === id)
  if (!s)
    throw new OpError('NOT_FOUND', `no site "${id}" (see stats.sites.list)`)
  return s
}

const searchDaily = (state: State, s: Site, range: Range) =>
  state.cache.get(
    `gsc:daily:${s.id}:${range.from}:${range.to}`,
    TTL.search,
    () => state.sources.search!.daily(s.gsc!.property, range),
  )

const searchTop = (
  state: State,
  s: Site,
  range: Range,
  dim: 'query' | 'page',
) =>
  state.cache.get(
    `gsc:${dim}:${s.id}:${range.from}:${range.to}`,
    TTL.search,
    () => state.sources.search!.top(s.gsc!.property, range, dim, 10),
  )

const trafficDaily = (state: State, s: Site, range: Range) =>
  state.cache.get(`cf:${s.id}:${range.from}:${range.to}`, TTL.traffic, () =>
    state.sources.traffic!.daily(
      s.cloudflare!.zoneTag,
      s.cloudflare!.host,
      range,
    ),
  )

function productStats(state: State, s: Site, range: Range) {
  const p = s.product
  if (!p?.token) throw new SourceError('not_configured')
  return state.cache.get(
    `product:${s.id}:${range.from}:${range.to}`,
    TTL.product,
    () => state.sources.product.stats(p.url, p.token!, range),
  )
}

const releasesOf = async (state: State, s: Site): Promise<Release[]> =>
  (await productStats(state, s, lastDays(todayOf(state), 1))).releases

const sumProductDay = (
  stats: ProductStats,
  r: Range,
  k: 'accounts' | 'feedback',
) => stats.daily.filter((d) => inRange(d.date, r)).reduce((a, d) => a + d[k], 0)

const sumProductDayOrNull = (
  stats: ProductStats,
  w: Range | null,
  k: 'accounts' | 'feedback',
): number | null => (w ? sumProductDay(stats, w, k) : null)

async function loadSearch(state: State, s: Site, days: number) {
  const range = lastDays(addDays(todayOf(state), -GSC_LAG_DAYS), days)
  const prev = previousRange(range)
  const [daily, queries, pages] = await Promise.all([
    searchDaily(state, s, { from: prev.from, to: range.to }),
    searchTop(state, s, range, 'query'),
    searchTop(state, s, range, 'page'),
  ])
  const cur = searchTotals(daily.filter((d) => inRange(d.date, range)))
  const before = searchTotals(daily.filter((d) => inRange(d.date, prev)))
  return {
    range,
    previousRange: prev,
    totals: cur,
    metrics: {
      clicks: delta(before.clicks, cur.clicks),
      impressions: delta(before.impressions, cur.impressions),
      ctr: delta(before.ctr, cur.ctr),
      position: delta(before.position, cur.position),
    },
    topQueries: queries,
    topPages: pages,
  }
}

function searchSection(state: State, s: Site, days: number) {
  if (!s.gsc || !state.sources.search) return notConfigured()
  return section(() => loadSearch(state, s, days))
}

async function loadTraffic(state: State, s: Site, days: number) {
  const span = Math.min(days, CF_MAX_SPAN)
  const range = lastDays(addDays(todayOf(state), -1), span)
  const prev = previousRange(range)
  const prevKept = spanDays(prev.from, todayOf(state)) <= CF_RETENTION_DAYS
  const [cur, before] = await Promise.all([
    trafficDaily(state, s, range),
    prevKept ? trafficDaily(state, s, prev).catch(() => null) : null,
  ])
  const t = trafficTotals(cur)
  const b = before ? trafficTotals(before) : null
  return {
    range,
    previousRange: b ? prev : null,
    scope: s.cloudflare!.host ? `host ${s.cloudflare!.host}` : 'whole zone',
    clampedTo: span < days ? span : null,
    totals: t,
    metrics: {
      requests: delta(b?.requests ?? null, t.requests),
      visits: delta(b?.visits ?? null, t.visits),
      pageViews: delta(b?.pageViews ?? null, t.pageViews),
    },
  }
}

function trafficSection(state: State, s: Site, days: number) {
  if (!s.cloudflare || !state.sources.traffic) return notConfigured()
  return section(() => loadTraffic(state, s, days))
}

function seoSection(state: State, s: Site): Promise<Section<SeoReport>> {
  return section(() =>
    state.cache.get(`seo:${s.id}`, TTL.seo, () =>
      state.sources.seo.check(s.url),
    ),
  )
}

async function loadProduct(state: State, s: Site, days: number) {
  const t = todayOf(state)
  const range = lastDays(addDays(t, -1), days)
  const prev = previousRange(range)
  const stats: ProductStats = await productStats(state, s, {
    from: prev.from,
    to: t,
  })
  const todayRow = stats.daily.find((d) => d.date === t)
  return {
    range,
    previousRange: prev,
    version: stats.version,
    latestRelease: stats.releases[0] ?? null,
    today: {
      accounts: todayRow?.accounts ?? 0,
      feedback: todayRow?.feedback ?? 0,
    },
    metrics: {
      accounts: delta(
        sumProductDay(stats, prev, 'accounts'),
        sumProductDay(stats, range, 'accounts'),
      ),
      feedback: delta(
        sumProductDay(stats, prev, 'feedback'),
        sumProductDay(stats, range, 'feedback'),
      ),
    },
    accountsTotal: stats.accounts?.total ?? null,
    feedbackOpen: stats.feedback?.open ?? null,
    feedbackTotal: stats.feedback?.total ?? null,
  }
}

function productSection(state: State, s: Site, days: number) {
  if (!s.product) return notConfigured()
  return section(() => loadProduct(state, s, days))
}

function listSites(state: State) {
  return state.sites.map((s) => ({
    id: s.id,
    name: s.name,
    url: s.url,
    sources: {
      search: !!s.gsc && !!state.sources.search,
      traffic: !!s.cloudflare && !!state.sources.traffic,
      seo: true,
      product: !!s.product?.token,
    },
  }))
}

async function getSite(
  state: State,
  id: string,
  days: number,
  only?: readonly SectionName[],
) {
  const s = siteOf(state, id)
  const want = (n: SectionName) => !only?.length || only.includes(n)
  const skipped = { ok: false, error: 'not_requested' } as const
  const [search, traffic, seo, product] = await Promise.all([
    want('search') ? searchSection(state, s, days) : skipped,
    want('traffic') ? trafficSection(state, s, days) : skipped,
    want('seo') ? seoSection(state, s) : skipped,
    want('product') ? productSection(state, s, days) : skipped,
  ])
  return { site: s.id, url: s.url, days, search, traffic, seo, product }
}

function requireProductSite(state: State, id: string): Site {
  const s = siteOf(state, id)
  if (!s.product?.token)
    throw new OpError(
      'NOT_FOUND',
      `site "${id}" has no product source, so no releases`,
    )
  return s
}

async function listReleases(state: State, id: string, limit: number) {
  const s = requireProductSite(state, id)
  try {
    return (await releasesOf(state, s)).slice(0, limit)
  } catch (err) {
    if (err instanceof OpError) throw err
    throw new OpError('PRODUCT_UNAVAILABLE', `releases: ${errorKind(err)}`)
  }
}

async function sortedReleases(state: State, s: Site): Promise<Release[]> {
  try {
    return [...(await releasesOf(state, s))].sort((a, b) =>
      a.date < b.date ? -1 : 1,
    )
  } catch (err) {
    throw new OpError('PRODUCT_UNAVAILABLE', `releases: ${errorKind(err)}`)
  }
}

function findRelease(releases: readonly Release[], v: string): number {
  const at = releases.findIndex(
    (r) => r.version === v || r.version === v.replace(/^v/, ''),
  )
  if (at < 0)
    throw new OpError(
      'NOT_FOUND',
      `no release "${v}" (see stats.releases.list)`,
    )
  return at
}

function releaseWindow(
  releases: readonly Release[],
  i: number,
  days: number,
  lastFull: Day,
): Range | null {
  const r = releases[i]!
  const next = releases[i + 1]
  let end = minDay(addDays(r.date, days - 1), lastFull)
  if (next) end = minDay(end, addDays(next.date, -1))
  return end < r.date ? null : { from: r.date, to: end }
}

function clipWindow(
  w: Range | null,
  min: Day | null,
  max: Day | null,
): Range | null {
  if (!w) return null
  const from = min ? maxDay(w.from, min) : w.from
  const to = max ? minDay(w.to, max) : w.to
  return to < from ? null : { from, to }
}

const perDay = (v: number | null, w: Range | null) =>
  v === null || !w ? null : round(v / spanDays(w.from, w.to), 2)

function searchTotalsInRange(daily: readonly SearchDay[], w: Range | null) {
  return w ? searchTotals(daily.filter((d) => inRange(d.date, w))) : null
}

type SearchMetric = 'clicks' | 'impressions' | 'ctr' | 'position'

const searchField = (t: SearchTotals | null, k: SearchMetric): number | null =>
  t?.[k] ?? null

const searchMetricDelta = (
  ta: SearchTotals | null,
  tb: SearchTotals | null,
  ra: Range | null,
  rb: Range | null,
  k: SearchMetric,
) => delta(perDay(searchField(ta, k), ra), perDay(searchField(tb, k), rb))

async function loadCompareSearch(
  state: State,
  s: Site,
  ra: Range | null,
  rb: Range | null,
  max: Day,
) {
  const span = {
    from: (ra ?? rb)?.from ?? max,
    to: (rb ?? ra)?.to ?? max,
  }
  const daily = ra || rb ? await searchDaily(state, s, span) : []
  const ta = searchTotalsInRange(daily, ra)
  const tb = searchTotalsInRange(daily, rb)
  return {
    windows: { from: ra, to: rb },
    metrics: {
      clicksPerDay: searchMetricDelta(ta, tb, ra, rb, 'clicks'),
      impressionsPerDay: searchMetricDelta(ta, tb, ra, rb, 'impressions'),
      ctr: delta(searchField(ta, 'ctr'), searchField(tb, 'ctr')),
      position: delta(searchField(ta, 'position'), searchField(tb, 'position')),
    },
  }
}

async function compareSearch(
  state: State,
  s: Site,
  wa: Range | null,
  wb: Range | null,
  t: Day,
  notes: string[],
) {
  if (!s.gsc || !state.sources.search)
    return { ok: false, error: 'not_configured' } as Failure
  const max = addDays(t, -GSC_LAG_DAYS)
  const ra = clipWindow(wa, null, max)
  const rb = clipWindow(wb, null, max)
  if (!rb)
    notes.push('Search Console has no final data yet for the newer release')
  return section(() => loadCompareSearch(state, s, ra, rb, max))
}

async function loadCompareTraffic(
  state: State,
  s: Site,
  ra: Range | null,
  rb: Range | null,
) {
  const [da, db] = await Promise.all([
    ra ? trafficDaily(state, s, ra) : null,
    rb ? trafficDaily(state, s, rb) : null,
  ])
  const ta = da ? trafficTotals(da) : null
  const tb = db ? trafficTotals(db) : null
  return {
    windows: { from: ra, to: rb },
    metrics: {
      requestsPerDay: delta(
        perDay(ta?.requests ?? null, ra),
        perDay(tb?.requests ?? null, rb),
      ),
      visitsPerDay: delta(
        perDay(ta?.visits ?? null, ra),
        perDay(tb?.visits ?? null, rb),
      ),
      pageViewsPerDay: delta(
        perDay(ta?.pageViews ?? null, ra),
        perDay(tb?.pageViews ?? null, rb),
      ),
    },
  }
}

async function compareTraffic(
  state: State,
  s: Site,
  wa: Range | null,
  wb: Range | null,
  t: Day,
  lastFull: Day,
  notes: string[],
) {
  if (!s.cloudflare || !state.sources.traffic)
    return { ok: false, error: 'not_configured' } as Failure
  const min = addDays(t, -(CF_RETENTION_DAYS - 1))
  const ra = clipWindow(wa, min, lastFull)
  const rb = clipWindow(wb, min, lastFull)
  if (wa && !ra)
    notes.push(
      `Cloudflare keeps ${CF_RETENTION_DAYS} days, so the older release has no traffic data`,
    )
  else if (wa && ra && ra.from !== wa.from)
    notes.push(
      `Cloudflare keeps ${CF_RETENTION_DAYS} days, so the older release's traffic covers only part of its window`,
    )
  return section(() => loadCompareTraffic(state, s, ra, rb))
}

async function loadCompareProduct(
  state: State,
  s: Site,
  wa: Range | null,
  wb: Range | null,
) {
  if (!wa && !wb) throw new SourceError('out_of_range')
  const span = { from: (wa ?? wb)!.from, to: (wb ?? wa)!.to }
  const stats = await productStats(state, s, span)
  return {
    windows: { from: wa, to: wb },
    metrics: {
      accountsPerDay: delta(
        perDay(sumProductDayOrNull(stats, wa, 'accounts'), wa),
        perDay(sumProductDayOrNull(stats, wb, 'accounts'), wb),
      ),
      feedbackPerDay: delta(
        perDay(sumProductDayOrNull(stats, wa, 'feedback'), wa),
        perDay(sumProductDayOrNull(stats, wb, 'feedback'), wb),
      ),
    },
  }
}

function compareProduct(
  state: State,
  s: Site,
  wa: Range | null,
  wb: Range | null,
) {
  return section(() => loadCompareProduct(state, s, wa, wb))
}

async function compare(
  state: State,
  id: string,
  fromVersion: string,
  toVersion: string | undefined,
  days: number,
) {
  const s = requireProductSite(state, id)
  const releases = await sortedReleases(state, s)
  const a = findRelease(releases, fromVersion)
  const b = toVersion ? findRelease(releases, toVersion) : releases.length - 1
  if (b <= a)
    throw new OpError('VALIDATION', '"to" must be a later release than "from"')
  const t = todayOf(state)
  const lastFull = addDays(t, -1)
  const notes: string[] = []
  const wa = releaseWindow(releases, a, days, lastFull)
  const wb = releaseWindow(releases, b, days, lastFull)
  if (!wa || !wb) notes.push('a release has no full day of data yet')
  if (wa && wb && spanDays(wa.from, wa.to) !== spanDays(wb.from, wb.to))
    notes.push(
      'the two windows differ in length (a release came sooner): values are per-day averages',
    )
  const [search, traffic, product] = await Promise.all([
    compareSearch(state, s, wa, wb, t, notes),
    compareTraffic(state, s, wa, wb, t, lastFull, notes),
    compareProduct(state, s, wa, wb),
  ])
  return {
    site: s.id,
    days,
    from: releases[a]!,
    to: releases[b]!,
    between: releases.slice(a + 1, b),
    search,
    traffic,
    product,
    notes,
  }
}

export function createStats(opts: {
  sites: readonly Site[]
  sources: Sources
  cache: Cache
  now?: () => number
}) {
  const state: State = {
    sites: opts.sites,
    sources: opts.sources,
    cache: opts.cache,
    now: opts.now ?? Date.now,
  }
  return {
    listSites: () => listSites(state),
    getSite: (id: string, days: number, only?: readonly SectionName[]) =>
      getSite(state, id, days, only),
    listReleases: (id: string, limit: number) => listReleases(state, id, limit),
    compare: (
      id: string,
      fromVersion: string,
      toVersion: string | undefined,
      days: number,
    ) => compare(state, id, fromVersion, toVersion, days),
  }
}

export type Stats = ReturnType<typeof createStats>
