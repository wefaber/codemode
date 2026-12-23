import type { QueryClient } from '@tanstack/react-query'
import { gql } from '@/lib/api.ts'
import {
  bytesError,
  callsError,
  daysError,
  labelError,
  scopesError,
} from '@/lib/tokenForm.ts'
import type { Product } from '@/lib/api/catalog.ts'

export const LEVELS = ['read', 'write', 'admin'] as const
export type Level = (typeof LEVELS)[number]
export type Levels = Record<string, Level | undefined>

export type CreateValues = {
  label: string
  levels: Levels
  days: string
  callsPerMinute: string
  bytesPerDay: string
}

export type CreateIds = {
  label: string
  scopes: string
  days: string
  calls: string
  bytes: string
}

export type CreateProducts = {
  pending: boolean
  isError: boolean
  error: unknown
  onRetry: () => void
  items: Product[]
}

export type CreateHandlers = {
  setLabel: (value: string) => void
  pickLevel: (product: string, level: Level) => void
  setDays: (value: string) => void
  setCallsPerMinute: (value: string) => void
  setBytesPerDay: (value: string) => void
  touch: (id: string) => void
  onSubmit: () => void
  onClose: () => void
}

const createVariables = (values: CreateValues) => ({
  l: values.label.trim(),
  s: Object.entries(values.levels).flatMap(([product, level]) =>
    level ? [`${product}:${level}`] : [],
  ),
  d: values.days.trim() ? Number(values.days) : null,
  c: values.callsPerMinute.trim() ? Number(values.callsPerMinute) : null,
  b: values.bytesPerDay.trim() ? Number(values.bytesPerDay) : null,
})

export const createOptions = ({
  qc,
  values,
}: {
  qc: QueryClient
  values: CreateValues
}) => ({
  mutationFn: () =>
    gql<{ createToken: { token: string; hash: string } }>(
      'mutation($l: String!, $s: [String!]!, $d: Int, $c: Int, $b: Float) { createToken(label: $l, scopes: $s, days: $d, callsPerMinute: $c, bytesPerDay: $b) { token hash } }',
      createVariables(values),
    ),
  onSuccess: () => void qc.invalidateQueries({ queryKey: ['tokens'] }),
})

export const createErrors = (
  ids: CreateIds,
  values: CreateValues,
  scopes: number,
): Record<string, string | null> => ({
  [ids.label]: labelError(values.label),
  [ids.scopes]: scopesError(scopes),
  [ids.days]: daysError(values.days),
  [ids.calls]: callsError(values.callsPerMinute, 'el límite global'),
  [ids.bytes]: bytesError(values.bytesPerDay, 'el límite global'),
})

export const missingErrors = (
  errors: Record<string, string | null>,
  touched: Record<string, boolean>,
  tried: boolean,
) =>
  Object.entries(errors).flatMap(([id, text]) =>
    text && (tried || touched[id]) ? [{ id, text }] : [],
  )
