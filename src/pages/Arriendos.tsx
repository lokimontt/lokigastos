import { useCallback, useState, type FormEvent } from 'react'
import type { FunctionReturnType } from 'convex/server'
import { usePinMutation, usePinQuery } from '../lib/convexPin'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { agrupar, clp, errMsg, fecha, fechaCorta, hoy, mesDe, mesGrupo, sumarDias } from '../lib/format'
import { useToast } from '../lib/toast'
import { useIsMobile } from '../lib/useMedia'
import { MesFilter } from '../components/MesFilter'
import { BottomSheet } from '../components/BottomSheet'
import { Fab } from '../components/Fab'
import { Chips } from '../components/Chips'
import { useConfirm } from '../lib/confirm'
import { ItemStats } from '../components/ItemCard'
import { Card, Chevron, Empty, GrupoHead, Loading, PagadoBadge, Patente, TableWrap } from '../components/Ui'
import { PersonaFilter } from '../components/PersonaFilter'
import { usePin } from '../lib/pin'
import { opcionesPersonas, personaDe, textoRegistro } from '../lib/personas'
import {
  abonoVacio,
  COBRO_VACIO,
  descripcionEfectivoCliente,
  fechaDiaMes,
  leerAbono,
  leerCobroCliente,
  MEDIO_LABEL,
  medioLabel,
  textoAbono,
  type AbonoValue,
  type CobroClienteValue,
} from '../lib/cobro'
import { AbonoFields, CobroClienteFields, RecibioEfectivoField } from '../components/CobroCliente'
import { MasOpciones } from '../components/MasOpciones'

type ArriendoRow = FunctionReturnType<typeof api.arriendos.list>[number]

/**
 * Pagos del cliente de un arriendo, una línea por pago:
 * "Abono 10-12 · Transbank $100.000 → dueño $81.234 · Pendiente", "Efectivo $50.000".
 */
function PagoCliente({ a }: { a: ArriendoRow }) {
  if (a.cobros.length === 0 && a.efectivoCliente === 0) return null
  return (
    <div className="pago-cliente">
      {a.cobros.map((c) => (
        <span key={c._id}>
          {c.esAbono && `Abono ${fechaDiaMes(c.fecha)} · `}
          {medioLabel(c)} {clp(c.monto)} → dueño {clp(c.neto)} ·{' '}
          <span className={c.transferido ? 'green' : 'amber'}>{c.transferido ? 'Transferido' : 'Pendiente'}</span>
        </span>
      ))}
      {a.efectivoCliente > 0 && <span>Efectivo {clp(a.efectivoCliente)}</span>}
    </div>
  )
}

type Props = {
  onAgregarGasto: (vehiculoId: Id<'vehiculos'>, arriendoId: Id<'arriendos'>) => void
}

