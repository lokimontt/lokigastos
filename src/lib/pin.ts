import { createContext, useCallback, useContext, useMemo, useState, createElement, type ReactNode } from 'react'

export const PIN_STORAGE_KEY = 'loki_pin'
/** Perfil del dispositivo ("¿Quién eres?"): nombre de la persona que está usando la app. */
export const PERFIL_STORAGE_KEY = 'loki_perfil'

type PinContextValue = {
  pin: string | null
  setPin: (pin: string) => void
  /** Quién está usando la app en este dispositivo (queda como "Registró: X"). */
  perfil: string | null
  setPerfil: (nombre: string | null) => void
  /** Cierra sesión: borra el PIN y el perfil. */
  salir: () => void
}

const PinContext = createContext<PinContextValue>({
  pin: null,
  setPin: () => {},
  perfil: null,
  setPerfil: () => {},
  salir: () => {},
})

function leer(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function guardar(key: string, valor: string | null) {
  try {
    if (valor === null) localStorage.removeItem(key)
    else localStorage.setItem(key, valor)
  } catch {
    /* localStorage no disponible: solo en memoria */
  }
}

export function PinProvider({ children }: { children: ReactNode }) {
  const [pin, setPinState] = useState<string | null>(() => leer(PIN_STORAGE_KEY))
  const [perfil, setPerfilState] = useState<string | null>(() => leer(PERFIL_STORAGE_KEY))

  const setPin = useCallback((nuevo: string) => {
    guardar(PIN_STORAGE_KEY, nuevo)
    setPinState(nuevo)
  }, [])

  const setPerfil = useCallback((nombre: string | null) => {
    guardar(PERFIL_STORAGE_KEY, nombre)
    setPerfilState(nombre)
  }, [])

  const salir = useCallback(() => {
    guardar(PIN_STORAGE_KEY, null)
    guardar(PERFIL_STORAGE_KEY, null)
    setPinState(null)
    setPerfilState(null)
  }, [])

  const value = useMemo(() => ({ pin, setPin, perfil, setPerfil, salir }), [pin, setPin, perfil, setPerfil, salir])
  return createElement(PinContext.Provider, { value }, children)
}

export function usePin(): PinContextValue {
  return useContext(PinContext)
}
