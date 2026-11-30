import { v, type Infer } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { telegramReply } from "./schema";
import { parseExpense, type Categoria } from "./telegramParse";

type Reply = Infer<typeof telegramReply>;
type Driver = Doc<"telegramDrivers">;
type Draft = Omit<Doc<"telegramDrafts">, "_creationTime" | "_id">;
type Button = { label: string; data: string };
type Vehicle = Doc<"vehiculos">;
type Reader = MutationCtx | QueryCtx;

const categoryLabels: Record<Categoria, string> = {
  pasajes: "Pasajes", estacionamiento: "Estacionamiento", bencina: "Bencina",
  uber: "Uber", alimentacion: "Alimentación", aceite: "Aceite",
  cambio_aceite: "Cambio de aceite", mantencion: "Mantención", otros: "Otros",
};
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
const welcome = "Envía un gasto por vez. Por ejemplo: «Bencina 15000, patente VLWJ29». Puedes adjuntar la boleta antes de confirmar.";
const unauthorized = "Para registrar gastos necesitas el enlace de invitación de la empresa.";
function validDay(day: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return false;
  const date = new Date(day + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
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

function review(draft: Draft, vehicles: Vehicle[], candidates?: string[]): Reply {
  const {revision, category, amount, day, photo} = draft;
  const vehicle = vehicles.find(v => v._id === draft.vehicle);
  const line = [day, vehicle?.patente, category && categoryLabels[category],
    amount !== undefined ? "$" + amount.toLocaleString("es-CL") : undefined,
    photo ? "Con boleta" : "Sin boleta"].filter(Boolean).join(" · ");
  const cancel = [{label: "Descartar", data: `x:${revision}`}];
  let prompt: string;
  let buttons: Button[][];
  if (!vehicle) {
    const choices = candidates?.length ? vehicles.filter(v => candidates.includes(v._id)) : vehicles;
    buttons = rows(choices.slice(0, 20).map(v => ({label: v.patente, data: `v:${revision}:${v.patente}`})));
    prompt = vehicles.length ? "Elige la patente o escríbela." : "Primero registra un vehículo activo en LokiGastos.";
  } else if (!category) {
    buttons = rows(Object.entries(categoryLabels).map(([key, label]) => ({label, data: `c:${revision}:${key}`})));
    prompt = "Elige la categoría.";
  } else if (amount === undefined) {
    buttons = [];
    prompt = "Escribe el monto en pesos.";
  } else {
    buttons = [[{label: "Guardar gasto", data: `s:${revision}`}]];
    prompt = "Revisa el gasto antes de guardarlo.";
  }
  const suggestions = [draft.amountFromReceipt && "monto", draft.dateSource === "receipt" && "fecha"].filter(Boolean);
  const hint = suggestions.length ? "\nLectura de la boleta (" + suggestions.join(" y ") + "). Puedes escribir una corrección antes de guardar." : "";
  return { text: line + hint + "\n" + prompt, buttons: [...buttons, cancel] };
}

async function process(ctx: MutationCtx, args: Input, driver: Driver): Promise<Reply> {
  const current = await ctx.db.query("telegramDrafts").withIndex("by_user", q => q.eq("user", args.user)).unique();
  const vehicles = await ctx.db.query("vehiculos").withIndex("by_activo", q => q.eq("activo", true)).take(500);
  if (/^\/(start|ayuda|help)(?:\s|$)/.test(args.text)) {
    return current ? review(current, vehicles) : { text: welcome };
  }
  if (args.callback && !current) return { text: "Ese gasto ya se cerró. " + welcome };
  const draft: Draft = current ? {
    user: current.user, day: current.day, category: current.category, amount: current.amount,
    amountFromReceipt: current.amountFromReceipt, dateSource: current.dateSource,
    vehicle: current.vehicle, notes: current.notes, photo: current.photo, revision: args.update,
  } : { user: args.user, day: args.day, dateSource: "default", notes: "", revision: args.update };
  let candidates: string[] | undefined;
  let feedback = "";
  if (args.callback && current) {
    const [action, version, value] = args.callback.split(":");
    if (version !== String(current.revision)) {
      const latest = review(current, vehicles);
      return { ...latest, text: "Ese botón corresponde a una versión anterior.\n" + latest.text };
    }
    if (action === "x") {
      if (current.photo) await ctx.storage.delete(current.photo);
      await ctx.db.delete("telegramDrafts", current._id);
      return { text: "Borrador descartado." };
    }
    const vehicle = vehicles.find(v => v._id === current.vehicle);
    if (action === "s" && vehicle && current.amount !== undefined && current.category) {
      await ctx.db.insert("gastos", { vehiculoId: vehicle._id, monto: current.amount, categoria: current.category,
        fecha: current.day, mes: current.day.slice(0, 7), fotoId: current.photo, pagado: false,
        descripcion: current.notes || undefined, senderNombre: driver.name, telegramUser: driver.user });
      await ctx.db.delete("telegramDrafts", current._id);
      return { text: `Gasto guardado: ${vehicle.patente} · ${categoryLabels[current.category]} · $${current.amount.toLocaleString("es-CL")}.` };
    }
    if (action === "v") draft.vehicle = vehicles.find(v => v.patente === value)?._id;
    if (action === "c" && Object.hasOwn(categoryLabels, value)) draft.category = value as Categoria;
  } else {
    const parsed = parseExpense(args.text, vehicles, args.day);
    // Conflicting details often mean the driver has started describing another expense.
    // Keep the first intact, including its receipt, until the driver closes it.
    if (current && ((current.amount !== undefined && !current.amountFromReceipt && parsed.amount !== undefined && parsed.amount !== current.amount)
      || (current.category && parsed.category && current.category !== parsed.category)
      || (current.vehicle && parsed.vehicleId && current.vehicle !== parsed.vehicleId)
      || (current.photo && args.photo && args.photo !== current.photo))) {
      const original = review(current, vehicles);
      return { ...original, text: "Hay un gasto abierto con datos distintos. Guarda o descarta ese gasto y vuelve a enviar el nuevo.\n" + original.text };
    }
    if (parsed.problem) feedback = parsed.problem;
    else {
      if (parsed.amount !== undefined && Number.isSafeInteger(parsed.amount) && parsed.amount > 0) {
        draft.amount = parsed.amount;
        draft.amountFromReceipt = false;
      }
      if (parsed.category) draft.category = parsed.category;
      if (parsed.vehicleId) draft.vehicle = vehicles.find(v => v._id === parsed.vehicleId)?._id;
      if (parsed.date && validDay(parsed.date)) {
        draft.day = parsed.date;
        draft.dateSource = "text";
      }
      candidates = parsed.vehicleCandidates;
      if (candidates.length > 1) draft.vehicle = undefined;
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
  const response = review(draft, vehicles, candidates);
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
