import singlefile from '@jitl/quickjs-singlefile-browser-release-sync'
import wasmModule from './emscripten-module.wasm'
import {
  newQuickJSWASMModule,
  newVariant,
  RELEASE_SYNC,
  type QuickJSWASMModule,
} from 'quickjs-emscripten'
import { quickJsSandbox } from '@wefaber/codemode/quickjs-runner'

/**
 * QuickJS runner (SPEC §5), in-process variant. The agent's code runs in QuickJS compiled to wasm: no network, no
 * filesystem, no `Bun`, no `require`. The only way out is `host`, an object of async functions the caller provides.
 *
 * Unlike `@wefaber/codemode-sandbox-quickjs`, there is NO Worker here: nothing is spawned, imported as a Worker
 * script, or terminated. That is the point — a static `new URL('./worker.ts', import.meta.url)` worker crashes
 * Cloudflare Workers at init, while this adapter only needs WebAssembly, which Workers have. The wasm loads two
 * ways (see `loadModule`): on Cloudflare the bundler precompiles the `.wasm` import into a `WebAssembly.Module`
 * (compiling from bytes at runtime is forbidden there); elsewhere the singlefile build inlines it as base64.
 *
 * Limits without a kill switch: QuickJS polls the interrupt handler every N bytecode ops, so a runaway loop is
 * stopped by the deadline in the shared runner, and the QuickJS memory limit caps allocations; the whole run is
 * bounded by `limits` (`timeoutMs`, `memoryBytes`, `maxCalls`, ...). The honest caveat (shared with the Worker
 * version): the interrupt handler does not meter big string builtins well (`"x".repeat(1e6)` in a loop ran
 * 12 s past a 2 s deadline, measured in the mychecklist spike) — there is no way to preempt a single builtin from
 * inside the isolate, so on Cloudflare the platform's own CPU-time limit is the backstop for that shape.
 * Synchronous agent code also blocks the isolate's event loop until it yields (it cannot: there are no threads);
 * host calls are the yield points.
 *
 * The runner itself lives in `@wefaber/codemode/quickjs-runner`; this adapter only loads the WASM module.
 */

/**
 * The wasm module is instantiated once and shared; each run gets its own runtime/context inside it.
 *
 * Two load paths, picked by what the `.wasm` import resolved to: Bundlers for Cloudflare Workers precompile the
 * wasm import into a `WebAssembly.Module` (runtime compilation from bytes is forbidden there — the singlefile
 * build dies with "Wasm code generation disallowed by embedder"), so that path goes through `newVariant`. Everywhere
 * else (Bun, browsers) the import is a path/string and the singlefile build — wasm base64-inlined in JS — is used.
 *
 * The `.wasm` is vendored (`./emscripten-module.wasm`, from `@jitl/quickjs-wasmfile-release-sync@0.32.0`, MIT —
 * see LICENSE) because wrangler's wasm loader only applies to specifiers ending in `.wasm`; the upstream package's
 * `./wasm` subpath export does not match, and its `exports` map blocks deep `.wasm` specifiers.
 */
let modulePromise: Promise<QuickJSWASMModule> | undefined
const loadModule = () =>
  (modulePromise ??=
    wasmModule instanceof WebAssembly.Module
      ? newQuickJSWASMModule(
          newVariant(RELEASE_SYNC, { wasmModule: wasmModule as never }),
        )
      : newQuickJSWASMModule(singlefile))

export const runSandboxed = quickJsSandbox(loadModule)
