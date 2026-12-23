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

export type BudgetToken = {
  hash: string
  label: string
  expired: boolean
  callsThisMinute: number
  callsPerMinute: number
  bytesToday: number
  bytesPerDay: number
  bytesLeft: number
}

export type Budgets = {
  limits: { runsPerMinute: number; callsPerMinute: number; bytesPerDay: number }
  day: string
  resetsAt: number
  tokens: BudgetToken[]
}

export type BudgetsData = { budgets: Budgets }
