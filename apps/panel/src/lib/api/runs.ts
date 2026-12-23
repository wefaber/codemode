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

export type Runs = {
  window: { hours: number }
  stats: RunStats
  products: (RunStats & { product: string })[]
  errorCodes: string[]
  runs: Run[]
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
