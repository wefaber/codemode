# Decisiones WCM

Registro de las decisiones de `SPEC.md §13`, con la evidencia que las sostiene.

---

## D1 — `mcp.wefaber.net` como gateway; wegraf a `wegraph.wefaber.net`

**Estado: aceptada** (2026-10-26).

`mcp.wefaber.net` es la dirección estable que un agente configura una vez. Si cada producto vive en su propio host, el agente acumula N endpoints y N tokens; el gateway es justamente lo que evita eso. wegraf conserva su `/mcp` de producto en `wegraph.wefaber.net/mcp` para desarrollo y para quien quiera ir directo.

Consecuencia operativa: un cambio de `routes` en `deployments/wefaber.wrangler.jsonc` + DNS. Su UI sigue en `graph.wefaber.net`.

---

## D2 — Runtime del sandbox

**Estado: aceptada con tres runtimes** (2026-10-26). Verificado, no supuesto.

### Lo que dicen los datos

Medido hoy:

- `mcp.wefaber.net/mcp` → `tools/list` = **16.670 bytes, 23 tools**. A ~4 caracteres por token son **~4.100 tokens de esquemas** que se pagan en cada sesión que carga ese servidor.
- `get_feedback` de wegraf: **0 reviews desde 2026-10-19**, 0 run logs. La telemetría de agente de wegraf está prácticamente vacía.
- El token de Cloudflare disponible (`~/.cloudflare-api-token`) es **solo de zona**: no puede leer el plan ni las suscripciones de la cuenta. El plan de Workers no se puede verificar por API con lo que hay en el VPS.

Documentación oficial (Dynamic Workers, actualizada 2026-08-27):

- **"Dynamic Workers are currently only available on the Workers Paid plan."** Mínimo $5/mes.
- Cobro: 1.000 dynamic workers únicos/mes incluidos, **+$0,002 por worker único por día**; requests y CPU a tarifa Standard (10 M requests y 30 M CPU-ms incluidos).
- Un worker es único por `ID` + `code`. Con `.load(code)` sin ID estable, **cada invocación cuenta como uno nuevo**.
- Concurrencia: **máximo 4 dynamic workers en vuelo por request** de Worker (10 por Durable Object).

Alternativa verificada que no requiere plan pago: **`@cf-wasm/quickjs`** expone QuickJS compilado a wasm para Workers/Pages (`quickjs-emscripten` también corre en Workers usando la variante wasm como módulo, no como fetch).

### Costo estimado con el volumen actual

| Escenario | `quickjs` VPS | `workers` (Dynamic Workers) |
|---|---|---|
| 10 executes/día | $0 | ~$5/mes (300 workers/mes, bajo el incluido) |
| 100 executes/día | $0 | ~$9/mes (3.000 workers/mes, 2.000 extra) |
| 1.000 executes/día | $0 marginal, CPU del VPS | ~$45/mes solo en creación de workers |

Con ID estable (hash del código generado) el número de workers únicos por día colapsa a "variantes de script distintas", que en la práctica son decenas. El costo real baja, pero el piso de $5/mes no.

### Decisión

**Tres adaptadores, un contrato.**

| Adaptador | Corre en | Requiere | Cuándo |
|---|---|---|---|
| `quickjs` | VPS, Bun Worker terminable | nada | **default** para todo producto alojado en el VPS |
| `quickjs-wasm` | dentro de un Cloudflare Worker (`@cf-wasm/quickjs`) | Workers Paid por CPU (30 s en vez de 10 ms) | producto cuyas ops necesitan bindings de CF (D1, R2) — es el caso de wegraf |
| `dynamic-workers` | isolate V8 por ejecución | Workers Paid + `worker_loaders` | solo si se necesita aislamiento más fuerte que wasm o concurrencia masiva |

**Por qué `quickjs` es el default**: el sandbox ya existe y está probado en Bun (284 líneas, límites medidos), el VPS ya está pagado, el pipeline de deploy ya existe, y el volumen de agentes hoy es de decenas de ejecuciones por día. Agregar $5/mes y una dependencia de plan no compra nada a ese volumen.

