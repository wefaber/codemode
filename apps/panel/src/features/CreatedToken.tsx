import { AlertTriangle, Check, Copy, KeyRound } from 'lucide-react'
import { Button } from '@wefaber/ui'
import { Mono } from '@/components/ui.tsx'
import { ICON, ICON_SM } from '@/lib/icons.ts'

export function CreatedToken({
  made,
  copied,
  onCopy,
  onClose,
}: {
  made: { token: string; hash: string }
  copied: boolean
  onCopy: () => void
  onClose: () => void
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-2 rounded-card border border-warning/60 bg-warning/8 p-3 text-body-lg">
        <AlertTriangle
          size={ICON}
          className="mt-0.5 shrink-0 text-warning"
          aria-hidden
        />
        <p>
          Este token no se vuelve a mostrar. Copialo ahora y guardalo en el
          agente; el gateway sólo guarda su hash.
        </p>
      </div>
      <div className="flex min-w-0 items-center gap-2 rounded-card bg-surface-2 p-2 pl-3">
        <KeyRound size={ICON} className="shrink-0 text-muted" aria-hidden />
        <input
          readOnly
          aria-label="Token nuevo"
          value={made.token}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 rounded-control bg-transparent font-mono text-meta"
        />
        <Button onClick={onCopy}>
          {copied ? (
            <Check size={ICON_SM} aria-hidden />
          ) : (
            <Copy size={ICON_SM} aria-hidden />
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
  )
}
