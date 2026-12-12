import { useCallback, useState, type FormEvent } from 'react'
import { usePinMutation, usePinQuery } from '../lib/convexPin'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { clp, errMsg, fechaCorta, hoy } from '../lib/format'
import { useToast } from '../lib/toast'
import { useConfirm } from '../lib/confirm'
import { BottomSheet } from './BottomSheet'
import { Chips } from './Chips'
import { MontoInput } from './MontoInput'
import { ItemCard, ItemMeta, ItemStats } from './ItemCard'
import { Card, Empty, Loading, Patente } from './Ui'

// Mismas tasas que convex/cobros.ts (solo para la vista previa del formulario).
const TASA_IVA = 0.19
const TASA_TRANSBANK = 0.028

type Medio = 'tarjeta' | 'factura'

function desglose(monto: number, medio: Medio) {
  const iva = Math.round(monto - monto / (1 + TASA_IVA))
  const transbank = medio === 'tarjeta' ? Math.round(monto * TASA_TRANSBANK) : 0
  return { iva, transbank, neto: monto - iva - transbank }
}

const MEDIO_LABEL: Record<Medio, string> = { tarjeta: 'Tarjeta', factura: 'Factura' }

/**
 * Pagos de clientes que entraron a la empresa (tarjeta o con factura) por autos de
 * otros dueños: muestra cuánto transferir a cada uno, ya descontado IVA y Transbank.
 */