**Por qué wegraf no puede usar el adaptador del VPS**: sus ops necesitan `env.DB` (D1) y `env.BUCKET` (R2). El sandbox tiene que vivir donde viven esos bindings. De ahí `quickjs-wasm` dentro del Worker.

**Por qué no `dynamic-workers` todavía**: el aislamiento de wasm con worker terminable ya cubre el riesgo real (código generado que cuelga o explota memoria). Dynamic Workers agrega aislamiento de V8 y límites por worker, a cambio de un piso de $5/mes, un límite de 4 en vuelo por request y una API beta. Se adopta cuando el tablero de uso (Fase 8) muestre necesidad real: >500 executes/día o incidentes de sandbox.

**La decisión se revisa con datos, no con opinión**: la tabla de auditoría de §9 del SPEC da executes/día, p95 y errores por código. Con esos números, migrar de adaptador es cambiar una línea de wiring.

### Escalabilidad — qué se rompe primero, en orden

1. **Concurrencia en el VPS**: cada execute es un Bun Worker con su QuickJS. ~50 concurrentes es cómodo; ~500 no. Se mitiga con un pool y una cola con presupuesto por token.
2. **Punto único de falla**: si el gateway vive en el VPS y el VPS cae, todos los productos caen para los agentes. Mitigación: el gateway es stateless, corre detrás de Nginx con blue/green, y cada producto conserva su endpoint directo (el agente puede apuntar ahí si el gateway no responde).
3. **Blast radius del sandbox**: mitigado por el worker terminable + límites duros. Es el riesgo que más importa y el que está mejor cubierto.
4. **Cloudflare**: no escala el sandbox, escala el borde. Si el día de mañana hay agentes en muchas regiones con latencia crítica, se mueve el gateway a CF y se paga el plan.

---

## D3 — `kit` deja de ser servidor stdio y pasa a catálogo del gateway

**Estado: aceptada** (2026-10-26). El razonamiento, porque pediste entenderlo.

### Qué es hoy

`kit/mcp/src/index.ts`: 4 tools (`get_standard`, `get_theme`, `list_packages`, `check_conformance`), transporte **stdio**, sin auth. Se usa clonando el repo y corriendo `bun`.

### Por qué se migra

1. **Es contenido, no un servicio.** Las 4 tools leen archivos estáticos del repo. No hay estado, no hay tenancy, no hay efectos. Un catálogo de contenido estático es exactamente lo que `search` resuelve mejor: el agente pide "el estándar de diseño de la org wefaber" y recibe eso; hoy paga los 4 esquemas en cada sesión para después leer uno.
2. **stdio no viaja.** Funciona en la máquina donde clonaste el repo. Hermes en el VPS lo ve; Claude Code en tu PC lo ve si lo instalaste; un agente remoto, o vos en otra máquina, no. A través del gateway queda disponible con un token, sin instalar nada.
3. **Duplica la definición de conformidad.** `check_conformance` vive en kit, pero WCM ya define una suite de conformidad compartida (Fase 3). Dos definiciones de "conformance" es exactamente el problema que el estándar viene a resolver. En WCM, la conformidad es un test del repo, no una tool.
4. **R1 — un registry por producto.** Los estándares pasan a ser ops versionadas: `kit.standards.get`, `kit.themes.get`, `kit.packages.list`. Cambiar un estándar pasa a ser un cambio de spec con semver, no un reemplazo silencioso de un archivo que nadie rastrea.
5. **Un token, no cuatro configuraciones.** Hoy, un agente que quiere estándares + grafo + checklists configura tres servidores con tres mecanismos. Después del gateway configura uno.

### Qué se pierde y cómo se compensa

Se pierde el camino de cero configuración para Claude Code, que es un beneficio real. Se compensa así: el CLI stdio **se genera del mismo registry** (`@wefaber/codemode-cli`, Fase 1.6). Claude Code sigue teniendo un servidor local — generado, no escrito a mano — y el registro es el mismo que usa el gateway. Un solo lugar donde agregar una operación.

Si el CLI generado resulta peor que el actual en la práctica, se vuelve atrás sin tocar el registry: es una decisión de transporte, no de modelo de datos.

---

## D4 — Clef en el gateway: ranker opcional sobre `search`, no router de tools

