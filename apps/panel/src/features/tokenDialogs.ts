import type { Token } from '@/lib/api/tokens.ts'

export type TokenAction = {
  token: Token
  onClose: () => void
  onDone: (label: string) => void
}

export type TokenDialogProps = {
  token: Token | null
  onClose: () => void
  onDone: (label: string) => void
}
