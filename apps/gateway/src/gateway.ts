import type { Database } from 'bun:sqlite'
import {
  describeDeprecation,
  DEFAULT_LIMITS,
  isDay,
  MAX_BODY_BYTES,
  MAX_CODE_CHARS,
  WCM_MCP_TOOLS,
  OpError,
  type Sandbox,
  type WcmErrorCode,
  type WcmTool,
} from '@wefaber/codemode'
import {
  createLimiter,
  errorResponse as error,
  handleRpc,
  outcomeBody,
  outcomeStatus,
  type AuditRow,
  type CodeOutcome,
  type RpcRequest,
  type ToolInfo,
} from '@wefaber/codemode-mcp'
import { createAdmin, UNIX_PEER } from './admin.ts'
import { createCallBudget } from './calls.ts'
import { createCatalog } from './catalog.ts'
import { noticeFor, toPublic } from './changes.ts'
import { NEW_FOR_MS } from './change-types.ts'
import type { GatewayConfig } from './config.ts'
import { buildHost, type ForwardDeps } from './forward.ts'
import { createOAuth, DEFAULT_REDIRECTS } from './oauth.ts'
import { createProductFetch } from './productFetch.ts'
import {
  createTokenStore,
  parseAuthorization,
  type GatewayPrincipal,
} from './tokens.ts'

export type GatewayDeps = {
  db: Database
  config: GatewayConfig
  sandbox: Sandbox
  fetch?: typeof fetch
  now?: () => number
  newRunId?: () => string
  onError?: (err: unknown, where: string) => void
}

class HttpError extends Error {
  constructor(
    readonly code: WcmErrorCode,
    message: string,
  ) {
    super(message)
  }
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES)
    throw new HttpError(
      'LIMIT_REACHED',
      `The body is limited to ${MAX_BODY_BYTES / 1024} KB`,
    )
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError('VALIDATION', 'The body is not JSON')
  }
}

const rejected = (
  code: 'RATE_LIMITED' | 'VALIDATION',
  message: string,
): CodeOutcome => ({
  ok: false,
  error: { code, message },
  logs: [],
  calls: 0,
  ms: 0,
})

const INFO: ToolInfo = {
  product: 'gateway',
  instructions:
    'WeFaber Code Mode: one endpoint for every WeFaber product. `search` runs JavaScript over `spec` ' +
    '({ products: { <name>: { version, types } }, ops: [{ id, scope, summary, input, output }], changes }) and returns ' +
    'only what the code returns: filter `spec.ops` to find operations. `execute` runs JavaScript with ' +
    '`codemode.<product>.<resource>.<verb>(input)` (async); chain every call you need, across products, in a single ' +
    'run and `return` only what matters. No network or files. Prefer ops without `deprecated`; a deprecated one ' +
    'still works until its `sunset` and names its `replacedBy`.',
  descriptions: {
    search:
      'Runs JavaScript over `spec` ({ products, ops, changes }) and returns what the code returns. Filter `spec.ops` by id or summary to fetch only the operations you need. Ops may carry `new`, `addedAt` and `deprecated: { replacedBy, sunset, reason }`; `spec.changes` lists what was added, deprecated or removed, oldest first.',
    execute:
      'Runs JavaScript with `codemode.<product>.<resource>.<verb>(input)` for every product your token can use. Several calls per run, across products; returns what the code returns. Find the operations first with `search`.',
  },
}

/**
 * The gateway as one Web-standard handler (SPEC §8): `search` over the whole catalog, `execute` routed by product,
 * `/catalog`, `/health`. Domain logic lives in the products; this only authenticates, routes, audits and budgets.
 */
export function createGateway(deps: GatewayDeps) {
  const ctx = createGatewayContext(deps)
  return {
    handler: (request: Request, peer?: string) =>
      handleGateway(ctx, request, peer),
    adminHandler: (request: Request) => handleAdmin(ctx, request),
    catalog: ctx.catalog,
    tokens: ctx.tokens,
  }
}

