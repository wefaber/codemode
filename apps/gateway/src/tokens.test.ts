import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from './db.ts'
import { createTokenStore, parseAuthorization } from './tokens.ts'

const T0 = 1_800_000_000_000

const withAuthorization = (value: string | null) =>
  new Request('http://gateway.test/mcp', {
    method: 'POST',
    headers: value === null ? {} : { authorization: value },
  })

describe('parseAuthorization', () => {
  test.each([
    ['Bearer wcm_x'],
    ['bearer wcm_x'],
    ['BEARER wcm_x'],
    ['Bearer   wcm_x'],
    ['wcm_x'],
  ])('accepts %p', (header) => {
    expect(parseAuthorization(header)).toBe('wcm_x')
  })

  test.each([
    [null],
    [''],
    ['Basic abc'],
    ['Bearer'],
    ['bearer'],
    ['Bearer a b'],
    ['wcm_x extra'],
    [' wcm_x'],
    ['wcm_x '],
  ])('rejects %p', (header) => {
    expect(parseAuthorization(header)).toBeNull()
  })
})

describe('token store authenticate', () => {
  test('a bare token resolves to the same principal as with Bearer', () => {
    const tokens = createTokenStore(openDb(':memory:'), () => T0)
    const { token, hash } = tokens.create({
      label: 'agent',
      scopes: ['todo:read', 'note:write'],
    })
    const withScheme = tokens.authenticate(withAuthorization(`Bearer ${token}`))
    const bare = tokens.authenticate(withAuthorization(token))
    expect(bare).not.toBeNull()
    expect(bare).toEqual(withScheme)
    expect(bare?.tokenId).toBe(hash)
    expect(bare?.scopes).toEqual(['todo:read', 'note:write'])
  })

  test('an imported product token also works bare', () => {
    const tokens = createTokenStore(openDb(':memory:'), () => T0)
    const hash = tokens.importToken({
      token: 'mck_abc123',
      label: 'checklist',
      scopes: ['checklist:read'],
    })
    expect(tokens.authenticate(withAuthorization('mck_abc123'))?.tokenId).toBe(
      hash,
    )
  })

  test('a missing, unknown, malformed or other-scheme header is null', () => {
    const tokens = createTokenStore(openDb(':memory:'), () => T0)
    const { token } = tokens.create({ label: 'agent', scopes: ['todo:read'] })
    for (const header of [
      null,
      '',
      'wcm_unknown',
      'Bearer wcm_unknown',
      `Basic ${token}`,
      'Bearer',
      `Bearer ${token} extra`,
      `${token} extra`,
    ])
      expect(tokens.authenticate(withAuthorization(header))).toBeNull()
  })

  test('a revoked bare token is null', () => {
    const tokens = createTokenStore(openDb(':memory:'), () => T0)
    const { token, hash } = tokens.create({
      label: 'agent',
      scopes: ['todo:read'],
    })
    expect(tokens.authenticate(withAuthorization(token))).not.toBeNull()
    tokens.revoke(hash.slice(0, 8))
    expect(tokens.authenticate(withAuthorization(token))).toBeNull()
    expect(tokens.authenticate(withAuthorization(`Bearer ${token}`))).toBeNull()
  })

  test('an expired bare token is null', () => {
    let t = T0
    const tokens = createTokenStore(openDb(':memory:'), () => t)
    const { token } = tokens.create({
      label: 'agent',
      scopes: ['todo:read'],
      expiresAt: T0 + 1000,
    })
    expect(tokens.authenticate(withAuthorization(token))).not.toBeNull()
    t = T0 + 1000
    expect(tokens.authenticate(withAuthorization(token))).toBeNull()
    expect(tokens.authenticate(withAuthorization(`Bearer ${token}`))).toBeNull()
  })
})

