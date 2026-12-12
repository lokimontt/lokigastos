import assert from "node:assert/strict";
import test from "node:test";
import { ConvexError } from "convex/values";
import { fixture, loadConvexModule } from "./convex-fixture.mjs";

/*
 * Correcciones sobre lo ya pagado: eliminar o corregir un efectivo que ya se usó,
 * eliminar o desmarcar un cargo pagado, y errores legibles (ConvexError).
 */

const pagosMod = await loadConvexModule("convex/pagos.ts");
const gastosMod = await loadConvexModule("convex/gastos.ts");
const arriendosMod = await loadConvexModule("convex/arriendos.ts");
const reportesMod = await loadConvexModule("convex/reportes.ts");
const libMod = await loadConvexModule("convex/lib.ts");
const formatMod = await loadConvexModule("src/lib/format.ts");

const PIN = "4321";
process.env.APP_PIN = PIN;

async function setup() {
  const f = fixture();
  const carlos = await f.db.insert("duenos", { nombre: "Carlos", activo: true });
  const veh1 = await f.db.insert("vehiculos", { patente: "ABCD11", duenoId: carlos, activo: true });
  const veh2 = await f.db.insert("vehiculos", { patente: "EFGH22", duenoId: carlos, activo: true });
  const call = (fn, args = {}) => fn._handler(f.ctx, { pin: PIN, ...args });
  const arriendo = (vehiculoId, inicio, comisionDias, extra = {}) =>
    f.db.insert("arriendos", {
      vehiculoId, inicio, termino: inicio, dias: comisionDias / 5000, comisionDias, lavado: 0,
      mes: inicio.slice(0, 7), pagado: false, ...extra,
    });
  const gasto = (vehiculoId, categoria, monto, fecha, extra = {}) =>
    f.db.insert("gastos", { vehiculoId, categoria, monto, fecha, mes: fecha.slice(0, 7), pagado: false, ...extra });
  const efectivo = (vehiculoId, monto, fecha, extra = {}) =>
    call(gastosMod.create, { vehiculoId, categoria: "efectivo", monto, fecha, ...extra });
  const pagosRows = () => [...f.table("pagos").values()];
  const saldo = async (nombre = "Viviana") =>
    (await call(reportesMod.pendientes)).porPersona.find((p) => p.nombre === nombre)?.saldo ?? 0;
  const pagado = async (tabla, id) => (await f.db.get(tabla, id)).pagado;
  return { ...f, f, carlos, veh1, veh2, call, arriendo, gasto, efectivo, pagosRows, saldo, pagado };
}

test("eliminar un efectivo usado en parte (caso del dueño): sus cargos vuelven a pendiente y la fila automática se va", async () => {
  const { call, veh1, veh2, arriendo, gasto, efectivo, pagosRows, saldo, pagado } = await setup();
  const a1 = await arriendo(veh1, "2026-12-01", 40000);
  const g1 = await gasto(veh2, "bencina", 20000, "2026-12-02");
  const ef = await efectivo(veh1, 300000, "2026-12-03");
  const usado = await call(gastosMod.list).then((l) => l.find((g) => g._id === ef));
  assert.deepEqual([usado.aplicado, usado.monto, usado.pagado], [60000, 300000, false]);
  assert.equal(await pagado("arriendos", a1), true);
  assert.equal(await pagado("gastos", g1), true);
  assert.equal(pagosRows().length, 1);

  await call(gastosMod.remove, { id: ef });
  assert.equal(await call(gastosMod.list).then((l) => l.find((g) => g._id === ef)), undefined);
  assert.equal(await pagado("arriendos", a1), false);
  assert.equal(await pagado("gastos", g1), false);
  assert.deepEqual(pagosRows(), []);
  assert.equal(await saldo(), 60000);
});

test("eliminar un efectivo que pagó todo y cuyo sobrante se entregó al dueño: se van la fila automática y la entrega", async () => {
  const { call, carlos, veh1, arriendo, efectivo, pagosRows, saldo, pagado } = await setup();
  const a1 = await arriendo(veh1, "2026-12-01", 30000);
  const ef = await efectivo(veh1, 50000, "2026-12-02");
  assert.equal(await call(pagosMod.entregarEfectivo, { persona: "Viviana", duenoId: carlos }), 20000);
  assert.deepEqual(pagosRows().map((p) => p.tipo).sort(), ["efectivo", "entrega"]);

  await call(gastosMod.remove, { id: ef });
  assert.deepEqual(pagosRows(), []);
  assert.equal(await pagado("arriendos", a1), false);
  assert.equal(await saldo(), 30000);
  assert.equal((await call(reportesMod.pendientes)).totalEntregar, 0);
});

