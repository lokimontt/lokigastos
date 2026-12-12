import { useCallback, useState, type FormEvent } from 'react'
import { usePinMutation, usePinQuery, usePinQueryFn } from '../lib/convexPin'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { clp, errMsg, fechaCorta, hoy, mesLabel } from '../lib/format'
import { parseMonto } from '../lib/monto'
import { useToast } from '../lib/toast'
import { useConfirm } from '../lib/confirm'
import { Chips } from '../components/Chips'
import { diasTexto, estadoVencBadge, vencimientoNombre } from '../lib/mecanica'
import { useIsMobile } from '../lib/useMedia'
import { MesFilter } from '../components/MesFilter'
import { BarChart } from '../components/BarChart'
import { BottomSheet } from '../components/BottomSheet'
import { MontoInput } from '../components/MontoInput'
import { ItemCard, ItemMeta, ItemStats } from '../components/ItemCard'
import { Card, Empty, Loading, Patente, TableWrap } from '../components/Ui'
import { Transferencias } from '../components/Transferencias'

type Props = {
  onVerAlertas?: () => void
}

type Vista = 'pendiente' | 'historial'

export function Resumen({ onVerAlertas }: Props) {
  const isMobile = useIsMobile()
  const [mes, setMes] = useState('')
  const [vista, setVista] = useState<Vista>('pendiente')
  const [hoyStr] = useState(() => hoy())
  const alertas = usePinQuery(api.vencimientos.alertasResumen, { hoy: hoyStr })
  const periodo = mes ? mesLabel(mes) : 'todo el período'

  const visibles = alertas ? alertas.urgentes.slice(0, 5) : []
  const restantes = alertas ? Math.max(0, alertas.totalAlertas - visibles.length) : 0

  return (
    <>
      <div className="filter-stack">
        <Chips
          ariaLabel="Vista"
          options={[
            { value: 'pendiente' as Vista, label: 'Por pagar' },
            { value: 'historial' as Vista, label: 'Historial de pagos' },
          ]}
          value={vista}
          onChange={setVista}
        />
        <MesFilter value={mes} onChange={setMes} />
      </div>

      {alertas && alertas.totalAlertas > 0 && (
        <section
          className={'alert-banner' + (alertas.vencidos > 0 ? '' : ' warn')}
          aria-label="Alertas de vencimientos"
        >
          <div className="alert-banner-head">
            <div className="alert-banner-title">
              <span>Alertas de vencimientos</span>
              {alertas.vencidos > 0 && (
                <span className="badge badge-red">
                  {alertas.vencidos} vencido{alertas.vencidos === 1 ? '' : 's'}
                </span>
              )}
              {alertas.porVencer > 0 && <span className="badge badge-amber">{alertas.porVencer} por vencer</span>}
            </div>
            {onVerAlertas && (
              <button type="button" className="btn btn-sm" onClick={onVerAlertas}>
                Ver todas
              </button>
            )}
          </div>
          <div className="alert-banner-list">
            {visibles.map((u) => (
              <div key={u._id} className="alert-banner-row">
                <div className="alert-banner-item">
                  <Patente p={u.patente} />
                  <span className="alert-banner-name">{vencimientoNombre(u.tipo, u.titulo)}</span>
                </div>
                <span className={'badge ' + estadoVencBadge(u.estado)}>{diasTexto(u.diasRestantes, false)}</span>
              </div>
            ))}
          </div>
          {restantes > 0 && (
            <div className="alert-banner-more">
              +{restantes} alerta{restantes === 1 ? '' : 's'} más en Taller
            </div>
          )}
        </section>
      )}

      {vista === 'pendiente' ? (
        <PorPagar mes={mes} periodo={periodo} isMobile={isMobile} />
      ) : (
        <Historial mes={mes} periodo={periodo} />
      )}
    </>
  )
}

type Pendientes = FunctionReturnType<typeof api.reportes.pendientes>
type PersonaRow = Pendientes['porPersona'][number]
type VehRow = Pendientes['porVehiculo'][number]

