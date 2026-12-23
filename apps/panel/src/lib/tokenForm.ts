const MAX_CALLS = 1_000_000
const MAX_BYTES = 1_099_511_627_776

export const labelError = (label: string): string | null => {
  if (!label.trim()) return 'Falta el nombre del agente'
  if (label.length > 80) return 'El nombre no puede pasar de 80 caracteres'
  return null
}

export const scopesError = (count: number): string | null =>
  count === 0 ? 'Elegí al menos un scope' : null

export const daysError = (value: string): string | null => {
  const days = Number(value)
  if (value.trim() && (!Number.isInteger(days) || days < 1 || days > 3650))
    return 'La duración va de 1 a 3650 días, o vacía para que no venza'
  return null
}

export const callsError = (value: string, tail: string): string | null => {
  const calls = Number(value)
  if (
    value.trim() &&
    (!Number.isInteger(calls) || calls < 1 || calls > MAX_CALLS)
  )
    return `Las llamadas por minuto van de 1 a 1000000, o vacío para ${tail}`
  return null
}

export const bytesError = (value: string, tail: string): string | null => {
  const bytes = Number(value)
  if (
    value.trim() &&
    (!Number.isInteger(bytes) || bytes < 1 || bytes > MAX_BYTES)
  )
    return `Los bytes por día van de 1 a 1099511627776, o vacío para ${tail}`
  return null
}
