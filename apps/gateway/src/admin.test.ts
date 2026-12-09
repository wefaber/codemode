import { afterEach, describe, expect, test } from 'bun:test'
import { buildSpec, type Registry } from '@wefaber/codemode'
import { createQuickJsSandbox } from '@wefaber/codemode-sandbox-quickjs'
import { todoRegistry } from '../../../tests/fixtures/todo.ts'
import type { GatewayConfig } from './config.ts'
import { openDb } from './db.ts'
import { createGateway } from './gateway.ts'

const config: GatewayConfig = {
  port: 0,
  dbPath: ':memory:',
  secret: 'g'.repeat(40),
  runTimeoutMs: 8_000,
  productTimeoutMs: 3_000,
  perMinute: 1_000,
  callsPerMinute: 600,
  maxBytesPerDay: 1_000_000,
}

const spec = buildSpec(todoRegistry as Registry<never>)
const closers: (() => void)[] = []
afterEach(() => {
  while (closers.length) closers.pop()!()
})

type Json = {
  ok: boolean
  error?: { code: string; message: string; details?: Record<string, unknown> }
  [key: string]: unknown
}

/** A gateway with one product (`todo`, whose /health answers and /ready does not), an agent token and an admin token. */
function world() {
  const db = openDb(':memory:')
  closers.push(() => db.close())
  const probed: string[] = []
  const gw = createGateway({
    db,
    config,
    sandbox: createQuickJsSandbox(),
    onError: () => {},
    fetch: (async (input: string | URL | Request) => {
      const url = String(input)
      probed.push(url)
      if (url.endsWith('/health')) return Response.json({ ok: true })
      return Response.json({ ok: false }, { status: 503 })
    }) as typeof fetch,
  })
  gw.catalog.publish(spec, 'https://todo.test')
  const agent = gw.tokens.create({ label: 'hermes', scopes: ['todo:write'] })
  const admin = gw.tokens.createAdmin({ label: 'panel' })

  const call = async (
    path: string,
    opts: {
      token?: string | null
      method?: string
      body?: unknown
      peer?: string
      headers?: Record<string, string>
    } = {},
  ) => {
    const token = opts.token === undefined ? admin.token : opts.token
    const res = await gw.handler(
      new Request(`http://127.0.0.1:4191${path}`, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...opts.headers,
        },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
      }),
      'peer' in opts ? opts.peer : '127.0.0.1',
    )
    const text = await res.text()
    return {
      status: res.status,
      body: (text ? JSON.parse(text) : null) as Json,
    }
  }
  return { gw, db, agent, admin, call, probed }
}

