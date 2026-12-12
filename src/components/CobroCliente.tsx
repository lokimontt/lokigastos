import { clp } from '../lib/format'
import {
  desgloseCobro,
  detalleDescuentos,
  MEDIO_ABONO_LABEL,
  MEDIO_LABEL,
  TASA_IVA,
  TASA_TRANSBANK,
  type AbonoValue,
  type CobroClienteValue,
  type MedioAbono,
  type MedioCliente,
} from '../lib/cobro'
import { opcionesPersonas } from '../lib/personas'
import { Chips } from './Chips'
import { MontoInput } from './MontoInput'

const pct = (t: number) => (t * 100).toLocaleString('es-CL') + '%'
const MEDIOS: Exclude<MedioCliente, 'sin'>[] = ['efectivo', 'tarjeta', 'factura']
const MEDIOS_ABONO: MedioAbono[] = ['tarjeta', 'transferencia']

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
  label = '¿Cómo pagó el cliente?',
}: {
  idPrefix: string
  value: CobroClienteValue
  onChange: (v: CobroClienteValue) => void
  /** "¿Cómo pagó el resto?" cuando hubo abono. */
  label?: string
}) {
  const set = (parcial: Partial<CobroClienteValue>) => onChange({ ...value, ...parcial })
  const medio = value.medio

  return (
    <div className="field">
      <label id={`${idPrefix}-label`}>{label}</label>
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

/**
 * "¿Hubo abono?": adelanto que el cliente pagó antes a la empresa (Transbank o
 * transferencia; con factura descuenta IVA). Desmarcado por defecto; marcado pide
 * monto y fecha y muestra en una línea lo que va al dueño.
 */
export function AbonoFields({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string
  value: AbonoValue
  onChange: (v: AbonoValue) => void
}) {
  const set = (parcial: Partial<AbonoValue>) => onChange({ ...value, ...parcial })
  const monto = Number(value.monto) || 0
  const d = desgloseCobro(monto, value.medio, value.conFactura)
  return (
    <div className="field">
      <label className="check-row">
        <input type="checkbox" checked={value.activo} onChange={(e) => set({ activo: e.target.checked })} />
        ¿Hubo abono?
      </label>
      {value.activo && (
        <>
          <div className="row" style={{ marginTop: 6 }}>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor={`${idPrefix}-monto`}>Monto del abono</label>
              <MontoInput id={`${idPrefix}-monto`} value={value.monto} onChange={(m) => set({ monto: m })} required />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor={`${idPrefix}-fecha`}>Fecha del abono</label>
              <input id={`${idPrefix}-fecha`} type="date" value={value.fecha} onChange={(e) => set({ fecha: e.target.value })} required />
            </div>
          </div>
          <div className="chips" role="group" aria-label="Cómo pagó el abono" style={{ marginTop: 10 }}>
            {MEDIOS_ABONO.map((m) => {
              const activo = value.medio === m
              return (
                <button key={m} type="button" className={'chip' + (activo ? ' active' : '')} aria-pressed={activo} onClick={() => set({ medio: m })}>
                  <span className="chip-label">{MEDIO_ABONO_LABEL[m]}</span>
                </button>
              )
            })}
          </div>
          {value.medio === 'transferencia' && (
            <label className="check-row">
              <input type="checkbox" checked={value.conFactura} onChange={(e) => set({ conFactura: e.target.checked })} />
              Con factura (descuenta IVA)
            </label>
          )}
          <p className="abono-res" role="status" aria-live="polite">
            Al dueño: <strong>{clp(d.neto)}</strong> <span className="muted">{detalleDescuentos(monto, d)}</span>
          </p>
        </>
      )}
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
