import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { pinArgs, requirePin } from "./lib";

/*
 * Personas del equipo. Sirven para el perfil "¿Quién eres?" del dispositivo
 * (registradoPor) y para elegir quién pagó algo (a quién se le debe). No dan
 * permisos: con el PIN compartido todos ven todo. El nombre es la clave en los
 * registros, por eso no se renombra (solo se desactiva / reactiva).
 */

const MAX_PERSONAS = 200;
export const PERSONAS_INICIALES = ["Viviana", "Emilio"];

const personaValidator = v.object({
  _id: v.id("personas"),
  _creationTime: v.number(),
  nombre: v.string(),
  activo: v.boolean(),
});

const clave = (nombre: string) => nombre.trim().toLocaleLowerCase("es");

async function buscarPorNombre(
  ctx: QueryCtx | MutationCtx,
  nombre: string,
): Promise<Doc<"personas"> | null> {
  const k = clave(nombre);
  const todas = await ctx.db.query("personas").take(MAX_PERSONAS);
  return todas.find((p) => clave(p.nombre) === k) ?? null;
}

/** Activas primero, luego por nombre. */
export const list = query({
  args: { pin: v.string() },
  returns: v.array(personaValidator),
  handler: async (ctx, { pin }) => {
    requirePin(pin);
    const personas = await ctx.db.query("personas").withIndex("by_nombre").take(MAX_PERSONAS);
    return personas.sort(
      (a, b) =>
        Number(b.activo) - Number(a.activo) || a.nombre.localeCompare(b.nombre, "es"),
    );
  },
});

/**
 * Agrega una persona. Rechaza nombres vacíos y repetidos (sin importar
 * mayúsculas); si existía desactivada con ese nombre, la reactiva.
 */
export const create = mutation({
  args: { ...pinArgs, nombre: v.string() },
  returns: v.id("personas"),
  handler: async (ctx, { pin, nombre }) => {
    requirePin(pin);
    const limpio = nombre.trim().replace(/\s+/g, " ");
    if (!limpio) throw new ConvexError("Escribe el nombre de la persona");
    if (limpio.length > 40) throw new ConvexError("El nombre es muy largo (máximo 40 letras)");
    const existente = await buscarPorNombre(ctx, limpio);
    if (existente) {
      if (existente.activo) throw new ConvexError(`Ya existe una persona llamada ${existente.nombre}`);
      await ctx.db.patch("personas", existente._id, { activo: true });
      return existente._id;
    }
    return await ctx.db.insert("personas", { nombre: limpio, activo: true });
  },
});

export const setActivo = mutation({
  args: { ...pinArgs, id: v.id("personas"), activo: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { pin, id, activo }) => {
    requirePin(pin);
    const persona = await ctx.db.get("personas", id);
    if (!persona) throw new ConvexError("Persona no encontrada");
    await ctx.db.patch("personas", id, { activo });
    return null;
  },
});

/**
 * Asegura que existan las personas iniciales (Viviana y Emilio). Idempotente:
 * no duplica ni reactiva. Ejecutar tras el despliegue:
 * `npx convex run personas:seed` (agregar `--prod` en producción).
 */
export const seed = internalMutation({
  args: {},
  returns: v.object({ creadas: v.array(v.string()) }),
  handler: async (ctx) => {
    const creadas: string[] = [];
    for (const nombre of PERSONAS_INICIALES) {
      if (await buscarPorNombre(ctx, nombre)) continue;
      await ctx.db.insert("personas", { nombre, activo: true });
      creadas.push(nombre);
    }
    return { creadas };
  },
});
