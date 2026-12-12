import { mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  actorDe,
  calcularDias,
  cargarVehiculosConDueno,
  getTarifas,
  getVehiculoOrThrow,
  hoyChile,
  mesDe,
  pinArgs,
  requirePin,
} from "./lib";
import {
  cargarCierres,
  cerradoPor,
  conciliarPersona,
  desmarcarCargo,
  pagoQueCerro,
  personaDe,
  quitarCargoEliminado,
} from "./pagos";
import { insertarCobro, validarFechaCobro, validarMontoCobro } from "./cobros";
import { insertarGasto } from "./gastos";

export const list = query({
  args: {
    pin: v.string(),
    mes: v.optional(v.string()),
    vehiculoId: v.optional(v.id("vehiculos")),
  },
  handler: async (ctx, args) => {
    requirePin(args.pin);
    let arriendos: Doc<"arriendos">[];
    if (args.vehiculoId !== undefined) {
      const vehiculoId = args.vehiculoId;
      arriendos = await ctx.db
        .query("arriendos")
        .withIndex("by_vehiculo", (q) => q.eq("vehiculoId", vehiculoId))
        .collect();
      if (args.mes !== undefined) {
        arriendos = arriendos.filter((a) => a.mes === args.mes);
      }
    } else if (args.mes !== undefined) {
      const mes = args.mes;
      arriendos = await ctx.db
        .query("arriendos")
        .withIndex("by_mes", (q) => q.eq("mes", mes))
        .collect();
    } else {
      arriendos = await ctx.db.query("arriendos").withIndex("by_inicio").collect();
    }

    // Gastos de entrega y pagos del cliente (cobros y efectivo) ligados a cada arriendo.
    // El efectivo que recibió la persona no es un gasto: va aparte en efectivoCliente.
    const ligados = new Map<
      Id<"arriendos">,
      { gastosEntrega: number; efectivoCliente: number; cobros: Doc<"cobros">[] }
    >();
    await Promise.all(
      arriendos.map(async (a) => {
        const [gastos, cobros] = await Promise.all([
          ctx.db
            .query("gastos")
            .withIndex("by_arriendo", (q) => q.eq("arriendoId", a._id))
            .collect(),
          ctx.db
            .query("cobros")
            .withIndex("by_arriendo", (q) => q.eq("arriendoId", a._id))
            .collect(),
        ]);
        let gastosEntrega = 0;
        let efectivoCliente = 0;
        for (const g of gastos) {
          if (g.categoria === "efectivo") efectivoCliente += g.monto;
          else gastosEntrega += g.monto;
        }
        ligados.set(a._id, { gastosEntrega, efectivoCliente, cobros });
      }),
    );

    const [{ vehiculosById }, cierres] = await Promise.all([cargarVehiculosConDueno(ctx), cargarCierres(ctx)]);

    return arriendos
      .map((a) => {
        const veh = vehiculosById.get(a.vehiculoId);
        if (!veh || !veh.dueno) {
          throw new ConvexError("Vehículo o dueño no encontrado para el arriendo");
        }
        const { dueno, ...vehiculo } = veh;
        const l = ligados.get(a._id);
        const gastosEntrega = l?.gastosEntrega ?? 0;
        return {
          ...a,
          vehiculo,
          dueno,
          gastosEntrega,
          totalEntrega: a.comisionDias + a.lavado + gastosEntrega,
          cobros: (l?.cobros ?? []).map((c) => ({
            _id: c._id,
            fecha: c.fecha,
            medio: c.medio,
            esAbono: c.esAbono === true,
            conFactura: c.conFactura === true,
            monto: c.monto,
            iva: c.iva,
            transbank: c.transbank,
            neto: c.neto,
            transferido: c.transferido,
          })),
          efectivoCliente: l?.efectivoCliente ?? 0,
          // Cómo se pagó (la app esconde "Desmarcar" si lo pagó un efectivo automático)
          cerradoPor: cerradoPor(cierres, a),
        };
      })
      .sort((a, b) => {
        if (a.inicio !== b.inicio) return a.inicio < b.inicio ? 1 : -1;
        return b._creationTime - a._creationTime;
      });
  },
});

function normalizarPersona(persona: string): string {
  const nombre = persona.trim();
  if (!nombre) throw new ConvexError("Elige quién hizo la entrega");
  return nombre;
}

/** Cómo pagó el cliente (opcional al registrar el arriendo). */
const cobroCliente = v.object({
  medio: v.union(v.literal("tarjeta"), v.literal("factura"), v.literal("efectivo")),
  monto: v.number(),
  // Solo efectivo: quién lo recibió. Sin valor = quien hizo la entrega.
  recibio: v.optional(v.string()),
});

/** Abono (adelanto) que el cliente pagó a la empresa antes, con su propia fecha. */
const abonoCliente = v.object({
  medio: v.union(v.literal("tarjeta"), v.literal("transferencia")),
  monto: v.number(),
  fecha: v.string(), // YYYY-MM-DD
  // Solo transferencia: con factura ⇒ descuenta IVA
  conFactura: v.optional(v.boolean()),
});

