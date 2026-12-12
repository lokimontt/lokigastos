import { query } from "./_generated/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { categoriaGasto } from "./schema";
import { cargarVehiculosConDueno, requirePin } from "./lib";
import {
  cargarPendientes,
  efectivoPorEntregar,
  sumaCargos,
  sumaCreditos,
} from "./pagos";

async function cargarPeriodo(ctx: QueryCtx, mes: string | undefined) {
  let arriendos: Doc<"arriendos">[];
  let gastos: Doc<"gastos">[];
  if (mes !== undefined) {
    [arriendos, gastos] = await Promise.all([
      ctx.db
        .query("arriendos")
        .withIndex("by_mes", (q) => q.eq("mes", mes))
        .collect(),
      ctx.db
        .query("gastos")
        .withIndex("by_mes", (q) => q.eq("mes", mes))
        .collect(),
    ]);
  } else {
    [arriendos, gastos] = await Promise.all([
      ctx.db.query("arriendos").collect(),
      ctx.db.query("gastos").collect(),
    ]);
  }
  return { arriendos, gastos };
}

type AcumVehiculo = {
  vehiculoId: Id<"vehiculos">;
  patente: string;
  duenoId: Id<"duenos">;
  dueno: string;
  dias: number;
  comisionDias: number;
  lavado: number;
  comision: number;
  gastos: number;
  efectivo: number;
  total: number;
  pendiente: number;
};

type AcumPersona = {
  nombre: string;
  dias: number;
  comisionDias: number;
  lavado: number;
  totalComision: number;
  gastos: number;
  efectivo: number;
  total: number;
  pendiente: number;
};

async function acumularPorVehiculo(ctx: QueryCtx, mes: string | undefined) {
  const [{ arriendos, gastos }, { vehiculosById }] = await Promise.all([
    cargarPeriodo(ctx, mes),
    cargarVehiculosConDueno(ctx),
  ]);
  const acum = new Map<Id<"vehiculos">, AcumVehiculo>();
  const getAcum = (vehiculoId: Id<"vehiculos">): AcumVehiculo => {
    let a = acum.get(vehiculoId);
    if (!a) {
      const veh = vehiculosById.get(vehiculoId);
      a = {
        vehiculoId,
        patente: veh?.patente ?? "?",
        duenoId: veh?.duenoId ?? ("" as Id<"duenos">),
        dueno: veh?.dueno?.nombre ?? "?",
        dias: 0,
        comisionDias: 0,
        lavado: 0,
        comision: 0,
        gastos: 0,
        efectivo: 0,
        total: 0,
        pendiente: 0,
      };
      acum.set(vehiculoId, a);
    }
    return a;
  };

  for (const r of arriendos) {
    const a = getAcum(r.vehiculoId);
    const totalArriendo = r.comisionDias + r.lavado;
    a.dias += r.dias;
    a.comisionDias += r.comisionDias;
    a.lavado += r.lavado;
    a.comision += totalArriendo;
    if (!r.pagado) a.pendiente += totalArriendo;
  }

  for (const g of gastos) {
    const a = getAcum(g.vehiculoId);
    if (g.categoria === "efectivo") {
      // Efectivo recibido en el período: resta del total. No toca `pendiente`
      // (cargos abiertos): el efectivo se concilia por persona, no por auto.
      a.efectivo += g.monto;
      continue;
    }
    if (g.categoria === "comision") {
      a.comisionDias += g.monto;
      a.comision += g.monto;
    } else if (g.categoria === "lavado") {
      a.lavado += g.monto;
      a.comision += g.monto;
    } else {
      a.gastos += g.monto;
    }
    if (!g.pagado) a.pendiente += g.monto;
  }

  for (const a of acum.values()) {
    a.total = a.comision + a.gastos - a.efectivo;
  }

  return { arriendos, gastos, vehiculosById, porVehiculo: [...acum.values()] };
}

/**
 * @deprecated Inicio usa `pendientes`. Se mantiene para clientes con la versión
 * anterior de la app mientras se despliega; se puede borrar después.
 */
