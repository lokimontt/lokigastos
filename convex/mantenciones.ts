import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { tipoMantencion } from "./schema";
import {
  cargarVehiculosConDueno,
  getVehiculoOrThrow,
  parseFechaUTC,
  requirePin,
} from "./lib";

const duenoDocValidator = v.object({
  _id: v.id("duenos"),
  _creationTime: v.number(),
  nombre: v.string(),
  telefono: v.optional(v.string()),
  notas: v.optional(v.string()),
  activo: v.boolean(),
});

const vehiculoDocValidator = v.object({
  _id: v.id("vehiculos"),
  _creationTime: v.number(),
  patente: v.string(),
  marca: v.optional(v.string()),
  modelo: v.optional(v.string()),
  duenoId: v.id("duenos"),
  activo: v.boolean(),
});

const mantencionEnriquecidaValidator = v.object({
  _id: v.id("mantenciones"),
  _creationTime: v.number(),
  vehiculoId: v.id("vehiculos"),
  fecha: v.string(),
  tipo: tipoMantencion,
  descripcion: v.string(),
  kilometraje: v.optional(v.number()),
  costo: v.optional(v.number()),
  taller: v.optional(v.string()),
  proximoKm: v.optional(v.number()),
  proximaFecha: v.optional(v.string()),
  fotoId: v.optional(v.id("_storage")),
  notas: v.optional(v.string()),
  vehiculo: vehiculoDocValidator,
  dueno: duenoDocValidator,
  fotoUrl: v.union(v.string(), v.null()),
});

function validarEnteroNoNegativo(valor: number, campo: string) {
  if (!Number.isInteger(valor) || valor < 0) {
    throw new Error(`El campo ${campo} debe ser un entero mayor o igual a 0`);
  }
}

function validarKilometrajeMantencion(
  tipo: Doc<"mantenciones">["tipo"],
  kilometraje: number | undefined,
  proximoKm: number | undefined,
) {
  if (tipo === "cambio_aceite") {
    if (kilometraje === undefined) {
      throw new Error(
        "Para cambio de aceite debes indicar el kilometraje actual",
      );
    }
    if (proximoKm === undefined) {
      throw new Error(
        "Para cambio de aceite debes indicar en qué kilometraje toca el próximo cambio",
      );
    }
    if (proximoKm <= kilometraje) {
      throw new Error(
        "El próximo cambio de aceite debe ser mayor al kilometraje actual",
      );
    }
    return;
  }
  if (
    kilometraje !== undefined &&
    proximoKm !== undefined &&
    proximoKm <= kilometraje
  ) {
    throw new Error(
      "El próximo kilometraje debe ser mayor al kilometraje actual",
    );
  }
}

async function assertFotoExiste(
  ctx: QueryCtx | MutationCtx,
  fotoId: Id<"_storage">,
) {
  const meta = await ctx.db.system.get("_storage", fotoId);
  if (!meta) throw new Error("La foto no existe en storage");
}

async function borrarFotoSiExiste(ctx: MutationCtx, fotoId: Id<"_storage">) {
  // Telegram guarda la misma boleta en Taller y en Gastos: no borrarla si el otro registro la usa.
  const enUso = await ctx.db
    .query("gastos")
    .withIndex("by_fotoId", (q) => q.eq("fotoId", fotoId))
    .first();
  if (enUso) return;
  const meta = await ctx.db.system.get("_storage", fotoId);
  if (meta) await ctx.storage.delete(fotoId);
}

