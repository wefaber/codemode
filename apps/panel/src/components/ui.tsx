import {
  AlertTriangle,
  CheckCircle2,
  CircleHelp,
  RotateCw,
  XCircle,
} from 'lucide-react'
import { useId, type ReactNode, type SelectHTMLAttributes } from 'react'
import { Button, EmptyState } from '@wefaber/ui'
import { ApiError } from '@/lib/api.ts'

export type Tone = 'ok' | 'warn' | 'bad' | 'unknown'

const TONE = {
  ok: {
    icon: CheckCircle2,
    cls: 'text-success bg-success/10 border-success/40',
  },
  warn: {
    icon: AlertTriangle,
    cls: 'text-warning bg-warning/10 border-warning/40',
  },
  bad: { icon: XCircle, cls: 'text-danger bg-danger/10 border-danger/40' },
  unknown: { icon: CircleHelp, cls: 'text-muted bg-text/8 border-border' },
} as const

/** Color never alone: icon + color + words (house › Principles 6). */
export function Status({
  tone,
  children,
  title,
}: {
  tone: Tone
  children: ReactNode
  title?: string
}) {
  const { icon: Icon, cls } = TONE[tone]
  return (
    <span
      title={title}
      className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-meta font-medium whitespace-nowrap ${cls}`}
    >
      <Icon size={13} aria-hidden />
      {children}
    </span>
  )
}

export function Mono({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <code className={`font-mono text-meta whitespace-nowrap ${className}`}>
      {children}
    </code>
  )
}

export function Stat({
  label,
  value,
  hint,
}: {
  label: string
  value: ReactNode
  hint?: ReactNode
}) {
  return (
    <div className="min-w-0 rounded-card bg-surface-2 p-3">
      <div className="text-meta text-muted">{label}</div>
      <div className="tabular mt-1 truncate font-display text-h2 font-semibold">
        {value}
      </div>
      {hint && (
        <div className="mt-0.5 truncate text-meta text-muted">{hint}</div>
      )}
    </div>
  )
}

/** Loading by context: static placeholder rows (nothing loops) plus words for screen readers. */
export function Loading({ rows = 3, label }: { rows?: number; label: string }) {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-2">
      <span className="text-body text-muted">Cargando {label}…</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-10 rounded-card bg-text/6" aria-hidden />
      ))}
    </div>
  )
}

/** "No se pudo X (motivo). Reintentar": the reason in the user's words, the action next to it. */
export function Failure({
  what,
  error,
  retry,
}: {
  what: string
  error: unknown
  retry: () => void
}) {
  const reason =
    error instanceof ApiError
      ? error.message
      : 'error inesperado; el detalle quedó en el log del servidor'
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-card border border-danger/50 bg-danger/8 p-3"
    >
      <XCircle size={16} className="shrink-0 text-danger" aria-hidden />
      <p className="min-w-0 flex-1 text-body-lg">
        No se pudo {what} ({reason.replace(/\.$/, '')}).
      </p>
      <Button onClick={retry}>
        <RotateCw size={14} aria-hidden />
        Reintentar
      </Button>
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <EmptyState>{children}</EmptyState>
}

/** A budget bar: accent while there is room, warning from 80 %, danger when spent; the number always says it too. */
export function Bar({ share, label }: { share: number; label: string }) {
  const tone =
    share >= 1 ? 'bg-danger' : share >= 0.8 ? 'bg-warning' : 'bg-accent'
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(Math.min(1, share) * 100)}
      className="h-2 w-full overflow-hidden rounded-full bg-text/8"
    >
      <div
        className={`h-full rounded-full ${tone}`}
        style={{
          width: `${Math.min(100, Math.max(share > 0 ? 2 : 0, share * 100))}%`,
        }}
      />
    </div>
  )
}

export function Select({
  label,
  children,
  className = '',
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  const id = useId()
  return (
    <div className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <label htmlFor={id} className="text-meta text-muted">
        {label}
      </label>
      <select
        id={id}
        className="h-9 w-full min-w-0 rounded-control border border-border bg-surface px-2 text-body-lg text-text"
        {...rest}
      >
        {children}
      </select>
    </div>
  )
}

export function Label({
  htmlFor,
  children,
}: {
  htmlFor: string
  children: ReactNode
}) {
  return (
    <label htmlFor={htmlFor} className="text-body font-medium">
      {children}
    </label>
  )
}

/** Live summary above a submit button: what is missing and what does not add up; each item focuses its field. */
export function Missing({ items }: { items: { id: string; text: string }[] }) {
  return (
    <div aria-live="polite" className="min-h-5">
      {items.length > 0 && (
        <ul className="flex flex-col gap-1 text-body text-warning">
          {items.map((it) => (
            <li key={it.id} className="flex items-start gap-1.5">
              <AlertTriangle
                size={14}
                className="mt-0.5 shrink-0"
                aria-hidden
              />
              <button
                type="button"
                className="text-left underline-offset-2 hover:underline"
                onClick={() => document.getElementById(it.id)?.focus()}
              >
                {it.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
