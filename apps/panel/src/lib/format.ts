export const LOCALE = 'es-AR'

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toLocaleString(LOCALE, { maximumFractionDigits: v < 10 ? 1 : 0 })} ${units[i]}`
}

export function ms(n: number | null): string {
  if (n === null) return '—'
  if (n < 1000) return `${Math.round(n)} ms`
  return `${(n / 1000).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} s`
}

const RELATIVE_UNITS: [number, number, string][] = [
  [60_000, 1000, 's'],
  [3_600_000, 60_000, 'min'],
  [86_400_000, 3_600_000, 'h'],
  [Infinity, 86_400_000, 'd'],
]

const relativeUnit = (abs: number): [number, string] => {
  const [, divisor, unit] =
    RELATIVE_UNITS.find(([limit]) => abs < limit) ??
    (RELATIVE_UNITS[RELATIVE_UNITS.length - 1] as [number, number, string])
  return [Math.round(abs / divisor), unit]
}

/** "hace 3 min", "en 2 d": short, for lists. */
export function relative(at: number, now: number): string {
  const diff = at - now
  const [value, unit] = relativeUnit(Math.abs(diff))
  if (unit === 's' && value < 5) return 'recién'
  return diff < 0 ? `hace ${value} ${unit}` : `en ${value} ${unit}`
}

export function duration(n: number): string {
  const min = Math.floor(n / 60_000)
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 48) return `${h} h ${min % 60} min`
  return `${Math.floor(h / 24)} d ${h % 24} h`
}

export const percent = (r: number) =>
  `${(r * 100).toLocaleString(LOCALE, { maximumFractionDigits: r > 0 && r < 0.1 ? 1 : 0 })} %`

export const count = (n: number) => n.toLocaleString(LOCALE)

/** Share of a budget used, 0..1+, and the tone it deserves. */
export function usage(
  used: number,
  limit: number,
): { share: number; tone: 'ok' | 'high' | 'full' } {
  const share = limit > 0 ? used / limit : 0
  return { share, tone: share >= 1 ? 'full' : share >= 0.8 ? 'high' : 'ok' }
}
