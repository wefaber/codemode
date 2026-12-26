/**
 * WeFaber Code Mode: core package. The registry (`defineOp`), the spec and d.ts generator and the sandbox
 * contract. Standard: docs/SPEC.md.
 */
export * from './constants.ts'
export * from './deprecation.ts'
export * from './errors.ts'
export * from './limits.ts'
export * from './sandbox.ts'
export * from './types.ts'
export * from './registry.ts'
export * from './spec.ts'
// `./gen.ts` is NOT re-exported here: it top-level imports `node:fs`, which crashes Worker runtimes at init.
// Import it via the `@wefaber/codemode/gen` subpath instead (generation is a build-time concern, not runtime).
