import { AlertTriangle } from 'lucide-react'
import type { ReactNode } from 'react'
import { ICON } from '@/lib/icons.ts'

export function ConfirmWarning({
  id,
  checked,
  onChange,
  label,
  children,
}: {
  id: string
  checked: boolean
  onChange: (checked: boolean) => void
  label: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-2 rounded-card border border-warning/60 bg-warning/8 p-3">
      <p className="flex items-start gap-2 text-body-lg">
        <AlertTriangle
          size={ICON}
          className="mt-0.5 shrink-0 text-warning"
          aria-hidden
        />
        <span>{children}</span>
      </p>
      <label htmlFor={id} className="flex items-center gap-2 text-body">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </label>
    </div>
  )
}
