import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Database } from 'bun:sqlite'
import { defaultDbPath } from './config.ts'
import { createCatalog, type Catalog } from './catalog.ts'
import { openDb } from './db.ts'
import {
  applyManifest,
  buildManifest,
  readManifest,
  vacuumBackup,
} from './manifest.ts'
import { createTokenStore, type TokenStore } from './tokens.ts'
import { INGRESSES, parseIngress, type Ingress } from './token-limits.ts'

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

type CommandContext = {
  db: Database
  catalog: Catalog
  tokens: TokenStore
  pos: string[]
  opts: Map<string, string>
}

type Command = (ctx: CommandContext) => void | Promise<void>

async function catalogPublish({ catalog, pos, opts }: CommandContext) {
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
  for (const c of entry.changes) console.log(`  ${c.kind} ${c.op}`)
}

function dbBackup({ db, opts }: CommandContext) {
  const out = need(opts, 'out')
  vacuumBackup(db, out)
  console.log(`backup written: ${out} (VACUUM INTO, mode 600)`)
}

function catalogExport({ catalog, tokens, opts }: CommandContext) {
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
}

function catalogRestore({ catalog, tokens, pos, opts }: CommandContext) {
  const file = opts.get('from-manifest') ?? pos[0]
  if (!file)
    throw new Error('catalog restore needs --from-manifest <manifest.json>')
  const counts = applyManifest(readManifest(file), catalog, tokens, {
    acceptMajor: opts.has('accept-major'),
  })
  console.log(
    `restored ${counts.products} product(s), ${counts.tokens} token(s) from ${file}`,
  )
}

function catalogList({ catalog }: CommandContext) {
  for (const p of catalog.list())
    console.log(
      `${p.product.padEnd(14)} ${p.version.padEnd(10)} ${String(p.spec.ops.length).padStart(3)} ops  ${p.url}`,
    )
}

function tokenCreate({ tokens, opts }: CommandContext) {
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
  console.error('Shown once. Store it in the agent now; only its hash is kept.')
}

function tokenAdminCreate({ tokens, opts }: CommandContext) {
  const { token, hash } = tokens.createAdmin({
    label: need(opts, 'label'),
    expiresAt: expiry(opts),
  })
  console.log(`hash:  ${hash.slice(0, 12)}`)
  console.log(`token: ${token}`)
  console.error(
    'Shown once. Put it in ~/deploy/env/codemode-panel.env as WCM_ADMIN_TOKEN; only its hash is kept.',
  )
}

async function tokenImport({ tokens, opts }: CommandContext) {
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
}

const readProvisionToken = async (opts: Map<string, string>) => {
  const tokenFile = opts.get('token-file')
  const token = (
    tokenFile ? await Bun.file(tokenFile).text() : await Bun.stdin.text()
  ).trim()
  if (!token || /\s/.test(token))
    throw new Error(
      'token provision needs ONE plain token, on stdin or in --token-file. ' +
        'Create the token in the product first (its api_tokens row, with its ingress), then provision the same secret here.',
    )
  return token
}

const resolveProvisionIngress = (
  catalog: Catalog,
  opts: Map<string, string>,
): Ingress => {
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
  return ingress
}

const writeProvisionEnv = (opts: Map<string, string>, token: string) => {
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
}

async function tokenProvision({ catalog, tokens, opts }: CommandContext) {
  const token = await readProvisionToken(opts)
  const ingress = resolveProvisionIngress(catalog, opts)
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
  writeProvisionEnv(opts, token)
}

type InspectedToken = NonNullable<ReturnType<TokenStore['inspect']>>

const tokenProblems = (
  found: InspectedToken,
  expected: Ingress | null,
): string[] => {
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
  return problems
}

const formatTokenSummary = (found: InspectedToken) =>
  `${found.hash.slice(0, 12)}  ${found.label}  scopes=${found.scopes.join(',')}` +
  `  ingress=${found.ingress ?? '(none recorded)'}` +
  `  callsPerMinute=${found.callsPerMinute ?? '(global)'}` +
  `  bytesPerDay=${found.bytesPerDay ?? '(global)'}`

function tokenCheck({ tokens, pos, opts }: CommandContext) {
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
    return
  }
  const problems = tokenProblems(found, expected)
  console.log(formatTokenSummary(found))
  for (const p of problems) console.log(`FAIL ${found.hash.slice(0, 12)}: ${p}`)
  if (problems.length) process.exitCode = 1
  else
    console.log(
      `OK ${found.hash.slice(0, 12)}${expected ? ` ingress=${expected}` : ''}`,
    )
}

function tokenLimits({ tokens, pos, opts }: CommandContext) {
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
}

function tokenRestore({ catalog, tokens, pos, opts }: CommandContext) {
  const file = opts.get('from-manifest') ?? pos[0]
  if (!file)
    throw new Error('token restore needs --from-manifest <manifest.json>')
  const counts = applyManifest(readManifest(file), catalog, tokens, {
    tokensOnly: true,
  })
  console.log(
    `restored ${counts.tokens} token(s) from ${file} (products untouched)`,
  )
}

function tokenList({ tokens }: CommandContext) {
  for (const t of tokens.list())
    console.log(
      `${t.hash.slice(0, 12)}  ${t.label.padEnd(20)} ${t.scopes.join(',')}` +
        `${t.callsPerMinute !== null ? `  calls/min=${t.callsPerMinute}` : ''}` +
        `${t.bytesPerDay !== null ? `  bytes/day=${t.bytesPerDay}` : ''}` +
        `${t.ingress !== null ? `  ingress=${t.ingress}` : ''}` +
        `${t.revoked ? '  [revoked]' : ''}${t.expiresAt && t.expiresAt <= Date.now() ? '  [expired]' : ''}`,
    )
}

function tokenRevoke({ tokens, pos }: CommandContext) {
  const prefix = pos[0]
  if (!prefix) throw new Error('token revoke needs <hash-prefix>')
  const t = tokens.revoke(prefix)
  console.log(`revoked ${t.hash.slice(0, 12)} (${t.label})`)
}

const COMMANDS: Record<string, Command> = {
  'catalog publish': catalogPublish,
  'catalog list': catalogList,
  'catalog export': catalogExport,
  'catalog restore': catalogRestore,
  'token create': tokenCreate,
  'token admin-create': tokenAdminCreate,
  'token import': tokenImport,
  'token provision': tokenProvision,
  'token check': tokenCheck,
  'token limits': tokenLimits,
  'token restore': tokenRestore,
  'token list': tokenList,
  'token revoke': tokenRevoke,
  'db backup': dbBackup,
}

export async function runCli(argv: string[]): Promise<void> {
  const [group, action, ...rest] = argv
  const { pos, opts } = parse(rest)
  const db = openDb(defaultDbPath())
  const catalog = createCatalog(db)
  const tokens = createTokenStore(db)
  const command = COMMANDS[`${group} ${action}`]
  if (!command)
    throw new Error(
      'usage: catalog publish|list|export|restore, token create|admin-create|import|provision|check|limits|list|revoke|restore, db backup (see the header of src/cli.ts)',
    )
  await command({ db, catalog, tokens, pos, opts })
}
