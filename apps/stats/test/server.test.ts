import { describe, expect, test } from 'bun:test'
import { signIdentity } from '@wefaber/codemode-mcp'
import { createQuickJsSandbox } from '@wefaber/codemode-sandbox-quickjs'
import { staleGenerated } from '@wefaber/codemode/gen'
import { registry } from '../src/registry.ts'
import { createServer } from '../src/server.ts'
import { fakeSources, TOKEN } from './fakes.ts'

const SECRET = 'test-secret-'.repeat(4)

async function call(
  fetch: (r: Request) => Promise<Response>,
  code: string,
  opts: { token?: string; scopes?: string[] } = {},
) {
  const headers = await signIdentity(SECRET, {
    tokenHash: opts.token ?? TOKEN,
    scopes: opts.scopes ?? ['stats:read'],
    label: 'claude',
    runId: crypto.randomUUID(),
    timestamp: Date.now(),
  })
  const res = await fetch(
    new Request('http://127.0.0.1/codemode/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ code }),
    }),
  )
  return { status: res.status, body: (await res.json()) as any }
}

function server() {
  const s = fakeSources()
  const fetch = createServer({
    stats: s.stats,
    sandbox: createQuickJsSandbox(),
    gatewaySecret: SECRET,
    allowedTokens: new Set([TOKEN]),
  })
  return { ...s, fetch }
}

describe('registry', () => {
  test('declares four read ops under stats:read', () => {
    expect(registry.ops.map((o) => o.id)).toEqual([
      'stats.sites.list',
      'stats.sites.get',
      'stats.releases.list',
      'stats.releases.compare',
    ])
    expect(new Set(registry.ops.map((o) => o.scope))).toEqual(
      new Set(['stats:read']),
    )
  })

  test('generated spec and client are up to date (bun run --cwd apps/stats gen)', () => {
    expect(
      staleGenerated(registry as never, `${import.meta.dir}/../generated`),
    ).toEqual([])
  })
})

