import type { Static, TObject, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { checkDeprecation, checkReplacements } from './deprecation.ts'
import { codeOf, OpError } from './errors.ts'
import type { HostApi } from './sandbox.ts'
import type {
  Deprecation,
  HostHooks,
  Level,
  Op,
  Registry,
  Scope,
} from './types.ts'

/** Base verbs of SPEC R4. Anything else needs `verbException`. */
export const BASE_VERBS = [
  'list',
  'get',
  'create',
  'update',
  'delete',
  'search',
  'run',
  'move',
  'restore',
] as const

/** Verbs with side effects: their scope must be `write` or `admin` (SPEC R5). */
const EFFECT_VERBS = new Set([
  'create',
  'update',
  'delete',
  'run',
  'move',
  'restore',
])

const ID = /^[a-z]+\.[a-z]+\.[a-z][a-zA-Z]*$/
const PRODUCT = /^[a-z]+$/
const SEMVER = /^\d+\.\d+\.\d+$/

const RANK: Record<Level, number> = { read: 1, write: 2, admin: 3 }

/**
 * Whether `granted` covers `required`: same product and an equal or higher level
 * (`checklist:admin` covers `checklist:write` covers `checklist:read`).
 */
export function allows(granted: readonly string[], required: Scope): boolean {
  const [product, level] = required.split(':') as [string, Level]
  return granted.some((scope) => {
    const [p, l] = scope.split(':')
    return (
      p === product &&
      l !== undefined &&
      l in RANK &&
      RANK[l as Level] >= RANK[level]
    )
  })
}

/**
 * Declares an operation (SPEC R1). The handler calls the product's service layer (R3) and returns the minimum
 * needed to decide (R7). The id, verb and scope are checked here, so a bad declaration fails at import time.
 */
export function defineOp<Ctx, I extends TObject, O extends TSchema>(def: {
  id: string
  scope: Scope
  summary: string
  input: I
  output: O
  verbException?: string
  /** Still works, but agents are told to move off it (SPEC §10). */
  deprecated?: Deprecation
  handler: (ctx: Ctx, input: Static<I>) => Static<O> | Promise<Static<O>>
}): Op<Ctx> {
  if (!ID.test(def.id))
    throw new Error(`Invalid op id "${def.id}": expected product.resource.verb`)
  const [product, , verb] = def.id.split('.') as [string, string, string]
  if (!/^[a-z]+:(read|write|admin)$/.test(def.scope))
    throw new Error(`${def.id}: invalid scope "${def.scope}"`)
  if (def.scope.split(':')[0] !== product)
    throw new Error(
      `${def.id}: scope "${def.scope}" belongs to another product`,
    )
  const isBase = (BASE_VERBS as readonly string[]).includes(verb)
  if (!isBase && !def.verbException)
    throw new Error(
      `${def.id}: verb "${verb}" is not in the base set; declare verbException`,
    )
  if (isBase && def.verbException)
    throw new Error(`${def.id}: verbException on base verb "${verb}"`)
  if (EFFECT_VERBS.has(verb) && def.scope.endsWith(':read'))
    throw new Error(
      `${def.id}: "${verb}" has effects, its scope must be write or admin`,
    )
  if (def.deprecated !== undefined) checkDeprecation(def.id, def.deprecated)
  return def as unknown as Op<Ctx>
}

const validateRegistry = (product: string, version: string) => {
  if (!PRODUCT.test(product)) throw new Error(`Invalid product "${product}"`)
  if (!SEMVER.test(version))
    throw new Error(`Invalid version "${version}": expected semver`)
}

const indexOps = <Ctx>(
  product: string,
  ops: readonly Op<Ctx>[],
): Map<string, Op<Ctx>> => {
  const byId = new Map<string, Op<Ctx>>()
  for (const op of ops) {
    if (!op.id.startsWith(`${product}.`))
      throw new Error(`${op.id}: does not belong to product "${product}"`)
    if (byId.has(op.id)) throw new Error(`Duplicate op id "${op.id}"`)
    byId.set(op.id, op)
  }
  return byId
}

const visibleFor =
  <Ctx>(ops: readonly Op<Ctx>[]) =>
  (scopes: readonly string[]) =>
    ops.filter((op) => allows(scopes, op.scope))

const callFor =
  <Ctx>(byId: Map<string, Op<Ctx>>): Registry<Ctx>['call'] =>
  async (scopes, ctx, id, args) => {
    const op = byId.get(id)
    if (!op || !allows(scopes, op.scope))
      throw new OpError('FORBIDDEN', `Operation ${id} is not available`)
    const input = args ?? {}
    if (!Value.Check(op.input, input)) {
      const first = Value.Errors(op.input, input).First()
      throw new OpError(
        'VALIDATION',
        `${id}: ${first ? `${first.path || 'input'} ${first.message}` : 'invalid input'}`,
      )
    }
    return await op.handler(ctx, input as never)
  }

/**
 * Segments that must never become path parts of the host API tree: assigning `__proto__` would retarget the bucket's
 * prototype instead of creating an own property, and `constructor`/`prototype` would shadow them (CodeQL
 * js/prototype-polluting-assignment). Op ids are validated (`product.resource.verb`, lowercase), so this is defence
 * in depth for anything that reaches `hostFor` without `defineOp`'s check.
 */
const UNSAFE_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

const assertSafeSegment = (part: string): void => {
  if (UNSAFE_SEGMENTS.has(part))
    throw new Error(`Unsafe op id segment "${part}"`)
}

function bindOp<Ctx>(
  bucket: HostApi,
  part: string,
  op: Op<Ctx>,
  inScope: boolean,
  scopes: readonly string[],
  ctx: Ctx,
  call: Registry<Ctx>['call'],
  hooks: HostHooks,
) {
  bucket[part] = async (...args: unknown[]) => {
    if (inScope) hooks.onCall?.(op.id)
    try {
      return await call(scopes, ctx, op.id, args[0])
    } catch (err) {
      if (codeOf(err)) throw err
      hooks.onError?.(err, op.id)
      throw new OpError('HOST_ERROR', 'Internal error')
    }
  }
}

const hostFor =
  <Ctx>(
    ops: readonly Op<Ctx>[],
    call: Registry<Ctx>['call'],
  ): Registry<Ctx>['host'] =>
  (scopes, ctx, hooks: HostHooks = {}) => {
    // Null-prototype buckets: even a missed guard cannot reach Object.prototype (CodeQL prototype pollution).
    const api: HostApi = Object.create(null) as HostApi
    // Every op gets a function, in or out of scope: one outside the token's scopes throws FORBIDDEN (R5) instead of
    // being "not a function" (CODE_ERROR). `search` still lists only `visible(scopes)`.
    for (const op of ops) {
      const path = op.id.split('.')
      for (const part of path) assertSafeSegment(part)
      let bucket = api
      for (const part of path.slice(0, -1))
        bucket = (bucket[part] ??= Object.create(null)) as HostApi
      bindOp(
        bucket,
        path.at(-1)!,
        op,
        allows(scopes, op.scope),
        scopes,
        ctx,
        call,
        hooks,
      )
    }
    return api
  }

export function createRegistry<Ctx>(def: {
  product: string
  version: string
  types?: readonly TSchema[]
  ops: readonly Op<Ctx>[]
}): Registry<Ctx> {
  validateRegistry(def.product, def.version)
  const byId = indexOps(def.product, def.ops)
  checkReplacements(def.product, def.ops)
  const call = callFor(byId)
  return {
    product: def.product,
    version: def.version,
    ops: def.ops,
    types: def.types ?? [],
    get: (id) => byId.get(id),
    visible: visibleFor(def.ops),
    call,
    host: hostFor(def.ops, call),
  }
}
