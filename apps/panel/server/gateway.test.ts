import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createQuickJsSandbox } from '@wefaber/codemode-sandbox-quickjs'
import { openDb } from '../../gateway/src/db.ts'
import { createGateway } from '../../gateway/src/gateway.ts'
import { createGatewayClient } from './gateway.ts'

const closers: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (closers.length) await closers.pop()!()
})

/** The real gateway serving only /admin on a unix socket, and the panel client wired to it as on the VPS. */
async function world() {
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
  const admin = gw.tokens.createAdmin({ label: 'panel' })
  const agent = gw.tokens.create({ label: 'hermes', scopes: ['todo:read'] })

  const dir = await mkdtemp(join(tmpdir(), 'codemode-panel-test-'))
  const socket = join(dir, 'codemode-gateway.sock')
  const server = Bun.serve({ unix: socket, fetch: gw.adminHandler })
  closers.push(
    () => server.stop(true),
    () => db.close(),
    () => rm(dir, { recursive: true, force: true }),
  )
  const makeClient = (token: string) =>
    createGatewayClient({
      baseUrl: 'http://localhost/admin',
      socket,
      token,
      onError: () => {},
    })
  return {
    gw,
    admin,
    agent,
    socket,
    client: makeClient(admin.token),
    makeClient,
  }
}

describe('panel gateway client over the admin unix socket', () => {
  test('whoami, token list and create go through the socket', async () => {
    const w = await world()
    const whoami = await w.client.get<{ ok: boolean; label: string }>('/whoami')
    expect(whoami).toEqual({ ok: true, label: 'panel' })

    const list = await w.client.get<{ tokens: { label: string }[] }>('/tokens')
    expect(list.tokens.map((t) => t.label)).toEqual(['hermes'])

    const made = await w.client.post<{ token: string }>('/tokens/create', {
      label: 'claude',
      scopes: ['todo:read'],
    })
    expect(made.token).toMatch(/^wcm_gateway_/)
    const after = await w.client.get<{ tokens: { label: string }[] }>('/tokens')
    expect(after.tokens.map((t) => t.label).sort()).toEqual([
      'claude',
      'hermes',
    ])
    // The admin token itself never comes back over the wire.
    expect(JSON.stringify(after)).not.toContain(w.admin.token)
  })

  test('a wrong token over the same socket is refused, not answered', async () => {
    const w = await world()
    await expect(
      w.makeClient(w.agent.token).get('/whoami'),
    ).rejects.toMatchObject({
      extensions: { code: 'GATEWAY_REFUSED' },
    })
  })

  test('the socket option and the admin bearer reach fetch', async () => {
    const seen: { url: string; init?: RequestInit }[] = []
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), init })
      return Response.json({ ok: true, label: 'panel' })
    }) as unknown as typeof fetch
    const client = createGatewayClient({
      baseUrl: 'http://localhost/admin',
      socket: '/run/wefaber/codemode-gateway.sock',
      token: `wcm_admin_${'a'.repeat(64)}`,
      fetch: fakeFetch,
      onError: () => {},
    })
    await client.get('/whoami')
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe('http://localhost/admin/whoami')
    expect((seen[0]!.init as { unix?: string }).unix).toBe(
      '/run/wefaber/codemode-gateway.sock',
    )
    const headers = seen[0]!.init?.headers as Record<string, string>
    expect(headers.authorization).toBe(`Bearer wcm_admin_${'a'.repeat(64)}`)
  })
})
