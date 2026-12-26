import type { Database } from 'bun:sqlite'
import {
  allows,
  describeDeprecation,
  type Deprecation,
  type Scope,
  type Spec,
  type SpecOp,
} from '@wefaber/codemode'

/**
 * What the catalog tells agents about how it moves (SPEC §10): which operations were added, deprecated, brought
 * back or removed, and when. Recorded by `catalog publish` from the difference between the spec on record and the
 * new one, so nobody has to remember to write it.
 */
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
const NOTICE_NAMES = 6

export const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

const sameMark = (a: Deprecation | undefined, b: Deprecation | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

type Draft = Omit<Change, 'product' | 'version' | 'at'>

const diffOp = (before: SpecOp | undefined, after: SpecOp): Draft[] => {
  const base = { op: after.id, scope: after.scope }
  if (!before)
    return [{ ...base, kind: 'added', deprecated: after.deprecated ?? null }]
  if (sameMark(before.deprecated, after.deprecated)) return []
  if (after.deprecated)
    return [{ ...base, kind: 'deprecated', deprecated: after.deprecated }]
  return [{ ...base, kind: 'undeprecated', deprecated: null }]
}

/**
 * The changes between the spec on record and a new one. Nothing on record (a new product) means every operation
 * was added. A new mark on an op, or a changed sunset or replacement, is a `deprecated` change.
 */
export function diffSpecs(
  before: Spec | undefined,
  after: Spec,
  at: number,
): Change[] {
  const old = new Map((before?.ops ?? []).map((op) => [op.id, op]))
  const next = new Set(after.ops.map((op) => op.id))
  const drafts: Draft[] = after.ops.flatMap((op) => diffOp(old.get(op.id), op))
  for (const op of old.values())
    if (!next.has(op.id))
      drafts.push({
        op: op.id,
        scope: op.scope,
        kind: 'removed',
        deprecated: op.deprecated ?? null,
      })
  return drafts.map((d) => ({
    ...d,
    product: after.product,
    version: after.version,
    at,
  }))
}

type Row = {
  product: string
  op: string
  scope: string
  kind: ChangeKind
  version: string
  deprecated: string | null
  at: number
}

const toChange = (row: Row): Change => ({
  ...row,
  deprecated: row.deprecated
    ? (JSON.parse(row.deprecated) as Deprecation)
    : null,
})

export const toPublic = (c: Change): PublicChange => ({
  at: day(c.at),
  product: c.product,
  op: c.op,
  kind: c.kind,
  version: c.version,
  ...(c.kind === 'added' ? {} : (c.deprecated ?? {})),
})

export function createChangeLog(db: Database) {
  const insert = db.prepare(
    `INSERT INTO op_changes (product, op, scope, kind, version, deprecated, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  const since = db.prepare<Row, [number]>(
    `SELECT product, op, scope, kind, version, deprecated, at FROM op_changes WHERE at >= ? ORDER BY at, id`,
  )
  const added = db.prepare<{ product: string; op: string; at: number }, []>(
    `SELECT product, op, MAX(at) AS at FROM op_changes WHERE kind = 'added' GROUP BY product, op`,
  )
  return {
    record: (changes: readonly Change[]) => {
      for (const c of changes)
        insert.run(
          c.product,
          c.op,
          c.scope,
          c.kind,
          c.version,
          c.deprecated ? JSON.stringify(c.deprecated) : null,
          c.at,
        )
    },
    /** Changes at or after `from` (epoch ms) the scopes can see, oldest first. */
    since: (from: number, scopes: readonly string[]): Change[] =>
      since
        .all(from)
        .map(toChange)
        .filter((c) => allows(scopes, c.scope as Scope)),
    /** When each operation was last added, by `product.resource.verb`. Ops published before this log have none. */
    addedAt: (): Map<string, number> =>
      new Map(added.all().map((r) => [r.op, r.at])),
  }
}

export type ChangeLog = ReturnType<typeof createChangeLog>

const names = (ids: readonly string[]) => {
  const shown = ids.slice(0, NOTICE_NAMES).join(', ')
  const rest = ids.length - NOTICE_NAMES
  return rest > 0 ? `${shown} (+${rest} more)` : shown
}

const deprecatedLine = (ops: readonly SpecOp[]) => {
  const marked = ops.filter((op) => op.deprecated)
  if (marked.length === 0) return ''
  const shown = marked.slice(0, 3).map((op) => {
    const how = describeDeprecation(op.deprecated!)
    return how ? `${op.id} (${how})` : op.id
  })
  const rest = marked.length - shown.length
  return `Deprecated: ${shown.join('; ')}${rest > 0 ? `; +${rest} more` : ''}.`
}

/**
 * The short "what's new" line appended to the `initialize` instructions: operations added or removed in the last
 * two weeks and every operation currently deprecated, for what the token can see. Empty when nothing moved, so a
 * quiet catalog costs no tokens.
 */
export function noticeFor(
  recent: readonly Change[],
  ops: readonly SpecOp[],
  now: number,
): string {
  const current = new Set(ops.map((op) => op.id))
  const of = (kind: ChangeKind) => [
    ...new Set(
      recent
        .filter((c) => c.kind === kind && now - c.at < NEW_FOR_MS)
        .map((c) => c.op),
    ),
  ]
  const added = of('added').filter((id) => current.has(id))
  const removed = of('removed').filter((id) => !current.has(id))
  const lines = [
    added.length ? `New: ${names(added)}.` : '',
    removed.length ? `Removed: ${names(removed)}.` : '',
    deprecatedLine(ops),
  ].filter(Boolean)
  if (lines.length === 0) return ''
  return `What changed lately (details in \`spec.changes\`): ${lines.join(' ')}`
}