test("eliminar un efectivo incluido en una entrega con otro efectivo: la entrega queda solo con el otro", async () => {
  const { call, f, carlos, veh1, veh2, efectivo, pagosRows } = await setup();
  const ef1 = await efectivo(veh1, 7000, "2026-12-01");
  const ef2 = await efectivo(veh2, 3000, "2026-12-02");
  assert.equal(await call(pagosMod.entregarEfectivo, { persona: "Viviana", duenoId: carlos }), 10000);

  await call(gastosMod.remove, { id: ef1 });
  const [entrega] = pagosRows();
  assert.equal(entrega.tipo, "entrega");
  assert.equal(entrega.monto, 3000);
  assert.deepEqual(entrega.consumos, [{ tipo: "gasto", id: ef2, monto: 3000 }]);
  const otro = await f.db.get("gastos", ef2);
  assert.deepEqual([otro.aplicado, otro.pagado], [3000, true]);
  assert.equal((await call(reportesMod.pendientes)).totalEntregar, 0);
});

test("eliminar un efectivo descontado en una transferencia: los cargos siguen pagados y solo se quita ese consumo", async () => {
  const { call, veh1, veh2, arriendo, gasto, efectivo, pagosRows, saldo, pagado } = await setup();
  const a1 = await arriendo(veh1, "2026-12-01", 20000);
  const g1 = await gasto(veh2, "bencina", 10000, "2026-12-02");
  const ef = await efectivo(veh1, 5000, "2026-12-03"); // no alcanza para ningún cargo
  await call(pagosMod.pagarPersona, { persona: "Viviana" });
  const [antes] = pagosRows();
  assert.deepEqual([antes.tipo, antes.monto, antes.consumos.length], ["transferencia", 25000, 1]);

  await call(gastosMod.remove, { id: ef });
  const [row] = pagosRows();
  assert.equal(row._id, antes._id);
  assert.equal(row.monto, 25000, "lo transferido no cambia");
  assert.deepEqual(row.consumos, []);
  assert.deepEqual(row.arriendoIds, [a1]);
  assert.deepEqual(row.gastoIds, [g1]);
  assert.equal(await pagado("arriendos", a1), true);
  assert.equal(await pagado("gastos", g1), true);
  assert.equal(await saldo(), 0);
});

test("corregir el monto de un efectivo usado por debajo de lo aplicado: se rehace la conciliación con el monto nuevo", async () => {
  const { call, f, veh1, arriendo, efectivo, pagosRows, saldo, pagado } = await setup();
  const a1 = await arriendo(veh1, "2026-12-01", 20000);
  const a2 = await arriendo(veh1, "2026-12-02", 15000);
  const ef = await efectivo(veh1, 50000, "2026-12-03");
  assert.equal((await f.db.get("gastos", ef)).aplicado, 35000);

  await call(gastosMod.update, { id: ef, monto: 25000 });
  const g = await f.db.get("gastos", ef);
  assert.deepEqual([g.monto, g.aplicado, g.pagado], [25000, 20000, false]);
  assert.equal(await pagado("arriendos", a1), true);
  assert.equal(await pagado("arriendos", a2), false, "15.000 no caben en los 5.000 que quedan");
  const rows = pagosRows();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].tipo, rows[0].monto, rows[0].arriendoIds], ["efectivo", 20000, [a1]]);
  assert.equal(await saldo(), 15000 - 5000);

  // Ya no era efectivo sino un gasto: lo que pagó vuelve a pendiente y pasa a ser un cargo
  await call(gastosMod.update, { id: ef, categoria: "bencina" });
  const cargo = await f.db.get("gastos", ef);
  assert.deepEqual([cargo.categoria, cargo.aplicado, cargo.pagado], ["bencina", undefined, false]);
  assert.equal(await pagado("arriendos", a1), false);
  assert.deepEqual(pagosRows(), []);
  assert.equal(await saldo(), 20000 + 15000 + 25000);
});

