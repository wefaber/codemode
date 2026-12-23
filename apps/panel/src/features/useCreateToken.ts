import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { gql } from '@/lib/api.ts'
import type { Product } from '@/lib/api/catalog.ts'
import { PRODUCTS_QUERY } from './queries.ts'
import {
  createErrors,
  createOptions,
  missingErrors,
  type CreateIds,
  type Levels,
  type Level,
  type CreateValues,
} from './createTokenModel.ts'

export function useCreateToken(onClose: () => void) {
  const qc = useQueryClient()
  const labelId = useId()
  const scopesId = useId()
  const daysId = useId()
  const callsId = useId()
  const bytesId = useId()
  const products = useQuery({
    queryKey: ['products'],
    queryFn: () => gql<{ products: Product[] }>(PRODUCTS_QUERY),
  })
  const [label, setLabel] = useState('')
  const [levels, setLevels] = useState<Levels>({})
  const [days, setDays] = useState('90')
  const [callsPerMinute, setCallsPerMinute] = useState('')
  const [bytesPerDay, setBytesPerDay] = useState('')
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [tried, setTried] = useState(false)
  const [copied, setCopied] = useState(false)
  const values: CreateValues = {
    label,
    levels,
    days,
    callsPerMinute,
    bytesPerDay,
  }
  const create = useMutation(createOptions({ qc, values }))
  const ids: CreateIds = {
    label: labelId,
    scopes: scopesId,
    days: daysId,
    calls: callsId,
    bytes: bytesId,
  }
  const scopes = Object.values(levels).filter(Boolean).length
  const errors = createErrors(ids, values, scopes)
  const missing = missingErrors(errors, touched, tried)
  const touch = (id: string) =>
    setTouched((current) => ({ ...current, [id]: true }))
  const pickLevel = (product: string, level: Level) => {
    touch(scopesId)
    setLevels((all) => ({
      ...all,
      [product]: all[product] === level ? undefined : level,
    }))
  }
  const submit = () => {
    setTried(true)
    const first = Object.entries(errors).find(([, text]) => text)
    if (first) return document.getElementById(first[0])?.focus()
    create.mutate()
  }
  return {
    products,
    form: { values, ids, touched, tried, errors, create, missing },
    handlers: {
      setLabel,
      pickLevel,
      setDays,
      setCallsPerMinute,
      setBytesPerDay,
      touch,
      onSubmit: submit,
      onClose,
    },
    made: create.data?.createToken,
    copied,
    setCopied,
  }
}
