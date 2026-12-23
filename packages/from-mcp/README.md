# @wefaber/codemode-from-mcp

Code Mode in front of any MCP server: the client sees `search` and `execute` instead of every tool schema.

```sh
bun packages/from-mcp/src/bin.ts wrap.json            # stdio MCP server
bun packages/from-mcp/src/bin.ts wrap.json --report   # what it saves, then exit
```

`wrap.json` uses the shape clients already have (`mcpServers`, or OpenCode's `mcp`). `${VAR}` is read from the environment.

```json
{
  "mcpServers": {
    "kit": {
      "command": "bun",
      "args": ["/path/to/mcp/index.ts"],
      "access": "read"
    },
    "docs": {
      "url": "https://example.test/mcp",
      "headers": { "authorization": "Bearer ${DOCS_TOKEN}" }
    }
  }
}
```

Register it once: `claude mcp add --scope user wrap -- bun <repo>/packages/from-mcp/src/bin.ts <wrap.json>`; in OpenCode, a `local` entry with the same command.

## Before you use it

- **Permissions collapse.** The client approves `execute`, not each tool. `access` is the limit: `read` runs only tools annotated `readOnlyHint`; `write` (default) everything not annotated `destructiveHint`; `admin` everything. It trusts the upstream annotations.
- **Tools without annotations** count as `write`, so `access: "read"` hides them. Set `"unannotated": "read"` on a server you trust, or set single tools by their upstream name: `"tools": { "search-docs": "read", "purge": "admin" }` (this wins over annotations).
- What is above `access` is listed in `spec.hidden`; `--report` also lists the tools without annotations.
- A run has 60 s, 50 calls and 64 KB of result.
- Images and audio returned by a tool are dropped (only their type is reported).
- HTTP servers authenticate with `headers`. No OAuth.
