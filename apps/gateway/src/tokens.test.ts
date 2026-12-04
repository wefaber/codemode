import { describe, expect, test } from 'bun:test'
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