/** Inicio "Por pagar": solo lo abierto; nada pagado aparece ni suma. */
function PorPagar({ mes, periodo, isMobile }: { mes: string; periodo: string; isMobile: boolean }) {
  const r = usePinQuery(api.reportes.pendientes, { mes: mes || undefined })

  if (r === undefined) return <Loading rows={5} />

  const nada = r.porPersona.length === 0 && r.porVehiculo.length === 0
  const desglose = [
    r.comisionDias > 0 && `Comisión días ${clp(r.comisionDias)}`,
    r.lavado > 0 && `Lavados ${clp(r.lavado)}`,
    r.gastos > 0 && `Gastos ${clp(r.gastos)}`,
    r.creditoDescontado > 0 && `Abono/efectivo a favor −${clp(r.creditoDescontado)}`,
  ].filter(Boolean)

  return (
    <>
      <div className="metric-grid">
        <div className="metric destacada">
          <div className="metric-label">Por pagar{mes ? ' · ' + periodo : ''}</div>
          {nada ? (
            <>
              <div className="metric-value">Todo pagado ✓</div>
              <div className="metric-sub">{mes ? 'No queda nada pendiente de ' + periodo + '.' : 'No queda nada pendiente.'}</div>
            </>
          ) : (
            <>
              <div className="metric-value">{r.porPagar > 0 ? clp(r.porPagar) : 'Nada ✓'}</div>
              {desglose.length > 0 && <div className="metric-sub">{desglose.join(' · ')}</div>}
              {mes && r.bruto > 0 && (
                <div className="metric-sub">Monto bruto del mes: el abono o efectivo a favor se descuenta en cada persona.</div>
              )}
              {r.totalEntregar > 0 && (
                <div className="metric-pending">
                  <span className="badge badge-red">Efectivo por entregar a dueños {clp(r.totalEntregar)}</span>
                </div>
              )}
            </>
          )}
        </div>
        {r.bruto > 0 && (
          <>
            <div className="metric">
              <div className="metric-label">Días por pagar</div>
              <div className="metric-value">{r.dias}</div>
              <div className="metric-sub">
                {r.entregas} entrega{r.entregas === 1 ? '' : 's'}
              </div>
            </div>
            <div className="metric">
              <div className="metric-label">Gastos por pagar</div>
              <div className="metric-value">{clp(r.gastos)}</div>
            </div>
          </>
        )}
      </div>

      {r.porPersona.length > 0 && <PorPersona personas={r.porPersona} />}

      {r.porCategoria.length > 0 && (
        <Card title="Por pagar por categoría" className="card-compact">
          <BarChart data={r.porCategoria} />
        </Card>
      )}

      {r.porVehiculo.length > 0 && <PorVehiculo r={r} mes={mes} periodo={periodo} isMobile={isMobile} />}

      <Transferencias mes={mes} periodo={periodo} />
    </>
  )
}

