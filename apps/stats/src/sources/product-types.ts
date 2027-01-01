import type { Day } from '../day.ts'
import type { Range } from '../range.ts'

export type Release = { version: string; date: Day; title: string | null }

export type ProductDay = { date: Day; accounts: number; feedback: number }

/** What a product's stats endpoint answers (see README: "Product source contract"). Aggregates only. */
export type ProductStats = {
  version: string | null
  releases: Release[]
  daily: ProductDay[]
  feedback: { open: number; total: number } | null
  accounts: { total: number } | null
}

export type ProductSource = {
  stats(url: string, token: string, range: Range): Promise<ProductStats>
}
