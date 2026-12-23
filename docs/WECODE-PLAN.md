# Plan — WeCode: CodeMode como producto público

Estado: propuesta — 2026-12-02, sobre `main` en v0.4.4.
Alcance: llevar este repo de toolkit interno de WeFaber a un estándar y runtime públicos (nombre de trabajo **WeCode**), con conversión MCP → CodeMode y auth comercializable.

## Por qué

El concepto Code Mode ya es público (Cloudflare `@cloudflare/codemode`, Anthropic "Code execution with MCP"). Competir como "estándar nuevo" no alcanza. La posición es: **la capa más fácil para que cualquier server MCP funcione en modo código**, compatible con MCP, nunca un reemplazo. Lo comercial vive en auth, broker de credenciales y gateway hosteado.

## Estado actual

Lo que ya sirve para salir a público: registry tipado (`defineOp`) con `spec.json` y `client.d.ts` generados, sandbox QuickJS en Worker terminable, tests de escape, códigos de error y límites, handler web-standard `search` + `execute`, identidad firmada HMAC, gateway con catálogo y presupuesto por token.

Lo que falta:

| Falta | Evidencia |
|---|---|
| Conversión MCP → CodeMode | Cada op se escribe a mano con `defineOp` (R1, R3); no hay adaptador. |
| Auth más allá de Bearer estático | `apps/gateway/src/tokens.ts`: tokens sha256 en SQLite; sin OAuth, sin protected resource metadata, sin broker de credenciales. |
| Runtime portable | Los paquetes publican `src/*.ts` (`main: src/index.ts`) y el sandbox usa Bun Worker: no se puede importar desde Node. |
| Código neutral | 37 `wefaber`, 39 `wcm_`/`WCM_`, 26 `x-wcm-*` en `.ts`; scope `@wefaber/*`, bin `wcm`, default `product: 'wefaber'` en `packages/cli`, mención a `mck_`. |
| Docs neutrales | SPEC §1 y §8, PLAN y DECISIONS describen la flota propia (wegraph, mychecklist, `mcp.wefaber.net`). |
| Reglas aptas para MCPs envueltos | El regex de R4 y `verbException` obligatorio rechazan tools como `create_issue`. |

## Fase 0 — Decisiones (1 h, bloquea el resto)

- [ ] Nombre del scope npm y prefijo neutro (headers, env, bin, prefijo de token). Verificar disponibilidad en npm y GitHub.
- [ ] Separación: repo público (core, sandbox, mcp, cli, auth, adapters, conformance, código genérico del gateway) y lado privado (nginx, systemd, catálogo propio, migración de la flota = PLAN fases 2-7).
- [ ] Licencia: MIT para el repo público; lo comercial queda en el servicio hosteado.

## Fase 1 — Generalización (6-8 h)

- [ ] Renombrar paquetes, `WCM_*`, `x-wcm-*` y `wcm_gateway_` con codemod y tests. Aceptar los headers viejos durante una minor para no romper los productos propios.
- [ ] SPEC como estándar neutral en inglés: sin la tabla de la flota, ejemplos con el fixture `tests/fixtures/todo.ts`.
- [ ] Mover PLAN, DECISIONS y `apps/gateway/deploy/*` al lado privado.
- [ ] Verificación: `grep -riE "wefaber|wegraph|checklist|mck_"` en el repo público da 0.

## Fase 2 — Runtime portable (6 h)

- [ ] Build a JS + `.d.ts` (`bun build` + `tsc --emitDeclarationOnly`); `exports` con `import` y `types`.
- [ ] Adaptador de sandbox Node con `worker_threads`, misma interfaz `Sandbox`.
- [ ] CI que corre la suite de conformidad en Bun y en Node.

## Fase 3 — MCP → CodeMode (10-12 h)

- [x] `fromMcp(client)`: conecta a un server MCP (stdio o HTTP), lee `tools/list` y genera ops. `inputSchema` pasa tal cual (`Type.Unsafe`), `outputSchema` faltante es `Unknown`, el handler es `tools/call`.
- [x] Scopes inferidos de las annotations: `readOnlyHint` → read, `destructiveHint` → admin, resto → write; override por config.
- [ ] Perfiles de conformidad: `strict` (R1-R12, registries nativos) y `wrapped` (naming `product.tool`, sin `verbException`). R2 se mantiene en ambos.
- [x] CLI `wrap` (`packages/from-mcp`): `<cli> wrap -- <comando del server MCP>` levanta CodeMode delante de cualquier MCP sin tocarlo.
- [ ] Skill para agentes "wrapped → native": lee el spec envuelto y propone un registry `defineOp` con nombres, scopes y outputs mínimos (R7).
- [ ] Después: adaptador OpenAPI → ops.

## Fase 4 — Auth comercializable (12-16 h)

- [ ] Paquete `auth`: extraer `tokens.ts` con storage enchufable (SQLite, Postgres, memoria); hoy depende de `bun:sqlite`.
- [~] OAuth 2.1 como resource server (fase A hecha en el gateway: pegar token, DCR, PKCE; falta JWT/JWKS) según la spec de auth de MCP: JWT por JWKS + audience, `/.well-known/oauth-protected-resource`, `WWW-Authenticate` con `resource_metadata`. Hoy `packages/mcp/src/handler.ts` responde `Bearer` pelado.
- [ ] Broker de credenciales upstream: tokens por usuario del MCP/API envuelto, cifrados en reposo, inyectados por el host en `tools/call`. El sandbox nunca los ve (R9).
- [ ] Multi-tenant: `Principal.ctx` por tenant y tenant en el audit row.
- [ ] Subir `SUPPORTED_VERSIONS` (`packages/mcp/src/protocol.ts`, hoy hasta `2025-06-18`) a la última versión de la spec MCP.

## Fase 5 — Lanzamiento (6 h)

- [ ] README con quickstart de 3 comandos: instalar, `wrap`, conectar a un cliente MCP.
- [ ] Benchmark reproducible: tokens y round-trips, MCP directo vs wrapped vs native, sobre 3 servers públicos.
- [ ] Ejemplos: `todo` nativo, un MCP popular envuelto, gateway multi-producto.
- [ ] Fuera del repo: gateway hosteado con auth, broker, auditoría y dashboard de uso (tabla `runs`).

Total: 41-49 h de código, sin el servicio hosteado.

## Riesgos

- La spec MCP absorbe el modo código. Mitigación: compatibilidad MCP siempre, nunca reemplazo.
- Seguridad del sandbox: es lo que más se va a auditar en público. La suite de escape bloquea el merge desde hoy; sumar fuzzing antes del lanzamiento.
- Nombre genérico: "WeCode" se busca mal; el paquete open source debería llevar un nombre descriptivo.
