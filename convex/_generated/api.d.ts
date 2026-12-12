/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as arriendos from "../arriendos.js";
import type * as auth from "../auth.js";
import type * as cobros from "../cobros.js";
import type * as config from "../config.js";
import type * as crons from "../crons.js";
import type * as duenos from "../duenos.js";
import type * as fotosRetention from "../fotosRetention.js";
import type * as gastos from "../gastos.js";
import type * as googleVision from "../googleVision.js";
import type * as http from "../http.js";
import type * as lib from "../lib.js";
import type * as mantenciones from "../mantenciones.js";
import type * as pagos from "../pagos.js";
import type * as personas from "../personas.js";
import type * as receiptOcr from "../receiptOcr.js";
import type * as reportes from "../reportes.js";
import type * as seed from "../seed.js";
import type * as telegramParse from "../telegramParse.js";
import type * as telegramState from "../telegramState.js";
import type * as vehiculos from "../vehiculos.js";
import type * as vencimientos from "../vencimientos.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  arriendos: typeof arriendos;
  auth: typeof auth;
  cobros: typeof cobros;
  config: typeof config;
  crons: typeof crons;
  duenos: typeof duenos;
  fotosRetention: typeof fotosRetention;
  gastos: typeof gastos;
  googleVision: typeof googleVision;
  http: typeof http;
  lib: typeof lib;
  mantenciones: typeof mantenciones;
  pagos: typeof pagos;
  personas: typeof personas;
  receiptOcr: typeof receiptOcr;
  reportes: typeof reportes;
  seed: typeof seed;
  telegramParse: typeof telegramParse;
  telegramState: typeof telegramState;
  vehiculos: typeof vehiculos;
  vencimientos: typeof vencimientos;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
