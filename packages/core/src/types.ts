import type { TObject, TSchema } from '@sinclair/typebox'
import type { HostApi } from './sandbox.ts'

export type Level = 'read' | 'write' | 'admin'
export type Scope = `${string}:${Level}`

/**
 * An operation that still works but is on its way out (SPEC §10). Published in `spec.json` and shown in `search`,
 * so a model or a third-party app can move to the replacement before the operation goes.
 */
export type Deprecation = {
  /** Operation to use instead, as `product.resource.verb` (may belong to another product). */
  replacedBy?: string
  /** "Valid until": last day the operation is promised to work, `YYYY-MM-DD` (UTC). */
  sunset?: string
  /** One short line on why or how to migrate. */
  reason?: string
}

export type Op<Ctx = unknown> = {
  /** `product.resource.verb`. */
  id: string
  scope: Scope
  summary: string
  input: TObject
  output: TSchema
  /** Why the verb is outside the base set (SPEC R4). Published in `spec.json`. */
  verbException?: string
  /** Marks the operation as deprecated. Published in `spec.json`. */
  deprecated?: Deprecation
  handler(ctx: Ctx, input: never): unknown
}

export type HostHooks = {
  /** Called once per operation the code invokes (audit). */
  onCall?(id: string): void
  /** Called with a non-domain error; the code only sees a generic HOST_ERROR (SPEC R12). */
  onError?(err: unknown, id: string): void
}

export type Registry<Ctx = unknown> = {
  product: string
  /** semver of the product API (SPEC R8). */
  version: string
  ops: readonly Op<Ctx>[]
  /** Named schemas (with `$id`) the generator emits once and references by name. */
  types: readonly TSchema[]
  get(id: string): Op<Ctx> | undefined
  /** The operations a token with `scopes` can see. The rest do not exist for it. */
  visible(scopes: readonly string[]): Op<Ctx>[]
  /** Validates `args` against the op schema and runs the handler. */
  call(
    scopes: readonly string[],
    ctx: Ctx,
    id: string,
    args: unknown,
  ): Promise<unknown>
  /** The `codemode.<product>.<resource>.<verb>` namespace for one run, already scoped and authenticated. */
  host(scopes: readonly string[], ctx: Ctx, hooks?: HostHooks): HostApi
}
