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
import { formatMonto, parseMonto } from '../lib/monto'
import { useConfirm } from '../lib/confirm'
import { FotoModal } from '../components/FotoModal'
import { BottomSheet } from '../components/BottomSheet'
import { MasOpciones } from '../components/MasOpciones'
import { Chips } from '../components/Chips'
import { MontoInput } from '../components/MontoInput'
import { FotoInput } from '../components/FotoInput'
import { Empty, Loading, Patente } from '../components/Ui'
import { EMPRESA, EMPRESA_LABEL, opcionesPersonas, textoRegistro } from '../lib/personas'
import { usePin } from '../lib/pin'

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
  const [hoyStr] = useState(() => hoy())
  const { perfil } = usePin()
  // Una sola línea: quién registró y, si pagó una persona (lo normal es la empresa), quién
  const registroMant = (m: { registradoPor?: string; pagador?: { persona: string } | null }) =>
    textoRegistro({ registro: m.registradoPor, verbo: 'Pagó', quien: m.pagador?.persona, perfil, quienSiempre: true })

  // ---- secciones desplegables: cerradas al entrar; solo se abre la pedida al navegar desde Resumen → Alertas
  const [abierto, setAbierto] = useState<Record<Subtab, boolean>>(() => ({
    alarmas: subtabInicial === 'alarmas',
    historial: subtabInicial === 'historial',
  }))
  const [lastSubtabKey, setLastSubtabKey] = useState<number | undefined>(subtabKey)
  if (subtabKey !== undefined && subtabKey !== lastSubtabKey) {
    setLastSubtabKey(subtabKey)
    if (subtabInicial) setAbierto((a) => ({ ...a, [subtabInicial]: true }))
  }
  const toggleSeccion = (s: Subtab) => setAbierto((a) => ({ ...a, [s]: !a[s] }))
  const [filaAbierta, setFilaAbierta] = useState<string | null>(null)
  const toggleFila = (id: string) => setFilaAbierta((f) => (f === id ? null : id))

  // ---- filtros compartidos y por subtab
  const [fVehiculo, setFVehiculo] = useState('')
  const [soloPendientes, setSoloPendientes] = useState(true)
  const [fTipoMant, setFTipoMant] = useState('')

  // ---- queries
  const vehiculos = usePinQuery(api.vehiculos.list)
  const personas = usePinQuery(api.personas.list)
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
  const generarUploadUrlVenc = usePinMutation(api.vencimientos.generateUploadUrl)
  const descartarFotoVenc = usePinMutation(api.vencimientos.descartarFoto)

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
  const [vFoto, setVFoto] = useState<{ blob: Blob; url: string } | null>(null)
  const [vFotoExistente, setVFotoExistente] = useState<string | null>(null)
  const [vFotoQuitar, setVFotoQuitar] = useState(false)
  const [vProcesandoFoto, setVProcesandoFoto] = useState(false)
  const [vGuardando, setVGuardando] = useState<false | 'foto' | 'datos'>(false)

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
  // Quién pagó el trabajo (con costo): EMPRESA (por defecto) o una persona (se le debe)
  const [mPagador, setMPagador] = useState(EMPRESA)
  // Edición: el gasto ligado ya se le pagó a la persona (no se puede cambiar quién pagó)
  const [mPagadorFijo, setMPagadorFijo] = useState(false)
  const [mProcesandoFoto, setMProcesandoFoto] = useState(false)
  const [mGuardando, setMGuardando] = useState<false | 'foto' | 'datos'>(false)

  const activos = (vehiculos ?? []).filter((v) => v.activo)
  const esCambioAceite = mTipo === 'cambio_aceite'
  const kmActualNum = mKm.trim() ? parseMonto(mKm) : undefined
  const mCostoNum = mCosto.trim() ? parseMonto(mCosto) : undefined

  const vehiculosParaSelect = (actualId: string) =>
    (vehiculos ?? []).filter((v) => v.activo || (actualId !== '' && v._id === actualId))

  const vehiculoFilterOpts = [
    { value: '', label: 'Todos' },
    ...activos.map((v) => ({ value: v._id as string, label: v.patente })),
  ]

  // ---- handlers vencimientos
  const limpiarFotoVenc = useCallback(() => {
    setVFoto((f) => {
      if (f) URL.revokeObjectURL(f.url)
      return null
    })
  }, [])

  const onFotoVencFile = async (file: File) => {
    setVProcesandoFoto(true)
    try {
      const blob = await comprimirImagen(file)
      limpiarFotoVenc()
      setVFoto({ blob, url: URL.createObjectURL(blob) })
      setVFotoQuitar(false)
    } catch (err) {
      toast(errMsg(err), 'error')
      limpiarFotoVenc()
    } finally {
      setVProcesandoFoto(false)
    }
  }

  const abrirNuevoVenc = () => {
    setVEditId(null)
    setVVehiculoId(fVehiculo || (activos.length === 1 ? (activos[0]._id as string) : ''))
    setVTipo('permiso_circulacion')
    setVTitulo('')
    setVFecha(hoyStr)
    setVAvisar(tipoVencInfo('permiso_circulacion').defaultDiasAntes)
    setVNotas('')
    limpiarFotoVenc()
    setVFotoExistente(null)
    setVFotoQuitar(false)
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
    limpiarFotoVenc()
    setVFotoExistente(v.fotoUrl ?? null)
    setVFotoQuitar(false)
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
    let uploadedFotoId: Id<'_storage'> | undefined
    try {
      if (vFoto) {
        setVGuardando('foto')
        const url = await generarUploadUrlVenc()
        uploadedFotoId = (await subirBlob(url, vFoto.blob)) as Id<'_storage'>
      }
      setVGuardando('datos')
      if (vEditId) {
        await actualizarVenc({
          id: vEditId,
          vehiculoId: vVehiculoId as Id<'vehiculos'>,
          tipo: vTipo,
          titulo: vTitulo.trim(),
          fechaVencimiento: vFecha,
          avisarDiasAntes: vAvisar,
          notas: vNotas.trim(),
          fotoId: uploadedFotoId ?? (vFotoQuitar ? null : undefined),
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
          fotoId: uploadedFotoId,
        })
        toast('Vencimiento registrado')
      }
      limpiarFotoVenc()
      setVFotoExistente(null)
      setVFotoQuitar(false)
      setVencOpen(false)
    } catch (err) {
      toast(errMsg(err), 'error')
      if (uploadedFotoId) descartarFotoVenc({ fotoId: uploadedFotoId }).catch(() => {})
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
      message: `Se eliminará "${vencimientoNombre(v.tipo, v.titulo)}" de ${v.vehiculo.patente}${v.fotoUrl ? ' y su foto adjunta' : ''}. Esta acción no se puede deshacer.`,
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
    setMPagador(EMPRESA)
    setMPagadorFijo(false)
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
    setMPagador(m.pagador?.persona ?? EMPRESA)
    setMPagadorFijo(m.pagador?.pagado ?? false)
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
          // Ya pagado a la persona: no se envía (el backend no lo deja cambiar)
          pagador: mPagadorFijo || !(costoNum && costoNum > 0) ? undefined : mPagador === EMPRESA ? null : mPagador,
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
          pagador: costoNum && costoNum > 0 && mPagador !== EMPRESA ? mPagador : null,
        })
        toast(
          costoNum && costoNum > 0 && mPagador !== EMPRESA
            ? `Mantención registrada — queda en Gastos, se le debe a ${mPagador}`
            : 'Mantención registrada',
        )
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
  const sinKm = (mantenciones ?? []).filter(
    (m) => m.tipo === 'cambio_aceite' && (m.kilometraje === undefined || m.proximoKm === undefined),
  ).length

  const avisoOpciones = (AVISO_BASE.includes(vAvisar) ? AVISO_BASE : [...AVISO_BASE, vAvisar].sort((a, b) => a - b)).map(
    (d) => ({ value: String(d), label: `${d} días` }),
  )

  const vehsVenc = vehiculosParaSelect(vVehiculoId)
  const usarChipsVehVenc = vehsVenc.length > 0 && vehsVenc.length <= 8

  const vehsMant = vehiculosParaSelect(mVehiculoId)
  const usarChipsVehMant = vehsMant.length > 0 && vehsMant.length <= 8

  const labelGuardarVenc =
    vGuardando === 'foto'
      ? 'Subiendo foto…'
      : vGuardando === 'datos'
        ? 'Guardando…'
        : vEditId
          ? 'Guardar cambios'
          : 'Guardar vencimiento'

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

      {/* Sección desplegable: Alarmas y vencimientos */}
      <section className={'acc' + (abierto.alarmas ? ' open' : '')}>
        <button
          type="button"
          className="acc-head"
          aria-expanded={abierto.alarmas}
          aria-controls="acc-alarmas"
          onClick={() => toggleSeccion('alarmas')}
        >
          <span className="acc-icon acc-icon-amber" aria-hidden="true">
            🔔
          </span>
          <span className="acc-text">
            <span className="acc-title">Alarmas y vencimientos</span>
            <span className="acc-sub">
              {vencimientos === undefined ? (
                'Cargando…'
              ) : (
                <>
                  <span>
                    {vencimientos.length} {soloPendientes ? 'pendiente' : 'registro'}
                    {vencimientos.length === 1 ? '' : 's'}
                  </span>
                  {vencidosLista > 0 && (
                    <span className="badge badge-red">
                      {vencidosLista} vencido{vencidosLista === 1 ? '' : 's'}
                    </span>
                  )}
                  {porVencerLista > 0 && <span className="badge badge-amber">{porVencerLista} por vencer</span>}
                </>
              )}
            </span>
          </span>
          <Chevron />
        </button>

        {abierto.alarmas && (
          <div className="acc-body" id="acc-alarmas">
            <div className="acc-tools">
              <Chips
                ariaLabel="Estado de vencimientos"
                options={[
                  { value: 'pendientes', label: 'Pendientes' },
                  { value: 'todos', label: 'Todos' },
                ]}
                value={soloPendientes ? 'pendientes' : 'todos'}
                onChange={(val) => setSoloPendientes(val === 'pendientes')}
              />
              <button type="button" className="btn btn-sm btn-primary" onClick={abrirNuevoVenc}>
                + Agregar
              </button>
            </div>

            {vencimientos === undefined ? (
              <Loading />
            ) : vencimientos.length === 0 ? (
              <Empty
                icon="🔔"
                hint={
                  fVehiculo || soloPendientes
                    ? 'Prueba viendo todos o toca «+ Agregar».'
                    : 'Toca «+ Agregar» para registrar permiso de circulación, revisión técnica, SOAP o seguro.'
                }
              >
                {soloPendientes ? 'Sin vencimientos pendientes' : 'Sin vencimientos registrados'}
              </Empty>
            ) : (
              <ul className="lst">
                {vencimientos.map((v) => {
                  const info = tipoVencInfo(v.tipo)
                  const abiertaFila = filaAbierta === v._id
                  return (
                    <li key={v._id} className={'lrow' + (v.completado ? ' lrow-muted' : '') + (abiertaFila ? ' open' : '')}>
                      <button
                        type="button"
                        className="lrow-btn"
                        aria-expanded={abiertaFila}
                        onClick={() => toggleFila(v._id)}
                      >
                        <span className="lrow-dot" style={{ background: info.color }} aria-hidden="true" />
                        <span className="lrow-main">
                          <span className="lrow-title">
                            <Patente p={v.vehiculo.patente} />
                            <span className="lrow-name">{vencimientoNombre(v.tipo, v.titulo)}</span>
                          </span>
                          <span className="lrow-sub">Vence {fecha(v.fechaVencimiento)}</span>
                        </span>
                        <span className={'badge ' + estadoVencBadge(v.estado)}>
                          {diasTexto(v.diasRestantes, v.completado)}
                        </span>
                        <Chevron small />
                      </button>
                      {abiertaFila && (
                        <div className="lrow-detail">
                          <div className="item-body">
                            <div className="item-body-text">
                              <div className="lrow-meta">
                                <span>{v.dueno.nombre}</span>
                                <span>Aviso {v.avisarDiasAntes} días antes</span>
                                {v.registradoPor && <span>Registró: {v.registradoPor}</span>}
                              </div>
                              {v.notas && <div className="item-desc">{v.notas}</div>}
                            </div>
                            {v.fotoUrl && (
                              <button
                                type="button"
                                className="thumb-btn"
                                onClick={() => setFotoAbierta(v.fotoUrl)}
                                aria-label="Ver foto del documento"
                              >
                                <img className="thumb" src={v.fotoUrl} alt="" loading="lazy" />
                              </button>
                            )}
                          </div>
                          <div className="lrow-actions">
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
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        )}
      </section>

      {/* Sección desplegable: Historial mecánico */}
      <section className={'acc' + (abierto.historial ? ' open' : '')}>
        <button
          type="button"
          className="acc-head"
          aria-expanded={abierto.historial}
          aria-controls="acc-historial"
          onClick={() => toggleSeccion('historial')}
        >
          <span className="acc-icon acc-icon-blue" aria-hidden="true">
            🔧
          </span>
          <span className="acc-text">
            <span className="acc-title">Historial mecánico</span>
            <span className="acc-sub">
              {mantenciones === undefined ? (
                'Cargando…'
              ) : (
                <>
                  <span>
                    {mantenciones.length} trabajo{mantenciones.length === 1 ? '' : 's'}
                  </span>
                  {totalInvertido > 0 && <span className="strong">{clp(totalInvertido)}</span>}
                  {sinKm > 0 && (
                    <span className="badge badge-amber">
                      {sinKm} sin kilometraje
                    </span>
                  )}
                </>
              )}
            </span>
          </span>
          <Chevron />
        </button>

        {abierto.historial && (
          <div className="acc-body" id="acc-historial">
            <div className="acc-tools">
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
              <button type="button" className="btn btn-sm btn-primary" onClick={abrirNuevaMant}>
                + Registrar
              </button>
            </div>

            {mantenciones === undefined ? (
              <Loading />
            ) : mantenciones.length === 0 ? (
              <Empty
                icon="🔧"
                hint={
                  fVehiculo || fTipoMant
                    ? 'Prueba cambiando los filtros o toca «+ Registrar».'
                    : 'Toca «+ Registrar» para anotar cambios de aceite, frenos, neumáticos o reparaciones.'
                }
              >
                {fVehiculo || fTipoMant ? 'Sin registros con estos filtros' : 'Sin mantenciones registradas'}
              </Empty>
            ) : (
              <ul className="lst">
                {mantenciones.map((m) => {
                  const info = tipoMantInfo(m.tipo)
                  const abiertaFila = filaAbierta === m._id
                  const faltaKm = m.tipo === 'cambio_aceite' && (m.kilometraje === undefined || m.proximoKm === undefined)
                  const proxParts = [
                    m.proximoKm !== undefined ? kmTexto(m.proximoKm) : null,
                    m.proximaFecha ? fecha(m.proximaFecha) : null,
                  ].filter(Boolean)
                  return (
                    <li key={m._id} className={'lrow' + (abiertaFila ? ' open' : '')}>
                      <button
                        type="button"
                        className="lrow-btn"
                        aria-expanded={abiertaFila}
                        onClick={() => toggleFila(m._id)}
                      >
                        <span className="lrow-dot" style={{ background: info.color }} aria-hidden="true" />
                        <span className="lrow-main">
                          <span className="lrow-title">
                            <Patente p={m.vehiculo.patente} />
                            <span className="lrow-name">{info.label}</span>
                          </span>
                          <span className="lrow-sub">
                            {fecha(m.fecha)}
                            {m.kilometraje !== undefined && ' · ' + kmTexto(m.kilometraje)}
                            {proxParts.length > 0 && ' · próximo ' + proxParts.join(' / ')}
                          </span>
                        </span>
                        <span className="lrow-right">
                          {faltaKm && <span className="badge badge-amber">Falta km</span>}
                          {m.costo !== undefined && m.costo > 0 && <span className="lrow-amount">{clp(m.costo)}</span>}
                        </span>
                        <Chevron small />
                      </button>
                      {abiertaFila && (
                        <div className="lrow-detail">
                          <div className="item-body">
                            <div className="item-body-text">
                              <div className="lrow-desc">{m.descripcion}</div>
                              <div className="lrow-meta">
                                {m.taller && <span>{m.taller}</span>}
                                <span>{m.dueno.nombre}</span>
                              </div>
                              {m.notas && <div className="item-desc">{m.notas}</div>}
                              {registroMant(m) && <div className="registro">{registroMant(m)}</div>}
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
                          <div className="lrow-actions">
                            <button
                              type="button"
                              className={'btn btn-sm' + (faltaKm ? ' btn-primary' : '')}
                              onClick={() => abrirEditarMant(m)}
                            >
                              {faltaKm ? 'Agregar kilometraje' : 'Editar'}
                            </button>
                            <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminarMant(m)}>
                              Eliminar
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        )}
      </section>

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
            disabled={Boolean(vGuardando) || vProcesandoFoto}
            aria-busy={Boolean(vGuardando)}
          >
            {vGuardando && <span className="spinner" aria-hidden="true" />}
            {labelGuardarVenc}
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
            <label htmlFor="v-foto">Foto del documento (opcional)</label>
            {vFotoExistente && !vFotoQuitar && !vFoto ? (
              <div className="foto-preview-box">
                <img className="foto-preview-lg" src={vFotoExistente} alt="Foto actual del documento" />
                <div className="foto-preview-actions">
                  <span className="muted">Foto guardada</span>
                  <button type="button" className="btn btn-sm" onClick={() => setFotoAbierta(vFotoExistente)}>
                    Ver
                  </button>
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => setVFotoQuitar(true)}>
                    Quitar / cambiar
                  </button>
                </div>
              </div>
            ) : (
              <FotoInput
                id="v-foto"
                foto={vFoto}
                procesando={vProcesandoFoto}
                onFile={onFotoVencFile}
                onClear={limpiarFotoVenc}
                hint="Permiso, revisión, SOAP o póliza"
              />
            )}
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

          {mCostoNum !== undefined && mCostoNum > 0 && (
            <MasOpciones resumen={`Pagó ${mPagador === EMPRESA ? EMPRESA_LABEL : mPagador}`}>
              <div className="field">
                <label>¿Quién pagó?</label>
                {personas === undefined ? (
                  <Loading rows={1} />
                ) : (
                  <Chips
                    ariaLabel="Quién pagó el trabajo"
                    options={[
                      { value: EMPRESA, label: EMPRESA_LABEL, disabled: mPagadorFijo && mPagador !== EMPRESA },
                      ...opcionesPersonas(
                        (personas ?? []).filter((p) => p.activo).map((p) => p.nombre),
                        mPagador,
                      ).map((o) => ({ ...o, disabled: mPagadorFijo && o.value !== mPagador })),
                    ]}
                    value={mPagador}
                    onChange={setMPagador}
                  />
                )}
                {(mPagadorFijo || mPagador !== EMPRESA) && (
                  <p className="hint">
                    {mPagadorFijo
                      ? `Ya se le pagó a ${mPagador}: no se puede cambiar.`
                      : `Queda en Gastos: se le debe a ${mPagador}.`}
                  </p>
                )}
              </div>
            </MasOpciones>
          )}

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

function Chevron({ small }: { small?: boolean }) {
  return (
    <svg className={'acc-chev' + (small ? ' sm' : '')} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 9l6 6 6-6" />
    </svg>
  )
}
