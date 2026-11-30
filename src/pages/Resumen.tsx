import { useState } from 'react'
import { usePinMutation, usePinQuery } from '../lib/convexPin'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../convex/_generated/api'
import { clp, errMsg, hoy, mesLabel } from '../lib/format'
import { useToast } from '../lib/toast'
import { useConfirm } from '../lib/confirm'
import { Chips } from '../components/Chips'
import { diasTexto, estadoVencBadge, vencimientoNombre } from '../lib/mecanica'
import { useIsMobile } from '../lib/useMedia'
import { MesFilter } from '../components/MesFilter'
import { BarChart } from '../components/BarChart'
import { ItemCard, ItemStats } from '../components/ItemCard'
import { Card, Empty, Loading, Patente, SaldoBadge, TableWrap } from '../components/Ui'
import { Transferencias } from '../components/Transferencias'

type Props = {
  onVerAlertas?: () => void
}

export function Resumen({ onVerAlertas }: Props) {
  const isMobile = useIsMobile()
  const [mes, setMes] = useState('')
  const [hoyStr] = useState(() => hoy())
  const r = usePinQuery(api.reportes.resumen, { mes: mes || undefined })
  const alertas = usePinQuery(api.vencimientos.alertasResumen, { hoy: hoyStr })
  const periodo = mes ? mesLabel(mes) : 'todo el período'

  const visibles = alertas ? alertas.urgentes.slice(0, 5) : []
  const restantes = alertas ? Math.max(0, alertas.totalAlertas - visibles.length) : 0

  return (
    <>
      <div className="filter-stack">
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

      {r === undefined ? (
        <Loading rows={5} />
      ) : (
        <>
          <div className="metric-grid">
            <div className="metric destacada">
              <div className="metric-label">Total a pagar · {periodo}</div>
              <div className="metric-value">{clp(r.totalPagarViviana)}</div>
              <div className="metric-sub">
                Comisión días {clp(r.comisionDias)} · Lavados {clp(r.comisionLavado)} · Gastos {clp(r.totalGastos)}
                {r.totalEfectivo > 0 && <> · Efectivo recibido −{clp(r.totalEfectivo)}</>}
              </div>
              {(r.totalPendiente !== 0 || r.totalPagarViviana > 0) && (
                <div className="metric-pending">
                  <SaldoBadge pendiente={r.totalPendiente} prefijo="Pendiente por pagar: " alDia="Todo pagado" />
                </div>
              )}
            </div>
            <div className="metric">
              <div className="metric-label">Total comisión</div>
              <div className="metric-value green">{clp(r.totalComision)}</div>
            </div>
            <div className="metric">
              <div className="metric-label">Total gastos</div>
              <div className="metric-value">{clp(r.totalGastos)}</div>
            </div>
            <div className="metric">
              <div className="metric-label">Días arrendados</div>
              <div className="metric-value">{r.totalDias}</div>
              <div className="metric-sub">
                {r.arriendos} entrega{r.arriendos === 1 ? '' : 's'}
              </div>
            </div>
            <div className="metric">
              <div className="metric-label">Por días · lavados</div>
              <div className="metric-value green">{clp(r.comisionDias)}</div>
              <div className="metric-sub">Lavados {clp(r.comisionLavado)}</div>
            </div>
          </div>

          {r.porPersona.length > 0 && (
            <Card title="A pagar por persona">
              {isMobile ? (
                <div className="item-list">
                  {r.porPersona.map((p) => (
                    <ItemCard
                      key={p.nombre}
                      title={
                        <div className="item-title-stack">
                          <span className="item-name">{p.nombre}</span>
                          <span className="item-subtitle">
                            {p.dias} {p.dias === 1 ? 'día' : 'días'}
                          </span>
                        </div>
                      }
                      right={
                        <div className="item-right-stack">
                          <span className="item-amount">{clp(p.total)}</span>
                          <SaldoBadge pendiente={p.pendiente} prefijo="Pendiente " alDia="Al día" />
                        </div>
                      }
                    >
                      <ItemStats
                        items={[
                          { label: 'Comisión días', value: clp(p.comisionDias), className: 'green strong' },
                          { label: 'Lavado', value: clp(p.lavado), className: 'green' },
                          { label: 'Gastos', value: clp(p.gastos) },
                          ...(p.efectivo > 0 ? [{ label: 'Efectivo', value: '−' + clp(p.efectivo), className: 'monto-efectivo' }] : []),
                        ]}
                      />
                    </ItemCard>
                  ))}
                  {r.porPersona.length > 1 && (
                    <div className="item item-total">
                      <span>Total</span>
                      <div className="item-right-stack">
                        <span className="strong">{clp(r.totalPagarViviana)}</span>
                        <SaldoBadge pendiente={r.totalPendiente} prefijo="Pendiente " alDia="Al día" />
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <TableWrap>
                  <table>
                    <thead>
                      <tr>
                        <th>Persona</th>
                        <th className="num">Días</th>
                        <th className="num">Comisión días</th>
                        <th className="num">Lavado</th>
                        <th className="num">Gastos</th>
                        <th className="num">Total</th>
                        <th className="num">Pendiente</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.porPersona.map((p) => (
                        <tr key={p.nombre}>
                          <td className="strong">{p.nombre}</td>
                          <td className="num">{p.dias}</td>
                          <td className="num green">{clp(p.comisionDias)}</td>
                          <td className="num green">{clp(p.lavado)}</td>
                          <td className="num">{clp(p.gastos)}</td>
                          <td className="num strong">
                          {clp(p.total)}
                          {p.efectivo > 0 && <div className="monto-efectivo" style={{ fontSize: 11, fontWeight: 400 }}>incl. efectivo −{clp(p.efectivo)}</div>}
                        </td>
                          <td className="num">
                            <SaldoBadge pendiente={p.pendiente} prefijo="" alDia="Al día" />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    {r.porPersona.length > 1 && (
                      <tfoot>
                        <tr>
                          <td>Total</td>
                          <td className="num">{r.totalDias}</td>
                          <td className="num green">{clp(r.comisionDias)}</td>
                          <td className="num green">{clp(r.comisionLavado)}</td>
                          <td className="num">{clp(r.totalGastos)}</td>
                          <td className="num">{clp(r.totalPagarViviana)}</td>
                          <td className="num">
                            <SaldoBadge pendiente={r.totalPendiente} prefijo="" alDia="Al día" />
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </TableWrap>
              )}
            </Card>
          )}

          <Card title="Gastos por categoría" className="card-compact">
            <BarChart data={r.porCategoria} />
          </Card>

          <PorVehiculo r={r} mes={mes} periodo={periodo} isMobile={isMobile} />

          <Transferencias mes={mes} periodo={periodo} />
        </>
      )}
    </>
  )
}

type ResumenData = FunctionReturnType<typeof api.reportes.resumen>
type VehRow = ResumenData['porVehiculo'][number]

function PorVehiculo({ r, mes, periodo, isMobile }: { r: ResumenData; mes: string; periodo: string; isMobile: boolean }) {
  const toast = useToast()
  const confirm = useConfirm()
  const pagar = usePinMutation(api.pagos.pagarPendiente)
  const [fDueno, setFDueno] = useState('')
  const [pagando, setPagando] = useState<string | null>(null)

  const duenos = [...new Map(r.porVehiculo.map((v) => [v.duenoId, v.dueno])).entries()]
    .map(([id, nombre]) => ({ id, nombre }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
  const duenoSel = duenos.find((d) => d.id === fDueno)
  const filtroActivo = Boolean(duenoSel)
  const vehs = filtroActivo ? r.porVehiculo.filter((v) => v.duenoId === fDueno) : r.porVehiculo
  const suma = (k: 'dias' | 'comisionDias' | 'lavado' | 'gastos' | 'efectivo' | 'total' | 'pendiente') =>
    vehs.reduce((s, v) => s + v[k], 0)
  const tot = {
    dias: suma('dias'),
    comisionDias: suma('comisionDias'),
    lavado: suma('lavado'),
    gastos: suma('gastos'),
    efectivo: suma('efectivo'),
    total: suma('total'),
    pendiente: suma('pendiente'),
  }
  const alDia = vehs.filter((v) => v.pendiente === 0).length

  const registrarPago = async (lista: VehRow[], etiqueta: string, clave: string) => {
    const conSaldo = lista.filter((v) => v.pendiente !== 0)
    if (conSaldo.length === 0 || pagando) return
    const neto = conSaldo.reduce((s, v) => s + v.pendiente, 0)
    const ok = await confirm({
      title: 'Registrar pago',
      message: (
        <>
          Se marcarán como pagados los arriendos y gastos pendientes de <strong>{etiqueta}</strong> ({periodo}), y el
          efectivo recibido quedará descontado.
          <br />
          <br />
          {neto >= 0 ? 'Monto a pagar: ' : 'Efectivo de más a devolver: '}
          <strong>{clp(Math.abs(neto))}</strong>
        </>
      ),
      confirmLabel: neto >= 0 ? 'Pagar ' + clp(neto) : 'Liquidar',
    })
    if (!ok) return
    setPagando(clave)
    try {
      const res = await pagar({ vehiculoIds: conSaldo.map((v) => v.vehiculoId), mes: mes || undefined })
      toast(`${etiqueta}: pago registrado (${clp(res.monto)}) ✓`)
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setPagando(null)
    }
  }

  const botonPagar = (v: VehRow) =>
    v.pendiente === 0 ? null : (
      <button
        type="button"
        className="btn btn-sm btn-green"
        disabled={pagando !== null}
        aria-busy={pagando === v.vehiculoId}
        onClick={() => registrarPago([v], v.patente, v.vehiculoId)}
      >
        {pagando === v.vehiculoId && <span className="spinner" aria-hidden="true" />}
        {v.pendiente > 0 ? 'Pagar' : 'Liquidar'}
      </button>
    )

  const pagarTodo =
    tot.pendiente !== 0 || vehs.some((v) => v.pendiente !== 0) ? (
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
    ) : null

  return (
    <Card
      title="Por vehículo"
      right={
        vehs.length > 0 ? (
          <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
            {alDia === vehs.length ? 'Todos al día' : `${vehs.length - alDia} con saldo · ${alDia} al día`}
          </span>
        ) : null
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
      {vehs.length === 0 ? (
        <Empty icon="🚗" hint="Registra arriendos y gastos para ver el detalle por vehículo.">
          Sin movimientos en el período
        </Empty>
      ) : isMobile ? (
        <div className="item-list">
          {vehs.map((v) => (
            <ItemCard
              key={v.vehiculoId}
              title={
                <div className="item-title-stack">
                  <Patente p={v.patente} lg />
                  <span className="item-subtitle">
                    {v.dueno} · {v.dias} {v.dias === 1 ? 'día' : 'días'}
                  </span>
                </div>
              }
              right={
                <div className="item-right-stack">
                  <span className="item-amount">{clp(v.total)}</span>
                  <SaldoBadge pendiente={v.pendiente} prefijo="Pendiente " alDia="Al día ✓" />
                </div>
              }
              actions={v.pendiente !== 0 ? botonPagar(v) : undefined}
            >
              <ItemStats
                items={[
                  { label: 'Com. días', value: clp(v.comisionDias), className: 'green strong' },
                  { label: 'Lavado', value: clp(v.lavado), className: 'green' },
                  { label: 'Gastos', value: clp(v.gastos) },
                  ...(v.efectivo > 0 ? [{ label: 'Efectivo', value: '−' + clp(v.efectivo), className: 'monto-efectivo' }] : []),
                ]}
              />
            </ItemCard>
          ))}
          <div className="item item-total">
            <span>{duenoSel ? 'Total ' + duenoSel.nombre : 'Total'}</span>
            <div className="item-right-stack">
              <span className="strong">{clp(tot.total)}</span>
              <SaldoBadge pendiente={tot.pendiente} prefijo="Pendiente " alDia="Al día ✓" />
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
                <th className="num">Total</th>
                <th className="num">Pendiente</th>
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
                  <td className="num strong">
                    {clp(v.total)}
                    {v.efectivo > 0 && (
                      <div className="monto-efectivo" style={{ fontSize: 11, fontWeight: 400 }}>
                        incl. efectivo −{clp(v.efectivo)}
                      </div>
                    )}
                  </td>
                  <td className="num">
                    <SaldoBadge pendiente={v.pendiente} prefijo="" alDia="Al día ✓" />
                  </td>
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
                <td className="num">{clp(tot.total)}</td>
                <td className="num">
                  <SaldoBadge pendiente={tot.pendiente} prefijo="" alDia="Al día ✓" />
                </td>
                <td className="actions-cell">{pagarTodo}</td>
              </tr>
            </tfoot>
          </table>
        </TableWrap>
      )}
    </Card>
  )
}
