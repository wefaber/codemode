import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/lib/api.ts'
import type { Product } from '@/lib/api/catalog.ts'
import {
  chooseSpecFile,
  missingItems,
  publishOptions,
  urlErrorOf,
  type Parsed,
  type PublishProps,
} from './publishModel.ts'
import { usePublishFields } from './usePublishFields.ts'

type PublishFields = ReturnType<typeof usePublishFields>

function buildMissing(
  f: PublishFields,
  spec: Parsed | null,
  urlError: string | null,
  majorChange: Product | undefined,
  serverMismatch: boolean,
) {
  return missingItems({
    spec,
    parsed: f.parsed,
    fileId: f.fileId,
    urlError,
    urlTouched: f.urlTouched,
    tried: f.tried,
    urlId: f.urlId,
    majorChange,
    serverMismatch,
    accept: f.accept,
    confirmId: f.confirmId,
  })
}

export function usePublish({ products, onClose, onDone }: PublishProps) {
  const qc = useQueryClient()
  const f = usePublishFields()
  const spec = f.parsed && typeof f.parsed === 'object' ? f.parsed : null
  const known = spec
    ? products.find((p) => p.product === spec.product)
    : undefined
  const majorChange =
    spec && known && known.major !== spec.major ? known : undefined
  const publish = useMutation(
    publishOptions({ qc, onDone, url: f.url, accept: f.accept, spec }),
  )
  const serverMismatch =
    publish.error instanceof ApiError && publish.error.code === 'SPEC_MISMATCH'
  const urlError = urlErrorOf(f.url)
  const missing = buildMissing(f, spec, urlError, majorChange, serverMismatch)
  const onFile = (file: File | undefined) =>
    void chooseSpecFile(file, {
      products,
      url: f.url,
      setFileName: f.setFileName,
      setAccept: f.setAccept,
      reset: () => publish.reset(),
      setParsed: f.setParsed,
      setUrl: f.setUrl,
    })
  const submit = () => {
    f.setTried(true)
    f.setUrlTouched(true)
    const first = [
      ...missing,
      ...(urlError ? [{ id: f.urlId, text: urlError }] : []),
    ][0]
    if (first) {
      document.getElementById(first.id)?.focus()
      return
    }
    publish.mutate()
  }
  return {
    view: {
      fileId: f.fileId,
      urlId: f.urlId,
      confirmId: f.confirmId,
      fileName: f.fileName,
      parsed: f.parsed,
      spec,
      known,
      url: f.url,
      urlError,
      urlTouched: f.urlTouched,
      tried: f.tried,
      majorChange,
      serverMismatch,
      accept: f.accept,
      missing,
    },
    actions: {
      onFile,
      setUrl: f.setUrl,
      setUrlTouched: f.setUrlTouched,
      setAccept: f.setAccept,
      publish,
      onClose,
      submit,
    },
  }
}
