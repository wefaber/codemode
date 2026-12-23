import { FileJson, Upload } from 'lucide-react'
import { Button, Field } from '@wefaber/ui'
import { ConfirmWarning } from '@/components/ConfirmWarning.tsx'
import { Label, Missing } from '@/components/form.tsx'
import { Mono } from '@/components/ui.tsx'
import { ApiError } from '@/lib/api.ts'
import type { Product } from '@/lib/api/catalog.ts'
import { ICON_SM } from '@/lib/icons.ts'
import { DANGER_ALERT } from '@/lib/styles.ts'
import type { MissingItem, Parsed } from './publishModel.ts'

type PublishView = {
  fileId: string
  urlId: string
  confirmId: string
  fileName: string
  parsed: Parsed | string | null
  spec: Parsed | null
  known: Product | undefined
  url: string
  urlError: string | null
  urlTouched: boolean
  tried: boolean
  majorChange: Product | undefined
  serverMismatch: boolean
  accept: boolean
  missing: MissingItem[]
}

type PublishMutation = {
  isError: boolean
  error: unknown
  isPending: boolean
  reset: () => void
  mutate: () => void
}

type PublishActions = {
  onFile: (file: File | undefined) => void
  setUrl: (value: string) => void
  setUrlTouched: (value: boolean) => void
  setAccept: (value: boolean) => void
  publish: PublishMutation
  onClose: () => void
  submit: () => void
}

function SpecPreview({
  spec,
  known,
}: {
  spec: Parsed
  known: Product | undefined
}) {
  return (
    <p className="text-body">
      <Mono>
        {spec.product}@{spec.version}
      </Mono>{' '}
      · {spec.ops} operaciones
      {known ? (
        <span className="text-muted"> · hoy publicado {known.version}</span>
      ) : (
        <span className="text-muted"> · producto nuevo en el catálogo</span>
      )}
    </p>
  )
}

function SpecFileField({
  fileId,
  fileName,
  parsed,
  spec,
  known,
  onFile,
}: {
  fileId: string
  fileName: string
  parsed: Parsed | string | null
  spec: Parsed | null
  known: Product | undefined
  onFile: (file: File | undefined) => void
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={fileId}>spec.json</Label>
      <label
        htmlFor={fileId}
        className="flex cursor-pointer items-center gap-3 rounded-card border-[1.5px] border-dashed border-border p-3 hover:bg-text/4"
      >
        <FileJson size={18} className="shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 truncate text-body-lg">
          {fileName || 'Elegí el archivo generado por el producto'}
        </span>
      </label>
      <input
        id={fileId}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        aria-invalid={typeof parsed === 'string' || undefined}
        onChange={(e) => onFile(e.target.files?.[0])}
      />
      {spec && <SpecPreview spec={spec} known={known} />}
    </div>
  )
}

function UrlField({
  urlId,
  url,
  urlError,
  urlTouched,
  tried,
  onChange,
  onBlur,
}: {
  urlId: string
  url: string
  urlError: string | null
  urlTouched: boolean
  tried: boolean
  onChange: (value: string) => void
  onBlur: () => void
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={urlId}>URL del producto</Label>
      <Field
        id={urlId}
        className="max-w-md"
        inputMode="url"
        placeholder="https://checklist.wefaber.net"
        value={url}
        invalid={Boolean(urlError && (urlTouched || tried))}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
      <span className="text-meta text-muted">
        Base del producto: el gateway llama a /codemode/execute, /health y
        /ready debajo. Los agentes nunca la ven.
      </span>
    </div>
  )
}

export function PublishForm({
  view,
  actions,
}: {
  view: PublishView
  actions: PublishActions
}) {
  const { spec, majorChange, serverMismatch, accept } = view
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        actions.submit()
      }}
    >
      <p className="text-body text-muted">
        Pasa por las mismas validaciones que <Mono>catalog publish</Mono>: ids,
        scopes y semver. El spec queda en el catálogo del gateway; el producto
        no se toca.
      </p>
      <SpecFileField
        fileId={view.fileId}
        fileName={view.fileName}
        parsed={view.parsed}
        spec={spec}
        known={view.known}
        onFile={actions.onFile}
      />
      <UrlField
        urlId={view.urlId}
        url={view.url}
        urlError={view.urlError}
        urlTouched={view.urlTouched}
        tried={view.tried}
        onChange={actions.setUrl}
        onBlur={() => actions.setUrlTouched(true)}
      />
      {(majorChange || serverMismatch) && (
        <ConfirmWarning
          id={view.confirmId}
          checked={accept}
          onChange={actions.setAccept}
          label="Confirmo el cambio de major"
        >
          Cambia la major de {spec?.product}:{' '}
          {majorChange
            ? `${majorChange.version} → ${spec?.version}`
            : 'el gateway la rechazó'}
          . Los agentes programan contra la forma vieja y van a fallar hasta
          adaptarse.
        </ConfirmWarning>
      )}
      {actions.publish.isError && !serverMismatch && (
        <p role="alert" className={DANGER_ALERT}>
          No se pudo publicar (
          {actions.publish.error instanceof ApiError
            ? actions.publish.error.message
            : 'error inesperado'}
          ).
        </p>
      )}
      <Missing items={view.missing} />
      <div className="flex justify-end gap-2">
        <Button onClick={actions.onClose}>Cancelar</Button>
        <Button type="submit" variant="primary">
          <Upload size={ICON_SM} aria-hidden />
          {actions.publish.isPending ? 'Publicando…' : 'Publicar'}
        </Button>
      </div>
    </form>
  )
}
