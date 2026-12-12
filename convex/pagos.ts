import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { actorDe, cargarVehiculosConDueno, hoyChile, mesDe, parseFechaUTC, pinArgs, requirePin } from "./lib";
import { consumoPago, tipoPago } from "./schema";

/*
 * Pagos a las personas (choferes) y conciliación automática.
 *
 * - Cargos (lo que se le debe): arriendos pagado=false (comisionDias + lavado) y
 *   gastos pagado=false de cualquier categoría salvo "efectivo".
 * - Créditos (lo que ya tiene): abonos (tabla pagos, tipo "abono") con saldo y
 *   efectivo recibido (gastos "efectivo" pagado=false) con saldo = monto − aplicado.
 * - conciliarPersona usa los créditos para cerrar los cargos más antiguos que
 *   alcancen. Lo que sobra cuando ya no queda nada por pagar es efectivo que la
 *   persona debe entregar al dueño del auto de ese efectivo.
 */

type Consumo = Infer<typeof consumoPago>;
type Ctx = QueryCtx | MutationCtx;

export const PERSONA_DEFAULT = "Viviana";

/**
 * Persona a la que se le debe un registro (quien lo pagó / hizo la entrega).
 * Registros antiguos de la web no tienen senderNombre: son de Viviana.
 */
export function personaDe(r: { senderNombre?: string }): string {
  return r.senderNombre?.trim() || PERSONA_DEFAULT;
}

/** Quién pagó un gasto: null = la empresa/dueño (no se le debe a nadie). */
export function pagadorDe(g: Doc<"gastos">): string | null {
  return g.pagadoPorEmpresa ? null : personaDe(g);
}

/** Pagador recibido de la web: nombre de persona (sin espacios sobrantes) o null = empresa. */
export function normalizarPagador(pagador: string | null): string | null {
  if (pagador === null) return null;
  const nombre = pagador.trim();
  if (!nombre) throw new ConvexError("Elige quién lo pagó");
  return nombre;
}

/** Saldo sin usar de un efectivo (0 si ya se usó o es del sistema anterior). */
export function restanteEfectivo(g: Doc<"gastos">): number {
  if (g.categoria !== "efectivo" || g.pagado) return 0;
  return Math.max(0, g.monto - (g.aplicado ?? 0));
}

/** Saldo sin usar de un abono. */
export function restanteAbono(p: Doc<"pagos">): number {
  if (p.tipo !== "abono") return 0;
  return Math.max(0, p.monto - (p.aplicado ?? 0));
}

export type Cargo =
  | { tabla: "arriendos"; doc: Doc<"arriendos">; importe: number; fecha: string }
  | { tabla: "gastos"; doc: Doc<"gastos">; importe: number; fecha: string };

export type Credito =
  | { tipo: "pago"; doc: Doc<"pagos">; restante: number; fecha: string }
  | { tipo: "gasto"; doc: Doc<"gastos">; restante: number; fecha: string };

export type PendientesPersona = { cargos: Cargo[]; creditos: Credito[] };

const porFecha = (
  a: { fecha: string; doc: { _creationTime: number } },
  b: { fecha: string; doc: { _creationTime: number } },
) => (a.fecha !== b.fecha ? (a.fecha < b.fecha ? -1 : 1) : a.doc._creationTime - b.doc._creationTime);

/**
 * Lee solo lo abierto (índices by_pagado / by_tipo_and_persona) y lo agrupa por
 * persona. Cargos del más antiguo al más nuevo; créditos: abonos primero y luego
 * efectivo, cada grupo del más antiguo al más nuevo (así lo que sobra es efectivo).
 */