**Estado: propuesta** (2026-11-01). Sin evaluación propia todavía; los puntos marcados "por confirmar" vienen del informe de Ether y no se verificaron contra el código de WeGraph.

### Qué se propone en el diagrama

`AI Agent → request → Code Mode Gateway → Clef → Tool → {Design, Programming, Graph, Rules}`. El agente expone qué puede proporcionar; Clef decide qué tools hacen falta para ese tipo de request y, si lo considera útil, aprueba y devuelve las Tools necesarias.

### Qué hay hoy

- En este repo no hay nada sobre Clef: `docs/` y el árbol no lo mencionan, y no existe `apps/gateway`.
- Lo medido está en WeGraph (por confirmar: `wegraph/docs/EVALUATION.md:114-141`): gate de relevancia por nodo con `@cf/cloudflare/clef-flash` (9B), coherencia de diseño 56% → 89%, tokens de entrada 929 → 425, evitación de errores 33% → 100%. Cambiar el wording sí/no bajó el AUC de 0,71 a 0,54.
- Ahí Clef es un **gate de relevancia** (devuelve probabilidades, nunca texto) y no un router de tools. El candidato que no pasa no viaja en el contexto; no es un error.
- La escalada a `clef` (27B) está declarada pero no se ejecuta (`escalated_score` siempre es null). Modelos chicos de la familia (144M, 421M, 4B) se descartaron por degenerar el gate.
- LiquidAI: se evaluó según Faku, pero no hay registro citable. Sin números no entra en la decisión.
- Inferencia: no corre en el VPS (6 cores, sin GPU). En WeGraph corre por Workers AI dentro del Worker, o local por llama.cpp.

### Choque con el spec

- **R2** fija exactamente dos tools (`search`, `execute`). Un modelo que arma la lista de tools devueltas es publicar tools por la puerta de atrás.
- **§8** define el gateway como "sin lógica de dominio, una sola responsabilidad: enrutar", y el gateway es stateless. Un modelo en el camino crítico agrega una dependencia de IA, latencia y un modo de falla nuevo.
- El gate con rechazo ("aprueba si es útil") deja al agente trabado cuando Clef se equivoca; un falso negativo cuesta más que devolver una tool de más.

### Propuesta

1. **Clef no decide qué tools existen.** El agente sigue viendo `search` + `execute` (R2 intacto). Clef, si se usa, **ordena y recorta** lo que devuelve `search` sobre el catálogo.
2. **Es degradable.** Si Clef falla, `search` devuelve el orden determinístico del catálogo (prefijo `codemode.<producto>.*` y palabras clave). El gateway sigue stateless y funcional sin modelo.
3. **Salida cerrada.** La entrada es el request más los IDs de ops candidatas; la salida es una lista de IDs con score. Nunca texto libre. Una inyección en el request solo puede reordenar.
4. **Permisos antes del modelo.** Los scopes del token filtran los candidatos antes de que lleguen a Clef. El modelo nunca amplía permisos ni los decide.
5. **No hay rechazo duro.** Baja confianza → se devuelve el conjunto completo del producto, ordenado. Se prefiere recall sobre precision.
6. **Escalada por confianza** (27B) solo si Flash no alcanza en la evaluación, no por defecto.
7. **Log de decisiones**: request, candidatos, orden devuelto y si el agente terminó pidiendo más. Es el dataset para mejorar el ranking y se suma a la tabla de auditoría de §9.

### Criterio de aceptación

Clef entra al gateway solo si **supera al baseline determinístico en recall@k** sobre un set etiquetado propio (requests reales por tipo: Design, Programming, Graph, Rules). El umbral de k y de mejora se fija **antes** de correr la evaluación. Se comparan `clef-flash`, `clef` 27B y LiquidAI sobre el mismo set, con latencia p95 medida en el lugar donde correría.

### Preguntas abiertas

- **Dónde corre la inferencia para el gateway.** El gateway vive en el VPS (D2) y no hay GPU: implica llamar a Workers AI por API. El token de Cloudflare disponible en el VPS es solo de zona (D2); hace falta uno con permiso de Workers AI. Presupuesto de latencia por definir.
- **`Rules` no es una tool**: es contexto o política. Decidir si se sirve como op de catálogo o se inyecta aparte.
- **Estado por sesión**: grants con TTL para no renegociar en cada llamada, o stateless puro.
- **LiquidAI**: registrar la evaluación previa (o repetirla) antes de usarla como argumento.

