import { v, type Infer } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { getTarifas } from "./lib";
import { conciliarPersona, personaDe, type ResultadoConciliacion } from "./pagos";
import { telegramReply } from "./schema";
import { parseExpense, tallerCategoria, tallerLabels, tallerTipos, type Categoria, type TallerTipo } from "./telegramParse";

type Reply = Infer<typeof telegramReply>;
type Driver = Doc<"telegramDrivers">;
type Draft = Omit<Doc<"telegramDrafts">, "_creationTime" | "_id">;
type Button = { label: string; data: string };
type Vehicle = Doc<"vehiculos">;
type Reader = MutationCtx | QueryCtx;
type Tarifas = { tarifaDia: number; tarifaLavado: number };

const categoryLabels: Record<Categoria, string> = {
  pasajes: "Pasajes", estacionamiento: "Estacionamiento", bencina: "Bencina",
  uber: "Uber", alimentacion: "Alimentación", lavado: "Lavado", comision: "Comisión",
  aceite: "Aceite", cambio_aceite: "Cambio de aceite", mantencion: "Mantención", otros: "Otros",
  efectivo: "Efectivo / abono",
};
function shortDay(day: string) {
  return day.slice(8, 10) + "/" + day.slice(5, 7);
}
// Trabajos de Taller: se guardan en Taller (historial mecánico) y además como gasto.
const tallerCategories = new Set<Categoria>(["cambio_aceite", "mantencion"]);
const fmt = (n: number) => n.toLocaleString("es-CL");
const tallerLabel = (tipo: string) => tallerLabels[tipo as TallerTipo] ?? "Taller";
function validKm(km: number | undefined): km is number {
  return km !== undefined && Number.isSafeInteger(km) && km > 0 && km <= 2000000;
}
const input = {
  user: v.string(), update: v.number(), text: v.string(), day: v.string(),
  photo: v.optional(v.id("_storage")), callback: v.optional(v.string()),
  messageId: v.optional(v.number()),
  receipt: v.optional(v.object({amount: v.optional(v.number()), day: v.optional(v.string())})),
};
const inputValidator = v.object(input);
type Input = Infer<typeof inputValidator>;