export const list = query({
  args: {
    pin: v.string(),
    vehiculoId: v.optional(v.id("vehiculos")),
    tipo: v.optional(tipoMantencion),
  },
  returns: v.array(mantencionEnriquecidaValidator),
  handler: async (ctx, args) => {
    requirePin(args.pin, "taller");

    let rows: Doc<"mantenciones">[];
    if (args.vehiculoId !== undefined) {
      const vehiculoId = args.vehiculoId;
      rows = await ctx.db
        .query("mantenciones")
        .withIndex("by_vehiculo_and_fecha", (q) =>
          q.eq("vehiculoId", vehiculoId),
        )
        .order("desc")
        .take(500);
    } else {
      rows = await ctx.db
        .query("mantenciones")
        .withIndex("by_fecha")
        .order("desc")
        .take(500);
    }

    if (args.tipo !== undefined) {
      rows = rows.filter((m) => m.tipo === args.tipo);
    }

    const { vehiculosById } = await cargarVehiculosConDueno(ctx);

    const enriquecidos = await Promise.all(
      rows.map(async (m) => {
        const veh = vehiculosById.get(m.vehiculoId);
        if (!veh) {
          throw new Error("Vehículo o dueño no encontrado para la mantención");
        }
        const { dueno, ...vehiculo } = veh;
        if (!dueno) {
          throw new Error("Vehículo o dueño no encontrado para la mantención");
        }
        const fotoUrl = m.fotoId ? await ctx.storage.getUrl(m.fotoId) : null;
        return { ...m, vehiculo, dueno, fotoUrl };
      }),
    );

    return enriquecidos.sort((a, b) => {
      if (a.fecha !== b.fecha) return a.fecha < b.fecha ? 1 : -1;
      return b._creationTime - a._creationTime;
    });
  },
});

export const create = mutation({
  args: {
    pin: v.string(),
    vehiculoId: v.id("vehiculos"),
    fecha: v.string(),
    tipo: tipoMantencion,
    descripcion: v.string(),
    kilometraje: v.optional(v.number()),
    costo: v.optional(v.number()),
    taller: v.optional(v.string()),
    proximoKm: v.optional(v.number()),
    proximaFecha: v.optional(v.string()),
    fotoId: v.optional(v.id("_storage")),
    notas: v.optional(v.string()),
  },
  returns: v.id("mantenciones"),
  handler: async (ctx, args) => {
    requirePin(args.pin, "taller");
    await getVehiculoOrThrow(ctx, args.vehiculoId);
    parseFechaUTC(args.fecha);

    const descripcion = args.descripcion.trim();
    if (!descripcion) {
      throw new Error("La descripción es obligatoria");
    }

    if (args.proximaFecha !== undefined) {
      parseFechaUTC(args.proximaFecha);
    }
    if (args.kilometraje !== undefined) {
      validarEnteroNoNegativo(args.kilometraje, "kilometraje");
    }
    if (args.proximoKm !== undefined) {
      validarEnteroNoNegativo(args.proximoKm, "proximoKm");
    }
    if (args.costo !== undefined) {
      validarEnteroNoNegativo(args.costo, "costo");
    }
    validarKilometrajeMantencion(args.tipo, args.kilometraje, args.proximoKm);
    if (args.fotoId !== undefined) {
      await assertFotoExiste(ctx, args.fotoId);
    }

    return await ctx.db.insert("mantenciones", {
      vehiculoId: args.vehiculoId,
      fecha: args.fecha,
      tipo: args.tipo,
      descripcion,
      kilometraje: args.kilometraje,
      costo: args.costo,
      taller: args.taller?.trim() || undefined,
      proximoKm: args.proximoKm,
      proximaFecha: args.proximaFecha,
      fotoId: args.fotoId,
      notas: args.notas?.trim() || undefined,
    });
  },
});