describe('admin: only loopback, only the admin token', () => {
  test('/admin from outside the loopback answers 404, never 200', async () => {
    const w = world()
    const outside: { peer?: string; headers?: Record<string, string> }[] = [
      { peer: undefined },
      { peer: '203.0.113.7' },
      { peer: '100.113.187.112' },
      { headers: { 'x-forwarded-for': '203.0.113.7' } },
      { headers: { 'x-real-ip': '203.0.113.7' } },
      { headers: { forwarded: 'for=203.0.113.7' } },
      { headers: { 'cf-connecting-ip': '203.0.113.7' } },
    ]
    for (const path of [
      '/admin/tokens',
      '/admin/health',
      '/admin/whoami',
      '/admin',
    ])
      for (const how of outside) {
        const res = await w.call(path, how)
        expect(res.status).toBe(404)
      }
    const write = await w.call('/admin/tokens/create', {
      peer: '203.0.113.7',
      body: { label: 'x', scopes: ['todo:read'] },
    })
    expect(write.status).toBe(404)
    expect(w.gw.tokens.list().some((t) => t.label === 'x')).toBe(false)
  })

  test('the admin socket serves /admin and nothing else', async () => {
    const w = world()
    const viaSocket = (path: string, token: string) =>
      w.gw.adminHandler(
        new Request(`http://localhost${path}`, {
          headers: { authorization: `Bearer ${token}` },
        }),
      )
    expect((await viaSocket('/admin/whoami', w.admin.token)).status).toBe(200)
    expect((await viaSocket('/admin/whoami', w.agent.token)).status).toBe(401)
    for (const path of ['/health', '/catalog', '/mcp', '/codemode/search'])
      expect((await viaSocket(path, w.agent.token)).status).toBe(404)
  })

  test('on loopback, no token or an agent token is 401', async () => {
    const w = world()
    for (const token of [null, w.agent.token, 'wcm_admin_nope']) {
      const res = await w.call('/admin/tokens', { token })
      expect(res.status).toBe(401)
      expect(res.body.error?.code).toBe('UNAUTHENTICATED')
    }
    const ok = await w.call('/admin/whoami')
    expect(ok.body).toEqual({ ok: true, label: 'panel' })
  })

  test('an admin token never opens /mcp, /codemode or /catalog', async () => {
    const w = world()
    for (const path of ['/mcp', '/codemode/search', '/catalog']) {
      const res = await w.call(path, {
        method: path === '/catalog' ? 'GET' : 'POST',
        body: path === '/catalog' ? undefined : { code: 'return 1' },
      })
      expect(res.status).toBe(401)
    }
  })

  test('the admin scope cannot be given to an agent token', () => {
    const w = world()
    expect(() =>
      w.gw.tokens.create({ label: 'sneaky', scopes: ['admin'] }),
    ).toThrow(/admin/)
    expect(() =>
      w.gw.tokens.importToken({
        token: 'mck_x',
        label: 'sneaky',
        scopes: ['todo:read', 'admin'],
      }),
    ).toThrow(/admin/)
  })

  test('agents still see exactly search and execute', async () => {
    const w = world()
    const rpc = async (method: string) => {
      const res = await w.gw.handler(
        new Request('https://gw.test/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${w.agent.token}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
        }),
      )
      return (await res.json()) as { result: { tools?: { name: string }[] } }
    }
    expect((await rpc('initialize')).result).toBeDefined()
    const tools = (await rpc('tools/list')).result.tools!.map((t) => t.name)
    expect(tools.sort()).toEqual(['execute', 'search'])
  })
})

describe('admin: tokens', () => {
  test('create shows the token once; the list keeps 12 characters of the hash', async () => {
    const w = world()
    const made = await w.call('/admin/tokens/create', {
      body: { label: 'claude', scopes: ['todo:read'], days: 30 },
    })
    expect(made.status).toBe(200)
    expect(String(made.body.token)).toMatch(/^wcm_gateway_[0-9a-f]{32}$/)
    expect(String(made.body.hash)).toHaveLength(12)
    const list = await w.call('/admin/tokens')
    const tokens = list.body.tokens as {
      hash: string
      label: string
      expiresAt: number | null
    }[]
    expect(tokens.map((t) => t.label).sort()).toEqual(['claude', 'hermes'])
    expect(tokens.every((t) => t.hash.length === 12)).toBe(true)
    expect(JSON.stringify(list.body)).not.toContain('wcm_gateway_')
    expect(tokens.find((t) => t.label === 'claude')!.expiresAt).toBeNumber()
  })

  test('create validates at the edge', async () => {
    const w = world()
    for (const body of [
      { label: '', scopes: ['todo:read'] },
      { label: 'x', scopes: [] },
      { label: 'x', scopes: ['admin'] },
      { label: 'x', scopes: ['todo:everything'] },
      { label: 'x', scopes: ['todo:read'], days: 0 },
      { label: 'x', scopes: 'todo:read' },
    ]) {
      const res = await w.call('/admin/tokens/create', { body })
      expect(res.status).toBe(400)
      expect(res.body.error?.code).toBe('VALIDATION')
    }
  })

  test('revoke by prefix cuts the agent off; admin tokens are not revocable from here', async () => {
    const w = world()
    const prefix = w.agent.hash.slice(0, 10)
    const res = await w.call('/admin/tokens/revoke', { body: { prefix } })
    expect(res.body).toEqual({
      ok: true,
      hash: w.agent.hash.slice(0, 12),
      label: 'hermes',
    })
    const after = await w.call('/codemode/search', {
      token: w.agent.token,
      body: { code: 'return 1' },
    })
    expect(after.status).toBe(401)
    const own = await w.call('/admin/tokens/revoke', {
      body: { prefix: w.admin.hash.slice(0, 10) },
    })
    expect(own.status).toBe(404)
    expect((await w.call('/admin/whoami')).status).toBe(200)
  })
})

