import type { Deprecation } from './types.ts'

const OP_ID = /^[a-z]+\.[a-z]+\.[a-z][a-zA-Z]*$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
/** Agents read `reason` on every search that returns the op: keep it to one line. */
export const MAX_DEPRECATION_REASON = 200

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Whether `day` is a real calendar day written as `YYYY-MM-DD`. */
export const isDay = (day: unknown): day is string =>
  typeof day === 'string' &&
  DAY.test(day) &&
  new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day

const checkReplacedBy = (id: string, value: unknown) => {
  if (value === undefined) return
  if (typeof value !== 'string' || !OP_ID.test(value))
    throw new Error(
      `${id}: deprecated.replacedBy must be product.resource.verb`,
    )
  if (value === id) throw new Error(`${id}: deprecated.replacedBy is itself`)
}

const checkSunset = (id: string, value: unknown) => {
  if (value !== undefined && !isDay(value))
    throw new Error(`${id}: deprecated.sunset must be a YYYY-MM-DD day`)
}

const checkReason = (id: string, value: unknown) => {
  if (value === undefined) return
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_DEPRECATION_REASON ||
    /[\r\n]/.test(value)
  )
    throw new Error(
      `${id}: deprecated.reason must be one line of 1-${MAX_DEPRECATION_REASON} characters`,
    )
}

const KEYS = new Set(['replacedBy', 'sunset', 'reason'])

/**
 * Checks a deprecation mark (SPEC §10). Used by `defineOp` and by the gateway on `catalog publish`, so a bad mark
 * fails at import time or is refused before it reaches agents.
 */
export function checkDeprecation(
  id: string,
  value: unknown,
): asserts value is Deprecation {
  if (!isObject(value)) throw new Error(`${id}: deprecated must be an object`)
  for (const key of Object.keys(value))
    if (!KEYS.has(key))
      throw new Error(`${id}: unknown field deprecated.${key}`)
  checkReplacedBy(id, value.replacedBy)
  checkSunset(id, value.sunset)
  checkReason(id, value.reason)
}

/** The ops of one product a deprecation points to must exist in it; another product's are the gateway's call. */
export function checkReplacements(
  product: string,
  ops: readonly { id: string; deprecated?: Deprecation }[],
): void {
  const ids = new Set(ops.map((op) => op.id))
  for (const op of ops) {
    const to = op.deprecated?.replacedBy
    if (to && to.startsWith(`${product}.`) && !ids.has(to))
      throw new Error(`${op.id}: deprecated.replacedBy ${to} does not exist`)
  }
}

/** One line for a model: `use x.y.z, until 2027-03-01: why`. Empty when the mark says nothing more. */
export function describeDeprecation(dep: Deprecation): string {
  const parts = [
    dep.replacedBy ? `use ${dep.replacedBy}` : '',
    dep.sunset ? `until ${dep.sunset}` : '',
  ].filter(Boolean)
  const head = parts.join(', ')
  if (!dep.reason) return head
  return head ? `${head}: ${dep.reason}` : dep.reason
}
