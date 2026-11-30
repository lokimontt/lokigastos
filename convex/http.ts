import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

import { readReceipt, type ReceiptFields } from "./googleVision";

const http = httpRouter();
const ok = () => new Response("OK");
const maxPhoto = 6 * 1024 * 1024;
const minPhotoDim = 800;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function photoArea(photo: Record<string, unknown>): number {
  return (Number(photo.width) || 0) * (Number(photo.height) || 0);
}

/**
 * Selects the optimal Telegram PhotoSize candidate:
 * - Ignores entries without a string `file_id` or larger than `maxBytes`.
 * - Among legible candidates (max(width, height) >= 800), picks the smallest
 *   by pixel area (tie-breaking by smallest `file_size`) to save storage while
 *   keeping receipts readable for OCR.
 * - Otherwise falls back to the largest valid candidate.
 */
export function pickOptimalPhoto(
  photos: Record<string, unknown>[],
  maxBytes = maxPhoto,
): Record<string, unknown> | undefined {
  const valid = photos.filter(
    (p) => typeof p.file_id === "string" && !(Number(p.file_size) > maxBytes),
  );
  if (!valid.length) return undefined;

  const legible = valid.filter(
    (p) => Math.max(Number(p.width) || 0, Number(p.height) || 0) >= minPhotoDim,
  );
  if (legible.length) {
    return legible.sort((a, b) => {
      const areaDiff = photoArea(a) - photoArea(b);
      if (areaDiff !== 0) return areaDiff;
      const sa = Number(a.file_size) || Infinity;
      const sb = Number(b.file_size) || Infinity;
      return sa === sb ? 0 : sa - sb;
    })[0];
  }

  return valid.sort((a, b) => {
    const areaDiff = photoArea(b) - photoArea(a);
    if (areaDiff !== 0) return areaDiff;
    return (Number(b.file_size) || 0) - (Number(a.file_size) || 0);
  })[0];
}

async function telegram(token: string, method: string, body: object) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => { throw new Error("Telegram no está disponible"); });
  // A blocked bot or deleted chat cannot receive a retry.
  if (method === "sendMessage" && (res.status === 403 || res.status === 400)) return {};
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  const data = record(await res.json());
  if (!data.ok) throw new Error(`${method}: solicitud rechazada`);
  return record(data.result);
}

async function downloadPhoto(token: string, id: string) {
  const file = await telegram(token, "getFile", { file_id: id });
  if (typeof file.file_path !== "string" || !/^photos\/[\w.-]+$/.test(file.file_path)) {
    throw new Error("Ruta de foto inválida");
  }
  if (Number(file.file_size) > maxPhoto) return null;
  const res = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`)
    .catch(() => { throw new Error("Error de red al descargar la foto"); });
  if (!res.ok) throw new Error("No se pudo recuperar la foto");
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > maxPhoto) return null;
  return new Blob([bytes], { type: "image/jpeg" });
}

http.route({ path: "/telegram", method: "POST", handler: httpAction(async (ctx, request) => {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!secret || !token) return new Response("Bot sin configurar", { status: 503 });
  if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
    return new Response("Prohibido", { status: 403 });
  }
  const update = record(await request.json());
  if (typeof update.update_id !== "number" || !Number.isSafeInteger(update.update_id)) return ok();
  const callback = record(update.callback_query);
  const message = record(callback.message ?? update.message);
  const chat = record(message.chat);
  const from = record(callback.from ?? message.from);
  if (chat.type !== "private" || from.is_bot || typeof from.id !== "number" || from.id !== chat.id) return ok();
  const user = String(from.id);
  const send = (text: string, buttons?: {label:string;data:string}[][]) =>
    telegram(token, "sendMessage", {
      chat_id: user, text, ...(buttons?.length ? { reply_markup: { inline_keyboard:
        buttons.map(row => row.map(b => ({ text: b.label, callback_data: b.data }))) } } : {}),
    });
  if (typeof callback.id === "string") {
    await telegram(token, "answerCallbackQuery", { callback_query_id: callback.id }).catch(() => undefined);
  }
  const meta = { user, update: update.update_id };
  const { authorized, reply } = await ctx.runQuery(internal.telegramState.inspect, meta);
  if (reply) {
    await send(reply.text, reply.buttons);
    return ok();
  }
  const text = String(message.caption ?? message.text ?? "").slice(0, 4096);
  const photos = Array.isArray(message.photo) ? message.photo.map(record) : [];
  let photo: Id<"_storage"> | undefined;
  let receipt: ReceiptFields | undefined;
  if (authorized && photos.length && !callback.id) {
    const size = pickOptimalPhoto(photos);
    const blob = size ? await downloadPhoto(token, String(size.file_id)) : null;
    if (!blob) { await send("La foto es muy grande. Envía una versión más pequeña."); return ok(); }
    photo = await ctx.storage.store(blob);
    receipt = await readReceipt(blob);
  }
  if (authorized && !text && !photo && !callback.id) {
    await send("Envía el gasto como texto o foto. Para dictarlo, usa el micrófono del teclado del celular.");
    return ok();
  }
  const date = new Date(typeof message.date === "number" ? message.date * 1000 : Date.now());
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Santiago" }).format(date);
  const result = await ctx.runMutation(internal.telegramState.consume, {
    ...meta, text, day, ...(photo ? {photo} : {}), ...(receipt ? {receipt} : {}),
    ...(typeof message.message_id === "number" ? {messageId:message.message_id} : {}),
    ...(typeof callback.data === "string" ? {callback:callback.data} : {}),
  });
  await send(result.text, result.buttons);
  return ok();
}) });
export default http;
