import { describe, expect, test } from 'bun:test'
import { loadConfig, parseAdminUrl, parseListen } from './config.ts'

const TOKEN = `wcm_admin_${'a'.repeat(64)}`

describe('panel config', () => {
  test('listen: unix socket on the VPS, host:port in development', () => {
    expect(parseListen('unix:/run/wefaber/codemode-panel-blue.sock')).toEqual({
      unix: '/run/wefaber/codemode-panel-blue.sock',
    })
    expect(parseListen('127.0.0.1:4195')).toEqual({
      hostname: '127.0.0.1',
      port: 4195,
    })
    expect(() => parseListen('unix:relative.sock')).toThrow()
    expect(() => parseListen('4195')).toThrow()
  })

  test('the gateway admin URL is a unix socket or loopback, never a public host', () => {
    expect(
      parseAdminUrl('http://unix:/run/wefaber/codemode-gateway.sock:/admin'),
    ).toEqual({
      socket: '/run/wefaber/codemode-gateway.sock',
      baseUrl: 'http://localhost/admin',
    })
    expect(
      parseAdminUrl('http://unix:/run/wefaber/codemode-gateway.sock:/admin/'),
    ).toEqual({
      socket: '/run/wefaber/codemode-gateway.sock',
      baseUrl: 'http://localhost/admin',
    })
    expect(parseAdminUrl('http://127.0.0.1:4171/admin/')).toEqual({
      socket: null,
      baseUrl: 'http://127.0.0.1:4171/admin',
    })
    expect(() => parseAdminUrl('https://mcp.wefaber.net/admin')).toThrow(
      /loopback/,
    )
  })

  test('fails closed without an admin token or Cloudflare Access', () => {
    expect(() =>
      loadConfig(
        { CF_ACCESS_TEAM_DOMAIN: 'w.cloudflareaccess.com', CF_ACCESS_AUD: 'x' },
        '0',
      ),
    ).toThrow(/WCM_ADMIN_TOKEN/)
    expect(() => loadConfig({ WCM_ADMIN_TOKEN: TOKEN }, '0')).toThrow(
      /CF_ACCESS/,
    )
    const c = loadConfig(
      {
        WCM_ADMIN_TOKEN: TOKEN,
        CF_ACCESS_TEAM_DOMAIN: 'wefaber.cloudflareaccess.com',
        CF_ACCESS_AUD: 'x',
      },
      '0.1.0',
    )
    expect(c.access).toEqual({
      mode: 'cloudflare',
      teamDomain: 'wefaber.cloudflareaccess.com',
      aud: 'x',
    })
    expect(c.publicUrl).toBe('https://gateway.wefaber.net')
    expect(c.gateway.socket).toBe('/run/wefaber/codemode-gateway.sock')
    expect(
      loadConfig(
        {
          WCM_ADMIN_TOKEN: TOKEN,
          PANEL_DEV_NO_ACCESS: '1',
          PANEL_PUBLIC_URL: 'https://x.test/',
        },
        '0',
      ).publicUrl,
    ).toBe('https://x.test')
  })
})
