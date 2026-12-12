import { useId, useState, type ReactNode } from 'react'

/**
 * Sección plegable (cerrada por defecto): "Más opciones" en formularios y
 * secciones secundarias de Inicio. Botón accesible con aria-expanded.
 */
export function MasOpciones({
  label = 'Más opciones',
  resumen,
  children,
  defaultOpen = false,
  variant = 'form',
}: {
  label?: ReactNode
  /** Texto corto a la derecha del título (p. ej. el valor por defecto elegido). */
  resumen?: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  /** 'form': dentro de un formulario; 'card': sección de página con fondo de tarjeta. */
  variant?: 'form' | 'card'
}) {
  const [open, setOpen] = useState(defaultOpen)
  const id = useId()
  return (
    <div className={'mas-opciones mas-' + variant + (open ? ' open' : '')}>
      <button type="button" className="mas-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <span className="mas-label">{label}</span>
        {resumen && !open && <span className="mas-resumen">{resumen}</span>}
        <svg className="acc-chev sm" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <div className="mas-body" id={id} hidden={!open}>
        {open && children}
      </div>
    </div>
  )
}