export async function cargarPendientes(
  ctx: Ctx,
  persona?: string,
): Promise<Map<string, PendientesPersona>> {
  const [arriendos, gastos, abonos] = await Promise.all([
    ctx.db
      .query("arriendos")
      .withIndex("by_pagado", (q) => q.eq("pagado", false))
      .collect(),
    ctx.db
      .query("gastos")
      .withIndex("by_pagado", (q) => q.eq("pagado", false))
      .collect(),
    persona === undefined
      ? ctx.db
          .query("pagos")
          .withIndex("by_tipo_and_persona", (q) => q.eq("tipo", "abono"))
          .collect()
      : ctx.db
          .query("pagos")
          .withIndex("by_tipo_and_persona", (q) => q.eq("tipo", "abono").eq("persona", persona))
          .collect(),
  ]);

  const res = new Map<string, PendientesPersona>();
  const get = (nombre: string) => {
    let p = res.get(nombre);
    if (!p) {
      p = { cargos: [], creditos: [] };
      res.set(nombre, p);
    }
    return p;
  };
  const incluye = (nombre: string) => persona === undefined || nombre === persona;

  for (const a of arriendos) {
    if (a.pagado) continue;
    const nombre = personaDe(a);
    if (!incluye(nombre)) continue;
    get(nombre).cargos.push({ tabla: "arriendos", doc: a, importe: a.comisionDias + a.lavado, fecha: a.inicio });
  }
  const efectivos: { nombre: string; credito: Credito }[] = [];
  for (const g of gastos) {
    if (g.pagado || g.pagadoPorEmpresa) continue;
    const nombre = personaDe(g);
    if (!incluye(nombre)) continue;
    if (g.categoria === "efectivo") {
      const restante = restanteEfectivo(g);
      if (restante > 0) efectivos.push({ nombre, credito: { tipo: "gasto", doc: g, restante, fecha: g.fecha } });
      continue;
    }
    get(nombre).cargos.push({ tabla: "gastos", doc: g, importe: g.monto, fecha: g.fecha });
  }
  const conSaldo: { nombre: string; credito: Credito }[] = [];
  for (const p of abonos) {
    const restante = restanteAbono(p);
    if (restante <= 0 || !incluye(p.persona)) continue;
    conSaldo.push({ nombre: p.persona, credito: { tipo: "pago", doc: p, restante, fecha: p.fecha } });
  }
  // Abonos antes que efectivo: lo que sobre al final es efectivo (del dueño del auto)
  for (const lista of [conSaldo, efectivos]) {
    lista.sort((a, b) => porFecha(a.credito, b.credito));
    for (const e of lista) get(e.nombre).creditos.push(e.credito);
  }
  for (const p of res.values()) p.cargos.sort(porFecha);
  return res;
}

export const sumaCargos = (cargos: Cargo[]) => cargos.reduce((s, c) => s + c.importe, 0);
export const sumaCreditos = (creditos: Credito[]) => creditos.reduce((s, c) => s + c.restante, 0);

/** Usa `monto` de los créditos en orden (muta `restante`) y acumula en `consumos`. */
function consumir(creditos: Credito[], monto: number, consumos: Map<string, Consumo>): number {
  let falta = monto;
  for (const c of creditos) {
    if (falta <= 0) break;
    const usar = Math.min(c.restante, falta);
    if (usar <= 0) continue;
    c.restante -= usar;
    falta -= usar;
    const prev = consumos.get(c.doc._id);
    if (prev) prev.monto += usar;
    else consumos.set(c.doc._id, { tipo: c.tipo, id: c.doc._id, monto: usar });
  }
  return monto - falta;
}

/** Guarda en los créditos lo consumido (aplicado; el efectivo agotado queda pagado). */
async function persistirConsumos(ctx: MutationCtx, consumos: Consumo[]) {
  for (const c of consumos) {
    if (c.monto <= 0) continue;
    if (c.tipo === "gasto") {
      const g = await ctx.db.get("gastos", c.id as Id<"gastos">);
      if (!g) continue;
      const aplicado = (g.aplicado ?? 0) + c.monto;
      await ctx.db.patch("gastos", g._id, { aplicado, pagado: aplicado >= g.monto });
    } else {
      const p = await ctx.db.get("pagos", c.id as Id<"pagos">);
      if (!p) continue;
      await ctx.db.patch("pagos", p._id, { aplicado: (p.aplicado ?? 0) + c.monto });
    }
  }
}

/** Devuelve lo consumido a los créditos (al deshacer un pago). */
async function restaurarConsumos(ctx: MutationCtx, consumos: Consumo[]) {
  for (const c of consumos) {
    if (c.tipo === "gasto") {
      const g = await ctx.db.get("gastos", c.id as Id<"gastos">);
      if (!g) continue;
      const aplicado = Math.max(0, (g.aplicado ?? 0) - c.monto);
      await ctx.db.patch("gastos", g._id, { aplicado: aplicado > 0 ? aplicado : undefined, pagado: false });
    } else {
      const p = await ctx.db.get("pagos", c.id as Id<"pagos">);
      if (!p) continue;
      await ctx.db.patch("pagos", p._id, { aplicado: Math.max(0, (p.aplicado ?? 0) - c.monto) });
    }
  }
}

async function cerrarCargos(ctx: MutationCtx, cargos: Cargo[]) {
  for (const c of cargos) {
    if (c.tabla === "arriendos") await ctx.db.patch("arriendos", c.doc._id, { pagado: true });
    else await ctx.db.patch("gastos", c.doc._id, { pagado: true });
  }
}

