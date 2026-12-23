import { useEffect, useState } from 'react'

export function useNotice(ms = 6_000) {
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(''), ms)
    return () => clearTimeout(id)
  }, [notice, ms])
  return [notice, setNotice] as const
}