export function Transferencias({ mes, periodo }: { mes: string; periodo: string }) {
  const toast = useToast()
  const confirm = useConfirm()
  const [verTransferidos, setVerTransferidos] = useState(false)
  // Por defecto solo lo que falta transferir (índice by_transferido)
  const cobros = usePinQuery(api.cobros.list, { mes: mes || undefined, transferido: false })
  const transferidos = usePinQuery(api.cobros.list, verTransferidos ? { mes: mes || undefined, transferido: true } : 'skip')
  const vehiculos = usePinQuery(api.vehiculos.list)
  const crear = usePinMutation(api.cobros.create)
  const setTransferido = usePinMutation(api.cobros.setTransferido)
  const eliminar = usePinMutation(api.cobros.remove)
  const transferirDueno = usePinMutation(api.cobros.transferirDueno)

  const [abierto, setAbierto] = useState(false)
  const [vehiculoId, setVehiculoId] = useState('')
  const [fecha, setFecha] = useState(hoy())
  const [medio, setMedio] = useState<Medio>('tarjeta')
  const [monto, setMonto] = useState('')
  const [descripcion, setDescripcion] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [ocupado, setOcupado] = useState<string | null>(null)

  const activos = (vehiculos ?? []).filter((v) => v.activo)
  const montoNum = Number(monto) || 0
  const prev = desglose(montoNum, medio)

  const cerrar = useCallback(() => {
    if (!guardando) setAbierto(false)
  }, [guardando])

  const abrir = () => {
    setFecha(hoy())
    setMonto('')
    setDescripcion('')
    setAbierto(true)
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (guardando) return
    if (!vehiculoId) return toast('Elige el vehículo', 'error')
    if (montoNum <= 0) return toast('Ingresa el monto cobrado', 'error')
    setGuardando(true)
    try {
      await crear({
        vehiculoId: vehiculoId as Id<'vehiculos'>,
        fecha,
        medio,
        monto: montoNum,
        descripcion: descripcion.trim() || undefined,
      })
      toast(`Cobro registrado — transferir ${clp(prev.neto)}`)
      setAbierto(false)
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setGuardando(false)
    }
  }

  // Agrupar lo pendiente por dueño
  type Grupo = { duenoId: string; dueno: string; pendiente: number; bruto: number; cobros: number }
  const grupos = new Map<string, Grupo>()
  for (const c of cobros ?? []) {
    let g = grupos.get(c.duenoId)
    if (!g) {
      g = { duenoId: c.duenoId, dueno: c.dueno, pendiente: 0, bruto: 0, cobros: 0 }
      grupos.set(c.duenoId, g)
    }
    g.bruto += c.monto
    g.pendiente += c.neto
    g.cobros++
  }
  const porDueno = [...grupos.values()].sort((a, b) => b.pendiente - a.pendiente || a.dueno.localeCompare(b.dueno, 'es'))
  const totalPendiente = porDueno.reduce((s, g) => s + g.pendiente, 0)

  const onTransferirDueno = async (g: Grupo) => {
    if (!g.duenoId || ocupado) return
    const ok = await confirm({
      title: `Transferir a ${g.dueno}`,
      message: (
        <>
          Se marcarán como transferidos los cobros pendientes de los autos de <strong>{g.dueno}</strong> ({periodo}).
          <br />
          <br />
          Monto a transferir: <strong>{clp(g.pendiente)}</strong>
        </>
      ),
      confirmLabel: 'Transferido ' + clp(g.pendiente),
    })
    if (!ok) return
    setOcupado(g.duenoId)
    try {
      const res = await transferirDueno({ duenoId: g.duenoId as Id<'duenos'>, mes: mes || undefined })
      toast(`${g.dueno}: transferencia registrada (${clp(res.monto)}) ✓`)
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setOcupado(null)
    }
  }

  const onToggle = async (id: Id<'cobros'>, transferido: boolean) => {
    try {
      await setTransferido({ id, transferido })
      toast(transferido ? 'Marcado como transferido' : 'Marcado como pendiente')
    } catch (err) {
      toast(errMsg(err), 'error')
    }
  }

  const onEliminar = async (id: Id<'cobros'>, patente: string) => {
    const ok = await confirm({ title: 'Eliminar cobro', message: `Se eliminará el cobro de ${patente}.`, confirmLabel: 'Eliminar', danger: true })
    if (!ok) return
    try {
      await eliminar({ id })
      toast('Cobro eliminado')
    } catch (err) {
      toast(errMsg(err), 'error')
    }
  }

  return (
    <>
      <Card
        title="Transferir a dueños"
        right={
          <button type="button" className="btn btn-sm btn-primary" onClick={abrir}>
            + Cobro tarjeta / factura
          </button>
        }
      >
        <p className="hint" style={{ marginTop: 0 }}>
          Pagos con tarjeta o con factura que entraron a ti. Se le transfiere al dueño el monto menos IVA (19%) y, si fue con tarjeta,
          menos Transbank ({(TASA_TRANSBANK * 100).toLocaleString('es-CL')}%). El efectivo que recibe la Vivi se registra en Gastos
          como "Efectivo": paga lo que se le debe y, si sobra, ella se lo entrega al dueño del auto (ver "Por persona").
        </p>
        {cobros === undefined ? (
          <Loading />
        ) : (
          <div className="item-list">
            {cobros.length === 0 && (
              <Empty icon="💳" hint="Toca “+ Cobro tarjeta / factura” cuando un cliente pague así un auto de otro dueño.">
                Nada por transferir
              </Empty>
            )}
            {porDueno.map((g) => (
              <div key={g.duenoId} className="item item-total">
                <div className="item-title-stack">
                  <span className="item-name">{g.dueno}</span>
                  <span className="item-subtitle">
                    {g.cobros} cobro{g.cobros === 1 ? '' : 's'} · cobrado {clp(g.bruto)}
                  </span>
                </div>
                <div className="item-right-stack">
                  <span className="badge badge-amber">Transferir {clp(g.pendiente)}</span>
                  {g.duenoId && (
                    <button
                      type="button"
                      className="btn btn-sm btn-green"
                      disabled={ocupado !== null}
                      aria-busy={ocupado === g.duenoId}
                      onClick={() => onTransferirDueno(g)}
                    >
                      {ocupado === g.duenoId && <span className="spinner" aria-hidden="true" />}
                      Transferido
                    </button>
                  )}
                </div>
              </div>
            ))}
            {porDueno.length > 1 && (
              <div className="item item-total">
                <span>Total por transferir</span>
                <span className="strong">{clp(totalPendiente)}</span>
              </div>
            )}

            {[...cobros, ...(verTransferidos ? (transferidos ?? []) : [])].map((c) => (
              <ItemCard
                key={c._id}
                muted={c.transferido}
                title={
                  <div className="item-title-stack">
                    <Patente p={c.patente} />
                    <span className="item-subtitle">
                      {c.dueno} · {MEDIO_LABEL[c.medio]}
                    </span>
                  </div>
                }
                right={
                  c.transferido ? <span className="badge badge-green">Transferido</span> : <span className="badge badge-amber">Pendiente</span>
                }
                actions={
                  <>
                    <button type="button" className={'btn btn-sm' + (c.transferido ? '' : ' btn-green')} onClick={() => onToggle(c._id, !c.transferido)}>
                      {c.transferido ? 'Desmarcar' : 'Transferido'}
                    </button>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => onEliminar(c._id, c.patente)}>
                      Eliminar
                    </button>
                  </>
                }
              >
                <ItemMeta>
                  <span>{fechaCorta(c.fecha)}</span>
                  {c.descripcion && <span>{c.descripcion}</span>}
                  {c.registradoPor && <span>Registró: {c.registradoPor}</span>}
                </ItemMeta>
                <ItemStats
                  items={[
                    { label: 'Cobrado', value: clp(c.monto) },
                    { label: 'IVA', value: '−' + clp(c.iva) },
                    ...(c.transbank > 0 ? [{ label: 'Transbank', value: '−' + clp(c.transbank) }] : []),
                    { label: 'A transferir', value: clp(c.neto), className: 'strong' },
                  ]}
                />
              </ItemCard>
            ))}
            {verTransferidos && transferidos === undefined && <Loading rows={1} />}
            <button type="button" className="btn btn-sm" onClick={() => setVerTransferidos((v) => !v)}>
              {verTransferidos
                ? `Ocultar transferidos${transferidos ? ` (${transferidos.length})` : ''}`
                : 'Ver transferidos'}
            </button>
          </div>
        )}
      </Card>

      <BottomSheet
        open={abierto}
        onClose={cerrar}
        title="Cobro con tarjeta o factura"
        footer={
          <button className="btn btn-primary btn-lg btn-block" type="submit" form="form-cobro" disabled={guardando} aria-busy={guardando}>
            {guardando && <span className="spinner" aria-hidden="true" />}
            {guardando ? 'Guardando…' : 'Guardar cobro'}
          </button>
        }
      >
        <form id="form-cobro" onSubmit={onSubmit}>
          <div className="field">
            <label>Vehículo</label>
            {vehiculos === undefined ? (
              <Loading rows={1} />
            ) : (
              <Chips
                ariaLabel="Vehículo"
                size="lg"
                options={activos.map((v) => ({ value: v._id as string, label: v.patente, sub: v.dueno.nombre }))}
                value={vehiculoId || null}
                onChange={setVehiculoId}
              />
            )}
          </div>
          <div className="field">
            <label>Medio de pago</label>
            <Chips
              ariaLabel="Medio de pago"
              options={[
                { value: 'tarjeta' as Medio, label: 'Tarjeta', sub: 'IVA + Transbank' },
                { value: 'factura' as Medio, label: 'Factura', sub: 'solo IVA' },
              ]}
              value={medio}
              onChange={setMedio}
            />
          </div>
          <div className="row">
            <div className="field">
              <label htmlFor="cobro-monto">Monto cobrado al cliente</label>
              <MontoInput id="cobro-monto" value={monto} onChange={setMonto} required />
            </div>
            <div className="field">
              <label htmlFor="cobro-fecha">Fecha</label>
              <input id="cobro-fecha" type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} required />
            </div>
          </div>
          <div className="field">
            <label htmlFor="cobro-desc">Detalle (opcional)</label>
            <input id="cobro-desc" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} placeholder="Ej: cliente Pérez, 3 días" />
          </div>

          <div className="comision-box" role="status" aria-live="polite">
            <div className="comision-label">A transferir al dueño</div>
            <div className="comision-value">{clp(prev.neto)}</div>
            <div className="comision-detalle">
              {clp(montoNum)} − IVA {clp(prev.iva)}
              {medio === 'tarjeta' && <> − Transbank {clp(prev.transbank)}</>}
            </div>
          </div>
        </form>
      </BottomSheet>
    </>
  )
}