test("eliminar un cargo que pagó un efectivo automático: el crédito vuelve y paga otro cargo que ahora cabe", async () => {
  const { call, f, veh1, veh2, arriendo, gasto, efectivo, pagosRows, saldo, pagado } = await setup();
  const a1 = await arriendo(veh1, "2026-12-01", 20000);
  const a2 = await arriendo(veh1, "2026-12-02", 22000);
  const g1 = await gasto(veh2, "pasajes", 8000, "2026-12-03");
  const ef = await efectivo(veh1, 30000, "2026-12-04");
  // 30.000: paga a1 (20.000), salta a2 (22.000), paga g1 (8.000)
  assert.equal(await pagado("arriendos", a2), false);
  const [auto] = pagosRows();
  assert.deepEqual([auto.monto, auto.arriendoIds, auto.gastoIds], [28000, [a1], [g1]]);

  await call(arriendosMod.remove, { id: a1 });
  assert.equal(await f.db.get("arriendos", a1), null);
  const filas = pagosRows();
  const vieja = filas.find((p) => p._id === auto._id);
  assert.deepEqual([vieja.monto, vieja.arriendoIds, vieja.gastoIds], [8000, [], [g1]]);
  assert.deepEqual(vieja.consumos, [{ tipo: "gasto", id: ef, monto: 8000 }]);
  const nueva = filas.find((p) => p._id !== auto._id);
  assert.deepEqual([nueva.tipo, nueva.monto, nueva.arriendoIds], ["efectivo", 22000, [a2]]);
  assert.equal(await pagado("arriendos", a2), true);
  const efDoc = await f.db.get("gastos", ef);
  assert.deepEqual([efDoc.aplicado, efDoc.pagado], [30000, true]);
  assert.equal(await saldo(), 0);

  // Eliminar el último cargo de una fila automática la borra y devuelve el resto
  await call(gastosMod.remove, { id: g1 });
  assert.equal(pagosRows().some((p) => p._id === auto._id), false);
  assert.equal((await f.db.get("gastos", ef)).aplicado, 22000);
  assert.equal(await saldo(), -8000, "le quedan 8.000 de efectivo a favor");
});

test("eliminar un cargo pagado por transferencia: sale de la fila y lo transferido no cambia", async () => {
  const { call, veh1, veh2, arriendo, gasto, pagosRows, saldo } = await setup();
  const a1 = await arriendo(veh1, "2026-12-01", 20000);
  const g1 = await gasto(veh2, "bencina", 10000, "2026-12-02");
  await call(pagosMod.pagarPersona, { persona: "Viviana" });
  await call(gastosMod.remove, { id: g1 });
  const [row] = pagosRows();
  assert.deepEqual([row.monto, row.arriendoIds, row.gastoIds], [30000, [a1], []]);
  assert.equal(await saldo(), 0);
});

test("desmarcar un cargo pagado por transferencia: sale de la fila, baja lo transferido y lo pagado con crédito vuelve", async () => {
  const { call, f, veh1, veh2, arriendo, gasto, efectivo, pagosRows, saldo, pagado } = await setup();
  const a1 = await arriendo(veh1, "2026-12-01", 20000);
  const g1 = await gasto(veh2, "bencina", 8000, "2026-12-02");
  const ef = await efectivo(veh1, 5000, "2026-12-03");
  await call(pagosMod.pagarPersona, { persona: "Viviana" });
  const lista = await call(gastosMod.list);
  assert.equal(lista.find((g) => g._id === g1).cerradoPor, "transferencia");
  assert.equal((await call(arriendosMod.list)).find((a) => a._id === a1).cerradoPor, "transferencia");

  await call(gastosMod.update, { id: g1, pagado: false });
  assert.equal(await pagado("gastos", g1), false);
  let [row] = pagosRows();
  assert.deepEqual([row.monto, row.gastoIds, row.arriendoIds], [23000 - 8000, [], [a1]]);
  assert.equal(await saldo(), 8000);
  assert.equal((await call(gastosMod.list)).find((g) => g._id === g1).cerradoPor, null);

  // 20.000 > 15.000 transferidos: 5.000 se pagaron con el efectivo, que vuelve a estar a favor
  await call(arriendosMod.update, { id: a1, pagado: false });
  assert.deepEqual(pagosRows(), []);
  const efDoc = await f.db.get("gastos", ef);
  assert.deepEqual([efDoc.aplicado, efDoc.pagado], [undefined, false]);
  assert.equal(await saldo(), 20000 + 8000 - 5000);
});

