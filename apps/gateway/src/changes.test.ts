import { afterEach, describe, expect, test } from 'bun:test'
import { Type } from '@sinclair/typebox'
import {
  buildSpec,
  createRegistry,
  defineOp,
  DEFAULT_LIMITS,
  type Deprecation,
  type Registry,
  type Spec,
} from '@wefaber/codemode'
import {
  createLimiter,
  createWcmHandler,
  DEFAULT_LIMITER,
  verifyIdentity,
} from '@wefaber/codemode-mcp'
import { createQuickJsSandbox } from '@wefaber/codemode-sandbox-quickjs'
import { diffSpecs, noticeFor } from './changes.ts'
import { NEW_FOR_MS } from './change-types.ts'
import { createCatalog, parseSpec } from './catalog.ts'
import type { GatewayConfig } from './config.ts'
import { openDb } from './db.ts'
import { createGateway } from './gateway.ts'
import { applyManifest, buildManifest } from './manifest.ts'
import { createTokenStore } from './tokens.ts'

const SECRET = 'c'.repeat(40)
const DAY = 86_400_000
const T0 = Date.parse('2026-12-01T12:00:00Z')

type Ctx = { notes: string[] }
const Note = Type.Object({ id: Type.String(), text: Type.String() })
const empty = Type.Object({}, { additionalProperties: false })

const listOp = (deprecated?: Deprecation) =>
  defineOp({
    id: 'note.notes.list',
    scope: 'note:read',
    summary: 'Lists every note.',
    input: empty,
    output: Type.Array(Note),
    ...(deprecated ? { deprecated } : {}),
    handler: (ctx: Ctx) =>
      ctx.notes.map((text, i) => ({ id: `n${i + 1}`, text })),
  })

const searchOp = defineOp({
  id: 'note.notes.search',
  scope: 'note:read',
  summary: 'Finds notes that contain a text.',
  input: Type.Object({ q: Type.String() }, { additionalProperties: false }),
  output: Type.Array(Note),
  handler: (ctx: Ctx, input) =>
    ctx.notes
      .map((text, i) => ({ id: `n${i + 1}`, text }))
      .filter((n) => n.text.includes(input.q)),
})

const createOp = defineOp({
  id: 'note.notes.create',
  scope: 'note:write',
  summary: 'Creates a note.',
  input: Type.Object({ text: Type.String() }, { additionalProperties: false }),
  output: Note,
  handler: (ctx: Ctx, input) => {
    ctx.notes.push(input.text)
    return { id: `n${ctx.notes.length}`, text: input.text }
  },
})

const MARK: Deprecation = {
  replacedBy: 'note.notes.search',
  sunset: '2027-03-01',
  reason: 'search filters on the server',
}

/** v1.0: list + create. v1.1: list deprecated in favour of the new search. */
const v1 = createRegistry<Ctx>({
  product: 'note',
  version: '1.0.0',
  ops: [listOp(), createOp],
})
const v11 = createRegistry<Ctx>({
  product: 'note',
  version: '1.1.0',
  ops: [listOp(MARK), searchOp, createOp],
})
const specOf = (r: Registry<Ctx>) => buildSpec(r as Registry<never>)

describe('diffSpecs', () => {
  test('a product with nothing on record: every op is added', () => {
    const changes = diffSpecs(undefined, specOf(v1), T0)
    expect(changes.map((c) => `${c.kind} ${c.op}`)).toEqual([
      'added note.notes.list',
      'added note.notes.create',
    ])
    expect(changes[0]).toMatchObject({ version: '1.0.0', at: T0 })
  })

  test('new ops are added, a new mark is deprecated, the same spec is nothing', () => {
    const changes = diffSpecs(specOf(v1), specOf(v11), T0)
    expect(changes.map((c) => `${c.kind} ${c.op}`)).toEqual([
      'deprecated note.notes.list',
      'added note.notes.search',
    ])
    expect(changes[0]!.deprecated).toEqual(MARK)
    expect(diffSpecs(specOf(v11), specOf(v11), T0)).toEqual([])
  })

  test('a moved sunset is a new deprecation; a dropped mark is undeprecated; a gone op is removed with its mark', () => {
    const later = { ...MARK, sunset: '2027-06-01' }
    const moved = specOf(
      createRegistry<Ctx>({
        product: 'note',
        version: '1.2.0',
        ops: [listOp(later), searchOp, createOp],
      }),
    )
    expect(diffSpecs(specOf(v11), moved, T0)).toMatchObject([
      { kind: 'deprecated', op: 'note.notes.list', deprecated: later },
    ])
    expect(
      diffSpecs(specOf(v11), specOf(v1), T0).map((c) => `${c.kind} ${c.op}`),
    ).toEqual(['undeprecated note.notes.list', 'removed note.notes.search'])
    const gone = specOf(
      createRegistry<Ctx>({
        product: 'note',
        version: '2.0.0',
        ops: [searchOp, createOp],
      }),
    )
    expect(diffSpecs(specOf(v11), gone, T0)).toMatchObject([
      { kind: 'removed', op: 'note.notes.list', deprecated: MARK },
    ])
  })
})

