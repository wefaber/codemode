import type { SearchDay } from './sources/search-types.ts'
import type { TrafficDay } from './sources/traffic-types.ts'

/** `from` and `to` are the two values compared: previous period and this one, or release A and release B. */
export type Delta = {
  from: number | null
  to: number | null
  change: number | null
  changePct: number | null
}

export const round = (v: number, digits = 2) => {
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

export type SearchTotals = {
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

export type TrafficTotals = {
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
