import type { Rol } from './pin'

export type Tab = 'resumen' | 'arriendos' | 'gastos' | 'mecanica' | 'vehiculos' | 'duenos'

const TODAS: Tab[] = ['resumen', 'arriendos', 'gastos', 'mecanica', 'vehiculos', 'duenos']

/**
 * Pestañas que ve cada rol, en orden (la primera es la inicial).
 * Debe calzar con los permisos del backend (requirePin en convex/*.ts).
 */
export function tabsDeRol(rol: Rol): Tab[] {
  if (rol === 'taller') return ['mecanica']
  if (rol === 'gastos') return TODAS.filter((t) => t !== 'mecanica')
  return TODAS
}