function idsDe(cargos: Cargo[]) {
  const arriendoIds: Id<"arriendos">[] = [];
  const gastoIds: Id<"gastos">[] = [];
  for (const c of cargos) {
    if (c.tabla === "arriendos") arriendoIds.push(c.doc._id);
    else gastoIds.push(c.doc._id);
  }
  return { arriendoIds, gastoIds };
}

/** Efectivo sobrante por vehículo (solo cuando ya no queda nada por pagarle). */
export function efectivoPorEntregar(p: PendientesPersona): { vehiculoId: Id<"vehiculos">; monto: number }[] {
  if (p.cargos.length > 0) return [];
  const porVeh = new Map<Id<"vehiculos">, number>();
  for (const c of p.creditos) {
    if (c.tipo !== "gasto" || c.restante <= 0) continue;
    porVeh.set(c.doc.vehiculoId, (porVeh.get(c.doc.vehiculoId) ?? 0) + c.restante);
  }
  return [...porVeh.entries()].map(([vehiculoId, monto]) => ({ vehiculoId, monto }));
}

export type ResultadoConciliacion = {
  /** Cargos cerrados en esta conciliación y monto cubierto. */
  cerrados: number;
  cubierto: number;
  /** Lo que queda abierto después. */
  pendiente: number;
  credito: number;
  saldo: number; // pendiente − crédito (>0 se le debe; <0 tiene efectivo de más)
  porEntregar: { vehiculoId: Id<"vehiculos">; monto: number }[];
};

/**
 * Usa el crédito de la persona (abonos y luego efectivo, del más antiguo) para
 * pagar sus cargos abiertos del más antiguo al más nuevo. Un cargo que no cabe se
 * salta (uno posterior más chico puede caber). Al terminar, el crédito que queda es
 * menor que cualquier cargo abierto. Idempotente.
 */
export async function conciliarPersona(
  ctx: MutationCtx,
  persona: string,
  fecha: string,
): Promise<ResultadoConciliacion> {
  const p = (await cargarPendientes(ctx, persona)).get(persona) ?? { cargos: [], creditos: [] };
  let credito = sumaCreditos(p.creditos);
  const cerrados: Cargo[] = [];
  const consumos = new Map<string, Consumo>();
  if (credito > 0) {
    for (const c of p.cargos) {
      if (c.importe > credito) continue;
      cerrados.push(c);
      credito -= consumir(p.creditos, c.importe, consumos);
    }
  }
  const cubierto = sumaCargos(cerrados);
  if (cerrados.length > 0) {
    await cerrarCargos(ctx, cerrados);
    const lista = [...consumos.values()];
    await persistirConsumos(ctx, lista);
    await ctx.db.insert("pagos", {
      fecha,
      mes: mesDe(fecha),
      persona,
      tipo: "efectivo",
      monto: cubierto,
      ...idsDe(cerrados),
      consumos: lista,
    });
  }
  const cerradosSet = new Set<string>(cerrados.map((c) => c.doc._id));
  const abiertos = p.cargos.filter((c) => !cerradosSet.has(c.doc._id));
  const pendiente = sumaCargos(abiertos);
  return {
    cerrados: cerrados.length,
    cubierto,
    pendiente,
    credito,
    saldo: pendiente - credito,
    porEntregar: efectivoPorEntregar({ cargos: abiertos, creditos: p.creditos }),
  };
}

/** A quién/qué se paga: todo lo de unos vehículos (opcionalmente de un mes) o todo lo de una persona. */
type AlcancePago =
  | { vehiculoIds: Id<"vehiculos">[]; mes: string | undefined }
  | { persona: string };

type PlanPersona = {
  persona: string;
  cargos: Cargo[];
  consumos: Consumo[];
  bruto: number;
  creditoUsado: number;
  aTransferir: number;
};

/** Nombre de persona recibido de la web, sin espacios sobrantes. */
function limpiarPersona(persona: string): string {
  const nombre = persona.trim();
  if (!nombre) throw new ConvexError("Elige a quién pagarle");
  return nombre;
}

