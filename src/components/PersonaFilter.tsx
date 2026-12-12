import { Chips } from './Chips'
import { EMPRESA, etiquetaPagador } from '../lib/personas'

/**
 * Filtro "Persona" (a quién se le debe): Todas + los nombres presentes en la
 * lista cargada (+ "Empresa / dueño" si hay registros pagados por la empresa).
 * Se oculta si no hay más de una opción para elegir.
 */
export function PersonaFilter({ claves, value, onChange }: { claves: string[]; value: string; onChange: (v: string) => void }) {
  const unicas = [...new Set(value ? [...claves, value] : claves)].sort((a, b) =>
    a === EMPRESA ? 1 : b === EMPRESA ? -1 : a.localeCompare(b, 'es'),
  )
  if (unicas.length < 2 && !value) return null
  return (
    <Chips
      ariaLabel="Filtrar por persona"
      layout="scroll"
      options={[{ value: '', label: 'Todas' }, ...unicas.map((c) => ({ value: c, label: etiquetaPagador(c) }))]}
      value={value}
      onChange={onChange}
    />
  )
}
