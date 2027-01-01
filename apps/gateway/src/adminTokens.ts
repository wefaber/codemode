import { majorOf, parseSpec } from './catalog.ts'
import {
  agentTokens,
  auditTokenMutation,
  shortHash,
  type AdminContext,
} from './adminContext.ts'
import { AdminError } from './adminHttp.ts'
import { ADMIN_SCOPE, type TokenStore } from './tokens.ts'
import {
  INGRESSES,
  MAX_BYTES_PER_DAY,
  MAX_CALLS_PER_MINUTE,
  parseIngress,
  type Ingress,
} from './token-limits.ts'

export const publishProduct = (
  ctx: AdminContext,
  body: Record<string, unknown>,
) => {
  const { spec, url, acceptMajor } = body
  if (typeof url !== 'string' || url.trim() === '')
    throw new AdminError('VALIDATION', 'Falta la URL del producto')
  if (acceptMajor !== undefined && typeof acceptMajor !== 'boolean')
    throw new AdminError('VALIDATION', 'acceptMajor tiene que ser true o false')
  let parsed
  try {
    parsed = parseSpec(spec)
  } catch (err) {
    throw new AdminError(
      'VALIDATION',
      `El spec no es válido: ${(err as Error).message}`,
    )
  }
  const known = ctx.catalog.get(parsed.product)
  const major = majorOf(parsed.version)!
  if (known && known.major !== major && acceptMajor !== true)
    throw new AdminError(
      'SPEC_MISMATCH',
      `${parsed.product} está en la major ${known.major} y este spec es ${parsed.version}. Los agentes programan contra la forma vieja: confirmá el cambio de major para publicarlo.`,
      {
        product: parsed.product,
        current: known.version,
        next: parsed.version,
      },
    )
  try {
    const entry = ctx.catalog.publish(spec, url.trim(), {
      acceptMajor: acceptMajor === true,
    })
    return {
      product: entry.product,
      version: entry.version,
      major: entry.major,
      url: entry.url,
      ops: entry.spec.ops.length,
      previous: known?.version ?? null,
    }
  } catch (err) {
    throw new AdminError(
      'VALIDATION',
      `No se pudo publicar: ${(err as Error).message}`,
    )
  }
}

/** `undefined` = field absent (keep / no cap), `null` = clear to the global, number = cap. Validated at the edge. */
const limitField = (
  body: Record<string, unknown>,
  key: 'callsPerMinute' | 'bytesPerDay',
): number | null | undefined => {
  if (!(key in body) || body[key] === undefined) return undefined
  const value = body[key]
  if (value === null) return null
  const max =
    key === 'callsPerMinute' ? MAX_CALLS_PER_MINUTE : MAX_BYTES_PER_DAY
  if (
    !Number.isInteger(value) ||
    (value as number) < 1 ||
    (value as number) > max
  )
    throw new AdminError(
      'VALIDATION',
      key === 'callsPerMinute'
        ? `Las llamadas por minuto van de 1 a ${max}, o vacías para usar el límite global`
        : `Los bytes por día van de 1 a ${max}, o vacíos para usar el límite global`,
    )
  return value as number
}

const ingressField = (
  body: Record<string, unknown>,
): Ingress | null | undefined => {
  if (!('ingress' in body) || body.ingress === undefined) return undefined
  if (body.ingress === null) return null
  if (
    typeof body.ingress !== 'string' ||
    !(INGRESSES as readonly string[]).includes(body.ingress)
  )
    throw new AdminError(
      'VALIDATION',
      'El ingress tiene que ser public o tailnet (o vacío si no se registra)',
    )
  return parseIngress(body.ingress)
}

function tokenLabel(label: unknown): string {
  if (typeof label !== 'string' || label.trim() === '' || label.length > 80)
    throw new AdminError('VALIDATION', 'El nombre va de 1 a 80 caracteres')
  return label.trim()
}

function tokenScopes(scopes: unknown): string[] {
  if (!Array.isArray(scopes) || scopes.some((s) => typeof s !== 'string'))
    throw new AdminError(
      'VALIDATION',
      'Los scopes tienen que ser una lista de textos',
    )
  return scopes as string[]
}

function tokenDays(days: unknown): number | null | undefined {
  if (
    days !== undefined &&
    days !== null &&
    (!Number.isInteger(days) || (days as number) < 1 || (days as number) > 3650)
  )
    throw new AdminError(
      'VALIDATION',
      'La duración va de 1 a 3650 días, o vacía para que no venza',
    )
  return days as number | null | undefined
}

export const createToken = (
  ctx: AdminContext,
  body: Record<string, unknown>,
) => {
  const { label, scopes, days } = body
  const callsPerMinute = limitField(body, 'callsPerMinute')
  const bytesPerDay = limitField(body, 'bytesPerDay')
  const ingress = ingressField(body)
  const cleanLabel = tokenLabel(label)
  const cleanScopes = tokenScopes(scopes)
  const cleanDays = tokenDays(days)
  try {
    const { token, hash } = ctx.tokens.create({
      label: cleanLabel,
      scopes: cleanScopes,
      expiresAt:
        typeof cleanDays === 'number'
          ? ctx.now() + cleanDays * 86_400_000
          : null,
      // Absent and null both mean "no per-token cap" at creation.
      callsPerMinute: callsPerMinute ?? null,
      bytesPerDay: bytesPerDay ?? null,
      ingress: ingress ?? null,
    })
    return {
      token,
      hash: shortHash(hash),
      callsPerMinute: callsPerMinute ?? null,
      bytesPerDay: bytesPerDay ?? null,
      ingress: ingress ?? null,
    }
  } catch (err) {
    throw new AdminError(
      'VALIDATION',
      `No se pudo crear: ${(err as Error).message}`,
    )
  }
}