function getDriver(ctx: Reader, user: string) {
  return ctx.db.query("telegramDrivers").withIndex("by_user", q => q.eq("user", user)).unique();
}
function getUpdate(ctx: Reader, update: number) {
  return ctx.db.query("telegramUpdates").withIndex("by_update", q => q.eq("update", update)).unique();
}
const welcome = "Escríbeme como se lo dirías a alguien, una cosa por mensaje. Por ejemplo: «bencina 15000 mg azul», «arriendo 3 días jolion blanco ayer» o «neumáticos RFPY44 180 lucas». Escribe /ayuda para ver todo lo que entiendo.";
const ayuda = [
  "Escríbeme como se lo dirías a alguien, una cosa por mensaje. Antes de guardar te muestro el resumen con botones.",
  "",
  "🚗 Arriendo: «arriendo 3 días mg azul ayer»",
  "🧽 Lavado: «lavado RFPY44» (te ofrezco la tarifa) o «lavado RFPY44 12 lucas»",
  "⛽ Gasto de entrega: «bencina 15000 jolion blanco», «estacionamiento 2500», «uber 8 lucas», «almuerzo 6000»",
  "💵 Efectivo recibido: «efectivo 50000 TTGV44» o «abono 30 lucas»",
  "🔧 Taller (queda en Taller y también en Gastos):",
  "  «cambio de aceite TTGV44 45000 km 85000 próximo 95000»",
  "  «neumáticos RFPY44 180 lucas» · «frenos VLWJ29 120000»",
  "  También: batería, filtros, reparación, revisión, mantención.",
  "",
  "Patente: TTGV44 o el apodo (mg azul, mg papi, jolion blanco…).",
  "Fecha: hoy, ayer o 15/11. Monto: 15000, 15.000 o 15 lucas.",
  "Kilometraje: «km 85000» y «próximo 95000».",
  "Puedes mandar la foto de la boleta y leo el monto.",
].join("\n");
const unauthorized = "Para registrar gastos necesitas el enlace de invitación de la empresa.";
/** Concilia tras guardar y, si se usó efectivo/abono, agrega una línea al mensaje. */
async function conciliar(ctx: MutationCtx, driver: Driver, day: string): Promise<ResultadoConciliacion> {
  return conciliarPersona(ctx, personaDe({ senderNombre: driver.name }), day);
}
function notaConciliacion(r: ResultadoConciliacion): string {
  return r.cubierto > 0 ? ` Quedó pagado con el efectivo o abono que tenías ($${fmt(r.cubierto)}).` : "";
}
async function mensajeEfectivo(ctx: MutationCtx, r: ResultadoConciliacion): Promise<string> {
  const partes: string[] = [];
  if (r.cubierto > 0) partes.push(`Se usaron $${fmt(r.cubierto)} para pagar lo que se te debía.`);
  if (r.saldo > 0) {
    partes.push(`Aún se te deben $${fmt(r.saldo)}.`);
  } else if (r.porEntregar.length > 0) {
    // Lo que sobra es del dueño de cada auto
    const porDueno = new Map<string, number>();
    for (const e of r.porEntregar) {
      const veh = await ctx.db.get("vehiculos", e.vehiculoId);
      const dueno = veh ? await ctx.db.get("duenos", veh.duenoId) : null;
      const nombre = dueno?.nombre ?? "el dueño del auto";
      porDueno.set(nombre, (porDueno.get(nombre) ?? 0) + e.monto);
    }
    const lista = [...porDueno.entries()].map(([nombre, monto]) => `$${fmt(monto)} a ${nombre}`);
    partes.push(`No se te debe nada: debes entregar ${lista.join(" y ")}.`);
  } else if (r.cubierto > 0) {
    partes.push("Quedas al día.");
  }
  return partes.join(" ");
}
function validDay(day: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return false;
  const date = new Date(day + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}
function addDays(day: string, offset: number): string {
  const ts = Date.parse(day + "T00:00:00Z");
  return new Date(ts + offset * 86400000).toISOString().slice(0, 10);
}
function applyComisionAmount(draft: Draft, tarifas: Tarifas): void {
  if (draft.category === "comision" && draft.days !== undefined && (draft.amount === undefined || draft.amountFromReceipt)) {
    draft.amount = draft.days * tarifas.tarifaDia;
    draft.amountFromReceipt = false;
  }
}

export const invite = internalMutation({
  args: { name: v.string(), code: v.string() }, returns: v.number(),
  handler: async (ctx, { name, code }) => {
    if (!name.trim() || name.trim().length > 100 || !/^[A-Za-z0-9_-]{32,64}$/.test(code))
      throw new Error("La invitación requiere un nombre y un código aleatorio de 32 a 64 caracteres.");
    const previous = await ctx.db.query("telegramInvites").withIndex("by_code", q => q.eq("code", code)).unique();
    if (previous) throw new Error("Código ocupado. Genera otro.");
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    await ctx.db.insert("telegramInvites", { name: name.trim(), code, expiresAt });
    return expiresAt;
  },
});

export const inspect = internalQuery({
  args: { user: v.string(), update: v.number() },
  returns: v.object({ authorized: v.boolean(), reply: v.union(telegramReply, v.null()) }),
  handler: async (ctx, { user, update }) => {
    const [driver, prior] = await Promise.all([getDriver(ctx, user), getUpdate(ctx, update)]);
    return { authorized: !!driver, reply: prior?.user === user ? prior.reply : null };
  },
});

async function linkDriver(ctx: MutationCtx, user: string, text: string): Promise<Reply> {
  const code = /^\/start ([A-Za-z0-9_-]{32,64})$/.exec(text.trim())?.[1];
  if (!code) return { text: unauthorized };
  const invitation = await ctx.db.query("telegramInvites").withIndex("by_code", q => q.eq("code", code)).unique();
  if (!invitation || invitation.expiresAt <= Date.now()) return { text: "Invitación vencida o utilizada. Pide un nuevo enlace." };
  await ctx.db.insert("telegramDrivers", { user, name: invitation.name });
  await ctx.db.delete("telegramInvites", invitation._id);
  return { text: `Cuenta vinculada a ${invitation.name}. ${welcome}` };
}

function rows(buttons: Button[]) {
  const result: Button[][] = [];
  for (let i = 0; i < buttons.length; i += 2) result.push(buttons.slice(i, i + 2));
  return result;
}

function review(draft: Draft, vehicles: Vehicle[], tarifas: Tarifas, candidates?: string[], today: string = draft.day): Reply {
  const {revision, category, amount, days, day, photo} = draft;
  const vehicle = vehicles.find(v => v._id === draft.vehicle);
  const dayText = days !== undefined ? `${days} ${days === 1 ? "día" : "días"}` : undefined;
  const taller = draft.tallerTipo;
  const kmText = [draft.kilometraje !== undefined ? `km ${fmt(draft.kilometraje)}` : undefined,
    draft.proximoKm !== undefined ? `próximo ${fmt(draft.proximoKm)}` : undefined].filter(Boolean).join(" → ") || undefined;
  const line = [day, vehicle?.patente, taller ? "🔧 " + tallerLabel(taller) : category && categoryLabels[category], dayText, kmText,
    amount !== undefined ? "$" + amount.toLocaleString("es-CL") : undefined,
    photo ? "Con boleta" : "Sin boleta"].filter(Boolean).join(" · ");
  const cancel = [{label: "Descartar", data: `x:${revision}`}];
  let prompt: string;
  let buttons: Button[][];
  let breakdown = "";
  if (!vehicle) {
    const choices = candidates?.length ? vehicles.filter(v => candidates.includes(v._id)) : vehicles;
    buttons = rows(choices.slice(0, 20).map(v => ({label: v.patente, data: `v:${revision}:${v.patente}`})));
    prompt = vehicles.length ? "Elige la patente o escríbela." : "Primero registra un vehículo activo en LokiGastos.";
  } else if (!category) {
    buttons = rows([
      ...Object.entries(categoryLabels).filter(([key]) => !tallerCategories.has(key as Categoria)).map(([key, label]) => ({label, data: `c:${revision}:${key}`})),
      {label: "🔧 Taller", data: `c:${revision}:mantencion`},
    ]);
    prompt = "Elige la categoría.";
  } else if (tallerCategories.has(category) && !taller) {
    buttons = rows(tallerTipos.map(t => ({label: tallerLabels[t], data: `y:${revision}:${t}`})));
    prompt = "¿Qué trabajo de taller fue?";
  } else if (taller) {
    const km = draft.kilometraje;
    if (amount === undefined) {
      buttons = [];
      prompt = "Escribe el costo en pesos (ej: 45000 o 45 lucas).";
    } else if (taller === "cambio_aceite" && km === undefined) {
      buttons = [];
      prompt = "Escribe el kilometraje actual del auto (ej: km 85000).";
    } else if (taller === "cambio_aceite" && draft.proximoKm === undefined) {
      buttons = rows([5000, 7000, 10000].map(n => ({label: `${fmt(km! + n)} km (+${fmt(n)})`, data: `k:${revision}:${km! + n}`})));
      prompt = "¿A qué kilometraje toca el próximo cambio? Elige o escríbelo (ej: próximo 95000).";
    } else {
      buttons = [[{label: "Guardar en Taller y Gastos", data: `g:${revision}`}]];
      prompt = "Revisa antes de guardar. Quedará en Taller y también como gasto." + (km === undefined ? " Si quieres, agrega el kilometraje (km 85000)." : "");
    }
  } else if (category === "comision" && days === undefined && amount === undefined) {
    buttons = rows([1, 2, 3, 4, 5, 7].map(d => ({
      label: `${d} ${d === 1 ? "día" : "días"}`,
      data: `d:${revision}:${d}`,
    })));
    prompt = "Elige los días de arriendo o escribe el monto en pesos.";
  } else if (category === "lavado" && amount === undefined) {
    buttons = [[{
      label: `Usar $${tarifas.tarifaLavado.toLocaleString("es-CL")} (lavado)`,
      data: `m:${revision}:${tarifas.tarifaLavado}`,
    }]];
    prompt = "Escribe el monto en pesos o usa la tarifa estándar.";
  } else if (amount === undefined) {
    buttons = [];
    prompt = "Escribe el monto en pesos.";
  } else if (category === "comision" && draft.dateSource !== "text") {
    // La comisión se registra en la fecha del arriendo, no en la del mensaje.
    const base = draft.dateSource === "default" ? day : today;
    buttons = rows([0, 1, 2, 3].map(offset => {
      const d = addDays(base, -offset);
      const label = shortDay(d) + (offset === 0 ? " (hoy)" : offset === 1 ? " (ayer)" : "");
      return {label, data: `f:${revision}:${d}`};
    }));
    prompt = "¿Qué día empezó el arriendo? Elige la fecha o escríbela (DD/MM).";
  } else if (category === "comision" && days !== undefined) {
    const comisionDias = days * tarifas.tarifaDia;
    breakdown = `\n${dayText} ($${comisionDias.toLocaleString("es-CL")})`;
    buttons = [
      [{label: `Guardar arriendo ($${comisionDias.toLocaleString("es-CL")})`, data: `a:${revision}`}],
      [{label: `Guardar solo comisión ($${amount.toLocaleString("es-CL")})`, data: `s:${revision}`}],
    ];
    prompt = "Revisa el detalle antes de guardarlo.";
  } else {
    buttons = [[{label: "Guardar gasto", data: `s:${revision}`}]];
    prompt = "Revisa el gasto antes de guardarlo.";
  }
  const suggestions = [draft.amountFromReceipt && "monto", draft.dateSource === "receipt" && "fecha"].filter(Boolean);
  const hint = suggestions.length ? "\nLectura de la boleta (" + suggestions.join(" y ") + "). Puedes escribir una corrección antes de guardar." : "";
  return { text: line + breakdown + hint + "\n" + prompt, buttons: [...buttons, cancel] };
}

async function process(ctx: MutationCtx, args: Input, driver: Driver): Promise<Reply> {
  const [current, vehicles, tarifas] = await Promise.all([
    ctx.db.query("telegramDrafts").withIndex("by_user", q => q.eq("user", args.user)).unique(),
    ctx.db.query("vehiculos").withIndex("by_activo", q => q.eq("activo", true)).take(500),
    getTarifas(ctx),
  ]);
  if (/^\/(ayuda|help)(?:\s|$)/.test(args.text.trim())) {
    if (!current) return { text: ayuda };
    const open = review(current, vehicles, tarifas);
    return { ...open, text: ayuda + "\n\nTienes esto abierto:\n" + open.text };
  }
  if (/^\/start(?:\s|$)/.test(args.text)) {
    return current ? review(current, vehicles, tarifas) : { text: welcome };
  }
  if (args.callback && !current) return { text: "Ese gasto ya se cerró. " + welcome };
  const draft: Draft = current ? {
    user: current.user, day: current.day, category: current.category, amount: current.amount,
    days: current.days, amountFromReceipt: current.amountFromReceipt, dateSource: current.dateSource,
    tallerTipo: current.tallerTipo, kilometraje: current.kilometraje, proximoKm: current.proximoKm,
    vehicle: current.vehicle, notes: current.notes, photo: current.photo, revision: args.update,
  } : { user: args.user, day: args.day, dateSource: "default", notes: "", revision: args.update };
  let candidates: string[] | undefined;
  let feedback = "";
  if (args.callback && current) {
    const [action, version, value] = args.callback.split(":");
    if (version !== String(current.revision)) {
      const latest = review(current, vehicles, tarifas);
      return { ...latest, text: "Ese botón corresponde a una versión anterior.\n" + latest.text };
    }
    if (action === "x") {
      if (current.photo) await ctx.storage.delete(current.photo);
      await ctx.db.delete("telegramDrafts", current._id);
      return { text: "Borrador descartado." };
    }
    const vehicle = vehicles.find(v => v._id === current.vehicle);
    // Una comisión solo se guarda con la fecha del arriendo confirmada.
    const missingRentalDay = current.category === "comision" && current.dateSource !== "text";
    if ((action === "a" || action === "s") && missingRentalDay) {
      const pending = review(current, vehicles, tarifas, undefined, args.day);
      return { ...pending, text: "Falta la fecha del arriendo.\n" + pending.text };
    }
    if (action === "a" && vehicle && current.category === "comision" && current.days !== undefined
      && Number.isSafeInteger(current.days) && current.days >= 1 && current.days <= 60) {
      const comisionDias = current.days * tarifas.tarifaDia;
      // El lavado se registra aparte como gasto de categoría "lavado"
      const lavado = 0;
      await ctx.db.insert("arriendos", {
        vehiculoId: vehicle._id,
        inicio: current.day,
        termino: addDays(current.day, current.days - 1),
        dias: current.days,
        comisionDias,
        lavado,
        mes: current.day.slice(0, 7),
        pagado: false,
        notas: current.notes || undefined,
        senderNombre: driver.name,
        telegramUser: driver.user,
        registradoPor: driver.name,
      });
      if (current.photo) await ctx.storage.delete(current.photo);
      await ctx.db.delete("telegramDrafts", current._id);
      const conc = await conciliar(ctx, driver, args.day);
      const dayLabel = current.days === 1 ? "día" : "días";
      return {
        text: `Arriendo guardado: ${vehicle.patente} · ${current.days} ${dayLabel} ($${comisionDias.toLocaleString("es-CL")}).` + notaConciliacion(conc),
      };
    }
    if (action === "g" && vehicle && current.tallerTipo && current.amount !== undefined) {
      const tipo = current.tallerTipo;
      const km = current.kilometraje;
      const prox = current.proximoKm;
      if (tipo === "cambio_aceite" && (!validKm(km) || !validKm(prox) || prox <= km)) {
        const pending = review(current, vehicles, tarifas);
        return { ...pending, text: "Para el cambio de aceite falta el kilometraje actual y el del próximo cambio.\n" + pending.text };
      }
      const label = tallerLabel(tipo);
      // La misma foto queda en ambos registros; al borrar uno se conserva si el otro la usa.
      // El gasto queda ligado a la mantención (gastoId) para que Taller lo mantenga al día.
      const gastoId = await ctx.db.insert("gastos", {
        vehiculoId: vehicle._id, monto: current.amount, categoria: tallerCategoria(tipo as TallerTipo),
        fecha: current.day, mes: current.day.slice(0, 7), fotoId: current.photo, pagado: false,
        descripcion: [label + " (Taller)", current.notes].filter(Boolean).join("\n"),
        senderNombre: driver.name, telegramUser: driver.user, registradoPor: driver.name,
      });
      await ctx.db.insert("mantenciones", {
        vehiculoId: vehicle._id, fecha: current.day, tipo, descripcion: label,
        kilometraje: validKm(km) ? km : undefined, proximoKm: validKm(prox) ? prox : undefined,
        costo: current.amount, fotoId: current.photo, notas: current.notes || undefined,
        gastoId, registradoPor: driver.name,
      });
      await ctx.db.delete("telegramDrafts", current._id);
      const conc = await conciliar(ctx, driver, args.day);
      const kms = [validKm(km) ? `km ${fmt(km)}` : "", validKm(prox) ? `próximo ${fmt(prox)}` : ""].filter(Boolean).join(" → ");
      return { text: `Guardado en Taller y Gastos: ${vehicle.patente} · ${label} · $${fmt(current.amount)}${kms ? " · " + kms : ""}.` + notaConciliacion(conc) };
    }
    if ((action === "s" || action === "g") && current.category && tallerCategories.has(current.category)) {
      const pending = review(current, vehicles, tarifas);
      return { ...pending, text: "Faltan datos del trabajo de taller.\n" + pending.text };
    }
    if (action === "s" && vehicle && current.amount !== undefined && current.category) {
      await ctx.db.insert("gastos", { vehiculoId: vehicle._id, monto: current.amount, categoria: current.category,
        fecha: current.day, mes: current.day.slice(0, 7), fotoId: current.photo, pagado: false,
        descripcion: current.notes || undefined, senderNombre: driver.name, telegramUser: driver.user,
        registradoPor: driver.name });
      await ctx.db.delete("telegramDrafts", current._id);
      const conc = await conciliar(ctx, driver, args.day);
      if (current.category === "efectivo") {
        const detalle = await mensajeEfectivo(ctx, conc);
        return { text: `Efectivo registrado: ${vehicle.patente} · $${current.amount.toLocaleString("es-CL")}.` + (detalle ? " " + detalle : "") };
      }
      return { text: `Gasto guardado: ${vehicle.patente} · ${categoryLabels[current.category]} · $${current.amount.toLocaleString("es-CL")}.` + notaConciliacion(conc) };
    }
    if (action === "f" && value && validDay(value)) {
      draft.day = value;
      draft.dateSource = "text";
    }
    if (action === "v") draft.vehicle = vehicles.find(v => v.patente === value)?._id;
    if (action === "c" && Object.hasOwn(categoryLabels, value)) {
      draft.category = value as Categoria;
      draft.tallerTipo = value === "cambio_aceite" ? "cambio_aceite" : undefined;
      applyComisionAmount(draft, tarifas);
    }
    if (action === "y" && (tallerTipos as string[]).includes(value)) {
      draft.tallerTipo = value as TallerTipo;
      draft.category = tallerCategoria(value as TallerTipo);
    }
    if (action === "k") {
      const km = Number(value);
      if (validKm(km) && (draft.kilometraje === undefined || km > draft.kilometraje)) draft.proximoKm = km;
    }
    if (action === "m") {
      const amount = Number(value);
      if (Number.isSafeInteger(amount) && amount > 0) {
        draft.amount = amount;
        draft.amountFromReceipt = false;
      }
    }
    if (action === "d") {
      const days = Number(value);
      if (Number.isSafeInteger(days) && days >= 1 && days <= 60) {
        draft.days = days;
        draft.amount = days * tarifas.tarifaDia;
        draft.amountFromReceipt = false;
      }
    }
  } else {
    const parsed = parseExpense(args.text, vehicles, args.day);
    // En un cambio de aceite con costo ya escrito, un número suelto es el kilometraje que se pidió.
    if (current?.tallerTipo === "cambio_aceite" && current.amount !== undefined && !current.amountFromReceipt
      && parsed.amount !== undefined && !parsed.category && parsed.kilometraje === undefined && parsed.proximoKm === undefined) {
      if (current.kilometraje === undefined) parsed.kilometraje = parsed.amount;
      else if (current.proximoKm === undefined) parsed.proximoKm = parsed.amount;
      if (parsed.kilometraje !== undefined || parsed.proximoKm !== undefined) parsed.amount = undefined;
    }
    // Conflicting details often mean the driver has started describing another expense.
    // Keep the first intact, including its receipt, until the driver closes it.
    if (current && ((current.amount !== undefined && !current.amountFromReceipt && parsed.amount !== undefined && parsed.amount !== current.amount)
      || (current.days !== undefined && parsed.days !== undefined && parsed.days !== current.days)
      || (current.category && parsed.category && current.category !== parsed.category)
      || (current.tallerTipo && parsed.tallerTipo && current.tallerTipo !== parsed.tallerTipo)
      || (current.vehicle && parsed.vehicleId && current.vehicle !== parsed.vehicleId)
      || (current.photo && args.photo && args.photo !== current.photo))) {
      const original = review(current, vehicles, tarifas);
      return { ...original, text: "Hay un gasto abierto con datos distintos. Guarda o descarta ese gasto y vuelve a enviar el nuevo.\n" + original.text };
    }
    if (parsed.problem) feedback = parsed.problem;
    else {
      if (parsed.amount !== undefined && Number.isSafeInteger(parsed.amount) && parsed.amount > 0) {
        draft.amount = parsed.amount;
        draft.amountFromReceipt = false;
      }
      if (parsed.days !== undefined && Number.isSafeInteger(parsed.days) && parsed.days >= 1 && parsed.days <= 60) {
        draft.days = parsed.days;
      }
      if (parsed.category) draft.category = parsed.category;
      if (parsed.tallerTipo) draft.tallerTipo = parsed.tallerTipo;
      if (validKm(parsed.kilometraje)) draft.kilometraje = parsed.kilometraje;
      if (validKm(parsed.proximoKm)) draft.proximoKm = parsed.proximoKm;
      if (draft.kilometraje !== undefined && draft.proximoKm !== undefined && draft.proximoKm <= draft.kilometraje) {
        draft.proximoKm = undefined;
        feedback = "El próximo cambio debe ser mayor al kilometraje actual.";
      }
      if (parsed.vehicleId) draft.vehicle = vehicles.find(v => v._id === parsed.vehicleId)?._id;
      if (parsed.date && validDay(parsed.date)) {
        draft.day = parsed.date;
        draft.dateSource = "text";
      }
      candidates = parsed.vehicleCandidates;
      if (candidates.length > 1) draft.vehicle = undefined;
      applyComisionAmount(draft, tarifas);
    }
    if (args.text.trim() && !feedback) draft.notes = [draft.notes, args.text.trim()].filter(Boolean).join("\n").slice(-3500);
    if (args.photo) {
      draft.photo = args.photo;
      const amount = args.receipt?.amount;
      if (draft.amount === undefined && amount !== undefined && amount > 0 && Number.isSafeInteger(amount)) {
        draft.amount = amount;
        draft.amountFromReceipt = true;
      }
      const day = args.receipt?.day;
      if (draft.dateSource === "default" && day && validDay(day)) {
        draft.day = day;
        draft.dateSource = "receipt";
      }
      if (draft.amount === undefined) feedback = [feedback, "Boleta adjunta. Escribe el monto en pesos."].filter(Boolean).join("\n");
    }
  }
  if (current) await ctx.db.replace("telegramDrafts", current._id, draft);
  else await ctx.db.insert("telegramDrafts", draft);
  const response = review(draft, vehicles, tarifas, candidates, args.day);
  return feedback ? {...response, text: feedback + "\n" + response.text} : response;
}

export const consume = internalMutation({
  args: input, returns: telegramReply,
  handler: async (ctx, args): Promise<Reply> => {
    if (!validDay(args.day)) throw new Error("Fecha inválida");
    const previous = await getUpdate(ctx, args.update);
    if (previous) {
      if (args.photo && previous.receivedPhoto !== args.photo) await ctx.storage.delete(args.photo);
      return previous.user === args.user ? previous.reply : { text: unauthorized };
    }
    const driver = await getDriver(ctx, args.user);
    const reply = driver ? await process(ctx, args, driver) : await linkDriver(ctx, args.user, args.text);
    if (args.photo) {
      const draft = await ctx.db.query("telegramDrafts").withIndex("by_user", q => q.eq("user", args.user)).unique();
      if (draft?.photo !== args.photo) await ctx.storage.delete(args.photo);
    }
    await ctx.db.insert("telegramUpdates", { user: args.user, update: args.update, reply, receivedPhoto: args.photo });
    return reply;
  },
});
