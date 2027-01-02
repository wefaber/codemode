#!/usr/bin/env bun
/**
 * stdio MCP server that forwards `search` and `execute` to a product's (or the gateway's) `POST /codemode/*`.
 * For local agents (Claude Code) that cannot reach a remote MCP: `bunx @wefaber/codemode-cli --url https://host`.
 * The token comes from `--token` or `WCM_TOKEN`.
 */
import { serveRpc } from '@wefaber/codemode-mcp'

export type StdioOptions = {
  url: string
  token?: string
  /** Name reported as `serverInfo.name` and used in the default texts. */
  product?: string
  input: AsyncIterable<string | Uint8Array> | Iterable<string | Uint8Array>
  write: (line: string) => void
  fetch?: typeof fetch
}

/** Trailing slashes removed from `url`, in linear time (no regex over user input, CodeQL js/polynomial-redos). */
const stripTrailingSlashes = (url: string): string => {
  let end = url.length
  while (end > 0 && url[end - 1] === '/') end -= 1
  return url.slice(0, end)
}

/** Reads newline-delimited JSON-RPC from `input` and answers on `write`. Resolves when `input` ends. */
export async function runStdio(opts: StdioOptions): Promise<void> {
  const doFetch = opts.fetch ?? fetch
  const base = stripTrailingSlashes(opts.url)
  const info = { product: opts.product ?? 'wefaber' }

  const forward = async (kind: 'search' | 'execute', code: string) => {
    try {
      const res = await doFetch(`${base}/codemode/${kind}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        },
        body: JSON.stringify({ code }),
      })
      const body: unknown = await res.json()
      return { body, isError: !(body as { ok?: boolean }).ok }
    } catch (err) {
      return {
        body: {
          ok: false,
          error: {
            code: 'PRODUCT_UNAVAILABLE',
            message: err instanceof Error ? err.message : String(err),
          },
        },
        isError: true,
      }
    }
  }

  await serveRpc({
    input: opts.input,
    write: opts.write,
    info,
    runTool: forward,
  })
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const flag = (name: string) => {
    const at = args.indexOf(`--${name}`)
    return at >= 0 ? args[at + 1] : undefined
  }
  const url = flag('url')
  if (!url) {
    console.error(
      'usage: codemode-cli --url <base> [--token <token>] [--product <name>]',
    )
    process.exit(2)
  }
  await runStdio({
    url,
    token: flag('token') ?? process.env.WCM_TOKEN,
    product: flag('product'),
    input: process.stdin as unknown as AsyncIterable<Uint8Array>,
    write: (line) => process.stdout.write(`${line}\n`),
  })
}
