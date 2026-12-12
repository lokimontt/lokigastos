import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { tipoMantencion } from "./schema";
import {
  actorDe,
  borrarFotoSiHuerfana,
  cargarVehiculosConDueno,
  getVehiculoOrThrow,
  hoyChile,
  mesDe,
  parseFechaUTC,
  pinArgs,
  requirePin,
} from "./lib";
import { conciliarPersona, normalizarPagador, pagadorDe } from "./pagos";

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
  gastoId: v.optional(v.id("gastos")),
  registradoPor: v.optional(v.string()),
  vehiculo: vehiculoDocValidator,
  dueno: duenoDocValidator,
  fotoUrl: v.union(v.string(), v.null()),
  // Persona que pagó el trabajo (gasto ligado que se le debe); null = empresa/dueño
  pagador: v.union(v.null(), v.object({ persona: v.string(), pagado: v.boolean() })),
});

/**
 * Quién pagó el trabajo (solo con costo > 0): nombre de una persona ⇒ se crea un
 * gasto ligado que se le debe; null o sin valor ⇒ la empresa/dueño (sin gasto).
 */
const pagadorArg = v.optional(v.union(v.string(), v.null()));

/** Categoría del gasto ligado (igual que los trabajos de Taller que llegan por Telegram). */
function categoriaGastoTaller(tipo: Doc<"mantenciones">["tipo"]): "cambio_aceite" | "mantencion" {
  return tipo === "cambio_aceite" ? "cambio_aceite" : "mantencion";
}

function validarEnteroNoNegativo(valor: number, campo: string) {
  if (!Number.isInteger(valor) || valor < 0) {
    throw new ConvexError(`El campo ${campo} debe ser un entero mayor o igual a 0`);
  }
}