### Qué se descarta

Clef como router que arma el listado de tools y como gate que aprueba o rechaza requests del agente.

### Fuente

Informe de Ether (sesión `codemode-clef`, 2026-11-01), contrastado contra `docs/` y `SPEC.md` de este repo.

---

## D5 — Gateway: reenvío por código, tokens propios e identidad firmada

**Estado: propuesta** (2026-11-01), implementada en `apps/gateway` (PLAN Fase 5, tareas 5.1 a 5.3). Se acepta con el merge del PR.

Lo que el plan no fijaba y hubo que decidir:

1. **`Bun.serve()` en vez de Elysia.** El gateway es un único `fetch(Request) → Response` sobre el handler web del paquete; no hay rutas con esquema ni GraphQL. Es el caso de "shell chico" de la regla de la casa.
2. **Cada llamada se reenvía como un `execute` del producto.** `await codemode.todo.items.create(x)` hace `POST <url>/codemode/execute` con `return await codemode.todo.items.create(x)`. Los productos no cambian y siguen validando entrada y scope por su cuenta (SPEC §6, R3). Costo: una corrida de producto por llamada. Alternativa descartada: un endpoint por operación, que agrega una cuarta superficie al contrato. Se revisa con el p95 de la tabla `runs`.
3. **Tokens propios del gateway** (`sha256`, scopes que cubren varios productos, importación de los `mck_…` existentes). Validar contra cada producto no sirve: el gateway necesita los scopes antes de armar `search` y el namespace de `execute` (R5).
4. **Identidad firmada** (`signIdentity` / `verifyIdentity` viven en `@wefaber/codemode-mcp`, no en el gateway, para que los productos la importen en vez de copiarla): `x-wcm-via`, `x-wcm-token-hash`, `x-wcm-scopes`, `x-wcm-agent`, `x-wcm-run-id`, `x-wcm-timestamp` y `x-wcm-signature` (HMAC-SHA256 sobre esos campos con `WCM_GATEWAY_SECRET`), con tolerancia de 60 s. El token del agente nunca llega al producto; el `run_id` es el mismo para todas las llamadas de una corrida, así que cada producto liga su auditoría a la del gateway.
5. **Presupuesto**: por token, corridas por minuto (en memoria), llamadas a productos por minuto y bytes de resultado por día (ambos en SQLite, tablas `call_usage` y `usage`). Cada llamada reenviada cuenta una; pasado el límite falla con `RATE_LIMITED` sin tocar al producto. Ventana fija de un minuto calendario (simple y atómica en una sentencia; permite una ráfaga de hasta 2× el límite en el borde entre dos minutos). Default `WCM_CALLS_PER_MINUTE=600`: una corrida admite 50 llamadas (R6) y 60 corridas por minuto podrían hacer 3000, así que 600 es un techo real sin molestar a un uso normal (~60 corridas de 10 llamadas). Se ajusta con la tabla `runs`.

La decisión se revisa con datos de la tabla `runs` (SPEC §9), igual que D2.

---

## D6 — Panel del gateway: app aparte detrás de Access, `/admin` sólo local

**Estado: propuesta** (2026-12-04), implementada en `apps/panel` y `apps/gateway/src/admin.ts`. Se acepta con el merge del PR.

Hace falta gestionar el gateway (catálogo, tokens, runs, presupuestos, salud) sin SSH ni CLI, porque el plan es que todos los productos pasen por él.

