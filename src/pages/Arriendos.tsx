import { useCallback, useState, type FormEvent } from 'react'
import type { FunctionReturnType } from 'convex/server'
import { usePinMutation, usePinQuery } from '../lib/convexPin'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { calcDias, clp, errMsg, fecha, fechaCorta, hoy, sumarDias } from '../lib/format'
import { useToast } from '../lib/toast'
import { useIsMobile } from '../lib/useMedia'
import { MesFilter } from '../components/MesFilter'
import { BottomSheet } from '../components/BottomSheet'
import { Fab } from '../components/Fab'
import { Chips } from '../components/Chips'
import { useConfirm } from '../lib/confirm'
import { ItemCard, ItemMeta, ItemStats } from '../components/ItemCard'
import { Card, Empty, Loading, PagadoBadge, Patente, TableWrap } from '../components/Ui'
import { PersonaFilter } from '../components/PersonaFilter'
import { usePin } from '../lib/pin'
import { opcionesPersonas, personaDe, textoRegistro } from '../lib/personas'
import { COBRO_VACIO, descripcionEfectivoCliente, leerCobroCliente, MEDIO_LABEL, type CobroClienteValue } from '../lib/cobro'
import { CobroClienteFields } from '../components/CobroCliente'

type ArriendoRow = FunctionReturnType<typeof api.arriendos.list>[number]

/** Pago del cliente de un arriendo, compacto: "Factura $120.000 → dueño $100.840 · Pendiente". */
function PagoCliente({ a }: { a: ArriendoRow }) {
  if (a.cobros.length === 0 && a.efectivoCliente === 0) return null
  return (
    <div className="pago-cliente">
      {a.cobros.map((c) => (
        <span key={c._id}>
          {MEDIO_LABEL[c.medio]} {clp(c.monto)} → dueño {clp(c.neto)} ·{' '}
          <span className={c.transferido ? 'green' : 'amber'}>{c.transferido ? 'Transferido' : 'Pendiente'}</span>
        </span>
      ))}
      {a.efectivoCliente > 0 && <span>Efectivo {clp(a.efectivoCliente)}</span>}
    </div>
  )
}