function PorPersona({ personas }: { personas: PersonaRow[] }) {
  const toast = useToast()
  const confirm = useConfirm()
  const abonar = usePinMutation(api.pagos.abonar)
  const entregar = usePinMutation(api.pagos.entregarEfectivo)
  const [ocupado, setOcupado] = useState<string | null>(null)

  // Hoja "Abonar"
  const [abonoPara, setAbonoPara] = useState<string | null>(null)
  const [monto, setMonto] = useState('')
  const [fechaA, setFechaA] = useState(hoy())
  const [nota, setNota] = useState('')
  const [guardando, setGuardando] = useState(false)

  const abrirAbono = (persona: string) => {
    setMonto('')
    setNota('')
    setFechaA(hoy())
    setAbonoPara(persona)
  }
  const cerrarAbono = useCallback(() => {
    if (!guardando) setAbonoPara(null)
  }, [guardando])

  const onAbonar = async (e: FormEvent) => {
    e.preventDefault()
    if (guardando || !abonoPara) return
    const montoNum = parseMonto(monto)
    if (!montoNum || montoNum <= 0) return toast('Ingresa el monto', 'error')
    if (!fechaA) return toast('Ingresa la fecha', 'error')
    setGuardando(true)
    try {
      const res = await abonar({ persona: abonoPara, monto: montoNum, fecha: fechaA, nota: nota.trim() || undefined })
      toast(
        res.cubierto > 0
          ? `Abono de ${clp(montoNum)} registrado: pagó ${clp(res.cubierto)} ✓`
          : `Abono de ${clp(montoNum)} registrado ✓`,
      )
      setAbonoPara(null)
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setGuardando(false)
    }
  }

  const onEntregado = async (persona: string, e: PersonaRow['entregar'][number]) => {
    if (!e.duenoId || ocupado) return
    const ok = await confirm({
      title: 'Efectivo entregado',
      message: (
        <>
          {persona} le entregó <strong>{clp(e.monto)}</strong> en efectivo a <strong>{e.dueno}</strong>.
          <br />
          <br />
          Queda en el historial de pagos y se puede deshacer.
        </>
      ),
      confirmLabel: 'Entregado ' + clp(e.monto),
    })
    if (!ok) return
    const clave = persona + e.duenoId
    setOcupado(clave)
    try {
      const monto = await entregar({ persona, duenoId: e.duenoId as Id<'duenos'> })
      toast(`${persona} entregó ${clp(monto)} a ${e.dueno} ✓`)
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setOcupado(null)
    }
  }

  return (
    <>
      <Card title="Por persona">
        <div className="item-list">
          {personas.map((p) => {
            const anticipo = p.bruto === 0 && p.abono > 0
            return (
              <ItemCard
                key={p.nombre}
                title={
                  <div className="item-title-stack">
                    <span className="item-name">{p.nombre}</span>
                    <span className="item-subtitle">
                      {p.saldo > 0 ? 'Se le debe' : p.entregar.length > 0 ? 'Tiene efectivo de un dueño' : 'Nada por pagar'}
                    </span>
                  </div>
                }
                right={
                  p.saldo > 0 ? (
                    <span className="item-amount">{clp(p.saldo)}</span>
                  ) : anticipo ? (
                    <span className="badge badge-green">Abono a favor {clp(p.abono)}</span>
                  ) : undefined
                }
                actions={
                  <button type="button" className="btn btn-sm" onClick={() => abrirAbono(p.nombre)}>
                    Abonar
                  </button>
                }
              >
                {p.bruto > 0 && (p.abono > 0 || p.efectivo > 0) && (
                  <ItemStats
                    items={[
                      { label: 'Por pagar', value: clp(p.bruto) },
                      ...(p.abono > 0 ? [{ label: 'Abono a favor', value: '−' + clp(p.abono), className: 'monto-efectivo' }] : []),
                      ...(p.efectivo > 0 ? [{ label: 'Efectivo que tiene', value: '−' + clp(p.efectivo), className: 'monto-efectivo' }] : []),
                    ]}
                  />
                )}
                {p.entregar.map((e) => (
                  <div key={e.duenoId || 'sin-dueno'} className="item-total" style={{ marginTop: 8 }}>
                    <span className="badge badge-red">
                      Debe entregar {clp(e.monto)} a {e.dueno}
                    </span>
                    {e.duenoId && (
                      <button
                        type="button"
                        className="btn btn-sm btn-green"
                        disabled={ocupado !== null}
                        aria-busy={ocupado === p.nombre + e.duenoId}
                        onClick={() => onEntregado(p.nombre, e)}
                      >
                        {ocupado === p.nombre + e.duenoId && <span className="spinner" aria-hidden="true" />}
                        Entregado
                      </button>
                    )}
                  </div>
                ))}
                {anticipo && <p className="hint">Se descontará de lo próximo que se le deba.</p>}
              </ItemCard>
            )
          })}
        </div>
      </Card>

      <BottomSheet
        open={abonoPara !== null}
        onClose={cerrarAbono}
        title={'Abonar a ' + (abonoPara ?? '')}
        footer={
          <button className="btn btn-primary btn-lg btn-block" type="submit" form="form-abono" disabled={guardando} aria-busy={guardando}>
            {guardando && <span className="spinner" aria-hidden="true" />}
            {guardando ? 'Guardando…' : 'Registrar abono'}
          </button>
        }
      >
        <form id="form-abono" onSubmit={onAbonar}>
          <div className="row">
            <div className="field">
              <label htmlFor="abono-monto">Monto</label>
              <MontoInput id="abono-monto" value={monto} onChange={setMonto} required />
            </div>
            <div className="field">
              <label htmlFor="abono-fecha">Fecha</label>
              <input id="abono-fecha" type="date" value={fechaA} onChange={(e) => setFechaA(e.target.value)} required />
            </div>
          </div>
          <div className="field">
            <label htmlFor="abono-nota">Nota (opcional)</label>
            <input id="abono-nota" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej: transferencia parcial" />
          </div>
          <p className="hint">
            Pago parcial a cuenta. Paga primero los registros más antiguos que alcance a cubrir; lo que sobre queda a favor para lo
            próximo.
          </p>
        </form>
      </BottomSheet>
    </>
  )
}

