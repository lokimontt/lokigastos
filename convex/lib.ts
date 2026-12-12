import { ConvexError, v } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";

export const DEFAULT_TARIFA_DIA = 5000;
export const DEFAULT_TARIFA_LAVADO = 10000;
export const CONFIG_KEY = "default";

export const tarifasValidator = v.object({
  tarifaDia: v.number(),
  tarifaLavado: v.number(),
});

/** Parsea YYYY-MM-DD como UTC (evita desfases por zona horaria). */
export function parseFechaUTC(fecha: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    throw new ConvexError(`Fecha inválida: "${fecha}" (se espera YYYY-MM-DD)`);
  }
  const [y, m, d] = fecha.split("-").map(Number);
  const ts = Date.UTC(y, m - 1, d);
  if (Number.isNaN(ts)) throw new ConvexError(`Fecha inválida: "${fecha}"`);
  return ts;
}

/** dias = max(1, round((termino - inicio) / 1 día)) */
export function calcularDias(inicio: string, termino: string): number {
  const ini = parseFechaUTC(inicio);
  const fin = parseFechaUTC(termino);
  if (fin < ini) {
    throw new ConvexError("La fecha de término no puede ser anterior al inicio");
  }
  return Math.max(1, Math.round((fin - ini) / 86400000));
}

/** Fecha de hoy (YYYY-MM-DD) en Chile. Solo en mutations/actions (lee el reloj). */
export function hoyChile(now: number = Date.now()): string {
  try {
    const s = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Santiago",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  } catch {
    // Sin datos de zona horaria: cae a UTC
  }
  return new Date(now).toISOString().slice(0, 10);
}

/** mes = YYYY-MM de una fecha YYYY-MM-DD */
export function mesDe(fecha: string): string {
  parseFechaUTC(fecha); // valida
  return fecha.slice(0, 7);
}

export function normalizarPatente(patente: string): string {
  return patente.replace(/[\s-]+/g, "").toUpperCase();
}

export async function getTarifas(
  ctx: QueryCtx | MutationCtx,
): Promise<{ tarifaDia: number; tarifaLavado: number }> {
  const cfg = await ctx.db
    .query("config")
    .withIndex("by_key", (q) => q.eq("key", CONFIG_KEY))
    .unique();
  return {
    tarifaDia: cfg?.tarifaDia ?? DEFAULT_TARIFA_DIA,
    tarifaLavado: cfg?.tarifaLavado ?? DEFAULT_TARIFA_LAVADO,
  };
}

export async function getVehiculoOrThrow(
  ctx: QueryCtx | MutationCtx,
  id: Id<"vehiculos">,
): Promise<Doc<"vehiculos">> {
  const vehiculo = await ctx.db.get("vehiculos", id);
  if (!vehiculo) throw new ConvexError("Vehículo no encontrado");
  return vehiculo;
}

/** Verifica que el arriendo exista y sea del vehículo indicado. */
export async function validarArriendo(
  ctx: QueryCtx | MutationCtx,
  arriendoId: Id<"arriendos">,
  vehiculoId: Id<"vehiculos">,
): Promise<Doc<"arriendos">> {
  const arriendo = await ctx.db.get("arriendos", arriendoId);
  if (!arriendo) throw new ConvexError("Arriendo no encontrado");
  if (arriendo.vehiculoId !== vehiculoId) {
    throw new ConvexError("El arriendo no corresponde al vehículo indicado");
  }
  return arriendo;
}

export async function getDuenoOrThrow(
  ctx: QueryCtx | MutationCtx,
  id: Id<"duenos">,
): Promise<Doc<"duenos">> {
  const dueno = await ctx.db.get("duenos", id);
  if (!dueno) throw new ConvexError("Dueño no encontrado");
  return dueno;
}

/** Carga vehículos + dueños en memoria para enriquecer listados sin N+1. */
export async function cargarVehiculosConDueno(ctx: QueryCtx | MutationCtx) {
  const [vehiculos, duenos] = await Promise.all([
    ctx.db.query("vehiculos").collect(),
    ctx.db.query("duenos").collect(),
  ]);
  const duenosById = new Map<Id<"duenos">, Doc<"duenos">>(
    duenos.map((d) => [d._id, d]),
  );
  const vehiculosById = new Map<
    Id<"vehiculos">,
    Doc<"vehiculos"> & { dueno: Doc<"duenos"> | null }
  >(
    vehiculos.map((veh) => [
      veh._id,
      { ...veh, dueno: duenosById.get(veh.duenoId) ?? null },
    ]),
  );
  return { vehiculos, duenos, duenosById, vehiculosById };
}

/**
 * Args comunes de las mutations: PIN compartido y `actor` = perfil elegido en el
 * dispositivo ("¿Quién eres?"). `actor` solo sirve para registrar quién creó cada
 * cosa (registradoPor); no da ni quita permisos.
 */
export const pinArgs = {
  pin: v.string(),
  actor: v.optional(v.string()),
};

/** Nombre de quien registra (o undefined si no viene). */
export function actorDe(actor: string | undefined): string | undefined {
  return actor?.trim().slice(0, 60) || undefined;
}

/** true si el PIN es el PIN compartido (APP_PIN). No lanza. */
export function pinValido(pin: string): boolean {
  const appPin = process.env.APP_PIN;
  return Boolean(pin) && Boolean(appPin) && pin === appPin;
}

/**
 * Verifica el PIN compartido (APP_PIN). Todos tienen acceso a todo: no hay roles.
 * No usa ctx, sirve en queries y mutations.
 */
export function requirePin(pin: string): void {
  if (!process.env.APP_PIN) throw new ConvexError("APP_PIN no configurado");
  if (!pinValido(pin)) throw new ConvexError("PIN incorrecto");
}

/** Verifica que una foto subida exista en storage antes de asociarla a un registro. */
export async function assertFotoExiste(
  ctx: QueryCtx | MutationCtx,
  fotoId: Id<"_storage">,
) {
  const meta = await ctx.db.system.get("_storage", fotoId);
  if (!meta) throw new ConvexError("La foto no existe en storage");
}

/**
 * Borra una foto del storage si ningún gasto, mantención ni vencimiento la usa. Llamar
 * después de borrar/cambiar el registro dueño (Taller y Gastos comparten boletas).
 */
export async function borrarFotoSiHuerfana(ctx: MutationCtx, fotoId: Id<"_storage">) {
  const [gasto, mantencion, vencimiento] = await Promise.all([
    ctx.db
      .query("gastos")
      .withIndex("by_fotoId", (q) => q.eq("fotoId", fotoId))
      .first(),
    ctx.db
      .query("mantenciones")
      .withIndex("by_fotoId", (q) => q.eq("fotoId", fotoId))
      .first(),
    ctx.db
      .query("vencimientos")
      .withIndex("by_fotoId", (q) => q.eq("fotoId", fotoId))
      .first(),
  ]);
  if (gasto || mantencion || vencimiento) return;
  const meta = await ctx.db.system.get("_storage", fotoId);
  if (meta) await ctx.storage.delete(fotoId);
}
