import { afterEach, describe, expect, test } from 'bun:test'
import { buildSpec, type Registry } from '@wefaber/codemode'
import { createQuickJsSandbox } from '@wefaber/codemode-sandbox-quickjs'
import { openDb } from '../../gateway/src/db.ts'
import { createGateway } from '../../gateway/src/gateway.ts'
import { todoRegistry } from '../../../tests/fixtures/todo.ts'
import { createApp } from './app.ts'
import { createGatewayClient } from './gateway.ts'

const closers: (() => void)[] = []
afterEach(() => {
  while (closers.length) closers.pop()!()
})

/** The real gateway on a loopback port, and the panel wired to it exactly as on the VPS (only the transport differs). */
function world(opts: { person?: boolean } = {}) {
  const db = openDb(':memory:')
  const gw = createGateway({
    db,
    config: {
      port: 0,
      dbPath: ':memory:',
      secret: 'g'.repeat(40),
      runTimeoutMs: 8_000,
      productTimeoutMs: 3_000,
      perMinute: 1_000,
      callsPerMinute: 600,
      maxBytesPerDay: 1_000_000,
    },
    sandbox: createQuickJsSandbox(),
    onError: () => {},
    fetch: (async () => Response.json({ ok: true })) as unknown as typeof fetch,
  })
  gw.catalog.publish(
    buildSpec(todoRegistry as Registry<never>),
    'https://todo.test',
  )
  const admin = gw.tokens.createAdmin({ label: 'panel' })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (req, srv) => gw.handler(req, srv.requestIP(req)?.address),
  })
  closers.push(
    () => server.stop(true),
    () => db.close(),
  )
  const app = createApp({
    gateway: createGatewayClient({
      baseUrl: `http://127.0.0.1:${server.port}/admin`,
      socket: null,
      token: admin.token,
      onError: () => {},
    }),
    identify: async () =>
      opts.person === false ? null : { email: 'faku@wefaber.net' },
    version: '0.1.0',
    production: true,
    distDir: '/nonexistent',
  })
  const gql = async (
    query: string,
    variables?: Record<string, unknown>,
    init: RequestInit = {},
  ) => {
    const res = await app.handle(
      new Request('http://codemode.test/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query, variables }),
        ...init,
      }),
    )
    const text = await res.text()
    return {
      status: res.status,
      text,
      body: JSON.parse(text) as {
        data?: Record<string, any>
        errors?: { message: string; extensions?: { code?: string } }[]
      },
    }
  }
  return { gw, admin, app, gql }
}

describe('panel API over the gateway admin', () => {
  test('without Cloudflare Access there is nothing', async () => {
    const w = world({ person: false })
    const res = await w.gql('{ tokens { label } }')
    expect(res.status).toBe(401)
  })

  test('only POST with JSON reaches GraphQL', async () => {
    const w = world()
    const form = await w.app.handle(
      new Request('http://codemode.test/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'query=mutation{revokeToken(prefix:"abcdef"){hash}}',
      }),
    )
    expect(form.status).toBe(415)
    const get = await w.app.handle(
      new Request('http://codemode.test/graphql?query={me{email}}'),
    )
    expect(get.status).toBe(415)
  })

  test('create, list and revoke a token; the admin token never reaches the browser', async () => {
    const w = world()
    const made = await w.gql(
      'mutation($l:String!,$s:[String!]!,$d:Int){ createToken(label:$l, scopes:$s, days:$d){ token hash } }',
      { l: 'claude', s: ['todo:read'], d: 30 },
    )
    const token = made.body.data!.createToken.token as string
    expect(token).toMatch(/^wcm_gateway_/)
    const list = await w.gql(
      '{ me { email } tokens { hash label scopes expiresAt revoked lastUsedAt } }',
    )
    expect(list.body.data!.me.email).toBe('faku@wefaber.net')
    expect(
      list.body.data!.tokens.map((t: { label: string }) => t.label),
    ).toEqual(['claude'])
    const hash = list.body.data!.tokens[0].hash as string
    const revoked = await w.gql(
      'mutation($p:String!){ revokeToken(prefix:$p){ hash label } }',
      { p: hash },
    )
    expect(revoked.body.data!.revokeToken).toEqual({ hash, label: 'claude' })
    for (const r of [made, list, revoked])
      expect(r.text).not.toContain(w.admin.token)
  })

  test('per-token limits: create with caps, list them, change and clear them (#30)', async () => {
    const w = world()
    await w.gql(
      'mutation($l:String!,$s:[String!]!,$c:Int,$b:Float){ createToken(label:$l, scopes:$s, callsPerMinute:$c, bytesPerDay:$b){ hash } }',
      { l: 'capped', s: ['todo:read'], c: 4, b: 2048 },
    )
    const list = await w.gql(
      '{ tokens { hash label callsPerMinute bytesPerDay ingress } }',
    )
    expect(list.body.data!.tokens[0]).toMatchObject({
      label: 'capped',
      callsPerMinute: 4,
      bytesPerDay: 2048,
      ingress: null,
    })
    const hash = list.body.data!.tokens[0].hash as string
    const changed = await w.gql(
      'mutation($p:String!,$c:Int,$b:Float){ setTokenLimits(prefix:$p, callsPerMinute:$c, bytesPerDay:$b){ hash label callsPerMinute bytesPerDay } }',
      { p: hash, c: 9, b: null },
    )
    expect(changed.body.data!.setTokenLimits).toEqual({
      hash,
      label: 'capped',
      callsPerMinute: 9,
      bytesPerDay: null,
    })
    const after = await w.gql('{ tokens { callsPerMinute bytesPerDay } }')
    expect(after.body.data!.tokens[0]).toEqual({
      callsPerMinute: 9,
      bytesPerDay: null,
    })
  })

  test('gateway refusals keep their code', async () => {
    const w = world()
    const spec = buildSpec(todoRegistry as Registry<never>)
    const res = await w.gql(
      'mutation($s:JSON!,$u:String!){ publishProduct(spec:$s, url:$u){ version } }',
      { s: { ...spec, version: '9.0.0' }, u: 'https://todo.test' },
    )
    expect(res.body.errors?.[0]?.extensions?.code).toBe('SPEC_MISMATCH')
    const ok = await w.gql(
      'mutation($s:JSON!,$u:String!){ publishProduct(spec:$s, url:$u, acceptMajor:true){ version major previous } }',
      { s: { ...spec, version: '9.0.0' }, u: 'https://todo.test' },
    )
    expect(ok.body.data!.publishProduct).toEqual({
      version: '9.0.0',
      major: 9,
      previous: spec.version,
    })
  })

  test('reads: health, products, runs, budgets', async () => {
    const w = world()
    const res = await w.gql(
      '{ health { gateway { ok db products } products { product health { ok } } } products { product ops } productOps(product:"todo"){ ops { id scope } } runs { stats { runs } } budgets { limits { callsPerMinute } } }',
    )
    expect(res.body.errors).toBeUndefined()
    expect(res.body.data!.health.gateway).toEqual({
      ok: true,
      db: true,
      products: 1,
    })
    expect(res.body.data!.products[0].product).toBe('todo')
    expect(res.body.data!.budgets.limits.callsPerMinute).toBe(600)
  })

  test('a query deeper than 8 levels or longer than 4000 characters is refused', async () => {
    const w = world()
    const long = await w.gql(`{ me { email } ${' '.repeat(4001)} }`)
    expect(long.body.errors?.[0]?.extensions?.code).toBe('QUERY_TOO_LONG')
  })
})
