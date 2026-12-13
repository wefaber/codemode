import SchemaBuilder from '@pothos/core'
import { GraphQLError } from 'graphql'
import type { Person } from './access.ts'
import type { GatewayClient } from './gateway.ts'

/**
 * The panel's API. Every field is one call to the gateway's `/admin/*`; the panel keeps no state of its own, so the
 * gateway is the only mutation path and the only writer of its database.
 */
export type Ctx = { person: Person; gateway: GatewayClient }

const builder = new SchemaBuilder<{
  Context: Ctx
  DefaultFieldNullability: false
  Scalars: { JSON: { Input: unknown; Output: unknown } }
}>({ defaultFieldNullability: false })

builder.scalarType('JSON', {
  description: 'A spec.json as uploaded; the gateway validates it.',
  serialize: (v) => v,
  parseValue: (v) => v,
})

const fail = (code: string, message: string): never => {
  throw new GraphQLError(message, { extensions: { code } })
}

type Probe = {
  ok: boolean
  status: number | null
  ms: number
  error: string | null
}
type Health = {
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
type Product = {
  product: string
  version: string
  major: number
  url: string
  ops: number
}
type Op = { id: string; scope: string; summary: string }
type ProductOps = { product: string; version: string; ops: Op[] }
type Token = {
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
type Stats = {
  runs: number
  errors: number
  errorRate: number
  p50: number | null
  p95: number | null
}
type Run = {
  runId: string
  createdAt: number
  kind: string
  products: string[]
  token: { hash: string; label: string | null }
  ops: string[]
  calls: number
  ms: number
  resultBytes: number
  truncated: boolean
  errorCode: string | null
  via: string
}
type Runs = {
  window: { hours: number }
  stats: Stats
  products: (Stats & { product: string })[]
  errorCodes: string[]
  runs: Run[]
}
type BudgetToken = {
  hash: string
  label: string
  expired: boolean
  callsThisMinute: number
  callsPerMinute: number
  bytesToday: number
  bytesPerDay: number
  bytesLeft: number
}
type Budgets = {
  limits: { runsPerMinute: number; callsPerMinute: number; bytesPerDay: number }
  day: string
  resetsAt: number
  tokens: BudgetToken[]
}
type Published = Product & { previous: string | null }

const ProbeRef = builder.objectRef<Probe>('Probe').implement({
  fields: (t) => ({
    ok: t.exposeBoolean('ok'),
    status: t.exposeInt('status', { nullable: true }),
    ms: t.exposeInt('ms'),
    error: t.exposeString('error', { nullable: true }),
  }),
})

const GatewayStateRef = builder
  .objectRef<Health['gateway']>('GatewayState')
  .implement({
    fields: (t) => ({
      ok: t.exposeBoolean('ok'),
      version: t.exposeString('version'),
      startedAt: t.exposeFloat('startedAt'),
      uptimeMs: t.exposeFloat('uptimeMs'),
      db: t.exposeBoolean('db'),
      products: t.exposeInt('products'),
    }),
  })

const ProductHealthRef = builder
  .objectRef<Health['products'][number]>('ProductHealth')
  .implement({
    fields: (t) => ({
      product: t.exposeString('product'),
      url: t.exposeString('url'),
      version: t.exposeString('version'),
      health: t.field({ type: ProbeRef, resolve: (p) => p.health }),
      ready: t.field({ type: ProbeRef, resolve: (p) => p.ready }),
    }),
  })

const HealthRef = builder.objectRef<Health>('Health').implement({
  fields: (t) => ({
    gateway: t.field({ type: GatewayStateRef, resolve: (h) => h.gateway }),
    products: t.field({ type: [ProductHealthRef], resolve: (h) => h.products }),
    checkedAt: t.exposeFloat('checkedAt'),
  }),
})

const ProductRef = builder.objectRef<Product>('Product').implement({
  fields: (t) => ({
    product: t.exposeString('product'),
    version: t.exposeString('version'),
    major: t.exposeInt('major'),
    url: t.exposeString('url'),
    ops: t.exposeInt('ops'),
  }),
})

const OpRef = builder.objectRef<Op>('Op').implement({
  fields: (t) => ({
    id: t.exposeString('id'),
    scope: t.exposeString('scope'),
    summary: t.exposeString('summary'),
  }),
})

const ProductOpsRef = builder.objectRef<ProductOps>('ProductOps').implement({
  fields: (t) => ({
    product: t.exposeString('product'),
    version: t.exposeString('version'),
    ops: t.field({ type: [OpRef], resolve: (p) => p.ops }),
  }),
})

const TokenRef = builder.objectRef<Token>('Token').implement({
  fields: (t) => ({
    hash: t.exposeString('hash', {
      description: 'First 12 characters of the sha256',
    }),
    label: t.exposeString('label'),
    scopes: t.exposeStringList('scopes'),
    expiresAt: t.exposeFloat('expiresAt', { nullable: true }),
    expired: t.exposeBoolean('expired'),
    revoked: t.exposeBoolean('revoked'),
    createdAt: t.exposeFloat('createdAt'),
    lastUsedAt: t.exposeFloat('lastUsedAt', { nullable: true }),
    callsPerMinute: t.exposeInt('callsPerMinute', { nullable: true }),
    bytesPerDay: t.exposeFloat('bytesPerDay', { nullable: true }),
    ingress: t.exposeString('ingress', { nullable: true }),
  }),
})

const StatsRef = builder.objectRef<Stats>('RunStats').implement({
  fields: (t) => ({
    runs: t.exposeInt('runs'),
    errors: t.exposeInt('errors'),
    errorRate: t.exposeFloat('errorRate'),
    p50: t.exposeInt('p50', { nullable: true }),
    p95: t.exposeInt('p95', { nullable: true }),
  }),
})

const ProductStatsRef = builder
  .objectRef<Stats & { product: string }>('ProductRunStats')
  .implement({
    fields: (t) => ({
      product: t.exposeString('product'),
      runs: t.exposeInt('runs'),
      errors: t.exposeInt('errors'),
      errorRate: t.exposeFloat('errorRate'),
      p50: t.exposeInt('p50', { nullable: true }),
      p95: t.exposeInt('p95', { nullable: true }),
    }),
  })

const RunTokenRef = builder.objectRef<Run['token']>('RunToken').implement({
  fields: (t) => ({
    hash: t.exposeString('hash'),
    label: t.exposeString('label', { nullable: true }),
  }),
})

const RunRef = builder.objectRef<Run>('Run').implement({
  fields: (t) => ({
    runId: t.exposeString('runId'),
    createdAt: t.exposeFloat('createdAt'),
    kind: t.exposeString('kind'),
    products: t.exposeStringList('products'),
    token: t.field({ type: RunTokenRef, resolve: (r) => r.token }),
    ops: t.exposeStringList('ops'),
    calls: t.exposeInt('calls'),
    ms: t.exposeInt('ms'),
    resultBytes: t.exposeInt('resultBytes'),
    truncated: t.exposeBoolean('truncated'),
    errorCode: t.exposeString('errorCode', { nullable: true }),
    via: t.exposeString('via'),
  }),
})

const RunsRef = builder.objectRef<Runs>('Runs').implement({
  fields: (t) => ({
    hours: t.int({ resolve: (r) => r.window.hours }),
    stats: t.field({ type: StatsRef, resolve: (r) => r.stats }),
    products: t.field({ type: [ProductStatsRef], resolve: (r) => r.products }),
    errorCodes: t.exposeStringList('errorCodes'),
    runs: t.field({ type: [RunRef], resolve: (r) => r.runs }),
  }),
})

const BudgetTokenRef = builder.objectRef<BudgetToken>('BudgetToken').implement({
  fields: (t) => ({
    hash: t.exposeString('hash'),
    label: t.exposeString('label'),
    expired: t.exposeBoolean('expired'),
    callsThisMinute: t.exposeInt('callsThisMinute'),
    callsPerMinute: t.exposeInt('callsPerMinute'),
    bytesToday: t.exposeFloat('bytesToday'),
    bytesPerDay: t.exposeFloat('bytesPerDay'),
    bytesLeft: t.exposeFloat('bytesLeft'),
  }),
})

const LimitsRef = builder
  .objectRef<Budgets['limits']>('BudgetLimits')
  .implement({
    fields: (t) => ({
      runsPerMinute: t.exposeInt('runsPerMinute'),
      callsPerMinute: t.exposeInt('callsPerMinute'),
      bytesPerDay: t.exposeFloat('bytesPerDay'),
    }),
  })

const BudgetsRef = builder.objectRef<Budgets>('Budgets').implement({
  fields: (t) => ({
    limits: t.field({ type: LimitsRef, resolve: (b) => b.limits }),
    day: t.exposeString('day'),
    resetsAt: t.exposeFloat('resetsAt'),
    tokens: t.field({ type: [BudgetTokenRef], resolve: (b) => b.tokens }),
  }),
})

const PersonRef = builder.objectRef<Person>('Person').implement({
  fields: (t) => ({ email: t.exposeString('email') }),
})

const PublishedRef = builder.objectRef<Published>('Published').implement({
  fields: (t) => ({
    product: t.exposeString('product'),
    version: t.exposeString('version'),
    major: t.exposeInt('major'),
    url: t.exposeString('url'),
    ops: t.exposeInt('ops'),
    previous: t.exposeString('previous', { nullable: true }),
  }),
})

const CreatedTokenRef = builder
  .objectRef<{ token: string; hash: string }>('CreatedToken')
  .implement({
    fields: (t) => ({
      token: t.exposeString('token', {
        description: 'Shown once; only its hash is kept',
      }),
      hash: t.exposeString('hash'),
    }),
  })

const RevokedRef = builder
  .objectRef<{ hash: string; label: string }>('RevokedToken')
  .implement({
    fields: (t) => ({
      hash: t.exposeString('hash'),
      label: t.exposeString('label'),
    }),
  })

const LimitedTokenRef = builder
  .objectRef<{
    hash: string
    label: string
    callsPerMinute: number | null
    bytesPerDay: number | null
    ingress: string | null
  }>('LimitedToken')
  .implement({
    fields: (t) => ({
      hash: t.exposeString('hash'),
      label: t.exposeString('label'),
      callsPerMinute: t.exposeInt('callsPerMinute', { nullable: true }),
      bytesPerDay: t.exposeFloat('bytesPerDay', { nullable: true }),
      ingress: t.exposeString('ingress', { nullable: true }),
    }),
  })

builder.queryType({
  fields: (t) => ({
    me: t.field({ type: PersonRef, resolve: (_, __, ctx) => ctx.person }),
    health: t.field({
      type: HealthRef,
      resolve: (_, __, ctx) => ctx.gateway.get<Health>('/health'),
    }),
    products: t.field({
      type: [ProductRef],
      resolve: async (_, __, ctx) =>
        (await ctx.gateway.get<{ products: Product[] }>('/products')).products,
    }),
    productOps: t.field({
      type: ProductOpsRef,
      args: { product: t.arg.string({ required: true }) },
      resolve: (_, { product }, ctx) => {
        if (!/^[a-z]+$/.test(product)) fail('VALIDATION', 'Producto inválido')
        return ctx.gateway.get<ProductOps>('/products/ops', { product })
      },
    }),
    tokens: t.field({
      type: [TokenRef],
      resolve: async (_, __, ctx) =>
        (await ctx.gateway.get<{ tokens: Token[] }>('/tokens')).tokens,
    }),
    runs: t.field({
      type: RunsRef,
      args: {
        product: t.arg.string(),
        token: t.arg.string(),
        error: t.arg.string(),
        hours: t.arg.int(),
        limit: t.arg.int(),
      },
      resolve: (_, args, ctx) =>
        ctx.gateway.get<Runs>('/runs', {
          product: args.product ?? undefined,
          token: args.token ?? undefined,
          error: args.error ?? undefined,
          hours: args.hours ?? undefined,
          limit: Math.min(100, Math.max(1, args.limit ?? 100)),
        }),
    }),
    budgets: t.field({
      type: BudgetsRef,
      resolve: (_, __, ctx) => ctx.gateway.get<Budgets>('/budgets'),
    }),
  }),
})

builder.mutationType({
  fields: (t) => ({
    publishProduct: t.field({
      type: PublishedRef,
      args: {
        spec: t.arg({ type: 'JSON', required: true }),
        url: t.arg.string({ required: true }),
        acceptMajor: t.arg.boolean(),
      },
      resolve: (_, { spec, url, acceptMajor }, ctx) =>
        ctx.gateway.post<Published>('/products/publish', {
          spec,
          url,
          acceptMajor: acceptMajor === true,
        }),
    }),
    createToken: t.field({
      type: CreatedTokenRef,
      args: {
        label: t.arg.string({ required: true }),
        scopes: t.arg.stringList({ required: true }),
        days: t.arg.int(),
        callsPerMinute: t.arg.int(),
        bytesPerDay: t.arg.float(),
      },
      resolve: (_, { label, scopes, days, callsPerMinute, bytesPerDay }, ctx) =>
        ctx.gateway.post<{ token: string; hash: string }>('/tokens/create', {
          label,
          scopes,
          days: days ?? null,
          callsPerMinute: callsPerMinute ?? null,
          bytesPerDay: bytesPerDay ?? null,
        }),
    }),
    setTokenLimits: t.field({
      type: LimitedTokenRef,
      args: {
        prefix: t.arg.string({ required: true }),
        callsPerMinute: t.arg.int(),
        bytesPerDay: t.arg.float(),
      },
      resolve: (_, { prefix, callsPerMinute, bytesPerDay }, ctx) =>
        ctx.gateway.post<{
          hash: string
          label: string
          callsPerMinute: number | null
          bytesPerDay: number | null
          ingress: string | null
        }>('/tokens/limits', {
          prefix,
          // Absent (undefined) keeps the current cap on the gateway; null clears it to the global.
          callsPerMinute,
          bytesPerDay,
        }),
    }),
    revokeToken: t.field({
      type: RevokedRef,
      args: { prefix: t.arg.string({ required: true }) },
      resolve: (_, { prefix }, ctx) =>
        ctx.gateway.post<{ hash: string; label: string }>('/tokens/revoke', {
          prefix,
        }),
    }),
  }),
})

export const schema = builder.toSchema()