describe('noticeFor', () => {
  const ops = specOf(v11).ops

  test('names recent additions and current deprecations in one short line', () => {
    const recent = diffSpecs(specOf(v1), specOf(v11), T0)
    const text = noticeFor(recent, ops, T0 + DAY)
    expect(text).toBe(
      'What changed lately (details in `spec.changes`): New: note.notes.search. ' +
        'Deprecated: note.notes.list (use note.notes.search, until 2027-03-01: search filters on the server).',
    )
  })

  test('a quiet catalog adds nothing; additions older than two weeks are not new', () => {
    expect(noticeFor([], specOf(v1).ops, T0)).toBe('')
    const recent = diffSpecs(undefined, specOf(v1), T0)
    expect(noticeFor(recent, specOf(v1).ops, T0 + NEW_FOR_MS)).toBe('')
  })

  test('caps the names it lists', () => {
    const many: Spec = {
      product: 'big',
      version: '1.0.0',
      types: {},
      ops: Array.from({ length: 9 }, (_, i) => ({
        id: `big.items.op${String.fromCharCode(97 + i)}`,
        scope: 'big:read',
        summary: 's',
        input: {},
        output: {},
      })),
    }
    const text = noticeFor(diffSpecs(undefined, many, T0), many.ops, T0)
    expect(text).toContain('(+3 more)')
    expect(text.length).toBeLessThan(300)
  })
})

describe('catalog publish records the change log', () => {
  test('in the same transaction, refusing bad marks before they get in', () => {
    const db = openDb(':memory:')
    let now = T0
    const catalog = createCatalog(db, () => now)
    expect(
      catalog.publish(specOf(v1), 'https://note.test').changes,
    ).toHaveLength(2)
    now += DAY
    expect(
      catalog
        .publish(specOf(v11), 'https://note.test')
        .changes.map((c) => c.kind),
    ).toEqual(['deprecated', 'added'])
    expect(catalog.changesSince(T0 + 1, ['note:read'])).toHaveLength(2)
    // Scopes filter the log like they filter the catalog.
    expect(
      catalog.changesSince(0, ['note:read']).map((c) => c.op),
    ).not.toContain('note.notes.create')

    const bad = specOf(v11) as Spec
    bad.ops[0] = {
      ...bad.ops[0]!,
      deprecated: { replacedBy: 'note.notes.find' },
    }
    expect(() => parseSpec(bad)).toThrow(/does not exist/)
    bad.ops[0] = { ...bad.ops[0]!, deprecated: { sunset: 'March' } as never }
    expect(() => parseSpec(bad)).toThrow(/YYYY-MM-DD/)
    db.close()
  })

  test('a restore into an empty database announces nothing as new', () => {
    const src = openDb(':memory:')
    const srcCatalog = createCatalog(src, () => T0)
    srcCatalog.publish(specOf(v11), 'https://note.test')
    const manifest = buildManifest(srcCatalog, createTokenStore(src))
    const dst = openDb(':memory:')
    const catalog = createCatalog(dst, () => T0 + DAY)
    applyManifest(manifest, catalog, createTokenStore(dst))
    expect(catalog.changesSince(0, ['note:admin'])).toEqual([])
    expect(catalog.visibleSpec(['note:read']).ops[0]).not.toHaveProperty('new')
    src.close()
    dst.close()
  })
})

const config: GatewayConfig = {
  port: 0,
  dbPath: ':memory:',
  secret: SECRET,
  runTimeoutMs: 8_000,
  productTimeoutMs: 3_000,
  perMinute: 1_000,
  callsPerMinute: 100_000,
  maxBytesPerDay: 1_000_000,
}

const closers: (() => void)[] = []
afterEach(() => {
  while (closers.length) closers.pop()!()
})