export const update = mutation({
  args: {
    pin: v.string(),
    id: v.id("mantenciones"),
    vehiculoId: v.optional(v.id("vehiculos")),
    fecha: v.optional(v.string()),
    tipo: v.optional(tipoMantencion),
    descripcion: v.optional(v.string()),
    kilometraje: v.optional(v.union(v.number(), v.null())),
    costo: v.optional(v.union(v.number(), v.null())),
    taller: v.optional(v.union(v.string(), v.null())),
    proximoKm: v.optional(v.union(v.number(), v.null())),
    proximaFecha: v.optional(v.union(v.string(), v.null())),
    fotoId: v.optional(v.union(v.id("_storage"), v.null())),
    notas: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { pin, id, ...campos }) => {
    requirePin(pin, "taller");
    const mantencion = await ctx.db.get("mantenciones", id);
    if (!mantencion) throw new Error("Mantención no encontrada");

    const patch: Partial<Omit<Doc<"mantenciones">, "_id" | "_creationTime">> = {};

    if (campos.vehiculoId !== undefined) {
      await getVehiculoOrThrow(ctx, campos.vehiculoId);
      patch.vehiculoId = campos.vehiculoId;
    }
    if (campos.fecha !== undefined) {
      parseFechaUTC(campos.fecha);
      patch.fecha = campos.fecha;
    }
    if (campos.tipo !== undefined) {
      patch.tipo = campos.tipo;
    }
    if (campos.descripcion !== undefined) {
      const descripcion = campos.descripcion.trim();
      if (!descripcion) {
        throw new Error("La descripción es obligatoria");
      }
      patch.descripcion = descripcion;
    }
    if (campos.kilometraje !== undefined) {
      if (campos.kilometraje === null) {
        patch.kilometraje = undefined;
      } else {
        validarEnteroNoNegativo(campos.kilometraje, "kilometraje");
        patch.kilometraje = campos.kilometraje;
      }
    }
    if (campos.costo !== undefined) {
      if (campos.costo === null) {
        patch.costo = undefined;
      } else {
        validarEnteroNoNegativo(campos.costo, "costo");
        patch.costo = campos.costo;
      }
    }
    if (campos.taller !== undefined) {
      patch.taller =
        campos.taller === null ? undefined : campos.taller.trim() || undefined;
    }
    if (campos.proximoKm !== undefined) {
      if (campos.proximoKm === null) {
        patch.proximoKm = undefined;
      } else {
        validarEnteroNoNegativo(campos.proximoKm, "proximoKm");
        patch.proximoKm = campos.proximoKm;
      }
    }
    if (campos.proximaFecha !== undefined) {
      if (campos.proximaFecha === null) {
        patch.proximaFecha = undefined;
      } else {
        parseFechaUTC(campos.proximaFecha);
        patch.proximaFecha = campos.proximaFecha;
      }
    }
    if (campos.notas !== undefined) {
      patch.notas =
        campos.notas === null ? undefined : campos.notas.trim() || undefined;
    }

    const tipoFinal = campos.tipo !== undefined ? campos.tipo : mantencion.tipo;
    const kmFinal =
      campos.kilometraje !== undefined
        ? patch.kilometraje
        : mantencion.kilometraje;
    const proxKmFinal =
      campos.proximoKm !== undefined ? patch.proximoKm : mantencion.proximoKm;
    validarKilometrajeMantencion(tipoFinal, kmFinal, proxKmFinal);

    if (campos.fotoId !== undefined) {
      const nuevaFoto = campos.fotoId ?? undefined;
      if (nuevaFoto !== undefined && nuevaFoto !== mantencion.fotoId) {
        await assertFotoExiste(ctx, nuevaFoto);
      }
      if (mantencion.fotoId && mantencion.fotoId !== nuevaFoto) {
        await borrarFotoSiExiste(ctx, mantencion.fotoId);
      }
      patch.fotoId = nuevaFoto;
    }

    await ctx.db.patch("mantenciones", id, patch);
    return null;
  },
});

export const remove = mutation({
  args: { pin: v.string(), id: v.id("mantenciones") },
  returns: v.null(),
  handler: async (ctx, { pin, id }) => {
    requirePin(pin, "taller");
    const mantencion = await ctx.db.get("mantenciones", id);
    if (!mantencion) throw new Error("Mantención no encontrada");
    if (mantencion.fotoId) {
      await borrarFotoSiExiste(ctx, mantencion.fotoId);
    }
    await ctx.db.delete("mantenciones", id);
    return null;
  },
});

export const generateUploadUrl = mutation({
  args: { pin: v.string() },
  returns: v.string(),
  handler: async (ctx, args) => {
    requirePin(args.pin, "taller");
    return await ctx.storage.generateUploadUrl();
  },
});

/** Borra una foto subida que no llegó a asociarse a una mantención. */
export const descartarFoto = mutation({
  args: { pin: v.string(), fotoId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { pin, fotoId }) => {
    requirePin(pin, "taller");
    const recientes = await ctx.db
      .query("mantenciones")
      .withIndex("by_fecha")
      .order("desc")
      .take(500);
    if (recientes.some((m) => m.fotoId === fotoId)) {
      throw new Error("La foto está asociada a una mantención");
    }
    await borrarFotoSiExiste(ctx, fotoId);
    return null;
  },
});