function validarKilometrajeMantencion(
  tipo: Doc<"mantenciones">["tipo"],
  kilometraje: number | undefined,
  proximoKm: number | undefined,
) {
  if (tipo === "cambio_aceite") {
    if (kilometraje === undefined) {
      throw new ConvexError(
        "Para cambio de aceite debes indicar el kilometraje actual",
      );
    }
    if (proximoKm === undefined) {
      throw new ConvexError(
        "Para cambio de aceite debes indicar en qué kilometraje toca el próximo cambio",
      );
    }
    if (proximoKm <= kilometraje) {
      throw new ConvexError(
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
    throw new ConvexError(
      "El próximo kilometraje debe ser mayor al kilometraje actual",
    );
  }
}

async function assertFotoExiste(
  ctx: QueryCtx | MutationCtx,
  fotoId: Id<"_storage">,
) {
  const meta = await ctx.db.system.get("_storage", fotoId);
  if (!meta) throw new ConvexError("La foto no existe en storage");
}

export const list = query({
  args: {
    pin: v.string(),
    vehiculoId: v.optional(v.id("vehiculos")),
    tipo: v.optional(tipoMantencion),
  },
  returns: v.array(mantencionEnriquecidaValidator),
  handler: async (ctx, args) => {
    requirePin(args.pin);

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
          throw new ConvexError("Vehículo o dueño no encontrado para la mantención");
        }
        const { dueno, ...vehiculo } = veh;
        if (!dueno) {
          throw new ConvexError("Vehículo o dueño no encontrado para la mantención");
        }
        const fotoUrl = m.fotoId ? await ctx.storage.getUrl(m.fotoId) : null;
        const gasto = m.gastoId ? await ctx.db.get("gastos", m.gastoId) : null;
        const persona = gasto ? pagadorDe(gasto) : null;
        const pagador = gasto && persona !== null ? { persona, pagado: gasto.pagado } : null;
        return { ...m, vehiculo, dueno, fotoUrl, pagador };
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
    ...pinArgs,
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
    pagador: pagadorArg,
  },
  returns: v.id("mantenciones"),
  handler: async (ctx, args) => {
    requirePin(args.pin);
    await getVehiculoOrThrow(ctx, args.vehiculoId);
    parseFechaUTC(args.fecha);

    const descripcion = args.descripcion.trim();
    if (!descripcion) {
      throw new ConvexError("La descripción es obligatoria");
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
    const pagador = args.pagador == null ? null : normalizarPagador(args.pagador);
    const registradoPor = actorDe(args.actor);

    // Lo pagó una persona: queda como gasto que se le debe (misma boleta)
    let gastoId: Id<"gastos"> | undefined;
    if (pagador !== null && args.costo !== undefined && args.costo > 0) {
      gastoId = await ctx.db.insert("gastos", {
        vehiculoId: args.vehiculoId,
        categoria: categoriaGastoTaller(args.tipo),
        monto: args.costo,
        fecha: args.fecha,
        mes: mesDe(args.fecha),
        descripcion,
        fotoId: args.fotoId,
        senderNombre: pagador,
        pagado: false,
        registradoPor,
      });
    }

    const id = await ctx.db.insert("mantenciones", {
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
      gastoId,
      registradoPor,
    });
    if (gastoId !== undefined && pagador !== null) {
      await conciliarPersona(ctx, pagador, hoyChile());
    }
    return id;
  },
});

export const update = mutation({
  args: {
    ...pinArgs,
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
    pagador: pagadorArg,
  },
  returns: v.null(),
  handler: async (ctx, { pin, actor, id, pagador, ...campos }) => {
    requirePin(pin);
    const mantencion = await ctx.db.get("mantenciones", id);
    if (!mantencion) throw new ConvexError("Mantención no encontrada");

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
        throw new ConvexError("La descripción es obligatoria");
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

    const fotosAntiguas: Id<"_storage">[] = [];
    if (campos.fotoId !== undefined) {
      const nuevaFoto = campos.fotoId ?? undefined;
      if (nuevaFoto !== undefined && nuevaFoto !== mantencion.fotoId) {
        await assertFotoExiste(ctx, nuevaFoto);
      }
      if (mantencion.fotoId && mantencion.fotoId !== nuevaFoto) {
        fotosAntiguas.push(mantencion.fotoId);
      }
      patch.fotoId = nuevaFoto;
    }

    // ---- Gasto ligado (lo pagó una persona): mantenerlo coherente mientras no esté pagado
    // patch trae undefined explícito en lo que se quitó (costo, foto…)
    const final = { ...mantencion, ...patch };
    const conCosto = final.costo !== undefined && final.costo > 0;
    const pedido = pagador === undefined ? undefined : normalizarPagador(pagador);
    const gasto = mantencion.gastoId ? await ctx.db.get("gastos", mantencion.gastoId) : null;
    const personas = new Set<string>();
    let gastoId = gasto?._id;

    if (gasto) {
      const actual = pagadorDe(gasto);
      const cambiaPagador = pedido !== undefined && pedido !== actual;
      if (gasto.pagado) {
        // Ya liquidado: no se toca (la edición de Taller sigue), salvo que se quiera cambiar quién pagó
        if (cambiaPagador) {
          throw new ConvexError(
            `El gasto de este trabajo ya se le pagó a ${actual ?? "la empresa"}: no se puede cambiar quién pagó. ` +
              "Si hay que corregirlo, deshaz ese pago en Inicio → Historial de pagos",
          );
        }
      } else if (pedido === null || !conCosto) {
        // Ahora lo paga la empresa o ya no tiene costo: el gasto abierto sobra
        await ctx.db.delete("gastos", gasto._id);
        if (gasto.fotoId) fotosAntiguas.push(gasto.fotoId);
        if (actual !== null) personas.add(actual);
        gastoId = undefined;
      } else {
        const g: Partial<Omit<Doc<"gastos">, "_id" | "_creationTime">> = {};
        if (cambiaPagador && pedido) {
          g.senderNombre = pedido;
          g.pagadoPorEmpresa = undefined;
        }
        // Solo lo que cambió en Taller (así no se pisa, p. ej., la descripción que vino de Telegram)
        if (final.costo !== mantencion.costo) g.monto = final.costo;
        if (final.vehiculoId !== mantencion.vehiculoId) {
          g.vehiculoId = final.vehiculoId;
          g.arriendoId = undefined;
        }
        if (final.fecha !== mantencion.fecha) {
          g.fecha = final.fecha;
          g.mes = mesDe(final.fecha);
        }
        if (final.descripcion !== mantencion.descripcion) g.descripcion = final.descripcion;
        if (final.tipo !== mantencion.tipo) g.categoria = categoriaGastoTaller(final.tipo);
        // La boleta compartida sigue a la de la mantención
        if (final.fotoId !== mantencion.fotoId && gasto.fotoId === mantencion.fotoId) {
          g.fotoId = final.fotoId;
        }
        await ctx.db.patch("gastos", gasto._id, g);
        if (actual !== null) personas.add(actual);
        if (pedido) personas.add(pedido);
      }
    } else if (pedido && conCosto) {
      // Antes lo pagaba la empresa (o no tenía costo): ahora se le debe a la persona
      gastoId = await ctx.db.insert("gastos", {
        vehiculoId: final.vehiculoId,
        categoria: categoriaGastoTaller(final.tipo),
        monto: final.costo ?? 0,
        fecha: final.fecha,
        mes: mesDe(final.fecha),
        descripcion: final.descripcion,
        fotoId: final.fotoId,
        senderNombre: pedido,
        pagado: false,
        registradoPor: actorDe(actor),
      });
      personas.add(pedido);
    }
    if (gastoId !== mantencion.gastoId) patch.gastoId = gastoId;

    await ctx.db.patch("mantenciones", id, patch);
    for (const fotoId of new Set(fotosAntiguas)) await borrarFotoSiHuerfana(ctx, fotoId);
    for (const persona of personas) await conciliarPersona(ctx, persona, hoyChile());
    return null;
  },
});

export const remove = mutation({
  args: { ...pinArgs, id: v.id("mantenciones") },
  returns: v.null(),
  handler: async (ctx, { pin, id }) => {
    requirePin(pin);
    const mantencion = await ctx.db.get("mantenciones", id);
    if (!mantencion) throw new ConvexError("Mantención no encontrada");
    await ctx.db.delete("mantenciones", id);
    const fotos = mantencion.fotoId ? [mantencion.fotoId] : [];
    // El gasto ligado se borra solo si aún no se pagó; si ya se pagó queda en Gastos
    const gasto = mantencion.gastoId ? await ctx.db.get("gastos", mantencion.gastoId) : null;
    const persona = gasto && !gasto.pagado ? pagadorDe(gasto) : null;
    if (gasto && !gasto.pagado) {
      await ctx.db.delete("gastos", gasto._id);
      if (gasto.fotoId) fotos.push(gasto.fotoId);
    }
    // Solo se borra la boleta si ya no la usa ningún gasto ni mantención
    for (const fotoId of new Set(fotos)) await borrarFotoSiHuerfana(ctx, fotoId);
    if (persona !== null) await conciliarPersona(ctx, persona, hoyChile());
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

/** Borra una foto subida que no llegó a asociarse a una mantención. */
export const descartarFoto = mutation({
  args: { ...pinArgs, fotoId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { pin, fotoId }) => {
    requirePin(pin);
    const enUso = await ctx.db
      .query("mantenciones")
      .withIndex("by_fotoId", (q) => q.eq("fotoId", fotoId))
      .first();
    if (enUso) throw new ConvexError("La foto está asociada a una mantención");
    await borrarFotoSiHuerfana(ctx, fotoId);
    return null;
  },
});
