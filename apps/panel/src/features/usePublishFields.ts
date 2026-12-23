import { useId, useState } from 'react'
import type { Parsed } from './publishModel.ts'

export function usePublishFields() {
  const fileId = useId()
  const urlId = useId()
  const confirmId = useId()
  const [fileName, setFileName] = useState('')
  const [parsed, setParsed] = useState<Parsed | string | null>(null)
  const [url, setUrl] = useState('')
  const [urlTouched, setUrlTouched] = useState(false)
  const [accept, setAccept] = useState(false)
  const [tried, setTried] = useState(false)
  return {
    fileId,
    urlId,
    confirmId,
    fileName,
    parsed,
    url,
    urlTouched,
    accept,
    tried,
    setFileName,
    setParsed,
    setUrl,
    setUrlTouched,
    setAccept,
    setTried,
  }
}
