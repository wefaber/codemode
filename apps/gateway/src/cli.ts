/**
 * Admin of the gateway's catalog and tokens. Runs on the host that holds the database.
 *
 *   bun src/cli.ts catalog publish <spec.json> --url <https://product> [--accept-major]
 *   bun src/cli.ts catalog list
 *   bun src/cli.ts token create --label <name> --scopes a:read,b:write [--days 90]
 *         [--calls-per-minute N] [--bytes-per-day N] [--ingress public|tailnet]
 *   bun src/cli.ts token import --label <name> --scopes a:read   (token on stdin)
 *   bun src/cli.ts token provision --label <name> --scopes a:read --ingress public|tailnet
 *         [--product <name>] [--days 90] [--calls-per-minute N] [--bytes-per-day N]
 *         [--token-file <path>] [--env-out <path>] [--env-var <NAME>]   (token on stdin or in the file)
 *   bun src/cli.ts token check <token|hash|hash-prefix|label> [--ingress public|tailnet]
 *   bun src/cli.ts token limits <hash-prefix> [--calls-per-minute N|none] [--bytes-per-day N|none]
 *         [--ingress public|tailnet|none]
 *   bun src/cli.ts token list
 *   bun src/cli.ts token revoke <hash-prefix>
 *   bun src/cli.ts token admin-create --label <name> [--days 365]   (for the panel process, D6)
 *   bun src/cli.ts catalog export [--out <manifest.json>]   (portable manifest: catalog + token hashes, #18)
 *   bun src/cli.ts catalog restore --from-manifest <manifest.json> [--accept-major]
 *   bun src/cli.ts token restore --from-manifest <manifest.json>
 *   bun src/cli.ts db backup --out <copy.sqlite>   (consistent VACUUM INTO copy, never a hot file copy)
 *
 * `provision` is the gateway half of an agent-token pair (#32): create the token in the PRODUCT first (its
 * `api_tokens` row, with the ingress the product will require), then provision the same plain token here.
 * It imports-or-refreshes the gateway row, records the expected ingress, and optionally writes the secret
 * to an env file (mode 600). It never prints the token.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import type { Database } from 'bun:sqlite'
import { defaultDbPath } from './config.ts'
import { createCatalog, type Catalog, type ProductEntry } from './catalog.ts'
import { openDb } from './db.ts'
import {
  createTokenStore,
  INGRESSES,
  parseIngress,
  type Ingress,
  type TokenStore,
} from './tokens.ts'

function parse(argv: string[]) {
  const pos: string[] = []
  const opts = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!
    if (!tok.startsWith('--')) {
      pos.push(tok)
      continue
    }
    const name = tok.slice(2)
    if (name === 'accept-major') {
      opts.set(name, 'true')
      continue
    }
    const value = argv[++i]
    if (value === undefined) throw new Error(`--${name} needs a value`)
    opts.set(name, value)
  }
  return { pos, opts }
}

const need = (opts: Map<string, string>, name: string) => {
  const v = opts.get(name)
  if (!v) throw new Error(`--${name} is required`)
  return v
}

const scopesOf = (opts: Map<string, string>) =>
  need(opts, 'scopes')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

const expiry = (opts: Map<string, string>) => {
  const days = opts.get('days')
  return days ? Date.now() + Number(days) * 86_400_000 : null
}

/** A numeric cap option: absent → undefined (keep / no cap), `none` → null (clear to the global), else the number. */
const capOpt = (
  opts: Map<string, string>,
  name: string,
): number | null | undefined => {
  const raw = opts.get(name)
  if (raw === undefined) return undefined
  if (raw === 'none') return null
  const n = Number(raw)
  if (!Number.isInteger(n))
    throw new Error(`--${name} must be a positive integer or none`)
  return n
}

const ingressOpt = (
  opts: Map<string, string>,
  name = 'ingress',
): Ingress | null | undefined => {
  const raw = opts.get(name)
  if (raw === undefined) return undefined
  if (raw === 'none') return null
  return parseIngress(raw)
}

/** The ingress a catalog URL implies: the gateway reaches the product at that URL, so a tailnet-only host
 * (a `*.ts.net` name or a CGNAT address) means the request arrives over the tailnet; anything else is public,
 * including a `unix` host (a local socket product, reached over the socket, never the network). */
