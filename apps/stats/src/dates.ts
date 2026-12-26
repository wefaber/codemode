/** Calendar days as `YYYY-MM-DD` in UTC. Every source is asked and answered in these. */
export type Day = string

const DAY_MS = 86_400_000
const DAY = /^\d{4}-\d{2}-\d{2}$/

export function isDay(value: string): boolean {
  if (!DAY.test(value)) return false
  const t = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(t) && toDay(t) === value
}

export function toDay(ms: number): Day {
  return new Date(ms).toISOString().slice(0, 10)
}

export function addDays(day: Day, n: number): Day {
  return toDay(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS)
}

/** Days from `from` to `to`, both included. Zero or negative when `to` is before `from`. */
export function spanDays(from: Day, to: Day): number {
  return (
    Math.round(
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
        DAY_MS,
    ) + 1
  )
}

export function minDay(a: Day, b: Day): Day {
  return a < b ? a : b
}

export function maxDay(a: Day, b: Day): Day {
  return a > b ? a : b
}

export type Range = { from: Day; to: Day }

/** The `days` days that end on `end` (included). */
export function lastDays(end: Day, days: number): Range {
  return { from: addDays(end, -(days - 1)), to: end }
}

/** The range of the same length right before `range`. */
export function previousRange(range: Range): Range {
  const days = spanDays(range.from, range.to)
  return lastDays(addDays(range.from, -1), days)
}

export function inRange(day: Day, range: Range): boolean {
  return day >= range.from && day <= range.to
}