test("desmarcar un cargo que pagó un efectivo automático se rechaza con un mensaje claro; la lista lo indica", async () => {
  const { call, veh1, arriendo, gasto, efectivo, pagado } = await setup();
  const a1 = await arriendo(veh1, "2026-12-01", 20000);
  const g1 = await gasto(veh1, "bencina", 5000, "2026-12-02");
  const manual = await gasto(veh1, "pasajes", 1000, "2026-12-02", { pagado: true });
  await efectivo(veh1, 30000, "2026-12-03", { pagador: "Ana" });
  await efectivo(veh1, 30000, "2026-12-03");
  const msg = "Se pagó con efectivo que recibió Viviana. Para cambiarlo, elimina o corrige ese efectivo.";
  for (const intento of [
    () => call(arriendosMod.update, { id: a1, pagado: false }),
    () => call(gastosMod.update, { id: g1, pagado: false }),
  ]) {
    await assert.rejects(intento, (err) => {
      assert.equal(err.name, "ConvexError");
      assert.equal(err.data, msg);
      return true;
    });
  }
  assert.equal(await pagado("arriendos", a1), true);
  const lista = await call(gastosMod.list);
  const por = (id) => lista.find((g) => g._id === id).cerradoPor;
  assert.equal(por(g1), "efectivo");
  assert.equal(por(manual), "manual");
  assert.equal(lista.find((g) => g.categoria === "efectivo").cerradoPor, null);
  assert.equal((await call(arriendosMod.list)).find((a) => a._id === a1).cerradoPor, "efectivo");
});

test("los errores para el usuario son ConvexError con el texto en data (visibles en producción)", async () => {
  const { call, veh1 } = await setup();
  const esConvexError = (texto) => (err) => {
    assert.equal(err.name, "ConvexError");
    assert.equal(typeof err.data, "string");
    assert.equal(err.data, texto);
    assert.match(err.message, new RegExp(texto)); // los tests que miran el mensaje siguen sirviendo
    return true;
  };
  await assert.rejects(call(gastosMod.remove, { id: "gastos_999" }), esConvexError("Gasto no encontrado"));
  await assert.rejects(
    call(gastosMod.create, { vehiculoId: veh1, categoria: "bencina", monto: -1, fecha: "2026-12-01" }),
    esConvexError("El monto debe ser un entero en CLP mayor o igual a 0"),
  );
  await assert.rejects(call(pagosMod.deshacer, { id: "pagos_999" }), esConvexError("Pago no encontrado"));
  assert.throws(() => libMod.requirePin("0000"), esConvexError("PIN incorrecto"));
  delete process.env.APP_PIN;
  try {
    assert.throws(() => libMod.requirePin(PIN), esConvexError("APP_PIN no configurado"));
  } finally {
    process.env.APP_PIN = PIN;
  }
});

test("errMsg: texto del ConvexError, sin ruido de Convex y un mensaje amable para el Server Error de producción", () => {
  const { errMsg, esErrorDePin } = formatMod;
  const conData = new ConvexError("Se pagó con efectivo que recibió Viviana.");
  conData.message = "[CONVEX M(gastos:update)] [Request ID: 1a2b] Server Error";
  assert.equal(errMsg(conData), "Se pagó con efectivo que recibió Viviana.");
  assert.equal(
    errMsg(new Error("[CONVEX M(gastos:remove)] [Request ID: 9f8e7d] Server Error")),
    "No se pudo completar. Intenta de nuevo.",
  );
  assert.equal(
    errMsg(new Error("[CONVEX M(gastos:remove)] [Request ID: 9f8e7d] Server Error\n  Called by client")),
    "No se pudo completar. Intenta de nuevo.",
  );
  assert.equal(
    errMsg(new Error("[CONVEX M(gastos:remove)] [Request ID: abc] Uncaught Error: Gasto no encontrado\n    at handler (../convex/gastos.ts:10:1)")),
    "Gasto no encontrado",
  );
  assert.equal(errMsg(new Error("Uncaught ConvexError: Mes inválido")), "Mes inválido");
  assert.equal(errMsg("texto"), "texto");

  const pin = new ConvexError("PIN incorrecto");
  pin.message = "[CONVEX Q(gastos:list)] [Request ID: x] Server Error";
  assert.equal(esErrorDePin(pin), true);
  assert.equal(esErrorDePin(new Error("Uncaught Error: APP_PIN no configurado")), true);
  assert.equal(esErrorDePin(new Error("Server Error")), false);
});
