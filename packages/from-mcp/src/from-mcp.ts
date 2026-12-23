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
  /** Level of the tools that declare no annotations. `write` by default. */
  unannotated?: Level
  /** Level of single tools, by their upstream name. Wins over annotations. */
  tools?: Record<string, Level>
}

/** A tool that exists upstream but is above the server's `access`. */
export type HiddenOp = { id: string; scope: Level; access: Level }

const RANK: Record<Level, number> = { read: 1, write: 2, admin: 3 }
const RESERVED = new Set(['__proto__', 'constructor', 'prototype'])

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err)

/** A tool or server name as a JavaScript identifier, unique within `taken`. */
function identifier(name: string, taken: Set<string>): string {
  let base = name.replace(/[^A-Za-z0-9_]/g, '_') || '_'
  if (/^[0-9]/.test(base) || RESERVED.has(base)) base = `_${base}`
  let id = base
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`
  taken.add(id)
  return id
}

const isAnnotated = ({ annotations }: McpTool) =>
  annotations?.readOnlyHint !== undefined ||
  annotations?.destructiveHint !== undefined

function levelOf(tool: McpTool, upstream: Upstream): Level {
  const override = upstream.tools?.[tool.name]
  if (override) return override
  if (!isAnnotated(tool)) return upstream.unannotated ?? 'write'
  if (tool.annotations?.readOnlyHint) return 'read'
  return tool.annotations?.destructiveHint ? 'admin' : 'write'
}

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
  (id: string, scope: Level, access: Level, tool: McpTool, client: McpClient) =>
  async (args: unknown) => {
    if (RANK[scope] > RANK[access])
      throw new OpError(
        'FORBIDDEN',
        `${id} needs "${scope}" access and its server has "${access}" (config: \`access\`, \`tools\`)`,
      )
    try {
      return unwrap(await client.callTool(tool.name, args))
    } catch (err) {
      if (err instanceof OpError) throw err
      throw new OpError('PRODUCT_UNAVAILABLE', `${id}: ${messageOf(err)}`)
    }
  }

type Catalog = {
  ops: WrappedOp[]
  hidden: HiddenOp[]
  unannotated: string[]
  failed: Record<string, string>
  host: HostApi
}

const collectServer = async (
  name: string,
  upstream: Upstream,
  servers: Set<string>,
  catalog: Catalog,
) => {
  const server = identifier(name, servers)
  let tools: McpTool[]
  try {
    tools = await upstream.client.listTools()
  } catch (err) {
    catalog.failed[server] = messageOf(err)
    return
  }
  const namespace: HostApi = (catalog.host[server] = {})
  const taken = new Set<string>()
  const access = upstream.access ?? 'write'
  for (const tool of tools) {
    const method = identifier(tool.name, taken)
    const id = `${server}.${method}`
    const scope = levelOf(tool, upstream)
    if (!isAnnotated(tool) && !upstream.tools?.[tool.name])
      catalog.unannotated.push(id)
    if (RANK[scope] <= RANK[access])
      catalog.ops.push({
        id,
        scope,
        summary: tool.description ?? '',
        input: tool.inputSchema ?? {},
        output: tool.outputSchema,
      })
    else catalog.hidden.push({ id, scope, access })
    namespace[method] = toolCall(id, scope, access, tool, upstream.client)
  }
}

/**
 * Why `codemode.<server>.<tool>` in `code` cannot exist: without this, a server that is down or a misspelled name
 * only says "cannot read property of undefined".
 */
function missing(code: string, { host, failed }: Catalog): string[] {
  const hints = new Set<string>()
  for (const [, server, method] of code.matchAll(
    /\bcodemode\.([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?/g,
  )) {
    const tools = Object.hasOwn(host, server!) ? host[server!] : undefined
    if (Object.hasOwn(failed, server!))
      hints.add(`server "${server}" is unavailable: ${failed[server!]}`)
    else if (typeof tools !== 'object')
      hints.add(
        `there is no server "${server}" (servers: ${Object.keys(host).sort().join(', ') || 'none'})`,
      )
    else if (method && !Object.hasOwn(tools, method))
      hints.add(
        `server "${server}" has no tool "${method}": list them with \`search\``,
      )
  }
  return [...hints]
}

/** The message without its repeated `CODE: ` prefix, plus why a name in the code does not exist. */
function explain(
  kind: 'search' | 'execute',
  code: string,
  error: { code: string; message: string },
  catalog: Catalog,
) {
  const message = error.message.replace(`${error.code}: `, '')
  if (kind !== 'execute' || error.code !== 'CODE_ERROR') return message
  const hints = missing(code, catalog)
  return hints.length ? `${message} (${hints.join('; ')})` : message
}

/** Reads the tools of every upstream and returns `search` and `execute` over them. */
export async function fromMcp(
  upstreams: Record<string, Upstream>,
  limits: Partial<Limits> = {},
) {
  const catalog: Catalog = {
    ops: [],
    hidden: [],
    unannotated: [],
    failed: {},
    host: {},
  }
  const servers = new Set<string>()

  await Promise.all(
    Object.entries(upstreams).map(([name, upstream]) =>
      collectServer(name, upstream, servers, catalog),
    ),
  )
  const { ops, hidden, unannotated, failed, host } = catalog
  ops.sort((a, b) => a.id.localeCompare(b.id))
  hidden.sort((a, b) => a.id.localeCompare(b.id))
  unannotated.sort()

  const sandbox = createQuickJsSandbox()
  // External servers call the network: the 5 s default of a local product is too short.
  const runLimits = { ...DEFAULT_LIMITS, timeoutMs: 60_000, ...limits }

  return {
    ops,
    hidden,
    unannotated,
    failed,
    async run(kind: 'search' | 'execute', code: string) {
      const outcome = await sandbox.run(
        kind === 'search'
          ? {
              code,
              host: {},
              data: { spec: { ops, hidden, failed } },
              limits: runLimits,
            }
          : { code, name: 'codemode', host, limits: runLimits },
      )
      if (!outcome.ok)
        outcome.error.message = explain(kind, code, outcome.error, catalog)
      return { body: outcomeBody(outcome), isError: !outcome.ok }
    },
  }
}
