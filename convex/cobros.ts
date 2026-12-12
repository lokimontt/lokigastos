import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import {
  cargarVehiculosConDueno,
  getVehiculoOrThrow,
  mesDe,
  requirePin,
} from "./lib";

/** IVA Chile. */
export const TASA_IVA = 0.19;
/** Comisión Transbank fija (la más alta: tarjeta de crédito). */
export const TASA_TRANSBANK = 0.028;

const medio = v.union(v.literal("tarjeta"), v.literal("factura"));

/**
 * Desglose de un cobro:
 * - IVA = bruto − bruto/1,19 (el IVA va incluido en lo que pagó el cliente)
 * - Transbank = bruto × 2,8% (solo con tarjeta)
 * - Neto al dueño = bruto − IVA − Transbank
 */
export function calcularCobro(monto: number, m: "tarjeta" | "factura") {
  const iva = Math.round(monto - monto / (1 + TASA_IVA));
  const transbank = m === "tarjeta" ? Math.round(monto * TASA_TRANSBANK) : 0;
  return { iva, transbank, neto: monto - iva - transbank };
}

export const list = query({
  args: {
    pin: v.string(),
    mes: v.optional(v.string()),
    // false = solo pendientes (índice by_transferido); true = solo transferidos
    transferido: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    requirePin(args.pin, "gastos");
    const { mes, transferido } = args;
    let cobros: Doc<"cobros">[];
    if (transferido === false) {
      cobros = await ctx.db
        .query("cobros")
        .withIndex("by_transferido", (q) => q.eq("transferido", false))
        .collect();
      if (mes !== undefined) cobros = cobros.filter((c) => c.mes === mes);
    } else if (mes !== undefined) {
      cobros = await ctx.db
        .query("cobros")
        .withIndex("by_mes", (q) => q.eq("mes", mes))
        .collect();
    } else {
      cobros = await ctx.db.query("cobros").collect();
    }
    if (transferido !== undefined) cobros = cobros.filter((c) => c.transferido === transferido);
    const { vehiculosById } = await cargarVehiculosConDueno(ctx);
    return cobros
      .map((c) => {
        const veh = vehiculosById.get(c.vehiculoId);
        return {
          ...c,
          patente: veh?.patente ?? "?",
          duenoId: (veh?.dueno ? veh.duenoId : "") as string,
          dueno: veh?.dueno?.nombre ?? "Sin dueño",
        };
      })
      .sort((a, b) =>
        a.fecha !== b.fecha ? (a.fecha < b.fecha ? 1 : -1) : b._creationTime - a._creationTime,
      );
  },
});

export const create = mutation({
  args: {
    pin: v.string(),
    vehiculoId: v.id("vehiculos"),
    fecha: v.string(),
    medio,
    monto: v.number(),
    descripcion: v.optional(v.string()),
  },
  returns: v.id("cobros"),
  handler: async (ctx, args) => {
    requirePin(args.pin, "gastos");
    await getVehiculoOrThrow(ctx, args.vehiculoId);
    if (!Number.isInteger(args.monto) || args.monto <= 0) {
      throw new Error("El monto debe ser un entero en CLP mayor a 0");
    }
    return await ctx.db.insert("cobros", {
      vehiculoId: args.vehiculoId,
      fecha: args.fecha,
      mes: mesDe(args.fecha),
      medio: args.medio,
      monto: args.monto,
      ...calcularCobro(args.monto, args.medio),
      descripcion: args.descripcion?.trim() || undefined,
      transferido: false,
    });
  },
});

export const setTransferido = mutation({
  args: { pin: v.string(), id: v.id("cobros"), transferido: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { pin, id, transferido }) => {
    requirePin(pin, "gastos");
    const c = await ctx.db.get("cobros", id);
    if (!c) throw new Error("Cobro no encontrado");
    await ctx.db.patch("cobros", id, { transferido });
    return null;
  },
});

export const remove = mutation({
  args: { pin: v.string(), id: v.id("cobros") },
  returns: v.null(),
  handler: async (ctx, { pin, id }) => {
    requirePin(pin, "gastos");
    const c = await ctx.db.get("cobros", id);
    if (!c) throw new Error("Cobro no encontrado");
    await ctx.db.delete("cobros", id);
    return null;
  },
});

/** Marca como transferidos todos los cobros pendientes de los autos de un dueño. */
export const transferirDueno = mutation({
  args: {
    pin: v.string(),
    duenoId: v.id("duenos"),
    mes: v.optional(v.string()),
  },
  returns: v.object({ cobros: v.number(), monto: v.number() }),
  handler: async (ctx, { pin, duenoId, mes }) => {
    requirePin(pin, "gastos");
    if (mes !== undefined && !/^\d{4}-\d{2}$/.test(mes)) throw new Error("Mes inválido");
    const vehiculos = await ctx.db
      .query("vehiculos")
      .withIndex("by_dueno", (q) => q.eq("duenoId", duenoId))
      .collect();
    let cobros = 0;
    let monto = 0;
    for (const veh of vehiculos) {
      const rows = await ctx.db
        .query("cobros")
        .withIndex("by_vehiculo", (q) => q.eq("vehiculoId", veh._id))
        .collect();
      for (const c of rows) {
        if (c.transferido || (mes !== undefined && c.mes !== mes)) continue;
        await ctx.db.patch("cobros", c._id, { transferido: true });
        cobros++;
        monto += c.neto;
      }
    }
    return { cobros, monto };
  },
});
