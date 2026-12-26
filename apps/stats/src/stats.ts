import { OpError } from '@wefaber/codemode'
import type { Cache } from './cache.ts'
import type { Site } from './config.ts'
import {
  addDays,
  inRange,
  lastDays,
  maxDay,
  minDay,
  previousRange,
  spanDays,
  toDay,
  type Day,
  type Range,
} from './dates.ts'
import {
  errorKind,
  SourceError,
  type ProductSource,
  type ProductStats,
  type Release,
  type SearchDay,
  type SearchSource,
  type SeoReport,
  type SeoSource,
  type TrafficDay,
  type TrafficSource,
} from './sources/types.ts'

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

export type Sources = {
  search: SearchSource | null
  traffic: TrafficSource | null
  seo: SeoSource
  product: ProductSource
}

/** `from` and `to` are the two values compared: previous period and this one, or release A and release B. */
export type Delta = {
  from: number | null
  to: number | null
  change: number | null
  changePct: number | null
}

export type Failure = { ok: false; error: SourceError['kind'] }
type Section<T> = ({ ok: true } & T) | Failure

const round = (v: number, digits = 2) => {
  const f = 10 ** digits
  return Math.round(v * f) / f
}

export function delta(from: number | null, to: number | null): Delta {
  if (from === null || to === null)
    return { from, to, change: null, changePct: null }
  return {
    from: round(from, 4),
    to: round(to, 4),
    change: round(to - from, 4),
    changePct: from === 0 ? null : round(((to - from) / from) * 100, 1),
  }
}

type SearchTotals = {
  clicks: number
  impressions: number
  ctr: number | null
  position: number | null
}

/** CTR from the sums and an impression-weighted position, as Search Console's own totals do. */
export function searchTotals(days: readonly SearchDay[]): SearchTotals {
  let clicks = 0
  let impressions = 0
  let weighted = 0
  for (const d of days) {
    clicks += d.clicks
    impressions += d.impressions
    weighted += d.position * d.impressions
  }
  return {
    clicks,
    impressions,
    ctr: impressions ? round(clicks / impressions, 4) : null,
    position: impressions ? round(weighted / impressions, 2) : null,
  }
}

type TrafficTotals = {
  requests: number
  visits: number | null
  pageViews: number | null
  bytes: number
}

export function trafficTotals(days: readonly TrafficDay[]): TrafficTotals {
  const sum = (k: 'visits' | 'pageViews') =>
    days.some((d) => d[k] !== null)
      ? days.reduce((a, d) => a + (d[k] ?? 0), 0)
      : null
  return {
    requests: days.reduce((a, d) => a + d.requests, 0),
    visits: sum('visits'),
    pageViews: sum('pageViews'),
    bytes: days.reduce((a, d) => a + d.bytes, 0),
  }
}

async function section<T>(load: () => Promise<T>): Promise<Section<T>> {
  try {
    return { ok: true, ...(await load()) }
  } catch (err) {
    return { ok: false, error: errorKind(err) }
  }
}

const notConfigured = (): Failure => ({ ok: false, error: 'not_configured' })

export type SectionName = 'search' | 'traffic' | 'seo' | 'product'

