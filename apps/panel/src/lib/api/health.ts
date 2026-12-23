export type Probe = {
  ok: boolean
  status: number | null
  ms: number
  error: string | null
}

export type Health = {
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

export type HealthData = { health: Health }