/** Plan de un pago: qué cargos cierra y cuánto crédito usa por persona. */
async function planPago(ctx: Ctx, alcance: AlcancePago): Promise<PlanPersona[]> {
  let pendientes: Map<string, PendientesPersona>;
  let incluye: (c: Cargo) => boolean;
  if ("persona" in alcance) {
    // cargarPendientes ya trae solo a esa persona: todos sus cargos abiertos
    pendientes = await cargarPendientes(ctx, alcance.persona);
    incluye = () => true;
  } else {
    const { vehiculoIds, mes } = alcance;
    if (vehiculoIds.length === 0) throw new ConvexError("Elige al menos un vehículo");
    if (vehiculoIds.length > 100) throw new ConvexError("Demasiados vehículos en un solo pago");
    if (mes !== undefined && !/^\d{4}-\d{2}$/.test(mes)) throw new ConvexError("Mes inválido");
    const set = new Set<string>(vehiculoIds);
    pendientes = await cargarPendientes(ctx);
    incluye = (c) => set.has(c.doc.vehiculoId) && (mes === undefined || c.doc.mes === mes);
  }
  const porPersona: PlanPersona[] = [];
  for (const [persona, p] of pendientes) {
    const cargos = p.cargos.filter(incluye);
    if (cargos.length === 0) continue;
    const bruto = sumaCargos(cargos);
    const consumos = new Map<string, Consumo>();
    const creditos = p.creditos.map((c) => ({ ...c }));
    const creditoUsado = consumir(creditos, Math.min(bruto, sumaCreditos(creditos)), consumos);
    porPersona.push({
      persona,
      cargos,
      consumos: [...consumos.values()],
      bruto,
      creditoUsado,
      aTransferir: bruto - creditoUsado,
    });
  }
  porPersona.sort((a, b) => b.bruto - a.bruto || a.persona.localeCompare(b.persona, "es"));
  return porPersona;
}

/** Plan de "Pagar" a una persona: falla con un mensaje claro si no hay nada que pagarle. */
async function planPersona(ctx: Ctx, persona: string): Promise<PlanPersona[]> {
  const nombre = limpiarPersona(persona);
  const plan = await planPago(ctx, { persona: nombre });
  if (plan.length > 0) return plan;
  const existe = await ctx.db
    .query("personas")
    .withIndex("by_nombre", (q) => q.eq("nombre", nombre))
    .first();
  throw new ConvexError(
    existe || nombre === PERSONA_DEFAULT
      ? `No hay nada pendiente de pagarle a ${nombre}`
      : `No existe la persona "${nombre}"`,
  );
}

/** Cierra los cargos del plan, usa el crédito y deja una fila "transferencia" por persona. */
async function ejecutarPlan(ctx: MutationCtx, plan: PlanPersona[], actor: string | undefined) {
  const fecha = hoyChile();
  let arriendos = 0;
  let gastos = 0;
  let monto = 0;
  for (const p of plan) {
    await cerrarCargos(ctx, p.cargos);
    await persistirConsumos(ctx, p.consumos);
    const ids = idsDe(p.cargos);
    await ctx.db.insert("pagos", {
      fecha,
      mes: mesDe(fecha),
      persona: p.persona,
      tipo: "transferencia",
      monto: p.aTransferir,
      ...ids,
      consumos: p.consumos,
      registradoPor: actorDe(actor),
    });
    arriendos += ids.arriendoIds.length;
    gastos += ids.gastoIds.length;
    monto += p.aTransferir;
  }
  return { arriendos, gastos, monto };
}

const resultadoPago = v.object({
  arriendos: v.number(),
  gastos: v.number(),
  monto: v.number(),
});

/**
 * Lo que haría pagarPendiente (con `vehiculoIds`) o pagarPersona (con `persona`),
 * para el diálogo de confirmación.
 */
export const previsualizarPago = query({
  args: {
    ...pinArgs,
    vehiculoIds: v.optional(v.array(v.id("vehiculos"))),
    mes: v.optional(v.string()),
    persona: v.optional(v.string()),
  },
  returns: v.object({
    bruto: v.number(),
    creditoUsado: v.number(),
    aTransferir: v.number(),
    porPersona: v.array(
      v.object({
        persona: v.string(),
        bruto: v.number(),
        creditoUsado: v.number(),
        aTransferir: v.number(),
      }),
    ),
  }),
  handler: async (ctx, { pin, vehiculoIds, mes, persona }) => {
    requirePin(pin);
    const plan =
      persona !== undefined
        ? await planPersona(ctx, persona)
        : await planPago(ctx, { vehiculoIds: vehiculoIds ?? [], mes });
    return {
      bruto: plan.reduce((s, p) => s + p.bruto, 0),
      creditoUsado: plan.reduce((s, p) => s + p.creditoUsado, 0),
      aTransferir: plan.reduce((s, p) => s + p.aTransferir, 0),
      porPersona: plan.map(({ persona, bruto, creditoUsado, aTransferir }) => ({
        persona,
        bruto,
        creditoUsado,
        aTransferir,
      })),
    };
  },
});

/**
 * Paga todo lo pendiente de uno o más vehículos (opcionalmente de un mes). Por
 * persona descuenta primero el abono/efectivo que tenga a favor; el resto es lo
 * que se le transfiere. Deja una fila "transferencia" en el historial.
 */
