import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadConvexModule(entryPoint) {
  const bundle = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
  });
  return await import(
    "data:text/javascript;base64," +
      Buffer.from(bundle.outputFiles[0].contents).toString("base64")
  );
}

const lib = await loadConvexModule("convex/lib.ts");
const auth = await loadConvexModule("convex/auth.ts");
const gastos = await loadConvexModule("convex/gastos.ts");
const mantenciones = await loadConvexModule("convex/mantenciones.ts");
const vehiculos = await loadConvexModule("convex/vehiculos.ts");
const vencimientos = await loadConvexModule("convex/vencimientos.ts");
const reportes = await loadConvexModule("convex/reportes.ts");

const ADMIN = "4321";
const VIVIANA = "1234";
const EMILIO = "5678";
const USERS = JSON.stringify([
  { nombre: "Viviana", rol: "gastos", pin: VIVIANA },
  { nombre: "Emilio", rol: "taller", pin: EMILIO },
]);

function setEnv(appPin, appUsers) {
  if (appPin === undefined) delete process.env.APP_PIN;
  else process.env.APP_PIN = appPin;
  if (appUsers === undefined) delete process.env.APP_USERS;
  else process.env.APP_USERS = appUsers;
}

/** ctx con base de datos vacía: alcanza para las queries de listado. */
function emptyCtx() {
  const result = {
    order() {
      return result;
    },
    async take() {
      return [];
    },
    async collect() {
      return [];
    },
    async first() {
      return null;
    },
    async unique() {
      return null;
    },
  };
  const builder = new Proxy({}, { get: () => () => builder });
  return {
    db: {
      query() {
        return {
          ...result,
          withIndex(_name, range) {
            if (range) range(builder);
            return result;
          },
        };
      },
      async get() {
        return null;
      },
    },
    storage: {
      async getUrl() {
        return null;
      },
    },
  };
}

const call = (fn, args) => fn._handler(emptyCtx(), args);
const SIN_PERMISO = /Sin permiso para esta sección/;
const PIN_INCORRECTO = /PIN incorrecto/;

test("usuarioDePin reconoce admin y usuarios de APP_USERS", () => {
  setEnv(ADMIN, USERS);
  assert.deepEqual(lib.usuarioDePin(ADMIN), { nombre: "Administrador", rol: "admin" });
  assert.deepEqual(lib.usuarioDePin(VIVIANA), { nombre: "Viviana", rol: "gastos" });
  assert.deepEqual(lib.usuarioDePin(EMILIO), { nombre: "Emilio", rol: "taller" });
  assert.equal(lib.usuarioDePin("0000"), null);
  assert.equal(lib.usuarioDePin(""), null);
});

test("sin APP_PIN nadie entra, ni siquiera los de APP_USERS", () => {
  setEnv(undefined, USERS);
  assert.equal(lib.usuarioDePin(VIVIANA), null);
  assert.throws(() => lib.requirePin(VIVIANA, "gastos"), /APP_PIN no configurado/);
  setEnv(ADMIN, USERS);
});

test("requirePin: matriz de roles", () => {
  setEnv(ADMIN, USERS);
  // admin siempre pasa, con o sin roles
  assert.equal(lib.requirePin(ADMIN).rol, "admin");
  assert.equal(lib.requirePin(ADMIN, "gastos").rol, "admin");
  assert.equal(lib.requirePin(ADMIN, "taller").rol, "admin");
  // sin roles = solo admin
  assert.throws(() => lib.requirePin(VIVIANA), SIN_PERMISO);
  assert.throws(() => lib.requirePin(EMILIO), SIN_PERMISO);
  // gastos
  assert.deepEqual(lib.requirePin(VIVIANA, "gastos"), { nombre: "Viviana", rol: "gastos" });
  assert.throws(() => lib.requirePin(VIVIANA, "taller"), SIN_PERMISO);
  assert.equal(lib.requirePin(VIVIANA, "gastos", "taller").rol, "gastos");
  // taller
  assert.deepEqual(lib.requirePin(EMILIO, "taller"), { nombre: "Emilio", rol: "taller" });
  assert.throws(() => lib.requirePin(EMILIO, "gastos"), SIN_PERMISO);
  assert.equal(lib.requirePin(EMILIO, "gastos", "taller").rol, "taller");
  // PIN desconocido
  assert.throws(() => lib.requirePin("0000", "gastos", "taller"), PIN_INCORRECTO);
});

test("el error de permiso no contiene 'PIN incorrecto' (no desloguea)", () => {
  setEnv(ADMIN, USERS);
  try {
    lib.requirePin(EMILIO, "gastos");
    assert.fail("debió lanzar");
  } catch (e) {
    assert.ok(!e.message.includes("PIN incorrecto"));
  }
});

