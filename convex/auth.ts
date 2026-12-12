import { query } from "./_generated/server";
import { v } from "convex/values";
import { rolValidator, usuarioDePin } from "./lib";

/** Devuelve true si el PIN pertenece a algún usuario (admin o APP_USERS). No lanza. */
export const verificarPin = query({
  args: { pin: v.string() },
  returns: v.boolean(),
  handler: async (_ctx, { pin }) => {
    return usuarioDePin(pin) !== null;
  },
});

/** Usuario dueño del PIN ({nombre, rol}) o null si el PIN no es válido. No lanza. */
export const sesion = query({
  args: { pin: v.string() },
  returns: v.union(v.null(), v.object({ nombre: v.string(), rol: rolValidator })),
  handler: async (_ctx, { pin }) => {
    return usuarioDePin(pin);
  },
});