export const pagarPendiente = mutation({
  args: {
    ...pinArgs,
    vehiculoIds: v.array(v.id("vehiculos")),
    mes: v.optional(v.string()),
  },
  returns: resultadoPago,
  handler: async (ctx, { pin, actor, vehiculoIds, mes }) => {
    requirePin(pin);
    return await ejecutarPlan(ctx, await planPago(ctx, { vehiculoIds, mes }), actor);
  },
});

/**
 * "Pagar" de Inicio: paga todo lo pendiente de una persona (todos los vehículos y
 * meses), descontando su abono/efectivo a favor. Deja una fila "transferencia".
 */
export const pagarPersona = mutation({
  args: { ...pinArgs, persona: v.string() },
  returns: resultadoPago,
  handler: async (ctx, { pin, actor, persona }) => {
    requirePin(pin);
    return await ejecutarPlan(ctx, await planPersona(ctx, persona), actor);
  },
});

function validarMontoPositivo(monto: number) {
  if (!Number.isInteger(monto) || monto <= 0) {
    throw new ConvexError("El monto debe ser un entero en CLP mayor a 0");
  }
}

/** Adelanto parcial a una persona: queda como crédito y paga sus cargos más antiguos. */
export const abonar = mutation({
  args: {
    ...pinArgs,
    persona: v.string(),
    monto: v.number(),
    fecha: v.string(),
    nota: v.optional(v.string()),
  },
  returns: v.object({ cubierto: v.number(), saldo: v.number() }),
  handler: async (ctx, args) => {
    requirePin(args.pin);
    const persona = args.persona.trim();
    if (!persona) throw new ConvexError("Falta la persona");
    validarMontoPositivo(args.monto);
    parseFechaUTC(args.fecha);
    await ctx.db.insert("pagos", {
      fecha: args.fecha,
      mes: mesDe(args.fecha),
      persona,
      tipo: "abono",
      monto: args.monto,
      aplicado: 0,
      arriendoIds: [],
      gastoIds: [],
      consumos: [],
      nota: args.nota?.trim() || undefined,
      registradoPor: actorDe(args.actor),
    });
    const r = await conciliarPersona(ctx, persona, args.fecha);
    return { cubierto: r.cubierto, saldo: r.saldo };
  },
});

/** La persona entregó al dueño el efectivo que le sobraba de los autos de ese dueño. */
export const entregarEfectivo = mutation({
  args: { ...pinArgs, persona: v.string(), duenoId: v.id("duenos") },
  returns: v.number(),
  handler: async (ctx, { pin, actor, persona, duenoId }) => {
    requirePin(pin);
    const p = (await cargarPendientes(ctx, persona)).get(persona);
    const vehiculos = await ctx.db
      .query("vehiculos")
      .withIndex("by_dueno", (q) => q.eq("duenoId", duenoId))
      .collect();
    const delDueno = new Set<string>(vehiculos.map((veh) => veh._id));
    const consumos: Consumo[] = [];
    for (const c of p?.creditos ?? []) {
      if (c.tipo !== "gasto" || c.restante <= 0 || !delDueno.has(c.doc.vehiculoId)) continue;
      consumos.push({ tipo: "gasto", id: c.doc._id, monto: c.restante });
    }
    const monto = consumos.reduce((s, c) => s + c.monto, 0);
    if (monto <= 0) throw new ConvexError("No hay efectivo por entregar a ese dueño");
    await persistirConsumos(ctx, consumos);
    const fecha = hoyChile();
    await ctx.db.insert("pagos", {
      fecha,
      mes: mesDe(fecha),
      persona,
      tipo: "entrega",
      monto,
      arriendoIds: [],
      gastoIds: [],
      consumos,
      duenoId,
      registradoPor: actorDe(actor),
    });
    return monto;
  },
});