/** Descripción del efectivo que pagó el cliente de un arriendo. */
export function descripcionEfectivoCliente(cliente: string | undefined): string {
  return cliente ? `Pago del cliente ${cliente}` : "Pago del cliente";
}

export const create = mutation({
  args: {
    ...pinArgs,
    vehiculoId: v.id("vehiculos"),
    inicio: v.string(),
    termino: v.string(),
    cliente: v.optional(v.string()),
    notas: v.optional(v.string()),
    // Quién hizo la entrega (se le debe la comisión). Sin valor = Viviana.
    persona: v.optional(v.string()),
    // Tarjeta/factura ⇒ cobro a transferir al dueño; efectivo ⇒ gasto "efectivo"
    // de quien lo recibió (paga lo que se le debe; lo que sobra es del dueño).
    cobro: v.optional(cobroCliente),
    // Abono previo (Transbank o transferencia) ⇒ otro cobro a transferir al dueño.
    // Independiente de `cobro` (p. ej. abono por transferencia + resto en efectivo).
    abono: v.optional(abonoCliente),
  },
  returns: v.id("arriendos"),
  handler: async (ctx, args) => {
    requirePin(args.pin);
    await getVehiculoOrThrow(ctx, args.vehiculoId);
    const { tarifaDia } = await getTarifas(ctx);
    const dias = calcularDias(args.inicio, args.termino);
    const persona = args.persona === undefined ? undefined : normalizarPersona(args.persona);
    const cliente = args.cliente?.trim() || undefined;
    // Validar el cobro antes de insertar nada
    const cobro = args.cobro;
    let recibio: string | undefined;
    if (cobro !== undefined) {
      validarMontoCobro(cobro.monto);
      if (cobro.medio === "efectivo") {
        recibio = cobro.recibio === undefined ? personaDe({ senderNombre: persona }) : cobro.recibio.trim();
        if (!recibio) throw new ConvexError("Elige quién recibió el efectivo");
      }
    }
    const abono = args.abono;
    if (abono !== undefined) {
      validarMontoCobro(abono.monto);
      validarFechaCobro(abono.fecha);
    }
    const id = await ctx.db.insert("arriendos", {
      vehiculoId: args.vehiculoId,
      inicio: args.inicio,
      termino: args.termino,
      dias,
      cliente,
      notas: args.notas?.trim() || undefined,
      comisionDias: dias * tarifaDia,
      // El lavado se registra aparte como gasto de categoría "lavado"
      lavado: 0,
      mes: mesDe(args.inicio),
      pagado: false,
      senderNombre: persona,
      registradoPor: actorDe(args.actor),
    });
    const conciliar = new Set([personaDe({ senderNombre: persona })]);
    if (abono !== undefined) {
      await insertarCobro(ctx, {
        vehiculoId: args.vehiculoId,
        arriendoId: id,
        fecha: abono.fecha,
        medio: abono.medio,
        conFactura: abono.conFactura,
        esAbono: true,
        monto: abono.monto,
        descripcion: cliente,
        actor: args.actor,
      });
    }
    if (cobro !== undefined && cobro.medio !== "efectivo") {
      await insertarCobro(ctx, {
        vehiculoId: args.vehiculoId,
        arriendoId: id,
        fecha: args.inicio,
        medio: cobro.medio,
        monto: cobro.monto,
        descripcion: cliente,
        actor: args.actor,
      });
    } else if (cobro !== undefined && recibio !== undefined) {
      const efectivo = await insertarGasto(ctx, {
        vehiculoId: args.vehiculoId,
        arriendoId: id,
        categoria: "efectivo",
        monto: cobro.monto,
        fecha: args.inicio,
        descripcion: descripcionEfectivoCliente(cliente),
        pagador: recibio,
        actor: args.actor,
      });
      if (efectivo.persona !== null) conciliar.add(efectivo.persona);
    }
    // Si la persona tiene efectivo/abono a favor, puede quedar pagado al tiro
    for (const p of conciliar) await conciliarPersona(ctx, p, hoyChile());
    return id;
  },
});

