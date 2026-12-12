import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { categoriaGasto } from "./schema";
import { cargarVehiculosConDueno, getVehiculoOrThrow, hoyChile, mesDe, requirePin } from "./lib";
import { conciliarPersona, MSG_DESHACER_PRIMERO, pagoQueCerro, personaDe } from "./pagos";

const MSG_EFECTIVO_APLICADO =
  "Este efectivo ya pagó registros: deshaz ese pago en Inicio → Historial de pagos primero";

export const list = query({
  args: {
    pin: v.string(),
    mes: v.optional(v.string()),
    vehiculoId: v.optional(v.id("vehiculos")),
    arriendoId: v.optional(v.id("arriendos")),
    categoria: v.optional(categoriaGasto),
  },
  handler: async (ctx, args) => {
    requirePin(args.pin, "gastos");
    let gastos: Doc<"gastos">[];
    if (args.arriendoId !== undefined) {
      const arriendoId = args.arriendoId;
      gastos = await ctx.db
        .query("gastos")
        .withIndex("by_arriendo", (q) => q.eq("arriendoId", arriendoId))
        .collect();
    } else if (args.vehiculoId !== undefined) {
      const vehiculoId = args.vehiculoId;
      gastos = await ctx.db
        .query("gastos")
        .withIndex("by_vehiculo", (q) => q.eq("vehiculoId", vehiculoId))
        .collect();
    } else if (args.mes !== undefined) {
      const mes = args.mes;
      gastos = await ctx.db
        .query("gastos")
        .withIndex("by_mes", (q) => q.eq("mes", mes))
        .collect();
    } else {
      gastos = await ctx.db.query("gastos").withIndex("by_fecha").collect();
    }

    // Filtros restantes en memoria
    gastos = gastos.filter(
      (g) =>
        (args.mes === undefined || g.mes === args.mes) &&
        (args.vehiculoId === undefined || g.vehiculoId === args.vehiculoId) &&
        (args.categoria === undefined || g.categoria === args.categoria),
    );

    const { vehiculosById } = await cargarVehiculosConDueno(ctx);

    const enriquecidos = await Promise.all(
      gastos.map(async (g) => {
        const veh = vehiculosById.get(g.vehiculoId);
        if (!veh || !veh.dueno) {
          throw new Error("Vehículo o dueño no encontrado para el gasto");
        }
        const { dueno, ...vehiculo } = veh;
        const fotoUrl = g.fotoId ? await ctx.storage.getUrl(g.fotoId) : null;
        return { ...g, vehiculo, dueno, fotoUrl };
      }),
    );

    return enriquecidos.sort((a, b) => {
      if (a.fecha !== b.fecha) return a.fecha < b.fecha ? 1 : -1;
      return b._creationTime - a._creationTime;
    });
  },
});

async function validarArriendo(
  ctx: Parameters<typeof getVehiculoOrThrow>[0],
  arriendoId: Id<"arriendos">,
  vehiculoId: Id<"vehiculos">,
) {
  const arriendo = await ctx.db.get("arriendos", arriendoId);
  if (!arriendo) throw new Error("Arriendo no encontrado");
  if (arriendo.vehiculoId !== vehiculoId) {
    throw new Error("El arriendo no corresponde al vehículo indicado");
  }
}

async function assertFotoExiste(
  ctx: Parameters<typeof getVehiculoOrThrow>[0],
  fotoId: Id<"_storage">,
) {
  const meta = await ctx.db.system.get("_storage", fotoId);
  if (!meta) throw new Error("La foto no existe en storage");
}

async function borrarFotoSiExiste(ctx: MutationCtx, fotoId: Id<"_storage">) {
  // Telegram guarda la misma boleta en Taller y en Gastos: no borrarla si el otro registro la usa.
  const enUso = await ctx.db
    .query("mantenciones")
    .withIndex("by_fotoId", (q) => q.eq("fotoId", fotoId))
    .first();
  if (enUso) return;
  const meta = await ctx.db.system.get("_storage", fotoId);
  if (meta) await ctx.storage.delete(fotoId);
}

