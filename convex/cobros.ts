import { mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  actorDe,
  cargarVehiculosConDueno,
  getVehiculoOrThrow,
  mesDe,
  pinArgs,
  requirePin,
  validarArriendo,
} from "./lib";

/** IVA Chile. */
export const TASA_IVA = 0.19;
/** Comisión Transbank fija (la más alta: tarjeta de crédito). */
export const TASA_TRANSBANK = 0.028;

export const medioCobro = v.union(v.literal("tarjeta"), v.literal("factura"));
export type MedioCobro = "tarjeta" | "factura";

/**
 * Desglose de un cobro:
 * - IVA = bruto − bruto/1,19 (el IVA va incluido en lo que pagó el cliente)
 * - Transbank = bruto × 2,8% (solo con tarjeta)
 * - Neto al dueño = bruto − IVA − Transbank
 */
export function calcularCobro(monto: number, m: MedioCobro) {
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
    requirePin(args.pin);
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

/** Monto de un cobro: entero en CLP mayor a 0. */
export function validarMontoCobro(monto: number) {
  if (!Number.isInteger(monto) || monto <= 0) {
    throw new ConvexError("El monto debe ser un entero en CLP mayor a 0");
  }
}

export type NuevoCobro = {
  vehiculoId: Id<"vehiculos">;
  arriendoId?: Id<"arriendos">;
  fecha: string;
  medio: MedioCobro;
  monto: number;
  descripcion?: string;
  actor?: string;
};

/**
 * Inserta un cobro con su desglose (lo usan cobros.create y arriendos.create).
 * El vehículo y el arriendo los valida quien llama.
 */
export async function insertarCobro(ctx: MutationCtx, c: NuevoCobro): Promise<Id<"cobros">> {
  validarMontoCobro(c.monto);
  return await ctx.db.insert("cobros", {
    vehiculoId: c.vehiculoId,
    arriendoId: c.arriendoId,
    fecha: c.fecha,
    mes: mesDe(c.fecha),
    medio: c.medio,
    monto: c.monto,
    ...calcularCobro(c.monto, c.medio),
    descripcion: c.descripcion?.trim() || undefined,
    transferido: false,
    registradoPor: actorDe(c.actor),
  });
}

export const create = mutation({
  args: {
    ...pinArgs,
    vehiculoId: v.id("vehiculos"),
    // Cobro de un arriendo ya registrado (debe ser del mismo vehículo)
    arriendoId: v.optional(v.id("arriendos")),
    fecha: v.string(),
    medio: medioCobro,
    monto: v.number(),
    descripcion: v.optional(v.string()),
  },
  returns: v.id("cobros"),
  handler: async (ctx, { pin, ...cobro }) => {
    requirePin(pin);
    await getVehiculoOrThrow(ctx, cobro.vehiculoId);
    if (cobro.arriendoId !== undefined) {
      await validarArriendo(ctx, cobro.arriendoId, cobro.vehiculoId);
    }
    return await insertarCobro(ctx, cobro);
  },
});

export const setTransferido = mutation({
  args: { ...pinArgs, id: v.id("cobros"), transferido: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { pin, id, transferido }) => {
    requirePin(pin);
    const c = await ctx.db.get("cobros", id);
    if (!c) throw new ConvexError("Cobro no encontrado");
    await ctx.db.patch("cobros", id, { transferido });
    return null;
  },
});

export const remove = mutation({
  args: { ...pinArgs, id: v.id("cobros") },
  returns: v.null(),
  handler: async (ctx, { pin, id }) => {
    requirePin(pin);
    const c = await ctx.db.get("cobros", id);
    if (!c) throw new ConvexError("Cobro no encontrado");
    await ctx.db.delete("cobros", id);
    return null;
  },
});

/** Marca como transferidos todos los cobros pendientes de los autos de un dueño. */
export const transferirDueno = mutation({
  args: {
    ...pinArgs,
    duenoId: v.id("duenos"),
    mes: v.optional(v.string()),
  },
  returns: v.object({ cobros: v.number(), monto: v.number() }),
  handler: async (ctx, { pin, duenoId, mes }) => {
    requirePin(pin);
    if (mes !== undefined && !/^\d{4}-\d{2}$/.test(mes)) throw new ConvexError("Mes inválido");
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