export const resumen = query({
  args: { pin: v.string(), mes: v.optional(v.string()) },
  returns: v.object({
    totalGastos: v.number(),
    totalDias: v.number(),
    comisionDias: v.number(),
    comisionLavado: v.number(),
    totalComision: v.number(),
    totalPagarViviana: v.number(),
    totalEfectivo: v.number(),
    totalPendiente: v.number(),
    arriendos: v.number(),
    porCategoria: v.array(v.object({ categoria: categoriaGasto, total: v.number() })),
    porPersona: v.array(
      v.object({
        nombre: v.string(),
        dias: v.number(),
        comisionDias: v.number(),
        lavado: v.number(),
        totalComision: v.number(),
        gastos: v.number(),
        efectivo: v.number(),
        total: v.number(),
        pendiente: v.number(),
      }),
    ),
    porVehiculo: v.array(
      v.object({
        vehiculoId: v.id("vehiculos"),
        patente: v.string(),
        duenoId: v.string(), // "" = sin dueño
        dueno: v.string(),
        dias: v.number(),
        comisionDias: v.number(),
        lavado: v.number(),
        comision: v.number(),
        gastos: v.number(),
        efectivo: v.number(),
        total: v.number(),
        pendiente: v.number(),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    requirePin(args.pin);
    const { arriendos, gastos, porVehiculo } = await acumularPorVehiculo(
      ctx,
      args.mes,
    );

    const personas = new Map<string, AcumPersona>();
    const getPersona = (senderNombre: string | undefined): AcumPersona => {
      const nombre = senderNombre?.trim() || "Viviana";
      let p = personas.get(nombre);
      if (!p) {
        p = {
          nombre,
          dias: 0,
          comisionDias: 0,
          lavado: 0,
          totalComision: 0,
          gastos: 0,
          efectivo: 0,
          total: 0,
          pendiente: 0,
        };
        personas.set(nombre, p);
      }
      return p;
    };

    const fueraDePersonas = (): AcumPersona => ({
      nombre: "",
      dias: 0,
      comisionDias: 0,
      lavado: 0,
      totalComision: 0,
      gastos: 0,
      efectivo: 0,
      total: 0,
      pendiente: 0,
    });

    let totalDias = 0;
    let comisionDias = 0;
    let comisionLavado = 0;
    let totalPendiente = 0;

    for (const r of arriendos) {
      const totalArriendo = r.comisionDias + r.lavado;
      totalDias += r.dias;
      comisionDias += r.comisionDias;
      comisionLavado += r.lavado;
      if (!r.pagado) totalPendiente += totalArriendo;

      const p = getPersona(r.senderNombre);
      p.dias += r.dias;
      p.comisionDias += r.comisionDias;
      p.lavado += r.lavado;
      p.totalComision += totalArriendo;
      if (!r.pagado) p.pendiente += totalArriendo;
    }

    let totalGastos = 0;
    let totalEfectivo = 0;
    const porCat = new Map<Doc<"gastos">["categoria"], number>();
    for (const g of gastos) {
      porCat.set(g.categoria, (porCat.get(g.categoria) ?? 0) + g.monto);
      // Pagado por la empresa: suma al total pero no es de ninguna persona
      const p = g.pagadoPorEmpresa ? fueraDePersonas() : getPersona(g.senderNombre);
      if (g.categoria === "efectivo") {
        totalEfectivo += g.monto;
        p.efectivo += g.monto;
        if (!g.pagado) {
          const restante = g.monto - (g.aplicado ?? 0);
          totalPendiente -= restante;
          p.pendiente -= restante;
        }
        continue;
      }
      if (g.categoria === "comision") {
        comisionDias += g.monto;
        p.comisionDias += g.monto;
        p.totalComision += g.monto;
      } else if (g.categoria === "lavado") {
        comisionLavado += g.monto;
        p.lavado += g.monto;
        p.totalComision += g.monto;
      } else {
        totalGastos += g.monto;
        p.gastos += g.monto;
      }
      if (!g.pagado) {
        totalPendiente += g.monto;
        p.pendiente += g.monto;
      }
    }

    for (const p of personas.values()) {
      p.total = p.totalComision + p.gastos - p.efectivo;
    }

    const totalComision = comisionDias + comisionLavado;
    return {
      totalGastos,
      totalDias,
      comisionDias,
      comisionLavado,
      totalComision,
      totalPagarViviana: totalComision + totalGastos - totalEfectivo,
      totalEfectivo,
      totalPendiente,
      arriendos: arriendos.length,
      porCategoria: [...porCat.entries()]
        .map(([categoria, total]) => ({ categoria, total }))
        .sort((a, b) => b.total - a.total),
      porPersona: [...personas.values()].sort(
        (a, b) =>
          b.pendiente - a.pendiente ||
          b.total - a.total ||
          a.nombre.localeCompare(b.nombre, "es"),
      ),
      porVehiculo: porVehiculo
        .map((pv) => ({
          vehiculoId: pv.vehiculoId,
          patente: pv.patente,
          duenoId: pv.duenoId as string,
          dueno: pv.dueno,
          dias: pv.dias,
          comisionDias: pv.comisionDias,
          lavado: pv.lavado,
          comision: pv.comision,
          gastos: pv.gastos,
          efectivo: pv.efectivo,
          total: pv.total,
          pendiente: pv.pendiente,
        }))
        .sort((a, b) => b.total - a.total || a.patente.localeCompare(b.patente)),
    };
  },
});

const montosValidator = {
  dias: v.number(),
  comisionDias: v.number(),
  lavado: v.number(),
  gastos: v.number(),
};

/**
 * Inicio: solo lo que falta pagar. Se calcula únicamente con registros abiertos
 * (índices by_pagado), así nada pagado aparece ni suma en ningún monto.
 * - Con `mes`, los cargos (por vehículo, categoría, desglose) se filtran a ese mes
 *   y "porPagar" es el bruto del mes; los saldos por persona siempre son totales.
 * - Sin `mes`, porPagar = lo que se les debe ya descontado su abono/efectivo.
 */
export const pendientes = query({
  args: { pin: v.string(), mes: v.optional(v.string()) },
  returns: v.object({
    porPagar: v.number(),
    bruto: v.number(),
    creditoDescontado: v.number(),
    ...montosValidator,
    entregas: v.number(),
    totalEntregar: v.number(),
    porCategoria: v.array(v.object({ categoria: categoriaGasto, total: v.number() })),
    porPersona: v.array(
      v.object({
        nombre: v.string(),
        bruto: v.number(), // cargos abiertos (todos los meses)
        abono: v.number(), // abonos sin usar
        efectivo: v.number(), // efectivo sin usar
        saldo: v.number(), // bruto − abono − efectivo
        entregar: v.array(
          v.object({ duenoId: v.string(), dueno: v.string(), monto: v.number() }),
        ),
      }),
    ),
    porVehiculo: v.array(
      v.object({
        vehiculoId: v.id("vehiculos"),
        patente: v.string(),
        duenoId: v.string(), // "" = sin dueño
        dueno: v.string(),
        ...montosValidator,
        pendiente: v.number(),
      }),
    ),
  }),
  handler: async (ctx, { pin, mes }) => {
    requirePin(pin);
    const [pendientesPorPersona, { vehiculosById }] = await Promise.all([
      cargarPendientes(ctx),
      cargarVehiculosConDueno(ctx),
    ]);

    const tot = { dias: 0, comisionDias: 0, lavado: 0, gastos: 0, entregas: 0 };
    const porCat = new Map<Doc<"gastos">["categoria"], number>();
    type AcumVeh = {
      vehiculoId: Id<"vehiculos">;
      patente: string;
      duenoId: string;
      dueno: string;
      dias: number;
      comisionDias: number;
      lavado: number;
      gastos: number;
      pendiente: number;
    };
    const porVeh = new Map<Id<"vehiculos">, AcumVeh>();
    const getVeh = (vehiculoId: Id<"vehiculos">) => {
      let a = porVeh.get(vehiculoId);
      if (!a) {
        const veh = vehiculosById.get(vehiculoId);
        a = {
          vehiculoId,
          patente: veh?.patente ?? "?",
          duenoId: veh?.dueno ? veh.duenoId : "",
          dueno: veh?.dueno?.nombre ?? "Sin dueño",
          dias: 0,
          comisionDias: 0,
          lavado: 0,
          gastos: 0,
          pendiente: 0,
        };
        porVeh.set(vehiculoId, a);
      }
      return a;
    };

    let porPagar = 0;
    let bruto = 0;
    let creditoDescontado = 0;
    let totalEntregar = 0;
    const porPersona = [];
    for (const [nombre, p] of pendientesPorPersona) {
      const brutoPersona = sumaCargos(p.cargos);
      const credito = sumaCreditos(p.creditos);
      if (brutoPersona === 0 && credito === 0 && p.cargos.length === 0) continue;
      const saldo = brutoPersona - credito;

      const delPeriodo = p.cargos.filter((c) => mes === undefined || c.doc.mes === mes);
      for (const c of delPeriodo) {
        const a = getVeh(c.doc.vehiculoId);
        a.pendiente += c.importe;
        bruto += c.importe;
        if (c.tabla === "arriendos") {
          tot.dias += c.doc.dias;
          tot.entregas++;
          a.dias += c.doc.dias;
          tot.comisionDias += c.doc.comisionDias;
          a.comisionDias += c.doc.comisionDias;
          tot.lavado += c.doc.lavado;
          a.lavado += c.doc.lavado;
          continue;
        }
        const g = c.doc;
        porCat.set(g.categoria, (porCat.get(g.categoria) ?? 0) + g.monto);
        if (g.categoria === "comision") {
          tot.comisionDias += g.monto;
          a.comisionDias += g.monto;
        } else if (g.categoria === "lavado") {
          tot.lavado += g.monto;
          a.lavado += g.monto;
        } else {
          tot.gastos += g.monto;
          a.gastos += g.monto;
        }
      }
      if (saldo > 0) {
        porPagar += saldo;
        creditoDescontado += credito;
      }

      // Efectivo que sobra (ya no se le debe nada): es del dueño de cada auto
      const entregarPorDueno = new Map<string, { duenoId: string; dueno: string; monto: number }>();
      for (const e of efectivoPorEntregar(p)) {
        const veh = vehiculosById.get(e.vehiculoId);
        const duenoId = veh?.dueno ? (veh.duenoId as string) : "";
        const prev = entregarPorDueno.get(duenoId);
        if (prev) prev.monto += e.monto;
        else entregarPorDueno.set(duenoId, { duenoId, dueno: veh?.dueno?.nombre ?? "Sin dueño", monto: e.monto });
      }
      const entregar = [...entregarPorDueno.values()].sort((a, b) => b.monto - a.monto);
      totalEntregar += entregar.reduce((s, e) => s + e.monto, 0);

      porPersona.push({
        nombre,
        bruto: brutoPersona,
        abono: p.creditos.reduce((s, c) => s + (c.tipo === "pago" ? c.restante : 0), 0),
        efectivo: p.creditos.reduce((s, c) => s + (c.tipo === "gasto" ? c.restante : 0), 0),
        saldo,
        entregar,
      });
    }

    return {
      // Con mes: bruto del mes (los créditos no son de un mes en particular)
      porPagar: mes === undefined ? porPagar : bruto,
      bruto,
      creditoDescontado: mes === undefined ? creditoDescontado : 0,
      dias: tot.dias,
      comisionDias: tot.comisionDias,
      lavado: tot.lavado,
      gastos: tot.gastos,
      entregas: tot.entregas,
      totalEntregar,
      porCategoria: [...porCat.entries()]
        .map(([categoria, total]) => ({ categoria, total }))
        .sort((a, b) => b.total - a.total),
      porPersona: porPersona.sort(
        (a, b) => b.saldo - a.saldo || a.nombre.localeCompare(b.nombre, "es"),
      ),
      porVehiculo: [...porVeh.values()].sort(
        (a, b) => b.pendiente - a.pendiente || a.patente.localeCompare(b.patente),
      ),
    };
  },
});

export const porDueno = query({
  args: { pin: v.string(), mes: v.optional(v.string()) },
  returns: v.array(
    v.object({
      duenoId: v.id("duenos"),
      nombre: v.string(),
      vehiculos: v.array(
        v.object({
          vehiculoId: v.id("vehiculos"),
          patente: v.string(),
          dias: v.number(),
          comisionDias: v.number(),
          lavado: v.number(),
          comision: v.number(),
          gastos: v.number(),
          efectivo: v.number(),
          total: v.number(),
          pendiente: v.number(),
        }),
      ),
      dias: v.number(),
      comisionDias: v.number(),
      lavado: v.number(),
      comision: v.number(),
      gastos: v.number(),
      efectivo: v.number(),
      total: v.number(),
      pendiente: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    requirePin(args.pin);
    const { porVehiculo, vehiculosById } = await acumularPorVehiculo(
      ctx,
      args.mes,
    );
    type AcumDueno = {
      duenoId: Id<"duenos">;
      nombre: string;
      vehiculos: {
        vehiculoId: Id<"vehiculos">;
        patente: string;
        dias: number;
        comisionDias: number;
        lavado: number;
        comision: number;
        gastos: number;
        efectivo: number;
        total: number;
        pendiente: number;
      }[];
      dias: number;
      comisionDias: number;
      lavado: number;
      comision: number;
      gastos: number;
      efectivo: number;
      total: number;
      pendiente: number;
    };
    const acum = new Map<Id<"duenos">, AcumDueno>();
    const SIN_DUENO = "" as Id<"duenos">;
    for (const pv of porVehiculo) {
      const veh = vehiculosById.get(pv.vehiculoId);
      // Vehículo o dueño huérfano → grupo "Sin dueño"
      const duenoId = veh?.dueno ? veh.duenoId : SIN_DUENO;
      let d = acum.get(duenoId);
      if (!d) {
        d = {
          duenoId,
          nombre: veh?.dueno?.nombre ?? "Sin dueño",
          vehiculos: [],
          dias: 0,
          comisionDias: 0,
          lavado: 0,
          comision: 0,
          gastos: 0,
          efectivo: 0,
          total: 0,
          pendiente: 0,
        };
        acum.set(duenoId, d);
      }
      d.vehiculos.push({
        vehiculoId: pv.vehiculoId,
        patente: pv.patente,
        dias: pv.dias,
        comisionDias: pv.comisionDias,
        lavado: pv.lavado,
        comision: pv.comision,
        gastos: pv.gastos,
        efectivo: pv.efectivo,
        total: pv.total,
        pendiente: pv.pendiente,
      });
      d.dias += pv.dias;
      d.comisionDias += pv.comisionDias;
      d.lavado += pv.lavado;
      d.comision += pv.comision;
      d.gastos += pv.gastos;
      d.efectivo += pv.efectivo;
      d.total += pv.total;
      d.pendiente += pv.pendiente;
    }
    return [...acum.values()]
      .map((d) => ({
        ...d,
        vehiculos: d.vehiculos.sort((a, b) => a.patente.localeCompare(b.patente)),
      }))
      .sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, "es"));
  },
});

export const mesesDisponibles = query({
  args: { pin: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    requirePin(args.pin);
    const [arriendos, gastos, cobros] = await Promise.all([
      ctx.db.query("arriendos").withIndex("by_mes").collect(),
      ctx.db.query("gastos").withIndex("by_mes").collect(),
      ctx.db.query("cobros").withIndex("by_mes").collect(),
    ]);
    const meses = new Set<string>();
    for (const a of arriendos) meses.add(a.mes);
    for (const g of gastos) meses.add(g.mes);
    for (const c of cobros) meses.add(c.mes);
    return [...meses].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  },
});
