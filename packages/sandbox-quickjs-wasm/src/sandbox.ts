import {
  DEFAULT_LIMITS,
  type RunInput,
  type RunResult,
  type Sandbox,
} from '@wefaber/codemode'
import { runSandboxed } from './qjs.ts'

/**
 * The `quickjs-wasm` adapter (SPEC §5): QuickJS in-process, no Worker. For runtimes that cannot spawn one —
 * Cloudflare Workers above all. Host functions are called directly (no `postMessage` round-trip), so they run on
 * the caller's thread/isolate; the run's limits are enforced by QuickJS itself (interrupt handler + memory limit),
 * with no hard `terminate()` backstop.
 */
export function createQuickJsWasmSandbox(): Sandbox {
  return {
    run(input: RunInput): Promise<RunResult> {
      return runSandboxed(
        input.code,
        input.host,
        {
          ...DEFAULT_LIMITS,
          ...input.limits,
        },
        {
          name: input.name,
          data: input.data,
          aliases: input.aliases,
        },
      )
    },
  }
}
