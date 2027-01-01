import type { Day } from '../day.ts'
import type { Range } from '../range.ts'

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
