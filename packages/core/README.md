# @wefaber/codemode

Core of WeFaber Code Mode: the operation registry (`defineOp`, `createRegistry`), the generator for `spec.json` and
`client.d.ts`, limits, errors and the sandbox contract. With Code Mode an MCP client sees two tools (`search`,
`execute`) and the model writes JavaScript against a typed product API inside a sandbox.

```bash
bun add @wefaber/codemode
```

Ships TypeScript source. Runs on Bun.

## Usage

Define a registry per product, then pair it with a sandbox
([`@wefaber/codemode-sandbox-quickjs`](https://www.npmjs.com/package/@wefaber/codemode-sandbox-quickjs)) and a
transport ([`@wefaber/codemode-mcp`](https://www.npmjs.com/package/@wefaber/codemode-mcp)).

```ts
import { Type } from '@sinclair/typebox'
import { createRegistry, defineOp } from '@wefaber/codemode'

export const registry = createRegistry({
  product: 'todo',
  version: '1.0.0',
  ops: [
    defineOp({
      id: 'todo.task.list',
      scope: 'todo:read',
      summary: 'List tasks',
      input: Type.Object({ done: Type.Optional(Type.Boolean()) }),
      output: Type.Array(
        Type.Object({ id: Type.String(), title: Type.String() }),
      ),
      handler: (ctx: { tasks: TaskService }, input) => ctx.tasks.list(input),
    }),
  ],
})
```

The agent then writes `return await codemode.todo.task.list({ done: false })` inside `execute`.

## Rules `defineOp` enforces

- Names are `product.resource.verb`; scopes are `product:read|write|admin` and belong to the same product.
- Base verbs: `list`, `get`, `create`, `update`, `delete`, `search`, `run`, `move`, `restore`. Another verb needs
  `verbException`.
- A verb with effects (`create`, `update`, `delete`, `run`, `move`, `restore`) cannot have a `read` scope.
- Input is validated against its TypeBox schema before the handler runs. A call outside the caller's scopes throws
  `FORBIDDEN`; an unexpected handler error reaches the script as `HOST_ERROR` without its message.
- `deprecated: { replacedBy?, sunset?, reason? }` marks an operation that still works but is on its way out.
  `replacedBy` is another `product.resource.verb` (in the same product it must exist), `sunset` is the last day it is
  promised to work (`YYYY-MM-DD`), `reason` is one line. It is published in `spec.json` and as `@deprecated` in
  `client.d.ts`.

```ts
defineOp({
  id: 'todo.task.list',
  // ...
  deprecated: { replacedBy: 'todo.task.search', sunset: '2027-03-01' },
})
```

## Limits

`DEFAULT_LIMITS` per run: 5 s, 64 MB of memory, 512 KB of stack, 50 host calls, 64 KB of result, 200 console lines.
Code is capped at 32 KB and the request body at 64 KB.

## Entry points

| Import                  | What                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `@wefaber/codemode`     | Registry, spec builder, `allows`, limits, errors, sandbox types. No `node:` imports |
| `@wefaber/codemode/gen` | `generate`, `writeGenerated`, `staleGenerated` (build time; uses `node:fs`)         |

## `wcm` CLI

Generates `spec.json` and `client.d.ts` from the registry, and fails in CI when they are stale:

```bash
bunx wcm gen   --registry ./src/registry.ts --out ./generated
bunx wcm check --registry ./src/registry.ts --out ./generated
```

The module passed to `--registry` exports `registry` (or `default`).

## Related packages

| Package                                  | What                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `@wefaber/codemode-sandbox-quickjs`      | QuickJS (wasm) in a terminable Bun Worker                             |
| `@wefaber/codemode-sandbox-quickjs-wasm` | QuickJS in-process, for runtimes without Worker scripts (Cloudflare)  |
| `@wefaber/codemode-mcp`                  | `/codemode/search`, `/codemode/execute` and `/mcp` as one Web handler |
| `@wefaber/codemode-cli`                  | stdio MCP bridge for local agents                                     |

## License

[MIT](./LICENSE) © WeFaber. Part of [wefaber/codemode](https://github.com/wefaber/codemode).
