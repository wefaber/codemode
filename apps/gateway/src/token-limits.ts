/** How the product is reached for this token's pair (#32): the product-side token requires this ingress to match
 * the path the gateway's request arrives on. Recorded at import/provision time; the gateway never enforces it. */
export type Ingress = 'public' | 'tailnet'

export const INGRESSES: readonly Ingress[] = ['public', 'tailnet']

/** Per-token caps (#30). A `null` cap means "no per-token limit": the global env limit applies. */
export const MAX_CALLS_PER_MINUTE = 1_000_000
export const MAX_BYTES_PER_DAY = 1_099_511_627_776 // 1 TiB

export function checkLimit(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new Error(`${name} must be an integer between 1 and ${max}`)
}

export function parseIngress(value: string): Ingress {
  if (!(INGRESSES as readonly string[]).includes(value))
    throw new Error(`Invalid ingress "${value}": expected public or tailnet`)
  return value as Ingress
}

export type TokenLimits = {
  label: string
  scopes: readonly string[]
  expiresAt?: number | null
  callsPerMinute?: number | null
  bytesPerDay?: number | null
  ingress?: Ingress | null
}

/**
 * A token as carried by the portable export manifest (#18 follow-up): everything needed to rebuild the row
 * from its stored hash alone. There is deliberately no plain token — authentication hashes the presented
 * candidate and compares to this stored hash (`authenticate` below), so restoring the hash restores the token.
 */
export type RestorableToken = TokenLimits & {
  hash: string
  revoked?: boolean
}
