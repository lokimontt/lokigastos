import { useSyncExternalStore } from 'react'

// Bajo 1100px las tablas no caben completas: se usan tarjetas (sin scroll horizontal).
export const MOBILE_QUERY = '(max-width: 1099px)'

/** true cuando la media query coincide. Se actualiza al cambiar el viewport. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(query)
      mq.addEventListener('change', cb)
      return () => mq.removeEventListener('change', cb)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}

/** true en pantallas ≤ 1099px: las listas se muestran como tarjetas en vez de tabla. */
export function useIsMobile(): boolean {
  return useMedia(MOBILE_QUERY)
}