export const update = mutation({
  args: {
    ...pinArgs,
    id: v.id("arriendos"),
    vehiculoId: v.optional(v.id("vehiculos")),
    inicio: v.optional(v.string()),
    termino: v.optional(v.string()),
    cliente: v.optional(v.string()),
    notas: v.optional(v.string()),
    pagado: v.optional(v.boolean()),
    persona: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { pin, id, persona, ...campos }) => {
    requirePin(pin);
    const arriendo = await ctx.db.get("arriendos", id);
    if (!arriendo) throw new ConvexError("Arriendo no encontrado");

    const personaActual = personaDe(arriendo);
    const personaFinal = persona === undefined ? personaActual : normalizarPersona(persona);
    const cambiaPersona = personaFinal !== personaActual;
    if (cambiaPersona && arriendo.pagado) {
      if (await pagoQueCerro(ctx, { tabla: "arriendos", doc: arriendo })) {
        throw new ConvexError(
          "Este arriendo ya se pagó desde el historial de pagos: deshaz ese pago en Inicio → Historial de pagos antes de cambiar quién hizo la entrega",
        );
      }
      throw new ConvexError("Este arriendo está marcado como pagado: desmárcalo antes de cambiar quién hizo la entrega");
    }

    const patch: Partial<Omit<Doc<"arriendos">, "_id" | "_creationTime">> = {};

    const cambiaVehiculo =
      campos.vehiculoId !== undefined && campos.vehiculoId !== arriendo.vehiculoId;
    const cambiaFechas =
      (campos.inicio !== undefined && campos.inicio !== arriendo.inicio) ||
      (campos.termino !== undefined && campos.termino !== arriendo.termino);
    if (arriendo.pagado && (cambiaVehiculo || cambiaFechas)) {
      throw new ConvexError(
        "El arriendo ya está pagado: no se puede cambiar vehículo ni fechas",
      );
    }
    // Desmarcar: si lo cerró una transferencia, sale de esa fila; si lo cerró un
    // pago automático con efectivo, se rechaza con un mensaje claro.
    if (arriendo.pagado && campos.pagado === false) {
      const p = await pagoQueCerro(ctx, { tabla: "arriendos", doc: arriendo });
      if (p) await desmarcarCargo(ctx, p, { tabla: "arriendos", id }, arriendo.comisionDias + arriendo.lavado);
    }

    if (cambiaVehiculo && campos.vehiculoId !== undefined) {
      await getVehiculoOrThrow(ctx, campos.vehiculoId);
      // Los cobros ligados son del dueño del auto: si ya se transfirieron, no se mueven
      const cobros = await ctx.db
        .query("cobros")
        .withIndex("by_arriendo", (q) => q.eq("arriendoId", id))
        .collect();
      if (cobros.some((c) => c.transferido)) {
        throw new ConvexError(
          "El cobro de este arriendo ya se transfirió al dueño: no se puede cambiar el vehículo",
        );
      }
      patch.vehiculoId = campos.vehiculoId;
      // Mantener coherentes los gastos y cobros ligados a este arriendo
      const gastos = await ctx.db
        .query("gastos")
        .withIndex("by_arriendo", (q) => q.eq("arriendoId", id))
        .collect();
      for (const g of gastos) {
        await ctx.db.patch("gastos", g._id, { vehiculoId: campos.vehiculoId });
      }
      for (const c of cobros) {
        await ctx.db.patch("cobros", c._id, { vehiculoId: campos.vehiculoId });
      }
    }

    if (cambiaFechas) {
      const inicio = campos.inicio ?? arriendo.inicio;
      const termino = campos.termino ?? arriendo.termino;
      // Conservar la tarifa histórica del arriendo (no la config actual)
      const tarifaDia =
        arriendo.dias > 0 ? arriendo.comisionDias / arriendo.dias : 0;
      const dias = calcularDias(inicio, termino);
      patch.inicio = inicio;
      patch.termino = termino;
      patch.dias = dias;
      patch.comisionDias = Math.round(dias * tarifaDia);
      patch.lavado = arriendo.lavado;
      patch.mes = mesDe(inicio);
    }

    if (campos.cliente !== undefined) {
      patch.cliente = campos.cliente.trim() || undefined;
    }
    if (campos.notas !== undefined) patch.notas = campos.notas.trim() || undefined;
    if (campos.pagado !== undefined) patch.pagado = campos.pagado;
    if (cambiaPersona) patch.senderNombre = personaFinal;

    await ctx.db.patch("arriendos", id, patch);
    for (const p of new Set([personaActual, personaFinal])) {
      await conciliarPersona(ctx, p, hoyChile());
    }
    return null;
  },
});

export const remove = mutation({
  args: { ...pinArgs, id: v.id("arriendos") },
  returns: v.null(),
  handler: async (ctx, { pin, id }) => {
    requirePin(pin);
    const arriendo = await ctx.db.get("arriendos", id);
    if (!arriendo) throw new ConvexError("Arriendo no encontrado");
    // Pagado: sale del pago del historial que lo cerró (eliminar siempre se puede)
    if (arriendo.pagado) {
      const p = await pagoQueCerro(ctx, { tabla: "arriendos", doc: arriendo });
      if (p) await quitarCargoEliminado(ctx, p, { tabla: "arriendos", id }, arriendo.comisionDias + arriendo.lavado);
    }
    // Los gastos ligados se desligan (no se eliminan)
    const gastos = await ctx.db
      .query("gastos")
      .withIndex("by_arriendo", (q) => q.eq("arriendoId", id))
      .collect();
    for (const g of gastos) {
      await ctx.db.patch("gastos", g._id, { arriendoId: undefined });
    }
    // Cobros ligados: los pendientes se borran; los ya transferidos quedan sin arriendo
    const cobros = await ctx.db
      .query("cobros")
      .withIndex("by_arriendo", (q) => q.eq("arriendoId", id))
      .collect();
    for (const c of cobros) {
      if (c.transferido) await ctx.db.patch("cobros", c._id, { arriendoId: undefined });
      else await ctx.db.delete("cobros", c._id);
    }
    await ctx.db.delete("arriendos", id);
    await conciliarPersona(ctx, personaDe(arriendo), hoyChile());
    return null;
  },
});
