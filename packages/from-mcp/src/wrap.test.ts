import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { parseConfig } from './config.ts'
import { connectAll, runWrap } from './wrap.ts'

const fixture = join(import.meta.dir, 'fixture-server.ts')

const http = Bun.serve({
  port: 0,
  async fetch(request) {
    if (request.headers.get('authorization') !== 'Bearer s3cret')
      return new Response('no', { status: 401 })
    const { handle } = await import('./fixture-server.ts')
    const reply = handle((await request.json()) as Parameters<typeof handle>[0])
    if (!reply) return new Response(null, { status: 202 })
    return new Response(`event: message\ndata: ${JSON.stringify(reply)}\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    })
  },
})
afterAll(() => http.stop(true))

const servers = parseConfig(
  {
    mcpServers: {
      'local-one': { command: process.execPath, args: [fixture] },
      remote: {
        url: http.url.href,
        headers: { authorization: 'Bearer ${TOKEN}' },
        access: 'read',
      },
      broken: { command: process.execPath, args: ['-e', 'process.exit(1)'] },
    },
  },
  { TOKEN: 's3cret' },
)

describe('wrap', () => {
  test('search and execute over stdio and HTTP servers', async () => {
    const wrapped = await connectAll(servers)
    try {
      expect(Object.keys(wrapped.failed)).toEqual(['broken'])
      // `remote` is read-only: its write and destructive tools are not listed.
      expect(wrapped.ops.map((o) => o.id)).toEqual([
        'local_one.add_item',
        'local_one.list_items',
        'remote.list_items',
      ])

      const found = await wrapped.run(
        'search',
        'return spec.ops.filter((o) => o.scope === "read").map((o) => o.id)',
      )
      expect(found.body).toMatchObject({
        ok: true,
        result: ['local_one.list_items', 'remote.list_items'],
      })

      const done = await wrapped.run(
        'execute',
        'await codemode.local_one.add_item({ name: "a" }); return [await codemode.local_one.list_items({}), await codemode.remote.list_items({})]',
      )
      expect(done.body).toMatchObject({
        ok: true,
        result: [{ items: ['a'] }, { items: [] }],
      })
    } finally {
      wrapped.close()
    }
  })

  test('tools above the access level are refused, and tool errors reach the code', async () => {
    const wrapped = await connectAll(servers)
    try {
      for (const call of ['remote.add_item', 'local_one.drop_all']) {
        const run = await wrapped.run(
          'execute',
          `return await codemode.${call}({ name: "x" })`,
        )
        expect(run.body).toMatchObject({ error: { code: 'FORBIDDEN' } })
      }
      const failed = await wrapped.run(
        'execute',
        'return await codemode.local_one.add_item({})',
      )
      expect(failed.body).toMatchObject({
        ok: false,
        error: { message: 'name is required' },
      })
    } finally {
      wrapped.close()
    }
  })

  test('a server that is down or a wrong name says so', async () => {
    const wrapped = await connectAll(servers)
    try {
      expect(wrapped.failed.broken).toContain('exited with code 1')
      for (const [code, hint] of [
        ['codemode.broken.anything()', 'server "broken" is unavailable'],
        ['codemode.nope.anything()', 'there is no server "nope"'],
        ['codemode.local_one.nope()', 'has no tool "nope"'],
      ]) {
        const run = await wrapped.run('execute', `return await ${code}`)
        expect(run.body).toMatchObject({
          error: { message: expect.stringContaining(hint!) },
        })
      }
    } finally {
      wrapped.close()
    }
  })

  test('unannotated tools take the configured level, and hidden ones are listed', async () => {
    const entry = { command: process.execPath, args: [fixture] }
    const wrapped = await connectAll(
      parseConfig({
        mcpServers: {
          strict: { ...entry, access: 'read' },
          loose: { ...entry, access: 'read', unannotated: 'read' },
          named: { ...entry, access: 'read', tools: { 'add.item': 'read' } },
        },
      }),
    )
    try {
      expect(wrapped.ops.map((o) => o.id)).toEqual([
        'loose.add_item',
        'loose.list_items',
        'named.add_item',
        'named.list_items',
        'strict.list_items',
      ])
      expect(wrapped.hidden.map((o) => o.id)).toEqual([
        'loose.drop_all',
        'named.drop_all',
        'strict.add_item',
        'strict.drop_all',
      ])
      expect(wrapped.unannotated).toEqual(['loose.add_item', 'strict.add_item'])
    } finally {
      wrapped.close()
    }
    expect(() =>
      parseConfig({ mcp: { a: { url: 'x', unannotated: 'all' } } }),
    ).toThrow('a: unannotated must be')
  })

  test('as an MCP server it lists exactly search and execute', async () => {
    const out: string[] = []
    await runWrap({
      servers: {},
      input: [
        '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
        '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"execute","arguments":{"code":"return 1 + 1"}}}\n',
      ],
      write: (line) => out.push(line),
    })
    const [list, call] = out.map((l) => JSON.parse(l))
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual([
      'search',
      'execute',
    ])
    expect(JSON.parse(call.result.content[0].text)).toMatchObject({
      result: 2,
    })
  })

  test('the OpenCode shape of the config is read too', () => {
    expect(
      parseConfig({
        mcp: {
          a: { type: 'local', command: ['bunx', 'x'], environment: { K: 'v' } },
          b: { type: 'remote', url: 'https://example.test', enabled: false },
        },
      }),
    ).toEqual({
      a: {
        command: 'bunx',
        args: ['x'],
        env: { K: 'v' },
        cwd: undefined,
        access: 'write',
      },
    })
    expect(() => parseConfig({ mcp: { a: { url: '${NOPE}' } } }, {})).toThrow(
      'NOPE',
    )
  })
})
