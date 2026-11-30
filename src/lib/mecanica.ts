import type { Doc } from '../../convex/_generated/dataModel'

export type TipoMantencion = Doc<'mantenciones'>['tipo']
export type TipoVencimiento = Doc<'vencimientos'>['tipo']
export type EstadoVencimiento = 'vencido' | 'por_vencer' | 'vigente' | 'cumplido'

export const TIPOS_MANTENCION: {
  value: TipoMantencion
  label: string
  badge: string
  color: string
}[] = [
  { value: 'cambio_aceite', label: 'Cambio de aceite', badge: 'badge-amber', color: '#BA7517' },
  { value: 'frenos', label: 'Frenos', badge: 'badge-red', color: '#E24B4A' },
  { value: 'neumaticos', label: 'Neumáticos', badge: 'badge-blue', color: '#378ADD' },
  { value: 'bateria', label: 'Batería', badge: 'badge-coral', color: '#D85A30' },
  { value: 'filtros', label: 'Filtros', badge: 'badge-teal', color: '#1D9E75' },
  { value: 'reparacion', label: 'Reparación', badge: 'badge-red', color: '#A32D2D' },
  { value: 'revision_general', label: 'Revisión general', badge: 'badge-green', color: '#0F6E56' },
  { value: 'otro', label: 'Otro', badge: 'badge-gray', color: '#888780' },
]

export function tipoMantInfo(t: string) {
  return (
    TIPOS_MANTENCION.find((x) => x.value === t) ?? {
      value: t as TipoMantencion,
      label: t,
      badge: 'badge-gray',
      color: '#888780',
    }
  )
}

export const TIPOS_VENCIMIENTO: {
  value: TipoVencimiento
  label: string
  badge: string
  color: string
  defaultDiasAntes: number
}[] = [
  { value: 'permiso_circulacion', label: 'Permiso de circulación', badge: 'badge-blue', color: '#378ADD', defaultDiasAntes: 30 },
  { value: 'revision_tecnica', label: 'Revisión técnica', badge: 'badge-amber', color: '#BA7517', defaultDiasAntes: 30 },
  { value: 'soap', label: 'SOAP', badge: 'badge-teal', color: '#1D9E75', defaultDiasAntes: 30 },
  { value: 'seguro', label: 'Seguro', badge: 'badge-green', color: '#0F6E56', defaultDiasAntes: 30 },
  { value: 'mantencion', label: 'Mantención', badge: 'badge-coral', color: '#D85A30', defaultDiasAntes: 15 },
  { value: 'otro', label: 'Otro', badge: 'badge-gray', color: '#888780', defaultDiasAntes: 15 },
]

export function tipoVencInfo(t: string) {
  return (
    TIPOS_VENCIMIENTO.find((x) => x.value === t) ?? {
      value: t as TipoVencimiento,
      label: t,
      badge: 'badge-gray',
      color: '#888780',
      defaultDiasAntes: 30,
    }
  )
}

export function vencimientoNombre(tipo: string, titulo?: string): string {
  const t = titulo?.trim()
  if (t) {
    return tipo === 'otro' ? t : `${tipoVencInfo(tipo).label} (${t})`
  }
  return tipoVencInfo(tipo).label
}

/** Suma exactamente 1 año a 'YYYY-MM-DD', ajustando 29 feb → 28 feb en años no bisiestos. */
export function sumarUnAnio(fechaISO: string): string {
  const [y, m, d] = fechaISO.split('-').map(Number)
  if (!y || !m || !d) return fechaISO
  const nextY = y + 1
  const bisiesto = (nextY % 4 === 0 && nextY % 100 !== 0) || nextY % 400 === 0
  const nextD = m === 2 && d === 29 && !bisiesto ? 28 : d
  return `${nextY}-${String(m).padStart(2, '0')}-${String(nextD).padStart(2, '0')}`
}

export function diasTexto(diasRestantes: number, completado: boolean): string {
  if (completado) return 'Cumplido'
  if (diasRestantes < -1) return `Vencido hace ${Math.abs(diasRestantes)} días`
  if (diasRestantes === -1) return 'Vencido ayer'
  if (diasRestantes === 0) return 'Vence hoy'
  if (diasRestantes === 1) return 'Vence mañana'
  return `En ${diasRestantes} días`
}

export function estadoVencBadge(estado: EstadoVencimiento): string {
  switch (estado) {
    case 'vencido':
      return 'badge-red'
    case 'por_vencer':
      return 'badge-amber'
    case 'vigente':
      return 'badge-green'
    case 'cumplido':
      return 'badge-gray'
  }
}

export function kmTexto(km: number): string {
  return `${Math.round(km).toLocaleString('es-CL')} km`
}