const sinPagoCliente = (a: ArriendoRow) => a.cobros.length === 0 && a.efectivoCliente === 0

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
  const [termino, setTermino] = useState(hoy())
  const [cliente, setCliente] = useState('')
  const [notas, setNotas] = useState('')
  // Quién hizo la entrega: se le debe la comisión
  const [persona, setPersona] = useState(perfil ?? '')
  const [guardando, setGuardando] = useState(false)
  const [diasTxt, setDiasTxt] = useState<string | null>(null)
  // Cómo pagó el cliente (al registrar el arriendo)
  const [cobro, setCobro] = useState<CobroClienteValue>(COBRO_VACIO)
  // "+ Cobro" de un arriendo ya registrado
  const [cobroDe, setCobroDe] = useState<ArriendoRow | null>(null)
  const [cobroExtra, setCobroExtra] = useState<CobroClienteValue>(COBRO_VACIO)
  const [guardandoCobro, setGuardandoCobro] = useState(false)

  const tarifaDia = config?.tarifaDia ?? 5000
  const dias = calcDias(inicio, termino)
  const comision = dias > 0 ? dias * tarifaDia : 0
  const activos = (vehiculos ?? []).filter((v) => v.activo)
  const usarChips = activos.length > 0 && activos.length <= 8

  const abrirNuevo = () => {
    const h = hoy()
    setInicio(h)
    setTermino(h)
    setDiasTxt(null)
    setPersona(perfil ?? '')
    setCobro(COBRO_VACIO)
    setAbierto(true)
  }

  const cerrar = useCallback(() => {
    if (guardando) return
    setAbierto(false)
  }, [guardando])

  const cambiarInicio = (nuevo: string) => {
    setInicio(nuevo)
    setDiasTxt(null)
    if (!nuevo) return
    // Mantiene la cantidad de días al mover el inicio
    setTermino(sumarDias(nuevo, Math.max(1, dias)))
  }

  const cambiarDias = (txt: string) => {
    const limpio = txt.replace(/\D/g, '').slice(0, 3)
    setDiasTxt(limpio)
    const n = parseInt(limpio, 10)
    if (inicio && n >= 1) setTermino(sumarDias(inicio, n))
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (guardando) return
    if (!vehiculoId) {
      toast('Elige el vehículo', 'error')
      return
    }
    if (!inicio || !termino) {
      toast('Completa inicio y término', 'error')
      return
    }
    if (termino < inicio) {
      toast('El término debe ser igual o posterior al inicio', 'error')
      return
    }
    if (!persona) {
      toast('Elige quién hizo la entrega', 'error')
      return
    }
    const pago = leerCobroCliente(cobro, persona)
    if (typeof pago === 'string') {
      toast(pago, 'error')
      return
    }
    setGuardando(true)
    try {
      await crear({
        vehiculoId: vehiculoId as Id<'vehiculos'>,
        inicio,
        termino,
        cliente: cliente.trim() || undefined,
        notas: notas.trim() || undefined,
        persona,
        cobro: pago ?? undefined,
      })
      toast(
        `Arriendo registrado — ${dias} día${dias === 1 ? '' : 's'}, comisión ${clp(comision)}` +
          (pago ? ` · ${MEDIO_LABEL[pago.medio]} ${clp(pago.monto)}` : ''),
      )
      setCliente('')
      setNotas('')
      setCobro(COBRO_VACIO)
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
    setCobroExtra({ ...COBRO_VACIO, medio: 'factura' })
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
    if (pago === null) return toast('Elige cómo pagó el cliente', 'error')
    setGuardandoCobro(true)
    try {
      if (pago.medio === 'efectivo') {
        await crearGasto({
          vehiculoId: cobroDe.vehiculoId,
          arriendoId: cobroDe._id,
          categoria: 'efectivo',
          monto: pago.monto,
          fecha: cobroDe.inicio,
          descripcion: descripcionEfectivoCliente(cobroDe.cliente),
          pagador: pago.recibio,
        })
        toast(`Efectivo registrado — ${clp(pago.monto)} recibió ${pago.recibio}`)
      } else {
        await crearCobro({
          vehiculoId: cobroDe.vehiculoId,
          arriendoId: cobroDe._id,
          fecha: cobroDe.inicio,
          medio: pago.medio,
          monto: pago.monto,
          descripcion: cobroDe.cliente,
        })
        toast(`Cobro registrado — ${MEDIO_LABEL[pago.medio]} ${clp(pago.monto)}`)
      }
      setCobroDe(null)
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setGuardandoCobro(false)
    }
  }

  const onEliminar = async (id: Id<'arriendos'>, patente: string) => {
    const ok = await confirm({
      title: 'Eliminar arriendo',
      message: `Se eliminará el arriendo de ${patente}. Los gastos ligados a esta entrega quedarán como gastos del vehículo. Los cobros con tarjeta o factura aún no transferidos se eliminan; los ya transferidos se mantienen.`,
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
    })
  const activasNombres = (personas ?? []).filter((p) => p.activo).map((p) => p.nombre)

  return (
    <>
      <Card
        title="Arriendos"
        right={
          arriendos && arriendos.length > 0 ? (
            <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
              {arriendos.length} entrega{arriendos.length === 1 ? '' : 's'}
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
          <div className="item-list">
            {arriendos.map((a) => {
              const comisionArr = a.comisionDias + a.lavado
              return (
                <ItemCard
                  key={a._id}
                  title={
                    <div className="item-title-stack">
                      <Patente p={a.vehiculo.patente} lg />
                      <span className="item-subtitle">{a.cliente || a.dueno.nombre}</span>
                    </div>
                  }
                  right={<PagadoBadge pagado={a.pagado} />}
                  actions={
                    <>
                      <button type="button" className="btn btn-sm" onClick={() => onAgregarGasto(a.vehiculoId, a._id)}>
                        + Gasto
                      </button>
                      {sinPagoCliente(a) && (
                        <button type="button" className="btn btn-sm" onClick={() => abrirCobro(a)}>
                          + Cobro
                        </button>
                      )}
                      <button type="button" className={'btn btn-sm' + (a.pagado ? '' : ' btn-green')} onClick={() => togglePagado(a._id, !a.pagado)}>
                        {a.pagado ? 'Desmarcar' : 'Pagado'}
                      </button>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminar(a._id, a.vehiculo.patente)}>
                        Eliminar
                      </button>
                    </>
                  }
                >
                  <ItemMeta>
                    <span>
                      {fechaCorta(a.inicio)} → {fechaCorta(a.termino)}
                    </span>
                    <span className="strong">
                      {a.dias} día{a.dias === 1 ? '' : 's'}
                    </span>
                    {a.cliente && <span>{a.dueno.nombre}</span>}
                  </ItemMeta>
                  {a.notas && <div className="item-desc">{a.notas}</div>}
                  <PagoCliente a={a} />
                  {registro(a) && <div className="registro">{registro(a)}</div>}
                  <ItemStats
                    items={[
                      { label: 'Comisión', value: clp(comisionArr), className: 'green strong' },
                      { label: 'Gastos entrega', value: clp(a.gastosEntrega) },
                      { label: 'Total', value: clp(a.totalEntrega), className: 'strong' },
                    ]}
                  />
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
                  <th>Dueño</th>
                  <th>Inicio</th>
                  <th>Término</th>
                  <th className="num">Días</th>
                  <th>Cliente</th>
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
                          {sinPagoCliente(a) && (
                            <button type="button" className="btn btn-sm" onClick={() => abrirCobro(a)} title="Registrar cómo pagó el cliente">
                              + Cobro
                            </button>
                          )}
                          <button type="button" className={'btn btn-sm' + (a.pagado ? '' : ' btn-green')} onClick={() => togglePagado(a._id, !a.pagado)}>
                            {a.pagado ? 'Desmarcar' : 'Pagado'}
                          </button>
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
              <input id="arr-inicio" type="date" value={inicio} onChange={(e) => cambiarInicio(e.target.value)} required />
              <div className="quick-row">
                <button type="button" className={'chip chip-sm' + (inicio === hoy() ? ' active' : '')} onClick={() => cambiarInicio(hoy())}>
                  Hoy
                </button>
              </div>
            </div>
            <div className="field">
              <label htmlFor="arr-termino">Término</label>
              <input id="arr-termino" type="date" value={termino} min={inicio} onChange={(e) => { setTermino(e.target.value); setDiasTxt(null) }} required />
              <div className="field-inline">
                <label htmlFor="arr-dias">Días</label>
                <input
                  id="arr-dias"
                  className="input-dias"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={diasTxt ?? String(dias)}
                  onChange={(e) => cambiarDias(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  onBlur={() => setDiasTxt(null)}
                  disabled={!inicio}
                />
              </div>
            </div>
          </div>

          <div className="field">
            <label>¿Quién hizo la entrega?</label>
            {personas === undefined ? (
              <Loading rows={1} />
            ) : (
              <Chips ariaLabel="Quién hizo la entrega" options={opcionesPersonas(activasNombres, persona || null)} value={persona || null} onChange={setPersona} />
            )}
            <p className="hint">La comisión se le debe a esta persona.</p>
          </div>

          <div className="row">
            <div className="field">
              <label htmlFor="arr-cliente">Cliente (opcional)</label>
              <input id="arr-cliente" value={cliente} onChange={(e) => setCliente(e.target.value)} placeholder="Nombre del cliente" />
            </div>
            <div className="field">
              <label htmlFor="arr-notas">Notas (opcional)</label>
              <input id="arr-notas" value={notas} onChange={(e) => setNotas(e.target.value)} placeholder="Ej: entrega en aeropuerto" />
            </div>
          </div>

          <div className="comision-box" role="status" aria-live="polite">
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
            personas={personas === undefined ? undefined : activasNombres}
            personaDefault={persona}
          />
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
              personas={personas === undefined ? undefined : activasNombres}
              personaDefault={personaDe(cobroDe)}
              permitirSin={false}
            />
          </form>
        )}
      </BottomSheet>
    </>
  )
}
