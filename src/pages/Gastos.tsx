import { useCallback, useState, type FormEvent } from 'react'
import { usePinMutation, usePinQuery } from '../lib/convexPin'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { agrupar, clp, errMsg, fecha, fechaCorta, fechaGrupo, hoy } from '../lib/format'
import { CATEGORIAS, catInfo, type Categoria } from '../lib/categorias'
import { comprimirImagen, subirBlob } from '../lib/image'
import { useToast } from '../lib/toast'
import { useIsMobile } from '../lib/useMedia'
import { parseMonto } from '../lib/monto'
import { MesFilter } from '../components/MesFilter'
import { FotoModal } from '../components/FotoModal'
import { BottomSheet } from '../components/BottomSheet'
import { Fab } from '../components/Fab'
import { Chips } from '../components/Chips'
import { MontoInput } from '../components/MontoInput'
import { FotoInput } from '../components/FotoInput'
import { useConfirm } from '../lib/confirm'
import { MasOpciones } from '../components/MasOpciones'
import { Card, CatBadge, Chevron, Empty, GrupoHead, Loading, PagadoBadge, Patente, TableWrap } from '../components/Ui'
import { PersonaFilter } from '../components/PersonaFilter'
import { usePin } from '../lib/pin'
import { EMPRESA, EMPRESA_LABEL, opcionesPersonas, pagadorClave, textoRegistro } from '../lib/personas'

export type GastoPreset = { vehiculoId: Id<'vehiculos'>; arriendoId: Id<'arriendos'>; key: number }

type Props = {
  preset: GastoPreset | null
}

const CATS_ENTREGA = CATEGORIAS.filter((c) => c.entrega).map((c) => ({ value: c.value, label: c.label, color: c.color }))
const CATS_SALDO = CATEGORIAS.filter((c) => c.saldo).map((c) => ({ value: c.value, label: c.label, color: c.color }))
const CATS_VEHICULO = CATEGORIAS.filter((c) => !c.entrega && !c.taller && !c.saldo).map((c) => ({ value: c.value, label: c.label, color: c.color }))

