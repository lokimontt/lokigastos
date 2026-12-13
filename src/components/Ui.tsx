import type { ReactNode } from 'react'
import { catInfo } from '../lib/categorias'
import { clp } from '../lib/format'

/** Skeleton discreto para listas (o texto "Cargando…"). */
export function Loading({ text = 'Cargando…', rows = 3 }: { text?: string; rows?: number }) {
  return (
    <div className="loading" role="status" aria-live="polite" aria-label={text}>
      {Array.from({ length: rows }).map((_, i) => (
        <div className="skeleton" key={i} aria-hidden="true" />
      ))}
      <span className="visually-hidden">{text}</span>
    </div>
  )
}

export function Empty({ icon = '📭', children, hint }: { icon?: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon" aria-hidden="true">
        {icon}
      </div>
      <div className="empty-text">{children}</div>
      {hint && <div className="empty-hint">{hint}</div>}
    </div>
  )
}

export function Card({ title, right, children, className }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={'card' + (className ? ' ' + className : '')}>
      {title && (
        <div className="section-title">
          <span>{title}</span>
          {right}
        </div>
      )}
      {children}
    </section>
  )
}

export function Patente({ p, lg }: { p: string; lg?: boolean }) {
  return <span className={'badge badge-blue patente' + (lg ? ' patente-lg' : '')}>{p || '—'}</span>
}

export function CatBadge({ c }: { c: string }) {
  const i = catInfo(c)
  return <span className={'badge ' + i.badge}>{i.label}</span>
}

/**
 * Estado de un registro. Efectivo: "Aplicado" cuando ya se usó entero (pagó cargos o
 * se entregó al dueño), "Aplicado $X de $Y" si va en parte y "Por aplicar" si no se ha usado.
 */
export function PagadoBadge({ pagado, efectivo, monto, aplicado }: { pagado: boolean; efectivo?: boolean; monto?: number; aplicado?: number }) {
  if (efectivo) {
    if (pagado) return <span className="badge badge-gray">Aplicado</span>
    if (aplicado && monto) return <span className="badge badge-green">Aplicado {clp(aplicado)} de {clp(monto)}</span>
    return <span className="badge badge-green">Por aplicar</span>
  }
  return pagado ? <span className="badge badge-green">Pagado</span> : <span className="badge badge-amber">Pendiente</span>
}

/** Saldo: positivo = se le debe a la persona; negativo = tiene efectivo que debe entregar al dueño. */
export function SaldoBadge({ pendiente, prefijo = 'Pendiente ', alDia }: { pendiente: number; prefijo?: string; alDia?: string }) {
  if (pendiente > 0) return <span className="badge badge-amber">{prefijo}{clp(pendiente)}</span>
  if (pendiente < 0) return <span className="badge badge-red" title="Efectivo que le sobra: es del dueño del auto">Debe entregar {clp(-pendiente)}</span>
  return alDia ? <span className="badge badge-green">{alDia}</span> : null
}

export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="table-wrap">{children}</div>
}

/** Botón de ícono accesible (aria-label obligatorio). */
export function IconButton({ label, onClick, children, className }: { label: string; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button type="button" className={'icon-btn' + (className ? ' ' + className : '')} onClick={onClick} aria-label={label} title={label}>
      {children}
    </button>
  )
}

/** Flecha de fila desplegable (gira con `.open` en la fila). */
export function Chevron({ small }: { small?: boolean }) {
  return (
    <svg className={'acc-chev' + (small ? ' sm' : '')} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 9l6 6 6-6" />
    </svg>
  )
}

/** Encabezado de un grupo de filas (día o mes) con su resumen a la derecha. */
export function GrupoHead({ titulo, resumen }: { titulo: string; resumen?: ReactNode }) {
  return (
    <div className="lgroup">
      <h3 className="lgroup-title">{titulo}</h3>
      {resumen && <span className="lgroup-sum">{resumen}</span>}
    </div>
  )
}