function validarMonto(monto: number) {
  if (!Number.isInteger(monto) || monto < 0) {
    throw new Error("El monto debe ser un entero en CLP mayor o igual a 0");
  }
}

// Cambio de aceite y mantención se registran en Taller (tabla mantenciones),
// con kilometraje obligatorio. En gastos solo quedan los registros históricos.
const CATEGORIAS_TALLER = new Set<Doc<"gastos">["categoria"]>(["cambio_aceite", "mantencion"]);
function rechazarCategoriaTaller(categoria: Doc<"gastos">["categoria"]) {
  if (CATEGORIAS_TALLER.has(categoria)) {
    throw new Error("Los cambios de aceite y mantenciones se registran en Taller, con el kilometraje");
  }
}

export const create = mutation({
  args: {
    pin: v.string(),
    vehiculoId: v.id("vehiculos"),
    arriendoId: v.optional(v.id("arriendos")),
    categoria: categoriaGasto,
    monto: v.number(),
    fecha: v.string(),
    descripcion: v.optional(v.string()),
    fotoId: v.optional(v.id("_storage")),
  },
  returns: v.id("gastos"),
  handler: async (ctx, args) => {
    requirePin(args.pin, "gastos");
    await getVehiculoOrThrow(ctx, args.vehiculoId);
    if (args.arriendoId !== undefined) {
      await validarArriendo(ctx, args.arriendoId, args.vehiculoId);
    }
    rechazarCategoriaTaller(args.categoria);
    validarMonto(args.monto);
    if (args.fotoId !== undefined) await assertFotoExiste(ctx, args.fotoId);
    const id = await ctx.db.insert("gastos", {
      vehiculoId: args.vehiculoId,
      arriendoId: args.arriendoId,
      categoria: args.categoria,
      monto: args.monto,
      fecha: args.fecha,
      mes: mesDe(args.fecha),
      descripcion: args.descripcion?.trim() || undefined,
      fotoId: args.fotoId,
      pagado: false,
    });
    // Registros de la web son de Viviana (sin senderNombre)
    await conciliarPersona(ctx, personaDe({}), hoyChile());
    return id;
  },
});