test("APP_USERS se lee de forma defensiva", () => {
  for (const raw of [undefined, "", "no es json", "{}", "null", '"x"', "42"]) {
    setEnv(ADMIN, raw);
    assert.deepEqual(lib.usuariosExtra(), [], `APP_USERS=${raw}`);
    assert.equal(lib.usuarioDePin(VIVIANA), null);
    assert.equal(lib.requirePin(ADMIN).rol, "admin");
  }

  setEnv(
    ADMIN,
    JSON.stringify([
      null,
      "texto",
      { nombre: "SinPin", rol: "gastos" },
      { nombre: "PinVacio", rol: "gastos", pin: "" },
      { nombre: "PinNumero", rol: "gastos", pin: 1111 },
      { nombre: "RolMalo", rol: "admin", pin: "2222" },
      { nombre: "RolOtro", rol: "jefe", pin: "3333" },
      { nombre: "", rol: "gastos", pin: "4444" },
      { nombre: "Intruso", rol: "gastos", pin: ADMIN },
      { nombre: "Viviana", rol: "gastos", pin: VIVIANA },
      { nombre: "Duplicado", rol: "taller", pin: VIVIANA },
      { nombre: "Emilio", rol: "taller", pin: EMILIO },
    ]),
  );
  assert.deepEqual(
    lib.usuariosExtra().map((u) => u.nombre),
    ["Viviana", "Emilio"],
  );
  // el PIN de admin sigue siendo admin aunque una entrada lo repita
  assert.equal(lib.usuarioDePin(ADMIN).rol, "admin");
  // el primero gana ante PIN duplicado
  assert.deepEqual(lib.usuarioDePin(VIVIANA), { nombre: "Viviana", rol: "gastos" });
  // rol "admin" en APP_USERS no se acepta
  assert.equal(lib.usuarioDePin("2222"), null);
  assert.equal(lib.usuarioDePin("1111"), null);
});

test("auth.sesion y auth.verificarPin", async () => {
  setEnv(ADMIN, USERS);
  assert.deepEqual(await call(auth.sesion, { pin: ADMIN }), { nombre: "Administrador", rol: "admin" });
  assert.deepEqual(await call(auth.sesion, { pin: VIVIANA }), { nombre: "Viviana", rol: "gastos" });
  assert.deepEqual(await call(auth.sesion, { pin: EMILIO }), { nombre: "Emilio", rol: "taller" });
  assert.equal(await call(auth.sesion, { pin: "0000" }), null);
  assert.equal(await call(auth.verificarPin, { pin: EMILIO }), true);
  assert.equal(await call(auth.verificarPin, { pin: "0000" }), false);

  setEnv(ADMIN, "{roto");
  assert.equal(await call(auth.sesion, { pin: VIVIANA }), null);
  setEnv(undefined, USERS);
  assert.equal(await call(auth.sesion, { pin: ADMIN }), null);
  assert.equal(await call(auth.verificarPin, { pin: ADMIN }), false);
});

test("taller: entra a mantenciones, no a gastos", async () => {
  setEnv(ADMIN, USERS);
  assert.deepEqual(await call(mantenciones.list, { pin: EMILIO }), []);
  await assert.rejects(call(gastos.list, { pin: EMILIO }), SIN_PERMISO);
  await assert.rejects(call(reportes.mesesDisponibles, { pin: EMILIO }), SIN_PERMISO);
});

test("gastos: entra a gastos, no a mantenciones ni vencimientos", async () => {
  setEnv(ADMIN, USERS);
  assert.deepEqual(await call(gastos.list, { pin: VIVIANA }), []);
  await assert.rejects(call(mantenciones.list, { pin: VIVIANA }), SIN_PERMISO);
  await assert.rejects(call(vencimientos.list, { pin: VIVIANA, hoy: "2026-01-01" }), SIN_PERMISO);
});

test("vehiculos.list y vencimientos.alertasResumen: todos los roles", async () => {
  setEnv(ADMIN, USERS);
  for (const pin of [ADMIN, VIVIANA, EMILIO]) {
    assert.deepEqual(await call(vehiculos.list, { pin }), []);
    const alertas = await call(vencimientos.alertasResumen, { pin, hoy: "2026-01-01" });
    assert.equal(alertas.totalAlertas, 0);
  }
  await assert.rejects(call(vehiculos.list, { pin: "0000" }), PIN_INCORRECTO);
});

test("mutations de vehículos: solo gastos y admin", async () => {
  setEnv(ADMIN, USERS);
  await assert.rejects(
    call(vehiculos.create, { pin: EMILIO, patente: "AB1234", modelo: "X", duenoId: "duenos_1" }),
    SIN_PERMISO,
  );
});

test("admin entra a todo", async () => {
  setEnv(ADMIN, USERS);
  assert.deepEqual(await call(gastos.list, { pin: ADMIN }), []);
  assert.deepEqual(await call(mantenciones.list, { pin: ADMIN }), []);
  assert.deepEqual(await call(vehiculos.list, { pin: ADMIN }), []);
  assert.deepEqual(await call(reportes.mesesDisponibles, { pin: ADMIN }), []);
});