describe('admin: per-token limits and check (#30, #32)', () => {
  test('create accepts caps and ingress; the list and budgets carry them', async () => {
    const w = world()
    const made = await w.call('/admin/tokens/create', {
      body: {
        label: 'capped',
        scopes: ['todo:read'],
        days: 30,
        callsPerMinute: 9,
        bytesPerDay: 4096,
        ingress: 'public',
      },
    })
    expect(made.status).toBe(200)
    expect(made.body).toMatchObject({
      callsPerMinute: 9,
      bytesPerDay: 4096,
      ingress: 'public',
    })
    const list = await w.call('/admin/tokens')
    const capped = (list.body.tokens as Record<string, unknown>[]).find(
      (t) => t.label === 'capped',
    )!
    expect(capped).toMatchObject({
      callsPerMinute: 9,
      bytesPerDay: 4096,
      ingress: 'public',
    })
    const hermes = (list.body.tokens as Record<string, unknown>[]).find(
      (t) => t.label === 'hermes',
    )!
    expect(hermes).toMatchObject({
      callsPerMinute: null,
      bytesPerDay: null,
      ingress: null,
    })

    const budgets = await w.call('/admin/budgets')
    const bt = (budgets.body.tokens as Record<string, unknown>[]).find(
      (t) => t.label === 'capped',
    )!
    expect(bt).toMatchObject({ callsPerMinute: 9, bytesPerDay: 4096 })
    const bh = (budgets.body.tokens as Record<string, unknown>[]).find(
      (t) => t.label === 'hermes',
    )!
    // No own cap: the effective numbers are the globals.
    expect(bh).toMatchObject({ callsPerMinute: 600, bytesPerDay: 1_000_000 })
  })

  test('create validates caps and ingress at the edge', async () => {
    const w = world()
    for (const extra of [
      { callsPerMinute: 0 },
      { callsPerMinute: 1.5 },
      { bytesPerDay: -1 },
      { bytesPerDay: 'mucho' },
      { ingress: 'everywhere' },
    ]) {
      const res = await w.call('/admin/tokens/create', {
        body: { label: 'x', scopes: ['todo:read'], ...extra },
      })
      expect(res.status).toBe(400)
      expect(res.body.error?.code).toBe('VALIDATION')
    }
    expect(w.gw.tokens.list().some((t) => t.label === 'x')).toBe(false)
  })

  test('limits sets and clears caps, audits in runs, and refuses other tokens', async () => {
    const w = world()
    const prefix = w.agent.hash.slice(0, 12)
    const set = await w.call('/admin/tokens/limits', {
      body: { prefix, callsPerMinute: 3, bytesPerDay: 2048 },
    })
    expect(set.body).toEqual({
      ok: true,
      hash: prefix,
      label: 'hermes',
      callsPerMinute: 3,
      bytesPerDay: 2048,
      ingress: null,
    })
    const cleared = await w.call('/admin/tokens/limits', {
      body: { prefix, callsPerMinute: null },
    })
    expect(cleared.body).toMatchObject({
      callsPerMinute: null,
      bytesPerDay: 2048,
    })

    const runsBefore = await w.call('/admin/runs')
    const audit = (runsBefore.body.runs as Record<string, unknown>[]).filter(
      (r) => r.kind === 'admin',
    )
    expect(audit.length).toBe(2)
    expect(audit[0]).toMatchObject({
      token: { hash: prefix, label: 'hermes' },
      ops: ['tokens.limits'],
    })

    // Nothing to change, bad prefix, and the admin token itself are refused.
    expect(
      (await w.call('/admin/tokens/limits', { body: { prefix } })).status,
    ).toBe(400)
    expect(
      (
        await w.call('/admin/tokens/limits', {
          body: { prefix: 'abc123', callsPerMinute: 1 },
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await w.call('/admin/tokens/limits', {
          body: { prefix: w.admin.hash.slice(0, 12), callsPerMinute: 1 },
        })
      ).status,
    ).toBe(404)
    // Agent tokens cannot open this route at all.
    expect(
      (
        await w.call('/admin/tokens/limits', {
          token: w.agent.token,
          body: { prefix, callsPerMinute: 1 },
        })
      ).status,
    ).toBe(401)
  })

  test('check reports state and ingress mismatch instead of a mute UNAUTHENTICATED', async () => {
    const w = world()
    w.gw.tokens.setLimits(w.agent.hash.slice(0, 12), { ingress: 'tailnet' })

    const okRes = await w.call(
      `/admin/tokens/check?prefix=${w.agent.hash.slice(0, 12)}&ingress=tailnet`,
    )
    expect(okRes.body).toMatchObject({
      ok: true,
      problems: [],
      expectedIngress: 'tailnet',
    })
    expect(okRes.body.token).toMatchObject({
      label: 'hermes',
      ingress: 'tailnet',
    })

    const mismatch = await w.call(
      `/admin/tokens/check?prefix=${w.agent.hash.slice(0, 12)}&ingress=public`,
    )
    expect(mismatch.body.ok).toBe(false)
    expect(String(mismatch.body.problems)).toContain('tailnet')

    const unknown = await w.call(
      '/admin/tokens/check?prefix=abc123&ingress=public',
    )
    expect(unknown.status).toBe(404)

    // Revoked is named, not hidden.
    await w.call('/admin/tokens/revoke', {
      body: { prefix: w.agent.hash.slice(0, 12) },
    })
    const revoked = await w.call(
      `/admin/tokens/check?prefix=${w.agent.hash.slice(0, 12)}&ingress=tailnet`,
    )
    expect(revoked.body.ok).toBe(false)
    expect(String(revoked.body.problems)).toContain('revocado')

    // Without an expected ingress, an unrecorded one is fine (nothing to compare against).
    const made = await w.call('/admin/tokens/create', {
      body: { label: 'fresh', scopes: ['todo:read'] },
    })
    const plain = await w.call(
      `/admin/tokens/check?prefix=${String(made.body.hash)}`,
    )
    expect(plain.body.ok).toBe(true)
    const needs = await w.call(
      `/admin/tokens/check?prefix=${String(made.body.hash)}&ingress=public`,
    )
    expect(needs.body.ok).toBe(false)
    expect(String(needs.body.problems)).toContain('no tiene ingress registrado')
  })
})

describe('admin: catalog', () => {
  test('publish runs the same checks as the CLI, major change included', async () => {
    const w = world()
    const bad = await w.call('/admin/products/publish', {
      body: { spec: { ...spec, ops: [] }, url: 'https://todo.test' },
    })
    expect(bad.status).toBe(400)
    const badUrl = await w.call('/admin/products/publish', {
      body: { spec, url: 'ftp://todo.test' },
    })
    expect(badUrl.status).toBe(400)

    const next = { ...spec, version: '2.0.0' }
    const refused = await w.call('/admin/products/publish', {
      body: { spec: next, url: 'https://todo.test' },
    })
    expect(refused.status).toBe(409)
    expect(refused.body.error?.code).toBe('SPEC_MISMATCH')
    expect(refused.body.error?.details).toEqual({
      product: 'todo',
      current: spec.version,
      next: '2.0.0',
    })
    expect(w.gw.catalog.get('todo')!.version).toBe(spec.version)

    const accepted = await w.call('/admin/products/publish', {
      body: { spec: next, url: 'https://todo.test/', acceptMajor: true },
    })
    expect(accepted.body).toMatchObject({
      ok: true,
      product: 'todo',
      version: '2.0.0',
      major: 2,
      url: 'https://todo.test',
      previous: spec.version,
    })
  })

  test('products and their ops', async () => {
    const w = world()
    const res = await w.call('/admin/products')
    const [p] = res.body.products as { product: string; ops: number }[]
    expect(p).toMatchObject({ product: 'todo', ops: spec.ops.length })
    const ops = await w.call('/admin/products/ops?product=todo')
    expect((ops.body.ops as { id: string }[]).map((o) => o.id)).toEqual(
      spec.ops.map((o) => o.id),
    )
    expect((await w.call('/admin/products/ops?product=nope')).status).toBe(404)
  })
})

describe('admin: runs, budgets, health', () => {
  test('runs carry the token label and a short hash; filters and p95', async () => {
    const w = world()
    for (const code of ['return spec.ops.length', 'throw new Error("x")'])
      await w.call('/codemode/search', { token: w.agent.token, body: { code } })
    const all = await w.call('/admin/runs')
    const runs = all.body.runs as {
      token: { hash: string; label: string }
      errorCode: string | null
    }[]
    expect(runs).toHaveLength(2)
    expect(runs[0]!.token).toEqual({
      hash: w.agent.hash.slice(0, 12),
      label: 'hermes',
    })
    expect(all.body.stats).toMatchObject({ runs: 2, errors: 1, errorRate: 0.5 })
    expect((all.body.stats as { p95: number }).p95).toBeNumber()
    const failed = await w.call('/admin/runs?error=any')
    expect((failed.body.runs as unknown[]).length).toBe(1)
    const clean = await w.call('/admin/runs?error=none&product=todo')
    expect((clean.body.runs as unknown[]).length).toBe(1)
    const other = await w.call(`/admin/runs?token=${'0'.repeat(8)}`)
    expect((other.body.runs as unknown[]).length).toBe(0)
    expect((await w.call('/admin/runs?limit=0')).status).toBe(400)
    expect((await w.call("/admin/runs?product=x' OR 1")).status).toBe(400)
  })

  test('budgets show configured limits and what each agent token spent today', async () => {
    const w = world()
    await w.call('/codemode/search', {
      token: w.agent.token,
      body: { code: 'return "abcdef"' },
    })
    const res = await w.call('/admin/budgets')
    expect(res.body.limits).toEqual({
      runsPerMinute: 1_000,
      callsPerMinute: 600,
      bytesPerDay: 1_000_000,
    })
    const [t] = res.body.tokens as {
      label: string
      bytesToday: number
      bytesLeft: number
    }[]
    expect(t!.label).toBe('hermes')
    expect(t!.bytesToday).toBeGreaterThan(0)
    expect(t!.bytesLeft).toBe(1_000_000 - t!.bytesToday)
    expect((res.body.tokens as unknown[]).length).toBe(1)
  })

  test('health probes /health and /ready of every product', async () => {
    const w = world()
    const res = await w.call('/admin/health')
    expect(res.body.gateway).toMatchObject({ ok: true, db: true, products: 1 })
    const [p] = res.body.products as {
      health: { ok: boolean; status: number }
      ready: { ok: boolean; status: number }
    }[]
    expect(p!.health).toMatchObject({ ok: true, status: 200 })
    expect(p!.ready).toMatchObject({ ok: false, status: 503 })
    expect(w.probed.sort()).toEqual([
      'https://todo.test/health',
      'https://todo.test/ready',
    ])
  })
})
