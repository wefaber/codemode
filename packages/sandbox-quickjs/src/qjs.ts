import { getQuickJS } from 'quickjs-emscripten'
import { quickJsSandbox } from '@wefaber/codemode/quickjs-runner'

/**
 * QuickJS runner (SPEC §5), Worker variant: production runs execute inside a Bun Worker that the host can
 * `terminate()` (see `exec.ts`) — the hard deadline — which keeps the server's event loop free. The shared
 * runner itself lives in `@wefaber/codemode/quickjs-runner`; this adapter only loads the WASM module.
 */
export const runSandboxed = quickJsSandbox(getQuickJS)
