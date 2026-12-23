export const HEALTH_QUERY = `{ health {
  gateway { ok version startedAt uptimeMs db products }
  products { product url version health { ok status ms error } ready { ok status ms error } }
  checkedAt } }`

export const PRODUCTS_QUERY = '{ products { product version major url ops } }'

export const TOKENS_QUERY =
  '{ tokens { hash label scopes expiresAt expired revoked createdAt lastUsedAt callsPerMinute bytesPerDay ingress } }'

export const RUNS_QUERY = `query($product: String, $token: String, $error: String, $hours: Int) {
  runs(product: $product, token: $token, error: $error, hours: $hours, limit: 100) {
    hours
    stats { runs errors errorRate p50 p95 }
    products { product runs errors errorRate p50 p95 }
    errorCodes
    runs { runId createdAt kind products token { hash label } ops calls ms resultBytes truncated errorCode }
  } }`

export const BUDGETS_QUERY = `{ budgets { limits { runsPerMinute callsPerMinute bytesPerDay } day resetsAt
  tokens { hash label expired callsThisMinute bytesToday bytesLeft } } }`
