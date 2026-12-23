# codemode

Shared toolkit for exposing WeFaber products to AI agents through **Code Mode**: the client sees at most two MCP tools (`search`, `execute`), and the model writes JavaScript that calls a typed product API inside a sandbox.

Standard v0.2 is in [`docs/SPEC.md`](docs/SPEC.md). Published on npm under `@wefaber`.

## Why

The current fleet exposes ~40 MCP tools across four servers (`wegraph`, `kit`, `ohmydocs`, `ohmydiagrams`) with three transports and two auth models. `wegraph` alone ships 16,670 bytes of tool schemas — roughly 4,100 tokens paid on every session — and chains such as `resolve_context → query_org_graph → trace_node` cost three model round-trips.

Code Mode collapses that into one script per task: intermediate data stays in the sandbox, only the final result reaches the model.

## Read first

| Document                                 | What it defines                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [`docs/SPEC.md`](docs/SPEC.md)           | The standard: 12 rules, operation contract, sandbox contract, transports, auth, gateway, observability |
| [`docs/PLAN.md`](docs/PLAN.md)           | Nine phases with file paths, commands, verification and estimates                                      |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | D1/D2/D3 with the evidence behind each                                                                 |

## The rules, compressed

1. One registry per product (`defineOp`); `spec.json` and `client.d.ts` are generated and CI fails when stale.
2. Exactly two MCP tools: `search` and `execute`.
3. Operations call the product's existing service layer; the sandbox has no network.
4. Names are `product.resource.verb`; scopes are `product:read|write|admin`; every run is audited.
5. A shared conformance suite is the arbiter of the standard, not the document.

## Layout

```
packages/core/                 defineOp, registry, spec generation, limits, errors
packages/sandbox-quickjs/      QuickJS in a terminable Bun Worker (default runtime)
packages/sandbox-quickjs-wasm/ QuickJS in-process, for Cloudflare Workers
packages/mcp/                  HTTP and stdio handler exposing search + execute
packages/cli/                  stdio bridge to a remote /codemode/*
packages/from-mcp/             Code Mode in front of any existing MCP server (not on npm)
apps/gateway/                  one endpoint for every product
apps/panel/                    admin panel of the gateway
tests/                         conformance suite (escape, limits, scope, audit)
```

## Wrap an existing MCP server

`from-mcp` turns the tools of any MCP server (stdio or Streamable HTTP, no OAuth) into
`codemode.<server>.<tool>(args)` behind `search` and `execute`. Run it from this repo:

```sh
bun packages/from-mcp/src/bin.ts wrap.json --report   # what it saves
bun packages/from-mcp/src/bin.ts wrap.json            # stdio MCP server
```

Config and permissions: [`packages/from-mcp/README.md`](packages/from-mcp/README.md).

## Packages

| Package                                  | What                                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `@wefaber/codemode`                      | `defineOp`, `createRegistry`, spec and `client.d.ts` generator, sandbox contract, `wcm gen\|check`                    |
| `@wefaber/codemode-sandbox-quickjs`      | `quickjs` adapter: QuickJS wasm in a terminable Bun Worker                                                            |
| `@wefaber/codemode-sandbox-quickjs-wasm` | The same sandbox in-process, for runtimes that cannot spawn a Worker script                                           |
| `@wefaber/codemode-mcp`                  | `createWcmHandler`: `/codemode/search`, `/codemode/execute`, `/mcp` as one Web `Request` handler, limiter, audit hook |
| `@wefaber/codemode-cli`                  | stdio MCP bridge to a product's or the gateway's `/codemode/*`                                                        |

```ts
const handler = createWcmHandler({
  registry, // createRegistry({ product, version, ops })
  sandbox: createQuickJsSandbox(),
  auth: (req) => ({ tokenId, scopes: ['todo:write'], ctx }), // or null -> 401, or a Response
  audit: (row) => db.insert(row),
})
// Elysia: .all('/mcp', ({ request }) => handler(request)); Bun.serve: fetch: handler
```

Tests that arbitrate the standard live in `tests/` (escape, limits, scope, audit).

## License

[MIT](./LICENSE) © WeFaber.
