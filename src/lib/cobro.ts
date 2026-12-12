import { clp, hoy } from './format'

// Mismas tasas y fórmula que convex/cobros.ts (calcularCobro): mantener en sincronía.
// Aquí solo sirven para la vista previa; el backend calcula y guarda el desglose.
export const TASA_IVA = 0.19
export const TASA_TRANSBANK = 0.028

/** Medios de un cobro a transferir al dueño (tabla cobros). */
export type MedioCobro = 'tarjeta' | 'factura' | 'transferencia'
/** Cómo pagó el cliente el arriendo (o el resto, si hubo abono). */
export type MedioPago = 'tarjeta' | 'factura'
/** Cómo pagó el cliente de un arriendo ('sin' = ninguno marcado: no se registra). */
export type MedioCliente = 'sin' | 'efectivo' | MedioPago
/** Un abono se paga por Transbank (tarjeta) o por transferencia. */
export type MedioAbono = 'tarjeta' | 'transferencia'

export const MEDIO_LABEL: Record<MedioCobro | 'efectivo', string> = {
  tarjeta: 'Tarjeta',
  factura: 'Factura',
  transferencia: 'Transferencia',
  efectivo: 'Efectivo',
}

export const MEDIO_ABONO_LABEL: Record<MedioAbono, string> = {
  tarjeta: 'Transbank',
  transferencia: 'Transferencia',
}

/**
 * IVA incluido en el bruto (tarjeta y factura siempre; transferencia solo con factura),
 * Transbank solo con tarjeta; neto = a transferir al dueño.
 */
export function desgloseCobro(monto: number, medio: MedioCobro, conFactura = false) {
  const conIva = medio !== 'transferencia' || conFactura
  const iva = conIva ? Math.round(monto - monto / (1 + TASA_IVA)) : 0
  const transbank = medio === 'tarjeta' ? Math.round(monto * TASA_TRANSBANK) : 0
  return { iva, transbank, neto: monto - iva - transbank }
}

/** "$100.000 − IVA $15.966 − Transbank $2.800" (o "sin descuentos"). */
export function detalleDescuentos(monto: number, d: { iva: number; transbank: number }): string {
  if (d.iva === 0 && d.transbank === 0) return 'sin descuentos'
  return clp(monto) + (d.iva > 0 ? ` − IVA ${clp(d.iva)}` : '') + (d.transbank > 0 ? ` − Transbank ${clp(d.transbank)}` : '')
}

/** Medio de un cobro guardado: "Tarjeta", "Transbank" (abono), "Transferencia con factura"… */
export function medioLabel(c: { medio: MedioCobro; conFactura?: boolean; esAbono?: boolean }): string {
  if (c.medio === 'transferencia') return c.conFactura ? 'Transferencia con factura' : 'Transferencia'
  if (c.esAbono && c.medio === 'tarjeta') return MEDIO_ABONO_LABEL.tarjeta
  return MEDIO_LABEL[c.medio]
}

/** "2026-12-10" → "10-12" (fecha corta del abono). */
export function fechaDiaMes(fecha: string): string {
  const [, m, d] = fecha.split('-')
  return d && m ? `${d}-${m}` : fecha
}

/** Mismo texto que convex/arriendos.ts (descripcionEfectivoCliente). */
export function descripcionEfectivoCliente(cliente: string | undefined): string {
  return cliente ? `Pago del cliente ${cliente}` : 'Pago del cliente'
}

/** Estado del formulario "¿Cómo pagó el cliente?". */
export type CobroClienteValue = {
  medio: MedioCliente
  /** Solo dígitos. */
  monto: string
  /** Quién recibió el efectivo ('' = la persona por defecto). */
  recibio: string
}

export const COBRO_VACIO: CobroClienteValue = { medio: 'sin', monto: '', recibio: '' }

export type CobroCliente =
  | { medio: MedioPago; monto: number }
  | { medio: 'efectivo'; monto: number; recibio: string }

/** Valida el formulario: null = sin cobro; string = mensaje de error. */
export function leerCobroCliente(v: CobroClienteValue, personaDefault: string): CobroCliente | null | string {
  if (v.medio === 'sin') return null
  const monto = Number(v.monto) || 0
  if (monto <= 0) {
    const como = v.medio === 'efectivo' ? 'en efectivo' : `con ${v.medio}`
    return `Falta el monto: ¿cuánto pagó el cliente ${como}? (o desmarca ${MEDIO_LABEL[v.medio]})`
  }
  if (v.medio === 'efectivo') {
    const recibio = v.recibio || personaDefault
    if (!recibio) return 'Elige quién recibió el efectivo (en Más opciones)'
    return { medio: 'efectivo', monto, recibio }
  }
  return { medio: v.medio, monto }
}

/** Estado del bloque "¿Hubo abono?". */
export type AbonoValue = {
  activo: boolean
  /** Solo dígitos. */
  monto: string
  /** YYYY-MM-DD */
  fecha: string
  medio: MedioAbono
  /** Solo transferencia: con factura descuenta IVA. */
  conFactura: boolean
}

/** Sin abono; al marcarlo: Transbank, fecha de hoy. */
export function abonoVacio(): AbonoValue {
  return { activo: false, monto: '', fecha: hoy(), medio: 'tarjeta', conFactura: false }
}

export type Abono = { medio: MedioAbono; monto: number; fecha: string; conFactura?: boolean }

/** Valida el bloque de abono: null = sin abono; string = mensaje de error. */
export function leerAbono(v: AbonoValue): Abono | null | string {
  if (!v.activo) return null
  const monto = Number(v.monto) || 0
  if (monto <= 0) return 'Falta el monto del abono (o desmarca "¿Hubo abono?")'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.fecha)) return 'Ingresa la fecha del abono'
  return v.medio === 'transferencia'
    ? { medio: 'transferencia', monto, fecha: v.fecha, conFactura: v.conFactura }
    : { medio: 'tarjeta', monto, fecha: v.fecha }
}

/** Toast corto: "Abono Transferencia $100.000". */
export function textoAbono(a: Abono): string {
  return `Abono ${MEDIO_ABONO_LABEL[a.medio]}${a.conFactura ? ' con factura' : ''} ${clp(a.monto)}`
}