function PorVehiculo({ r, mes, periodo, isMobile }: { r: Pendientes; mes: string; periodo: string; isMobile: boolean }) {
  const toast = useToast()
  const confirm = useConfirm()
  const pagar = usePinMutation(api.pagos.pagarPendiente)
  const previsualizar = usePinQueryFn(api.pagos.previsualizarPago)
  const [fDueno, setFDueno] = useState('')
  const [pagando, setPagando] = useState<string | null>(null)

  const duenos = [...new Map(r.porVehiculo.map((v) => [v.duenoId, v.dueno])).entries()]
    .map(([id, nombre]) => ({ id, nombre }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
  const duenoSel = duenos.find((d) => d.id === fDueno)
  const vehs = duenoSel ? r.porVehiculo.filter((v) => v.duenoId === fDueno) : r.porVehiculo
  const suma = (k: 'dias' | 'comisionDias' | 'lavado' | 'gastos' | 'pendiente') => vehs.reduce((s, v) => s + v[k], 0)
  const tot = {
    dias: suma('dias'),
    comisionDias: suma('comisionDias'),
    lavado: suma('lavado'),
    gastos: suma('gastos'),
    pendiente: suma('pendiente'),
  }

  const registrarPago = async (lista: VehRow[], etiqueta: string, clave: string) => {
    if (lista.length === 0 || pagando) return
    const args = { vehiculoIds: lista.map((v) => v.vehiculoId), mes: mes || undefined }
    setPagando(clave)
    let prev: FunctionReturnType<typeof api.pagos.previsualizarPago>
    try {
      prev = await previsualizar(args)
    } catch (err) {
      toast(errMsg(err), 'error')
      setPagando(null)
      return
    }
    setPagando(null)
    const ok = await confirm({
      title: 'Registrar pago',
      message: (
        <>
          Se marcarán como pagados los arriendos y gastos pendientes de <strong>{etiqueta}</strong> ({periodo}).
          <br />
          <br />
          Por pagar: <strong>{clp(prev.bruto)}</strong>
          {prev.creditoUsado > 0 && (
            <>
              <br />
              Abono / efectivo descontado: <strong>−{clp(prev.creditoUsado)}</strong>
            </>
          )}
          <br />
          Monto a transferir: <strong>{clp(prev.aTransferir)}</strong>
          {prev.porPersona.length > 1 && (
            <>
              <br />
              {prev.porPersona.map((p) => `${p.persona} ${clp(p.aTransferir)}`).join(' · ')}
            </>
          )}
        </>
      ),
      confirmLabel: 'Pagar ' + clp(prev.aTransferir),
    })
    if (!ok) return
    setPagando(clave)
    try {
      const res = await pagar(args)
      toast(`${etiqueta}: pago registrado (${clp(res.monto)}) ✓`)
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setPagando(null)
    }
  }

  const botonPagar = (v: VehRow) => (
    <button
      type="button"
      className="btn btn-sm btn-green"
      disabled={pagando !== null}
      aria-busy={pagando === v.vehiculoId}
      onClick={() => registrarPago([v], v.patente, v.vehiculoId)}
    >
      {pagando === v.vehiculoId && <span className="spinner" aria-hidden="true" />}
      Pagar
    </button>
  )

  const pagarTodo = (
    <button
      type="button"
      className="btn btn-sm btn-green"
      disabled={pagando !== null}
      aria-busy={pagando === 'todo'}
      onClick={() => registrarPago(vehs, duenoSel ? duenoSel.nombre : 'todos los autos', 'todo')}
    >
      {pagando === 'todo' && <span className="spinner" aria-hidden="true" />}
      {duenoSel ? `Pagar todo de ${duenoSel.nombre}` : 'Pagar todo'}
    </button>
  )

  return (
    <Card
      title="Por vehículo"
      right={
        <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
          {vehs.length} con pendiente
        </span>
      }
    >
      {duenos.length > 1 && (
        <div className="filter-stack">
          <Chips
            ariaLabel="Filtrar por dueño"
            layout="scroll"
            options={[{ value: '', label: 'Todos los dueños' }, ...duenos.map((d) => ({ value: d.id, label: d.nombre }))]}
            value={fDueno}
            onChange={setFDueno}
          />
        </div>
      )}
      {isMobile ? (
        <div className="item-list">
          {vehs.map((v) => (
            <ItemCard
              key={v.vehiculoId}
              title={
                <div className="item-title-stack">
                  <Patente p={v.patente} lg />
                  <span className="item-subtitle">
                    {v.dueno}
                    {v.dias > 0 && ` · ${v.dias} ${v.dias === 1 ? 'día' : 'días'}`}
                  </span>
                </div>
              }
              right={<span className="item-amount">{clp(v.pendiente)}</span>}
              actions={botonPagar(v)}
            >
              <ItemStats
                items={[
                  { label: 'Com. días', value: clp(v.comisionDias), className: 'green strong' },
                  { label: 'Lavado', value: clp(v.lavado), className: 'green' },
                  { label: 'Gastos', value: clp(v.gastos) },
                ]}
              />
            </ItemCard>
          ))}
          <div className="item item-total">
            <span>{duenoSel ? 'Total ' + duenoSel.nombre : 'Total'}</span>
            <div className="item-right-stack">
              <span className="strong">{clp(tot.pendiente)}</span>
              {pagarTodo}
            </div>
          </div>
        </div>
      ) : (
        <TableWrap>
          <table>
            <thead>
              <tr>
                <th>Patente</th>
                <th>Dueño</th>
                <th className="num">Días</th>
                <th className="num">Com. días</th>
                <th className="num">Lavado</th>
                <th className="num">Gastos</th>
                <th className="num">Por pagar</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {vehs.map((v) => (
                <tr key={v.vehiculoId}>
                  <td>
                    <Patente p={v.patente} />
                  </td>
                  <td>
                    <button type="button" className="btn-link" onClick={() => setFDueno(v.duenoId)} title="Ver solo este dueño">
                      {v.dueno}
                    </button>
                  </td>
                  <td className="num">{v.dias}</td>
                  <td className="num green">{clp(v.comisionDias)}</td>
                  <td className="num green">{clp(v.lavado)}</td>
                  <td className="num">{clp(v.gastos)}</td>
                  <td className="num strong">{clp(v.pendiente)}</td>
                  <td className="actions-cell">{botonPagar(v)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2}>{duenoSel ? 'Total ' + duenoSel.nombre : 'Total'}</td>
                <td className="num">{tot.dias}</td>
                <td className="num green">{clp(tot.comisionDias)}</td>
                <td className="num green">{clp(tot.lavado)}</td>
                <td className="num">{clp(tot.gastos)}</td>
                <td className="num">{clp(tot.pendiente)}</td>
                <td className="actions-cell">{pagarTodo}</td>
              </tr>
            </tfoot>
          </table>
        </TableWrap>
      )}
    </Card>
  )
}

type PagoRow = FunctionReturnType<typeof api.pagos.historial>[number]

function tipoLabel(p: PagoRow): { label: string; badge: string } {
  switch (p.tipo) {
    case 'transferencia':
      return { label: 'Transferencia', badge: 'badge-green' }
    case 'efectivo':
      return { label: p.conAbono ? 'Pagado con abono' : 'Pagado con efectivo', badge: 'badge-teal' }
    case 'abono':
      return { label: 'Abono', badge: 'badge-blue' }
    case 'entrega':
      return { label: 'Efectivo entregado al dueño', badge: 'badge-amber' }
  }
}

function Historial({ mes, periodo }: { mes: string; periodo: string }) {
  const toast = useToast()
  const confirm = useConfirm()
  const pagos = usePinQuery(api.pagos.historial, { mes: mes || undefined })
  const deshacer = usePinMutation(api.pagos.deshacer)
  const [ocupado, setOcupado] = useState<string | null>(null)

  const onDeshacer = async (p: PagoRow) => {
    if (ocupado) return
    const { label } = tipoLabel(p)
    const ok = await confirm({
      title: 'Deshacer pago',
      message:
        p.tipo === 'abono'
          ? `Se eliminará el abono de ${clp(p.monto)} a ${p.persona}.`
          : p.tipo === 'entrega'
            ? `${p.persona} vuelve a quedar con ${clp(p.monto)} por entregar a ${p.dueno ?? 'el dueño'}.`
            : `${label} de ${p.persona} (${fechaCorta(p.fecha)}): los registros que pagó vuelven a quedar pendientes` +
              (p.creditoUsado > 0 ? ` y se devuelven ${clp(p.creditoUsado)} de abono/efectivo a favor.` : '.'),
      confirmLabel: 'Deshacer',
      danger: true,
    })
    if (!ok) return
    setOcupado(p._id)
    try {
      await deshacer({ id: p._id })
      toast('Pago deshecho')
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setOcupado(null)
    }
  }

  return (
    <Card title={'Historial de pagos · ' + periodo}>
      {pagos === undefined ? (
        <Loading />
      ) : pagos.length === 0 ? (
        <Empty icon="🧾" hint="Aquí quedan las transferencias, abonos y el efectivo usado o entregado.">
          Sin pagos registrados{mes ? ' en ' + periodo : ''}
        </Empty>
      ) : (
        <div className="item-list">
          {pagos.map((p) => {
            const { label, badge } = tipoLabel(p)
            const registros = [
              p.arriendos > 0 && `${p.arriendos} arriendo${p.arriendos === 1 ? '' : 's'}`,
              p.gastos > 0 && `${p.gastos} gasto${p.gastos === 1 ? '' : 's'}`,
            ].filter(Boolean)
            return (
              <ItemCard
                key={p._id}
                title={
                  <div className="item-title-stack">
                    <span className="item-name">{p.persona}</span>
                    <span className="item-subtitle">
                      <span className={'badge ' + badge}>{label}</span>
                    </span>
                  </div>
                }
                right={<span className="item-amount">{clp(p.monto)}</span>}
                actions={
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={ocupado !== null}
                    aria-busy={ocupado === p._id}
                    onClick={() => onDeshacer(p)}
                  >
                    {ocupado === p._id && <span className="spinner" aria-hidden="true" />}
                    Deshacer
                  </button>
                }
              >
                <ItemMeta>
                  <span>{fechaCorta(p.fecha)}</span>
                  {registros.length > 0 && <span>{registros.join(' y ')}</span>}
                  {p.tipo === 'transferencia' && p.creditoUsado > 0 && <span>descontado {clp(p.creditoUsado)} a favor</span>}
                  {p.tipo === 'abono' && p.aplicado !== undefined && (
                    <span>{p.aplicado >= p.monto ? 'usado completo' : `usado ${clp(p.aplicado)}`}</span>
                  )}
                  {p.dueno && <span>a {p.dueno}</span>}
                  {p.registradoPor ? <span>Registró: {p.registradoPor}</span> : p.tipo === 'efectivo' && <span>Automático</span>}
                </ItemMeta>
                {p.nota && <div className="item-desc">{p.nota}</div>}
              </ItemCard>
            )
          })}
        </div>
      )}
    </Card>
  )
}
