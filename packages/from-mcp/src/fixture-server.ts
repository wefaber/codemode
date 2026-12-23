/** A tiny MCP server for the tests: in-process for HTTP (`handle`) and over stdio when run directly. */
const items: string[] = []

const object = (properties: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
})

const TOOLS = [
  {
    name: 'list-items',
    description: 'List items',
    inputSchema: object(),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'add.item',
    description: 'Add an item',
    inputSchema: object({ name: { type: 'string' } }),
  },
  {
    name: 'drop_all',
    description: 'Delete everything',
    inputSchema: object(),
    annotations: { destructiveHint: true },
  },
]

export function handle(message: {
  id?: number
  method: string
  params?: { name?: string; arguments?: { name?: string } }
}) {
  if (message.id === undefined) return null
  const reply = (result: unknown) => ({
    jsonrpc: '2.0',
    id: message.id,
    result,
  })
  const text = (value: string, isError = false) =>
    reply({ content: [{ type: 'text', text: value }], isError })
  if (message.method === 'tools/list') return reply({ tools: TOOLS })
  if (message.method !== 'tools/call') return reply({})
  if (message.params?.name === 'list-items')
    return text(JSON.stringify({ items }))
  const name = message.params?.arguments?.name
  if (!name) return text('name is required', true)
  items.push(name)
  return text('ok')
}

if (import.meta.main) {
  for await (const line of console) {
    const out = handle(JSON.parse(line))
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`)
  }
}