1. **El panel es una app propia** (`apps/panel`, `gateway.wefaber.net`, configurable con `PANEL_PUBLIC_URL`), no una ruta del gateway. El gateway sigue siendo un `Bun.serve()` sin UI (D5) y los agentes siguen viendo exactamente `search` y `execute` (R2): el panel no agrega tools ni aparece en el catálogo, y no ejecuta código (D2).
2. **Login humano con Cloudflare Access**, verificado otra vez en el origen (JWT RS256 contra los certs del team, `aud` e `iss`). Sin `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` el panel no arranca (salvo `PANEL_DEV_NO_ACCESS=1` en desarrollo). No hay usuarios ni sesiones propias que guardar.
3. **Un solo escritor.** El panel no abre `gateway.sqlite`: todo pasa por `/admin/*` del gateway, que llama a los mismos `catalog.publish`, `tokens.create` y `tokens.revoke` que el CLI. Una vía de mutación, las mismas validaciones (incluido el rechazo de una major distinta sin confirmación).
4. **`/admin/*` es JSON plano dentro del handler del gateway**, con el mismo `{ ok:false, error:{ code, message } }`. La regla de la casa pide GraphQL para APIs nuevas; acá no aplica porque D5 fijó el gateway como un solo handler `fetch` sin GraphQL, y `/admin` no es una API pública: la consume un único proceso del mismo host. La API pública del panel sí es GraphQL (Yoga + Pothos sobre Elysia), como el resto de las apps de la casa.
5. **`/admin` sólo responde en local**: socket TCP de loopback sin `x-forwarded-for`, `x-real-ip`, `forwarded` ni `cf-connecting-ip` (lo que nginx o Cloudflare agregan), o el socket unix `WCM_ADMIN_SOCKET`, que sirve sólo `/admin`. Desde afuera es un 404 indistinguible de una ruta inexistente. Además exige `Authorization: Bearer wcm_admin_…`.
6. **Token admin en la misma tabla `tokens`**, con el scope único `admin` y prefijo `wcm_admin_`. Así revocar y listar son lo mismo que para los agentes, pero: un token admin nunca autentica en `/mcp`, `/codemode/*` ni `/catalog`; un token de agente nunca abre `/admin`, tenga los scopes que tenga; y el scope `admin` no se le puede dar a un token de agente (ni importado). Se crea sólo desde el host (`token admin-create`) y el panel no lo lista ni lo revoca. Vive en `~/deploy/env/codemode-panel.env` y nunca llega al navegador.
7. **Unix sockets en producción.** El panel escucha `PANEL_LISTEN=unix:/run/wefaber/codemode-panel-<slot>.sock` y habla con el gateway por `WCM_ADMIN_URL=http://unix:…:/admin`. Sin puertos nuevos. `/run/wefaber` es 0770 `root:www-data` (0750 no deja crear el socket a `hermes`).
8. **Hashes cortos.** La API devuelve 12 caracteres del sha256 (lo que hace falta para revocar por prefijo) y nunca el hash completo ni el token, salvo el token nuevo una sola vez al crearlo.

Lo que queda fuera de v1: editar límites por token (hoy son globales por env), ejecutar código desde el panel y SSE (el panel consulta cada 15-30 s).

---

## D7 — WeGraph detrás del gateway y un solo estándar para todo producto

**Estado: propuesta** (2026-12-09), para el issue #18 de `wefaber/codemode`. El issue pide una «D6 nueva»: esa numeración ya está ocupada por el panel (arriba), así que esta decisión es **D7**. No implementa nada: fija el alcance, la lista de productos y el estándar exigible; la implementación va en cada repo dueño.

### Contexto y evidencia

Durante la caída del VPS del 2026-12-02 se levantó un gateway de contingencia en una PC y arrancó con `products: 0`: sin el `gateway.sqlite` del VPS no hay catálogo, y WeGraph no se pudo registrar en absoluto. Es la prueba operativa del problema que D1 quiso evitar: hoy WeGraph vive en su propio MCP (`wegraph.wefaber.net/mcp`), sin `spec.json` ni `POST /codemode/execute` publicados, así que cada agente acumula un endpoint y un token por producto.

Barrido de solo lectura de los repos hermanos en esta máquina (HEAD local, 2026-12-09):