function ingressForUrl(url: string): Ingress {
  const host = new URL(url).hostname.toLowerCase()
  if (host === 'unix') return 'public'
  if (host.endsWith('.ts.net')) return 'tailnet'
  const cgnat = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
  return cgnat ? 'tailnet' : 'public'
}

/** One product in the export manifest: exactly what `catalog publish <spec> --url <url>` consumes. */
export type ExportedProduct = { spec: ProductEntry['spec']; url: string }

/**
 * One token in the export manifest (#18 follow-up). `hash` is the stored sha256 — the only credential
 * material in the manifest, and not a usable token by itself: `authenticate` hashes whatever is presented
 * and compares, so a hash alone cannot log in, but the plain token that produced it still can. Treat the
 * manifest file as sensitive anyway. Deliberately absent: the plain token (never stored) and `createdAt`.
 */
export type ExportedToken = {
  label: string
  hash: string
  scopes: string[]
  expiresAt: number | null
  revoked: boolean
  ingress: Ingress | null
  callsPerMinute: number | null
  bytesPerDay: number | null
}

/**
 * The portable gateway state (#18 follow-up, ADR D7): catalog + tokens only. Audit (`runs`) and budget
 * counters (`usage`, `call_usage`) are NOT in the manifest and are lost in a contingency restore — accepted
 * by D7; a full-fidelity copy is `db backup` (VACUUM INTO) instead.
 */
export type GatewayManifest = {
  version: 1
  exportedAt: number
  products: ExportedProduct[]
  tokens: ExportedToken[]
}

export function buildManifest(
  catalog: Catalog,
  tokens: TokenStore,
  now: () => number = Date.now,
): GatewayManifest {
  return {
    version: 1,
    exportedAt: now(),
    products: catalog.list().map((p) => ({ spec: p.spec, url: p.url })),
    tokens: tokens.list().map((t) => ({
      label: t.label,
      hash: t.hash,
      scopes: [...t.scopes],
      expiresAt: t.expiresAt,
      revoked: t.revoked,
      ingress: t.ingress,
      callsPerMinute: t.callsPerMinute,
      bytesPerDay: t.bytesPerDay,
    })),
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const numOrNull = (v: unknown, what: string): number | null => {
  if (v === null) return null
  if (typeof v !== 'number' || !Number.isFinite(v))
    throw new Error(`manifest: ${what} must be a number or null`)
  return v
}

/** Validates the envelope and every token row; product specs are re-validated by `catalog.publish` on restore. */
export function parseManifest(raw: unknown): GatewayManifest {
  if (!isRecord(raw)) throw new Error('manifest must be a JSON object')
  if (raw.version !== 1)
    throw new Error(
      `manifest version must be 1, got ${JSON.stringify(raw.version)}`,
    )
  if (typeof raw.exportedAt !== 'number' || !Number.isFinite(raw.exportedAt))
    throw new Error('manifest exportedAt must be a number')
  if (!Array.isArray(raw.products) || !Array.isArray(raw.tokens))
    throw new Error('manifest needs products[] and tokens[] arrays')
  const products: ExportedProduct[] = raw.products.map((p, i) => {
    if (
      !isRecord(p) ||
      !('spec' in p) ||
      typeof p.url !== 'string' ||
      p.url === ''
    )
      throw new Error(`manifest products[${i}] must be {spec, url}`)
    return { spec: p.spec as ProductEntry['spec'], url: p.url }
  })
  const tokens: ExportedToken[] = raw.tokens.map((t, i) => {
    if (!isRecord(t)) throw new Error(`manifest tokens[${i}] must be an object`)
    if (typeof t.hash !== 'string' || !/^[0-9a-f]{64}$/.test(t.hash))
      throw new Error(
        `manifest tokens[${i}].hash must be a stored sha256 (64 lowercase hex)`,
      )
    if (typeof t.label !== 'string' || t.label === '')
      throw new Error(`manifest tokens[${i}].label must be a non-empty string`)
    if (
      !Array.isArray(t.scopes) ||
      t.scopes.length === 0 ||
      t.scopes.some((s) => typeof s !== 'string')
    )
      throw new Error(
        `manifest tokens[${i}].scopes must be a non-empty string[]`,
      )
    if (typeof t.revoked !== 'boolean')
      throw new Error(`manifest tokens[${i}].revoked must be a boolean`)
    if (t.ingress !== null && t.ingress !== 'public' && t.ingress !== 'tailnet')
      throw new Error(
        `manifest tokens[${i}].ingress must be public, tailnet or null`,
      )
    return {
      label: t.label,
      hash: t.hash,
      scopes: t.scopes as string[],
      expiresAt: numOrNull(t.expiresAt, `tokens[${i}].expiresAt`),
      revoked: t.revoked,
      ingress: t.ingress as Ingress | null,
      callsPerMinute: numOrNull(
        t.callsPerMinute,
        `tokens[${i}].callsPerMinute`,
      ),
      bytesPerDay: numOrNull(t.bytesPerDay, `tokens[${i}].bytesPerDay`),
    }
  })
  return { version: 1, exportedAt: raw.exportedAt, products, tokens }
}

export function readManifest(path: string): GatewayManifest {
  return parseManifest(JSON.parse(readFileSync(path, 'utf8')) as unknown)
}

/**
 * Replays a manifest: products through the same `catalog.publish` a live publish uses (so specs are
 * re-validated and a conflicting major still needs `--accept-major`), tokens through the hash-based
 * upsert in the token store. Idempotent: publishing the same spec and restoring the same hashes again
 * leaves the same catalog and token rows.
 */
export function applyManifest(
  manifest: GatewayManifest,
  catalog: Catalog,
  tokens: TokenStore,
  opts: {
    acceptMajor?: boolean
    products?: boolean
    tokensOnly?: boolean
  } = {},
): { products: number; tokens: number } {
  let products = 0
  if (opts.products !== false && !opts.tokensOnly) {
    for (const p of manifest.products) {
      catalog.publish(p.spec, p.url, { acceptMajor: opts.acceptMajor })
      products++
    }
  }
  let restoredTokens = 0
  for (const t of manifest.tokens) {
    tokens.restore(t)
    restoredTokens++
  }
  return { products, tokens: restoredTokens }
}

/** A consistent SQLite copy via `VACUUM INTO` — safe against a live WAL database, unlike copying the file. */
export function vacuumBackup(db: Database, outPath: string): string {
  if (existsSync(outPath))
    throw new Error(
      `backup output ${outPath} already exists; refusing to overwrite`,
    )
  mkdirSync(dirname(outPath), { recursive: true })
  db.exec(`VACUUM INTO '${outPath.replaceAll("'", "''")}'`)
  chmodSync(outPath, 0o600)
  return outPath
}

function writeSecretFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, { mode: 0o600 })
  chmodSync(path, 0o600)
}

