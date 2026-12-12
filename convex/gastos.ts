import { mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { categoriaGasto } from "./schema";
import {
  actorDe,
  borrarFotoSiHuerfana,
  cargarVehiculosConDueno,
  getVehiculoOrThrow,
  hoyChile,
  mesDe,
  pinArgs,
  requirePin,
  validarArriendo,
} from "./lib";
import {
  cargarCierres,
  cerradoPor,
  conciliarPersona,
  desmarcarCargo,
  liberarEfectivo,
  normalizarPagador,
  pagadorDe,
  pagoQueCerro,
  personaDe,
  quitarCargoEliminado,
} from "./pagos";

const MSG_EFECTIVO_AUTOMATICO =
  "El efectivo se descuenta solo de lo que se le debe: no se marca como pagado a mano";

export const list = query({
  args: {
    pin: v.string(),
    mes: v.optional(v.string()),
    vehiculoId: v.optional(v.id("vehiculos")),
    arriendoId: v.optional(v.id("arriendos")),
    categoria: v.optional(categoriaGasto),
  },
  handler: async (ctx, args) => {
    requirePin(args.pin);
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

    const [{ vehiculosById }, cierres] = await Promise.all([cargarVehiculosConDueno(ctx), cargarCierres(ctx)]);

    const enriquecidos = await Promise.all(
      gastos.map(async (g) => {
        const veh = vehiculosById.get(g.vehiculoId);
        if (!veh || !veh.dueno) {
          throw new ConvexError("Vehículo o dueño no encontrado para el gasto");
        }
        const { dueno, ...vehiculo } = veh;
        const fotoUrl = g.fotoId ? await ctx.storage.getUrl(g.fotoId) : null;
        // Cómo se pagó (la app esconde "Desmarcar" si lo pagó un efectivo automático)
        const cerrado = g.categoria === "efectivo" || g.pagadoPorEmpresa ? null : cerradoPor(cierres, g);
        return { ...g, vehiculo, dueno, fotoUrl, cerradoPor: cerrado };
      }),
    );

    return enriquecidos.sort((a, b) => {
      if (a.fecha !== b.fecha) return a.fecha < b.fecha ? 1 : -1;
      return b._creationTime - a._creationTime;
    });
  },
});

async function assertFotoExiste(
  ctx: Parameters<typeof getVehiculoOrThrow>[0],
  fotoId: Id<"_storage">,
) {
  const meta = await ctx.db.system.get("_storage", fotoId);
  if (!meta) throw new ConvexError("La foto no existe en storage");
}

function validarMonto(monto: number) {
  if (!Number.isInteger(monto) || monto < 0) {
    throw new ConvexError("El monto debe ser un entero en CLP mayor o igual a 0");
  }
}

// Cambio de aceite y mantención se registran en Taller (tabla mantenciones),
// con kilometraje obligatorio. En gastos solo quedan los registros históricos.
const CATEGORIAS_TALLER = new Set<Doc<"gastos">["categoria"]>(["cambio_aceite", "mantencion"]);
function rechazarCategoriaTaller(categoria: Doc<"gastos">["categoria"]) {
  if (CATEGORIAS_TALLER.has(categoria)) {
    throw new ConvexError("Los cambios de aceite y mantenciones se registran en Taller, con el kilometraje");
  }
}

/**
 * Quién pagó (pagador): nombre de una persona ⇒ se le debe (senderNombre);
 * null ⇒ la empresa/dueño, nace pagado y no genera deuda ni entra a la conciliación.
 */
const pagadorArg = v.optional(v.union(v.string(), v.null()));

const MSG_EFECTIVO_EMPRESA = "El efectivo siempre lo recibe una persona, no la empresa";

/**
 * Cambiar quién pagó solo se puede mientras no esté liquidado: cargo abierto o
 * pagado por la empresa. El efectivo ya usado se libera antes (update).
 */
async function validarCambioPagador(ctx: MutationCtx, gasto: Doc<"gastos">) {
  if (gasto.categoria === "efectivo") {
    if (gasto.pagado) {
      throw new ConvexError("Este efectivo ya se usó: no se puede cambiar quién lo recibió");
    }
    return;
  }
  if (gasto.pagadoPorEmpresa || !gasto.pagado) return;
  if (await pagoQueCerro(ctx, { tabla: "gastos", doc: gasto })) {
    throw new ConvexError(
      "Este gasto ya se pagó desde el historial de pagos: deshaz ese pago en Inicio → Historial de pagos antes de cambiar quién lo pagó",
    );
  }
  throw new ConvexError("Este gasto está marcado como pagado: desmárcalo antes de cambiar quién lo pagó");
}

export type NuevoGasto = {
  vehiculoId: Id<"vehiculos">;
  arriendoId?: Id<"arriendos">;
  categoria: Doc<"gastos">["categoria"];
  monto: number;
  fecha: string;
  descripcion?: string;
  fotoId?: Id<"_storage">;
  /** Sin valor = se le debe a Viviana; null = la empresa/dueño. */
  pagador?: string | null;
  actor?: string;
};

/**
 * Valida e inserta un gasto (lo usan gastos.create y arriendos.create para el
 * efectivo del cliente). No concilia: devuelve la persona a conciliar
 * (null = lo pagó la empresa, no se le debe a nadie).
 */
export async function insertarGasto(
  ctx: MutationCtx,
  g: NuevoGasto,
): Promise<{ id: Id<"gastos">; persona: string | null }> {
  await getVehiculoOrThrow(ctx, g.vehiculoId);
  if (g.arriendoId !== undefined) {
    await validarArriendo(ctx, g.arriendoId, g.vehiculoId);
  }
  rechazarCategoriaTaller(g.categoria);
  validarMonto(g.monto);
  const pagador = g.pagador === undefined ? undefined : normalizarPagador(g.pagador);
  if (pagador === null && g.categoria === "efectivo") throw new ConvexError(MSG_EFECTIVO_EMPRESA);
  if (g.fotoId !== undefined) await assertFotoExiste(ctx, g.fotoId);
  const id = await ctx.db.insert("gastos", {
    vehiculoId: g.vehiculoId,
    arriendoId: g.arriendoId,
    categoria: g.categoria,
    monto: g.monto,
    fecha: g.fecha,
    mes: mesDe(g.fecha),
    descripcion: g.descripcion?.trim() || undefined,
    fotoId: g.fotoId,
    senderNombre: pagador ?? undefined,
    pagadoPorEmpresa: pagador === null ? true : undefined,
    pagado: pagador === null,
    registradoPor: actorDe(g.actor),
  });
  return { id, persona: pagador === null ? null : personaDe({ senderNombre: pagador }) };
}

export const create = mutation({
  args: {
    ...pinArgs,
    vehiculoId: v.id("vehiculos"),
    arriendoId: v.optional(v.id("arriendos")),
    categoria: categoriaGasto,
    monto: v.number(),
    fecha: v.string(),
    descripcion: v.optional(v.string()),
    fotoId: v.optional(v.id("_storage")),
    // Sin valor = comportamiento anterior (se le debe a Viviana)
    pagador: pagadorArg,
  },
  returns: v.id("gastos"),
  handler: async (ctx, { pin, ...gasto }) => {
    requirePin(pin);
    const { id, persona } = await insertarGasto(ctx, gasto);
    // Lo pagado por la empresa no se le debe a nadie
    if (persona !== null) await conciliarPersona(ctx, persona, hoyChile());
    return id;
  },
});

export const update = mutation({
  args: {
    ...pinArgs,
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
    pagador: pagadorArg,
  },
  returns: v.null(),
  handler: async (ctx, { pin, id, pagador, ...campos }) => {
    requirePin(pin);
    const original = await ctx.db.get("gastos", id);
    if (!original) throw new ConvexError("Gasto no encontrado");
    let gasto = original;

    const patch: Partial<Omit<Doc<"gastos">, "_id" | "_creationTime">> = {};
    const vehiculoId = campos.vehiculoId ?? gasto.vehiculoId;
    const categoriaFinal = campos.categoria ?? gasto.categoria;

    const pagadorActual = pagadorDe(gasto);
    const pagadorFinal = pagador === undefined ? pagadorActual : normalizarPagador(pagador);
    const cambiaPagador = pagadorFinal !== pagadorActual;
    if (pagadorFinal === null && categoriaFinal === "efectivo") throw new ConvexError(MSG_EFECTIVO_EMPRESA);
    if (campos.monto !== undefined) validarMonto(campos.monto);

    // Efectivo ya usado: si deja de ser efectivo de esa persona o queda por debajo de
    // lo usado, se saca de los pagos que lo usaron; la conciliación del final vuelve
    // a aplicar lo que alcance.
    const aplicadoAntes = gasto.categoria === "efectivo" ? (gasto.aplicado ?? 0) : 0;
    if (aplicadoAntes > 0) {
      if (campos.pagado !== undefined && campos.pagado !== gasto.pagado) {
        throw new ConvexError(MSG_EFECTIVO_AUTOMATICO);
      }
      const hasta =
        categoriaFinal !== "efectivo" || cambiaPagador
          ? 0
          : campos.monto !== undefined && campos.monto < aplicadoAntes
            ? campos.monto
            : undefined;
      if (hasta !== undefined) {
        await liberarEfectivo(ctx, gasto, hasta);
        gasto = (await ctx.db.get("gastos", id)) ?? gasto;
      }
    }

    if (cambiaPagador) await validarCambioPagador(ctx, gasto);
    if (pagadorFinal === null && campos.pagado === false) {
      throw new ConvexError("Lo pagó la empresa: no queda pendiente con nadie. Si lo pagó una persona, cambia quién lo pagó");
    }

    const aplicado = gasto.categoria === "efectivo" ? (gasto.aplicado ?? 0) : 0;
    const cambiaEfectivo =
      campos.categoria !== undefined &&
      (campos.categoria === "efectivo") !== (gasto.categoria === "efectivo");
    if (cambiaEfectivo && gasto.pagado) {
      throw new ConvexError("El registro está pagado: desmárcalo antes de cambiarlo a o desde efectivo");
    }
    // Desmarcar: si lo cerró una transferencia, sale de esa fila; si lo cerró un
    // pago automático con efectivo, se rechaza con un mensaje claro.
    if (gasto.categoria !== "efectivo" && gasto.pagado && campos.pagado === false) {
      const p = await pagoQueCerro(ctx, { tabla: "gastos", doc: gasto });
      if (p) await desmarcarCargo(ctx, p, { tabla: "gastos", id }, gasto.monto);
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
    let fotoAnterior: Id<"_storage"> | undefined;
    if (campos.fotoId !== undefined) {
      const nuevaFoto = campos.fotoId ?? undefined;
      if (nuevaFoto !== undefined && nuevaFoto !== gasto.fotoId) {
        await assertFotoExiste(ctx, nuevaFoto);
      }
      if (gasto.fotoId && gasto.fotoId !== nuevaFoto) fotoAnterior = gasto.fotoId;
      patch.fotoId = nuevaFoto;
    }
    if (campos.pagado !== undefined && aplicado === 0) patch.pagado = campos.pagado;
    if (cambiaPagador) {
      if (pagadorFinal === null) {
        patch.pagadoPorEmpresa = true;
        patch.senderNombre = undefined;
        patch.pagado = true;
      } else {
        patch.pagadoPorEmpresa = undefined;
        patch.senderNombre = pagadorFinal;
        // Lo que pagó la empresa pasa a ser una deuda abierta con la persona
        if (gasto.pagadoPorEmpresa) patch.pagado = campos.pagado ?? false;
      }
    }

    await ctx.db.patch("gastos", id, patch);
    if (fotoAnterior) await borrarFotoSiHuerfana(ctx, fotoAnterior);
    for (const persona of new Set([pagadorActual, pagadorFinal])) {
      if (persona !== null) await conciliarPersona(ctx, persona, hoyChile());
    }
    return null;
  },
});

export const remove = mutation({
  args: { ...pinArgs, id: v.id("gastos") },
  returns: v.null(),
  handler: async (ctx, { pin, id }) => {
    requirePin(pin);
    const gasto = await ctx.db.get("gastos", id);
    if (!gasto) throw new ConvexError("Gasto no encontrado");
    // Eliminar siempre se puede: primero se saca de los pagos del historial que lo usaron
    if (gasto.categoria === "efectivo") {
      if ((gasto.aplicado ?? 0) > 0) await liberarEfectivo(ctx, gasto, 0);
    } else if (gasto.pagado && !gasto.pagadoPorEmpresa) {
      const p = await pagoQueCerro(ctx, { tabla: "gastos", doc: gasto });
      if (p) await quitarCargoEliminado(ctx, p, { tabla: "gastos", id }, gasto.monto);
    }
    // Un trabajo de Taller pagado por una persona queda sin gasto ligado
    const ligadas = await ctx.db
      .query("mantenciones")
      .withIndex("by_gastoId", (q) => q.eq("gastoId", id))
      .take(20);
    for (const m of ligadas) await ctx.db.patch("mantenciones", m._id, { gastoId: undefined });
    await ctx.db.delete("gastos", id);
    // Telegram y Taller guardan la misma boleta en ambos registros: solo se borra si nadie más la usa.
    if (gasto.fotoId) await borrarFotoSiHuerfana(ctx, gasto.fotoId);
    const persona = pagadorDe(gasto);
    if (persona !== null) await conciliarPersona(ctx, persona, hoyChile());
    return null;
  },
});

/** Borra una foto subida que no llegó a asociarse a un gasto (p.ej. si create falló). */
export const descartarFoto = mutation({
  args: { ...pinArgs, fotoId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { pin, fotoId }) => {
    requirePin(pin);
    const enUso = await ctx.db
      .query("gastos")
      .withIndex("by_fotoId", (q) => q.eq("fotoId", fotoId))
      .first();
    if (enUso) throw new ConvexError("La foto está asociada a un gasto");
    await borrarFotoSiHuerfana(ctx, fotoId);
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
