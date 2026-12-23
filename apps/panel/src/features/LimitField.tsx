import { Field } from '@wefaber/ui'
import { Label } from '@/components/form.tsx'

export function LimitField({
  id,
  label,
  className,
  value,
  invalid,
  onChange,
  onBlur,
  hint,
}: {
  id: string
  label: string
  className: string
  value: string
  invalid: boolean
  onChange: (value: string) => void
  onBlur?: () => void
  hint?: string
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Field
        id={id}
        className={className}
        inputMode="numeric"
        placeholder="Global"
        value={value}
        invalid={invalid}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
      {hint && <span className="text-meta text-muted">{hint}</span>}
    </div>
  )
}
