import { query } from "./_generated/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { categoriaGasto } from "./schema";
import { cargarVehiculosConDueno, requirePin } from "./lib";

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
      a.efectivo += g.monto;
      if (!g.pagado) a.pendiente -= g.monto;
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
      const p = getPersona(g.senderNombre);
      if (g.categoria === "efectivo") {
        totalEfectivo += g.monto;
        p.efectivo += g.monto;
        if (!g.pagado) {
          totalPendiente -= g.monto;
          p.pendiente -= g.monto;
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
