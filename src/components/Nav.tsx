import type { ReactNode } from 'react'
import type { Tab } from '../lib/roles'

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  {
    id: 'resumen',
    label: 'Resumen',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
      </svg>
    ),
  },
  {
    id: 'arriendos',
    label: 'Arriendos',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8 2v4M16 2v4" />
      </svg>
    ),
  },
  {
    id: 'gastos',
    label: 'Gastos',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 4h16v16H4zM8 9h8M8 13h5" />
      </svg>
    ),
  },
  {
    id: 'mecanica',
    label: 'Taller',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
      </svg>
    ),
  },
  {
    id: 'vehiculos',
    label: 'Vehículos',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 13l1.5-5a2 2 0 0 1 2-1.5h7a2 2 0 0 1 2 1.5L19 13M3 13h18v5H3zM7 18v2M17 18v2" />
      </svg>
    ),
  },
  {
    id: 'duenos',
    label: 'Dueños',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
      </svg>
    ),
  },
]

export function Nav({
  tab,
  tabs,
  onChange,
  alertasCount = 0,
}: {
  tab: Tab
  tabs: Tab[]
  onChange: (t: Tab) => void
  alertasCount?: number
}) {
  // Con una sola sección (rol taller) la barra no aporta nada.
  if (tabs.length <= 1) return null
  return (
    <nav className="nav" aria-label="Secciones">
      {TABS.filter((t) => tabs.includes(t.id)).map((t) => (
        <button
          key={t.id}
          type="button"
          className={tab === t.id ? 'active' : ''}
          onClick={() => onChange(t.id)}
          aria-current={tab === t.id ? 'page' : undefined}
        >
          {t.icon}
          <span>{t.label}</span>
          {t.id === 'mecanica' && alertasCount > 0 && (
            <span className="nav-badge" aria-label={`${alertasCount} alertas de vencimientos`}>
              {alertasCount > 99 ? '99+' : alertasCount}
            </span>
          )}
        </button>
      ))}
    </nav>
  )
}
