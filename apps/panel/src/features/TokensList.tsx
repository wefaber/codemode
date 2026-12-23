import { Gauge } from 'lucide-react'
import { Button, Chip } from '@wefaber/ui'
import { Empty, Failure, Loading, Mono, Status } from '@/components/ui.tsx'
import { bytes, relative } from '@/lib/format.ts'
import { dateTime } from '@/lib/clock.ts'
import { ICON_SM } from '@/lib/icons.ts'
import type { Token } from '@/lib/api/tokens.ts'

const tokenState = (
  t: Token,
): { tone: 'ok' | 'warn' | 'bad'; text: string } => {
  if (t.revoked) return { tone: 'bad', text: 'Revocado' }
  if (t.expired) return { tone: 'warn', text: 'Vencido' }
  return { tone: 'ok', text: 'Activo' }
}

function TokenRow({
  token: t,
  now,
  onLimit,
  onRevoke,
}: {
  token: Token
  now: number
  onLimit: (token: Token) => void
  onRevoke: (token: Token) => void
}) {
  const state = tokenState(t)
  return (
    <li
      className={`grid grid-cols-1 items-center gap-x-4 gap-y-2 rounded-card bg-surface-2 p-3 md:grid-cols-[minmax(10rem,1.2fr)_minmax(0,2fr)_9rem_9rem_auto] ${t.revoked ? 'opacity-70' : ''}`}
    >
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-body-lg font-semibold">{t.label}</span>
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
          <Mono key={s} className="rounded-control bg-text/8 px-1.5 py-0.5">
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
            <Button onClick={() => onLimit(t)}>
              <Gauge size={ICON_SM} aria-hidden />
              Límites
            </Button>
            <Button variant="danger" onClick={() => onRevoke(t)}>
              Revocar
            </Button>
          </>
        )}
      </div>
    </li>
  )
}

function TokensList({
  tokens,
  now,
  onLimit,
  onRevoke,
}: {
  tokens: Token[]
  now: number
  onLimit: (token: Token) => void
  onRevoke: (token: Token) => void
}) {
  return (
    <ul className="flex flex-col gap-2">
      {tokens.map((t) => (
        <TokenRow
          key={t.hash}
          token={t}
          now={now}
          onLimit={onLimit}
          onRevoke={onRevoke}
        />
      ))}
    </ul>
  )
}

export function TokensBody({
  pending,
  isError,
  error,
  onRetry,
  allCount,
  shown,
  now,
  onLimit,
  onRevoke,
}: {
  pending: boolean
  isError: boolean
  error: unknown
  onRetry: () => void
  allCount: number
  shown: Token[]
  now: number
  onLimit: (token: Token) => void
  onRevoke: (token: Token) => void
}) {
  if (pending) return <Loading label="los tokens" />
  if (isError)
    return <Failure what="cargar los tokens" error={error} retry={onRetry} />
  if (shown.length === 0)
    return (
      <Empty>
        {allCount === 0
          ? 'Todavía no hay tokens de agentes. Tocá Crear token, elegí sus scopes y copialo en la configuración del agente.'
          : 'No hay tokens activos. Mostrá los revocados o creá uno nuevo.'}
      </Empty>
    )
  return (
    <TokensList
      tokens={shown}
      now={now}
      onLimit={onLimit}
      onRevoke={onRevoke}
    />
  )
}

export function TokensHeader({
  showRevoked,
  revokedCount,
  shownCount,
  notice,
  onToggleRevoked,
}: {
  showRevoked: boolean
  revokedCount: number
  shownCount: number
  notice: string
  onToggleRevoked: () => void
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Chip
        selected={showRevoked}
        onClick={onToggleRevoked}
        disabled={revokedCount === 0}
      >
        Mostrar revocados ({revokedCount})
      </Chip>
      <span className="text-meta text-muted">{shownCount} tokens</span>
      <span aria-live="polite" className="text-body text-success">
        {notice}
      </span>
    </div>
  )
}
