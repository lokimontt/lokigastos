import { useState, type FormEvent } from 'react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { usePinMutation, usePinQuery } from '../lib/convexPin'
import { usePin } from '../lib/pin'
import { useToast } from '../lib/toast'
import { useConfirm } from '../lib/confirm'
import { errMsg } from '../lib/format'
import { Loading } from './Ui'

/**
 * Lista de personas para elegir el perfil del dispositivo ("¿Quién eres?").
 * Un botón grande por persona activa + "Agregar persona". Con `gestionar`
 * también se puede quitar (desactivar) a alguien.
 */
export function ElegirPersona({ gestionar, onElegida }: { gestionar?: boolean; onElegida?: () => void }) {
  const toast = useToast()
  const confirm = useConfirm()
  const { perfil, setPerfil } = usePin()
  const personas = usePinQuery(api.personas.list)
  const crear = usePinMutation(api.personas.create)
  const setActivo = usePinMutation(api.personas.setActivo)
  const [agregando, setAgregando] = useState(false)
  const [nombre, setNombre] = useState('')
  const [guardando, setGuardando] = useState(false)

  const activas = (personas ?? []).filter((p) => p.activo)

  const elegir = (n: string) => {
    setPerfil(n)
    onElegida?.()
  }

  const onAgregar = async (e: FormEvent) => {
    e.preventDefault()
    const limpio = nombre.trim()
    if (!limpio || guardando) return
    setGuardando(true)
    try {
      const id = await crear({ nombre: limpio })
      // Si existía desactivada se reactiva con su nombre original
      const existente = (personas ?? []).find((p) => p._id === id)
      toast(existente ? `${existente.nombre} vuelve a estar en la lista` : `${limpio} agregada`)
      setNombre('')
      setAgregando(false)
      elegir(existente?.nombre ?? limpio.replace(/\s+/g, ' '))
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setGuardando(false)
    }
  }

  const onQuitar = async (id: Id<'personas'>, n: string) => {
    const ok = await confirm({
      title: 'Quitar persona',
      message: `${n} ya no aparecerá para elegir. Lo que registró y lo que se le debe se mantienen. Puedes volver a agregarla con el mismo nombre.`,
      confirmLabel: 'Quitar',
      danger: true,
    })
    if (!ok) return
    try {
      await setActivo({ id, activo: false })
      toast(`${n} quitada de la lista`)
    } catch (err) {
      toast(errMsg(err), 'error')
    }
  }

  if (personas === undefined) return <Loading rows={2} />

  return (
    <div className="personas">
      {activas.length === 0 && <p className="hint">Aún no hay personas. Agrega tu nombre para empezar.</p>}
      {activas.map((p) => (
        <div key={p._id} className="persona-row">
          <button
            type="button"
            className={'btn btn-lg persona-btn' + (p.nombre === perfil ? ' btn-primary' : '')}
            aria-pressed={p.nombre === perfil}
            onClick={() => elegir(p.nombre)}
          >
            {p.nombre}
          </button>
          {gestionar && p.nombre !== perfil && (
            <button type="button" className="btn btn-sm btn-danger" onClick={() => onQuitar(p._id, p.nombre)} aria-label={`Quitar a ${p.nombre}`}>
              Quitar
            </button>
          )}
        </div>
      ))}
      {agregando ? (
        <form className="persona-row" onSubmit={onAgregar}>
          <label htmlFor="persona-nombre" className="visually-hidden">
            Nombre
          </label>
          <input
            id="persona-nombre"
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            placeholder="Nombre"
            maxLength={40}
            autoFocus
            autoComplete="off"
          />
          <button type="submit" className="btn btn-primary" disabled={guardando || !nombre.trim()} aria-busy={guardando}>
            {guardando && <span className="spinner" aria-hidden="true" />}
            Agregar
          </button>
        </form>
      ) : (
        <button type="button" className="btn btn-lg btn-block" onClick={() => setAgregando(true)}>
          + Agregar persona
        </button>
      )}
    </div>
  )
}

/** Pantalla completa después del PIN cuando el dispositivo aún no tiene perfil. */
export function QuienEresPantalla() {
  const { salir } = usePin()
  return (
    <div className="login">
      <div className="login-card card">
        <img src="/icon.svg" alt="" className="login-logo" width={56} height={56} />
        <h1 className="login-title">¿Quién eres?</h1>
        <p className="login-sub">Queda anotado en lo que registres. Todos ven y pueden hacer lo mismo.</p>
        <ElegirPersona />
        <button type="button" className="btn-link" onClick={salir} style={{ marginTop: 12 }}>
          Cerrar sesión
        </button>
      </div>
    </div>
  )
}
