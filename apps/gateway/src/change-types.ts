import type { Deprecation } from '@wefaber/codemode'

/** The shapes of the catalog change log (SPEC §10): kinds, stored and public changes, and the bounds. */

export const CHANGE_KINDS = [
  'added',
  'deprecated',
  'undeprecated',
  'removed',
] as const
export type ChangeKind = (typeof CHANGE_KINDS)[number]

/** One recorded change, as stored. `at` is epoch ms. */
export type Change = {
  product: string
  op: string
  scope: string
  kind: ChangeKind
  /** Product version that brought the change. */
  version: string
  /** The mark, for `deprecated`; the last one on record, for `removed`. */
  deprecated: Deprecation | null
  at: number
}

/** A change as agents and apps see it: dates as `YYYY-MM-DD`, empty fields left out. */
export type PublicChange = {
  at: string
  product: string
  op: string
  kind: ChangeKind
  version: string
} & Deprecation

/** An operation counts as `new` in `search` and in the `initialize` notice for this long after it was added. */
export const NEW_FOR_MS = 14 * 86_400_000
/** `spec.changes` keeps the newest entries only: enough for "what changed lately", bounded for the sandbox. */
export const MAX_CHANGES = 200
/** At most this many operation names in the `initialize` notice; the rest are counted. */

/** `YYYY-MM-DD` of an epoch-ms instant, the change log's public date shape. */
export const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