/** A gateway that had note 1.0 for a month, then got note 1.1 yesterday. */
function world() {
  const notes = ['buy milk', 'call Ana']
  const handle = createWcmHandler<Ctx>({
    registry: v11,
    sandbox: createQuickJsSandbox(),
    limiter: createLimiter({ ...DEFAULT_LIMITER, perMinute: 10_000 }),
    limits: { ...DEFAULT_LIMITS, timeoutMs: 2_000 },
    auth: async (request) => {
      const id = await verifyIdentity(SECRET, request.headers)
      return id
        ? { tokenId: id.tokenHash, scopes: id.scopes, ctx: { notes } }
        : null
    },
  })
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handle })
  closers.push(() => server.stop(true))
  const db = openDb(':memory:')
  closers.push(() => db.close())
  let now = T0
  const gw = createGateway({
    db,
    config,
    sandbox: createQuickJsSandbox(),
    now: () => now,
  })
  const url = `http://127.0.0.1:${server.port}`
  gw.catalog.publish(specOf(v1), url)
  now += 30 * DAY
  gw.catalog.publish(specOf(v11), url)
  now += DAY
  // Real time from here: product identities are signed with `now` and checked against the product's clock.
  now = Date.now()
  const reader = gw.tokens.create({ label: 'r', scopes: ['note:read'] }).token
  const send = (path: string, init: { method?: string; body?: unknown } = {}) =>
    gw.handler(
      new Request(`https://gw.test${path}`, {
        method: init.method ?? 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${reader}`,
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    )
  const run = async (kind: 'search' | 'execute', code: string) =>
    (await (await send(`/codemode/${kind}`, { body: { code } })).json()) as {
      ok: boolean
      result: unknown
      logs: string[]
    }
  return { gw, send, run, setNow: (t: number) => void (now = t) }
}

describe('gateway: changes reach the model', () => {
  test('search marks new and deprecated ops and carries spec.changes', async () => {
    const w = world()
    const t11 = T0 + 30 * DAY
    w.setNow(t11 + DAY)
    const { result } = await w.run(
      'search',
      'return { ops: spec.ops.map(({ id, addedAt, new: fresh, deprecated }) => ({ id, addedAt, fresh, deprecated })), changes: spec.changes }',
    )
    const out = result as {
      ops: {
        id: string
        addedAt?: string
        fresh?: boolean
        deprecated?: Deprecation
      }[]
      changes: Record<string, unknown>[]
    }
    expect(out.ops).toEqual([
      { id: 'note.notes.list', addedAt: '2026-12-01', deprecated: MARK },
      { id: 'note.notes.search', addedAt: '2026-12-31', fresh: true },
    ])
    expect(out.changes).toEqual([
      {
        at: '2026-12-01',
        product: 'note',
        op: 'note.notes.list',
        kind: 'added',
        version: '1.0.0',
      },
      {
        at: '2026-12-31',
        product: 'note',
        op: 'note.notes.list',
        kind: 'deprecated',
        version: '1.1.0',
        ...MARK,
      },
      {
        at: '2026-12-31',
        product: 'note',
        op: 'note.notes.search',
        kind: 'added',
        version: '1.1.0',
      },
    ])
  })

  test('initialize tells the model what changed, for its scopes only', async () => {
    const w = world()
    w.setNow(T0 + 31 * DAY)
    const res = await w.send('/mcp', {
      body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    })
    const { result } = (await res.json()) as {
      result: { instructions: string }
    }
    expect(result.instructions).toContain(
      'New: note.notes.search. Deprecated: note.notes.list (use note.notes.search, until 2027-03-01',
    )
    expect(result.instructions).not.toContain('note.notes.create')
  })

  test('a call to a deprecated op works and says so in the logs', async () => {
    const w = world()
    const body = await w.run(
      'execute',
      'const all = await codemode.note.notes.list({}); await codemode.note.notes.list({}); return all.length',
    )
    expect(body.ok).toBe(true)
    expect(body.result).toBe(2)
    expect(body.logs).toEqual([
      '[codemode] note.notes.list is deprecated: use note.notes.search, until 2027-03-01: search filters on the server',
    ])
    const fresh = await w.run(
      'execute',
      `return (await codemode.note.notes.search({ q: 'Ana' })).length`,
    )
    expect(fresh.logs).toEqual([])
  })

  test('GET /catalog/changes serves the log to apps, since a day', async () => {
    const w = world()
    const all = await w.send('/catalog/changes', { method: 'GET' })
    expect(((await all.json()) as { changes: unknown[] }).changes).toHaveLength(
      3,
    )
    const since = await w.send('/catalog/changes?since=2026-12-15', {
      method: 'GET',
    })
    expect(
      ((await since.json()) as { changes: { kind: string }[] }).changes.map(
        (c) => c.kind,
      ),
    ).toEqual(['deprecated', 'added'])
    const bad = await w.send('/catalog/changes?since=yesterday', {
      method: 'GET',
    })
    expect(bad.status).toBe(400)
    const post = await w.send('/catalog/changes')
    expect(post.status).toBe(405)
  })
})