describe('server', () => {
  test('health needs no auth', async () => {
    const { fetch } = server()
    expect((await fetch(new Request('http://127.0.0.1/health'))).status).toBe(
      200,
    )
  })

  test('refuses unsigned calls and tokens outside the allowlist', async () => {
    const { fetch } = server()
    const unsigned = await fetch(
      new Request('http://127.0.0.1/codemode/execute', {
        method: 'POST',
        body: '{"code":"return 1"}',
      }),
    )
    expect(unsigned.status).toBe(401)
    expect(
      (await call(fetch, 'return 1', { token: 'b'.repeat(64) })).status,
    ).toBe(401)
  })

  test('a token without stats scopes sees no op', async () => {
    const { fetch } = server()
    const res = await call(
      fetch,
      'return await codemode.stats.sites.list({})',
      { scopes: ['mail:read'] },
    )
    expect(res.body.ok).toBe(false)
  })

  test('lists sites with their sources', async () => {
    const { fetch } = server()
    const res = await call(fetch, 'return await codemode.stats.sites.list({})')
    expect(res.body.ok).toBe(true)
    expect(res.body.result).toEqual([
      {
        id: 'jobit',
        name: 'JobIt',
        url: 'https://jobs.example.test/',
        sources: { search: true, traffic: true, seo: true, product: true },
      },
      {
        id: 'site',
        name: 'Site',
        url: 'https://site.example.test/',
        sources: { search: false, traffic: false, seo: true, product: false },
      },
    ])
  })

  test('one site: each section answers on its own', async () => {
    const { fetch, calls } = server()
    const res = await call(
      fetch,
      "return await codemode.stats.sites.get({ site: 'jobit', days: 7 })",
    )
    expect(res.body.ok).toBe(true)
    const r = res.body.result
    // Search ends 3 days back (2026-12-23); 7 days at 20 clicks against 7 days at 10.
    expect(r.search.range).toEqual({ from: '2026-12-17', to: '2026-12-23' })
    expect(r.search.totals.clicks).toBe(130)
    expect(r.search.metrics.clicks.from).toBe(70)
    expect(r.search.topQueries[0].key).toBe('trabajo montevideo')
    expect(r.traffic.range).toEqual({ from: '2026-12-19', to: '2026-12-25' })
    expect(r.traffic.metrics.requests).toEqual({
      from: 8000,
      to: 14000,
      change: 6000,
      changePct: 75,
    })
    expect(r.seo).toEqual({ ok: false, error: 'timeout' })
    expect(r.product.today).toEqual({ accounts: 4, feedback: 1 })
    expect(r.product.metrics.accounts).toEqual({
      from: 16,
      to: 28,
      change: 12,
      changePct: 75,
    })
    expect(r.product.feedbackOpen).toBe(3)
    // One daily call covers both periods.
    expect(calls.filter((c) => c.startsWith('gsc:daily'))).toEqual([
      'gsc:daily:2026-12-10:2026-12-23',
    ])
  })

  test('sections filter and missing sources', async () => {
    const { fetch, calls } = server()
    const res = await call(
      fetch,
      "return await codemode.stats.sites.get({ site: 'site', sections: ['search', 'product'] })",
    )
    expect(res.body.result.search).toEqual({
      ok: false,
      error: 'not_configured',
    })
    expect(res.body.result.product).toEqual({
      ok: false,
      error: 'not_configured',
    })
    expect(res.body.result.seo).toEqual({ ok: false, error: 'not_requested' })
    expect(calls).toEqual([])
  })

  test('unknown site is NOT_FOUND, bad input is VALIDATION', async () => {
    const { fetch } = server()
    const nf = await call(
      fetch,
      "return await codemode.stats.sites.get({ site: 'nope' })",
    )
    expect(nf.body.ok).toBe(false)
    expect(JSON.stringify(nf.body)).toContain('NOT_FOUND')
    const bad = await call(
      fetch,
      "return await codemode.stats.sites.get({ site: 'jobit', days: 500 })",
    )
    expect(JSON.stringify(bad.body)).toContain('VALIDATION')
  })

  test('cache: a second run makes no new upstream call', async () => {
    const { fetch, calls } = server()
    await call(
      fetch,
      "return await codemode.stats.sites.get({ site: 'jobit', sections: ['search'] })",
    )
    const before = calls.length
    await call(
      fetch,
      "return await codemode.stats.sites.get({ site: 'jobit', sections: ['search'] })",
    )
    expect(calls.length).toBe(before)
  })

  test('releases newest first', async () => {
    const { fetch } = server()
    const res = await call(
      fetch,
      "return await codemode.stats.releases.list({ site: 'jobit', limit: 2 })",
    )
    expect(res.body.result.map((r: any) => r.version)).toEqual([
      '0.93.0',
      '0.92.0',
    ])
  })

  test('compare two releases', async () => {
    const { fetch } = server()
    const res = await call(
      fetch,
      "return await codemode.stats.releases.compare({ site: 'jobit', from: 'v0.92.0', days: 14 })",
    )
    expect(res.body.ok).toBe(true)
    const r = res.body.result
    expect(r.from.version).toBe('0.92.0')
    expect(r.to.version).toBe('0.93.0')
    expect(r.between).toEqual([])
    // 0.92.0 ran 8 days before 0.93.0, so its window is cut there.
    expect(r.product.windows).toEqual({
      from: { from: '2026-12-10', to: '2026-12-17' },
      to: { from: '2026-12-18', to: '2026-12-25' },
    })
    expect(r.product.metrics.accountsPerDay).toEqual({
      from: 2,
      to: 4,
      change: 2,
      changePct: 100,
    })
    // Search is cut 3 days back.
    expect(r.search.windows.to).toEqual({
      from: '2026-12-18',
      to: '2026-12-23',
    })
    expect(r.search.metrics.clicksPerDay).toEqual({
      from: 10,
      to: 20,
      change: 10,
      changePct: 100,
    })
    expect(r.search.metrics.position.change).toBe(-2)
    expect(r.traffic.metrics.requestsPerDay.changePct).toBe(100)
  })

  test('compare: an old release has no Cloudflare data', async () => {
    const { fetch } = server()
    const res = await call(
      fetch,
      "return await codemode.stats.releases.compare({ site: 'jobit', from: '0.90.0' })",
    )
    const r = res.body.result
    expect(r.between.map((x: any) => x.version)).toEqual(['0.92.0'])
    expect(r.traffic.windows.from).toBeNull()
    expect(r.traffic.metrics.requestsPerDay.from).toBeNull()
    expect(r.notes.join(' ')).toContain('31 days')
  })

  test('compare: order and unknown versions', async () => {
    const { fetch } = server()
    const back = await call(
      fetch,
      "return await codemode.stats.releases.compare({ site: 'jobit', from: '0.93.0', to: '0.92.0' })",
    )
    expect(JSON.stringify(back.body)).toContain('VALIDATION')
    const nope = await call(
      fetch,
      "return await codemode.stats.releases.compare({ site: 'jobit', from: '9.9.9' })",
    )
    expect(JSON.stringify(nope.body)).toContain('NOT_FOUND')
  })
})
