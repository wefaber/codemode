export type SeoReport = {
  checkedAt: string
  url: string
  status: number
  responseMs: number
  https: boolean
  title: string | null
  titleLength: number
  description: string | null
  descriptionLength: number
  canonical: string | null
  lang: string | null
  h1Count: number
  noindex: boolean
  openGraph: boolean
  structuredData: boolean
  robots: { found: boolean; blocksAll: boolean; sitemaps: number }
  sitemap: { url: string | null; found: boolean; urls: number | null }
  issues: string[]
}

export type SeoSource = {
  check(url: string): Promise<SeoReport>
}
