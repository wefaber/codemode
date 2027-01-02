import type { Database } from 'bun:sqlite'
import {
  allows,
  checkDeprecation,
  type Scope,
  type Spec,
  type SpecOp,
} from '@wefaber/codemode'
import {
  createChangeLog,
  diffSpecs,
  toPublic,
  type ChangeLog,
} from './changes.ts'
import {
  day,
  MAX_CHANGES,
  NEW_FOR_MS,
  type Change,
  type PublicChange,
} from './change-types.ts'

const PRODUCT = /^[a-z]+$/
const OP_ID = /^[a-z]+\.[a-z]+\.[a-z][a-zA-Z]*$/
const SCOPE = /^[a-z]+:(read|write|admin)$/
const SEMVER = /^(\d+)\.\d+\.\d+$/

export type ProductEntry = {
  product: string
  /** Major the gateway knows (SPEC R8). A product on another major is refused until the catalog accepts it. */
  major: number
  version: string
  /**
   * Base URL of the product; `/codemode/execute` hangs off it. Never shown to agents. May be a unix-socket URL
   * (`http://unix:/run/wefaber/<app>.sock`), called over the socket via Bun's fetch `unix` option.
   */
  url: string
  spec: Spec
}

/** An operation as `search` shows it: the spec plus when the gateway first saw it, when that is known. */
export type CatalogOp = SpecOp & {
  /** `YYYY-MM-DD` the operation was published. Absent for ops published before the change log existed. */
  addedAt?: string
  /** Added in the last two weeks. */
  new?: true
}

/**
 * What `search` receives: every visible operation in one flat list, per-product version and named types, and the
 * newest changes (added, deprecated, undeprecated, removed), oldest first.
 */
export type CatalogSpec = {
  products: Record<string, { version: string; types: Spec['types'] }>
  ops: CatalogOp[]
  changes: PublicChange[]
}

type Row = {
  product: string
  major: number
  version: string
  url: string
  spec: string
}

export const majorOf = (version: string): number | null => {
  const m = SEMVER.exec(version)
  return m ? Number(m[1]) : null
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const validateProduct = (product: unknown): string => {
  if (typeof product !== 'string' || !PRODUCT.test(product))
    throw new Error('spec.product must be lowercase letters only')
  return product
}

const validateVersion = (version: unknown): string => {
  if (typeof version !== 'string' || majorOf(version) === null)
    throw new Error('spec.version must be semver (x.y.z)')
  return version
}

const validateOpId = (
  op: Record<string, unknown>,
  product: string,
  seen: Set<string>,
): string => {
  const { id } = op
  if (typeof id !== 'string' || !OP_ID.test(id))
    throw new Error(`invalid op id ${JSON.stringify(id)}`)
  if (!id.startsWith(`${product}.`))
    throw new Error(`${id} does not belong to product "${product}"`)
  if (seen.has(id)) throw new Error(`duplicate op ${id}`)
  seen.add(id)
  return id
}

const validateOpShape = (
  id: string,
  op: Record<string, unknown>,
  product: string,
): void => {
  const { scope, summary } = op
  if (
    typeof scope !== 'string' ||
    !SCOPE.test(scope) ||
    scope.split(':')[0] !== product
  )
    throw new Error(`${id}: invalid scope ${JSON.stringify(scope)}`)
  if (typeof summary !== 'string') throw new Error(`${id}: missing summary`)
  if (!isObject(op.input) || !isObject(op.output))
    throw new Error(`${id}: input and output must be schemas`)
  if (op.deprecated !== undefined) checkDeprecation(id, op.deprecated)
}

const validateOp = (op: unknown, product: string, seen: Set<string>): void => {
  if (!isObject(op)) throw new Error('every op must be an object')
  const id = validateOpId(op, product, seen)
  validateOpShape(id, op, product)
}

/** A replacement in the same product must exist in the same spec; one in another product may not be published yet. */
const validateReplacements = (product: string, ops: unknown[]) => {
  const ids = new Set(ops.map((op) => (op as SpecOp).id))
  for (const op of ops as SpecOp[]) {
    const to = op.deprecated?.replacedBy
    if (to?.startsWith(`${product}.`) && !ids.has(to))
      throw new Error(`${op.id}: deprecated.replacedBy ${to} does not exist`)
  }
}

/** Checks a published `spec.json`: the gateway builds code and routes from it, so a bad one must not get in. */
export function parseSpec(raw: unknown): Spec {
  if (!isObject(raw)) throw new Error('spec must be an object')
  const { product, version, ops, types } = raw
  const name = validateProduct(product)
  validateVersion(version)
  if (!Array.isArray(ops) || ops.length === 0)
    throw new Error('spec.ops must be a non-empty array')
  const seen = new Set<string>()
  for (const op of ops) validateOp(op, name, seen)
  validateReplacements(name, ops)
  if (!isObject(types)) throw new Error('spec.types must be an object')
  return raw as unknown as Spec
}

const unixSocketParts = (parsed: URL): boolean[] => [
  parsed.protocol === 'http:',
  parsed.hostname === 'unix',
  parsed.username === '',
  parsed.password === '',
  parsed.port === '',
  parsed.search === '',
  parsed.hash === '',
  parsed.pathname.startsWith('/'),
  parsed.pathname.endsWith('.sock'),
  !parsed.pathname.includes(':'),
]

const isUnixSocket = (parsed: URL) => unixSocketParts(parsed).every(Boolean)
const isHttp = (parsed: URL) => ['http:', 'https:'].includes(parsed.protocol)

const validateUrl = (url: string): URL => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`invalid url "${url}"`)
  }
  // A `unix` host only ever means the socket form above; anything else on that host is rejected, not
  // silently kept as a plain http URL.
  if (!isHttp(parsed) || (parsed.hostname === 'unix' && !isUnixSocket(parsed)))
    throw new Error('url must be http(s) or http://unix:/<socket>.sock')
  return parsed
}

