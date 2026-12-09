import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Check, Copy, Gauge, KeyRound, Plus } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { Button, Chip, Dialog, Field, Tile } from '@wefaber/ui'
import {
  Empty,
  Failure,
  Label,
  Loading,
  Missing,
  Mono,
  Status,
} from '@/components/ui.tsx'
import { ApiError, gql } from '@/lib/api.ts'
import { bytes, dateTime, relative } from '@/lib/format.ts'
import { useNow } from '@/lib/useNow.ts'
import {
  PRODUCTS_QUERY,
  TOKENS_QUERY,
  type Product,
  type Token,
} from './queries.ts'

export function TokensSection() {
  const now = useNow()
  const [creating, setCreating] = useState(false)
  const [revoking, setRevoking] = useState<Token | null>(null)
  const [limiting, setLimiting] = useState<Token | null>(null)
  const [showRevoked, setShowRevoked] = useState(false)
  const [notice, setNotice] = useState('')
  const q = useQuery({
    queryKey: ['tokens'],
    queryFn: () => gql<{ tokens: Token[] }>(TOKENS_QUERY),
  })
  const all = q.data?.tokens ?? []
  const shown = all.filter((t) => showRevoked || !t.revoked)
  const revokedCount = all.filter((t) => t.revoked).length

  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(''), 6_000)
    return () => clearTimeout(id)
  }, [notice])

  return (
    <>
      <Tile
        title="Tokens de agentes"
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus size={14} aria-hidden />
            Crear token
          </Button>
        }
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Chip
            selected={showRevoked}
            onClick={() => setShowRevoked((v) => !v)}
            disabled={revokedCount === 0}
          >
            Mostrar revocados ({revokedCount})
          </Chip>
          <span className="text-meta text-muted">{shown.length} tokens</span>
          <span aria-live="polite" className="text-body text-success">
            {notice}
          </span>
        </div>
        {q.isPending ? (
          <Loading label="los tokens" />
        ) : q.isError ? (
          <Failure
            what="cargar los tokens"
            error={q.error}
            retry={() => void q.refetch()}
          />
        ) : shown.length === 0 ? (
          <Empty>
            {all.length === 0
              ? 'Todavía no hay tokens de agentes. Tocá Crear token, elegí sus scopes y copialo en la configuración del agente.'
              : 'No hay tokens activos. Mostrá los revocados o creá uno nuevo.'}
          </Empty>
        ) : (
          <ul className="flex flex-col gap-2">
            {shown.map((t) => {
              const state = t.revoked
                ? { tone: 'bad' as const, text: 'Revocado' }
                : t.expired
                  ? { tone: 'warn' as const, text: 'Vencido' }
                  : { tone: 'ok' as const, text: 'Activo' }
              return (
                <li
                  key={t.hash}
                  className={`grid grid-cols-1 items-center gap-x-4 gap-y-2 rounded-card bg-surface-2 p-3 md:grid-cols-[minmax(10rem,1.2fr)_minmax(0,2fr)_9rem_9rem_auto] ${t.revoked ? 'opacity-70' : ''}`}
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-body-lg font-semibold">
                      {t.label}
                    </span>
                    <Mono className="text-muted">{t.hash}</Mono>
                    <span className="text-meta text-muted">
                      {t.callsPerMinute !== null
                        ? `${t.callsPerMinute} calls/min`
                        : 'calls/min global'}
                      {' · '}
                      {t.bytesPerDay !== null
                        ? `${bytes(t.bytesPerDay)}/día`
                        : 'bytes/día global'}
                      {t.ingress ? ` · ingress ${t.ingress}` : ''}
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-wrap gap-1">
                    {t.scopes.map((s) => (
                      <Mono
                        key={s}
                        className="rounded-control bg-text/8 px-1.5 py-0.5"
                      >
                        {s}
                      </Mono>
                    ))}
                  </div>
                  <div className="flex flex-col text-meta">
                    <span className="text-muted">Vence</span>
                    <span
                      className="tabular"
                      title={t.expiresAt ? dateTime(t.expiresAt) : undefined}
                    >
                      {t.expiresAt ? relative(t.expiresAt, now) : 'No vence'}
                    </span>
                  </div>
                  <div className="flex flex-col text-meta">
                    <span className="text-muted">Último uso</span>
                    <span
                      className="tabular"
                      title={t.lastUsedAt ? dateTime(t.lastUsedAt) : undefined}
                    >
                      {t.lastUsedAt ? relative(t.lastUsedAt, now) : 'Nunca'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 md:justify-end">
                    <Status tone={state.tone}>{state.text}</Status>
                    {!t.revoked && (
                      <>
                        <Button onClick={() => setLimiting(t)}>
                          <Gauge size={14} aria-hidden />
                          Límites
                        </Button>
                        <Button variant="danger" onClick={() => setRevoking(t)}>
                          Revocar
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <p className="mt-3 text-meta text-muted">
          El gateway guarda sólo el sha256 de cada token; acá se ven los
          primeros 12 caracteres. Los tokens admin del panel se manejan desde el
          servidor y no aparecen en esta lista.
        </p>
      </Tile>
      <CreateDialog open={creating} onClose={() => setCreating(false)} />
      <LimitsDialog
        token={limiting}
        onClose={() => setLimiting(null)}
        onDone={(label) => {
          setLimiting(null)
          setNotice(`Límites actualizados: ${label}.`)
        }}
      />
      <RevokeDialog
        token={revoking}
        onClose={() => setRevoking(null)}
        onDone={(label) => {
          setRevoking(null)
          setNotice(`Revocado: ${label}.`)
        }}
      />
    </>
  )
}

const LEVELS = ['read', 'write', 'admin'] as const

function CreateDialog({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Token de agente"
      closeLabel="Cerrar"
    >
      <CreateBody onClose={onClose} />
    </Dialog>
  )
}

/** Mounted only while the dialog is open, so every opening starts clean. */
function CreateBody({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const labelId = useId()
  const scopesId = useId()
  const daysId = useId()
  const callsId = useId()
  const bytesId = useId()
  const products = useQuery({
    queryKey: ['products'],
    queryFn: () => gql<{ products: Product[] }>(PRODUCTS_QUERY),
  })
  const [label, setLabel] = useState('')
  const [levels, setLevels] = useState<
    Record<string, (typeof LEVELS)[number] | undefined>
  >({})
  const [days, setDays] = useState('90')
  const [callsPerMinute, setCallsPerMinute] = useState('')
  const [bytesPerDay, setBytesPerDay] = useState('')
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [tried, setTried] = useState(false)
  const [copied, setCopied] = useState(false)

  const create = useMutation({
    mutationFn: () =>
      gql<{ createToken: { token: string; hash: string } }>(
        'mutation($l: String!, $s: [String!]!, $d: Int, $c: Int, $b: Float) { createToken(label: $l, scopes: $s, days: $d, callsPerMinute: $c, bytesPerDay: $b) { token hash } }',
        {
          l: label.trim(),
          s: Object.entries(levels).flatMap(([p, lv]) =>
            lv ? [`${p}:${lv}`] : [],
          ),
          d: days.trim() ? Number(days) : null,
          c: callsPerMinute.trim() ? Number(callsPerMinute) : null,
          b: bytesPerDay.trim() ? Number(bytesPerDay) : null,
        },
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['tokens'] }),
  })

  const scopes = Object.values(levels).filter(Boolean).length
  const daysN = Number(days)
  const callsN = Number(callsPerMinute)
  const bytesN = Number(bytesPerDay)
  const errors = {
    [labelId]: !label.trim()
      ? 'Falta el nombre del agente'
      : label.length > 80
        ? 'El nombre no puede pasar de 80 caracteres'
        : null,
    [scopesId]: scopes === 0 ? 'Elegí al menos un scope' : null,
    [daysId]:
      days.trim() && (!Number.isInteger(daysN) || daysN < 1 || daysN > 3650)
        ? 'La duración va de 1 a 3650 días, o vacía para que no venza'
        : null,
    [callsId]:
      callsPerMinute.trim() &&
      (!Number.isInteger(callsN) || callsN < 1 || callsN > 1_000_000)
        ? 'Las llamadas por minuto van de 1 a 1000000, o vacío para el límite global'
        : null,
    [bytesId]:
      bytesPerDay.trim() &&
      (!Number.isInteger(bytesN) || bytesN < 1 || bytesN > 1_099_511_627_776)
        ? 'Los bytes por día van de 1 a 1099511627776, o vacío para el límite global'
        : null,
  }
  const missing = Object.entries(errors).flatMap(([id, text]) =>
    text && (tried || touched[id]) ? [{ id, text }] : [],
  )

  const submit = () => {
    setTried(true)
    const first = Object.entries(errors).find(([, text]) => text)
    if (first) return document.getElementById(first[0])?.focus()
    create.mutate()
  }

  const made = create.data?.createToken
  const copy = async () => {
    if (!made) return
    await navigator.clipboard.writeText(made.token)
    setCopied(true)
  }

  return made ? (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-2 rounded-card border border-warning/60 bg-warning/8 p-3 text-body-lg">
        <AlertTriangle
          size={16}
          className="mt-0.5 shrink-0 text-warning"
          aria-hidden
        />
        <p>
          Este token no se vuelve a mostrar. Copialo ahora y guardalo en el
          agente; el gateway sólo guarda su hash.
        </p>
      </div>
      <div className="flex min-w-0 items-center gap-2 rounded-card bg-surface-2 p-2 pl-3">
        <KeyRound size={16} className="shrink-0 text-muted" aria-hidden />
        <input
          readOnly
          aria-label="Token nuevo"
          value={made.token}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 bg-transparent font-mono text-meta outline-none"
        />
        <Button onClick={() => void copy()}>
          {copied ? (
            <Check size={14} aria-hidden />
          ) : (
            <Copy size={14} aria-hidden />
          )}
          {copied ? 'Copiado' : 'Copiar'}
        </Button>
      </div>
      <p className="text-meta text-muted">
        Hash <Mono>{made.hash}</Mono>: con ese prefijo se revoca.
      </p>
      <div className="flex justify-end">
        <Button variant="primary" onClick={onClose}>
          Listo
        </Button>
      </div>
    </div>
  ) : (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={labelId}>Nombre</Label>
        <Field
          id={labelId}
          className="max-w-md"
          placeholder="hermes, claude-code de Faku…"
          value={label}
          invalid={Boolean(errors[labelId] && (tried || touched[labelId]))}
          onChange={(e) => setLabel(e.target.value)}
          onBlur={() => setTouched((t) => ({ ...t, [labelId]: true }))}
        />
        <span className="text-meta text-muted">
          Aparece en los runs y en la identidad que reciben los productos.
        </span>
      </div>
      <fieldset
        className="flex flex-col gap-2"
        aria-describedby={`${scopesId}-help`}
      >
        <legend className="mb-1 text-body font-medium">Scopes</legend>
        <span id={`${scopesId}-help`} className="text-meta text-muted">
          Por producto: read lee, write también modifica, admin incluye todo.
          Sin elegir, el agente no ve ese producto.
        </span>
        {products.isPending ? (
          <Loading label="los productos" rows={2} />
        ) : products.isError ? (
          <Failure
            what="cargar los productos"
            error={products.error}
            retry={() => void products.refetch()}
          />
        ) : products.data.products.length === 0 ? (
          <Empty>
            No hay productos en el catálogo: publicá uno antes de crear tokens.
          </Empty>
        ) : (
          <div id={scopesId} tabIndex={-1} className="flex flex-col gap-2">
            {products.data.products.map((p) => (
              <div
                key={p.product}
                className="flex flex-wrap items-center gap-2"
              >
                <span className="w-28 shrink-0 truncate text-body-lg">
                  {p.product}
                </span>
                <div
                  role="group"
                  aria-label={`Scope de ${p.product}`}
                  className="flex flex-wrap gap-1"
                >
                  {LEVELS.map((lv) => (
                    <Chip
                      key={lv}
                      selected={levels[p.product] === lv}
                      onClick={() => {
                        setTouched((t) => ({ ...t, [scopesId]: true }))
                        setLevels((all) => ({
                          ...all,
                          [p.product]: all[p.product] === lv ? undefined : lv,
                        }))
                      }}
                    >
                      {lv}
                    </Chip>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={daysId}>Vence en (días)</Label>
        <Field
          id={daysId}
          className="max-w-32"
          inputMode="numeric"
          value={days}
          invalid={Boolean(errors[daysId] && (tried || touched[daysId]))}
          onChange={(e) => setDays(e.target.value)}
          onBlur={() => setTouched((t) => ({ ...t, [daysId]: true }))}
        />
        <span className="text-meta text-muted">
          Vacío: no vence. Un vencimiento acota el daño si el token se filtra.
        </span>
      </div>
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={callsId}>Llamadas/min propio</Label>
          <Field
            id={callsId}
            className="max-w-40"
            inputMode="numeric"
            placeholder="Global"
            value={callsPerMinute}
            invalid={Boolean(errors[callsId] && (tried || touched[callsId]))}
            onChange={(e) => setCallsPerMinute(e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, [callsId]: true }))}
          />
          <span className="text-meta text-muted">
            Vacío: usa el límite global del gateway.
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={bytesId}>Bytes/día propio</Label>
          <Field
            id={bytesId}
            className="max-w-48"
            inputMode="numeric"
            placeholder="Global"
            value={bytesPerDay}
            invalid={Boolean(errors[bytesId] && (tried || touched[bytesId]))}
            onChange={(e) => setBytesPerDay(e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, [bytesId]: true }))}
          />
          <span className="text-meta text-muted">
            Vacío: usa el límite global del gateway.
          </span>
        </div>
      </div>
      {create.isError && (
        <p
          role="alert"
          className="rounded-card border border-danger/50 bg-danger/8 p-3 text-body"
        >
          No se pudo crear (
          {create.error instanceof ApiError
            ? create.error.message
            : 'error inesperado'}
          ).
        </p>
      )}
      <Missing items={missing} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancelar</Button>
        <Button type="submit" variant="primary">
          <Plus size={14} aria-hidden />
          {create.isPending ? 'Creando…' : 'Crear token'}
        </Button>
      </div>
    </form>
  )
}

function RevokeDialog({
  token,
  onClose,
  onDone,
}: {
  token: Token | null
  onClose: () => void
  onDone: (label: string) => void
}) {
  return (
    <Dialog
      open={token !== null}
      onClose={onClose}
      title={`Revocar ${token?.label ?? ''}`}
      closeLabel="Cerrar"
    >
      {token && <RevokeBody token={token} onClose={onClose} onDone={onDone} />}
    </Dialog>
  )
}

function RevokeBody({
  token,
  onClose,
  onDone,
}: {
  token: Token
  onClose: () => void
  onDone: (label: string) => void
}) {
  const qc = useQueryClient()
  const revoke = useMutation({
    mutationFn: (prefix: string) =>
      gql<{ revokeToken: { hash: string; label: string } }>(
        'mutation($p: String!) { revokeToken(prefix: $p) { hash label } }',
        { p: prefix },
      ),
    onSuccess: ({ revokeToken: r }) => {
      void qc.invalidateQueries({ queryKey: ['tokens'] })
      void qc.invalidateQueries({ queryKey: ['budgets'] })
      onDone(r.label)
    },
  })
  return (
    <>
      <p className="text-body-lg">
        El agente que use <Mono>{token.hash}</Mono> deja de entrar al gateway en
        el próximo pedido. No se puede deshacer: para volver a darle acceso hay
        que crear un token nuevo.
      </p>
      {revoke.isError && (
        <p
          role="alert"
          className="rounded-card border border-danger/50 bg-danger/8 p-3 text-body"
        >
          No se pudo revocar (
          {revoke.error instanceof ApiError
            ? revoke.error.message
            : 'error inesperado'}
          ).
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancelar</Button>
        <Button variant="danger" onClick={() => revoke.mutate(token.hash)}>
          {revoke.isPending ? 'Revocando…' : 'Revocar'}
        </Button>
      </div>
    </>
  )
}

function LimitsDialog({
  token,
  onClose,
  onDone,
}: {
  token: Token | null
  onClose: () => void
  onDone: (label: string) => void
}) {
  return (
    <Dialog
      open={token !== null}
      onClose={onClose}
      title={`Límites de ${token?.label ?? ''}`}
      closeLabel="Cerrar"
    >
      {token && <LimitsBody token={token} onClose={onClose} onDone={onDone} />}
    </Dialog>
  )
}

/**
 * Per-token caps (#30), with the publish-major confirmation pattern: a summary box plus an explicit
 * checkbox before the mutation goes through. Empty field = clear back to the gateway's global limit.
 * Mounted only while the dialog is open, so every opening starts from the token's current values.
 */
function LimitsBody({
  token,
  onClose,
  onDone,
}: {
  token: Token
  onClose: () => void
  onDone: (label: string) => void
}) {
  const qc = useQueryClient()
  const callsId = useId()
  const bytesId = useId()
  const confirmId = useId()
  const [callsPerMinute, setCallsPerMinute] = useState(
    token.callsPerMinute === null ? '' : String(token.callsPerMinute),
  )
  const [bytesPerDay, setBytesPerDay] = useState(
    token.bytesPerDay === null ? '' : String(token.bytesPerDay),
  )
  const [confirm, setConfirm] = useState(false)
  const [tried, setTried] = useState(false)

  const setLimits = useMutation({
    mutationFn: () =>
      gql<{
        setTokenLimits: {
          hash: string
          label: string
          callsPerMinute: number | null
          bytesPerDay: number | null
          ingress: string | null
        }
      }>(
        'mutation($p: String!, $c: Int, $b: Float) { setTokenLimits(prefix: $p, callsPerMinute: $c, bytesPerDay: $b) { hash label callsPerMinute bytesPerDay ingress } }',
        {
          p: token.hash,
          c: callsPerMinute.trim() ? Number(callsPerMinute) : null,
          b: bytesPerDay.trim() ? Number(bytesPerDay) : null,
        },
      ),
    onSuccess: ({ setTokenLimits: r }) => {
      void qc.invalidateQueries({ queryKey: ['tokens'] })
      void qc.invalidateQueries({ queryKey: ['budgets'] })
      onDone(r.label)
    },
  })

  const callsN = Number(callsPerMinute)
  const bytesN = Number(bytesPerDay)
  const callsError =
    callsPerMinute.trim() &&
    (!Number.isInteger(callsN) || callsN < 1 || callsN > 1_000_000)
      ? 'Las llamadas por minuto van de 1 a 1000000, o vacío para volver al límite global'
      : null
  const bytesError =
    bytesPerDay.trim() &&
    (!Number.isInteger(bytesN) || bytesN < 1 || bytesN > 1_099_511_627_776)
      ? 'Los bytes por día van de 1 a 1099511627776, o vacío para volver al límite global'
      : null
  const describeCalls = callsPerMinute.trim()
    ? `${callsN} calls/min`
    : 'el límite global de calls/min'
  const describeBytes = bytesPerDay.trim()
    ? `${bytesN} bytes/día`
    : 'el límite global de bytes/día'

  const submit = () => {
    setTried(true)
    if (callsError) return document.getElementById(callsId)?.focus()
    if (bytesError) return document.getElementById(bytesId)?.focus()
    if (!confirm) return document.getElementById(confirmId)?.focus()
    setLimits.mutate()
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={callsId}>Llamadas/min propio</Label>
          <Field
            id={callsId}
            className="max-w-40"
            inputMode="numeric"
            placeholder="Global"
            value={callsPerMinute}
            invalid={Boolean(callsError && tried)}
            onChange={(e) => setCallsPerMinute(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={bytesId}>Bytes/día propio</Label>
          <Field
            id={bytesId}
            className="max-w-48"
            inputMode="numeric"
            placeholder="Global"
            value={bytesPerDay}
            invalid={Boolean(bytesError && tried)}
            onChange={(e) => setBytesPerDay(e.target.value)}
          />
        </div>
      </div>
      <div className="flex flex-col gap-2 rounded-card border border-warning/60 bg-warning/8 p-3">
        <p className="flex items-start gap-2 text-body-lg">
          <AlertTriangle
            size={16}
            className="mt-0.5 shrink-0 text-warning"
            aria-hidden
          />
          <span>
            <Mono>{token.hash}</Mono> pasa a {describeCalls} y {describeBytes}.
            Aplica en el próximo pedido, no toca a otros tokens y queda auditado
            en Runs. Vacío vuelve al límite global del gateway.
          </span>
        </p>
        <label
          htmlFor={confirmId}
          className="flex items-center gap-2 text-body"
        >
          <input
            id={confirmId}
            type="checkbox"
            checked={confirm}
            onChange={(e) => setConfirm(e.target.checked)}
          />
          Confirmo el cambio de límites
        </label>
      </div>
      {setLimits.isError && (
        <p
          role="alert"
          className="rounded-card border border-danger/50 bg-danger/8 p-3 text-body"
        >
          No se pudieron cambiar (
          {setLimits.error instanceof ApiError
            ? setLimits.error.message
            : 'error inesperado'}
          ).
        </p>
      )}
      <Missing
        items={[
          ...(callsError && tried ? [{ id: callsId, text: callsError }] : []),
          ...(bytesError && tried ? [{ id: bytesId, text: bytesError }] : []),
          ...(!confirm && tried
            ? [{ id: confirmId, text: 'Falta confirmar el cambio de límites' }]
            : []),
        ]}
      />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancelar</Button>
        <Button type="submit" variant="primary">
          <Gauge size={14} aria-hidden />
          {setLimits.isPending ? 'Guardando…' : 'Guardar límites'}
        </Button>
      </div>
    </form>
  )
}