export const historial = query({
  args: { pin: v.string(), mes: v.optional(v.string()) },
  returns: v.array(
    v.object({
      _id: v.id("pagos"),
      fecha: v.string(),
      persona: v.string(),
      tipo: tipoPago,
      monto: v.number(),
      arriendos: v.number(),
      gastos: v.number(),
      creditoUsado: v.number(), // abono/efectivo usado (transferencia)
      conAbono: v.boolean(), // usó algún abono (para la etiqueta)
      aplicado: v.optional(v.number()), // abono: parte ya usada
      dueno: v.optional(v.string()), // entrega
      nota: v.optional(v.string()),
      registradoPor: v.optional(v.string()), // sin valor = automático
    }),
  ),
  handler: async (ctx, { pin, mes }) => {
    requirePin(pin);
    const rows =
      mes !== undefined
        ? await ctx.db
            .query("pagos")
            .withIndex("by_mes", (q) => q.eq("mes", mes))
            .order("desc")
            .take(500)
        : await ctx.db.query("pagos").order("desc").take(300);
    const { duenosById } = await cargarVehiculosConDueno(ctx);
    return rows
      .sort((a, b) => (a.fecha !== b.fecha ? (a.fecha < b.fecha ? 1 : -1) : b._creationTime - a._creationTime))
      .map((p) => ({
        _id: p._id,
        fecha: p.fecha,
        persona: p.persona,
        tipo: p.tipo,
        monto: p.monto,
        arriendos: p.arriendoIds.length,
        gastos: p.gastoIds.length,
        creditoUsado: p.consumos.reduce((s, c) => s + c.monto, 0),
        conAbono: p.consumos.some((c) => c.tipo === "pago"),
        aplicado: p.tipo === "abono" ? (p.aplicado ?? 0) : undefined,
        dueno: p.duenoId ? (duenosById.get(p.duenoId)?.nombre ?? "?") : undefined,
        nota: p.nota,
        registradoPor: p.registradoPor,
      }));
  },
});

/** Reabre los cargos de un pago del historial, devuelve el crédito que usó y borra la fila. */
export async function revertirPago(ctx: MutationCtx, p: Doc<"pagos">) {
  for (const aid of p.arriendoIds) {
    if (await ctx.db.get("arriendos", aid)) await ctx.db.patch("arriendos", aid, { pagado: false });
  }
  for (const gid of p.gastoIds) {
    if (await ctx.db.get("gastos", gid)) await ctx.db.patch("gastos", gid, { pagado: false });
  }
  await restaurarConsumos(ctx, p.consumos);
  await ctx.db.delete("pagos", p._id);
}

/**
 * Revierte un pago del historial: reabre sus cargos y devuelve el crédito usado.
 * No concilia después (volvería a cerrar lo mismo); el próximo registro lo hará.
 */
export const deshacer = mutation({
  args: { ...pinArgs, id: v.id("pagos") },
  returns: v.null(),
  handler: async (ctx, { pin, id }) => {
    requirePin(pin);
    const p = await ctx.db.get("pagos", id);
    if (!p) throw new ConvexError("Pago no encontrado");
    if (p.tipo === "abono" && (p.aplicado ?? 0) > 0) {
      throw new ConvexError(
        "Este abono ya se usó para pagar registros: deshaz primero los pagos que lo usaron",
      );
    }
    await revertirPago(ctx, p);
    return null;
  },
});

/**
 * Busca el pago del historial que cerró un cargo (para no desmarcarlo a mano y
 * dejar el historial inconsistente). Solo revisa pagos posteriores al cargo.
 */
export async function pagoQueCerro(
  ctx: Ctx,
  cargo: { tabla: "arriendos"; doc: Doc<"arriendos"> } | { tabla: "gastos"; doc: Doc<"gastos"> },
): Promise<Doc<"pagos"> | null> {
  const desde = cargo.doc._creationTime;
  for await (const p of ctx.db
    .query("pagos")
    .withIndex("by_creation_time", (q) => q.gt("_creationTime", desde))
    .order("desc")) {
    const cerro =
      cargo.tabla === "arriendos"
        ? p.arriendoIds.includes(cargo.doc._id)
        : p.gastoIds.includes(cargo.doc._id);
    if (cerro) return p;
  }
  return null;
}

/** Cómo quedó pagado un cargo, para la lista (qué botones mostrar). */
export type CerradoPor = "efectivo" | "transferencia" | "manual" | null;

/**
 * Qué tipo de pago cerró cada cargo (id → "efectivo" | "transferencia"). Lee una
 * sola vez las filas que cierran cargos, para no buscar el pago fila por fila.
 */
export async function cargarCierres(ctx: Ctx): Promise<Map<string, "efectivo" | "transferencia">> {
  const [automaticos, transferencias] = await Promise.all(
    (["efectivo", "transferencia"] as const).map((tipo) =>
      ctx.db
        .query("pagos")
        .withIndex("by_tipo_and_persona", (q) => q.eq("tipo", tipo))
        .collect(),
    ),
  );
  const filas = [...automaticos, ...transferencias].sort((a, b) => a._creationTime - b._creationTime);
  const cierres = new Map<string, "efectivo" | "transferencia">();
  for (const p of filas) {
    if (p.tipo !== "efectivo" && p.tipo !== "transferencia") continue;
    for (const id of [...p.arriendoIds, ...p.gastoIds]) cierres.set(id, p.tipo);
  }
  return cierres;
}