describe('per-token limits and ingress (#30, #32)', () => {
  test('created with caps, the principal carries them; unset means null (global)', () => {
    const tokens = createTokenStore(openDb(':memory:'), () => T0)
    const capped = tokens.create({
      label: 'capped',
      scopes: ['todo:read'],
      callsPerMinute: 5,
      bytesPerDay: 1024,
      ingress: 'public',
    })
    const plain = tokens.create({ label: 'plain', scopes: ['todo:read'] })
    const auth = (t: string) => tokens.authenticate(withAuthorization(t))!
    expect(auth(capped.token)).toMatchObject({
      callsPerMinute: 5,
      bytesPerDay: 1024,
      ingress: 'public',
    })
    expect(auth(plain.token)).toMatchObject({
      callsPerMinute: null,
      bytesPerDay: null,
      ingress: null,
    })
  })

  test('setLimits sets, keeps and clears (null = back to the global)', () => {
    const tokens = createTokenStore(openDb(':memory:'), () => T0)
    const { hash } = tokens.create({ label: 'a', scopes: ['todo:read'] })
    const prefix = hash.slice(0, 12)
    expect(tokens.setLimits(prefix, { callsPerMinute: 7 }).callsPerMinute).toBe(
      7,
    )
    // omitted fields keep their value
    const after = tokens.setLimits(prefix, { bytesPerDay: 2048 })
    expect(after.callsPerMinute).toBe(7)
    expect(after.bytesPerDay).toBe(2048)
    const cleared = tokens.setLimits(prefix, { callsPerMinute: null })
    expect(cleared.callsPerMinute).toBeNull()
    expect(cleared.bytesPerDay).toBe(2048)
    expect(tokens.setLimits(prefix, { ingress: 'tailnet' }).ingress).toBe(
      'tailnet',
    )
    expect(tokens.setLimits(prefix, { ingress: null }).ingress).toBeNull()
  })

  test('caps are validated', () => {
    const tokens = createTokenStore(openDb(':memory:'), () => T0)
    expect(() =>
      tokens.create({ label: 'a', scopes: ['todo:read'], callsPerMinute: 0 }),
    ).toThrow(/callsPerMinute/)
    expect(() =>
      tokens.create({ label: 'a', scopes: ['todo:read'], bytesPerDay: 1.5 }),
    ).toThrow(/bytesPerDay/)
    expect(() => tokens.setLimits('abc123', { callsPerMinute: -3 })).toThrow()
  })

  test('provision imports a product token and refreshes it instead of failing on the second run', () => {
    const tokens = createTokenStore(openDb(':memory:'), () => T0)
    const first = tokens.provision({
      token: 'mck_product_one',
      label: 'checklist agent',
      scopes: ['checklist:read'],
      ingress: 'tailnet',
    })
    tokens.revoke(first.slice(0, 12))
    const again = tokens.provision({
      token: 'mck_product_one',
      label: 'checklist agent',
      scopes: ['checklist:write'],
      ingress: 'public',
      callsPerMinute: 30,
    })
    expect(again).toBe(first)
    const found = tokens.inspect('mck_product_one')!
    expect(found).toMatchObject({
      scopes: ['checklist:write'],
      ingress: 'public',
      callsPerMinute: 30,
      revoked: false,
    })
    expect(
      tokens.authenticate(withAuthorization('mck_product_one')),
    ).not.toBeNull()
  })

  test('inspect resolves by plain token, full hash, prefix and exact label; null and ambiguous', () => {
    const tokens = createTokenStore(openDb(':memory:'), () => T0)
    const a = tokens.create({ label: 'agent-a', scopes: ['todo:read'] })
    tokens.create({ label: 'agent-a', scopes: ['todo:read'] })
    expect(tokens.inspect(a.token)?.hash).toBe(a.hash)
    expect(tokens.inspect(a.hash)?.label).toBe('agent-a')
    expect(tokens.inspect(a.hash.slice(0, 8))?.hash).toBe(a.hash)
    expect(() => tokens.inspect('agent-a')).toThrow(/matches 2 tokens by label/)
    expect(tokens.inspect('wcm_gateway_nope')).toBeNull()
  })

  test('an existing database gains the columns in place and keeps its tokens', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codemode-db-'))
    const path = join(dir, 'gateway.sqlite')
    try {
      // A pre-#30 database: tokens without the new columns, one row in it.
      const old = new Database(path, { create: true })
      old.exec(
        `CREATE TABLE tokens (
           token_hash TEXT PRIMARY KEY, label TEXT NOT NULL, scopes TEXT NOT NULL,
           expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
         )`,
      )
      old
        .prepare('INSERT INTO tokens VALUES (?, ?, ?, NULL, 0, ?)')
        .run('f'.repeat(64), 'legacy', 'todo:read', T0)
      old.close()

      const db = openDb(path)
      const tokens = createTokenStore(db, () => T0)
      const [legacy] = tokens.list()
      expect(legacy).toMatchObject({
        label: 'legacy',
        callsPerMinute: null,
        bytesPerDay: null,
        ingress: null,
      })
      const updated = tokens.setLimits('f'.repeat(12), { callsPerMinute: 9 })
      expect(updated.callsPerMinute).toBe(9)
      // Reopening an already-migrated database is a no-op.
      db.close()
      const againDb = openDb(path)
      const again = createTokenStore(againDb, () => T0)
      expect(again.list()[0]!.callsPerMinute).toBe(9)
      againDb.close()
    } finally {
      // WAL sidecars can keep the temp dir busy for a moment on Windows; a leftover temp dir is harmless.
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        /* best-effort cleanup */
      }
    }
  })
})
