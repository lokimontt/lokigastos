import { useState } from 'react'
import { usePinMutation, usePinQuery } from '../lib/convexPin'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { clp, errMsg, fechaCorta } from '../lib/format'
import { useToast } from '../lib/toast'
import { useConfirm } from '../lib/confirm'
import { medioLabel } from '../lib/cobro'
import { ItemCard, ItemMeta, ItemStats } from './ItemCard'
import { Card, Loading, Patente } from './Ui'

/**
 * Pagos de clientes que entraron a la empresa (tarjeta, factura o transferencia,
 * incluidos los abonos) por autos de otros dueños: muestra cuánto transferir a cada
 * uno, ya descontado IVA (si corresponde) y Transbank.
 * No se muestra si no hay nada pendiente.
 * Los cobros se registran en Arriendos (al registrar el arriendo o con "+ Cobro").
 */
export function Transferencias({ mes, periodo }: { mes: string; periodo: string }) {
  const toast = useToast()
  const confirm = useConfirm()
  const [verTransferidos, setVerTransferidos] = useState(false)
  // Por defecto solo lo que falta transferir (índice by_transferido)
  const cobros = usePinQuery(api.cobros.list, { mes: mes || undefined, transferido: false })
  const transferidos = usePinQuery(api.cobros.list, verTransferidos ? { mes: mes || undefined, transferido: true } : 'skip')
  const setTransferido = usePinMutation(api.cobros.setTransferido)
  const eliminar = usePinMutation(api.cobros.remove)
  const transferirDueno = usePinMutation(api.cobros.transferirDueno)

  const [ocupado, setOcupado] = useState<string | null>(null)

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

  // Solo aparece cuando hay algo por transferir
  if (cobros === undefined || cobros.length === 0) return null

  return (
    <Card title="Transferir a dueños">
      <div className="item-list">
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
                  {c.dueno} · {c.esAbono && 'Abono · '}
                  {medioLabel(c)}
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
              {c.arriendoId && <span>De un arriendo</span>}
              {c.registradoPor && <span>Registró: {c.registradoPor}</span>}
            </ItemMeta>
            <ItemStats
              items={[
                { label: 'Cobrado', value: clp(c.monto) },
                ...(c.iva > 0 ? [{ label: 'IVA', value: '−' + clp(c.iva) }] : []),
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
    </Card>
  )
}
