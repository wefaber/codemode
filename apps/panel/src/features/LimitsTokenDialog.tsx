import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Gauge } from 'lucide-react'
import { useId, useState } from 'react'
import { Button, Dialog } from '@wefaber/ui'
import { ConfirmWarning } from '@/components/ConfirmWarning.tsx'
import { Missing } from '@/components/form.tsx'
import { Mono } from '@/components/ui.tsx'
import { ApiError, gql } from '@/lib/api.ts'
import { bytesError, callsError } from '@/lib/tokenForm.ts'
import { ICON_SM } from '@/lib/icons.ts'
import { DANGER_ALERT } from '@/lib/styles.ts'
import type { Token } from '@/lib/api/tokens.ts'
import { LimitField } from './LimitField.tsx'
import type { TokenAction, TokenDialogProps } from './tokenDialogs.ts'

const limitsMutationOptions = ({
  qc,
  onDone,
  token,
  callsPerMinute,
  bytesPerDay,
}: {
  qc: ReturnType<typeof useQueryClient>
  onDone: (label: string) => void
  token: Token
  callsPerMinute: string
  bytesPerDay: string
}) => ({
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
  onSuccess: ({
    setTokenLimits: r,
  }: {
    setTokenLimits: {
      hash: string
      label: string
      callsPerMinute: number | null
      bytesPerDay: number | null
      ingress: string | null
    }
  }) => {
    void qc.invalidateQueries({ queryKey: ['tokens'] })
    void qc.invalidateQueries({ queryKey: ['budgets'] })
    onDone(r.label)
  },
})

const limitsDerived = (callsPerMinute: string, bytesPerDay: string) => {
  const callsN = Number(callsPerMinute)
  const bytesN = Number(bytesPerDay)
  return {
    callsError: callsError(callsPerMinute, 'volver al límite global'),
    bytesError: bytesError(bytesPerDay, 'volver al límite global'),
    describeCalls: callsPerMinute.trim()
      ? `${callsN} calls/min`
      : 'el límite global de calls/min',
    describeBytes: bytesPerDay.trim()
      ? `${bytesN} bytes/día`
      : 'el límite global de bytes/día',
  }
}

function useLimitsForm(token: Token, onDone: (label: string) => void) {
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
  const setLimits = useMutation(
    limitsMutationOptions({
      qc,
      onDone,
      token,
      callsPerMinute,
      bytesPerDay,
    }),
  )
  const derived = limitsDerived(callsPerMinute, bytesPerDay)
  const missing = [
    ...(derived.callsError && tried
      ? [{ id: callsId, text: derived.callsError }]
      : []),
    ...(derived.bytesError && tried
      ? [{ id: bytesId, text: derived.bytesError }]
      : []),
    ...(!confirm && tried
      ? [{ id: confirmId, text: 'Falta confirmar el cambio de límites' }]
      : []),
  ]
  const submit = () => {
    setTried(true)
    if (derived.callsError) return document.getElementById(callsId)?.focus()
    if (derived.bytesError) return document.getElementById(bytesId)?.focus()
    if (!confirm) return document.getElementById(confirmId)?.focus()
    setLimits.mutate()
  }
  return {
    callsId,
    bytesId,
    confirmId,
    callsPerMinute,
    setCallsPerMinute,
    bytesPerDay,
    setBytesPerDay,
    confirm,
    setConfirm,
    tried,
    derived,
    missing,
    setLimits,
    submit,
  }
}

/**
 * Per-token caps (#30), with the publish-major confirmation pattern: a summary box plus an explicit
 * checkbox before the mutation goes through. Empty field = clear back to the gateway's global limit.
 * Mounted only while the dialog is open, so every opening starts from the token's current values.
 */
function LimitsBody({ token, onClose, onDone }: TokenAction) {
  const form = useLimitsForm(token, onDone)
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        form.submit()
      }}
    >
      <div className="flex flex-wrap gap-4">
        <LimitField
          id={form.callsId}
          label="Llamadas/min propio"
          className="max-w-40"
          value={form.callsPerMinute}
          invalid={Boolean(form.derived.callsError && form.tried)}
          onChange={form.setCallsPerMinute}
        />
        <LimitField
          id={form.bytesId}
          label="Bytes/día propio"
          className="max-w-48"
          value={form.bytesPerDay}
          invalid={Boolean(form.derived.bytesError && form.tried)}
          onChange={form.setBytesPerDay}
        />
      </div>
      <ConfirmWarning
        id={form.confirmId}
        checked={form.confirm}
        onChange={form.setConfirm}
        label="Confirmo el cambio de límites"
      >
        <Mono>{token.hash}</Mono> pasa a {form.derived.describeCalls} y{' '}
        {form.derived.describeBytes}. Aplica en el próximo pedido, no toca a
        otros tokens y queda auditado en Runs. Vacío vuelve al límite global del
        gateway.
      </ConfirmWarning>
      {form.setLimits.isError && (
        <p role="alert" className={DANGER_ALERT}>
          No se pudieron cambiar (
          {form.setLimits.error instanceof ApiError
            ? form.setLimits.error.message
            : 'error inesperado'}
          ).
        </p>
      )}
      <Missing items={form.missing} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancelar</Button>
        <Button type="submit" variant="primary">
          <Gauge size={ICON_SM} aria-hidden />
          {form.setLimits.isPending ? 'Guardando…' : 'Guardar límites'}
        </Button>
      </div>
    </form>
  )
}

export function LimitsDialog({ token, onClose, onDone }: TokenDialogProps) {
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
