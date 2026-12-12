import { clp } from '../lib/format'
import { desgloseCobro, MEDIO_LABEL, TASA_IVA, TASA_TRANSBANK, type CobroClienteValue, type MedioCliente } from '../lib/cobro'
import { opcionesPersonas } from '../lib/personas'
import { Chips } from './Chips'
import { MontoInput } from './MontoInput'

const pct = (t: number) => (t * 100).toLocaleString('es-CL') + '%'
const MEDIOS: Exclude<MedioCliente, 'sin'>[] = ['efectivo', 'tarjeta', 'factura']

/**
 * "¿Cómo pagó el cliente?" de un arriendo: tres botones que se marcan y desmarcan
 * (ninguno = no se registra). Con uno marcado se pide el monto y, con tarjeta o
 * factura, se muestra lo que se le transfiere al dueño. Quién recibió el efectivo
 * va aparte (RecibioEfectivoField, dentro de "Más opciones").
 */
export function CobroClienteFields({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string
  value: CobroClienteValue
  onChange: (v: CobroClienteValue) => void
}) {
  const set = (parcial: Partial<CobroClienteValue>) => onChange({ ...value, ...parcial })
  const medio = value.medio

  return (
    <div className="field">
      <label id={`${idPrefix}-label`}>¿Cómo pagó el cliente?</label>
      <div className="chips" role="group" aria-labelledby={`${idPrefix}-label`}>
        {MEDIOS.map((m) => {
          const activo = medio === m
          return (
            <button
              key={m}
              type="button"
              className={'chip' + (activo ? ' active' : '')}
              aria-pressed={activo}
              onClick={() => set({ medio: activo ? 'sin' : m })}
            >
              <span className="chip-label">{MEDIO_LABEL[m]}</span>
            </button>
          )
        })}
      </div>

      {medio !== 'sin' && (
        <div className="field" style={{ marginTop: 12, marginBottom: 0 }}>
          <label htmlFor={`${idPrefix}-monto`}>Monto</label>
          <MontoInput id={`${idPrefix}-monto`} value={value.monto} onChange={(monto) => set({ monto })} required />
        </div>
      )}
      {(medio === 'tarjeta' || medio === 'factura') && <CobroDesglose monto={Number(value.monto) || 0} medio={medio} />}
    </div>
  )
}

/** Quién recibió el efectivo del cliente (por defecto, quien hizo la entrega). */
export function RecibioEfectivoField({
  value,
  onChange,
  personas,
  personaDefault,
}: {
  value: CobroClienteValue
  onChange: (v: CobroClienteValue) => void
  personas: string[] | undefined
  personaDefault: string
}) {
  const recibio = value.recibio || personaDefault
  return (
    <div className="field">
      <label>¿Quién recibió el efectivo?</label>
      {personas !== undefined && (
        <Chips
          ariaLabel="Quién recibió el efectivo"
          options={opcionesPersonas(personas, recibio || null)}
          value={recibio || null}
          onChange={(r) => onChange({ ...value, recibio: r })}
        />
      )}
    </div>
  )
}

/** Vista previa "A transferir al dueño" (mismo cálculo que convex/cobros.ts). */
function CobroDesglose({ monto, medio }: { monto: number; medio: 'tarjeta' | 'factura' }) {
  const d = desgloseCobro(monto, medio)
  return (
    <div className="comision-box" role="status" aria-live="polite" style={{ marginTop: 10 }}>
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
