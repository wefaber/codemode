/**
 * Turns the tools of MCP servers into Code Mode operations: `codemode.<server>.<tool>(args)`. The upstream server
 * keeps validating its own input; its JSON Schema passes through to `spec` as is.
 */
import {
  DEFAULT_LIMITS,
  OpError,
  type HostApi,
  type Level,
  type Limits,
} from '@wefaber/codemode'
import { outcomeBody } from '@wefaber/codemode-mcp'
import { createQuickJsSandbox } from '@wefaber/codemode-sandbox-quickjs'
import type { McpClient, McpTool } from './client.ts'

export type WrappedOp = {
  /** `server.tool`. */
  id: string
  scope: Level
  summary: string
  input: Record<string, unknown>
  output?: Record<string, unknown>
}

export type Upstream = {
  client: McpClient
  /** Highest level of tool that may run. `write` by default: tools marked destructive need `admin`. */
  access?: Level
}

const RANK: Record<Level, number> = { read: 1, write: 2, admin: 3 }
const RESERVED = new Set(['__proto__', 'constructor', 'prototype'])

/** A tool or server name as a JavaScript identifier, unique within `taken`. */
function identifier(name: string, taken: Set<string>): string {
  let base = name.replace(/[^A-Za-z0-9_]/g, '_') || '_'
  if (/^[0-9]/.test(base) || RESERVED.has(base)) base = `_${base}`
  let id = base
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`
  taken.add(id)
  return id
}

const levelOf = (tool: McpTool): Level =>
  tool.annotations?.readOnlyHint
    ? 'read'
    : tool.annotations?.destructiveHint
      ? 'admin'
      : 'write'

/** What the code gets back from a call: the structured content, or the text parsed as JSON when it is JSON. */
export function unwrap(result: unknown): unknown {
  const { content, structuredContent, isError } = (result ?? {}) as {
    content?: { type: string; text?: string }[]
    structuredContent?: unknown
    isError?: boolean
  }
  const texts = (content ?? []).filter((c) => c.type === 'text')
  const text = texts.map((c) => c.text ?? '').join('\n')
  if (isError) throw new OpError('HOST_ERROR', text || 'The tool failed')
  if (structuredContent !== undefined) return structuredContent
  // Images, audio and resources would flood the context: the code only learns they are there.
  if (texts.length < (content?.length ?? 0))
    return {
      text,
      omitted: content!.filter((c) => c.type !== 'text').map((c) => c.type),
    }
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

const toolCall =
  (
    server: string,
    method: string,
    scope: Level,
    allowed: boolean,
    tool: McpTool,
    client: McpClient,
  ) =>
  async (args: unknown) => {
    if (!allowed)
      throw new OpError(
        'FORBIDDEN',
        `${server}.${method} needs "${scope}" access`,
      )
    try {
      return unwrap(await client.callTool(tool.name, args))
    } catch (err) {
      if (err instanceof OpError) throw err
      throw new OpError(
        'PRODUCT_UNAVAILABLE',
        err instanceof Error ? err.message : String(err),
      )
    }
  }

const collectServer = async (
  name: string,
  upstream: Upstream,
  servers: Set<string>,
  ops: WrappedOp[],
  host: HostApi,
  failed: Record<string, string>,
) => {
  const server = identifier(name, servers)
  let tools: McpTool[]
  try {
    tools = await upstream.client.listTools()
  } catch (err) {
    failed[server] = err instanceof Error ? err.message : String(err)
    return
  }
  const namespace: HostApi = (host[server] = {})
  const taken = new Set<string>()
  for (const tool of tools) {
    const method = identifier(tool.name, taken)
    const scope = levelOf(tool)
    const allowed = RANK[scope] <= RANK[upstream.access ?? 'write']
    if (allowed)
      ops.push({
        id: `${server}.${method}`,
        scope,
        summary: tool.description ?? '',
        input: tool.inputSchema ?? {},
        output: tool.outputSchema,
      })
    namespace[method] = toolCall(
      server,
      method,
      scope,
      allowed,
      tool,
      upstream.client,
    )
  }
}

/** Reads the tools of every upstream and returns `search` and `execute` over them. */
export async function fromMcp(
  upstreams: Record<string, Upstream>,
  limits: Partial<Limits> = {},
) {
  const ops: WrappedOp[] = []
  const host: HostApi = {}
  const failed: Record<string, string> = {}
  const servers = new Set<string>()

  await Promise.all(
    Object.entries(upstreams).map(([name, upstream]) =>
      collectServer(name, upstream, servers, ops, host, failed),
    ),
  )
  ops.sort((a, b) => a.id.localeCompare(b.id))

  const sandbox = createQuickJsSandbox()
  // External servers call the network: the 5 s default of a local product is too short.
  const runLimits = { ...DEFAULT_LIMITS, timeoutMs: 60_000, ...limits }

  return {
    ops,
    failed,
    async run(kind: 'search' | 'execute', code: string) {
      const outcome = await sandbox.run(
        kind === 'search'
          ? {
              code,
              host: {},
              data: { spec: { ops, failed } },
              limits: runLimits,
            }
          : { code, name: 'codemode', host, limits: runLimits },
      )
      return { body: outcomeBody(outcome), isError: !outcome.ok }
    },
  }
}
