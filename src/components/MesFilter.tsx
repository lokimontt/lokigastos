import { usePinQuery } from '../lib/convexPin'
import { api } from '../../convex/_generated/api'
import { Chips, type ChipOption } from './Chips'

type Props = {
  value: string
  onChange: (mes: string) => void
  /** Cuántos meses mostrar como chips (los más recientes). */
  max?: number
}

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']

/** 'Diciembre' si es de este año; 'Dic 2025' si es de otro (nunca 'dic 26', que se lee como un día). */
function mesChip(mes: string): string {
  const [y, m] = mes.split('-').map(Number)
  const nombre = MESES[(m ?? 1) - 1] ?? mes
  return y === new Date().getFullYear() ? nombre : `${nombre.slice(0, 3)} ${y}`
}

/** Chips horizontales de mes (YYYY-MM) alimentados por api.reportes.mesesDisponibles. "" = todos. */
export function MesFilter({ value, onChange, max = 8 }: Props) {
  const meses = usePinQuery(api.reportes.mesesDisponibles)
  const opciones = (meses ?? []).slice(0, max)
  // Si el mes seleccionado ya no está en la lista, lo mostramos igual para no perder el valor.
  const lista = value && !opciones.includes(value) ? [value, ...opciones] : opciones
  const options: ChipOption<string>[] = [{ value: '', label: 'Todos los meses' }, ...lista.map((m) => ({ value: m, label: mesChip(m) }))]
  return <Chips options={options} value={value} onChange={onChange} ariaLabel="Filtrar por mes" layout="scroll" />
}
