import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Spec } from '@wefaber/codemode'
import { createCallBudget } from './calls.ts'
import { createCatalog } from './catalog.ts'
import {
  applyManifest,
  buildManifest,
  parseManifest,
  vacuumBackup,
} from './cli.ts'
import { openDb } from './db.ts'
import { createTokenStore } from './tokens.ts'

const T0 = 1_800_000_000_000

const spec: Spec = {
  product: 'todo',
  version: '1.2.0',
  types: {},
  ops: [
    {
      id: 'todo.items.list',
      scope: 'todo:read',
      summary: 'Lists items.',
      input: { type: 'object', properties: {} },
      output: { type: 'array', items: { type: 'object' } },
    },
  ],
} as Spec

const bearer = (token: string) =>
  new Request('http://gateway.test/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  })

function cleanup(dir: string) {
  // WAL sidecars can keep the temp dir busy for a moment on Windows; a leftover temp dir is harmless.
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* best-effort cleanup */
  }
}

describe('catalog export / restore (#18 follow-up)', () => {
  test('round-trip: products and tokens (limits, ingress, revoked, admin) survive into a fresh DB, idempotently', () => {
    const srcDb = openDb(':memory:')
    const srcCatalog = createCatalog(srcDb, () => T0)
    const srcTokens = createTokenStore(srcDb, () => T0)
    srcCatalog.publish(spec, 'https://todo.example.test')
    const capped = srcTokens.create({
      label: 'capped agent',
      scopes: ['todo:read'],
      expiresAt: T0 + 86_400_000,
      callsPerMinute: 3,
      bytesPerDay: 2048,
      ingress: 'public',
    })
    const productToken = 'mck_product_plain_secret'
    srcTokens.provision({
      token: productToken,
      label: 'product agent',
      scopes: ['todo:read'],
      ingress: 'tailnet',
      callsPerMinute: 7,
    })
    const revoked = srcTokens.create({
      label: 'revoked agent',
      scopes: ['todo:read'],
    })
    srcTokens.revoke(revoked.hash.slice(0, 12))
    const admin = srcTokens.createAdmin({ label: 'panel' })

    const manifest = buildManifest(srcCatalog, srcTokens, () => T0)
    // Cross a real JSON boundary, as a file / off-VPS copy would.
    const wire = JSON.parse(JSON.stringify(manifest)) as unknown
    const text = JSON.stringify(wire)

    // No plaintext credential of any kind reaches the manifest.
    for (const plain of [
      capped.token,
      productToken,
      revoked.token,
      admin.token,
    ])
      expect(text).not.toContain(plain)
    expect(text).not.toContain('"token"')
    expect(manifest.products).toEqual([
      { spec, url: 'https://todo.example.test' },
    ])
    const cappedRow = manifest.tokens.find((t) => t.label === 'capped agent')!
    expect(cappedRow).toMatchObject({
      hash: capped.hash,
      scopes: ['todo:read'],
      expiresAt: T0 + 86_400_000,
      revoked: false,
      ingress: 'public',
      callsPerMinute: 3,
      bytesPerDay: 2048,
    })

    const dstDb = openDb(':memory:')
    const dstCatalog = createCatalog(dstDb, () => T0)
    const dstTokens = createTokenStore(dstDb, () => T0)
    expect(dstCatalog.list()).toEqual([])
    const parsed = parseManifest(wire)
    applyManifest(parsed, dstCatalog, dstTokens)
    // Idempotent: replaying the same manifest changes nothing.
    applyManifest(parsed, dstCatalog, dstTokens)

    expect(dstCatalog.list()).toMatchObject([
      { product: 'todo', version: '1.2.0', url: 'https://todo.example.test' },
    ])
    expect(dstCatalog.list()[0]!.spec).toEqual(spec)
    expect(dstTokens.list()).toHaveLength(4)

    // A restored token authenticates identically to the source one.
    const before = srcTokens.authenticate(bearer(capped.token))
    const after = dstTokens.authenticate(bearer(capped.token))
    expect(after).not.toBeNull()
    expect(after).toEqual(before)

    // The per-token calls/minute cap survived and is enforced.
    expect(after!.callsPerMinute).toBe(3)
    const budget = createCallBudget(dstDb, 600, () => T0)
    expect([
      budget.take(after!.tokenId, after!.callsPerMinute ?? undefined),
      budget.take(after!.tokenId, after!.callsPerMinute ?? undefined),
      budget.take(after!.tokenId, after!.callsPerMinute ?? undefined),
      budget.take(after!.tokenId, after!.callsPerMinute ?? undefined),
    ]).toEqual([true, true, true, false])

    // Product token with ingress, revoked token and admin token all restore faithfully.
    expect(dstTokens.authenticate(bearer(productToken))).toMatchObject({
      label: 'product agent',
      ingress: 'tailnet',
      callsPerMinute: 7,
    })
    expect(dstTokens.authenticate(bearer(revoked.token))).toBeNull()
    expect(dstTokens.inspect(revoked.hash)).toMatchObject({ revoked: true })
    expect(dstTokens.authenticateAdmin(bearer(admin.token))).toEqual({
      hash: admin.hash,
      label: 'panel',
    })
    srcDb.close()
    dstDb.close()
  })

  test('parseManifest refuses a wrong version and a token without a stored hash', () => {
    expect(() =>
      parseManifest({ version: 2, exportedAt: 1, products: [], tokens: [] }),
    ).toThrow(/version must be 1/)
    expect(() =>
      parseManifest({
        version: 1,
        exportedAt: 1,
        products: [],
        tokens: [
          {
            label: 'x',
            hash: 'not-a-hash',
            scopes: ['todo:read'],
            expiresAt: null,
            revoked: false,
            ingress: null,
            callsPerMinute: null,
            bytesPerDay: null,
          },
        ],
      }),
    ).toThrow(/stored sha256/)
  })

  test('token restore by hash refuses a non-hash and a mixed admin scope', () => {
    const tokens = createTokenStore(openDb(':memory:'), () => T0)
    expect(() =>
      tokens.restore({ hash: 'XYZ', label: 'x', scopes: ['todo:read'] }),
    ).toThrow(/sha256 hex/)
    expect(() =>
      tokens.restore({
        hash: 'a'.repeat(64),
        label: 'x',
        scopes: ['admin', 'todo:read'],
      }),
    ).toThrow(/admin scope belongs/)
  })

  test('the CLI lists an empty catalog and reports usage on an unknown command', () => {
    const env = { ...process.env, WCM_GATEWAY_DB: ':memory:' }
    const cli = join(import.meta.dir, 'cli.ts')
    const list = Bun.spawnSync([process.execPath, cli, 'catalog', 'list'], {
      env,
      cwd: import.meta.dir,
    })
    expect(list.exitCode).toBe(0)
    expect(list.stdout.toString()).toBe('')
    const bad = Bun.spawnSync([process.execPath, cli, 'nope'], {
      env,
      cwd: import.meta.dir,
    })
    expect(bad.exitCode).toBe(1)
    expect(bad.stderr.toString()).toContain('usage: catalog publish|list')
  })

  test('db backup (VACUUM INTO) opens as a working gateway database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codemode-backup-'))
    const out = join(dir, 'copy.sqlite')
    let srcDb: ReturnType<typeof openDb> | undefined
    let copyDb: ReturnType<typeof openDb> | undefined
    try {
      srcDb = openDb(':memory:')
      const { token } = createTokenStore(srcDb, () => T0).create({
        label: 'agent',
        scopes: ['todo:read'],
      })
      vacuumBackup(srcDb, out)
      expect(() => vacuumBackup(srcDb!, out)).toThrow(/already exists/)
      copyDb = openDb(out)
      const restored = createTokenStore(copyDb, () => T0)
      expect(restored.authenticate(bearer(token))).not.toBeNull()
    } finally {
      srcDb?.close()
      copyDb?.close()
      cleanup(dir)
    }
  })
})
