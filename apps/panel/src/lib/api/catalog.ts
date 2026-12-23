export type Product = {
  product: string
  version: string
  major: number
  url: string
  ops: number
}

export type Op = { id: string; scope: string; summary: string }

export type ProductOps = { product: string; version: string; ops: Op[] }
