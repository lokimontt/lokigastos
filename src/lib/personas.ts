/** Valor de Chips para "lo pagó la empresa / el dueño" (no se le debe a nadie). */
export const EMPRESA = '__empresa__'
export const EMPRESA_LABEL = 'Empresa / dueño'

/** Mismo criterio que convex/pagos.ts: registros antiguos sin senderNombre son de Viviana. */
export function personaDe(r: { senderNombre?: string }): string {
  return r.senderNombre?.trim() || 'Viviana'
}

/** A quién se le debe un gasto (EMPRESA si lo pagó la empresa/dueño). */
export function pagadorClave(g: { senderNombre?: string; pagadoPorEmpresa?: boolean }): string {
  return g.pagadoPorEmpresa ? EMPRESA : personaDe(g)
}

export function etiquetaPagador(clave: string): string {
  return clave === EMPRESA ? EMPRESA_LABEL : clave
}

/**
 * Línea discreta de trazabilidad: "Registró: Ana · Telegram · Pagó: Viviana".
 * `quien` ("Pagó: X") se muestra solo si agrega información (distinto de quien registró).
 */
export function textoRegistro(opts: {
  registro?: string
  telegram?: boolean
  verbo?: string
  quien?: string
}): string | null {
  const partes: string[] = []
  if (opts.registro) partes.push(`Registró: ${opts.registro}`)
  if (opts.telegram) partes.push('Telegram')
  if (opts.quien && opts.verbo && opts.quien !== opts.registro) partes.push(`${opts.verbo}: ${opts.quien}`)
  return partes.length > 0 ? partes.join(' · ') : null
}

/** Opciones de Chips: personas activas (+ el valor actual si ya no está en la lista). */
export function opcionesPersonas(activas: string[], actual?: string | null): { value: string; label: string }[] {
  const nombres = actual && actual !== EMPRESA && !activas.includes(actual) ? [...activas, actual] : activas
  return nombres.map((n) => ({ value: n, label: n }))
}