| Repo local | `spec.json`/`client.d.ts` | `/codemode/execute` | `verify` |
|---|---|---|---|
| `herramientas/wegraph-work/ui` (copia local; el trabajo vive en `wefaber/wegraph`) | no | sí, a mano (`server/core/codemode.ts`) | sí, pero no chequea spec |
| `herramientas/kit` | no | no (stdio) | sí, sin chequeo de spec |
| `faku-org/mychecklist` | sí (`server/mcp/generated/`) | sí | sí, **sin** `wcm check` todavía |
| `WeFaber/eternum/eternum-board` | sí (`services/generated/`) | sí (`server/codemode.ts`) | sí, incluye `gen:check` |
| `herramientas/cdn-panel` | no | no (REST `/api/*`, tokens propios) | no |
| `herramientas/wepanel` | no | no (tiene `/mcp` propio de panel) | no |
| `faku-org/mindvault` | no | no (API Elysia de memorias) | no |
| `faku-org/jobit` | no | no (tiene workspace `mcp/`) | no (usa `check`) |
| `faku-org/learnit` | no | no (Astro + API con sesión de usuario) | no (usa `check`) |

Detalle que importa: la copia local de WeGraph ya trae un `codemode.ts` con implementación propia de la identidad firmada y un `codemodeSpec()` armado a mano. Es un puente útil, pero **copia** lo que D5 dejó en `@wefaber/codemode-mcp` para que nadie lo copie. El estándar de abajo lo reemplaza, no lo consagra.

### Decisión

1. **WeGraph pasa a ser un producto Code Mode más.** Los agentes lo alcanzan como `codemode.wegraph.*` a través de `mcp.wefaber.net` con el token del gateway (D1, D5). El trabajo de producto (registry, spec, execute publicado) se trackea en `wefaber/wegraph`; este repo solo pone el estándar y el catálogo.
2. **El `/mcp` standalone de WeGraph queda como alias de compatibilidad hasta que los clientes migren**, y recién ahí se depreca. Esto precisa lo que D1 dijo («wegraph conserva su `/mcp` para desarrollo y para quien quiera ir directo»): el uso directo sigue existiendo durante la transición, pero deja de ser el camino recomendado para agentes. Criterio de salida, verificable y no «cuando parezca»: el alias se anuncia deprecado cuando (a) `codemode.wegraph.*` responde en producción vía el gateway con un token de gateway, (b) ninguna config de agente conocida apunta a `wegraph.wefaber.net/mcp`, y (c) la auditoría del producto muestra 30 días sin tráfico directo. Cumplido, se comunica la baja con una ventana de aviso; no hay fecha fija inventada.

### El estándar que todo producto en catálogo debe cumplir

Verificado contra el código de este repo, no contra la intención:

1. **Registry en `@wefaber/codemode`** (`createRegistry`/`defineOp`, `packages/core/src/registry.ts`): nombre de producto en minúsculas, ops `<producto>.<recurso>.<verbo>`, scope `<producto>:(read|write|admin)` y versión semver. Es exactamente lo que `parseSpec` exige al publicar (`apps/gateway/src/catalog.ts`): rechaza ids fuera del producto, scopes inválidos, duplicados y majors no aceptadas.
2. **`POST /codemode/execute` vía `createWcmHandler` de `@wefaber/codemode-mcp`** (`packages/mcp/src/handler.ts`): una sola superficie `Request → Response` que sirve `/codemode/execute`, `/codemode/search` y `/mcp`. El gateway reenvía cada llamada como un `execute` compuesto (`return await codemode.<op>(input)`, D5), así que el producto no suma endpoints por operación.
3. **Identidad verificada con `verifyIdentity` de `@wefaber/codemode-mcp`** (`packages/mcp/src/identity.ts`): HMAC-SHA256 sobre los `x-wcm-*` con `WCM_GATEWAY_SECRET`, tolerancia de 60 s; firma inválida o ventana vencida → `null` → 401. El producto aplica además el scope de la op (el gateway no es el único gate, R3/D5) y guarda el `runId` en su auditoría. Nadie copia la implementación: se importa.
4. **`spec.json` + `client.d.ts` generados del registry**: `wcm gen --registry <módulo> --out <dir>` (`packages/core/src/bin.ts`, `gen.ts`). Commiteados en el repo.
5. **`bun run verify` en CI falla con la spec stale (R11)**: el script `verify` del producto incluye `wcm check --registry … --out …`, que sale con código 1 si lo generado difiere del registry. Sin esto, el punto 4 se pudre en silencio.
6. **Publicación en el catálogo**: `catalog publish <spec.json> --url <base>` (CLI del gateway), que valida la spec y guarda URL — la URL nunca sale del gateway (`/catalog` lista productos y conteos por token; `/ready` cuenta productos).

