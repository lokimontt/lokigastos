import { clp } from '../lib/format'
import { desgloseCobro, TASA_IVA, TASA_TRANSBANK, type CobroClienteValue, type MedioCliente } from '../lib/cobro'
import { opcionesPersonas } from '../lib/personas'
import { Chips } from './Chips'
import { MontoInput } from './MontoInput'

const pct = (t: number) => (t * 100).toLocaleString('es-CL') + '%'

/**
 * "¿Cómo pagó el cliente?" de un arriendo: efectivo (lo recibió una persona) o
 * tarjeta/factura (entró a la empresa; al dueño se le transfiere el neto).
 * Se usa al registrar el arriendo y en "+ Cobro" de un arriendo ya registrado.
 */
export function CobroClienteFields({
  idPrefix,
  value,
  onChange,
  personas,
  personaDefault,
  permitirSin = true,
}: {
  idPrefix: string
  value: CobroClienteValue
  onChange: (v: CobroClienteValue) => void
  /** Personas activas (para quién recibió el efectivo). */
  personas: string[] | undefined
  /** Quien hizo la entrega: recibe el efectivo si no se elige otra persona. */
  personaDefault: string
  /** Mostrar "Sin registrar" (al registrar el arriendo). */
  permitirSin?: boolean
}) {
  const set = (parcial: Partial<CobroClienteValue>) => onChange({ ...value, ...parcial })
  const montoNum = Number(value.monto) || 0
  const recibio = value.recibio || personaDefault
  const medio = value.medio

  return (
    <div className="field">
      <label>¿Cómo pagó el cliente?</label>
      <Chips
        ariaLabel="Cómo pagó el cliente"
        options={[
          ...(permitirSin ? [{ value: 'sin' as MedioCliente, label: 'Sin registrar' }] : []),
          { value: 'efectivo' as MedioCliente, label: 'Efectivo' },
          { value: 'tarjeta' as MedioCliente, label: 'Tarjeta', sub: 'IVA + Transbank' },
          { value: 'factura' as MedioCliente, label: 'Factura', sub: 'solo IVA' },
        ]}
        value={medio}
        onChange={(m) => set({ medio: m })}
      />

      {(medio === 'tarjeta' || medio === 'factura') && (
        <>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor={`${idPrefix}-monto`}>Monto cobrado al cliente</label>
            <MontoInput id={`${idPrefix}-monto`} value={value.monto} onChange={(monto) => set({ monto })} required />
          </div>
          <CobroDesglose monto={montoNum} medio={medio} />
        </>
      )}

      {medio === 'efectivo' && (
        <>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor={`${idPrefix}-monto`}>Efectivo recibido</label>
            <MontoInput id={`${idPrefix}-monto`} value={value.monto} onChange={(monto) => set({ monto })} required />
          </div>
          <div className="field">
            <label>¿Quién lo recibió?</label>
            {personas !== undefined && (
              <Chips
                ariaLabel="Quién recibió el efectivo"
                options={opcionesPersonas(personas, recibio || null)}
                value={recibio || null}
                onChange={(r) => set({ recibio: r })}
              />
            )}
            <p className="hint">
              Paga lo que se le debe a {recibio || 'esa persona'}; si sobra, lo debe entregar al dueño del auto.
            </p>
          </div>
        </>
      )}
    </div>
  )
}

/** Vista previa "A transferir al dueño" (mismo cálculo que convex/cobros.ts). */
function CobroDesglose({ monto, medio }: { monto: number; medio: 'tarjeta' | 'factura' }) {
  const d = desgloseCobro(monto, medio)
  return (
    <div className="comision-box" role="status" aria-live="polite">
      <div className="comision-label">A transferir al dueño</div>
      <div className="comision-value">{clp(d.neto)}</div>
      <div className="comision-detalle">
        {clp(monto)} − IVA {clp(d.iva)} ({pct(TASA_IVA)})
        {medio === 'tarjeta' && (
          <>
            {' '}
            − Transbank {clp(d.transbank)} ({pct(TASA_TRANSBANK)})
          </>
        )}
      </div>
    </div>
  )
}