export function createStats(opts: {
  sites: readonly Site[]
  sources: Sources
  cache: Cache
  now?: () => number
}) {
  const now = opts.now ?? Date.now
  const { sources, cache } = opts
  const today = () => toDay(now())

  function site(id: string): Site {
    const s = opts.sites.find((x) => x.id === id)
    if (!s)
      throw new OpError('NOT_FOUND', `no site "${id}" (see stats.sites.list)`)
    return s
  }

  const searchDaily = (s: Site, range: Range) =>
    cache.get(`gsc:daily:${s.id}:${range.from}:${range.to}`, TTL.search, () =>
      sources.search!.daily(s.gsc!.property, range),
    )
  const searchTop = (s: Site, range: Range, dim: 'query' | 'page') =>
    cache.get(`gsc:${dim}:${s.id}:${range.from}:${range.to}`, TTL.search, () =>
      sources.search!.top(s.gsc!.property, range, dim, 10),
    )
  const trafficDaily = (s: Site, range: Range) =>
    cache.get(`cf:${s.id}:${range.from}:${range.to}`, TTL.traffic, () =>
      sources.traffic!.daily(s.cloudflare!.zoneTag, s.cloudflare!.host, range),
    )
  const productStats = (s: Site, range: Range) => {
    const p = s.product
    if (!p?.token) throw new SourceError('not_configured')
    return cache.get(
      `product:${s.id}:${range.from}:${range.to}`,
      TTL.product,
      () => sources.product.stats(p.url, p.token!, range),
    )
  }
  const releasesOf = async (s: Site): Promise<Release[]> =>
    (await productStats(s, lastDays(today(), 1))).releases

  function searchSection(s: Site, days: number) {
    if (!s.gsc || !sources.search) return notConfigured()
    return section(async () => {
      const range = lastDays(addDays(today(), -GSC_LAG_DAYS), days)
      const prev = previousRange(range)
      const [daily, queries, pages] = await Promise.all([
        searchDaily(s, { from: prev.from, to: range.to }),
        searchTop(s, range, 'query'),
        searchTop(s, range, 'page'),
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
    })
  }

  function trafficSection(s: Site, days: number) {
    if (!s.cloudflare || !sources.traffic) return notConfigured()
    return section(async () => {
      const span = Math.min(days, CF_MAX_SPAN)
      const range = lastDays(addDays(today(), -1), span)
      const prev = previousRange(range)
      const prevKept = spanDays(prev.from, today()) <= CF_RETENTION_DAYS
      const [cur, before] = await Promise.all([
        trafficDaily(s, range),
        prevKept ? trafficDaily(s, prev).catch(() => null) : null,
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
    })
  }

  function seoSection(s: Site): Promise<Section<SeoReport>> {
    return section(() =>
      cache.get(`seo:${s.id}`, TTL.seo, () => sources.seo.check(s.url)),
    )
  }

  function productSection(s: Site, days: number) {
    if (!s.product) return notConfigured()
    return section(async () => {
      const t = today()
      const range = lastDays(addDays(t, -1), days)
      const prev = previousRange(range)
      const stats: ProductStats = await productStats(s, {
        from: prev.from,
        to: t,
      })
      const sum = (r: Range, k: 'accounts' | 'feedback') =>
        stats.daily
          .filter((d) => inRange(d.date, r))
          .reduce((a, d) => a + d[k], 0)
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
          accounts: delta(sum(prev, 'accounts'), sum(range, 'accounts')),
          feedback: delta(sum(prev, 'feedback'), sum(range, 'feedback')),
        },
        accountsTotal: stats.accounts?.total ?? null,
        feedbackOpen: stats.feedback?.open ?? null,
        feedbackTotal: stats.feedback?.total ?? null,
      }
    })
  }

  return {
    listSites() {
      return opts.sites.map((s) => ({
        id: s.id,
        name: s.name,
        url: s.url,
        sources: {
          search: !!s.gsc && !!sources.search,
          traffic: !!s.cloudflare && !!sources.traffic,
          seo: true,
          product: !!s.product?.token,
        },
      }))
    },

    async getSite(id: string, days: number, only?: readonly SectionName[]) {
      const s = site(id)
      const want = (n: SectionName) => !only?.length || only.includes(n)
      const skipped = { ok: false, error: 'not_requested' } as const
      const [search, traffic, seo, product] = await Promise.all([
        want('search') ? searchSection(s, days) : skipped,
        want('traffic') ? trafficSection(s, days) : skipped,
        want('seo') ? seoSection(s) : skipped,
        want('product') ? productSection(s, days) : skipped,
      ])
      return { site: s.id, url: s.url, days, search, traffic, seo, product }
    },

    async listReleases(id: string, limit: number) {
      const s = site(id)
      if (!s.product?.token)
        throw new OpError(
          'NOT_FOUND',
          `site "${id}" has no product source, so no releases`,
        )
      try {
        return (await releasesOf(s)).slice(0, limit)
      } catch (err) {
        if (err instanceof OpError) throw err
        throw new OpError('PRODUCT_UNAVAILABLE', `releases: ${errorKind(err)}`)
      }
    },

    async compare(
      id: string,
      fromVersion: string,
      toVersion: string | undefined,
      days: number,
    ) {
      const s = site(id)
      if (!s.product?.token)
        throw new OpError(
          'NOT_FOUND',
          `site "${id}" has no product source, so no releases`,
        )
      let releases: Release[]
      try {
        releases = [...(await releasesOf(s))].sort((a, b) =>
          a.date < b.date ? -1 : 1,
        )
      } catch (err) {
        throw new OpError('PRODUCT_UNAVAILABLE', `releases: ${errorKind(err)}`)
      }
      const find = (v: string) => {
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
      const a = find(fromVersion)
      const b = toVersion ? find(toVersion) : releases.length - 1
      if (b <= a)
        throw new OpError(
          'VALIDATION',
          '"to" must be a later release than "from"',
        )
      const t = today()
      const lastFull = addDays(t, -1)
      const notes: string[] = []

      const windowOf = (i: number): Range | null => {
        const r = releases[i]!
        const next = releases[i + 1]
        let end = minDay(addDays(r.date, days - 1), lastFull)
        if (next) end = minDay(end, addDays(next.date, -1))
        return end < r.date ? null : { from: r.date, to: end }
      }
      const wa = windowOf(a)
      const wb = windowOf(b)
      if (!wa || !wb) notes.push('a release has no full day of data yet')
      if (wa && wb && spanDays(wa.from, wa.to) !== spanDays(wb.from, wb.to))
        notes.push(
          'the two windows differ in length (a release came sooner): values are per-day averages',
        )

      const clip = (
        w: Range | null,
        min: Day | null,
        max: Day | null,
      ): Range | null => {
        if (!w) return null
        const from = min ? maxDay(w.from, min) : w.from
        const to = max ? minDay(w.to, max) : w.to
        return to < from ? null : { from, to }
      }
      const perDay = (v: number | null, w: Range | null) =>
        v === null || !w ? null : round(v / spanDays(w.from, w.to), 2)

      const searchPart = async () => {
        if (!s.gsc || !sources.search)
          return { ok: false, error: 'not_configured' } as Failure
        const max = addDays(t, -GSC_LAG_DAYS)
        const ra = clip(wa, null, max)
        const rb = clip(wb, null, max)
        if (!rb)
          notes.push(
            'Search Console has no final data yet for the newer release',
          )
        return section(async () => {
          const span = {
            from: (ra ?? rb)?.from ?? max,
            to: (rb ?? ra)?.to ?? max,
          }
          const daily = ra || rb ? await searchDaily(s, span) : []
          const tot = (w: Range | null) =>
            w ? searchTotals(daily.filter((d) => inRange(d.date, w))) : null
          const ta = tot(ra)
          const tb = tot(rb)
          return {
            windows: { from: ra, to: rb },
            metrics: {
              clicksPerDay: delta(
                perDay(ta?.clicks ?? null, ra),
                perDay(tb?.clicks ?? null, rb),
              ),
              impressionsPerDay: delta(
                perDay(ta?.impressions ?? null, ra),
                perDay(tb?.impressions ?? null, rb),
              ),
              ctr: delta(ta?.ctr ?? null, tb?.ctr ?? null),
              position: delta(ta?.position ?? null, tb?.position ?? null),
            },
          }
        })
      }

      const trafficPart = async () => {
        if (!s.cloudflare || !sources.traffic)
          return { ok: false, error: 'not_configured' } as Failure
        const min = addDays(t, -(CF_RETENTION_DAYS - 1))
        const ra = clip(wa, min, lastFull)
        const rb = clip(wb, min, lastFull)
        if (wa && !ra)
          notes.push(
            `Cloudflare keeps ${CF_RETENTION_DAYS} days, so the older release has no traffic data`,
          )
        else if (wa && ra && ra.from !== wa.from)
          notes.push(
            `Cloudflare keeps ${CF_RETENTION_DAYS} days, so the older release's traffic covers only part of its window`,
          )
        return section(async () => {
          const [da, db] = await Promise.all([
            ra ? trafficDaily(s, ra) : null,
            rb ? trafficDaily(s, rb) : null,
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
        })
      }

      const productPart = () =>
        section(async () => {
          if (!wa && !wb) throw new SourceError('out_of_range')
          const span = { from: (wa ?? wb)!.from, to: (wb ?? wa)!.to }
          const stats = await productStats(s, span)
          const sum = (w: Range | null, k: 'accounts' | 'feedback') =>
            w
              ? stats.daily
                  .filter((d) => inRange(d.date, w))
                  .reduce((x, d) => x + d[k], 0)
              : null
          return {
            windows: { from: wa, to: wb },
            metrics: {
              accountsPerDay: delta(
                perDay(sum(wa, 'accounts'), wa),
                perDay(sum(wb, 'accounts'), wb),
              ),
              feedbackPerDay: delta(
                perDay(sum(wa, 'feedback'), wa),
                perDay(sum(wb, 'feedback'), wb),
              ),
            },
          }
        })

      const [search, traffic, product] = await Promise.all([
        searchPart(),
        trafficPart(),
        productPart(),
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
    },
  }
}

export type Stats = ReturnType<typeof createStats>
