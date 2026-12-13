import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProductFetch } from './productFetch.ts'

type Call = { url: string; init: (RequestInit & { unix?: string }) | undefined }

const recorder = () => {
  const calls: Call[] = []
  const baseFetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    calls.push({ url: String(input), init: init as Call['init'] })
    return Response.json({ ok: true })
  }) as typeof fetch
  return { calls, baseFetch }
}

describe('productFetch', () => {
  test('translates a unix-socket execute URL, preserving method/headers/body', async () => {
    const { calls, baseFetch } = recorder()
    const fetchFn = createProductFetch(baseFetch)
    const res = await fetchFn(
      'http://unix:/run/wefaber/mail.sock/codemode/execute',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'return 1' }),
      },
    )
    expect(res.ok).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('http://localhost/codemode/execute')
    expect(calls[0]!.init?.unix).toBe('/run/wefaber/mail.sock')
    expect(calls[0]!.init?.method).toBe('POST')
    expect(calls[0]!.init?.headers).toEqual({
      'content-type': 'application/json',
    })
    expect(calls[0]!.init?.body).toBe(JSON.stringify({ code: 'return 1' }))
  })

  test('translates the /health probe form', async () => {
    const { calls, baseFetch } = recorder()
    const fetchFn = createProductFetch(baseFetch)
    await fetchFn('http://unix:/run/wefaber/mail.sock/health', {
      headers: { accept: 'application/json' },
    })
    expect(calls[0]!.url).toBe('http://localhost/health')
    expect(calls[0]!.init?.unix).toBe('/run/wefaber/mail.sock')
  })

  test('a bare socket URL routes to /', async () => {
    const { calls, baseFetch } = recorder()
    await createProductFetch(baseFetch)('http://unix:/run/wefaber/mail.sock')
    expect(calls[0]!.url).toBe('http://localhost/')
    expect(calls[0]!.init?.unix).toBe('/run/wefaber/mail.sock')
  })

  test('accepts a URL object', async () => {
    const { calls, baseFetch } = recorder()
    await createProductFetch(baseFetch)(
      new URL('http://unix:/run/wefaber/mail.sock/health'),
    )
    expect(calls[0]!.url).toBe('http://localhost/health')
    expect(calls[0]!.init?.unix).toBe('/run/wefaber/mail.sock')
  })

  test('passes a normal http(s) URL through unchanged', async () => {
    const { calls, baseFetch } = recorder()
    await createProductFetch(baseFetch)(
      'https://todo.example.test/codemode/execute',
      { method: 'POST' },
    )
    expect(calls[0]!.url).toBe('https://todo.example.test/codemode/execute')
    expect(calls[0]!.init?.unix).toBeUndefined()
    expect(calls[0]!.init?.method).toBe('POST')
  })

  test('passes a malformed unix URL without .sock through unchanged', async () => {
    const { calls, baseFetch } = recorder()
    await createProductFetch(baseFetch)('http://unix:/run/wefaber/mail', {
      method: 'GET',
    })
    expect(calls[0]!.url).toBe('http://unix:/run/wefaber/mail')
    expect(calls[0]!.init?.unix).toBeUndefined()
  })

  if (process.platform !== 'win32') {
    test('reaches a real unix-socket server', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'codemode-product-'))
      const sock = join(dir, 'mail.sock')
      const server = Bun.serve({
        unix: sock,
        fetch: (req) =>
          Response.json({
            ok: true,
            path: new URL(req.url).pathname,
            method: req.method,
          }),
      })
      try {
        const res = await createProductFetch()(`http://unix:${sock}/health`)
        expect(res.ok).toBe(true)
        expect(await res.json()).toEqual({
          ok: true,
          path: '/health',
          method: 'GET',
        })
      } finally {
        server.stop(true)
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})
