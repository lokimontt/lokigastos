import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { CONFIG_KEY, getTarifas, tarifasValidator, requirePin } from "./lib";

export const get = query({
  args: { pin: v.string() },
  returns: tarifasValidator,
  handler: async (ctx, args) => {
    requirePin(args.pin, "gastos");
    return await getTarifas(ctx);
  },
});

export const set = mutation({
  args: { pin: v.string(), tarifaDia: v.number(), tarifaLavado: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    requirePin(args.pin, "gastos");
    for (const t of [args.tarifaDia, args.tarifaLavado]) {
      if (!Number.isInteger(t) || t < 0) {
        throw new Error("Las tarifas deben ser enteros en CLP mayores o iguales a 0");
      }
    }
    const existing = await ctx.db
      .query("config")
      .withIndex("by_key", (q) => q.eq("key", CONFIG_KEY))
      .unique();
    if (existing) {
      await ctx.db.patch("config", existing._id, {
        tarifaDia: args.tarifaDia,
        tarifaLavado: args.tarifaLavado,
      });
    } else {
      await ctx.db.insert("config", {
        key: CONFIG_KEY,
        tarifaDia: args.tarifaDia,
        tarifaLavado: args.tarifaLavado,
      });
    }
    return null;
  },
});