/** null = no está pagado (o no aplica); "manual" = marcado a mano, sin fila en el historial. */
export function cerradoPor(
  cierres: Map<string, "efectivo" | "transferencia">,
  doc: { _id: string; pagado: boolean },
): CerradoPor {
  if (!doc.pagado) return null;
  return cierres.get(doc._id) ?? "manual";
}

/** Cargo de un pago del historial (arriendo o gasto), por id. */
export type RefCargo = { tabla: "arriendos"; id: Id<"arriendos"> } | { tabla: "gastos"; id: Id<"gastos"> };

function sinCargo(p: Doc<"pagos">, cargo: RefCargo) {
  return {
    arriendoIds: cargo.tabla === "arriendos" ? p.arriendoIds.filter((id) => id !== cargo.id) : p.arriendoIds,
    gastoIds: cargo.tabla === "gastos" ? p.gastoIds.filter((id) => id !== cargo.id) : p.gastoIds,
  };
}

/**
 * Saca `monto` de los consumos de un pago, del último hacia atrás. Devuelve lo que
 * queda en el pago y lo que hay que devolver a cada crédito (restaurarConsumos).
 */
export function recortarConsumos(
  consumos: Consumo[],
  monto: number,
): { quedan: Consumo[]; devueltos: Consumo[] } {
  const quedan = consumos.map((c) => ({ ...c }));
  const devueltos: Consumo[] = [];
  let falta = monto;
  for (let i = quedan.length - 1; i >= 0 && falta > 0; i--) {
    const usar = Math.min(quedan[i].monto, falta);
    if (usar <= 0) continue;
    quedan[i].monto -= usar;
    falta -= usar;
    devueltos.push({ ...quedan[i], monto: usar });
  }
  return { quedan: quedan.filter((c) => c.monto > 0), devueltos };
}

/** Mensaje al intentar desmarcar un cargo que pagó un pago automático (efectivo/abono). */
export function msgPagadoConCredito(p: Doc<"pagos">): string {
  return p.consumos.some((c) => c.tipo === "gasto")
    ? `Se pagó con efectivo que recibió ${p.persona}. Para cambiarlo, elimina o corrige ese efectivo.`
    : `Se pagó con un abono a ${p.persona}. Para cambiarlo, deshaz ese pago en Inicio → Historial de pagos.`;
}

/**
 * "Desmarcar" un cargo pagado por una transferencia: el cargo sale de esa fila y su
 * importe se descuenta de lo transferido (mínimo 0). Si el importe era más que lo
 * transferido, el resto se pagó con crédito (abono/efectivo): eso vuelve a la persona.
 * La fila se borra si queda sin cargos ni créditos. Un cargo que cerró un pago
 * automático (efectivo/abono) no se desmarca: se corrige ese efectivo.
 * No concilia: el que llama deja el cargo pendiente y concilia después.
 */
export async function desmarcarCargo(ctx: MutationCtx, p: Doc<"pagos">, cargo: RefCargo, importe: number) {
  if (p.tipo !== "transferencia") throw new ConvexError(msgPagadoConCredito(p));
  const ids = sinCargo(p, cargo);
  const { quedan, devueltos } = recortarConsumos(p.consumos, Math.max(0, importe - p.monto));
  await restaurarConsumos(ctx, devueltos);
  if (ids.arriendoIds.length + ids.gastoIds.length === 0 && quedan.length === 0) {
    await ctx.db.delete("pagos", p._id);
    return;
  }
  await ctx.db.patch("pagos", p._id, { ...ids, consumos: quedan, monto: Math.max(0, p.monto - importe) });
}

/**
 * Se elimina un cargo pagado: sale del pago que lo cerró.
 * - Pago automático (efectivo): su importe vuelve a los créditos que usó (del último
 *   hacia atrás, el efectivo queda con saldo otra vez) y baja el monto de la fila;
 *   si la fila queda sin cargos se borra devolviendo lo que quede.
 * - Transferencia: solo se quita el cargo; la plata ya se transfirió (monto y
 *   créditos usados no cambian).
 * No concilia: el que llama borra el cargo y concilia después.
 */
export async function quitarCargoEliminado(ctx: MutationCtx, p: Doc<"pagos">, cargo: RefCargo, importe: number) {
  const ids = sinCargo(p, cargo);
  const sinCargos = ids.arriendoIds.length + ids.gastoIds.length === 0;
  if (p.tipo === "efectivo") {
    const { quedan, devueltos } = recortarConsumos(p.consumos, importe);
    await restaurarConsumos(ctx, devueltos);
    if (sinCargos) {
      await restaurarConsumos(ctx, quedan);
      await ctx.db.delete("pagos", p._id);
      return;
    }
    await ctx.db.patch("pagos", p._id, { ...ids, consumos: quedan, monto: Math.max(0, p.monto - importe) });
    return;
  }
  if (sinCargos && p.consumos.length === 0 && p.monto <= 0) {
    await ctx.db.delete("pagos", p._id);
    return;
  }
  await ctx.db.patch("pagos", p._id, ids);
}

