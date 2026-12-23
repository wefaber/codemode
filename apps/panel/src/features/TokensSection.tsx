import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Button, Tile } from '@wefaber/ui'
import { gql } from '@/lib/api.ts'
import { TOKENS_QUERY } from './queries.ts'
import type { Token } from '@/lib/api/tokens.ts'
import { ICON_SM } from '@/lib/icons.ts'
import { useNotice } from '@/lib/useNotice.ts'
import { useNow } from '@/lib/useNow.ts'
import { TokensBody, TokensHeader } from './TokensList.tsx'
import { CreateDialog } from './CreateTokenDialog.tsx'
import { LimitsDialog } from './LimitsTokenDialog.tsx'
import { RevokeDialog } from './RevokeTokenDialog.tsx'

type TokenDialogsProps = {
  creating: boolean
  setCreating: (value: boolean) => void
  limiting: Token | null
  setLimiting: (value: Token | null) => void
  revoking: Token | null
  setRevoking: (value: Token | null) => void
  setNotice: (value: string) => void
}

function TokenDialogs({
  creating,
  setCreating,
  limiting,
  setLimiting,
  revoking,
  setRevoking,
  setNotice,
}: TokenDialogsProps) {
  return (
    <>
      <CreateDialog open={creating} onClose={() => setCreating(false)} />
      <LimitsDialog
        token={limiting}
        onClose={() => setLimiting(null)}
        onDone={(label) => {
          setLimiting(null)
          setNotice(`Límites actualizados: ${label}.`)
        }}
      />
      <RevokeDialog
        token={revoking}
        onClose={() => setRevoking(null)}
        onDone={(label) => {
          setRevoking(null)
          setNotice(`Revocado: ${label}.`)
        }}
      />
    </>
  )
}

export function TokensSection() {
  const now = useNow()
  const [creating, setCreating] = useState(false)
  const [revoking, setRevoking] = useState<Token | null>(null)
  const [limiting, setLimiting] = useState<Token | null>(null)
  const [showRevoked, setShowRevoked] = useState(false)
  const [notice, setNotice] = useNotice()
  const q = useQuery({
    queryKey: ['tokens'],
    queryFn: () => gql<{ tokens: Token[] }>(TOKENS_QUERY),
  })
  const all = q.data?.tokens ?? []
  const shown = all.filter((t) => showRevoked || !t.revoked)
  const revokedCount = all.filter((t) => t.revoked).length

  return (
    <>
      <Tile
        title="Tokens de agentes"
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus size={ICON_SM} aria-hidden />
            Crear token
          </Button>
        }
      >
        <TokensHeader
          showRevoked={showRevoked}
          revokedCount={revokedCount}
          shownCount={shown.length}
          notice={notice}
          onToggleRevoked={() => setShowRevoked((v) => !v)}
        />
        <TokensBody
          pending={q.isPending}
          isError={q.isError}
          error={q.error}
          onRetry={() => void q.refetch()}
          allCount={all.length}
          shown={shown}
          now={now}
          onLimit={setLimiting}
          onRevoke={setRevoking}
        />
        <p className="mt-3 text-meta text-muted">
          El gateway guarda sólo el sha256 de cada token; acá se ven los
          primeros 12 caracteres. Los tokens admin del panel se manejan desde el
          servidor y no aparecen en esta lista.
        </p>
      </Tile>
      <TokenDialogs
        creating={creating}
        setCreating={setCreating}
        limiting={limiting}
        setLimiting={setLimiting}
        revoking={revoking}
        setRevoking={setRevoking}
        setNotice={setNotice}
      />
    </>
  )
}