const toEntry = (row: Row): ProductEntry => ({
  product: row.product,
  major: row.major,
  version: row.version,
  url: row.url,
  spec: JSON.parse(row.spec) as Spec,
})

type Statements = {
  db: Database
  upsert: ReturnType<Database['prepare']>
  one: ReturnType<Database['prepare']>
  changes: ChangeLog
  now: () => number
}

export type PublishOptions = {
  acceptMajor?: boolean
  /**
   * A product the gateway has never had counts as all-new in the change log (default). A restore turns it off:
   * replaying a manifest into an empty database would otherwise announce every operation as new. A product already
   * on record is always diffed.
   */
  announceNew?: boolean
}

/**
 * Publishes (or updates) a product. A different major than the one on record is refused unless `acceptMajor`:
 * agents code against the old shape (SPEC R8, §10).
 */
const publishProduct = (
  statements: Statements,
  raw: unknown,
  url: string,
  opts: PublishOptions = {},
): ProductEntry & { changes: Change[] } => {
  const spec = parseSpec(raw)
  validateUrl(url)
  const major = majorOf(spec.version)!
  const known = statements.one.get(spec.product) as Row | null
  if (known && known.major !== major && !opts.acceptMajor)
    throw new Error(
      `SPEC_MISMATCH: ${spec.product} is on major ${known.major}, this spec is ${spec.version}; pass --accept-major`,
    )
  const at = statements.now()
  const before = known ? (JSON.parse(known.spec) as Spec) : undefined
  const changes =
    before || opts.announceNew !== false ? diffSpecs(before, spec, at) : []
  // One transaction: the catalog and its change log never disagree.
  statements.db.transaction(() => {
    statements.upsert.run(
      spec.product,
      major,
      spec.version,
      url.replace(/\/+$/, ''),
      JSON.stringify(spec),
      at,
    )
    statements.changes.record(changes)
  })()
  return { ...toEntry(statements.one.get(spec.product) as Row), changes }
}

const visibleOps = (
  list: () => ProductEntry[],
  scopes: readonly string[],
): { product: ProductEntry; op: SpecOp }[] =>
  list().flatMap((product) =>
    product.spec.ops
      .filter((op) => allows(scopes, op.scope as Scope))
      .map((op) => ({ product, op })),
  )

const withAge = (op: SpecOp, at: number | undefined, now: number): CatalogOp =>
  at === undefined
    ? op
    : {
        ...op,
        addedAt: day(at),
        ...(now - at < NEW_FOR_MS ? { new: true } : {}),
      }

const visibleSpec = (
  list: () => ProductEntry[],
  changes: ChangeLog,
  now: number,
  scopes: readonly string[],
): CatalogSpec => {
  const spec: CatalogSpec = { products: {}, ops: [], changes: [] }
  const addedAt = changes.addedAt()
  for (const { product, op } of visibleOps(list, scopes)) {
    spec.products[product.product] ??= {
      version: product.version,
      types: product.spec.types,
    }
    spec.ops.push(withAge(op, addedAt.get(op.id), now))
  }
  spec.changes = changes.since(0, scopes).slice(-MAX_CHANGES).map(toPublic)
  return spec
}

export function createCatalog(db: Database, now: () => number = Date.now) {
  const upsert = db.prepare(
    `INSERT INTO products (product, major, version, url, spec, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(product) DO UPDATE SET major = excluded.major, version = excluded.version, url = excluded.url,
       spec = excluded.spec, updated_at = excluded.updated_at`,
  )
  const one = db.prepare<Row, [string]>(
    'SELECT product, major, version, url, spec FROM products WHERE product = ?',
  )
  const all = db.prepare<Row, []>(
    'SELECT product, major, version, url, spec FROM products ORDER BY product',
  )
  const list = () => all.all().map(toEntry)
  const visible = (scopes: readonly string[]) => visibleOps(list, scopes)
  const changes = createChangeLog(db)
  const statements: Statements = { db, upsert, one, changes, now }

  return {
    publish: (raw: unknown, url: string, opts: PublishOptions = {}) =>
      publishProduct(statements, raw, url, opts),
    get: (product: string) => {
      const row = one.get(product)
      return row ? toEntry(row) : undefined
    },
    list,
    visible,
    visibleSpec: (scopes: readonly string[]) =>
      visibleSpec(list, changes, now(), scopes),
    /** Changes the scopes can see at or after `from` (epoch ms), oldest first. */
    changesSince: (from: number, scopes: readonly string[]) =>
      changes.since(from, scopes),
  }
}

export type Catalog = ReturnType<typeof createCatalog>
