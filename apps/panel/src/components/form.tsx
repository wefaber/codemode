import { AlertTriangle } from 'lucide-react'
import { useId, type ReactNode, type SelectHTMLAttributes } from 'react'
import { ICON_SM } from '@/lib/icons.ts'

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
                size={ICON_SM}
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