### Lista de productos: dentro o fuera, con motivo

| Producto | Decisión | Motivo / evidencia |
|---|---|---|
| **WeGraph** | **Dentro** — el motivo de esta ADR | Hoy: MCP propio sin spec en catálogo. Trabajo en `wefaber/wegraph`: migrar la copia local al estándar (registry + `verifyIdentity` importado + spec generado) y publicar. `/mcp` standalone = alias hasta cumplir el criterio de arriba. |
| **kit** | **Dentro** (ya decidido en D3) | Es contenido estático versionado, no un servicio con estado: `kit.standards.get`, `kit.themes.get`, `kit.packages.list` como ops. Hoy es stdio sin spec; el CLI generado de D3 cubre el uso local de cero configuración. |
| **mychecklist** | **Dentro**, falta publicar | El más cerca: spec + `client.d.ts` generados, `/codemode/execute` y ADR propia de gateway. Pendiente: `catalog publish` y sumar `wcm check` al `verify` (hoy su `verify` no lo incluye). |
| **eternum-board** | **Dentro**, falta publicar | Spec + cliente generados, `execute` propio y `verify` ya incluye `gen:check`. Pendiente: `catalog publish`. Es el molde de referencia junto a mychecklist. |
| **JobIt** | **Dentro** (objetivo), bloqueado en su repo | Producto principal y ya tiene servidor MCP (`mcp/`, `deploy/jobit-mcp.service`), pero sin registry ni spec: hay que migrar ese MCP al estándar antes de publicar. Sin destino en catálogo este ADR no lo inventa. |
| **cdn-panel** | **Fuera** por ahora | Superficie de gestión tailnet-only (loopback + Tailscale Funnel) con tokens `CDN_TOKEN` propios y ops privilegiadas (subir/borrar/reindexar): meterlas detrás del gateway amplía la superficie de credenciales de infra sin una lista de ops de agente definida. Reingreso: definir primero ops de lectura (`search`, `list`, `get`) y revisarlas; las de escritura quedan directas. |
| **WePanel** | **Fuera** por ahora | Panel de gestión tailnet con `/mcp` propio atado a su despliegue interno (directorio de agentes, notificaciones); no hay ops de producto publicables definidas. Publicarlo como está implicaría prometer una superficie que no existe como registry. Reingreso: ops definidas en un registry, igual que JobIt. |
| **MindVault** | **Fuera** por ahora | Vault personal: la API de memorias existe, pero son datos personales sensibles y no hay ops de agente definidas ni revisión de qué puede ver un token de gateway. Fuera hasta definir un conjunto de ops acotado (p. ej. búsqueda de solo lectura) con esa revisión hecha. |
| **LearnIt** | **Fuera** por ahora | Producto público con usuarios reales y sesión por cookie; no tiene ops para agentes y su modelo de identidad no mapea a scopes de gateway. Candidato natural a reingreso: lectura del catálogo público. Hasta que haya ops definidas, no entra. |

«Fuera» no es «nunca»: es «no en el catálogo hasta cumplir la condición de reingreso», y queda escrito acá para que el `/catalog` vacío de un producto no se lea como olvido.

### Nota operativa: el catálogo y los tokens no pueden vivir solo en el VPS

Hoy el gateway guarda catálogo, tokens y auditoría únicamente en `gateway.sqlite` (`/srv/codemode/data/gateway.sqlite` en el VPS, `WCM_GATEWAY_DB`). La contingencia del 2026-12-02 lo expuso: el reemplazo arrancó vacío y los tokens existentes dejaron de funcionar. Se decide como **follow-up obligatorio de esta ADR** (no opcional, y con nombre propio en el checklist de abajo):

