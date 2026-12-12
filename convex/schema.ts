import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Categorías de gasto
export const categoriaGasto = v.union(
  // Gastos por entrega (Viviana al entregar/retirar un auto)
  v.literal("pasajes"),
  v.literal("estacionamiento"),
  v.literal("bencina"),
  v.literal("uber"),
  v.literal("alimentacion"),
  v.literal("lavado"),
  v.literal("comision"),
  // Gastos del vehículo (nota: cambio_aceite y mantencion se registran en Taller;
  // se mantienen aquí solo para compatibilidad con registros históricos en gastos)
  v.literal("aceite"),
  v.literal("cambio_aceite"),
  v.literal("mantencion"),
  v.literal("otros"),
  // Efectivo que la persona recibió (pago de cliente en efectivo o abono):
  // no es un gasto, es un crédito que paga lo que se le debe (ver `aplicado`);
  // lo que sobra lo debe entregar al dueño del auto. pagado = ya usado por completo.
  v.literal("efectivo"),
);

// Tipos de intervención en el historial mecánico (Taller)
export const tipoMantencion = v.union(
  v.literal("cambio_aceite"),
  v.literal("mantencion"),
  v.literal("frenos"),
  v.literal("neumaticos"),
  v.literal("bateria"),
  v.literal("filtros"),
  v.literal("reparacion"),
  v.literal("revision_general"),
  v.literal("otro"),
);

// Tipos de documentos y vencimientos por vehículo
export const tipoVencimiento = v.union(
  v.literal("permiso_circulacion"),
  v.literal("revision_tecnica"),
  v.literal("soap"),
  v.literal("seguro"),
  v.literal("mantencion"),
  v.literal("otro"),
);

export const tipoPago = v.union(
  v.literal("transferencia"),
  v.literal("efectivo"),
  v.literal("abono"),
  v.literal("entrega"),
);

/** Crédito usado por un pago: un efectivo (gastos) o un abono (pagos). */
export const consumoPago = v.object({
  tipo: v.union(v.literal("gasto"), v.literal("pago")),
  id: v.string(),
  monto: v.number(),
});

export const telegramReply = v.object({
  text: v.string(),
  buttons: v.optional(v.array(v.array(v.object({ label: v.string(), data: v.string() })))),
});

