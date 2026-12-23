import { CreatedToken } from './CreatedToken.tsx'
import { CreateForm } from './CreateTokenForm.tsx'
import { useCreateToken } from './useCreateToken.ts'

/** Mounted only while the dialog is open, so every opening starts clean. */
export function CreateTokenBody({ onClose }: { onClose: () => void }) {
  const token = useCreateToken(onClose)
  const { made } = token
  if (made)
    return (
      <CreatedToken
        made={made}
        copied={token.copied}
        onCopy={() => {
          void navigator.clipboard
            .writeText(made.token)
            .then(() => token.setCopied(true))
        }}
        onClose={onClose}
      />
    )
  return (
    <CreateForm
      {...token.form}
      products={{
        pending: token.products.isPending,
        isError: token.products.isError,
        error: token.products.error,
        onRetry: () => void token.products.refetch(),
        items: token.products.data?.products ?? [],
      }}
      handlers={token.handlers}
    />
  )
}