/** Lo que un pago usó de un efectivo dado. */
const usadoDe = (p: Doc<"pagos">, gastoId: Id<"gastos">) =>
  p.consumos.reduce((s, c) => (c.tipo === "gasto" && c.id === gastoId ? s + c.monto : s), 0);

/** Consumos de un pago con `monto` menos de un efectivo dado (del último hacia atrás). */
function descontarDe(consumos: Consumo[], gastoId: Id<"gastos">, monto: number): Consumo[] {
  const res = consumos.map((c) => ({ ...c }));
  let falta = monto;
  for (let i = res.length - 1; i >= 0 && falta > 0; i--) {
    const c = res[i];
    if (c.tipo !== "gasto" || c.id !== gastoId) continue;
    const usar = Math.min(c.monto, falta);
    c.monto -= usar;
    falta -= usar;
  }
  return res.filter((c) => c.monto > 0);
}

/**
 * Deja un efectivo con a lo más `hasta` aplicado (0 al eliminarlo o cuando deja de
 * ser efectivo de esa persona), sacándolo de los pagos del historial que lo usaron:
 * 1. Pagos automáticos (tipo efectivo): se revierten enteros. Sus cargos vuelven a
 *    pendiente y los demás créditos que usaron vuelven a la persona; la conciliación
 *    que hace el que llama vuelve a pagar lo que alcance.
 * 2. Entregas al dueño: se descuenta lo de este efectivo del consumo y del monto
 *    entregado (el resto del efectivo sí se entregó); sin consumos la fila se borra.
 * 3. Transferencias: solo se quita lo de este efectivo de sus consumos. Los cargos
 *    siguen pagados: se liquidaron en ese momento y revertirlos reabriría cargos que
 *    se pagaron de verdad con plata transferida. El monto transferido no cambia
 *    (no se movió más plata).
 * No concilia: el que llama aplica el cambio al efectivo y concilia a la persona.
 */
export async function liberarEfectivo(ctx: MutationCtx, gasto: Doc<"gastos">, hasta: number) {
  const usos = (
    await ctx.db
      .query("pagos")
      .withIndex("by_persona", (q) => q.eq("persona", personaDe(gasto)))
      .collect()
  ).filter((p) => usadoDe(p, gasto._id) > 0);

  for (const p of usos) {
    if (p.tipo === "efectivo") await revertirPago(ctx, p);
  }
  let aplicado = (await ctx.db.get("gastos", gasto._id))?.aplicado ?? 0;
  for (const tipo of ["entrega", "transferencia"] as const) {
    // Del más nuevo al más antiguo
    for (const p of usos.filter((u) => u.tipo === tipo).reverse()) {
      if (aplicado <= hasta) break;
      const quitar = Math.min(usadoDe(p, gasto._id), aplicado - hasta);
      const consumos = descontarDe(p.consumos, gasto._id, quitar);
      const monto = tipo === "entrega" ? Math.max(0, p.monto - quitar) : p.monto;
      if (consumos.length === 0 && p.arriendoIds.length + p.gastoIds.length === 0 && monto <= 0) {
        await ctx.db.delete("pagos", p._id);
      } else {
        await ctx.db.patch("pagos", p._id, { consumos, monto });
      }
      await restaurarConsumos(ctx, [{ tipo: "gasto", id: gasto._id, monto: quitar }]);
      aplicado -= quitar;
    }
  }
  // Datos antiguos sin fila que lo respalde: se ajusta igual
  if (aplicado > hasta) {
    await ctx.db.patch("gastos", gasto._id, { aplicado: hasta > 0 ? hasta : undefined, pagado: false });
  }
}

/** Concilia a todas las personas con algo abierto (migración tras el despliegue). */
export const conciliarTodo = internalMutation({
  args: {},
  returns: v.object({ personas: v.number(), cerrados: v.number(), cubierto: v.number() }),
  handler: async (ctx) => {
    const fecha = hoyChile();
    const personas = [...(await cargarPendientes(ctx)).keys()];
    let cerrados = 0;
    let cubierto = 0;
    for (const persona of personas) {
      const r = await conciliarPersona(ctx, persona, fecha);
      cerrados += r.cerrados;
      cubierto += r.cubierto;
    }
    return { personas: personas.length, cerrados, cubierto };
  },
});
