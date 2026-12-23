import { ChevronRight, Scissors } from 'lucide-react'
import { Mono, Status } from '@/components/ui.tsx'
import { bytes, count, ms } from '@/lib/format.ts'
import { dateTime, time } from '@/lib/clock.ts'
import { ICON } from '@/lib/icons.ts'
import type { Run } from '@/lib/api/runs.ts'

const opName = (run: Run) =>
  run.kind === 'search' ? 'search' : (run.ops[0] ?? 'execute')

const runTime = (run: Run, hours: number) =>
  hours > 24 ? dateTime(run.createdAt) : time(run.createdAt)

/** Resultado de un run: código de error o «Ok», más el aviso de truncado. */
function RunResult({ run }: { run: Run }) {
  return (
    <span className="flex flex-wrap gap-1">
      {run.errorCode ? (
        <Status tone="bad">
          <span className="font-mono">{run.errorCode}</span>
        </Status>
      ) : (
        <Status tone="ok">Ok</Status>
      )}
      {run.truncated && (
        <span
          className="inline-flex h-6 items-center gap-1 rounded-full bg-warning/10 px-2 text-meta text-warning"
          title="El resultado pasó el límite y se recortó"
        >
          <Scissors size={12} aria-hidden />
          Truncado
        </span>
      )}
    </span>
  )
}

function RunDetails({ run: r }: { run: Run }) {
  return (
    <div
      id={`run-detalle-${r.runId}`}
      className="mt-3 flex flex-col gap-2 border-t border-border pt-3"
    >
      <div className="flex flex-col text-meta">
        <span className="text-muted">Hora</span>
        <span className="tabular text-body" title={dateTime(r.createdAt)}>
          {dateTime(r.createdAt)}
        </span>
      </div>
      <div className="flex flex-col text-meta">
        <span className="text-muted">Token</span>
        <span className="text-body">
          {r.token.label ?? 'Desconocido'}{' '}
          <Mono className="text-muted">{r.token.hash}</Mono>
        </span>
      </div>
      <div className="flex flex-col text-meta">
        <span className="text-muted">Operaciones</span>
        {r.ops.length ? (
          <ul className="flex flex-col">
            {r.ops.map((opId, i) => (
              <li
                key={`${opId}-${i}`}
                className="font-mono text-body break-all"
              >
                {opId}
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-body text-muted">—</span>
        )}
      </div>
      <div className="flex flex-col text-meta">
        <span className="text-muted">Run</span>
        <span className="font-mono text-body break-all">{r.runId}</span>
      </div>
    </div>
  )
}

function MobileRunItem({
  run: r,
  hours,
  open,
  onToggle,
}: {
  run: Run
  hours: number
  open: boolean
  onToggle: () => void
}) {
  return (
    <li className="rounded-card bg-surface-2 p-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`run-detalle-${r.runId}`}
        onClick={onToggle}
        className="flex w-full min-w-0 items-start gap-3 text-left"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="tabular font-medium" title={dateTime(r.createdAt)}>
              {runTime(r, hours)}
            </span>
            <span className="min-w-0 font-mono text-meta break-all">
              {opName(r)}
            </span>
            <RunResult run={r} />
          </span>
          <span className="text-body">
            {r.products.length ? (
              r.products.join(', ')
            ) : (
              <span className="text-muted">—</span>
            )}
          </span>
          <span className="tabular text-meta text-muted">
            {count(r.ops.length)} ops · {ms(r.ms)} · {bytes(r.resultBytes)}
          </span>
        </span>
        <ChevronRight
          size={ICON}
          aria-hidden
          className={`mt-0.5 shrink-0 text-muted transition-transform duration-(--dur-fast) ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && <RunDetails run={r} />}
    </li>
  )
}

type RunsProps = {
  runs: Run[]
  hours: number
  openRun: string | null
  onToggleRun: (id: string | null) => void
}

function MobileRuns({ runs, hours, openRun, onToggleRun }: RunsProps) {
  return (
    <ul className="flex flex-col gap-2 sm:hidden">
      {runs.map((r) => {
        const open = openRun === r.runId
        return (
          <MobileRunItem
            key={r.runId}
            run={r}
            hours={hours}
            open={open}
            onToggle={() => onToggleRun(open ? null : r.runId)}
          />
        )
      })}
    </ul>
  )
}

function DesktopRunRow({ run: r, hours }: { run: Run; hours: number }) {
  return (
    <tr className="align-top">
      <td
        className="tabular py-2 pr-3 whitespace-nowrap"
        title={dateTime(r.createdAt)}
      >
        {runTime(r, hours)}
      </td>
      <td className="py-2 pr-3">
        {r.products.length ? (
          r.products.join(', ')
        ) : (
          <span className="text-muted">—</span>
        )}
      </td>
      <td className="py-2 pr-3">
        <div className="flex flex-col">
          <span className="max-w-40 truncate">
            {r.token.label ?? 'Desconocido'}
          </span>
          <Mono className="text-muted">{r.token.hash}</Mono>
        </div>
      </td>
      <td className="py-2 pr-3">
        <div className="flex flex-col gap-0.5">
          <Mono>{opName(r)}</Mono>
          {r.ops.length > 1 && (
            <span className="text-meta text-muted" title={r.ops.join('\n')}>
              y {r.ops.length - 1} llamada
              {r.ops.length > 2 ? 's' : ''} más
            </span>
          )}
        </div>
      </td>
      <td className="tabular py-2 pr-3 text-right whitespace-nowrap">
        {ms(r.ms)}
      </td>
      <td className="tabular py-2 pr-3 text-right whitespace-nowrap">
        {bytes(r.resultBytes)}
      </td>
      <td className="py-2">
        <RunResult run={r} />
      </td>
    </tr>
  )
}

function DesktopRuns({ runs, hours }: { runs: Run[]; hours: number }) {
  return (
    <div className="-mx-1 hidden overflow-x-auto px-1 sm:block">
      <table className="w-full min-w-[60rem] text-left text-body">
        <thead className="text-meta text-muted">
          <tr>
            <th className="py-1.5 pr-3 font-medium">Hora</th>
            <th className="py-1.5 pr-3 font-medium">Producto</th>
            <th className="py-1.5 pr-3 font-medium">Token</th>
            <th className="py-1.5 pr-3 font-medium">Operación</th>
            <th className="py-1.5 pr-3 text-right font-medium">Duración</th>
            <th className="py-1.5 pr-3 text-right font-medium">Bytes</th>
            <th className="py-1.5 font-medium">Resultado</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {runs.map((r) => (
            <DesktopRunRow key={r.runId} run={r} hours={hours} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function RunsTables({ runs, hours, openRun, onToggleRun }: RunsProps) {
  return (
    <>
      <MobileRuns
        runs={runs}
        hours={hours}
        openRun={openRun}
        onToggleRun={onToggleRun}
      />
      <DesktopRuns runs={runs} hours={hours} />
    </>
  )
}