export const update = mutation({
  args: {
    pin: v.string(),
    id: v.id("gastos"),
    vehiculoId: v.optional(v.id("vehiculos")),
    // null = desligar del arriendo
    arriendoId: v.optional(v.union(v.id("arriendos"), v.null())),
    categoria: v.optional(categoriaGasto),
    monto: v.optional(v.number()),
    fecha: v.optional(v.string()),
    descripcion: v.optional(v.string()),
    // null = quitar la foto (se borra del storage)
    fotoId: v.optional(v.union(v.id("_storage"), v.null())),
    pagado: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, { pin, id, ...campos }) => {
    requirePin(pin, "gastos");
    const gasto = await ctx.db.get("gastos", id);
    if (!gasto) throw new Error("Gasto no encontrado");

    const patch: Partial<Omit<Doc<"gastos">, "_id" | "_creationTime">> = {};
    const vehiculoId = campos.vehiculoId ?? gasto.vehiculoId;

    // Efectivo ya usado para pagar: no se puede desarmar desde aquí
    const aplicado = gasto.categoria === "efectivo" ? (gasto.aplicado ?? 0) : 0;
    if (aplicado > 0) {
      if (
        (campos.categoria !== undefined && campos.categoria !== "efectivo") ||
        (campos.monto !== undefined && campos.monto < aplicado) ||
        (campos.pagado !== undefined && campos.pagado !== gasto.pagado)
      ) {
        throw new Error(MSG_EFECTIVO_APLICADO);
      }
    }
    const cambiaEfectivo =
      campos.categoria !== undefined &&
      (campos.categoria === "efectivo") !== (gasto.categoria === "efectivo");
    if (cambiaEfectivo && gasto.pagado) {
      throw new Error("El registro está pagado: desmárcalo antes de cambiarlo a o desde efectivo");
    }
    if (
      gasto.categoria !== "efectivo" &&
      gasto.pagado &&
      campos.pagado === false &&
      (await pagoQueCerro(ctx, { tabla: "gastos", doc: gasto }))
    ) {
      throw new Error(MSG_DESHACER_PRIMERO);
    }

    if (campos.vehiculoId !== undefined) {
      await getVehiculoOrThrow(ctx, campos.vehiculoId);
      patch.vehiculoId = campos.vehiculoId;
    }
    if (campos.arriendoId !== undefined) {
      if (campos.arriendoId === null) {
        patch.arriendoId = undefined;
      } else {
        await validarArriendo(ctx, campos.arriendoId, vehiculoId);
        patch.arriendoId = campos.arriendoId;
      }
    } else if (campos.vehiculoId !== undefined && gasto.arriendoId) {
      // Cambió el vehículo: el arriendo anterior debe seguir siendo coherente
      await validarArriendo(ctx, gasto.arriendoId, vehiculoId);
    }
    if (campos.categoria !== undefined) {
      if (campos.categoria !== gasto.categoria) rechazarCategoriaTaller(campos.categoria);
      patch.categoria = campos.categoria;
    }
    if (campos.monto !== undefined) {
      validarMonto(campos.monto);
      patch.monto = campos.monto;
      // Efectivo usado en parte: queda abierto si ahora tiene saldo sin usar
      if (aplicado > 0) patch.pagado = campos.monto <= aplicado;
    }
    if (campos.fecha !== undefined) {
      patch.fecha = campos.fecha;
      patch.mes = mesDe(campos.fecha);
    }
    if (campos.descripcion !== undefined) {
      patch.descripcion = campos.descripcion.trim() || undefined;
    }
    if (campos.fotoId !== undefined) {
      const nuevaFoto = campos.fotoId ?? undefined;
      if (nuevaFoto !== undefined && nuevaFoto !== gasto.fotoId) {
        await assertFotoExiste(ctx, nuevaFoto);
      }
      if (gasto.fotoId && gasto.fotoId !== nuevaFoto) {
        await borrarFotoSiExiste(ctx, gasto.fotoId);
      }
      patch.fotoId = nuevaFoto;
    }
    if (campos.pagado !== undefined && aplicado === 0) patch.pagado = campos.pagado;

    await ctx.db.patch("gastos", id, patch);
    await conciliarPersona(ctx, personaDe(gasto), hoyChile());
    return null;
  },
});

export const remove = mutation({
  args: { pin: v.string(), id: v.id("gastos") },
  returns: v.null(),
  handler: async (ctx, { pin, id }) => {
    requirePin(pin, "gastos");
    const gasto = await ctx.db.get("gastos", id);
    if (!gasto) throw new Error("Gasto no encontrado");
    if (gasto.categoria === "efectivo" && (gasto.aplicado ?? 0) > 0) {
      throw new Error(MSG_EFECTIVO_APLICADO);
    }
    if (gasto.fotoId) await borrarFotoSiExiste(ctx, gasto.fotoId);
    await ctx.db.delete("gastos", id);
    await conciliarPersona(ctx, personaDe(gasto), hoyChile());
    return null;
  },
});

/** Borra una foto subida que no llegó a asociarse a un gasto (p.ej. si create falló). */
export const descartarFoto = mutation({
  args: { pin: v.string(), fotoId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { pin, fotoId }) => {
    requirePin(pin, "gastos");
    const enUso = await ctx.db
      .query("gastos")
      .withIndex("by_fotoId", (q) => q.eq("fotoId", fotoId))
      .first();
    if (enUso) throw new Error("La foto está asociada a un gasto");
    await borrarFotoSiExiste(ctx, fotoId);
    return null;
  },
});

export const generateUploadUrl = mutation({
  args: { pin: v.string() },
  returns: v.string(),
  handler: async (ctx, args) => {
    requirePin(args.pin, "gastos");
    return await ctx.storage.generateUploadUrl();
  },
});
