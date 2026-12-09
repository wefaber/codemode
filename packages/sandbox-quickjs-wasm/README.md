# @wefaber/codemode-sandbox-quickjs-wasm

The in-process QuickJS sandbox for WeFaber Code Mode: QuickJS compiled to wasm, run directly in the calling
isolate — no Worker, no `new URL('./worker.ts', import.meta.url)`, no Bun/Node APIs. This is the adapter for
runtimes that cannot spawn a Worker script, Cloudflare Workers above all (a static worker import crashes a
Cloudflare Worker at init). The sandbox has no network; scripts reach the product only through the operations in
the registry.

```bash
bun add @wefaber/codemode-sandbox-quickjs-wasm
```

Ships TypeScript source. Runs on Bun and in WebAssembly-capable Workers/browsers.

## Usage

```ts
import { createWcmHandler } from '@wefaber/codemode-mcp'
import { createQuickJsWasmSandbox } from '@wefaber/codemode-sandbox-quickjs-wasm'

export default {
  fetch(request: Request) {
    return handler(request)
  },
}

const handler = createWcmHandler({
  registry,
  sandbox: createQuickJsWasmSandbox(), // <-- the only line that changes
  auth,
})
```

`createWcmHandler` accepts any `Sandbox`; a Cloudflare product swaps
`@wefaber/codemode-sandbox-quickjs`'s `createQuickJsSandbox()` for `createQuickJsWasmSandbox()` and adds this
package as a dependency. Nothing else in the wiring changes (`search` and `execute` both go through
`sandbox.run`).

## How it differs from `@wefaber/codemode-sandbox-quickjs`

- **No Worker.** The Worker adapter spawns a terminable Bun Worker and kills it on overrun. Here the code runs
  in-process: QuickJS's interrupt handler (deadline) and memory limit enforce `limits`, host calls are direct
  async calls (no `postMessage`), and there is no hard kill. A single blocking builtin (e.g. `"x".repeat(1e8)`)
  cannot be preempted from inside the isolate — on Cloudflare the platform CPU-time limit is the backstop.
  Synchronous agent code blocks the isolate's event loop until it awaits a host call.
- **Wasm loading (two paths).** Cloudflare forbids compiling WebAssembly from bytes at runtime ("Wasm code
  generation disallowed by embedder" — the singlefile build dies there), so the loader picks by what the `.wasm`
  import resolved to: if the bundler precompiled it into a `WebAssembly.Module` (wrangler does this natively for
  imports ending in `.wasm` — no custom wrangler rules needed), it is passed to QuickJS via `newVariant`; otherwise
  (Bun, browsers) the singlefile build (`@jitl/quickjs-singlefile-browser-release-sync`) with the wasm base64-inlined
  in JS is used. The `.wasm` is vendored in this package (`src/emscripten-module.wasm`, from
  `@jitl/quickjs-wasmfile-release-sync@0.32.0`, MIT) because wrangler's loader only matches `.wasm` specifiers.
  Verified end-to-end in local workerd (wrangler 4.147, **no `nodejs_compat`**): `POST /codemode/execute` through
  `createWcmHandler` + this sandbox returns a result; `wrangler deploy --dry-run` reports 1724 KiB uploaded /
  563 KiB gzip for a handler+registry entry (both load paths are bundled; the unused one is the cost).
- **Same semantics.** Same `RunInput` handling (code as async function body, `name` global, read-only `data`
  globals, `aliases`), same `RunResult`, same error codes (`TIMEOUT`, `TOO_MANY_CALLS`, `CODE_ERROR`, and a host
  failure's own code), same limits (`timeoutMs`, `memoryBytes`, `stackBytes`, `maxCalls`, `maxResultChars`,
  `maxConsoleLines`).

## Exports

`createQuickJsWasmSandbox`, `runSandboxed`, `RunOptions`.

## License

[MIT](./LICENSE) © WeFaber. Part of [wefaber/codemode](https://github.com/wefaber/codemode).