export function Arriendos({ onAgregarGasto }: Props) {
  const toast = useToast()
  const confirm = useConfirm()
  const isMobile = useIsMobile()
  const { perfil } = usePin()
  const vehiculos = usePinQuery(api.vehiculos.list)
  const config = usePinQuery(api.config.get)
  const personas = usePinQuery(api.personas.list)
  const [mes, setMes] = useState('')
  const [fPersona, setFPersona] = useState('')
  const arriendosCargados = usePinQuery(api.arriendos.list, { mes: mes || undefined })
  const arriendos = arriendosCargados?.filter((a) => !fPersona || personaDe(a) === fPersona)
  const crear = usePinMutation(api.arriendos.create)
  const actualizar = usePinMutation(api.arriendos.update)
  const eliminar = usePinMutation(api.arriendos.remove)
  const crearCobro = usePinMutation(api.cobros.create)
  const crearGasto = usePinMutation(api.gastos.create)

  const [abierto, setAbierto] = useState(false)
  const [vehiculoId, setVehiculoId] = useState('')
  const [inicio, setInicio] = useState(hoy())
  // Días del arriendo (solo dígitos); el término se calcula: inicio + días
  const [diasTxt, setDiasTxt] = useState('1')
  const [notas, setNotas] = useState('')
  // Quién hizo la entrega: se le debe la comisión
  const [persona, setPersona] = useState(perfil ?? '')
  const [guardando, setGuardando] = useState(false)
  // Cómo pagó el cliente (al registrar el arriendo)
  const [cobro, setCobro] = useState<CobroClienteValue>(COBRO_VACIO)
  // Abono previo del cliente (Transbank o transferencia)
  const [abono, setAbono] = useState<AbonoValue>(abonoVacio)
  // "+ Cobro" de un arriendo ya registrado
  const [cobroDe, setCobroDe] = useState<ArriendoRow | null>(null)
  const [cobroExtra, setCobroExtra] = useState<CobroClienteValue>(COBRO_VACIO)
  const [abonoExtra, setAbonoExtra] = useState<AbonoValue>(abonoVacio)
  const [guardandoCobro, setGuardandoCobro] = useState(false)
  // Fila abierta en la lista móvil (detalle y acciones)
  const [filaAbierta, setFilaAbierta] = useState<string | null>(null)
  const toggleFila = (id: string) => setFilaAbierta((f) => (f === id ? null : id))

  const tarifaDia = config?.tarifaDia ?? 5000
  // Mismo cálculo que convex/lib.ts (calcularDias): término = inicio + días ⇒ días
  const dias = parseInt(diasTxt, 10) || 0
  const termino = inicio && dias >= 1 ? sumarDias(inicio, dias) : ''
  const comision = dias > 0 ? dias * tarifaDia : 0
  const activos = (vehiculos ?? []).filter((v) => v.activo)
  const usarChips = activos.length > 0 && activos.length <= 8

  const abrirNuevo = () => {
    setInicio(hoy())
    setDiasTxt('1')
    setPersona(perfil ?? '')
    setCobro(COBRO_VACIO)
    setAbono(abonoVacio())
    setAbierto(true)
  }

  const cerrar = useCallback(() => {
    if (guardando) return
    setAbierto(false)
  }, [guardando])

  const cambiarDias = (txt: string) => setDiasTxt(txt.replace(/\D/g, '').slice(0, 3))

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (guardando) return
    if (!vehiculoId) {
      toast('Elige el vehículo', 'error')
      return
    }
    if (!inicio) {
      toast('Ingresa la fecha de inicio', 'error')
      return
    }
    if (dias < 1 || !termino) {
      toast('Ingresa los días del arriendo', 'error')
      return
    }
    if (!persona) {
      toast('Elige quién hizo la entrega (en Más opciones)', 'error')
      return
    }
    const pago = leerCobroCliente(cobro, persona)
    if (typeof pago === 'string') {
      toast(pago, 'error')
      return
    }
    const ab = leerAbono(abono)
    if (typeof ab === 'string') {
      toast(ab, 'error')
      return
    }
    setGuardando(true)
    try {
      await crear({
        vehiculoId: vehiculoId as Id<'vehiculos'>,
        inicio,
        termino,
        notas: notas.trim() || undefined,
        persona,
        cobro: pago ?? undefined,
        abono: ab ?? undefined,
      })
      toast(
        `Arriendo registrado — ${dias} día${dias === 1 ? '' : 's'}, comisión ${clp(comision)}` +
          (ab ? ` · ${textoAbono(ab)}` : '') +
          (pago ? ` · ${MEDIO_LABEL[pago.medio]} ${clp(pago.monto)}` : ''),
      )
      setNotas('')
      setCobro(COBRO_VACIO)
      setAbono(abonoVacio())
      setAbierto(false)
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setGuardando(false)
    }
  }

  const togglePagado = async (id: Id<'arriendos'>, pagado: boolean) => {
    try {
      await actualizar({ id, pagado })
      toast(pagado ? 'Marcado como pagado' : 'Marcado como pendiente')
    } catch (err) {
      toast(errMsg(err), 'error')
    }
  }

  const abrirCobro = (a: ArriendoRow) => {
    setCobroExtra(COBRO_VACIO)
    setAbonoExtra(abonoVacio())
    setCobroDe(a)
  }

  const cerrarCobro = useCallback(() => {
    if (!guardandoCobro) setCobroDe(null)
  }, [guardandoCobro])

  const onSubmitCobro = async (e: FormEvent) => {
    e.preventDefault()
    if (guardandoCobro || !cobroDe) return
    const pago = leerCobroCliente(cobroExtra, personaDe(cobroDe))
    if (typeof pago === 'string') return toast(pago, 'error')
    const ab = leerAbono(abonoExtra)
    if (typeof ab === 'string') return toast(ab, 'error')
    if (pago === null && ab === null) return toast('Elige cómo pagó el cliente o marca "¿Hubo abono?"', 'error')
    setGuardandoCobro(true)
    // Abono y pago son dos registros: si el segundo falla, se avisa que el primero quedó
    const hechos: string[] = []
    try {
      if (ab) {
        await crearCobro({
          vehiculoId: cobroDe.vehiculoId,
          arriendoId: cobroDe._id,
          fecha: ab.fecha,
          medio: ab.medio,
          conFactura: ab.conFactura,
          esAbono: true,
          monto: ab.monto,
          descripcion: cobroDe.cliente,
        })
        hechos.push(textoAbono(ab))
      }
      if (pago?.medio === 'efectivo') {
        await crearGasto({
          vehiculoId: cobroDe.vehiculoId,
          arriendoId: cobroDe._id,
          categoria: 'efectivo',
          monto: pago.monto,
          fecha: cobroDe.inicio,
          descripcion: descripcionEfectivoCliente(cobroDe.cliente),
          pagador: pago.recibio,
        })
        hechos.push(`Efectivo ${clp(pago.monto)} recibió ${pago.recibio}`)
      } else if (pago) {
        await crearCobro({
          vehiculoId: cobroDe.vehiculoId,
          arriendoId: cobroDe._id,
          fecha: cobroDe.inicio,
          medio: pago.medio,
          monto: pago.monto,
          descripcion: cobroDe.cliente,
        })
        hechos.push(`${MEDIO_LABEL[pago.medio]} ${clp(pago.monto)}`)
      }
      toast(`Cobro registrado — ${hechos.join(' · ')}`)
      setCobroDe(null)
    } catch (err) {
      if (hechos.length > 0) {
        // El abono quedó guardado: no repetirlo al reintentar
        setAbonoExtra(abonoVacio())
        toast(`${hechos.join(' · ')} quedó registrado, pero el pago falló: ${errMsg(err)}`, 'error')
      } else {
        toast(errMsg(err), 'error')
      }
    } finally {
      setGuardandoCobro(false)
    }
  }

  const onEliminar = async (id: Id<'arriendos'>, patente: string) => {
    const ok = await confirm({
      title: 'Eliminar arriendo',
      message: `Se eliminará el arriendo de ${patente}. Los gastos ligados a esta entrega quedarán como gastos del vehículo. Los cobros y abonos con tarjeta, factura o transferencia aún no transferidos se eliminan; los ya transferidos se mantienen.`,
      confirmLabel: 'Eliminar',
      danger: true,
    })
    if (!ok) return
    try {
      await eliminar({ id })
      toast('Arriendo eliminado')
    } catch (err) {
      toast(errMsg(err), 'error')
    }
  }

  const registro = (a: ArriendoRow) =>
    textoRegistro({
      registro: a.registradoPor ?? a.senderNombre,
      telegram: Boolean(a.telegramUser),
      verbo: 'Entregó',
      quien: personaDe(a),
      perfil,
    })
  const porPagar = (arriendos ?? []).filter((a) => !a.pagado).length
  const activasNombres = (personas ?? []).filter((p) => p.activo).map((p) => p.nombre)

  return (
    <>
      <Card
        title="Arriendos"
        right={
          arriendos && arriendos.length > 0 ? (
            <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
              {arriendos.length} entrega{arriendos.length === 1 ? '' : 's'}
              {porPagar > 0 && <span className="amber"> · {porPagar} por pagar</span>}
            </span>
          ) : null
        }
      >
        <div className="filter-stack">
          <MesFilter value={mes} onChange={setMes} />
          <PersonaFilter claves={(arriendosCargados ?? []).map((a) => personaDe(a))} value={fPersona} onChange={setFPersona} />
        </div>
        {arriendos === undefined ? (
          <Loading />
        ) : arriendos.length === 0 ? (
          <Empty icon="🚗" hint={mes || fPersona ? 'Prueba con otro mes o quita los filtros.' : 'Toca + para registrar tu primera entrega.'}>
            {mes || fPersona ? 'Sin arriendos con estos filtros' : 'Sin arriendos registrados'}
          </Empty>
        ) : isMobile ? (
          <div className="lst-grupos">
            {agrupar(arriendos, (a) => mesDe(a.inicio)).map((grupo) => (
              <section key={grupo.clave}>
                <GrupoHead
                  titulo={mesGrupo(grupo.clave)}
                  resumen={`${grupo.items.length} entrega${grupo.items.length === 1 ? '' : 's'} · ${clp(grupo.items.reduce((s, a) => s + a.totalEntrega, 0))}`}
                />
                <ul className="lst">
                  {grupo.items.map((a) => {
                    const abierta = filaAbierta === a._id
                    const sub = [`${a.dias} día${a.dias === 1 ? '' : 's'}`, a.cliente || a.dueno.nombre, a.notas].filter(Boolean).join(' · ')
                    return (
                      <li key={a._id} className={'lrow' + (abierta ? ' open' : '')}>
                        <button type="button" className="lrow-btn" aria-expanded={abierta} onClick={() => toggleFila(a._id)}>
                          <span className="lrow-main">
                            <span className="lrow-title">
                              <Patente p={a.vehiculo.patente} />
                              <span className="lrow-fechas">
                                {fechaCorta(a.inicio)} → {fechaCorta(a.termino)}
                              </span>
                            </span>
                            <span className="lrow-sub lrow-clip">{sub}</span>
                          </span>
                          <span className="lrow-right">
                            <span className="lrow-amount">{clp(a.totalEntrega)}</span>
                            <PagadoBadge pagado={a.pagado} />
                          </span>
                          <Chevron small />
                        </button>
                        {abierta && (
                          <div className="lrow-detail lrow-detail-flush">
                            {a.cliente && <div className="lrow-meta"><span>Dueño: {a.dueno.nombre}</span></div>}
                            <PagoCliente a={a} />
                            {registro(a) && <div className="registro">{registro(a)}</div>}
                            <ItemStats
                              items={[
                                { label: 'Comisión', value: clp(a.comisionDias + a.lavado), className: 'green strong' },
                                { label: 'Gastos entrega', value: clp(a.gastosEntrega) },
                                { label: 'Total', value: clp(a.totalEntrega), className: 'strong' },
                              ]}
                            />
                            <div className="lrow-actions lrow-actions-fill">
                              <button type="button" className="btn btn-sm" onClick={() => onAgregarGasto(a.vehiculoId, a._id)}>
                                + Gasto
                              </button>
                              <button type="button" className="btn btn-sm" onClick={() => abrirCobro(a)}>
                                + Cobro
                              </button>
                              {a.cerradoPor !== 'efectivo' && (
                                <button type="button" className={'btn btn-sm' + (a.pagado ? '' : ' btn-green')} onClick={() => togglePagado(a._id, !a.pagado)}>
                                  {a.pagado ? 'Desmarcar' : 'Pagado'}
                                </button>
                              )}
                              <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminar(a._id, a.vehiculo.patente)}>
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
                  <th>Patente</th>
                  <th>Dueño</th>
                  <th>Inicio</th>
                  <th>Término</th>
                  <th className="num">Días</th>
                  <th>Detalle</th>
                  <th className="num">Comisión</th>
                  <th className="num">Gastos</th>
                  <th className="num">Total</th>
                  <th>Estado</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {arriendos.map((a) => {
                  const comisionArr = a.comisionDias + a.lavado
                  return (
                    <tr key={a._id}>
                      <td>
                        <Patente p={a.vehiculo.patente} />
                      </td>
                      <td>{a.dueno.nombre}</td>
                      <td>{fecha(a.inicio)}</td>
                      <td>{fecha(a.termino)}</td>
                      <td className="num">{a.dias}</td>
                      <td className="wrap-text">
                        {a.cliente || <span className="muted">—</span>}
                        {a.notas && <div className="muted" style={{ fontSize: 11 }}>{a.notas}</div>}
                        <PagoCliente a={a} />
                        {registro(a) && <div className="registro">{registro(a)}</div>}
                      </td>
                      <td className="num green strong">{clp(comisionArr)}</td>
                      <td className="num">{clp(a.gastosEntrega)}</td>
                      <td className="num strong">{clp(a.totalEntrega)}</td>
                      <td>
                        <PagadoBadge pagado={a.pagado} />
                      </td>
                      <td>
                        <div className="actions-cell">
                          <button type="button" className="btn btn-sm" onClick={() => onAgregarGasto(a.vehiculoId, a._id)} title="Agregar gasto de esta entrega">
                            + Gasto
                          </button>
                          <button type="button" className="btn btn-sm" onClick={() => abrirCobro(a)} title="Registrar un pago o abono del cliente">
                            + Cobro
                          </button>
                          {a.cerradoPor !== 'efectivo' && (
                            <button type="button" className={'btn btn-sm' + (a.pagado ? '' : ' btn-green')} onClick={() => togglePagado(a._id, !a.pagado)}>
                              {a.pagado ? 'Desmarcar' : 'Pagado'}
                            </button>
                          )}
                          <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminar(a._id, a.vehiculo.patente)}>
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

      <Fab onClick={abrirNuevo} label="Registrar arriendo" />

      <BottomSheet
        open={abierto}
        onClose={cerrar}
        title="Registrar arriendo"
        footer={
          <button className="btn btn-primary btn-lg btn-block" type="submit" form="form-arriendo" disabled={guardando || vehiculos === undefined} aria-busy={guardando}>
            {guardando && <span className="spinner" aria-hidden="true" />}
            {guardando ? 'Guardando…' : 'Guardar arriendo'}
          </button>
        }
      >
        <form id="form-arriendo" onSubmit={onSubmit}>
          <div className="field">
            <label htmlFor={usarChips ? undefined : 'arr-vehiculo'}>Vehículo</label>
            {vehiculos === undefined ? (
              <Loading rows={1} />
            ) : activos.length === 0 ? (
              <p className="hint">Primero agrega un vehículo en la pestaña Vehículos.</p>
            ) : usarChips ? (
              <Chips
                ariaLabel="Vehículo"
                size="lg"
                options={activos.map((v) => ({ value: v._id as string, label: v.patente, sub: v.dueno.nombre }))}
                value={vehiculoId || null}
                onChange={setVehiculoId}
              />
            ) : (
              <select id="arr-vehiculo" value={vehiculoId} onChange={(e) => setVehiculoId(e.target.value)} required>
                <option value="">Seleccionar</option>
                {activos.map((v) => (
                  <option key={v._id} value={v._id}>
                    {v.patente} — {v.dueno.nombre}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="row">
            <div className="field">
              <label htmlFor="arr-inicio">Inicio</label>
              <input id="arr-inicio" type="date" value={inicio} onChange={(e) => setInicio(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="arr-dias">Días</label>
              <input
                id="arr-dias"
                className="input-dias"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                value={diasTxt}
                onChange={(e) => cambiarDias(e.target.value)}
                onFocus={(e) => e.target.select()}
                required
              />
            </div>
          </div>
          {termino && <p className="field-sub" style={{ marginTop: -6, marginBottom: 14 }}>Termina el {fecha(termino)}</p>}

          <div className="comision-box" role="status" aria-live="polite" style={{ marginBottom: 14 }}>
            <div className="comision-label">Comisión de esta entrega</div>
            <div className="comision-value">{clp(comision)}</div>
            <div className="comision-detalle">
              {dias} día{dias === 1 ? '' : 's'} × {clp(tarifaDia)}
            </div>
          </div>

          <CobroClienteFields
            idPrefix="arr-cobro"
            value={cobro}
            onChange={setCobro}
            label={abono.activo ? '¿Cómo pagó el resto?' : undefined}
          />
          <AbonoFields idPrefix="arr-abono" value={abono} onChange={setAbono} />

          <MasOpciones resumen={persona ? `Entregó ${persona}` : undefined}>
            <div className="field">
              <label>¿Quién hizo la entrega?</label>
              {personas === undefined ? (
                <Loading rows={1} />
              ) : (
                <Chips ariaLabel="Quién hizo la entrega" options={opcionesPersonas(activasNombres, persona || null)} value={persona || null} onChange={setPersona} />
              )}
            </div>
            {cobro.medio === 'efectivo' && (
              <RecibioEfectivoField
                value={cobro}
                onChange={setCobro}
                personas={personas === undefined ? undefined : activasNombres}
                personaDefault={persona}
              />
            )}
            <div className="field">
              <label htmlFor="arr-notas">Notas</label>
              <input id="arr-notas" value={notas} onChange={(e) => setNotas(e.target.value)} placeholder="Ej: entrega en aeropuerto" />
            </div>
          </MasOpciones>
        </form>
      </BottomSheet>

      <BottomSheet
        open={cobroDe !== null}
        onClose={cerrarCobro}
        title="Cobro del arriendo"
        footer={
          <button className="btn btn-primary btn-lg btn-block" type="submit" form="form-cobro-arriendo" disabled={guardandoCobro} aria-busy={guardandoCobro}>
            {guardandoCobro && <span className="spinner" aria-hidden="true" />}
            {guardandoCobro ? 'Guardando…' : 'Guardar cobro'}
          </button>
        }
      >
        {cobroDe && (
          <form id="form-cobro-arriendo" onSubmit={onSubmitCobro}>
            <p className="hint" style={{ marginTop: 0 }}>
              <Patente p={cobroDe.vehiculo.patente} /> {cobroDe.dueno.nombre} · {fechaCorta(cobroDe.inicio)} → {fechaCorta(cobroDe.termino)}
              {cobroDe.cliente && <> · {cobroDe.cliente}</>}
            </p>
            <CobroClienteFields
              idPrefix="cobro-arr"
              value={cobroExtra}
              onChange={setCobroExtra}
              label={abonoExtra.activo ? '¿Cómo pagó el resto?' : undefined}
            />
            <AbonoFields idPrefix="cobro-arr-abono" value={abonoExtra} onChange={setAbonoExtra} />
            {cobroExtra.medio === 'efectivo' && (
              <MasOpciones resumen={`Recibió ${cobroExtra.recibio || personaDe(cobroDe)}`}>
                <RecibioEfectivoField
                  value={cobroExtra}
                  onChange={setCobroExtra}
                  personas={personas === undefined ? undefined : activasNombres}
                  personaDefault={personaDe(cobroDe)}
                />
              </MasOpciones>
            )}
          </form>
        )}
      </BottomSheet>
    </>
  )
}
