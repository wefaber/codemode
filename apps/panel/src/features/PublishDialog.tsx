import { Dialog } from '@wefaber/ui'
import { PublishForm } from './PublishForm.tsx'
import { usePublish } from './usePublish.ts'
import type { PublishProps } from './publishModel.ts'

/** Mounted only while the dialog is open, so every opening starts clean. */
function PublishBody({ products, onClose, onDone }: PublishProps) {
  const { view, actions } = usePublish({ products, onClose, onDone })
  return <PublishForm view={view} actions={actions} />
}

export function PublishDialog({
  open,
  ...rest
}: PublishProps & { open: boolean }) {
  return (
    <Dialog
      open={open}
      onClose={rest.onClose}
      title="Publicar una versión"
      closeLabel="Cerrar"
    >
      <PublishBody {...rest} />
    </Dialog>
  )
}
