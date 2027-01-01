import type { Day } from '../day.ts'
import type { Range } from '../range.ts'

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
