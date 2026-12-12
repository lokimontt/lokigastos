import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";

export const RETENCION_FOTOS_DIAS = 90;
export const RETENCION_FOTOS_MS = RETENCION_FOTOS_DIAS * 24 * 60 * 60 * 1000;

const MAX_ELIMINACIONES = 50;

type LimpiarResult = {
  eliminadas: number;
  gastosActualizados: number;
  borradoresLimpiados: number;
  quedanMas: boolean;
};

/**
 * Elimina fotos de storage con más de 90 días (boletas de gastos, borradores y huérfanas),
 * preservando indefinidamente las fotos asociadas a mantenciones mecánicas y a vencimientos
 * (fotos de documentos).
 * Nunca elimina el registro de `gastos`, solo limpia `fotoId`.
 */
export const limpiarAntiguas = internalMutation({
  args: { now: v.optional(v.number()) },
  returns: v.object({
    eliminadas: v.number(),
    gastosActualizados: v.number(),
    borradoresLimpiados: v.number(),
    quedanMas: v.boolean(),
  }),
  handler: async (ctx, args): Promise<LimpiarResult> => {
    const cutoff = (args.now ?? Date.now()) - RETENCION_FOTOS_MS;
    let eliminadas = 0;
    let gastosActualizados = 0;
    let borradoresLimpiados = 0;
    let quedanMas = false;

    for await (const file of ctx.db.system
      .query("_storage")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", cutoff))) {
      const mant = await ctx.db
        .query("mantenciones")
        .withIndex("by_fotoId", (q) => q.eq("fotoId", file._id))
        .first();
      if (mant) continue;

      // Fotos de documentos de vencimientos (permiso, revisión técnica…): también se conservan
      const venc = await ctx.db
        .query("vencimientos")
        .withIndex("by_fotoId", (q) => q.eq("fotoId", file._id))
        .first();
      if (venc) continue;

      const gasto = await ctx.db
        .query("gastos")
        .withIndex("by_fotoId", (q) => q.eq("fotoId", file._id))
        .first();
      if (gasto) {
        await ctx.db.patch("gastos", gasto._id, { fotoId: undefined });
        gastosActualizados += 1;
      }

      const draft = await ctx.db
        .query("telegramDrafts")
        .withIndex("by_photo", (q) => q.eq("photo", file._id))
        .first();
      if (draft) {
        await ctx.db.patch("telegramDrafts", draft._id, { photo: undefined });
        borradoresLimpiados += 1;
      }

      await ctx.storage.delete(file._id);
      eliminadas += 1;

      if (eliminadas >= MAX_ELIMINACIONES) {
        await ctx.scheduler.runAfter(
          0,
          internal.fotosRetention.limpiarAntiguas,
          args.now !== undefined ? { now: args.now } : {},
        );
        quedanMas = true;
        break;
      }
    }

    return { eliminadas, gastosActualizados, borradoresLimpiados, quedanMas };
  },
});
