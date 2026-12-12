import { mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { tipoVencimiento } from "./schema";
import {
  actorDe,
  assertFotoExiste,
  borrarFotoSiHuerfana,
  cargarVehiculosConDueno,
  getVehiculoOrThrow,
  parseFechaUTC,
  pinArgs,
  requirePin,
} from "./lib";

const DEFAULT_AVISAR_DIAS = 30;

export const estadoVencimiento = v.union(
  v.literal("vencido"),
  v.literal("por_vencer"),
  v.literal("vigente"),
  v.literal("cumplido"),
);

export type EstadoVencimiento =
  | "vencido"
  | "por_vencer"
  | "vigente"
  | "cumplido";

const ORDEN_ESTADO: Record<EstadoVencimiento, number> = {
  vencido: 0,
  por_vencer: 1,
  vigente: 2,
  cumplido: 3,
};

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

const vencimientoEnriquecidoValidator = v.object({
  _id: v.id("vencimientos"),
  _creationTime: v.number(),
  vehiculoId: v.id("vehiculos"),
  tipo: tipoVencimiento,
  titulo: v.optional(v.string()),
  fechaVencimiento: v.string(),
  avisarDiasAntes: v.number(),
  completado: v.boolean(),
  notas: v.optional(v.string()),
  fotoId: v.optional(v.id("_storage")),
  registradoPor: v.optional(v.string()),
  vehiculo: vehiculoDocValidator,
  dueno: duenoDocValidator,
  fotoUrl: v.union(v.string(), v.null()),
  diasRestantes: v.number(),
  estado: estadoVencimiento,
});

const alertaUrgenteValidator = v.object({
  _id: v.id("vencimientos"),
  vehiculoId: v.id("vehiculos"),
  patente: v.string(),
  tipo: tipoVencimiento,
  titulo: v.optional(v.string()),
  fechaVencimiento: v.string(),
  diasRestantes: v.number(),
  estado: v.union(v.literal("vencido"), v.literal("por_vencer")),
});

export function clasificarVencimiento(
  fechaVencimiento: string,
  hoy: string,
  avisarDiasAntes: number,
  completado: boolean,
): { diasRestantes: number; estado: EstadoVencimiento } {
  const diasRestantes = Math.round(
    (parseFechaUTC(fechaVencimiento) - parseFechaUTC(hoy)) / 86400000,
  );
  let estado: EstadoVencimiento;
  if (completado) {
    estado = "cumplido";
  } else if (diasRestantes < 0) {
    estado = "vencido";
  } else if (diasRestantes <= avisarDiasAntes) {
    estado = "por_vencer";
  } else {
    estado = "vigente";
  }
  return { diasRestantes, estado };
}

function validarAvisarDiasAntes(dias: number) {
  if (!Number.isInteger(dias) || dias < 0 || dias > 365) {
    throw new ConvexError("Los días de aviso deben ser un entero entre 0 y 365");
  }
}

export const list = query({
  args: {
    pin: v.string(),
    vehiculoId: v.optional(v.id("vehiculos")),
    soloPendientes: v.optional(v.boolean()),
    hoy: v.string(),
  },
  returns: v.array(vencimientoEnriquecidoValidator),
  handler: async (ctx, args) => {
    requirePin(args.pin);
    parseFechaUTC(args.hoy);

    let rows: Doc<"vencimientos">[];
    if (args.vehiculoId !== undefined && args.soloPendientes) {
      const vehiculoId = args.vehiculoId;
      rows = await ctx.db
        .query("vencimientos")
        .withIndex("by_vehiculo_and_completado", (q) =>
          q.eq("vehiculoId", vehiculoId).eq("completado", false),
        )
        .take(500);
    } else if (args.vehiculoId !== undefined) {
      const vehiculoId = args.vehiculoId;
      rows = await ctx.db
        .query("vencimientos")
        .withIndex("by_vehiculo", (q) => q.eq("vehiculoId", vehiculoId))
        .take(500);
    } else if (args.soloPendientes) {
      rows = await ctx.db
        .query("vencimientos")
        .withIndex("by_completado_and_fechaVencimiento", (q) =>
          q.eq("completado", false),
        )
        .take(500);
    } else {
      rows = await ctx.db
        .query("vencimientos")
        .withIndex("by_completado_and_fechaVencimiento")
        .take(500);
    }

    const { vehiculosById } = await cargarVehiculosConDueno(ctx);

    const enriquecidos = await Promise.all(
      rows.map(async (item) => {
        const veh = vehiculosById.get(item.vehiculoId);
        if (!veh) {
          throw new ConvexError("Vehículo o dueño no encontrado para el vencimiento");
        }
        const { dueno, ...vehiculo } = veh;
        if (!dueno) {
          throw new ConvexError("Vehículo o dueño no encontrado para el vencimiento");
        }
        const { diasRestantes, estado } = clasificarVencimiento(
          item.fechaVencimiento,
          args.hoy,
          item.avisarDiasAntes,
          item.completado,
        );
        const fotoUrl = item.fotoId ? await ctx.storage.getUrl(item.fotoId) : null;
        return { ...item, vehiculo, dueno, fotoUrl, diasRestantes, estado };
      }),
    );

    return enriquecidos.sort((a, b) => {
      const rankDiff = ORDEN_ESTADO[a.estado] - ORDEN_ESTADO[b.estado];
      if (rankDiff !== 0) return rankDiff;
      if (a.fechaVencimiento !== b.fechaVencimiento) {
        if (a.estado === "cumplido") {
          return a.fechaVencimiento < b.fechaVencimiento ? 1 : -1;
        }
        return a.fechaVencimiento < b.fechaVencimiento ? -1 : 1;
      }
      return b._creationTime - a._creationTime;
    });
  },
});

export const alertasResumen = query({
  args: {
    pin: v.string(),
    hoy: v.string(),
  },
  returns: v.object({
    vencidos: v.number(),
    porVencer: v.number(),
    totalAlertas: v.number(),
    urgentes: v.array(alertaUrgenteValidator),
  }),
  handler: async (ctx, args) => {
    requirePin(args.pin);
    parseFechaUTC(args.hoy);

    const pendientes = await ctx.db
      .query("vencimientos")
      .withIndex("by_completado_and_fechaVencimiento", (q) =>
        q.eq("completado", false),
      )
      .take(500);

    const { vehiculosById } = await cargarVehiculosConDueno(ctx);

    let vencidos = 0;
    let porVencer = 0;
    const urgentes: Array<{
      _id: Doc<"vencimientos">["_id"];
      vehiculoId: Doc<"vencimientos">["vehiculoId"];
      patente: string;
      tipo: Doc<"vencimientos">["tipo"];
      titulo?: string;
      fechaVencimiento: string;
      diasRestantes: number;
      estado: "vencido" | "por_vencer";
    }> = [];

    for (const item of pendientes) {
      const { diasRestantes, estado } = clasificarVencimiento(
        item.fechaVencimiento,
        args.hoy,
        item.avisarDiasAntes,
        false,
      );
      if (estado === "vencido") {
        vencidos += 1;
      } else if (estado === "por_vencer") {
        porVencer += 1;
      } else {
        continue;
      }

      const veh = vehiculosById.get(item.vehiculoId);
      if (!veh) {
        throw new ConvexError("Vehículo no encontrado para el vencimiento");
      }

      urgentes.push({
        _id: item._id,
        vehiculoId: item.vehiculoId,
        patente: veh.patente,
        tipo: item.tipo,
        ...(item.titulo !== undefined ? { titulo: item.titulo } : {}),
        fechaVencimiento: item.fechaVencimiento,
        diasRestantes,
        estado,
      });
    }

    urgentes.sort((a, b) => {
      if (a.fechaVencimiento !== b.fechaVencimiento) {
        return a.fechaVencimiento < b.fechaVencimiento ? -1 : 1;
      }
      return a.patente.localeCompare(b.patente);
    });

    return {
      vencidos,
      porVencer,
      totalAlertas: vencidos + porVencer,
      urgentes: urgentes.slice(0, 5),
    };
  },
});

export const create = mutation({
  args: {
    ...pinArgs,
    vehiculoId: v.id("vehiculos"),
    tipo: tipoVencimiento,
    titulo: v.optional(v.string()),
    fechaVencimiento: v.string(),
    avisarDiasAntes: v.optional(v.number()),
    notas: v.optional(v.string()),
    fotoId: v.optional(v.id("_storage")),
  },
  returns: v.id("vencimientos"),
  handler: async (ctx, args) => {
    requirePin(args.pin);
    await getVehiculoOrThrow(ctx, args.vehiculoId);
    parseFechaUTC(args.fechaVencimiento);

    const avisarDiasAntes = args.avisarDiasAntes ?? DEFAULT_AVISAR_DIAS;
    validarAvisarDiasAntes(avisarDiasAntes);

    const titulo = args.titulo?.trim() || undefined;
    if (args.tipo === "otro" && !titulo) {
      throw new ConvexError("Indica un título para este vencimiento");
    }
    if (args.fotoId !== undefined) {
      await assertFotoExiste(ctx, args.fotoId);
    }

    return await ctx.db.insert("vencimientos", {
      vehiculoId: args.vehiculoId,
      tipo: args.tipo,
      titulo,
      fechaVencimiento: args.fechaVencimiento,
      avisarDiasAntes,
      completado: false,
      notas: args.notas?.trim() || undefined,
      fotoId: args.fotoId,
      registradoPor: actorDe(args.actor),
    });
  },
});

export const update = mutation({
  args: {
    ...pinArgs,
    id: v.id("vencimientos"),
    vehiculoId: v.optional(v.id("vehiculos")),
    tipo: v.optional(tipoVencimiento),
    titulo: v.optional(v.union(v.string(), v.null())),
    fechaVencimiento: v.optional(v.string()),
    avisarDiasAntes: v.optional(v.number()),
    completado: v.optional(v.boolean()),
    notas: v.optional(v.union(v.string(), v.null())),
    fotoId: v.optional(v.union(v.id("_storage"), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { pin, id, ...campos }) => {
    requirePin(pin);
    const actual = await ctx.db.get("vencimientos", id);
    if (!actual) throw new ConvexError("Vencimiento no encontrado");

    const patch: Partial<Omit<Doc<"vencimientos">, "_id" | "_creationTime">> = {};

    if (campos.vehiculoId !== undefined) {
      await getVehiculoOrThrow(ctx, campos.vehiculoId);
      patch.vehiculoId = campos.vehiculoId;
    }
    if (campos.tipo !== undefined) {
      patch.tipo = campos.tipo;
    }
    if (campos.titulo !== undefined) {
      patch.titulo =
        campos.titulo === null ? undefined : campos.titulo.trim() || undefined;
    }

    const tipoFinal = campos.tipo ?? actual.tipo;
    const tituloFinal =
      campos.titulo !== undefined ? patch.titulo : actual.titulo;
    if (tipoFinal === "otro" && !tituloFinal) {
      throw new ConvexError("Indica un título para este vencimiento");
    }

    if (campos.fechaVencimiento !== undefined) {
      parseFechaUTC(campos.fechaVencimiento);
      patch.fechaVencimiento = campos.fechaVencimiento;
    }
    if (campos.avisarDiasAntes !== undefined) {
      validarAvisarDiasAntes(campos.avisarDiasAntes);
      patch.avisarDiasAntes = campos.avisarDiasAntes;
    }
    if (campos.completado !== undefined) {
      patch.completado = campos.completado;
    }
    if (campos.notas !== undefined) {
      patch.notas =
        campos.notas === null ? undefined : campos.notas.trim() || undefined;
    }

    let fotoAntigua: Id<"_storage"> | undefined;
    if (campos.fotoId !== undefined) {
      const nuevaFoto = campos.fotoId ?? undefined;
      if (nuevaFoto !== undefined && nuevaFoto !== actual.fotoId) {
        await assertFotoExiste(ctx, nuevaFoto);
      }
      if (actual.fotoId && actual.fotoId !== nuevaFoto) {
        fotoAntigua = actual.fotoId;
      }
      patch.fotoId = nuevaFoto;
    }

    await ctx.db.patch("vencimientos", id, patch);
    if (fotoAntigua) await borrarFotoSiHuerfana(ctx, fotoAntigua);
    return null;
  },
});

export const renovar = mutation({
  args: {
    ...pinArgs,
    id: v.id("vencimientos"),
    nuevaFechaVencimiento: v.string(),
    notas: v.optional(v.string()),
  },
  returns: v.id("vencimientos"),
  handler: async (ctx, { pin, actor, id, nuevaFechaVencimiento, notas }) => {
    requirePin(pin);
    const prev = await ctx.db.get("vencimientos", id);
    if (!prev) throw new ConvexError("Vencimiento no encontrado");
    await getVehiculoOrThrow(ctx, prev.vehiculoId);
    parseFechaUTC(nuevaFechaVencimiento);

    await ctx.db.patch("vencimientos", id, { completado: true });

    // El nuevo periodo es un documento nuevo: parte sin foto (la anterior queda en el registro cumplido)
    return await ctx.db.insert("vencimientos", {
      vehiculoId: prev.vehiculoId,
      tipo: prev.tipo,
      titulo: prev.titulo,
      fechaVencimiento: nuevaFechaVencimiento,
      avisarDiasAntes: prev.avisarDiasAntes,
      completado: false,
      notas: notas?.trim() || prev.notas,
      registradoPor: actorDe(actor),
    });
  },
});

export const remove = mutation({
  args: { ...pinArgs, id: v.id("vencimientos") },
  returns: v.null(),
  handler: async (ctx, { pin, id }) => {
    requirePin(pin);
    const actual = await ctx.db.get("vencimientos", id);
    if (!actual) throw new ConvexError("Vencimiento no encontrado");
    await ctx.db.delete("vencimientos", id);
    // Solo se borra la foto si ya no la usa ningún otro registro
    if (actual.fotoId) await borrarFotoSiHuerfana(ctx, actual.fotoId);
    return null;
  },
});

export const generateUploadUrl = mutation({
  args: { ...pinArgs },
  returns: v.string(),
  handler: async (ctx, args) => {
    requirePin(args.pin);
    return await ctx.storage.generateUploadUrl();
  },
});

/** Borra una foto subida que no llegó a asociarse a un vencimiento. */
export const descartarFoto = mutation({
  args: { ...pinArgs, fotoId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { pin, fotoId }) => {
    requirePin(pin);
    const enUso = await ctx.db
      .query("vencimientos")
      .withIndex("by_fotoId", (q) => q.eq("fotoId", fotoId))
      .first();
    if (enUso) throw new ConvexError("La foto está asociada a un vencimiento");
    await borrarFotoSiHuerfana(ctx, fotoId);
    return null;
  },
});
