import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  Boxes,
  Gauge,
  KeyRound,
  ListChecks,
  LogIn,
  Moon,
  Sun,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { BackToTop, Chip, IconButton, SectionTransition } from '@wefaber/ui'
import { ApiError, gql } from '@/lib/api.ts'
import { Status } from '@/components/ui.tsx'
import { HealthSection } from '@/features/HealthSection.tsx'
import { ProductsSection } from '@/features/ProductsSection.tsx'
import { TokensSection } from '@/features/TokensSection.tsx'
import { RunsSection } from '@/features/RunsSection.tsx'
import { BudgetsSection } from '@/features/BudgetsSection.tsx'
import { HEALTH_QUERY, type HealthData } from '@/features/queries.ts'

const SECTIONS = [
  { id: 'salud', label: 'Salud', icon: Activity, view: HealthSection },
  { id: 'productos', label: 'Productos', icon: Boxes, view: ProductsSection },
  { id: 'tokens', label: 'Tokens', icon: KeyRound, view: TokensSection },
  { id: 'runs', label: 'Runs', icon: ListChecks, view: RunsSection },
  {
    id: 'presupuestos',
    label: 'Presupuestos',
    icon: Gauge,
    view: BudgetsSection,
  },
] as const

type SectionId = (typeof SECTIONS)[number]['id']

const fromHash = (): SectionId => {
  const h = location.hash.slice(1)
  return SECTIONS.some((s) => s.id === h) ? (h as SectionId) : 'salud'
}

export function App() {
  const [section, setSection] = useState<SectionId>(fromHash)
  const [light, setLight] = useState(
    () => document.documentElement.dataset.theme === 'light',
  )
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => gql<{ me: { email: string } }>('{ me { email } }'),
  })
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => gql<HealthData>(HEALTH_QUERY),
    refetchInterval: 30_000,
    enabled: me.isSuccess,
  })

  useEffect(() => {
    const onHash = () => setSection(fromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const go = (id: SectionId) => {
    history.replaceState(null, '', `#${id}`)
    setSection(id)
  }

  const toggleTheme = () => {
    const next = !light
    setLight(next)
    if (next) document.documentElement.dataset.theme = 'light'
    else delete document.documentElement.dataset.theme
    try {
      localStorage.setItem('codemode-panel-theme', next ? 'light' : 'dark')
    } catch {
      /* sin localStorage: el tema vale para esta pestaña */
    }
  }

  if (me.error instanceof ApiError && me.error.code === 'UNAUTHENTICATED')
    return <SignedOut />

  const current = SECTIONS.find((s) => s.id === section)!
  const View = current.view
  const gw = health.data?.health
  const productsDown =
    gw?.products.filter((p) => !p.health.ok || !p.ready.ok).length ?? 0
  const gwTone = !gw
    ? 'unknown'
    : !gw.gateway.ok
      ? 'bad'
      : productsDown > 0
        ? 'warn'
        : 'ok'
  const gwText = !gw
    ? health.isError
      ? 'Sin datos'
      : 'Revisando'
    : !gw.gateway.ok
      ? 'Gateway con problemas'
      : productsDown > 0
        ? `${productsDown} producto${productsDown === 1 ? '' : 's'} con problemas`
        : 'Todo sano'

  return (
    <div className="min-h-svh">
      <header className="sticky top-0 z-30 border-b border-border bg-bg/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] items-center gap-3 px-4 pt-3 sm:px-6">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="font-display text-h3 font-bold tracking-tight">
              CodeMode
            </span>
            <span className="hidden truncate text-body text-muted sm:inline">
              Panel del gateway · mcp.wefaber.net
            </span>
          </div>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => go('salud')}
              className="rounded-full"
              aria-label={`Estado: ${gwText}. Ver salud`}
            >
              <Status tone={gwTone}>
                <span className="max-sm:hidden">{gwText}</span>
                <span className="sm:hidden">
                  {gwTone === 'ok'
                    ? 'Sano'
                    : gwTone === 'unknown'
                      ? '…'
                      : 'Revisar'}
                </span>
              </Status>
            </button>
            {me.data && (
              <span
                className="hidden max-w-56 truncate text-meta text-muted md:inline"
                title="Sesión de Cloudflare Access"
              >
                {me.data.me.email}
              </span>
            )}
            <IconButton
              label={light ? 'Usar tema oscuro' : 'Usar tema claro'}
              icon={light ? <Moon size={16} /> : <Sun size={16} />}
              onClick={toggleTheme}
            />
          </div>
        </div>
        <nav
          aria-label="Secciones"
          className="mx-auto max-w-[1600px] px-4 sm:px-6"
        >
          <div
            role="tablist"
            className="-mx-1 flex gap-1.5 overflow-x-auto px-1 py-2.5 [scrollbar-width:none]"
          >
            {SECTIONS.map((s) => (
              <Chip
                key={s.id}
                role="tab"
                selected={s.id === section}
                aria-controls="seccion"
                onClick={() => go(s.id)}
                className="gap-1.5 font-sans text-body"
              >
                <s.icon size={14} aria-hidden />
                {s.label}
              </Chip>
            ))}
          </div>
        </nav>
      </header>
      <main
        id="seccion"
        role="tabpanel"
        aria-label={current.label}
        className="mx-auto max-w-[1600px] px-4 py-5 sm:px-6"
      >
        <SectionTransition id={section} lift={false}>
          <View />
        </SectionTransition>
      </main>
      <BackToTop label="Volver arriba" />
    </div>
  )
}

function SignedOut() {
  return (
    <main className="grid min-h-svh place-items-center p-4">
      <div className="flex w-full max-w-md flex-col gap-3 rounded-tile border border-(--tile-edge) bg-surface p-6">
        <LogIn size={20} className="text-accent" aria-hidden />
        <h1 className="font-display text-h2 font-semibold">
          Hace falta entrar
        </h1>
        <p className="text-body-lg text-muted">
          El panel se abre por codemode.wefaber.net, detrás de Cloudflare
          Access. Recargá la página para que Access te pida la cuenta; si ya
          entraste y seguís viendo esto, tu correo no está en la política de la
          aplicación.
        </p>
      </div>
    </main>
  )
}
