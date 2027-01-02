import { addDays, spanDays, type Day } from './day.ts'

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
