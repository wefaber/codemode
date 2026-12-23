import { Dialog } from '@wefaber/ui'
import { CreateTokenBody } from './CreateTokenBody.tsx'

export function CreateDialog({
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
      <CreateTokenBody onClose={onClose} />
    </Dialog>
  )
}
