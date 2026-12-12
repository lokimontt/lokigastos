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
    {
      _id: undefined, fecha: "2026-11-10", medio: "factura", esAbono: false, conFactura: false,
      monto: 119000, iva: 19000, transbank: 0, neto: 100000, transferido: false,
    },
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

test("calcularCobro: transferencia sin factura no descuenta nada; con factura solo IVA", () => {
  assert.deepEqual(cobros.calcularCobro(100000, "transferencia"), { iva: 0, transbank: 0, neto: 100000 });
  assert.deepEqual(cobros.calcularCobro(100000, "transferencia", false), { iva: 0, transbank: 0, neto: 100000 });
  assert.deepEqual(cobros.calcularCobro(119000, "transferencia", true), { iva: 19000, transbank: 0, neto: 100000 });
  assert.deepEqual(cobros.calcularCobro(119000, "transferencia", true), cobros.calcularCobro(119000, "factura"));
  // conFactura no cambia tarjeta ni factura
  assert.deepEqual(cobros.calcularCobro(100000, "tarjeta", true), cobros.calcularCobro(100000, "tarjeta"));
  assert.deepEqual(cobros.calcularCobro(100000, "tarjeta"), { iva: 15966, transbank: 2800, neto: 81234 });
});

test("arriendo con abono por transferencia + resto en efectivo: un cobro abono (su fecha, neto = monto) y un efectivo", async () => {
  const { call, rows, vehiculoId } = await setup();
  const id = await call(arriendos.create, base(vehiculoId, {
    cliente: "Pérez",
    cobro: { medio: "efectivo", monto: 50000, recibio: "Viviana" },
    abono: { medio: "transferencia", monto: 100000, fecha: "2026-10-28" },
  }));
  const todos = rows("cobros");
  assert.equal(todos.length, 1);
  const [c] = todos;
  assert.equal(c.arriendoId, id);
  assert.equal(c.vehiculoId, vehiculoId);
  assert.equal(c.esAbono, true);
  assert.equal(c.medio, "transferencia");
  assert.equal(c.conFactura, false);
  assert.equal(c.fecha, "2026-10-28", "el abono lleva su propia fecha");
  assert.equal(c.mes, "2026-10");
  assert.deepEqual([c.monto, c.iva, c.transbank, c.neto], [100000, 0, 0, 100000]);
  assert.equal(c.transferido, false);
  assert.equal(c.registradoPor, "Ana");
  assert.equal(c.descripcion, "Pérez");
  const efectivo = rows("gastos").filter((g) => g.categoria === "efectivo");
  assert.equal(efectivo.length, 1);
  assert.equal(efectivo[0].monto, 50000);
  assert.equal(efectivo[0].senderNombre, "Viviana");
  assert.equal(efectivo[0].arriendoId, id);
});

test("abono por transferencia con factura descuenta IVA; por Transbank descuenta IVA + Transbank", async () => {
  const { call, rows, vehiculoId } = await setup();
  await call(arriendos.create, base(vehiculoId, { abono: { medio: "transferencia", monto: 119000, fecha: "2026-11-01", conFactura: true } }));
  await call(arriendos.create, base(vehiculoId, { abono: { medio: "tarjeta", monto: 100000, fecha: "2026-11-02", conFactura: true } }));
  const [transf, tarjeta] = rows("cobros");
  assert.equal(transf.conFactura, true);
  assert.deepEqual([transf.iva, transf.transbank, transf.neto], [19000, 0, 100000]);
  assert.equal(tarjeta.esAbono, true);
  assert.equal(tarjeta.medio, "tarjeta");
  assert.equal(tarjeta.conFactura, undefined, "con factura solo aplica a transferencia");
  assert.deepEqual({ iva: tarjeta.iva, transbank: tarjeta.transbank, neto: tarjeta.neto }, cobros.calcularCobro(100000, "tarjeta"));
  assert.equal(tarjeta.neto, 81234);
  assert.equal(rows("gastos").length, 0);
});