export function Gastos({ preset }: Props) {
  const toast = useToast()
  const confirm = useConfirm()
  const isMobile = useIsMobile()
  const { perfil } = usePin()
  const vehiculos = usePinQuery(api.vehiculos.list)
  const personas = usePinQuery(api.personas.list)
  const crear = usePinMutation(api.gastos.create)
  const actualizar = usePinMutation(api.gastos.update)
  const eliminar = usePinMutation(api.gastos.remove)
  const generarUploadUrl = usePinMutation(api.gastos.generateUploadUrl)
  const descartarFoto = usePinMutation(api.gastos.descartarFoto)

  // ---- formulario (en bottom sheet)
  const [abierto, setAbierto] = useState(false)
  const [vehiculoId, setVehiculoId] = useState('')
  const [arriendoId, setArriendoId] = useState('')
  const [categoria, setCategoria] = useState<Categoria>('pasajes')
  const [monto, setMonto] = useState('')
  const [fechaG, setFechaG] = useState(hoy())
  const [descripcion, setDescripcion] = useState('')
  // Quién lo pagó: nombre de la persona (se le debe) o EMPRESA (sin deuda)
  const [pagadorSel, setPagadorSel] = useState(perfil ?? '')
  const [foto, setFoto] = useState<{ blob: Blob; url: string } | null>(null)
  const [procesandoFoto, setProcesandoFoto] = useState(false)
  const [guardando, setGuardando] = useState<false | 'foto' | 'datos'>(false)

  // Arriendos del vehículo seleccionado (para ligar el gasto a una entrega)
  const arriendosVehiculo = usePinQuery(api.arriendos.list, vehiculoId ? { vehiculoId: vehiculoId as Id<'vehiculos'> } : 'skip')

  // Preselección desde "+ Gasto" en un arriendo (ajuste de estado durante el render, por key)
  const [presetKey, setPresetKey] = useState<number | null>(null)
  if (preset && preset.key !== presetKey) {
    setPresetKey(preset.key)
    setVehiculoId(preset.vehiculoId)
    setArriendoId(preset.arriendoId)
    setCategoria('pasajes')
    setFechaG(hoy())
    setPagadorSel(perfil ?? '')
    setAbierto(true)
  }

  const limpiarFoto = useCallback(() => {
    setFoto((f) => {
      if (f) URL.revokeObjectURL(f.url)
      return null
    })
  }, [])

  const onFotoFile = async (file: File) => {
    setProcesandoFoto(true)
    try {
      const blob = await comprimirImagen(file)
      limpiarFoto()
      setFoto({ blob, url: URL.createObjectURL(blob) })
    } catch (err) {
      toast(errMsg(err), 'error')
      limpiarFoto()
    } finally {
      setProcesandoFoto(false)
    }
  }

  const abrirNuevo = () => {
    setFechaG(hoy())
    setPagadorSel(perfil ?? '')
    setAbierto(true)
  }

  const cerrar = useCallback(() => {
    if (guardando) return
    setAbierto(false)
  }, [guardando])

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (guardando) return
    const montoNum = parseMonto(monto)
    if (!vehiculoId) {
      toast('Elige el vehículo', 'error')
      return
    }
    if (!montoNum || montoNum <= 0) {
      toast('Ingresa el monto', 'error')
      return
    }
    if (!fechaG) {
      toast(categoria === 'comision' ? 'Ingresa la fecha del arriendo' : 'Ingresa la fecha', 'error')
      return
    }
    if (!pagadorSel || (categoria === 'efectivo' && pagadorSel === EMPRESA)) {
      toast((categoria === 'efectivo' ? 'Elige quién recibió el efectivo' : 'Elige quién lo pagó') + ' (en Más opciones)', 'error')
      return
    }
    const porEmpresa = pagadorSel === EMPRESA
    let fotoId: Id<'_storage'> | undefined
    try {
      if (foto) {
        setGuardando('foto')
        const url = await generarUploadUrl()
        fotoId = (await subirBlob(url, foto.blob)) as Id<'_storage'>
      }
      setGuardando('datos')
      await crear({
        vehiculoId: vehiculoId as Id<'vehiculos'>,
        arriendoId: arriendoId ? (arriendoId as Id<'arriendos'>) : undefined,
        categoria,
        monto: montoNum,
        fecha: fechaG,
        descripcion: descripcion.trim() || undefined,
        fotoId,
        pagador: porEmpresa ? null : pagadorSel,
      })
      toast((porEmpresa ? 'Gasto registrado, pagado por la empresa — ' : 'Gasto registrado — ') + clp(montoNum))
      setMonto('')
      setDescripcion('')
      limpiarFoto()
      setAbierto(false)
    } catch (err) {
      toast(errMsg(err), 'error')
      // Si la foto ya se subió pero el gasto no se creó, evitar archivo huérfano
      if (fotoId) descartarFoto({ fotoId }).catch(() => {})
    } finally {
      setGuardando(false)
    }
  }

  // Comisión: se registra en la fecha del arriendo (si hay arriendo ligado, se toma su inicio)
  const esComision = categoria === 'comision'
  const esEfectivo = categoria === 'efectivo'
  const arriendoSel = arriendoId ? (arriendosVehiculo ?? []).find((a) => a._id === arriendoId) : undefined
  const inicioArriendo = (id: string) => (arriendosVehiculo ?? []).find((a) => a._id === id)?.inicio
  const elegirCategoria = (c: Categoria) => {
    setCategoria(c)
    // El efectivo siempre lo recibe una persona
    if (c === 'efectivo' && pagadorSel === EMPRESA) setPagadorSel(perfil ?? '')
    if (c === 'comision' && categoria !== 'comision') setFechaG(inicioArriendo(arriendoId) ?? '')
    if (c !== 'comision' && categoria === 'comision' && !fechaG) setFechaG(hoy())
  }
  const elegirArriendo = (id: string) => {
    setArriendoId(id)
    const inicio = inicioArriendo(id)
    if (esComision && inicio) setFechaG(inicio)
  }

  // ---- lista
  const [mes, setMes] = useState('')
  const [fVehiculo, setFVehiculo] = useState('')
  const [fCategoria, setFCategoria] = useState('')
  const [fPersona, setFPersona] = useState('')
  const gastosCargados = usePinQuery(api.gastos.list, {
    mes: mes || undefined,
    vehiculoId: fVehiculo ? (fVehiculo as Id<'vehiculos'>) : undefined,
    categoria: fCategoria ? (fCategoria as Categoria) : undefined,
  })
  const gastos = gastosCargados?.filter((g) => !fPersona || pagadorClave(g) === fPersona)
  const [fotoAbierta, setFotoAbierta] = useState<string | null>(null)
  // Fila abierta en la lista móvil (detalle y acciones)
  const [filaAbierta, setFilaAbierta] = useState<string | null>(null)
  const toggleFila = (id: string) => setFilaAbierta((f) => (f === id ? null : id))

  const togglePagado = async (id: Id<'gastos'>, pagado: boolean) => {
    try {
      await actualizar({ id, pagado })
      toast(pagado ? 'Marcado como pagado' : 'Marcado como pendiente')
    } catch (err) {
      toast(errMsg(err), 'error')
    }
  }

  const onEliminar = async (id: Id<'gastos'>, montoG: number, cat: string, aplicado?: number) => {
    // Efectivo ya usado: lo que pagó vuelve a quedar pendiente
    const usado = cat === 'efectivo' && aplicado ? ` Lo que pagó (${clp(aplicado)}) vuelve a quedar pendiente.` : ''
    const ok = await confirm({
      title: 'Eliminar gasto',
      message: `Se eliminará el gasto de ${clp(montoG)} (${catInfo(cat).label}) y su foto.${usado} Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar',
      danger: true,
    })
    if (!ok) return
    try {
      await eliminar({ id })
      toast('Gasto eliminado')
    } catch (err) {
      toast(errMsg(err), 'error')
    }
  }

  // El efectivo se aplica solo (Inicio): aquí únicamente se puede reabrir uno
  // descontado con el sistema anterior (sin "aplicado").
  // Lo pagado por la empresa no se le debe a nadie: no hay nada que marcar.
  // Lo que pagó un efectivo automático no se desmarca: se elimina o corrige ese efectivo.
  const botonPagado = (g: { _id: Id<'gastos'>; pagado: boolean; categoria: string; aplicado?: number; pagadoPorEmpresa?: boolean; cerradoPor: string | null }) => {
    if (g.pagadoPorEmpresa) return null
    if (g.categoria === 'efectivo' && (!g.pagado || (g.aplicado ?? 0) > 0)) return null
    if (g.cerradoPor === 'efectivo') return null
    return (
      <button type="button" className={'btn btn-sm' + (g.pagado ? '' : ' btn-green')} onClick={() => togglePagado(g._id, !g.pagado)}>
        {g.pagado ? 'Desmarcar' : 'Pagado'}
      </button>
    )
  }

  const totalLista = (gastos ?? []).reduce((s, g) => s + (g.categoria === 'efectivo' ? -g.monto : g.monto), 0)
  const porPagar = (gastos ?? []).filter((g) => !g.pagado && !g.pagadoPorEmpresa && g.categoria !== 'efectivo').length
  const activos = (vehiculos ?? []).filter((v) => v.activo)
  const usarChipsVehiculo = activos.length > 0 && activos.length <= 8
  const hayFiltro = Boolean(mes || fVehiculo || fCategoria || fPersona)
  const activasNombres = (personas ?? []).filter((p) => p.activo).map((p) => p.nombre)
  const opcionesPagador = [
    ...opcionesPersonas(activasNombres, pagadorSel || null),
    ...(esEfectivo ? [] : [{ value: EMPRESA, label: EMPRESA_LABEL }]),
  ]

  type GastoRow = NonNullable<typeof gastos>[number]
  const registro = (g: GastoRow) =>
    textoRegistro({
      registro: g.registradoPor ?? g.senderNombre,
      telegram: Boolean(g.telegramUser),
      verbo: g.categoria === 'efectivo' ? 'Recibió' : 'Pagó',
      // "Pagado por empresa" ya lo dice el estado
      quien: g.pagadoPorEmpresa ? undefined : g.senderNombre?.trim() || 'Viviana',
      perfil,
    })
  const estado = (g: GastoRow) =>
    g.pagadoPorEmpresa ? (
      <span className="badge badge-gray">Pagado por empresa</span>
    ) : (
      <PagadoBadge pagado={g.pagado} efectivo={g.categoria === 'efectivo'} monto={g.monto} aplicado={g.aplicado} />
    )

  const labelGuardar = guardando === 'foto' ? 'Subiendo foto…' : guardando === 'datos' ? 'Guardando…' : 'Guardar gasto'

  return (
    <>
      <Card
        title="Gastos"
        right={
          gastos && gastos.length > 0 ? (
            <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
              {gastos.length} · Total {clp(totalLista)}
              {porPagar > 0 && <span className="amber"> · {porPagar} por pagar</span>}
            </span>
          ) : null
        }
      >
        <div className="filter-stack">
          <MesFilter value={mes} onChange={setMes} />
          <div className="filter-row">
            <select id="f-vehiculo" value={fVehiculo} onChange={(e) => setFVehiculo(e.target.value)} aria-label="Filtrar por vehículo">
              <option value="">Vehículo: todos</option>
              {(vehiculos ?? []).map((v) => (
                <option key={v._id} value={v._id}>
                  {v.patente}
                </option>
              ))}
            </select>
            <select id="f-categoria" value={fCategoria} onChange={(e) => setFCategoria(e.target.value)} aria-label="Filtrar por categoría">
              <option value="">Categoría: todas</option>
              {CATEGORIAS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <PersonaFilter claves={(gastosCargados ?? []).map(pagadorClave)} value={fPersona} onChange={setFPersona} />
        </div>
        {gastos === undefined ? (
          <Loading />
        ) : gastos.length === 0 ? (
          <Empty icon="🧾" hint={hayFiltro ? 'Prueba con otro mes o quita los filtros.' : 'Toca + para registrar tu primer gasto.'}>
            {hayFiltro ? 'Sin gastos con estos filtros' : 'Sin gastos registrados'}
          </Empty>
        ) : isMobile ? (
          <div className="lst-grupos">
            {agrupar(gastos, (g) => g.fecha).map((grupo) => (
              <section key={grupo.clave}>
                <GrupoHead
                  titulo={fechaGrupo(grupo.clave)}
                  resumen={grupo.items.length > 1 ? `${grupo.items.length} · ${clp(grupo.items.reduce((s, g) => s + (g.categoria === 'efectivo' ? -g.monto : g.monto), 0))}` : undefined}
                />
                <ul className="lst">
                  {grupo.items.map((g) => {
                    const abierta = filaAbierta === g._id
                    const info = catInfo(g.categoria)
                    return (
                      <li key={g._id} className={'lrow' + (abierta ? ' open' : '')}>
                        <button type="button" className="lrow-btn" aria-expanded={abierta} onClick={() => toggleFila(g._id)}>
                          <span className="lrow-dot" style={{ background: info.color }} aria-hidden="true" />
                          <span className="lrow-main">
                            <span className="lrow-title">
                              <span className="lrow-name">{info.label}</span>
                              <Patente p={g.vehiculo.patente} />
                            </span>
                            <span className="lrow-sub lrow-clip">
                              {g.fotoUrl && (
                                <svg className="lrow-ico" viewBox="0 0 24 24" role="img" aria-label="Con foto">
                                  <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
                                  <circle cx="12" cy="13" r="3.5" />
                                </svg>
                              )}
                              {g.descripcion || g.dueno.nombre}
                            </span>
                          </span>
                          <span className="lrow-right">
                            <span className={'lrow-amount' + (g.categoria === 'efectivo' ? ' monto-efectivo' : '')}>
                              {g.categoria === 'efectivo' ? '−' : ''}
                              {clp(g.monto)}
                            </span>
                            {estado(g)}
                          </span>
                          <Chevron small />
                        </button>
                        {abierta && (
                          <div className="lrow-detail">
                            <div className="item-body">
                              <div className="item-body-text">
                                <div className="lrow-meta">
                                  <span>{fecha(g.fecha)}</span>
                                  <span>Dueño: {g.dueno.nombre}</span>
                                  {g.arriendoId && <span>De una entrega</span>}
                                </div>
                                {registro(g) && <div className="registro">{registro(g)}</div>}
                              </div>
                              {g.fotoUrl && (
                                <button type="button" className="thumb-btn" onClick={() => setFotoAbierta(g.fotoUrl)} aria-label="Ver foto del comprobante">
                                  <img className="thumb" src={g.fotoUrl} alt="" loading="lazy" />
                                </button>
                              )}
                            </div>
                            <div className="lrow-actions lrow-actions-fill">
                              {botonPagado(g)}
                              <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminar(g._id, g.monto, g.categoria, g.aplicado)}>
                                Eliminar
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Patente</th>
                  <th>Dueño</th>
                  <th>Categoría</th>
                  <th className="num">Monto</th>
                  <th>Descripción</th>
                  <th>Entrega</th>
                  <th>Foto</th>
                  <th>Estado</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {gastos.map((g) => (
                  <tr key={g._id}>
                    <td>{fecha(g.fecha)}</td>
                    <td>
                      <Patente p={g.vehiculo.patente} />
                    </td>
                    <td>{g.dueno.nombre}</td>
                    <td>
                      <CatBadge c={g.categoria} />
                    </td>
                    <td className={'num strong' + (g.categoria === 'efectivo' ? ' monto-efectivo' : '')}>
                      {g.categoria === 'efectivo' ? '−' : ''}
                      {clp(g.monto)}
                    </td>
                    <td className="wrap-text muted">
                      {g.descripcion || '—'}
                      {registro(g) && <div className="registro">{registro(g)}</div>}
                    </td>
                    <td>{g.arriendoId ? 'Sí' : <span className="muted">—</span>}</td>
                    <td>
                      {g.fotoUrl ? (
                        <button type="button" className="thumb-btn" onClick={() => setFotoAbierta(g.fotoUrl)} aria-label="Ver foto del comprobante">
                          <img className="thumb" src={g.fotoUrl} alt="" loading="lazy" />
                        </button>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>{estado(g)}</td>
                    <td>
                      <div className="actions-cell">
                        {botonPagado(g)}
                        <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminar(g._id, g.monto, g.categoria, g.aplicado)}>
                          Eliminar
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>

      <Fab onClick={abrirNuevo} label="Registrar gasto" />

      <BottomSheet
        open={abierto}
        onClose={cerrar}
        title="Registrar gasto"
        footer={
          <button className="btn btn-primary btn-lg btn-block" type="submit" form="form-gasto" disabled={Boolean(guardando) || procesandoFoto} aria-busy={Boolean(guardando)}>
            {guardando && <span className="spinner" aria-hidden="true" />}
            {labelGuardar}
          </button>
        }
      >
        <form id="form-gasto" onSubmit={onSubmit}>
          <div className="field">
            <label id="g-vehiculo-label" htmlFor={usarChipsVehiculo ? undefined : 'g-vehiculo'}>
              Vehículo
            </label>
            {vehiculos === undefined ? (
              <Loading rows={1} />
            ) : activos.length === 0 ? (
              <p className="hint">Primero agrega un vehículo en la pestaña Vehículos.</p>
            ) : usarChipsVehiculo ? (
              <Chips
                ariaLabel="Vehículo"
                size="lg"
                options={activos.map((v) => ({ value: v._id as string, label: v.patente, sub: v.dueno.nombre }))}
                value={vehiculoId || null}
                onChange={(v) => {
                  setVehiculoId(v)
                  setArriendoId('')
                }}
              />
            ) : (
              <select
                id="g-vehiculo"
                value={vehiculoId}
                onChange={(e) => {
                  setVehiculoId(e.target.value)
                  setArriendoId('')
                }}
                required
              >
                <option value="">Seleccionar</option>
                {activos.map((v) => (
                  <option key={v._id} value={v._id}>
                    {v.patente} — {v.dueno.nombre}
                  </option>
                ))}
              </select>
            )}
          </div>

          {arriendoSel && (
            <p className="field-sub" style={{ marginTop: -6, marginBottom: 14 }}>
              Gasto de la entrega del {fechaCorta(arriendoSel.inicio)} → {fechaCorta(arriendoSel.termino)}
            </p>
          )}

          <div className="field">
            <label id="g-cat-label">Categoría</label>
            <div className="chip-group-label">Entrega</div>
            <Chips ariaLabel="Categoría de entrega" options={CATS_ENTREGA} value={categoria} onChange={elegirCategoria} />
            <div className="chip-group-label">Vehículo</div>
            <Chips ariaLabel="Categoría del vehículo" options={CATS_VEHICULO} value={categoria} onChange={elegirCategoria} />
            <div className="chip-group-label">Saldo</div>
            <Chips ariaLabel="Efectivo recibido" options={CATS_SALDO} value={categoria} onChange={elegirCategoria} />
            <p className="hint">
              {esEfectivo ? 'No es un gasto: se descuenta de lo que se le debe.' : 'Aceite y mantenciones van en Taller.'}
            </p>
          </div>

          <div className="row">
            <div className="field">
              <label htmlFor="g-monto">Monto</label>
              <MontoInput id="g-monto" value={monto} onChange={setMonto} required />
            </div>
            <div className="field">
              <label htmlFor="g-fecha">{esComision ? 'Fecha del arriendo' : 'Fecha'}</label>
              <input id="g-fecha" type="date" value={fechaG} onChange={(e) => setFechaG(e.target.value)} required />
            </div>
          </div>

          <div className="field">
            <label htmlFor="g-foto">Foto de respaldo</label>
            <FotoInput id="g-foto" foto={foto} procesando={procesandoFoto} onFile={onFotoFile} onClear={limpiarFoto} />
          </div>

          <MasOpciones
            resumen={
              pagadorSel === EMPRESA ? 'Pagó la empresa' : pagadorSel ? `${esEfectivo ? 'Recibió' : 'Pagó'} ${pagadorSel}` : undefined
            }
          >
            <div className="field">
              <label>{esEfectivo ? '¿Quién recibió el efectivo?' : '¿Quién lo pagó?'}</label>
              {personas === undefined ? (
                <Loading rows={1} />
              ) : (
                <Chips
                  ariaLabel={esEfectivo ? 'Quién recibió el efectivo' : 'Quién lo pagó'}
                  options={opcionesPagador}
                  value={pagadorSel || null}
                  onChange={setPagadorSel}
                />
              )}
            </div>

            {vehiculoId && (arriendosVehiculo === undefined || arriendosVehiculo.length > 0) && (
              <div className="field">
                <label htmlFor="g-arriendo">Entrega / arriendo</label>
                <select id="g-arriendo" value={arriendoId} onChange={(e) => elegirArriendo(e.target.value)}>
                  <option value="">Sin arriendo (gasto del vehículo)</option>
                  {(arriendosVehiculo ?? []).map((a) => (
                    <option key={a._id} value={a._id}>
                      {fecha(a.inicio)} → {fecha(a.termino)} · {a.dias}d{a.cliente ? ' · ' + a.cliente : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="field">
              <label htmlFor="g-desc">Descripción</label>
              <input id="g-desc" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} placeholder="Ej: metro ida y vuelta" />
            </div>
          </MasOpciones>
        </form>
      </BottomSheet>

      <FotoModal url={fotoAbierta} onClose={() => setFotoAbierta(null)} />
    </>
  )
}
