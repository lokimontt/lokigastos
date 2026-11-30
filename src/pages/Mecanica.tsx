import { useCallback, useState, type FormEvent } from 'react'
import { usePinMutation, usePinQuery } from '../lib/convexPin'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { clp, errMsg, fecha, hoy } from '../lib/format'
import {
  TIPOS_MANTENCION,
  TIPOS_VENCIMIENTO,
  diasTexto,
  estadoVencBadge,
  kmTexto,
  sumarUnAnio,
  tipoMantInfo,
  tipoVencInfo,
  vencimientoNombre,
  type TipoMantencion,
  type TipoVencimiento,
} from '../lib/mecanica'
import { comprimirImagen, subirBlob } from '../lib/image'
import { useToast } from '../lib/toast'
import { useIsMobile } from '../lib/useMedia'
import { formatMonto, parseMonto } from '../lib/monto'
import { useConfirm } from '../lib/confirm'
import { FotoModal } from '../components/FotoModal'
import { BottomSheet } from '../components/BottomSheet'
import { Fab } from '../components/Fab'
import { Chips } from '../components/Chips'
import { MontoInput } from '../components/MontoInput'
import { FotoInput } from '../components/FotoInput'
import { ItemCard, ItemMeta } from '../components/ItemCard'
import { Card, Empty, Loading, Patente, TableWrap } from '../components/Ui'

type Subtab = 'alarmas' | 'historial'

type Props = {
  subtabInicial?: Subtab
  subtabKey?: number
}

const AVISO_BASE = [7, 15, 30, 60]

const TIPOS_VENC_CHIPS = TIPOS_VENCIMIENTO.map((t) => ({
  value: t.value,
  label: t.label,
  color: t.color,
}))

const TIPOS_MANT_CHIPS = TIPOS_MANTENCION.map((t) => ({
  value: t.value,
  label: t.label,
  color: t.color,
}))

