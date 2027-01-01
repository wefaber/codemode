import type { SourceErrorKind } from './sources/errors.ts'
import type { ProductSource } from './sources/product-types.ts'
import type { SearchSource } from './sources/search-types.ts'
import type { SeoSource } from './sources/seo-types.ts'
import type { TrafficSource } from './sources/traffic-types.ts'

export type Sources = {
  search: SearchSource | null
  traffic: TrafficSource | null
  seo: SeoSource
  product: ProductSource
}

export type Failure = { ok: false; error: SourceErrorKind }

export type SectionName = 'search' | 'traffic' | 'seo' | 'product'
