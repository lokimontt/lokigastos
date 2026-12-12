import assert from "node:assert/strict";
import test from "node:test";
import { fixture, loadConvexModule } from "./convex-fixture.mjs";

const arriendos = await loadConvexModule("convex/arriendos.ts");
const cobros = await loadConvexModule("convex/cobros.ts");
const gastos = await loadConvexModule("convex/gastos.ts");
const reportes = await loadConvexModule("convex/reportes.ts");

const PIN = "4321";
process.env.APP_PIN = PIN;

/** Dueño con un auto (+ otro auto de otro dueño); `call(fn, args)` agrega el PIN. */
async function setup() {
  const f = fixture();
  const duenoId = await f.db.insert("duenos", { nombre: "Loki", activo: true });
  const otroDueno = await f.db.insert("duenos", { nombre: "María", activo: true });
  const vehiculoId = await f.db.insert("vehiculos", { patente: "ABCD12", duenoId, activo: true });
  const otroVehiculo = await f.db.insert("vehiculos", { patente: "ZZZZ99", duenoId: otroDueno, activo: true });
  const call = (fn, args = {}) => fn._handler(f.ctx, { pin: PIN, ...args });
  const rows = (name) => [...f.table(name).values()];
  return { ...f, duenoId, vehiculoId, otroVehiculo, call, rows };
}

const base = (vehiculoId, extra = {}) => ({
  actor: "Ana",
  vehiculoId,
  inicio: "2026-11-10",
  termino: "2026-11-12",
  persona: "Ana",
  ...extra,
});

test("arriendo con factura: crea un cobro ligado con IVA y sin Transbank", async () => {
  const { call, rows, vehiculoId } = await setup();
  const id = await call(arriendos.create, base(vehiculoId, { cliente: " Pérez ", cobro: { medio: "factura", monto: 119000 } }));
  const [c] = rows("cobros");
  assert.equal(rows("cobros").length, 1);
  assert.equal(c.arriendoId, id);
  assert.equal(c.vehiculoId, vehiculoId);
  assert.equal(c.medio, "factura");
  assert.equal(c.monto, 119000);
  assert.equal(c.iva, 19000);
  assert.equal(c.transbank, 0);
  assert.equal(c.neto, 100000);
  assert.equal(c.fecha, "2026-11-10");
  assert.equal(c.mes, "2026-11");
  assert.equal(c.transferido, false);
  assert.equal(c.registradoPor, "Ana");
  assert.equal(c.descripcion, "Pérez");
  assert.equal(rows("gastos").length, 0, "la factura no es efectivo");
});

test("arriendo con tarjeta: el cobro descuenta IVA y Transbank (mismo cálculo que cobros.create)", async () => {
  const { call, rows, vehiculoId } = await setup();
  await call(arriendos.create, base(vehiculoId, { cobro: { medio: "tarjeta", monto: 120000 } }));
  const [c] = rows("cobros");
  assert.deepEqual({ iva: c.iva, transbank: c.transbank, neto: c.neto }, cobros.calcularCobro(120000, "tarjeta"));
  assert.equal(c.transbank, 3360);
  assert.equal(c.neto, 120000 - c.iva - 3360);
  assert.equal(c.descripcion, undefined);
});

test("arriendo con efectivo: gasto efectivo ligado que paga lo que se le debe a quien lo recibió", async () => {
  const { call, rows, ctx, vehiculoId } = await setup();
  // Ana ya tenía un gasto pendiente
  const bencina = await call(gastos.create, {
    vehiculoId, categoria: "bencina", monto: 10000, fecha: "2026-11-01", pagador: "Ana",
  });
  const id = await call(arriendos.create, base(vehiculoId, { cliente: "Pérez", cobro: { medio: "efectivo", monto: 50000 } }));
  const efectivo = rows("gastos").find((g) => g.categoria === "efectivo");
  assert.equal(efectivo.arriendoId, id);
  assert.equal(efectivo.vehiculoId, vehiculoId);
  assert.equal(efectivo.fecha, "2026-11-10");
  assert.equal(efectivo.senderNombre, "Ana", "por defecto lo recibió quien hizo la entrega");
  assert.equal(efectivo.registradoPor, "Ana");
  assert.equal(efectivo.descripcion, "Pago del cliente Pérez");
  assert.equal(rows("cobros").length, 0);
  // Conciliado: bencina (10.000) + comisión (2 días × 5.000) pagadas con el efectivo
  assert.equal((await ctx.db.get("gastos", bencina)).pagado, true);
  assert.equal((await ctx.db.get("arriendos", id)).pagado, true);
  assert.equal(efectivo.aplicado, 20000);
  assert.equal(efectivo.pagado, false);
  const ana = (await call(reportes.pendientes)).porPersona.find((p) => p.nombre === "Ana");
  assert.equal(ana.saldo, -30000, "lo que sobra lo debe entregar al dueño");
  assert.deepEqual(ana.entregar.map((e) => [e.dueno, e.monto]), [["Loki", 30000]]);
});

test("efectivo recibido por otra persona: concilia a esa persona y no a quien hizo la entrega", async () => {
  const { call, rows, ctx, vehiculoId } = await setup();
  const deBea = await call(gastos.create, { vehiculoId, categoria: "uber", monto: 4000, fecha: "2026-11-01", pagador: "Bea" });
  const id = await call(arriendos.create, base(vehiculoId, { cobro: { medio: "efectivo", monto: 4000, recibio: " Bea " } }));
  const efectivo = rows("gastos").find((g) => g.categoria === "efectivo");
  assert.equal(efectivo.senderNombre, "Bea");
  assert.equal(efectivo.descripcion, "Pago del cliente");
  assert.equal((await ctx.db.get("gastos", deBea)).pagado, true);
  assert.equal((await ctx.db.get("arriendos", id)).pagado, false, "la comisión de Ana sigue pendiente");
});

