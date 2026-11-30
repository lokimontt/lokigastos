import { mutation } from "./_generated/server";
import { v } from "convex/values";
import { requirePin } from "./lib";

/**
 * Marca como pagado todo lo pendiente de uno o más vehículos (arriendos y
 * gastos; el efectivo queda como "descontado"). Usa el mismo criterio de
 * período que reportes (campo `mes`), así el pendiente del reporte queda en 0.
 */
export const pagarPendiente = mutation({
  args: {
    pin: v.string(),
    vehiculoIds: v.array(v.id("vehiculos")),
    mes: v.optional(v.string()),
  },
  returns: v.object({
    arriendos: v.number(),
    gastos: v.number(),
    monto: v.number(),
  }),
  handler: async (ctx, { pin, vehiculoIds, mes }) => {
    requirePin(pin);
    if (vehiculoIds.length === 0) throw new Error("Elige al menos un vehículo");
    if (vehiculoIds.length > 100) throw new Error("Demasiados vehículos en un solo pago");
    if (mes !== undefined && !/^\d{4}-\d{2}$/.test(mes)) throw new Error("Mes inválido");

    let arriendos = 0;
    let gastos = 0;
    let monto = 0;
    for (const vehiculoId of new Set(vehiculoIds)) {
      const rows = await ctx.db
        .query("arriendos")
        .withIndex("by_vehiculo", (q) => q.eq("vehiculoId", vehiculoId))
        .collect();
      for (const r of rows) {
        if (r.pagado || (mes !== undefined && r.mes !== mes)) continue;
        await ctx.db.patch("arriendos", r._id, { pagado: true });
        arriendos++;
        monto += r.comisionDias + r.lavado;
      }
      const gs = await ctx.db
        .query("gastos")
        .withIndex("by_vehiculo", (q) => q.eq("vehiculoId", vehiculoId))
        .collect();
      for (const g of gs) {
        if (g.pagado || (mes !== undefined && g.mes !== mes)) continue;
        await ctx.db.patch("gastos", g._id, { pagado: true });
        gastos++;
        monto += g.categoria === "efectivo" ? -g.monto : g.monto;
      }
    }
    return { arriendos, gastos, monto };
  },
});