- **Mecanismo recomendado — export del catálogo y de los tokens, reproducible.** Un comando `catalog export` en el gateway (`apps/gateway/src/cli.ts`) que emite un manifiesto JSON: por producto, `{spec, url}` tal cual entra a `catalog publish`; por token, `{label, hash, scopes, expiraEn, revocado}` — solo hashes, nunca el token en claro. La restauración es `catalog publish` por producto más un restore de tokens por hash (hoy `token import` lee el token en claro por stdin, así que hace falta la vía por hash: p. ej. `token restore` desde el manifiesto). Corre programado (timer/servicio en el deploy) y el manifiesto se guarda fuera del VPS. Ventaja sobre copiar el SQLite: es portable entre versiones y no acopla la recuperación al formato binario de la DB; el replay es exactamente el mismo camino que una publicación normal.
- **Red de seguridad — backup del SQLite fuera del VPS.** Copia periódica consistente (`VACUUM INTO` o `sqlite3 .backup`, nunca `cp` del archivo en caliente) hacia almacenamiento off-VPS, con retención. Cubre el caso «el export quedó atrás de la última publicación».
- **Lo que el export no cubre, y se acepta:** la auditoría (`runs`, `call_usage`, `usage`) se pierde en una contingencia. Es reconstruible a futuro y no bloquea que los agentes trabajen; queda explícito para que nadie lo descubra durante un incidente.

### Ingress: el token espejado tiene que declarar por dónde llega (issue #32)

Un token de agente vive en dos lugares: la tabla del producto y la tabla `tokens` del gateway. El gateway firma la identidad y el producto, además de buscar el hash, exige que el `ingress` del token coincida con el camino por el que llegó la llamada. Se fija la regla: **el ingress es el camino por el que el gateway llega al producto, es decir, la URL del catálogo** — URL pública `https://…` → `ingress=public`; host tailnet-only (`*.ts.net`, CGNAT) → `ingress=tailnet`. Un token creado con el ingress equivocado o un secreto que ya no corresponde a ningún token activo produce un 401 mudo del lado del producto, indistinguible de una clave mal copiada.

El alta es un solo comando del lado del gateway (`token provision`: upsert por hash con ingress/límites/scopes, secreto al archivo de entorno mode 600) y el par se verifica con `token check` / `GET /admin/tokens/check` (registrado vs esperado, con el motivo nombrado) antes de diagnosticar credenciales. La creación del token en la tabla del producto y su campo `ingress` quedan en el repo de cada producto: este estándar solo espeja por hash y verifica su mitad.

### Checklist de aceptación del #18 — qué cubre esta ADR y qué no

| Ítem del issue | Estado con esta ADR |
|---|---|
| ADR mergeada en `docs/DECISIONS.md` (alcance, lista, plan de deprecación del alias) | **Cubierto por esta decisión** al mergear (es la D7; la «D6» del issue ya era el panel). |
| WeGraph responde `codemode.wegraph.*` vía `mcp.wefaber.net` con token de gateway | **Bloqueado en `wefaber/wegraph`** (registry + spec + `verifyIdentity` importado + publish) y en la publicación en este repo (`catalog publish` + URL). Esta ADR fija el criterio, no lo implementa. |
| Cada producto de la tabla en catálogo (`/catalog` lo lista, `/ready` lo cuenta) o explícitamente fuera con motivo | **Cubierto en decisión** (tabla de arriba); el alta en `/catalog` de mychecklist y eternum-board es un `catalog publish` en este repo, y el de kit/JobIt depende de sus registries. |
| `bun run verify` falla en CI del producto con la spec stale (R11) | **Definido como estándar** (punto 5). Hoy lo cumplen eternum-board (`gen:check` dentro de `verify`) y parcialmente mychecklist (tiene `gen`, falta `wcm check` en su `verify`); el resto, follow-up en cada repo. |
| Tokens `mck_…` existentes importados con `token import` | **Ya soportado** por el gateway (`apps/gateway/src/cli.ts`, D5); falta ejecutarlo por producto/token cuando cada uno entre al catálogo, no trabajo nuevo de este repo. |
| Backup off-VPS o export replayable vía `catalog publish` (nota operativa) | **Decidido acá, no implementado.** Follow-up nombrado: comando `catalog export` + restore de tokens por hash en `apps/gateway`, timer de export/backup en el deploy y destino fuera del VPS. Es trabajo de este repo, posterior a esta ADR. |


