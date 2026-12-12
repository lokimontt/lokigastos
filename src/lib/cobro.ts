// Mismas tasas y fórmula que convex/cobros.ts (calcularCobro): mantener en sincronía.
// Aquí solo sirven para la vista previa; el backend calcula y guarda el desglose.
export const TASA_IVA = 0.19
export const TASA_TRANSBANK = 0.028

export type MedioCobro = 'tarjeta' | 'factura'
/** Cómo pagó el cliente de un arriendo ('sin' = ninguno marcado: no se registra). */
export type MedioCliente = 'sin' | 'efectivo' | MedioCobro

export const MEDIO_LABEL: Record<MedioCobro | 'efectivo', string> = {
  tarjeta: 'Tarjeta',
  factura: 'Factura',
  efectivo: 'Efectivo',
}

/** IVA incluido en el bruto, Transbank solo con tarjeta; neto = a transferir al dueño. */
export function desgloseCobro(monto: number, medio: MedioCobro) {
  const iva = Math.round(monto - monto / (1 + TASA_IVA))
  const transbank = medio === 'tarjeta' ? Math.round(monto * TASA_TRANSBANK) : 0
  return { iva, transbank, neto: monto - iva - transbank }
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
  | { medio: MedioCobro; monto: number }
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
