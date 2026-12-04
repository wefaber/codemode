const LOCALE = 'es-AR'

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

/** "hace 3 min", "en 2 d": short, for lists. */
export function relative(at: number, now: number): string {
  const diff = at - now
  const abs = Math.abs(diff)
  const [value, unit] =
    abs < 60_000
      ? [Math.round(abs / 1000), 's']
      : abs < 3_600_000
        ? [Math.round(abs / 60_000), 'min']
        : abs < 86_400_000
          ? [Math.round(abs / 3_600_000), 'h']
          : [Math.round(abs / 86_400_000), 'd']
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

export function dateTime(at: number): string {
  return new Date(at).toLocaleString(LOCALE, {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
}

export function time(at: number): string {
  return new Date(at).toLocaleTimeString(LOCALE, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
}

export function hourMinute(at: number): string {
  return new Date(at).toLocaleTimeString(LOCALE, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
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