function tokenPrefix(prefix: unknown): string {
  if (typeof prefix !== 'string' || !/^[0-9a-f]{6,64}$/.test(prefix))
    throw new AdminError(
      'VALIDATION',
      'El prefijo del hash tiene que tener 6 o más caracteres hex',
    )
  return prefix
}

function requireAgentToken(ctx: AdminContext, prefix: string) {
  const matches = agentTokens(ctx).filter((t) => t.hash.startsWith(prefix))
  if (matches.length !== 1)
    throw new AdminError(
      'NOT_FOUND',
      'El prefijo tiene que coincidir con exactamente un token de agente',
    )
}

export const setTokenLimits = (
  ctx: AdminContext,
  body: Record<string, unknown>,
) => {
  const prefix = tokenPrefix(body.prefix)
  const callsPerMinute = limitField(body, 'callsPerMinute')
  const bytesPerDay = limitField(body, 'bytesPerDay')
  const ingress = ingressField(body)
  if (
    callsPerMinute === undefined &&
    bytesPerDay === undefined &&
    ingress === undefined
  )
    throw new AdminError('VALIDATION', 'No hay ningún límite para cambiar')
  requireAgentToken(ctx, prefix)
  try {
    const t = ctx.tokens.setLimits(prefix, {
      callsPerMinute,
      bytesPerDay,
      ingress,
    })
    auditTokenMutation(ctx, t.hash, t.label, 'tokens.limits')
    return {
      hash: shortHash(t.hash),
      label: t.label,
      callsPerMinute: t.callsPerMinute,
      bytesPerDay: t.bytesPerDay,
      ingress: t.ingress,
    }
  } catch (err) {
    throw new AdminError(
      'VALIDATION',
      `No se pudieron cambiar los límites: ${(err as Error).message}`,
    )
  }
}

type InspectedToken = NonNullable<ReturnType<TokenStore['inspect']>>

function tokenSelector(params: URLSearchParams): string {
  const selector =
    params.get('selector') ?? params.get('prefix') ?? params.get('label') ?? ''
  if (!selector)
    throw new AdminError(
      'VALIDATION',
      'Falta selector: token, hash, prefijo de hash o label exacto',
    )
  return selector
}

function expectedIngress(params: URLSearchParams): Ingress | null {
  const expectedRaw = params.get('ingress')
  if (expectedRaw === null || expectedRaw === '') return null
  if (!(INGRESSES as readonly string[]).includes(expectedRaw))
    throw new AdminError(
      'VALIDATION',
      'El ingress esperado tiene que ser public o tailnet',
    )
  return parseIngress(expectedRaw)
}

function inspectToken(ctx: AdminContext, selector: string): InspectedToken {
  let found: InspectedToken | null
  try {
    found = ctx.tokens.inspect(selector)
  } catch (err) {
    throw new AdminError('VALIDATION', (err as Error).message)
  }
  if (!found)
    throw new AdminError(
      'NOT_FOUND',
      'Ese token no está en el gateway (ni por hash, prefijo ni label)',
    )
  return found
}

function tokenProblems(
  ctx: AdminContext,
  found: InspectedToken,
  expected: Ingress | null,
): string[] {
  const problems: string[] = []
  if (found.scopes.includes(ADMIN_SCOPE))
    problems.push(
      'Es un token admin del panel, no un token de agente de un producto',
    )
  if (found.revoked)
    problems.push(
      'El token está revocado en el gateway: el agente recibe UNAUTHENTICATED; hay que provisionar uno nuevo',
    )
  if (found.expiresAt !== null && found.expiresAt <= ctx.now())
    problems.push('El token está vencido en el gateway')
  if (expected !== null && found.ingress === null)
    problems.push(
      `El gateway no tiene ingress registrado para este token: reprovisionarlo con --ingress ${expected} (el mismo que pide el producto)`,
    )
  else if (expected !== null && found.ingress !== expected)
    problems.push(
      `Ingress distinto: el gateway registró "${found.ingress}" y se esperaba "${expected}" para la ruta por la que llega el producto; el producto responde UNAUTHENTICATED`,
    )
  return problems
}

/**
 * Verifies the gateway half of a product+gateway token pair (#32) instead of a mute UNAUTHENTICATED later:
 * revoked/expired here, and the ingress recorded at provision time against the ingress the caller expects
 * for the path the product is reached on (`public` vs `tailnet`). The product half lives in the product repo.
 */
export const checkToken = (ctx: AdminContext, params: URLSearchParams) => {
  const selector = tokenSelector(params)
  const expected = expectedIngress(params)
  const found = inspectToken(ctx, selector)
  const problems = tokenProblems(ctx, found, expected)
  return {
    token: {
      hash: shortHash(found.hash),
      label: found.label,
      scopes: found.scopes,
      expiresAt: found.expiresAt,
      expired: found.expiresAt !== null && found.expiresAt <= ctx.now(),
      revoked: found.revoked,
      callsPerMinute: found.callsPerMinute,
      bytesPerDay: found.bytesPerDay,
      ingress: found.ingress,
    },
    expectedIngress: expected,
    ok: problems.length === 0,
    problems,
  }
}

export const revokeToken = (
  ctx: AdminContext,
  body: Record<string, unknown>,
) => {
  const prefix = tokenPrefix(body.prefix)
  requireAgentToken(ctx, prefix)
  try {
    const t = ctx.tokens.revoke(prefix)
    return { hash: shortHash(t.hash), label: t.label }
  } catch {
    throw new AdminError(
      'NOT_FOUND',
      'El prefijo tiene que coincidir con exactamente un token',
    )
  }
}