function writeEnvFile(path: string, varName: string, token: string): void {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(varName))
    throw new Error(
      `--env-var "${varName}" must be an env var name (A-Z, 0-9, _)`,
    )
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${varName}=${token}\n`, { mode: 0o600 })
  chmodSync(path, 0o600)
}

async function main(argv: string[]): Promise<void> {
  const [group, action, ...rest] = argv
  const { pos, opts } = parse(rest)
  const db = openDb(defaultDbPath())
  const catalog = createCatalog(db)
  const tokens = createTokenStore(db)

  if (group === 'catalog' && action === 'publish') {
    const file = pos[0]
    if (!file) throw new Error('catalog publish needs <spec.json>')
    const entry = catalog.publish(
      JSON.parse(await Bun.file(file).text()),
      need(opts, 'url'),
      { acceptMajor: opts.has('accept-major') },
    )
    console.log(
      `published ${entry.product}@${entry.version} (major ${entry.major}, ${entry.spec.ops.length} ops) -> ${entry.url}`,
    )
  } else if (group === 'db' && action === 'backup') {
    const out = need(opts, 'out')
    vacuumBackup(db, out)
    console.log(`backup written: ${out} (VACUUM INTO, mode 600)`)
  } else if (group === 'catalog' && action === 'export') {
    const text = `${JSON.stringify(buildManifest(catalog, tokens), null, 2)}\n`
    const out = opts.get('out')
    if (out) {
      writeSecretFile(out, text)
      console.log(
        `manifest written: ${out} (mode 600; token hashes only, no plain tokens)`,
      )
    } else {
      process.stdout.write(text)
    }
  } else if (group === 'catalog' && action === 'restore') {
    const file = opts.get('from-manifest') ?? pos[0]
    if (!file)
      throw new Error('catalog restore needs --from-manifest <manifest.json>')
    const counts = applyManifest(readManifest(file), catalog, tokens, {
      acceptMajor: opts.has('accept-major'),
    })
    console.log(
      `restored ${counts.products} product(s), ${counts.tokens} token(s) from ${file}`,
    )
  } else if (group === 'catalog' && action === 'list') {
    for (const p of catalog.list())
      console.log(
        `${p.product.padEnd(14)} ${p.version.padEnd(10)} ${String(p.spec.ops.length).padStart(3)} ops  ${p.url}`,
      )
  } else if (group === 'token' && action === 'create') {
    const { token, hash } = tokens.create({
      label: need(opts, 'label'),
      scopes: scopesOf(opts),
      expiresAt: expiry(opts),
      callsPerMinute: capOpt(opts, 'calls-per-minute') ?? null,
      bytesPerDay: capOpt(opts, 'bytes-per-day') ?? null,
      ingress: ingressOpt(opts) ?? null,
    })
    console.log(`hash:  ${hash.slice(0, 12)}`)
    console.log(`token: ${token}`)
    console.error(
      'Shown once. Store it in the agent now; only its hash is kept.',
    )
  } else if (group === 'token' && action === 'admin-create') {
    const { token, hash } = tokens.createAdmin({
      label: need(opts, 'label'),
      expiresAt: expiry(opts),
    })
    console.log(`hash:  ${hash.slice(0, 12)}`)
    console.log(`token: ${token}`)
    console.error(
      'Shown once. Put it in ~/deploy/env/codemode-panel.env as WCM_ADMIN_TOKEN; only its hash is kept.',
    )
  } else if (group === 'token' && action === 'import') {
    const token = (await Bun.stdin.text()).trim()
    if (!token) throw new Error('token import reads the token from stdin')
    const hash = tokens.importToken({
      token,
      label: need(opts, 'label'),
      scopes: scopesOf(opts),
      expiresAt: expiry(opts),
      callsPerMinute: capOpt(opts, 'calls-per-minute') ?? null,
      bytesPerDay: capOpt(opts, 'bytes-per-day') ?? null,
      ingress: ingressOpt(opts) ?? null,
    })
    console.log(`imported ${hash.slice(0, 12)}`)
  } else if (group === 'token' && action === 'provision') {
    const tokenFile = opts.get('token-file')
    const token = (
      tokenFile ? await Bun.file(tokenFile).text() : await Bun.stdin.text()
    ).trim()
    if (!token || /\s/.test(token))
      throw new Error(
        'token provision needs ONE plain token, on stdin or in --token-file. ' +
          'Create the token in the product first (its api_tokens row, with its ingress), then provision the same secret here.',
      )
    let ingress = ingressOpt(opts) ?? null
    const product = opts.get('product')
    if (product) {
      const entry = catalog.get(product)
      if (!entry) throw new Error(`--product ${product} is not in the catalog`)
      const derived = ingressForUrl(entry.url)
      if (ingress === null) ingress = derived
      else if (ingress !== derived)
        console.error(
          `warning: --ingress ${ingress} differs from ${derived}, which the catalog URL ${entry.url} implies. ` +
            'The product will answer UNAUTHENTICATED if this guess is wrong: the token ingress must match the path the gateway arrives on.',
        )
    }
    if (ingress === null)
      throw new Error(
        '--ingress is required (public|tailnet), or pass --product to derive it from the catalog URL ' +
          `(valid values: ${INGRESSES.join(', ')})`,
      )
    const hash = tokens.provision({
      token,
      label: need(opts, 'label'),
      scopes: scopesOf(opts),
      expiresAt: expiry(opts),
      callsPerMinute: capOpt(opts, 'calls-per-minute') ?? null,
      bytesPerDay: capOpt(opts, 'bytes-per-day') ?? null,
      ingress,
    })
    console.log(
      `provisioned ${hash.slice(0, 12)} ingress=${ingress} (metadata only; the secret was not printed)`,
    )
    const envOut = opts.get('env-out')
    if (envOut) {
      writeEnvFile(envOut, opts.get('env-var') ?? 'WCM_AGENT_TOKEN', token)
      console.log(`env written: ${envOut} (mode 600)`)
    } else {
      console.error(
        'warning: no --env-out given; the secret is NOT stored anywhere by this command. ' +
          'Pass --env-out ~/deploy/env/<agent>.env so it lands mode 600.',
      )
    }
  } else if (group === 'token' && action === 'check') {
    const selector = pos[0]
    if (!selector)
      throw new Error(
        'token check needs a selector: plain token, full hash, hash prefix (6+ hex) or exact label',
      )
    const expected = ingressOpt(opts) ?? null
    const found = tokens.inspect(selector)
    if (!found) {
      console.log(`FAIL ${selector}: no such token in the gateway`)
      process.exitCode = 1
    } else {
      const problems: string[] = []
      if (found.revoked) problems.push('revoked in the gateway')
      if (found.expiresAt !== null && found.expiresAt <= Date.now())
        problems.push('expired in the gateway')
      if (found.scopes.includes('admin'))
        problems.push('it is a panel admin token, not an agent token')
      if (expected !== null && found.ingress === null)
        problems.push(
          `no ingress recorded in the gateway; re-run token provision --ingress ${expected}`,
        )
      else if (expected !== null && found.ingress !== expected)
        problems.push(
          `ingress mismatch: gateway recorded "${found.ingress}", expected "${expected}"; the product answers UNAUTHENTICATED on a mismatch`,
        )
      console.log(
        `${found.hash.slice(0, 12)}  ${found.label}  scopes=${found.scopes.join(',')}` +
          `  ingress=${found.ingress ?? '(none recorded)'}` +
          `  callsPerMinute=${found.callsPerMinute ?? '(global)'}` +
          `  bytesPerDay=${found.bytesPerDay ?? '(global)'}`,
      )
      for (const p of problems)
        console.log(`FAIL ${found.hash.slice(0, 12)}: ${p}`)
      if (problems.length) process.exitCode = 1
      else
        console.log(
          `OK ${found.hash.slice(0, 12)}${expected ? ` ingress=${expected}` : ''}`,
        )
    }
  } else if (group === 'token' && action === 'limits') {
    const prefix = pos[0]
    if (!prefix) throw new Error('token limits needs <hash-prefix>')
    const callsPerMinute = capOpt(opts, 'calls-per-minute')
    const bytesPerDay = capOpt(opts, 'bytes-per-day')
    const ingress = ingressOpt(opts)
    if (
      callsPerMinute === undefined &&
      bytesPerDay === undefined &&
      ingress === undefined
    )
      throw new Error(
        'token limits needs at least one of --calls-per-minute, --bytes-per-day, --ingress (value or none to clear)',
      )
    const updated = tokens.setLimits(prefix, {
      callsPerMinute,
      bytesPerDay,
      ingress,
    })
    console.log(
      `limits ${updated.hash.slice(0, 12)} (${updated.label}): callsPerMinute=${updated.callsPerMinute ?? '(global)'} bytesPerDay=${updated.bytesPerDay ?? '(global)'} ingress=${updated.ingress ?? '(none)'}`,
    )
  } else if (group === 'token' && action === 'restore') {
    const file = opts.get('from-manifest') ?? pos[0]
    if (!file)
      throw new Error('token restore needs --from-manifest <manifest.json>')
    const counts = applyManifest(readManifest(file), catalog, tokens, {
      tokensOnly: true,
    })
    console.log(
      `restored ${counts.tokens} token(s) from ${file} (products untouched)`,
    )
  } else if (group === 'token' && action === 'list') {
    for (const t of tokens.list())
      console.log(
        `${t.hash.slice(0, 12)}  ${t.label.padEnd(20)} ${t.scopes.join(',')}` +
          `${t.callsPerMinute !== null ? `  calls/min=${t.callsPerMinute}` : ''}` +
          `${t.bytesPerDay !== null ? `  bytes/day=${t.bytesPerDay}` : ''}` +
          `${t.ingress !== null ? `  ingress=${t.ingress}` : ''}` +
          `${t.revoked ? '  [revoked]' : ''}${t.expiresAt && t.expiresAt <= Date.now() ? '  [expired]' : ''}`,
      )
  } else if (group === 'token' && action === 'revoke') {
    const prefix = pos[0]
    if (!prefix) throw new Error('token revoke needs <hash-prefix>')
    const t = tokens.revoke(prefix)
    console.log(`revoked ${t.hash.slice(0, 12)} (${t.label})`)
  } else {
    throw new Error(
      'usage: catalog publish|list|export|restore, token create|admin-create|import|provision|check|limits|list|revoke|restore, db backup (see the header of src/cli.ts)',
    )
  }
}

// Guarded so tests can import the manifest helpers without running the CLI.
if (import.meta.main) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`gateway: ${(err as Error).message}`)
    process.exit(1)
  })
}