export default defineSchema({
  telegramInvites: defineTable({
    code: v.string(),
    name: v.string(),
    expiresAt: v.number(),
  }).index("by_code", ["code"]),

  telegramDrivers: defineTable({
    user: v.string(),
    name: v.string(),
  }).index("by_user", ["user"]),

  telegramDrafts: defineTable({
    user: v.string(),
    revision: v.number(),
    day: v.string(),
    amount: v.optional(v.number()),
    days: v.optional(v.number()),
    kilometraje: v.optional(v.number()),
    proximoKm: v.optional(v.number()),
    tallerTipo: v.optional(tipoMantencion), // trabajo de Taller (va a Taller y a Gastos)
    amountFromReceipt: v.optional(v.boolean()),
    dateSource: v.optional(v.union(v.literal("default"), v.literal("receipt"), v.literal("text"))),
    category: v.optional(categoriaGasto),
    vehicle: v.optional(v.id("vehiculos")),
    photo: v.optional(v.id("_storage")),
    notes: v.string(),
  })
    .index("by_user", ["user"])
    .index("by_photo", ["photo"]),

  telegramUpdates: defineTable({
    update: v.number(),
    user: v.string(),
    reply: telegramReply,
    receivedPhoto: v.optional(v.id("_storage")),
  }).index("by_update", ["update"]),

  // Dueños de vehículos (cada auto puede tener distinto dueño)
  duenos: defineTable({
    nombre: v.string(),
    telefono: v.optional(v.string()),
    notas: v.optional(v.string()),
    activo: v.boolean(),
  }).index("by_nombre", ["nombre"]),

  vehiculos: defineTable({
    patente: v.string(), // siempre en mayúsculas, sin espacios
    marca: v.optional(v.string()),
    modelo: v.optional(v.string()),
    duenoId: v.id("duenos"),
    activo: v.boolean(),
  })
    .index("by_patente", ["patente"])
    .index("by_dueno", ["duenoId"])
    .index("by_activo", ["activo"]),

  // Un arriendo = una entrega. Comisión = dias*5000 + 10000 (lavado)
  arriendos: defineTable({
    telegramUser: v.optional(v.string()),
    senderNombre: v.optional(v.string()),
    vehiculoId: v.id("vehiculos"),
    inicio: v.string(), // YYYY-MM-DD
    termino: v.string(), // YYYY-MM-DD
    dias: v.number(), // max(1, termino - inicio)
    cliente: v.optional(v.string()),
    notas: v.optional(v.string()),
    comisionDias: v.number(), // dias * TARIFA_DIA
    lavado: v.number(), // TARIFA_LAVADO (10000) por entrega
    mes: v.string(), // YYYY-MM de `inicio`, para filtros
    pagado: v.boolean(), // liquidado a la persona que hizo la entrega
    registradoPor: v.optional(v.string()), // perfil que lo registró (web) o chofer de Telegram
  })
    .index("by_vehiculo", ["vehiculoId"])
    .index("by_mes", ["mes"])
    .index("by_inicio", ["inicio"])
    .index("by_pagado", ["pagado"]),

  gastos: defineTable({
    telegramUser: v.optional(v.string()),
    senderNombre: v.optional(v.string()),
    vehiculoId: v.id("vehiculos"),
    arriendoId: v.optional(v.id("arriendos")), // si es gasto de una entrega
    categoria: categoriaGasto,
    monto: v.number(), // CLP entero
    fecha: v.string(), // YYYY-MM-DD
    mes: v.string(), // YYYY-MM
    descripcion: v.optional(v.string()),
    fotoId: v.optional(v.id("_storage")), // comprobante/boleta
    pagado: v.boolean(), // reembolsado a Viviana (efectivo: ya usado por completo)
    // Solo efectivo: parte ya usada para pagar cargos o entregada al dueño.
    // Crédito restante = monto − (aplicado ?? 0). Efectivo antiguo con pagado=true
    // y sin aplicado = descontado con el sistema anterior (cerrado).
    aplicado: v.optional(v.number()),
    // Lo pagó la empresa/dueño (no una persona): nace pagado y no genera deuda.
    pagadoPorEmpresa: v.optional(v.boolean()),
    registradoPor: v.optional(v.string()),
  })
    .index("by_vehiculo", ["vehiculoId"])
    .index("by_arriendo", ["arriendoId"])
    .index("by_mes", ["mes"])
    .index("by_fecha", ["fecha"])
    .index("by_fotoId", ["fotoId"])
    .index("by_pagado", ["pagado"]),

  // Historial mecánico y trabajos realizados por vehículo
  mantenciones: defineTable({
    vehiculoId: v.id("vehiculos"),
    fecha: v.string(), // YYYY-MM-DD
    tipo: tipoMantencion,
    descripcion: v.string(),
    kilometraje: v.optional(v.number()),
    costo: v.optional(v.number()), // CLP entero
    taller: v.optional(v.string()),
    proximoKm: v.optional(v.number()),
    proximaFecha: v.optional(v.string()), // YYYY-MM-DD
    fotoId: v.optional(v.id("_storage")),
    notas: v.optional(v.string()),
    // Si lo pagó una persona: gasto ligado que se le debe (categoría cambio_aceite/mantencion)
    gastoId: v.optional(v.id("gastos")),
    registradoPor: v.optional(v.string()),
  })
    .index("by_vehiculo", ["vehiculoId"])
    .index("by_fecha", ["fecha"])
    .index("by_vehiculo_and_fecha", ["vehiculoId", "fecha"])
    .index("by_fotoId", ["fotoId"])
    .index("by_gastoId", ["gastoId"]),

  // Alarmas y vencimientos por vehículo (permiso, revisión técnica, SOAP, seguro, etc.)
  vencimientos: defineTable({
    vehiculoId: v.id("vehiculos"),
    tipo: tipoVencimiento,
    titulo: v.optional(v.string()),
    fechaVencimiento: v.string(), // YYYY-MM-DD
    avisarDiasAntes: v.number(), // días previos para activar alerta (ej: 30)
    completado: v.boolean(),
    notas: v.optional(v.string()),
    // Foto del documento (permiso, revisión técnica, SOAP…); no la borra la retención de 90 días
    fotoId: v.optional(v.id("_storage")),
    registradoPor: v.optional(v.string()),
  })
    .index("by_vehiculo", ["vehiculoId"])
    .index("by_completado_and_fechaVencimiento", ["completado", "fechaVencimiento"])
    .index("by_vehiculo_and_completado", ["vehiculoId", "completado"])
    .index("by_fotoId", ["fotoId"]),

  // Pagos de clientes que entraron a la empresa (tarjeta, factura o transferencia) por
  // un auto de un dueño: hay que transferirle el neto (bruto − IVA − Transbank si es
  // tarjeta; transferencia sin factura no descuenta nada, con factura solo IVA).
  // iva/transbank/neto se guardan al crear, así un cambio de tasa no altera la historia.
  cobros: defineTable({
    vehiculoId: v.id("vehiculos"),
    fecha: v.string(), // YYYY-MM-DD
    mes: v.string(), // YYYY-MM
    medio: v.union(v.literal("tarjeta"), v.literal("factura"), v.literal("transferencia")),
    // Solo transferencia: con factura ⇒ se descuenta el IVA
    conFactura: v.optional(v.boolean()),
    // Abono (adelanto) del cliente antes del arriendo; fecha = cuándo lo pagó
    esAbono: v.optional(v.boolean()),
    monto: v.number(), // bruto cobrado, CLP entero
    iva: v.number(),
    transbank: v.number(),
    neto: v.number(), // a transferir al dueño
    descripcion: v.optional(v.string()),
    transferido: v.boolean(),
    // Arriendo en que se cobró (se registra junto con el arriendo o con "+ Cobro")
    arriendoId: v.optional(v.id("arriendos")),
    registradoPor: v.optional(v.string()),
  })
    .index("by_vehiculo", ["vehiculoId"])
    .index("by_mes", ["mes"])
    .index("by_transferido", ["transferido"])
    .index("by_arriendo", ["arriendoId"]),

  // Historial de pagos a las personas (una fila por persona y evento):
  // - transferencia: la empresa le pagó (monto = lo transferido, ya descontado el crédito usado)
  // - efectivo: automático, el efectivo/abono que tenía pagó cargos (monto = lo cubierto)
  // - abono: adelanto parcial que se le pagó; queda como crédito (aplicado = parte usada)
  // - entrega: entregó al dueño el efectivo que le sobraba (monto = lo entregado)
  // arriendoIds/gastoIds = cargos que cerró; consumos = créditos que usó. Deshacer revierte ambos.
  pagos: defineTable({
    fecha: v.string(), // YYYY-MM-DD
    mes: v.string(), // YYYY-MM
    persona: v.string(),
    tipo: tipoPago,
    monto: v.number(),
    aplicado: v.optional(v.number()), // solo abono
    arriendoIds: v.array(v.id("arriendos")),
    gastoIds: v.array(v.id("gastos")),
    consumos: v.array(consumoPago),
    duenoId: v.optional(v.id("duenos")), // solo entrega
    nota: v.optional(v.string()),
    registradoPor: v.optional(v.string()), // sin valor = automático (conciliación)
  })
    .index("by_mes", ["mes"])
    .index("by_persona", ["persona"])
    .index("by_tipo_and_persona", ["tipo", "persona"]),

  // Personas del equipo: perfil "¿Quién eres?" y a quién se le debe lo que pagó.
  // El nombre es la clave en los registros (senderNombre, registradoPor, pagos.persona):
  // no se renombra, solo se desactiva.
  personas: defineTable({
    nombre: v.string(),
    activo: v.boolean(),
  }).index("by_nombre", ["nombre"]),

  // Tarifas configurables (una sola fila "default")
  config: defineTable({
    key: v.string(),
    tarifaDia: v.number(), // 5000
    tarifaLavado: v.number(), // 10000
  }).index("by_key", ["key"]),
});
