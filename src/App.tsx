import { useEffect, useState } from 'react'
import { useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { Nav } from './components/Nav'
import { ToastProvider } from './components/Toast'
import { ConfirmProvider } from './components/ConfirmDialog'
import { PinErrorBoundary } from './components/PinErrorBoundary'
import { Loading } from './components/Ui'
import { PinProvider, SesionContext, usePin, useSesion } from './lib/pin'
import { usePinQuery } from './lib/convexPin'
import { tabsDeRol, type Tab } from './lib/roles'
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
      <Gate />
    </PinProvider>
  )
}

function Gate() {
  const { pin, salir } = usePin()
  if (!pin) return <Login />
  return (
    <PinErrorBoundary key={pin} onPinInvalido={salir}>
      <ConSesion pin={pin} salir={salir} />
    </PinErrorBoundary>
  )
}

/** Lee quién es el usuario del PIN (nombre y rol). PIN ya no válido ⇒ vuelve al login. */
function ConSesion({ pin, salir }: { pin: string; salir: () => void }) {
  const sesion = useQuery(api.auth.sesion, { pin })
  useEffect(() => {
    if (sesion === null) salir()
  }, [sesion, salir])
  if (sesion === undefined) {
    return (
      <div className="wrap">
        <Loading />
      </div>
    )
  }
  if (sesion === null) return null
  return (
    <SesionContext.Provider value={sesion}>
      {/* key: si cambia el rol se reinicia la pestaña y el estado de la app */}
      <Main key={sesion.rol} />
    </SesionContext.Provider>
  )
}

function Main() {
  const { salir } = usePin()
  const { nombre, rol } = useSesion()
  const tabs = tabsDeRol(rol)
  const puedeTaller = tabs.includes('mecanica')
  const [tabElegida, setTab] = useState<Tab>(tabs[0])
  // Nunca se renderiza una sección que el rol no puede usar.
  const tab = tabs.includes(tabElegida) ? tabElegida : tabs[0]
  const [gastoPreset, setGastoPreset] = useState<GastoPreset | null>(null)
  const [mecanicaTab, setMecanicaTab] = useState<{ subtab: 'historial' | 'alarmas'; key: number }>({
    subtab: 'alarmas',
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
    setTab(t)
    window.scrollTo({ top: 0 })
  }

  return (
    <ToastProvider>
      <ConfirmProvider>
        <div className="wrap">
          <header className="topbar">
            <div className="topbar-title">
              <img src="/icon.svg" alt="" width={24} height={24} className="topbar-logo" />
              <span>{rol === 'taller' ? 'Loki Taller' : 'Loki Gastos'}</span>
            </div>
            <div className="topbar-right">
              <span className="topbar-user" title={nombre}>
                {nombre}
              </span>
              <span className="topbar-date">{hoyLabel}</span>
              <button type="button" className="icon-btn" onClick={salir} aria-label="Cerrar sesión" title="Cerrar sesión">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
                </svg>
              </button>
            </div>
          </header>
          <Nav tab={tab} tabs={tabs} onChange={cambiarTab} alertasCount={alertas?.totalAlertas ?? 0} />
          <main>
            {tab === 'resumen' && <Resumen onVerAlertas={puedeTaller ? irAAlertas : undefined} />}
            {tab === 'arriendos' && <Arriendos onAgregarGasto={irAGasto} />}
            {tab === 'gastos' && <Gastos preset={gastoPreset} />}
            {tab === 'mecanica' && <Mecanica subtabInicial={mecanicaTab.subtab} subtabKey={mecanicaTab.key} />}
            {tab === 'vehiculos' && <Vehiculos />}
            {tab === 'duenos' && <Duenos />}
          </main>
        </div>
      </ConfirmProvider>
    </ToastProvider>
  )
}