test("arriendo sin cobro: no crea cobros ni efectivo", async () => {
  const { call, rows, vehiculoId } = await setup();
  await call(arriendos.create, base(vehiculoId));
  assert.equal(rows("arriendos").length, 1);
  assert.equal(rows("cobros").length, 0);
  assert.equal(rows("gastos").length, 0);
});

test("monto inválido del cobro: se rechaza sin insertar nada", async () => {
  const { call, rows, vehiculoId } = await setup();
  for (const cobro of [
    { medio: "factura", monto: 0 },
    { medio: "tarjeta", monto: -5000 },
    { medio: "efectivo", monto: 1000.5 },
    { medio: "efectivo", monto: 0 },
  ]) {
    await assert.rejects(call(arriendos.create, base(vehiculoId, { cobro })), /entero en CLP mayor a 0/);
  }
  await assert.rejects(
    call(arriendos.create, base(vehiculoId, { cobro: { medio: "efectivo", monto: 1000, recibio: "  " } })),
    /quién recibió el efectivo/,
  );
  assert.equal(rows("arriendos").length, 0);
  assert.equal(rows("cobros").length, 0);
  assert.equal(rows("gastos").length, 0);
  assert.equal(rows("pagos").length, 0);
});

test("arriendos.list devuelve los pagos del cliente y el efectivo no cuenta como gasto de entrega", async () => {
  const { call, vehiculoId } = await setup();
  const conFactura = await call(arriendos.create, base(vehiculoId, { persona: "Bea", cobro: { medio: "factura", monto: 119000 } }));
  const conEfectivo = await call(arriendos.create, base(vehiculoId, { inicio: "2026-11-20", termino: "2026-11-21", cobro: { medio: "efectivo", monto: 50000 } }));
  await call(gastos.create, {
    vehiculoId, arriendoId: conEfectivo, categoria: "bencina", monto: 3000, fecha: "2026-11-20", pagador: "Ana",
  });
  const lista = await call(arriendos.list, {});
  const f = lista.find((a) => a._id === conFactura);
  const e = lista.find((a) => a._id === conEfectivo);
  assert.equal(f.cobros.length, 1);
  assert.deepEqual(
    { ...f.cobros[0], _id: undefined },
    { _id: undefined, medio: "factura", monto: 119000, iva: 19000, transbank: 0, neto: 100000, transferido: false },
  );
  assert.equal(f.efectivoCliente, 0);
  assert.deepEqual(e.cobros, []);
  assert.equal(e.efectivoCliente, 50000);
  assert.equal(e.gastosEntrega, 3000, "solo la bencina, no el efectivo");
  assert.equal(e.totalEntrega, e.comisionDias + e.lavado + 3000);
});

test("arriendos.remove borra los cobros sin transferir y desliga los transferidos", async () => {
  const { call, rows, ctx, vehiculoId } = await setup();
  const id = await call(arriendos.create, base(vehiculoId, { cobro: { medio: "factura", monto: 119000 } }));
  const transferido = await call(cobros.create, { vehiculoId, arriendoId: id, fecha: "2026-11-10", medio: "tarjeta", monto: 50000 });
  await call(cobros.setTransferido, { id: transferido, transferido: true });
  assert.equal(rows("cobros").length, 2);
  await call(arriendos.remove, { id });
  const quedan = rows("cobros");
  assert.equal(quedan.length, 1);
  assert.equal(quedan[0]._id, transferido);
  assert.equal(quedan[0].arriendoId, undefined);
  assert.equal(await ctx.db.get("arriendos", id), null);
});

test("cobros.create con arriendoId: debe ser del mismo vehículo; list devuelve el arriendoId", async () => {
  const { call, rows, vehiculoId, otroVehiculo } = await setup();
  const id = await call(arriendos.create, base(vehiculoId));
  await assert.rejects(
    call(cobros.create, { vehiculoId: otroVehiculo, arriendoId: id, fecha: "2026-11-10", medio: "factura", monto: 10000 }),
    /no corresponde al vehículo/,
  );
  assert.equal(rows("cobros").length, 0);
  await assert.rejects(
    call(cobros.create, { vehiculoId, arriendoId: id, fecha: "2026-11-10", medio: "factura", monto: 0 }),
    /mayor a 0/,
  );
  const cobroId = await call(cobros.create, { vehiculoId, arriendoId: id, fecha: "2026-11-10", medio: "factura", monto: 10000 });
  const [c] = await call(cobros.list, {});
  assert.equal(c._id, cobroId);
  assert.equal(c.arriendoId, id);
});

test("cambiar el vehículo de un arriendo mueve sus cobros pendientes; con cobro transferido se rechaza", async () => {
  const { call, ctx, vehiculoId, otroVehiculo } = await setup();
  const id = await call(arriendos.create, base(vehiculoId, { cobro: { medio: "factura", monto: 119000 } }));
  const [c] = await call(cobros.list, {});
  await call(arriendos.update, { id, vehiculoId: otroVehiculo });
  assert.equal((await ctx.db.get("cobros", c._id)).vehiculoId, otroVehiculo);
  await call(cobros.setTransferido, { id: c._id, transferido: true });
  await assert.rejects(call(arriendos.update, { id, vehiculoId }), /ya se transfirió/);
  assert.equal((await ctx.db.get("arriendos", id)).vehiculoId, otroVehiculo);
});