export function Mecanica({ subtabInicial, subtabKey }: Props) {
  const toast = useToast()
  const confirm = useConfirm()
  const isMobile = useIsMobile()
  const [hoyStr] = useState(() => hoy())

  // ---- subtab activo (sincronizado si se navega desde Resumen → Alertas)
  const [subtab, setSubtab] = useState<Subtab>(subtabInicial ?? 'alarmas')
  const [lastSubtabKey, setLastSubtabKey] = useState<number | undefined>(subtabKey)
  if (subtabKey !== undefined && subtabKey !== lastSubtabKey) {
    setLastSubtabKey(subtabKey)
    if (subtabInicial) setSubtab(subtabInicial)
  }

  // ---- filtros compartidos y por subtab
  const [fVehiculo, setFVehiculo] = useState('')
  const [soloPendientes, setSoloPendientes] = useState(true)
  const [fTipoMant, setFTipoMant] = useState('')

  // ---- queries
  const vehiculos = usePinQuery(api.vehiculos.list)
  const alertas = usePinQuery(api.vencimientos.alertasResumen, { hoy: hoyStr })
  const vencimientos = usePinQuery(api.vencimientos.list, {
    vehiculoId: fVehiculo ? (fVehiculo as Id<'vehiculos'>) : undefined,
    soloPendientes,
    hoy: hoyStr,
  })
  const mantenciones = usePinQuery(api.mantenciones.list, {
    vehiculoId: fVehiculo ? (fVehiculo as Id<'vehiculos'>) : undefined,
    tipo: fTipoMant ? (fTipoMant as TipoMantencion) : undefined,
  })

  // ---- mutations
  const crearVenc = usePinMutation(api.vencimientos.create)
  const actualizarVenc = usePinMutation(api.vencimientos.update)
  const renovarVenc = usePinMutation(api.vencimientos.renovar)
  const eliminarVenc = usePinMutation(api.vencimientos.remove)

  const crearMant = usePinMutation(api.mantenciones.create)
  const actualizarMant = usePinMutation(api.mantenciones.update)
  const eliminarMant = usePinMutation(api.mantenciones.remove)
  const generarUploadUrl = usePinMutation(api.mantenciones.generateUploadUrl)
  const descartarFoto = usePinMutation(api.mantenciones.descartarFoto)

  // ---- estado modal foto
  const [fotoAbierta, setFotoAbierta] = useState<string | null>(null)

  // ---- estado formulario vencimiento (crear / editar)
  const [vencOpen, setVencOpen] = useState(false)
  const [vEditId, setVEditId] = useState<Id<'vencimientos'> | null>(null)
  const [vVehiculoId, setVVehiculoId] = useState('')
  const [vTipo, setVTipo] = useState<TipoVencimiento>('permiso_circulacion')
  const [vTitulo, setVTitulo] = useState('')
  const [vFecha, setVFecha] = useState(hoyStr)
  const [vAvisar, setVAvisar] = useState(30)
  const [vNotas, setVNotas] = useState('')
  const [vGuardando, setVGuardando] = useState(false)

  // ---- estado formulario renovar vencimiento
  type VencItem = NonNullable<typeof vencimientos>[number]
  type MantItem = NonNullable<typeof mantenciones>[number]
  const [renovando, setRenovando] = useState<VencItem | null>(null)
  const [renFecha, setRenFecha] = useState('')
  const [renNotas, setRenNotas] = useState('')
  const [renGuardando, setRenGuardando] = useState(false)

  // ---- estado formulario mantención (crear / editar)
  const [mantOpen, setMantOpen] = useState(false)
  const [mEditId, setMEditId] = useState<Id<'mantenciones'> | null>(null)
  const [mVehiculoId, setMVehiculoId] = useState('')
  const [mTipo, setMTipo] = useState<TipoMantencion>('cambio_aceite')
  const [mDesc, setMDesc] = useState('')
  const [mFecha, setMFecha] = useState(hoyStr)
  const [mKm, setMKm] = useState('')
  const [mCosto, setMCosto] = useState('')
  const [mTaller, setMTaller] = useState('')
  const [mProxKm, setMProxKm] = useState('')
  const [mProxFecha, setMProxFecha] = useState('')
  const [mNotas, setMNotas] = useState('')
  const [mFoto, setMFoto] = useState<{ blob: Blob; url: string } | null>(null)
  const [mFotoExistente, setMFotoExistente] = useState<string | null>(null)
  const [mFotoQuitar, setMFotoQuitar] = useState(false)
  const [mProcesandoFoto, setMProcesandoFoto] = useState(false)
  const [mGuardando, setMGuardando] = useState<false | 'foto' | 'datos'>(false)

  const activos = (vehiculos ?? []).filter((v) => v.activo)
  const esCambioAceite = mTipo === 'cambio_aceite'
  const kmActualNum = mKm.trim() ? parseMonto(mKm) : undefined

  const vehiculosParaSelect = (actualId: string) =>
    (vehiculos ?? []).filter((v) => v.activo || (actualId !== '' && v._id === actualId))

  const vehiculoFilterOpts = [
    { value: '', label: 'Todos' },
    ...activos.map((v) => ({ value: v._id as string, label: v.patente })),
  ]

  // ---- handlers vencimientos
  const abrirNuevoVenc = () => {
    setVEditId(null)
    setVVehiculoId(fVehiculo || (activos.length === 1 ? (activos[0]._id as string) : ''))
    setVTipo('permiso_circulacion')
    setVTitulo('')
    setVFecha(hoyStr)
    setVAvisar(tipoVencInfo('permiso_circulacion').defaultDiasAntes)
    setVNotas('')
    setVencOpen(true)
  }

  const abrirEditarVenc = (v: VencItem) => {
    setVEditId(v._id)
    setVVehiculoId(v.vehiculoId)
    setVTipo(v.tipo)
    setVTitulo(v.titulo ?? '')
    setVFecha(v.fechaVencimiento)
    setVAvisar(v.avisarDiasAntes)
    setVNotas(v.notas ?? '')
    setVencOpen(true)
  }

  const cerrarVenc = useCallback(() => {
    if (vGuardando) return
    setVencOpen(false)
  }, [vGuardando])

  const onTipoVencChange = (t: TipoVencimiento) => {
    setVTipo(t)
    if (!vEditId) {
      setVAvisar(tipoVencInfo(t).defaultDiasAntes)
    }
  }

  const onSubmitVenc = async (e: FormEvent) => {
    e.preventDefault()
    if (vGuardando) return
    if (!vVehiculoId) {
      toast('Elige el vehículo', 'error')
      return
    }
    if (vTipo === 'otro' && !vTitulo.trim()) {
      toast('Ingresa un título para el vencimiento', 'error')
      return
    }
    if (!vFecha) {
      toast('Ingresa la fecha de vencimiento', 'error')
      return
    }
    setVGuardando(true)
    try {
      if (vEditId) {
        await actualizarVenc({
          id: vEditId,
          vehiculoId: vVehiculoId as Id<'vehiculos'>,
          tipo: vTipo,
          titulo: vTitulo.trim(),
          fechaVencimiento: vFecha,
          avisarDiasAntes: vAvisar,
          notas: vNotas.trim(),
        })
        toast('Vencimiento actualizado')
      } else {
        await crearVenc({
          vehiculoId: vVehiculoId as Id<'vehiculos'>,
          tipo: vTipo,
          titulo: vTitulo.trim() || undefined,
          fechaVencimiento: vFecha,
          avisarDiasAntes: vAvisar,
          notas: vNotas.trim() || undefined,
        })
        toast('Vencimiento registrado')
      }
      setVencOpen(false)
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setVGuardando(false)
    }
  }

  const abrirRenovar = (v: VencItem) => {
    setRenovando(v)
    setRenFecha(sumarUnAnio(v.fechaVencimiento))
    setRenNotas(v.notas ?? '')
  }

  const cerrarRenovar = useCallback(() => {
    if (renGuardando) return
    setRenovando(null)
  }, [renGuardando])

  const onSubmitRenovar = async (e: FormEvent) => {
    e.preventDefault()
    if (!renovando || renGuardando) return
    if (!renFecha) {
      toast('Ingresa la nueva fecha de vencimiento', 'error')
      return
    }
    setRenGuardando(true)
    try {
      await renovarVenc({
        id: renovando._id,
        nuevaFechaVencimiento: renFecha,
        notas: renNotas.trim() || undefined,
      })
      toast('Vencimiento renovado')
      setRenovando(null)
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setRenGuardando(false)
    }
  }

  const toggleCompletadoVenc = async (v: VencItem) => {
    try {
      await actualizarVenc({ id: v._id, completado: !v.completado })
      toast(v.completado ? 'Vencimiento reabierto' : 'Marcado como cumplido')
    } catch (err) {
      toast(errMsg(err), 'error')
    }
  }

  const onEliminarVenc = async (v: VencItem) => {
    const ok = await confirm({
      title: 'Eliminar vencimiento',
      message: `Se eliminará "${vencimientoNombre(v.tipo, v.titulo)}" de ${v.vehiculo.patente}. Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar',
      danger: true,
    })
    if (!ok) return
    try {
      await eliminarVenc({ id: v._id })
      toast('Vencimiento eliminado')
    } catch (err) {
      toast(errMsg(err), 'error')
    }
  }

  // ---- handlers mantenciones
  const limpiarFotoMant = useCallback(() => {
    setMFoto((f) => {
      if (f) URL.revokeObjectURL(f.url)
      return null
    })
  }, [])

  const onFotoMantFile = async (file: File) => {
    setMProcesandoFoto(true)
    try {
      const blob = await comprimirImagen(file)
      limpiarFotoMant()
      setMFoto({ blob, url: URL.createObjectURL(blob) })
      setMFotoQuitar(false)
    } catch (err) {
      toast(errMsg(err), 'error')
      limpiarFotoMant()
    } finally {
      setMProcesandoFoto(false)
    }
  }

  const abrirNuevaMant = () => {
    setMEditId(null)
    setMVehiculoId(fVehiculo || (activos.length === 1 ? (activos[0]._id as string) : ''))
    setMTipo('cambio_aceite')
    setMDesc('')
    setMFecha(hoy())
    setMKm('')
    setMCosto('')
    setMTaller('')
    setMProxKm('')
    setMProxFecha('')
    setMNotas('')
    limpiarFotoMant()
    setMFotoExistente(null)
    setMFotoQuitar(false)
    setMantOpen(true)
  }

  const abrirEditarMant = (m: MantItem) => {
    setMEditId(m._id)
    setMVehiculoId(m.vehiculoId)
    setMTipo(m.tipo)
    setMDesc(m.descripcion)
    setMFecha(m.fecha)
    setMKm(m.kilometraje !== undefined ? String(m.kilometraje) : '')
    setMCosto(m.costo !== undefined ? String(m.costo) : '')
    setMTaller(m.taller ?? '')
    setMProxKm(m.proximoKm !== undefined ? String(m.proximoKm) : '')
    setMProxFecha(m.proximaFecha ?? '')
    setMNotas(m.notas ?? '')
    limpiarFotoMant()
    setMFotoExistente(m.fotoUrl ?? null)
    setMFotoQuitar(false)
    setMantOpen(true)
  }

  const cerrarMant = useCallback(() => {
    if (mGuardando) return
    setMantOpen(false)
  }, [mGuardando])

  const onSubmitMant = async (e: FormEvent) => {
    e.preventDefault()
    if (mGuardando) return
    if (!mVehiculoId) {
      toast('Elige el vehículo', 'error')
      return
    }
    if (!mDesc.trim()) {
      toast('Ingresa una descripción del trabajo', 'error')
      return
    }
    if (!mFecha) {
      toast('Ingresa la fecha', 'error')
      return
    }

    const kmNum = mKm.trim() ? parseMonto(mKm) : undefined
    const costoNum = mCosto.trim() ? parseMonto(mCosto) : undefined
    const proxKmNum = mProxKm.trim() ? parseMonto(mProxKm) : undefined
    if (esCambioAceite) {
      if (kmNum === undefined) {
        toast('Ingresa el kilometraje actual del vehículo', 'error')
        return
      }
      if (proxKmNum === undefined) {
        toast('Ingresa en qué kilometraje toca el próximo cambio', 'error')
        return
      }
    }
    if (kmNum !== undefined && proxKmNum !== undefined && proxKmNum <= kmNum) {
      toast('El próximo cambio debe ser mayor al kilometraje actual', 'error')
      return
    }

    let uploadedFotoId: Id<'_storage'> | undefined
    try {
      if (mFoto) {
        setMGuardando('foto')
        const url = await generarUploadUrl()
        uploadedFotoId = (await subirBlob(url, mFoto.blob)) as Id<'_storage'>
      }
      setMGuardando('datos')
      if (mEditId) {
        await actualizarMant({
          id: mEditId,
          vehiculoId: mVehiculoId as Id<'vehiculos'>,
          fecha: mFecha,
          tipo: mTipo,
          descripcion: mDesc.trim(),
          kilometraje: kmNum ?? null,
          costo: costoNum ?? null,
          taller: mTaller.trim() || null,
          proximoKm: proxKmNum ?? null,
          proximaFecha: mProxFecha || null,
          fotoId: uploadedFotoId ?? (mFotoQuitar ? null : undefined),
          notas: mNotas.trim() || null,
        })
        toast('Registro actualizado')
      } else {
        await crearMant({
          vehiculoId: mVehiculoId as Id<'vehiculos'>,
          fecha: mFecha,
          tipo: mTipo,
          descripcion: mDesc.trim(),
          kilometraje: kmNum,
          costo: costoNum,
          taller: mTaller.trim() || undefined,
          proximoKm: proxKmNum,
          proximaFecha: mProxFecha || undefined,
          fotoId: uploadedFotoId,
          notas: mNotas.trim() || undefined,
        })
        toast('Mantención registrada')
      }
      limpiarFotoMant()
      setMFotoExistente(null)
      setMFotoQuitar(false)
      setMantOpen(false)
    } catch (err) {
      toast(errMsg(err), 'error')
      if (uploadedFotoId) descartarFoto({ fotoId: uploadedFotoId }).catch(() => {})
    } finally {
      setMGuardando(false)
    }
  }

  const onEliminarMant = async (m: MantItem) => {
    const ok = await confirm({
      title: 'Eliminar registro mecánico',
      message: `Se eliminará "${m.descripcion}" (${m.vehiculo.patente}) y su foto adjunta. Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar',
      danger: true,
    })
    if (!ok) return
    try {
      await eliminarMant({ id: m._id })
      toast('Registro eliminado')
    } catch (err) {
      toast(errMsg(err), 'error')
    }
  }

  // ---- derivados
  const vencidosLista = (vencimientos ?? []).filter((v) => v.estado === 'vencido').length
  const porVencerLista = (vencimientos ?? []).filter((v) => v.estado === 'por_vencer').length
  const totalInvertido = (mantenciones ?? []).reduce((s, m) => s + (m.costo ?? 0), 0)

  const avisoOpciones = (AVISO_BASE.includes(vAvisar) ? AVISO_BASE : [...AVISO_BASE, vAvisar].sort((a, b) => a - b)).map(
    (d) => ({ value: String(d), label: `${d} días` }),
  )

  const vehsVenc = vehiculosParaSelect(vVehiculoId)
  const usarChipsVehVenc = vehsVenc.length > 0 && vehsVenc.length <= 8

  const vehsMant = vehiculosParaSelect(mVehiculoId)
  const usarChipsVehMant = vehsMant.length > 0 && vehsMant.length <= 8

  const labelGuardarMant =
    mGuardando === 'foto'
      ? 'Subiendo foto…'
      : mGuardando === 'datos'
        ? 'Guardando…'
        : mEditId
          ? 'Guardar cambios'
          : 'Guardar mantención'

  return (
    <>
      <div className="segmented" role="tablist" aria-label="Secciones de taller">
        <button
          type="button"
          role="tab"
          aria-selected={subtab === 'alarmas'}
          className={'segmented-btn' + (subtab === 'alarmas' ? ' active' : '')}
          onClick={() => setSubtab('alarmas')}
        >
          <span>Alarmas y vencimientos</span>
          {alertas && alertas.totalAlertas > 0 && (
            <span className={'segmented-badge ' + (alertas.vencidos > 0 ? 'danger' : 'warn')}>
              {alertas.totalAlertas}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subtab === 'historial'}
          className={'segmented-btn' + (subtab === 'historial' ? ' active' : '')}
          onClick={() => setSubtab('historial')}
        >
          <span>Historial mecánico</span>
        </button>
      </div>

      {activos.length > 0 && (
        <div className="filter-stack">
          <Chips
            ariaLabel="Filtrar por vehículo"
            layout="scroll"
            options={vehiculoFilterOpts}
            value={fVehiculo}
            onChange={setFVehiculo}
          />
        </div>
      )}

      {subtab === 'alarmas' ? (
        <Card
          title="Alarmas y vencimientos"
          right={
            vencimientos && vencimientos.length > 0 ? (
              <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
                {vencimientos.length} registro{vencimientos.length === 1 ? '' : 's'}
              </span>
            ) : null
          }
        >
          <div className="filter-stack">
            <Chips
              ariaLabel="Estado de vencimientos"
              options={[
                { value: 'pendientes', label: 'Pendientes' },
                { value: 'todos', label: 'Todos (incluye cumplidos)' },
              ]}
              value={soloPendientes ? 'pendientes' : 'todos'}
              onChange={(val) => setSoloPendientes(val === 'pendientes')}
            />
            {(vencidosLista > 0 || porVencerLista > 0) && (
              <div className="alert-strip" role="status">
                {vencidosLista > 0 && (
                  <span className="badge badge-red">
                    {vencidosLista} vencido{vencidosLista === 1 ? '' : 's'}
                  </span>
                )}
                {porVencerLista > 0 && <span className="badge badge-amber">{porVencerLista} por vencer</span>}
              </div>
            )}
          </div>

          {vencimientos === undefined ? (
            <Loading />
          ) : vencimientos.length === 0 ? (
            <Empty
              icon="🔔"
              hint={
                fVehiculo || soloPendientes
                  ? 'Prueba viendo todos los vehículos o toca + para agregar una alarma.'
                  : 'Toca + para registrar permiso de circulación, revisión técnica, SOAP o seguro.'
              }
            >
              {soloPendientes ? 'Sin vencimientos pendientes' : 'Sin vencimientos registrados'}
            </Empty>
          ) : isMobile ? (
            <div className="item-list">
              {vencimientos.map((v) => {
                const info = tipoVencInfo(v.tipo)
                return (
                  <ItemCard
                    key={v._id}
                    muted={v.completado}
                    title={
                      <div className="item-title-stack">
                        <div className="item-amount-row">
                          <Patente p={v.vehiculo.patente} />
                          <span className={'badge ' + info.badge}>{info.label}</span>
                        </div>
                        <span className="item-name">{vencimientoNombre(v.tipo, v.titulo)}</span>
                      </div>
                    }
                    right={
                      <span className={'badge ' + estadoVencBadge(v.estado)}>
                        {diasTexto(v.diasRestantes, v.completado)}
                      </span>
                    }
                    actions={
                      <>
                        <button
                          type="button"
                          className={'btn btn-sm' + (v.completado ? '' : ' btn-green')}
                          onClick={() => abrirRenovar(v)}
                        >
                          Renovar
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => toggleCompletadoVenc(v)}>
                          {v.completado ? 'Reabrir' : 'Cumplido'}
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => abrirEditarVenc(v)}>
                          Editar
                        </button>
                        <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminarVenc(v)}>
                          Eliminar
                        </button>
                      </>
                    }
                  >
                    <ItemMeta>
                      <span>Vence {fecha(v.fechaVencimiento)}</span>
                      <span>Aviso {v.avisarDiasAntes}d antes</span>
                      <span>{v.dueno.nombre}</span>
                    </ItemMeta>
                    {v.notas && <div className="item-desc">{v.notas}</div>}
                  </ItemCard>
                )
              })}
            </div>
          ) : (
            <TableWrap>
              <table>
                <thead>
                  <tr>
                    <th>Patente</th>
                    <th>Documento / alarma</th>
                    <th>Vencimiento</th>
                    <th>Estado</th>
                    <th>Aviso</th>
                    <th>Notas</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {vencimientos.map((v) => {
                    const info = tipoVencInfo(v.tipo)
                    return (
                      <tr key={v._id} style={{ opacity: v.completado ? 0.6 : 1 }}>
                        <td>
                          <Patente p={v.vehiculo.patente} />
                        </td>
                        <td className="wrap-text">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span className="strong">{vencimientoNombre(v.tipo, v.titulo)}</span>
                            <span className={'badge ' + info.badge}>{info.label}</span>
                          </div>
                          <div className="muted" style={{ fontSize: 12 }}>
                            {v.dueno.nombre}
                          </div>
                        </td>
                        <td>{fecha(v.fechaVencimiento)}</td>
                        <td>
                          <span className={'badge ' + estadoVencBadge(v.estado)}>
                            {diasTexto(v.diasRestantes, v.completado)}
                          </span>
                        </td>
                        <td className="muted">{v.avisarDiasAntes} días</td>
                        <td className="wrap-text muted">{v.notas || '—'}</td>
                        <td>
                          <div className="actions-cell">
                            <button
                              type="button"
                              className={'btn btn-sm' + (v.completado ? '' : ' btn-green')}
                              onClick={() => abrirRenovar(v)}
                            >
                              Renovar
                            </button>
                            <button type="button" className="btn btn-sm" onClick={() => toggleCompletadoVenc(v)}>
                              {v.completado ? 'Reabrir' : 'Cumplido'}
                            </button>
                            <button type="button" className="btn btn-sm" onClick={() => abrirEditarVenc(v)}>
                              Editar
                            </button>
                            <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminarVenc(v)}>
                              Eliminar
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      ) : (
        <Card
          title="Historial mecánico"
          right={
            mantenciones && mantenciones.length > 0 ? (
              <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
                {mantenciones.length} trabajo{mantenciones.length === 1 ? '' : 's'}
                {totalInvertido > 0 ? ' · ' + clp(totalInvertido) : ''}
              </span>
            ) : null
          }
        >
          <div className="filter-stack">
            <div className="filter-row">
              <select
                id="f-tipo-mant"
                value={fTipoMant}
                onChange={(e) => setFTipoMant(e.target.value)}
                aria-label="Filtrar por tipo de trabajo"
              >
                <option value="">Tipo: todos</option>
                {TIPOS_MANTENCION.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {mantenciones === undefined ? (
            <Loading />
          ) : mantenciones.length === 0 ? (
            <Empty
              icon="🔧"
              hint={
                fVehiculo || fTipoMant
                  ? 'Prueba cambiando los filtros o toca + para registrar un trabajo.'
                  : 'Toca + para registrar cambios de aceite, frenos, neumáticos o reparaciones.'
              }
            >
              {fVehiculo || fTipoMant ? 'Sin registros con estos filtros' : 'Sin mantenciones registradas'}
            </Empty>
          ) : isMobile ? (
            <div className="item-list">
              {mantenciones.map((m) => {
                const info = tipoMantInfo(m.tipo)
                const proxParts = [
                  m.proximoKm !== undefined ? kmTexto(m.proximoKm) : null,
                  m.proximaFecha ? fecha(m.proximaFecha) : null,
                ].filter(Boolean)
                return (
                  <ItemCard
                    key={m._id}
                    title={
                      <div className="item-title-stack">
                        <div className="item-amount-row">
                          <Patente p={m.vehiculo.patente} />
                          <span className={'badge ' + info.badge}>{info.label}</span>
                        </div>
                        <span className="item-name">{m.descripcion}</span>
                      </div>
                    }
                    right={
                      m.costo !== undefined && m.costo > 0 ? (
                        <span className="item-amount-sm">{clp(m.costo)}</span>
                      ) : (
                        <span className="muted" style={{ fontSize: 12 }}>
                          {fecha(m.fecha)}
                        </span>
                      )
                    }
                    actions={
                      <>
                        <button type="button" className="btn btn-sm" onClick={() => abrirEditarMant(m)}>
                          Editar
                        </button>
                        <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminarMant(m)}>
                          Eliminar
                        </button>
                      </>
                    }
                  >
                    <div className="item-body">
                      <div className="item-body-text">
                        <ItemMeta>
                          <span>{fecha(m.fecha)}</span>
                          {m.kilometraje !== undefined && <span>{kmTexto(m.kilometraje)}</span>}
                          {m.taller && <span>{m.taller}</span>}
                          <span>{m.dueno.nombre}</span>
                        </ItemMeta>
                        {proxParts.length > 0 && <div className="item-next">Próximo: {proxParts.join(' · ')}</div>}
                        {m.notas && <div className="item-desc">{m.notas}</div>}
                      </div>
                      {m.fotoUrl && (
                        <button
                          type="button"
                          className="thumb-btn"
                          onClick={() => setFotoAbierta(m.fotoUrl)}
                          aria-label="Ver foto de boleta u orden de trabajo"
                        >
                          <img className="thumb" src={m.fotoUrl} alt="" loading="lazy" />
                        </button>
                      )}
                    </div>
                  </ItemCard>
                )
              })}
            </div>
          ) : (
            <TableWrap>
              <table>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Patente</th>
                    <th>Tipo</th>
                    <th>Descripción</th>
                    <th className="num">Km</th>
                    <th>Taller</th>
                    <th>Próximo</th>
                    <th className="num">Costo</th>
                    <th>Foto</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {mantenciones.map((m) => {
                    const info = tipoMantInfo(m.tipo)
                    const proxParts = [
                      m.proximoKm !== undefined ? kmTexto(m.proximoKm) : null,
                      m.proximaFecha ? fecha(m.proximaFecha) : null,
                    ].filter(Boolean)
                    return (
                      <tr key={m._id}>
                        <td>{fecha(m.fecha)}</td>
                        <td>
                          <Patente p={m.vehiculo.patente} />
                        </td>
                        <td>
                          <span className={'badge ' + info.badge}>{info.label}</span>
                        </td>
                        <td className="wrap-text">
                          <div className="strong">{m.descripcion}</div>
                          {m.notas && (
                            <div className="muted" style={{ fontSize: 12 }}>
                              {m.notas}
                            </div>
                          )}
                        </td>
                        <td className="num">{m.kilometraje !== undefined ? kmTexto(m.kilometraje) : '—'}</td>
                        <td className="muted">{m.taller || '—'}</td>
                        <td className="muted">{proxParts.length > 0 ? proxParts.join(' · ') : '—'}</td>
                        <td className="num strong">{m.costo !== undefined && m.costo > 0 ? clp(m.costo) : '—'}</td>
                        <td>
                          {m.fotoUrl ? (
                            <button
                              type="button"
                              className="thumb-btn"
                              onClick={() => setFotoAbierta(m.fotoUrl)}
                              aria-label="Ver foto de boleta u orden de trabajo"
                            >
                              <img className="thumb" src={m.fotoUrl} alt="" loading="lazy" />
                            </button>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          <div className="actions-cell">
                            <button type="button" className="btn btn-sm" onClick={() => abrirEditarMant(m)}>
                              Editar
                            </button>
                            <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminarMant(m)}>
                              Eliminar
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      )}

      <Fab
        onClick={subtab === 'alarmas' ? abrirNuevoVenc : abrirNuevaMant}
        label={subtab === 'alarmas' ? 'Agregar vencimiento' : 'Registrar mantención'}
      />

      {/* BottomSheet: Crear / editar vencimiento */}
      <BottomSheet
        open={vencOpen}
        onClose={cerrarVenc}
        title={vEditId ? 'Editar vencimiento' : 'Nuevo vencimiento'}
        footer={
          <button
            className="btn btn-primary btn-lg btn-block"
            type="submit"
            form="form-vencimiento"
            disabled={vGuardando}
            aria-busy={vGuardando}
          >
            {vGuardando && <span className="spinner" aria-hidden="true" />}
            {vGuardando ? 'Guardando…' : vEditId ? 'Guardar cambios' : 'Guardar vencimiento'}
          </button>
        }
      >
        <form id="form-vencimiento" onSubmit={onSubmitVenc}>
          <div className="field">
            <label htmlFor={usarChipsVehVenc ? undefined : 'v-vehiculo'}>Vehículo</label>
            {vehiculos === undefined ? (
              <Loading rows={1} />
            ) : vehsVenc.length === 0 ? (
              <p className="hint">Primero agrega un vehículo en la pestaña Vehículos.</p>
            ) : usarChipsVehVenc ? (
              <Chips
                ariaLabel="Vehículo"
                size="lg"
                options={vehsVenc.map((v) => ({ value: v._id as string, label: v.patente, sub: v.dueno.nombre }))}
                value={vVehiculoId || null}
                onChange={setVVehiculoId}
              />
            ) : (
              <select id="v-vehiculo" value={vVehiculoId} onChange={(e) => setVVehiculoId(e.target.value)} required>
                <option value="">Seleccionar</option>
                {vehsVenc.map((v) => (
                  <option key={v._id} value={v._id}>
                    {v.patente} — {v.dueno.nombre}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="field">
            <label>Tipo de vencimiento</label>
            <Chips ariaLabel="Tipo de vencimiento" options={TIPOS_VENC_CHIPS} value={vTipo} onChange={onTipoVencChange} />
          </div>

          <div className="field">
            <label htmlFor="v-titulo">{vTipo === 'otro' ? 'Título' : 'Detalle / compañía (opcional)'}</label>
            <input
              id="v-titulo"
              value={vTitulo}
              onChange={(e) => setVTitulo(e.target.value)}
              placeholder={vTipo === 'otro' ? 'Ej: Extintor, botiquín, TAG' : 'Ej: Seguro HDI, Planta Maipú'}
              required={vTipo === 'otro'}
            />
          </div>

          <div className="field">
            <label htmlFor="v-fecha">Fecha de vencimiento</label>
            <input id="v-fecha" type="date" value={vFecha} onChange={(e) => setVFecha(e.target.value)} required />
          </div>

          <div className="field">
            <label>Avisar con anticipación</label>
            <Chips
              ariaLabel="Avisar días antes"
              options={avisoOpciones}
              value={String(vAvisar)}
              onChange={(val) => setVAvisar(Number(val))}
            />
          </div>

          <div className="field">
            <label htmlFor="v-notas">Notas (opcional)</label>
            <textarea
              id="v-notas"
              rows={2}
              value={vNotas}
              onChange={(e) => setVNotas(e.target.value)}
              placeholder="Ej: N° de póliza, observaciones"
            />
          </div>
        </form>
      </BottomSheet>

      {/* BottomSheet: Renovar vencimiento (+1 año rápido) */}
      <BottomSheet
        open={Boolean(renovando)}
        onClose={cerrarRenovar}
        title="Renovar vencimiento"
        footer={
          <button
            className="btn btn-green btn-lg btn-block"
            type="submit"
            form="form-renovar"
            disabled={renGuardando}
            aria-busy={renGuardando}
          >
            {renGuardando && <span className="spinner" aria-hidden="true" />}
            {renGuardando ? 'Renovando…' : 'Confirmar renovación'}
          </button>
        }
      >
        {renovando && (
          <form id="form-renovar" onSubmit={onSubmitRenovar}>
            <div className="renovar-box">
              <div className="item-amount-row">
                <Patente p={renovando.vehiculo.patente} />
                <span className="strong">{vencimientoNombre(renovando.tipo, renovando.titulo)}</span>
              </div>
              <span className="muted" style={{ fontSize: 12 }}>
                Vencimiento actual: {fecha(renovando.fechaVencimiento)}
              </span>
            </div>

            <div className="field">
              <label htmlFor="ren-fecha">Nueva fecha de vencimiento</label>
              <input id="ren-fecha" type="date" value={renFecha} onChange={(e) => setRenFecha(e.target.value)} required />
              <div className="quick-row">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setRenFecha(sumarUnAnio(renovando.fechaVencimiento))}
                >
                  +1 año desde vencimiento
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setRenFecha(sumarUnAnio(hoyStr))}>
                  +1 año desde hoy
                </button>
              </div>
            </div>

            <div className="field">
              <label htmlFor="ren-notas">Notas (opcional)</label>
              <textarea
                id="ren-notas"
                rows={2}
                value={renNotas}
                onChange={(e) => setRenNotas(e.target.value)}
                placeholder="Ej: Pagado online, nueva póliza"
              />
            </div>
          </form>
        )}
      </BottomSheet>

      {/* BottomSheet: Crear / editar mantención */}
      <BottomSheet
        open={mantOpen}
        onClose={cerrarMant}
        title={mEditId ? 'Editar mantención' : 'Registrar mantención'}
        footer={
          <button
            className="btn btn-primary btn-lg btn-block"
            type="submit"
            form="form-mantencion"
            disabled={Boolean(mGuardando) || mProcesandoFoto}
            aria-busy={Boolean(mGuardando)}
          >
            {mGuardando && <span className="spinner" aria-hidden="true" />}
            {labelGuardarMant}
          </button>
        }
      >
        <form id="form-mantencion" onSubmit={onSubmitMant}>
          <div className="field">
            <label htmlFor={usarChipsVehMant ? undefined : 'm-vehiculo'}>Vehículo</label>
            {vehiculos === undefined ? (
              <Loading rows={1} />
            ) : vehsMant.length === 0 ? (
              <p className="hint">Primero agrega un vehículo en la pestaña Vehículos.</p>
            ) : usarChipsVehMant ? (
              <Chips
                ariaLabel="Vehículo"
                size="lg"
                options={vehsMant.map((v) => ({ value: v._id as string, label: v.patente, sub: v.dueno.nombre }))}
                value={mVehiculoId || null}
                onChange={setMVehiculoId}
              />
            ) : (
              <select id="m-vehiculo" value={mVehiculoId} onChange={(e) => setMVehiculoId(e.target.value)} required>
                <option value="">Seleccionar</option>
                {vehsMant.map((v) => (
                  <option key={v._id} value={v._id}>
                    {v.patente} — {v.dueno.nombre}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="field">
            <label>Tipo de trabajo</label>
            <Chips ariaLabel="Tipo de trabajo" options={TIPOS_MANT_CHIPS} value={mTipo} onChange={setMTipo} />
          </div>

          <div className="field">
            <label htmlFor="m-desc">Descripción</label>
            <input
              id="m-desc"
              value={mDesc}
              onChange={(e) => setMDesc(e.target.value)}
              placeholder="Ej: Cambio de aceite 5W-30 + filtro"
              required
            />
          </div>

          <div className="row">
            <div className="field">
              <label htmlFor="m-fecha">Fecha</label>
              <input id="m-fecha" type="date" value={mFecha} onChange={(e) => setMFecha(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="m-km">{esCambioAceite ? 'Kilometraje actual' : 'Kilometraje (opcional)'}</label>
              <input
                id="m-km"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={formatMonto(mKm)}
                onChange={(e) => setMKm(e.target.value.replace(/\D/g, '').slice(0, 7))}
                placeholder="Ej: 85.000"
                required={esCambioAceite}
              />
            </div>
          </div>

          <div className="row">
            <div className="field">
              <label htmlFor="m-costo">Costo CLP (opcional)</label>
              <MontoInput id="m-costo" value={mCosto} onChange={setMCosto} placeholder="0" />
            </div>
            <div className="field">
              <label htmlFor="m-taller">Taller / mecánico (opcional)</label>
              <input
                id="m-taller"
                value={mTaller}
                onChange={(e) => setMTaller(e.target.value)}
                placeholder="Ej: Taller Don Pedro"
              />
            </div>
          </div>

          <div className="row">
            <div className="field">
              <label htmlFor="m-prox-km">{esCambioAceite ? 'Próximo cambio (km)' : 'Próximo servicio (km)'}</label>
              <input
                id="m-prox-km"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={formatMonto(mProxKm)}
                onChange={(e) => setMProxKm(e.target.value.replace(/\D/g, '').slice(0, 7))}
                placeholder="Ej: 95.000"
                required={esCambioAceite}
              />
              {esCambioAceite && kmActualNum !== undefined && (
                <div className="chips" style={{ marginTop: 6 }}>
                  {[5000, 10000].map((d) => (
                    <button
                      key={d}
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setMProxKm(String(kmActualNum + d))}
                    >
                      +{d.toLocaleString('es-CL')} km
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="field">
              <label htmlFor="m-prox-fecha">Próxima fecha (opcional)</label>
              <input id="m-prox-fecha" type="date" value={mProxFecha} onChange={(e) => setMProxFecha(e.target.value)} />
            </div>
          </div>

          <div className="field">
            <label htmlFor="m-foto">Boleta / orden de trabajo</label>
            {mFotoExistente && !mFotoQuitar && !mFoto ? (
              <div className="foto-preview-box">
                <img className="foto-preview-lg" src={mFotoExistente} alt="Foto actual del respaldo" />
                <div className="foto-preview-actions">
                  <span className="muted">Foto guardada</span>
                  <button type="button" className="btn btn-sm" onClick={() => setFotoAbierta(mFotoExistente)}>
                    Ver
                  </button>
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => setMFotoQuitar(true)}>
                    Quitar / cambiar
                  </button>
                </div>
              </div>
            ) : (
              <FotoInput
                id="m-foto"
                foto={mFoto}
                procesando={mProcesandoFoto}
                onFile={onFotoMantFile}
                onClear={limpiarFotoMant}
              />
            )}
          </div>

          <div className="field">
            <label htmlFor="m-notas">Notas (opcional)</label>
            <textarea
              id="m-notas"
              rows={2}
              value={mNotas}
              onChange={(e) => setMNotas(e.target.value)}
              placeholder="Ej: Repuestos usados, garantía, observaciones"
            />
          </div>
        </form>
      </BottomSheet>

      <FotoModal url={fotoAbierta} onClose={() => setFotoAbierta(null)} />
    </>
  )
}
