import { useCallback, useState } from 'react'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { Nav, type Tab } from './components/Nav'
import { ToastProvider } from './components/Toast'
import { ConfirmProvider } from './components/ConfirmDialog'
import { PinErrorBoundary } from './components/PinErrorBoundary'
import { BottomSheet } from './components/BottomSheet'
import { ElegirPersona, QuienEresPantalla } from './components/QuienEres'
import { Loading } from './components/Ui'
import { PinProvider, usePin } from './lib/pin'
import { usePinQuery } from './lib/convexPin'
import { hoy } from './lib/format'
import { Login } from './pages/Login'
import { Resumen } from './pages/Resumen'
import { Arriendos } from './pages/Arriendos'
import { Gastos, type GastoPreset } from './pages/Gastos'
import { Mecanica } from './pages/Mecanica'
import { Vehiculos } from './pages/Vehiculos'
import { Duenos } from './pages/Duenos'

export default function App() {
  return (
    <PinProvider>
      <ToastProvider>
        <ConfirmProvider>
          <Gate />
        </ConfirmProvider>
      </ToastProvider>
    </PinProvider>
  )
}

function Gate() {
  const { pin, salir } = usePin()
  if (!pin) return <Login />
  return (
    <PinErrorBoundary key={pin} onPinInvalido={salir}>
      <ConPerfil />
    </PinErrorBoundary>
  )
}

/**
 * Un solo PIN para todos; después se elige "¿Quién eres?" (perfil del dispositivo).
 * Si el perfil guardado ya no existe o se quitó de la lista, se pregunta de nuevo.
 * Un PIN que dejó de ser válido lo maneja PinErrorBoundary (vuelve al login).
 */
function ConPerfil() {
  const { perfil } = usePin()
  const personas = usePinQuery(api.personas.list)
  if (personas === undefined) {
    return (
      <div className="wrap">
        <Loading />
      </div>
    )
  }
  const valido = perfil !== null && personas.some((p) => p.activo && p.nombre === perfil)
  if (!valido || perfil === null) return <QuienEresPantalla />
  return <Main perfil={perfil} />
}

function Main({ perfil }: { perfil: string }) {
  const { salir } = usePin()
  const [tab, setTab] = useState<Tab>('resumen')
  const [perfilAbierto, setPerfilAbierto] = useState(false)
  const cerrarPerfil = useCallback(() => setPerfilAbierto(false), [])
  const [gastoPreset, setGastoPreset] = useState<GastoPreset | null>(null)
  const [mecanicaTab, setMecanicaTab] = useState<{ subtab?: 'historial' | 'alarmas'; key: number }>({
    // Sin sección pedida: Taller abre con todo cerrado
    key: 0,
  })

  const [hoyStr] = useState(() => hoy())
  const alertas = usePinQuery(api.vencimientos.alertasResumen, { hoy: hoyStr })

  const [hoyLabel] = useState(() =>
    new Date().toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric', month: 'short' }).replace(/\./g, ''),
  )

  const irAGasto = (vehiculoId: Id<'vehiculos'>, arriendoId: Id<'arriendos'>) => {
    setGastoPreset({ vehiculoId, arriendoId, key: Date.now() })
    setTab('gastos')
    window.scrollTo({ top: 0 })
  }

  const irAAlertas = () => {
    setMecanicaTab({ subtab: 'alarmas', key: Date.now() })
    setTab('mecanica')
    window.scrollTo({ top: 0 })
  }

  const cambiarTab = (t: Tab) => {
    // Desde el menú, Taller abre con las secciones cerradas (solo "Ver alertas" abre Alarmas)
    if (t === 'mecanica') setMecanicaTab({ key: Date.now() })
    setTab(t)
    window.scrollTo({ top: 0 })
  }

  return (
    <>
      <div className="wrap">
        <header className="topbar">
          <div className="topbar-title">
            <img src="/icon.svg" alt="" width={24} height={24} className="topbar-logo" />
            <span>Loki Gastos</span>
          </div>
          <div className="topbar-right">
            <button
              type="button"
              className="topbar-user"
              onClick={() => setPerfilAbierto(true)}
              title="Cambiar quién eres"
              aria-label={`Usando la app como ${perfil}. Cambiar`}
            >
              {perfil}
            </button>
            <span className="topbar-date">{hoyLabel}</span>
            <button type="button" className="icon-btn" onClick={salir} aria-label="Cerrar sesión" title="Cerrar sesión">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
              </svg>
            </button>
          </div>
        </header>
        <Nav tab={tab} onChange={cambiarTab} alertasCount={alertas?.totalAlertas ?? 0} />
        <main>
          {tab === 'resumen' && <Resumen onVerAlertas={irAAlertas} />}
          {tab === 'arriendos' && <Arriendos onAgregarGasto={irAGasto} />}
          {tab === 'gastos' && <Gastos preset={gastoPreset} />}
          {tab === 'mecanica' && <Mecanica subtabInicial={mecanicaTab.subtab} subtabKey={mecanicaTab.key} />}
          {tab === 'vehiculos' && <Vehiculos />}
          {tab === 'duenos' && <Duenos />}
        </main>
      </div>
      <BottomSheet open={perfilAbierto} onClose={cerrarPerfil} title="¿Quién eres?">
        <p className="hint" style={{ marginTop: 0, marginBottom: 12 }}>
          Lo que registres queda a nombre de la persona elegida. No cambia lo que puedes ver o hacer.
        </p>
        <ElegirPersona gestionar onElegida={cerrarPerfil} />
      </BottomSheet>
    </>
  )
}
