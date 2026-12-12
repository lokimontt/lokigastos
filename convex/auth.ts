import { query } from "./_generated/server";
import { v } from "convex/values";
import { pinValido } from "./lib";

/** Devuelve true si el PIN es el PIN compartido (APP_PIN). No lanza. */
export const verificarPin = query({
  args: { pin: v.string() },
  returns: v.boolean(),
  handler: async (_ctx, { pin }) => {
    return pinValido(pin);
  },
});

/**
 * @deprecated Ya no hay roles: la app usa `verificarPin`. Se mantiene para la
 * versión anterior de la app (en caché) mientras se despliega: con el PIN
 * válido responde como administrador (ve todo). Se puede borrar después.
 */
export const sesion = query({
  args: { pin: v.string() },
  returns: v.union(v.null(), v.object({ nombre: v.string(), rol: v.literal("admin") })),
  handler: async (_ctx, { pin }) => {
    return pinValido(pin) ? { nombre: "", rol: "admin" as const } : null;
  },
});
