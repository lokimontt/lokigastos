import { ConvexError } from 'convex/values'

export function clp(n: number): string {
  return '$' + Math.round(n).toLocaleString('es-CL')
}

/** Parsea 'YYYY-MM-DD' como fecha local (evita corrimiento por zona horaria). */
export function parseFecha(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, (m ?? 1) - 1, d ?? 1)
}

export function fecha(s: string | undefined | null): string {
  if (!s) return '—'
  return parseFecha(s).toLocaleDateString('es-CL')
}

/** 'YYYY-MM' → 'octubre de 2026' */
export function mesLabel(mes: string): string {
  const [y, m] = mes.split('-').map(Number)
  return new Date(y, (m ?? 1) - 1, 1).toLocaleDateString('es-CL', { month: 'long', year: 'numeric' })
}

/** Fecha de hoy en formato YYYY-MM-DD (hora local). */
export function hoy(): string {
  const d = new Date()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

export function mesDe(fechaISO: string): string {
  return fechaISO.slice(0, 7)
}

/** dias = max(1, round((termino - inicio) / 1 día)) */
export function calcDias(inicio: string, termino: string): number {
  if (!inicio || !termino) return 0
  const a = parseFecha(inicio).getTime()
  const b = parseFecha(termino).getTime()
  if (Number.isNaN(a) || Number.isNaN(b)) return 0
  return Math.max(1, Math.round((b - a) / 864e5))
}

const MSG_ERROR_SERVIDOR = 'No se pudo completar. Intenta de nuevo.'

/** Texto de un error que el backend lanzó con ConvexError (string), si lo es. */
function datosConvexError(e: unknown): string | null {
  if (e instanceof ConvexError && typeof e.data === 'string') return e.data
  // Por si llega de otra copia del paquete: mismo contrato, sin instanceof
  if (e instanceof Error && e.name === 'ConvexError' && 'data' in e && typeof e.data === 'string') return e.data
  return null
}

/** Mensaje legible para un error de Convex (o cualquier otro). */
export function errMsg(e: unknown): string {
  const data = datosConvexError(e)
  if (data !== null) return data
  if (e instanceof Error) {
    // Convex envuelve el mensaje con "[CONVEX M(...)] [Request ID: ...] Uncaught Error: ..." y
    // stack; nos quedamos con la primera línea útil y sin ese ruido.
    const linea = e.message.split('\n').find((l) => l.trim()) ?? e.message
    let m = linea.trim()
    for (let prev = ''; prev !== m; ) {
      prev = m
      m = m
        .replace(/^\[CONVEX [^\]]*\]\s*/, '')
        .replace(/^\[Request ID: [^\]]*\]\s*/, '')
        .replace(/^Uncaught (Convex)?Error:\s*/, '')
        .trim()
    }
    // En producción Convex oculta el mensaje de los Error comunes
    if (!m || /^Server Error$/i.test(m)) return MSG_ERROR_SERVIDOR
    return m
  }
  return String(e)
}

/** true si el error es "PIN incorrecto" o "APP_PIN no configurado" (por ConvexError.data o por mensaje). */
export function esErrorDePin(e: unknown): boolean {
  const textos = [datosConvexError(e), e instanceof Error ? e.message : null]
  return textos.some((t) => t !== null && (t.includes('PIN incorrecto') || t.includes('APP_PIN no configurado')))
}

/** Suma `n` días a una fecha 'YYYY-MM-DD' (hora local). */
export function sumarDias(fechaISO: string, n: number): string {
  const d = parseFecha(fechaISO)
  d.setDate(d.getDate() + n)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

/** 'YYYY-MM-DD' → '21 oct' (fecha corta para tarjetas). */
export function fechaCorta(s: string | undefined | null): string {
  if (!s) return '—'
  return parseFecha(s).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }).replace('.', '')
}