test("abono inválido (monto 0, decimal o fecha mala): se rechaza sin insertar nada", async () => {
  const { call, rows, vehiculoId } = await setup();
  const cobro = { medio: "efectivo", monto: 50000 };
  for (const abono of [
    { medio: "transferencia", monto: 0, fecha: "2026-11-01" },
    { medio: "tarjeta", monto: 1000.5, fecha: "2026-11-01" },
  ]) {
    await assert.rejects(call(arriendos.create, base(vehiculoId, { cobro, abono })), /entero en CLP mayor a 0/);
  }
  for (const fecha of ["", "2026-13-01", "2026-02-31", "01-11-2026"]) {
    await assert.rejects(
      call(arriendos.create, base(vehiculoId, { cobro, abono: { medio: "transferencia", monto: 1000, fecha } })),
      /Fecha inválida/,
    );
  }
  assert.equal(rows("arriendos").length, 0);
  assert.equal(rows("cobros").length, 0);
  assert.equal(rows("gastos").length, 0);
  assert.equal(rows("pagos").length, 0);
});

test("arriendos.list devuelve el abono y el pago con fecha, esAbono y conFactura", async () => {
  const { call, vehiculoId } = await setup();
  const id = await call(arriendos.create, base(vehiculoId, {
    cobro: { medio: "tarjeta", monto: 50000 },
    abono: { medio: "transferencia", monto: 119000, fecha: "2026-11-05", conFactura: true },
  }));
  const a = (await call(arriendos.list, {})).find((x) => x._id === id);
  const strip = ({ _id, ...c }) => c;
  const abono = a.cobros.find((c) => c.esAbono);
  const pago = a.cobros.find((c) => !c.esAbono);
  assert.equal(a.cobros.length, 2);
  assert.deepEqual(strip(abono), {
    fecha: "2026-11-05", medio: "transferencia", esAbono: true, conFactura: true,
    monto: 119000, iva: 19000, transbank: 0, neto: 100000, transferido: false,
  });
  assert.equal(pago.fecha, "2026-11-10");
  assert.equal(pago.medio, "tarjeta");
  assert.equal(pago.esAbono, false);
  assert.equal(pago.conFactura, false);
});

test("cobros.create: abono en un arriendo ya registrado; abono con factura como medio se rechaza", async () => {
  const { call, rows, vehiculoId } = await setup();
  const id = await call(arriendos.create, base(vehiculoId, { cobro: { medio: "efectivo", monto: 20000 } }));
  await assert.rejects(
    call(cobros.create, { vehiculoId, arriendoId: id, fecha: "2026-11-03", medio: "factura", esAbono: true, monto: 10000 }),
    /Transbank o por transferencia/,
  );
  await assert.rejects(
    call(cobros.create, { vehiculoId, arriendoId: id, fecha: "2026-11-31", medio: "transferencia", esAbono: true, monto: 10000 }),
    /Fecha inválida/,
  );
  assert.equal(rows("cobros").length, 0);
  const cobroId = await call(cobros.create, {
    vehiculoId, arriendoId: id, fecha: "2026-11-03", medio: "transferencia", esAbono: true, monto: 30000, descripcion: "Pérez",
  });
  const c = rows("cobros")[0];
  assert.equal(c._id, cobroId);
  assert.deepEqual([c.esAbono, c.conFactura, c.fecha, c.mes, c.neto], [true, false, "2026-11-03", "2026-11", 30000]);
  const [l] = await call(cobros.list, {});
  assert.equal(l.esAbono, true);
  assert.equal(l.medio, "transferencia");
  const a = (await call(arriendos.list, {})).find((x) => x._id === id);
  assert.equal(a.cobros.length, 1);
  assert.equal(a.efectivoCliente, 20000);
});

test("eliminar el arriendo borra el abono sin transferir", async () => {
  const { call, rows, vehiculoId } = await setup();
  const id = await call(arriendos.create, base(vehiculoId, { abono: { medio: "transferencia", monto: 100000, fecha: "2026-11-01" } }));
  assert.equal(rows("cobros").length, 1);
  await call(arriendos.remove, { id });
  assert.equal(rows("cobros").length, 0);
  assert.equal(rows("arriendos").length, 0);
});
