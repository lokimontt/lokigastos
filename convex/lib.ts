import { v } from "convex/values";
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
    throw new Error(`Fecha inválida: "${fecha}" (se espera YYYY-MM-DD)`);
  }
  const [y, m, d] = fecha.split("-").map(Number);
  const ts = Date.UTC(y, m - 1, d);
  if (Number.isNaN(ts)) throw new Error(`Fecha inválida: "${fecha}"`);
  return ts;
}

/** dias = max(1, round((termino - inicio) / 1 día)) */
export function calcularDias(inicio: string, termino: string): number {
  const ini = parseFechaUTC(inicio);
  const fin = parseFechaUTC(termino);
  if (fin < ini) {
    throw new Error("La fecha de término no puede ser anterior al inicio");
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
  if (!vehiculo) throw new Error("Vehículo no encontrado");
  return vehiculo;
}

export async function getDuenoOrThrow(
  ctx: QueryCtx | MutationCtx,
  id: Id<"duenos">,
): Promise<Doc<"duenos">> {
  const dueno = await ctx.db.get("duenos", id);
  if (!dueno) throw new Error("Dueño no encontrado");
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

export type Rol = "admin" | "gastos" | "taller";
export type Usuario = { nombre: string; rol: Rol };

export const rolValidator = v.union(
  v.literal("admin"),
  v.literal("gastos"),
  v.literal("taller"),
);

const ROLES_USUARIO: readonly Rol[] = ["gastos", "taller"];

/**
 * Lee los usuarios extra de APP_USERS (JSON: [{"nombre","rol","pin"}]).
 * Nunca lanza: JSON inválido ⇒ sin usuarios extra. Ignora entradas mal formadas,
 * con PIN vacío, con PIN igual a APP_PIN o repetido.
 */
export function usuariosExtra(): Array<Usuario & { pin: string }> {
  const raw = process.env.APP_USERS;
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const adminPin = process.env.APP_PIN;
  const vistos = new Set<string>();
  const out: Array<Usuario & { pin: string }> = [];
  for (const entry of parsed as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { nombre, rol, pin } = entry as Record<string, unknown>;
    if (typeof pin !== "string" || pin === "") continue;
    if (typeof nombre !== "string" || nombre.trim() === "") continue;
    if (typeof rol !== "string" || !(ROLES_USUARIO as readonly string[]).includes(rol)) continue;
    if (pin === adminPin || vistos.has(pin)) continue;
    vistos.add(pin);
    out.push({ nombre: nombre.trim(), rol: rol as Rol, pin });
  }
  return out;
}

/**
 * Usuario dueño del PIN, o null si no coincide con ninguno. No lanza.
 * Sin APP_PIN la app está cerrada para todos (también para APP_USERS).
 */
export function usuarioDePin(pin: string): Usuario | null {
  const adminPin = process.env.APP_PIN;
  if (!pin || !adminPin) return null;
  if (pin === adminPin) return { nombre: "Administrador", rol: "admin" };
  const u = usuariosExtra().find((x) => x.pin === pin);
  return u ? { nombre: u.nombre, rol: u.rol } : null;
}

/**
 * Verifica el PIN (APP_PIN = admin, APP_USERS = usuarios con rol).
 * El admin siempre pasa; otro usuario solo si su rol está en `roles`.
 * `requirePin(pin)` sin roles = solo admin. No usa ctx, sirve en queries y mutations.
 */
export function requirePin(pin: string, ...roles: Rol[]): Usuario {
  if (!process.env.APP_PIN) throw new Error("APP_PIN no configurado");
  const usuario = usuarioDePin(pin);
  if (!usuario) throw new Error("PIN incorrecto");
  if (usuario.rol !== "admin" && !roles.includes(usuario.rol)) {
    throw new Error("Sin permiso para esta sección");
  }
  return usuario;
}