function createGatewayContext(deps: GatewayDeps) {
  const { db, config, sandbox } = deps
  const now = deps.now ?? Date.now
  const newRunId = deps.newRunId ?? (() => crypto.randomUUID())
  const onError =
    deps.onError ??
    ((err: unknown, where: string) => console.error('[gateway]', where, err))
  const catalog = createCatalog(db, now)
  const tokens = createTokenStore(db, now)
  const oauth = config.publicUrl
    ? createOAuth({
        db,
        config: {
          publicUrl: config.publicUrl,
          redirects: [...DEFAULT_REDIRECTS, ...(config.oauthRedirects ?? [])],
        },
        principal: tokens.principal,
        now,
      })
    : null
  const limiter = createLimiter(
    { maxWorkers: 4, perMinute: config.perMinute },
    now,
  )
  const callBudget = createCallBudget(db, config.callsPerMinute, now)
  // Injected fetch (tests) passes through untouched; the default translates unix-socket product URLs.
  const productFetch = deps.fetch ?? createProductFetch()
  const admin = createAdmin({
    db,
    config,
    catalog,
    tokens,
    fetch: productFetch,
    now,
    startedAt: now(),
    onError,
  })
  const forward: ForwardDeps = {
    secret: config.secret,
    timeoutMs: config.productTimeoutMs,
    fetch: productFetch,
    now,
    onError,
  }
  const limits = { ...DEFAULT_LIMITS, timeoutMs: config.runTimeoutMs }
  const usedToday = db.prepare<{ bytes: number }, [string, string]>(
    'SELECT bytes FROM usage WHERE token_hash = ? AND day = ?',
  )
  const addUsage = db.prepare(
    `INSERT INTO usage (token_hash, day, bytes) VALUES (?, ?, ?)
     ON CONFLICT(token_hash, day) DO UPDATE SET bytes = bytes + excluded.bytes`,
  )
  const insertRun = db.prepare(
    `INSERT INTO runs (run_id, products, token_hash, agent_label, kind, ops, calls, ms, result_bytes, truncated,
       error_code, spec_versions, via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const day = () => new Date(now()).toISOString().slice(0, 10)
  return {
    db,
    config,
    sandbox,
    now,
    newRunId,
    onError,
    catalog,
    tokens,
    oauth,
    limiter,
    callBudget,
    productFetch,
    admin,
    forward,
    limits,
    usedToday,
    addUsage,
    insertRun,
    day,
  }
}

type GatewayContext = ReturnType<typeof createGatewayContext>

function recordRow(ctx: GatewayContext, row: AuditRow) {
  try {
    ctx.insertRun.run(
      row.runId,
      row.product,
      row.tokenId,
      row.agentLabel,
      row.kind,
      JSON.stringify(row.ops),
      row.calls,
      row.ms,
      row.resultBytes,
      row.truncated ? 1 : 0,
      row.errorCode,
      row.specVersion,
      row.via,
      row.createdAt,
    )
    if (row.resultBytes > 0)
      ctx.addUsage.run(row.tokenId, ctx.day(), row.resultBytes)
  } catch (err) {
    ctx.onError(err, 'audit')
  }
}

function preflightRun(
  ctx: GatewayContext,
  principal: GatewayPrincipal,
  code: string,
  runId: string,
): { outcome: CodeOutcome; runId: string } | null {
  if (code.length === 0)
    return { outcome: rejected('VALIDATION', 'Missing code to run'), runId }
  if (code.length > MAX_CODE_CHARS)
    return {
      outcome: rejected(
        'VALIDATION',
        `Code is limited to ${MAX_CODE_CHARS / 1024} KB`,
      ),
      runId,
    }
  // Per-token caps win over the global env limits when set (#30); `null` means "use the global".
  const bytesLimit = principal.bytesPerDay ?? ctx.config.maxBytesPerDay
  const used = ctx.usedToday.get(principal.tokenId, ctx.day())?.bytes ?? 0
  if (used >= bytesLimit)
    return {
      outcome: rejected(
        'RATE_LIMITED',
        `The daily result budget of this token is exhausted (${bytesLimit} bytes/day)`,
      ),
      runId,
    }
  return null
}

type RunState = {
  ops: string[]
  touched: Map<string, string>
}

function callRecorder(
  ctx: GatewayContext,
  principal: GatewayPrincipal,
  callsLimit: number,
  state: RunState,
) {
  return (id: string, product: string) => {
    // Before anything else: a refused call is not in `ops` and never reaches the product.
    if (!ctx.callBudget.take(principal.tokenId, callsLimit))
      throw new OpError(
        'RATE_LIMITED',
        `This token reached ${callsLimit} product calls per minute; ` +
          'retry in the next minute, or make fewer calls (filter inside the code, return only what you need)',
      )
    state.ops.push(id)
    const entry = ctx.catalog.get(product)
    if (entry) state.touched.set(product, entry.version)
  }
}

async function runSandbox(
  ctx: GatewayContext,
  principal: GatewayPrincipal,
  kind: WcmTool,
  code: string,
  runId: string,
  state: RunState,
  callsLimit: number,
): Promise<CodeOutcome> {
  const visible = ctx.catalog.visible(principal.scopes)
  if (kind === 'search') {
    for (const { product } of visible)
      state.touched.set(product.product, product.version)
    return ctx.sandbox.run({
      code,
      host: {},
      data: { spec: ctx.catalog.visibleSpec(principal.scopes) },
      limits: ctx.limits,
    })
  }
  return ctx.sandbox.run({
    code,
    name: 'codemode',
    host: buildHost(
      ctx.forward,
      {
        tokenHash: principal.tokenId,
        scopes: principal.scopes,
        label: principal.label ?? null,
        runId,
      },
      visible,
      { onCall: callRecorder(ctx, principal, callsLimit, state) },
    ),
    limits: ctx.limits,
  })
}

function recordRun(
  ctx: GatewayContext,
  principal: GatewayPrincipal,
  kind: WcmTool,
  runId: string,
  outcome: CodeOutcome,
  state: RunState,
) {
  const row: AuditRow = {
    runId,
    product: [...state.touched.keys()].join(','),
    kind,
    ops: state.ops,
    tokenId: principal.tokenId,
    agentLabel: principal.label ?? null,
    calls: outcome.calls,
    ms: outcome.ms,
    resultBytes: outcome.ok ? outcome.result.length : 0,
    truncated: outcome.ok ? outcome.truncated : false,
    errorCode: outcome.ok ? null : outcome.error.code,
    specVersion: [...state.touched].map(([p, v]) => `${p}@${v}`).join(','),
    via: 'gateway',
    createdAt: ctx.now(),
  }
  recordRow(ctx, row)
}

/** One run: validate, budget, sandbox, audit. `execute` is routed by product; `search` sees the visible catalog. */
async function run(
  ctx: GatewayContext,
  principal: GatewayPrincipal,
  kind: WcmTool,
  code: string,
): Promise<{ outcome: CodeOutcome; runId: string }> {
  const runId = ctx.newRunId()
  const early = preflightRun(ctx, principal, code, runId)
  if (early) return early
  const callsLimit = principal.callsPerMinute ?? ctx.config.callsPerMinute
  const acquired = ctx.limiter.acquire(principal.tokenId)
  if (!acquired.ok)
    return { outcome: rejected('RATE_LIMITED', acquired.message), runId }
  const state: RunState = { ops: [], touched: new Map() }
  let outcome: CodeOutcome
  try {
    outcome = await runSandbox(
      ctx,
      principal,
      kind,
      code,
      runId,
      state,
      callsLimit,
    )
  } finally {
    acquired.slot.release()
  }
  recordRun(ctx, principal, kind, runId, outcome, state)
  return { outcome: withDeprecationLogs(ctx, outcome, state.ops), runId }
}

/**
 * A call to a deprecated operation still works; the model is told in the run's logs, once per op, so it can switch
 * to the replacement on the next run without searching for it.
 */
function withDeprecationLogs(
  ctx: GatewayContext,
  outcome: CodeOutcome,
  ops: readonly string[],
): CodeOutcome {
  const lines: string[] = []
  for (const id of new Set(ops)) {
    const product = ctx.catalog.get(id.split('.')[0]!)
    const mark = product?.spec.ops.find((op) => op.id === id)?.deprecated
    if (!mark) continue
    const how = describeDeprecation(mark)
    lines.push(`[codemode] ${id} is deprecated${how ? `: ${how}` : ''}`)
  }
  return lines.length
    ? { ...outcome, logs: [...outcome.logs, ...lines] }
    : outcome
}

/** `initialize` instructions for one token: the fixed text, plus what changed lately in what it can see. */
function infoFor(ctx: GatewayContext, principal: GatewayPrincipal): ToolInfo {
  const now = ctx.now()
  const notice = noticeFor(
    ctx.catalog.changesSince(now - NEW_FOR_MS, principal.scopes),
    ctx.catalog.visible(principal.scopes).map(({ op }) => op),
    now,
  )
  return notice
    ? { ...INFO, instructions: `${INFO.instructions}\n\n${notice}` }
    : INFO
}

function authenticateRequest(ctx: GatewayContext, request: Request) {
  const principal =
    ctx.tokens.authenticate(request) ??
    ctx.oauth?.authenticate(
      parseAuthorization(request.headers.get('authorization')),
    ) ??
    null
  return (
    principal ??
    error('UNAUTHENTICATED', 'A valid token is required', {
      // RFC 9728: tells OAuth clients (claude.ai connectors) where to sign in.
      'www-authenticate': ctx.oauth?.challenge ?? 'Bearer',
    })
  )
}

async function direct(ctx: GatewayContext, request: Request, kind: WcmTool) {
  const principal = authenticateRequest(ctx, request)
  if (principal instanceof Response) return principal
  try {
    const body = await readJson(request)
    const code = (body as { code?: unknown } | null)?.code
    if (typeof code !== 'string')
      throw new HttpError('VALIDATION', 'Missing `code` (string)')
    const { outcome, runId } = await run(ctx, principal, kind, code)
    return Response.json(outcomeBody(outcome), {
      status: outcomeStatus(outcome),
      headers: { 'x-wcm-run-id': runId },
    })
  } catch (err) {
    if (err instanceof HttpError) return error(err.code, err.message)
    throw err
  }
}

async function mcp(ctx: GatewayContext, request: Request) {
  const principal = authenticateRequest(ctx, request)
  if (principal instanceof Response) return principal
  let message: unknown
  try {
    message = await readJson(request)
  } catch (err) {
    if (err instanceof HttpError && err.code === 'VALIDATION')
      return Response.json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: err.message },
      })
    if (err instanceof HttpError) return error(err.code, err.message)
    throw err
  }
  const reply = await handleRpc(
    message as RpcRequest,
    infoFor(ctx, principal),
    async (kind, code) => {
      const { outcome } = await run(ctx, principal, kind, code)
      return { body: outcomeBody(outcome), isError: !outcome.ok }
    },
  )
  return reply ? Response.json(reply) : new Response(null, { status: 202 })
}

function readyResponse(ctx: GatewayContext): Response {
  try {
    ctx.db.query('SELECT 1').get()
    return Response.json({ ok: true, products: ctx.catalog.list().length })
  } catch (err) {
    ctx.onError(err, 'ready')
    return Response.json({ ok: false }, { status: 503 })
  }
}

function catalogResponse(
  ctx: GatewayContext,
  request: Request,
): Response | Promise<Response> {
  if (request.method !== 'GET')
    return new Response(null, { status: 405, headers: { allow: 'GET' } })
  const principal = authenticateRequest(ctx, request)
  if (principal instanceof Response) return principal
  // Products and operation counts the token can use. The product URLs never leave the gateway.
  const counts = new Map<
    string,
    { version: string; major: number; ops: number }
  >()
  for (const { product } of ctx.catalog.visible(principal.scopes)) {
    const row = counts.get(product.product) ?? {
      version: product.version,
      major: product.major,
      ops: 0,
    }
    row.ops += 1
    counts.set(product.product, row)
  }
  return Response.json({
    products: [...counts].map(([product, info]) => ({ product, ...info })),
  })
}

/**
 * `GET /catalog/changes?since=YYYY-MM-DD[&product=<name>]`: the change log for apps that integrate without a model,
 * scoped like `search`. Without `since`, the whole log.
 */
function changesResponse(ctx: GatewayContext, request: Request): Response {
  if (request.method !== 'GET')
    return new Response(null, { status: 405, headers: { allow: 'GET' } })
  const principal = authenticateRequest(ctx, request)
  if (principal instanceof Response) return principal
  const params = new URL(request.url).searchParams
  const since = params.get('since')
  if (since !== null && !isDay(since))
    return error('VALIDATION', '`since` must be a YYYY-MM-DD day')
  const product = params.get('product')
  const from = since ? Date.parse(`${since}T00:00:00Z`) : 0
  const changes = ctx.catalog
    .changesSince(from, principal.scopes)
    .filter((c) => product === null || c.product === product)
    .map(toPublic)
  return Response.json({ changes })
}

function mcpRoute(ctx: GatewayContext, request: Request) {
  // No SSE and no sessions: nothing to open with GET or close with DELETE.
  if (request.method !== 'POST')
    return new Response(null, { status: 405, headers: { allow: 'POST' } })
  return mcp(ctx, request)
}

function toolRoute(ctx: GatewayContext, request: Request, tool: WcmTool) {
  if (request.method !== 'POST')
    return new Response(null, { status: 405, headers: { allow: 'POST' } })
  return direct(ctx, request, tool)
}

/** `peer` is the socket address (`server.requestIP`); without it `/admin` answers 404, as from outside. */
async function handleGateway(
  ctx: GatewayContext,
  request: Request,
  peer?: string,
): Promise<Response> {
  const { pathname } = new URL(request.url)
  if (pathname === '/health' && request.method === 'GET')
    return Response.json({ ok: true })
  if (pathname === '/ready' && request.method === 'GET')
    return readyResponse(ctx)
  if (ctx.oauth) {
    const answer = await ctx.oauth.handle(request)
    if (answer) return answer
  }
  if (pathname === '/catalog') return catalogResponse(ctx, request)
  if (pathname === '/catalog/changes') return changesResponse(ctx, request)
  if (pathname === '/mcp') return mcpRoute(ctx, request)
  const tool = WCM_MCP_TOOLS.find((t) => pathname === `/codemode/${t}`)
  if (tool) return toolRoute(ctx, request, tool)
  return (
    (await ctx.admin.handle(request, peer)) ??
    new Response(null, { status: 404 })
  )
}

/** The admin unix socket serves `/admin/*` and nothing else: agents never reach the gateway through it. */
async function handleAdmin(
  ctx: GatewayContext,
  request: Request,
): Promise<Response> {
  return (
    (await ctx.admin.handle(request, UNIX_PEER)) ??
    new Response(null, { status: 404 })
  )
}

export type Gateway = ReturnType<typeof createGateway>
