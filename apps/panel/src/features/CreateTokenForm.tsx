import { Plus } from 'lucide-react'
import { Button, Chip, Field } from '@wefaber/ui'
import { Empty, Failure, Loading } from '@/components/ui.tsx'
import { Label, Missing } from '@/components/form.tsx'
import { ApiError } from '@/lib/api.ts'
import { ICON_SM } from '@/lib/icons.ts'
import { DANGER_ALERT } from '@/lib/styles.ts'
import { LimitField } from './LimitField.tsx'
import {
  LEVELS,
  type CreateHandlers,
  type CreateIds,
  type CreateProducts,
  type CreateValues,
  type Level,
  type Levels,
} from './createTokenModel.ts'

export type CreateFormProps = {
  ids: CreateIds
  values: CreateValues
  errors: Record<string, string | null>
  touched: Record<string, boolean>
  tried: boolean
  products: CreateProducts
  create: { isError: boolean; error: unknown; isPending: boolean }
  missing: { id: string; text: string }[]
  handlers: CreateHandlers
}

function ProductScopeRow({
  product,
  level,
  onPick,
}: {
  product: string
  level: Level | undefined
  onPick: (level: Level) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-28 shrink-0 truncate text-body-lg">{product}</span>
      <div
        role="group"
        aria-label={`Scope de ${product}`}
        className="flex flex-wrap gap-1"
      >
        {LEVELS.map((lv) => (
          <Chip key={lv} selected={level === lv} onClick={() => onPick(lv)}>
            {lv}
          </Chip>
        ))}
      </div>
    </div>
  )
}

type ScopesProps = {
  scopesId: string
  levels: Levels
  onPick: (product: string, level: Level) => void
  products: CreateProducts
}

function ScopesContent({ scopesId, levels, onPick, products }: ScopesProps) {
  if (products.pending) return <Loading label="los productos" rows={2} />
  if (products.isError)
    return (
      <Failure
        what="cargar los productos"
        error={products.error}
        retry={products.onRetry}
      />
    )
  if (products.items.length === 0)
    return (
      <Empty>
        No hay productos en el catálogo: publicá uno antes de crear tokens.
      </Empty>
    )
  return (
    <div id={scopesId} tabIndex={-1} className="flex flex-col gap-2">
      {products.items.map((p) => (
        <ProductScopeRow
          key={p.product}
          product={p.product}
          level={levels[p.product]}
          onPick={(lv) => onPick(p.product, lv)}
        />
      ))}
    </div>
  )
}

function ScopesField({ scopesId, levels, onPick, products }: ScopesProps) {
  return (
    <fieldset
      className="flex flex-col gap-2"
      aria-describedby={`${scopesId}-help`}
    >
      <legend className="mb-1 text-body font-medium">Scopes</legend>
      <span id={`${scopesId}-help`} className="text-meta text-muted">
        Por producto: read lee, write también modifica, admin incluye todo. Sin
        elegir, el agente no ve ese producto.
      </span>
      <ScopesContent
        scopesId={scopesId}
        levels={levels}
        onPick={onPick}
        products={products}
      />
    </fieldset>
  )
}

type TextFieldProps = {
  id: string
  label: string
  className: string
  placeholder?: string
  inputMode?: 'numeric'
  value: string
  invalid: boolean
  onChange: (value: string) => void
  onBlur: () => void
  hint: string
}

function TextField(props: TextFieldProps) {
  const {
    id,
    label,
    className,
    placeholder,
    inputMode,
    value,
    invalid,
    onChange,
    onBlur,
    hint,
  } = props
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Field
        id={id}
        className={className}
        placeholder={placeholder}
        inputMode={inputMode}
        value={value}
        invalid={invalid}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
      <span className="text-meta text-muted">{hint}</span>
    </div>
  )
}

function CreateTokenFields({
  ids,
  values,
  errors,
  touched,
  tried,
  products,
  handlers,
}: Omit<CreateFormProps, 'create' | 'missing'>) {
  const invalid = (id: string) => Boolean(errors[id] && (tried || touched[id]))
  return (
    <>
      <TextField
        id={ids.label}
        label="Nombre"
        className="max-w-md"
        placeholder="hermes, claude-code de Faku…"
        value={values.label}
        invalid={invalid(ids.label)}
        onChange={handlers.setLabel}
        onBlur={() => handlers.touch(ids.label)}
        hint="Aparece en los runs y en la identidad que reciben los productos."
      />
      <ScopesField
        scopesId={ids.scopes}
        levels={values.levels}
        onPick={handlers.pickLevel}
        products={products}
      />
      <TextField
        id={ids.days}
        label="Vence en (días)"
        className="max-w-32"
        inputMode="numeric"
        value={values.days}
        invalid={invalid(ids.days)}
        onChange={handlers.setDays}
        onBlur={() => handlers.touch(ids.days)}
        hint="Vacío: no vence. Un vencimiento acota el daño si el token se filtra."
      />
      <div className="flex flex-wrap gap-4">
        <LimitField
          id={ids.calls}
          label="Llamadas/min propio"
          className="max-w-40"
          value={values.callsPerMinute}
          invalid={invalid(ids.calls)}
          onChange={handlers.setCallsPerMinute}
          onBlur={() => handlers.touch(ids.calls)}
          hint="Vacío: usa el límite global del gateway."
        />
        <LimitField
          id={ids.bytes}
          label="Bytes/día propio"
          className="max-w-48"
          value={values.bytesPerDay}
          invalid={invalid(ids.bytes)}
          onChange={handlers.setBytesPerDay}
          onBlur={() => handlers.touch(ids.bytes)}
          hint="Vacío: usa el límite global del gateway."
        />
      </div>
    </>
  )
}

function CreateTokenActions({
  create,
  missing,
  onClose,
}: Pick<CreateFormProps, 'create' | 'missing'> & {
  onClose: () => void
}) {
  return (
    <>
      {create.isError && (
        <p role="alert" className={DANGER_ALERT}>
          No se pudo crear (
          {create.error instanceof ApiError
            ? create.error.message
            : 'error inesperado'}
          ).
        </p>
      )}
      <Missing items={missing} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancelar</Button>
        <Button type="submit" variant="primary">
          <Plus size={ICON_SM} aria-hidden />
          {create.isPending ? 'Creando…' : 'Crear token'}
        </Button>
      </div>
    </>
  )
}

export function CreateForm({
  ids,
  values,
  errors,
  touched,
  tried,
  products,
  create,
  missing,
  handlers,
}: CreateFormProps) {
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        handlers.onSubmit()
      }}
    >
      <CreateTokenFields
        ids={ids}
        values={values}
        errors={errors}
        touched={touched}
        tried={tried}
        products={products}
        handlers={handlers}
      />
      <CreateTokenActions
        create={create}
        missing={missing}
        onClose={handlers.onClose}
      />
    </form>
  )
}
