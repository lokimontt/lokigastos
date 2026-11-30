import { useState } from 'react'
import { usePinQuery } from '../lib/convexPin'
import { api } from '../../convex/_generated/api'
import { clp, hoy, mesLabel } from '../lib/format'
import { diasTexto, estadoVencBadge, vencimientoNombre } from '../lib/mecanica'
import { useIsMobile } from '../lib/useMedia'
import { MesFilter } from '../components/MesFilter'
import { BarChart } from '../components/BarChart'
import { ItemCard, ItemStats } from '../components/ItemCard'
import { Card, Empty, Loading, Patente, TableWrap } from '../components/Ui'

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
              </div>
              {(r.totalPendiente > 0 || r.totalPagarViviana > 0) && (
                <div className="metric-pending">
                  {r.totalPendiente > 0 ? (
                    <span className="badge badge-amber">Pendiente por pagar: {clp(r.totalPendiente)}</span>
                  ) : (
                    <span className="badge badge-green">Todo pagado</span>
                  )}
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
                          {p.pendiente > 0 ? (
                            <span className="badge badge-amber">Pendiente {clp(p.pendiente)}</span>
                          ) : (
                            <span className="badge badge-green">Al día</span>
                          )}
                        </div>
                      }
                    >
                      <ItemStats
                        items={[
                          { label: 'Comisión días', value: clp(p.comisionDias), className: 'green strong' },
                          { label: 'Lavado', value: clp(p.lavado), className: 'green' },
                          { label: 'Gastos', value: clp(p.gastos) },
                        ]}
                      />
                    </ItemCard>
                  ))}
                  {r.porPersona.length > 1 && (
                    <div className="item item-total">
                      <span>Total</span>
                      <div className="item-right-stack">
                        <span className="strong">{clp(r.totalPagarViviana)}</span>
                        {r.totalPendiente > 0 ? (
                          <span className="badge badge-amber">Pendiente {clp(r.totalPendiente)}</span>
                        ) : (
                          <span className="badge badge-green">Al día</span>
                        )}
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
                          <td className="num strong">{clp(p.total)}</td>
                          <td className="num">
                            {p.pendiente > 0 ? (
                              <span className="badge badge-amber">{clp(p.pendiente)}</span>
                            ) : (
                              <span className="badge badge-green">Al día</span>
                            )}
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
                            {r.totalPendiente > 0 ? (
                              <span className="badge badge-amber">{clp(r.totalPendiente)}</span>
                            ) : (
                              <span className="badge badge-green">Al día</span>
                            )}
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

          <Card title="Por vehículo">
            {r.porVehiculo.length === 0 ? (
              <Empty icon="🚗" hint="Registra arriendos y gastos para ver el detalle por vehículo.">
                Sin movimientos en el período
              </Empty>
            ) : isMobile ? (
              <div className="item-list">
                {r.porVehiculo.map((v) => (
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
                        {v.pendiente > 0 ? (
                          <span className="badge badge-amber">Pendiente {clp(v.pendiente)}</span>
                        ) : (
                          <span className="badge badge-green">Al día</span>
                        )}
                      </div>
                    }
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
                  <span>Total</span>
                  <div className="item-right-stack">
                    <span className="strong">{clp(r.totalPagarViviana)}</span>
                    {r.totalPendiente > 0 && (
                      <span className="badge badge-amber">Pendiente {clp(r.totalPendiente)}</span>
                    )}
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
                    </tr>
                  </thead>
                  <tbody>
                    {r.porVehiculo.map((v) => (
                      <tr key={v.vehiculoId}>
                        <td>
                          <Patente p={v.patente} />
                        </td>
                        <td>{v.dueno}</td>
                        <td className="num">{v.dias}</td>
                        <td className="num green">{clp(v.comisionDias)}</td>
                        <td className="num green">{clp(v.lavado)}</td>
                        <td className="num">{clp(v.gastos)}</td>
                        <td className="num strong">{clp(v.total)}</td>
                        <td className="num">
                          {v.pendiente > 0 ? (
                            <span className="badge badge-amber">{clp(v.pendiente)}</span>
                          ) : (
                            <span className="badge badge-green">Al día</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={2}>Total</td>
                      <td className="num">{r.totalDias}</td>
                      <td className="num green">{clp(r.comisionDias)}</td>
                      <td className="num green">{clp(r.comisionLavado)}</td>
                      <td className="num">{clp(r.totalGastos)}</td>
                      <td className="num">{clp(r.totalPagarViviana)}</td>
                      <td className="num">
                        {r.totalPendiente > 0 ? (
                          <span className="badge badge-amber">{clp(r.totalPendiente)}</span>
                        ) : (
                          <span className="badge badge-green">Al día</span>
                        )}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </TableWrap>
            )}
          </Card>
        </>
      )}
    </>
  )
}
