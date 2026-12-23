import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button, Dialog } from '@wefaber/ui'
import { Mono } from '@/components/ui.tsx'
import { ApiError, gql } from '@/lib/api.ts'
import { DANGER_ALERT } from '@/lib/styles.ts'
import type { TokenAction, TokenDialogProps } from './tokenDialogs.ts'

function RevokeBody({ token, onClose, onDone }: TokenAction) {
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
        <p role="alert" className={DANGER_ALERT}>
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

export function RevokeDialog({ token, onClose, onDone }: TokenDialogProps) {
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
