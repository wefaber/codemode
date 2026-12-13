export type Probe = {
  ok: boolean
  status: number | null
  ms: number
  error: string | null
}
export type HealthData = {
  health: {
    gateway: {
      ok: boolean
      version: string
      startedAt: number
      uptimeMs: number
      db: boolean
      products: number
    }
    products: {
      product: string
      url: string
      version: string
      health: Probe
      ready: Probe
    }[]
    checkedAt: number
  }
}
export const HEALTH_QUERY = `{ health {
  gateway { ok version startedAt uptimeMs db products }
  products { product url version health { ok status ms error } ready { ok status ms error } }
  checkedAt } }`

export type Product = {
  product: string
  version: string
  major: number
  url: string
  ops: number
}
export const PRODUCTS_QUERY = '{ products { product version major url ops } }'

export type Op = { id: string; scope: string; summary: string }

export type Token = {
  hash: string
  label: string
  scopes: string[]
  expiresAt: number | null
  expired: boolean
  revoked: boolean
  createdAt: number
  lastUsedAt: number | null
  callsPerMinute: number | null
  bytesPerDay: number | null
  ingress: string | null
}
export const TOKENS_QUERY =
  '{ tokens { hash label scopes expiresAt expired revoked createdAt lastUsedAt callsPerMinute bytesPerDay ingress } }'

export type RunStats = {
  runs: number
  errors: number
  errorRate: number
  p50: number | null
  p95: number | null
}
export type Run = {
  runId: string
  createdAt: number
  kind: string
  products: string[]
  token: { hash: string; label: string | null }
  ops: string[]
  calls: number
  ms: number
  resultBytes: number
  truncated: boolean
  errorCode: string | null
}
export type RunsData = {
  runs: {
    hours: number
    stats: RunStats
    products: (RunStats & { product: string })[]
    errorCodes: string[]
    runs: Run[]
  }
}
export const RUNS_QUERY = `query($product: String, $token: String, $error: String, $hours: Int) {
  runs(product: $product, token: $token, error: $error, hours: $hours, limit: 100) {
    hours
    stats { runs errors errorRate p50 p95 }
    products { product runs errors errorRate p50 p95 }
    errorCodes
    runs { runId createdAt kind products token { hash label } ops calls ms resultBytes truncated errorCode }
  } }`

export type BudgetsData = {
  budgets: {
    limits: {
      runsPerMinute: number
      callsPerMinute: number
      bytesPerDay: number
    }
    day: string
    resetsAt: number
    tokens: {
      hash: string
      label: string
      expired: boolean
      callsThisMinute: number
      bytesToday: number
      bytesLeft: number
    }[]
  }
}
export const BUDGETS_QUERY = `{ budgets { limits { runsPerMinute callsPerMinute bytesPerDay } day resetsAt
  tokens { hash label expired callsThisMinute bytesToday bytesLeft } } }`
