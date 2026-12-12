import assert from "node:assert/strict";
import test from "node:test";
import { fixture, loadConvexModule } from "./convex-fixture.mjs";

const lib = await loadConvexModule("convex/lib.ts");
const auth = await loadConvexModule("convex/auth.ts");
const personas = await loadConvexModule("convex/personas.ts");
const gastos = await loadConvexModule("convex/gastos.ts");
const arriendos = await loadConvexModule("convex/arriendos.ts");
const mantenciones = await loadConvexModule("convex/mantenciones.ts");
const vencimientos = await loadConvexModule("convex/vencimientos.ts");
const cobros = await loadConvexModule("convex/cobros.ts");
const pagos = await loadConvexModule("convex/pagos.ts");
const reportes = await loadConvexModule("convex/reportes.ts");

const PIN = "4321";
process.env.APP_PIN = PIN;

/** Base con un dueño y un vehículo; `call(fn, args)` agrega el PIN. */
async function setup() {
  const f = fixture();
  const duenoId = await f.db.insert("duenos", { nombre: "Loki", activo: true });
  const vehiculoId = await f.db.insert("vehiculos", { patente: "ABCD12", duenoId, activo: true });
  const call = (fn, args = {}) => fn._handler(f.ctx, { pin: PIN, ...args });
  return { ...f, duenoId, vehiculoId, call };
}

const pendientesDe = async (call, nombre) =>
  (await call(reportes.pendientes)).porPersona.find((p) => p.nombre === nombre);

test("un solo PIN compartido: requirePin sin roles", async () => {
  process.env.APP_PIN = PIN;
  assert.doesNotThrow(() => lib.requirePin(PIN));
  assert.throws(() => lib.requirePin("0000"), /PIN incorrecto/);
  assert.throws(() => lib.requirePin(""), /PIN incorrecto/);
  assert.equal(lib.pinValido(PIN), true);
  assert.equal(lib.pinValido("1234"), false);

  // Todas las secciones con el mismo PIN (antes taller no veía gastos y viceversa)
  const { call } = await setup();
  assert.deepEqual(await call(gastos.list), []);
  assert.deepEqual(await call(mantenciones.list), []);
  assert.deepEqual(await call(vencimientos.list, { hoy: "2026-01-01" }), []);
  assert.deepEqual(await call(reportes.mesesDisponibles), []);
  const f = fixture();
  await assert.rejects(gastos.list._handler(f.ctx, { pin: "0000" }), /PIN incorrecto/);

  delete process.env.APP_PIN;
  try {
    assert.throws(() => lib.requirePin(PIN), /APP_PIN no configurado/);
    assert.equal(lib.pinValido(PIN), false);
  } finally {
    process.env.APP_PIN = PIN;
  }
});

test("auth.verificarPin y auth.sesion (compatibilidad con la app anterior)", async () => {
  const f = fixture();
  assert.equal(await auth.verificarPin._handler(f.ctx, { pin: PIN }), true);
  assert.equal(await auth.verificarPin._handler(f.ctx, { pin: "0000" }), false);
  // La versión anterior espera {nombre, rol}: con rol admin ve todas las pestañas
  assert.deepEqual(await auth.sesion._handler(f.ctx, { pin: PIN }), { nombre: "", rol: "admin" });
  assert.equal(await auth.sesion._handler(f.ctx, { pin: "0000" }), null);
  delete process.env.APP_PIN;
  try {
    assert.equal(await auth.sesion._handler(f.ctx, { pin: PIN }), null);
    assert.equal(await auth.verificarPin._handler(f.ctx, { pin: PIN }), false);
  } finally {
    process.env.APP_PIN = PIN;
  }
});

test("personas: crear, rechazar repetidos, reactivar y seed idempotente", async () => {
  const { call, ctx, table } = await setup();
  assert.deepEqual(await personas.seed._handler(ctx, {}), { creadas: ["Viviana", "Emilio"] });
  assert.deepEqual(await personas.seed._handler(ctx, {}), { creadas: [] });
  assert.equal(table("personas").size, 2);

  const ana = await call(personas.create, { nombre: "  Ana   María ", actor: "Viviana" });
  assert.equal((await ctx.db.get("personas", ana)).nombre, "Ana María");
  await assert.rejects(call(personas.create, { nombre: "ana maría" }), /Ya existe una persona llamada Ana María/);
  await assert.rejects(call(personas.create, { nombre: "VIVIANA" }), /Ya existe/);
  await assert.rejects(call(personas.create, { nombre: "   " }), /Escribe el nombre/);

  // Desactivar y volver a agregar con el mismo nombre la reactiva (mismo id, sin duplicar)
  const emilio = [...table("personas").values()].find((p) => p.nombre === "Emilio")._id;
  await call(personas.setActivo, { id: emilio, activo: false });
  let lista = await call(personas.list);
  assert.deepEqual(
    lista.map((p) => [p.nombre, p.activo]),
    [["Ana María", true], ["Viviana", true], ["Emilio", false]],
  );
  // El seed no reactiva a quien se quitó
  assert.deepEqual(await personas.seed._handler(ctx, {}), { creadas: [] });
  assert.equal(await call(personas.create, { nombre: "emilio" }), emilio);
  lista = await call(personas.list);
  assert.equal(lista.find((p) => p._id === emilio).activo, true);
  assert.equal(lista.find((p) => p._id === emilio).nombre, "Emilio");
  assert.equal(table("personas").size, 3);
});

test("registradoPor sale del perfil (actor) al crear y no cambia al editar", async () => {
  const { call, ctx, vehiculoId } = await setup();
  const gastoId = await call(gastos.create, {
    actor: " Ana ", vehiculoId, categoria: "bencina", monto: 10000, fecha: "2026-03-01", pagador: "Ana",
  });
  const arriendoId = await call(arriendos.create, {
    actor: "Ana", vehiculoId, inicio: "2026-03-01", termino: "2026-03-03", persona: "Ana",
  });
  const mantId = await call(mantenciones.create, {
    actor: "Emilio", vehiculoId, fecha: "2026-03-02", tipo: "frenos", descripcion: "Pastillas",
  });
  const vencId = await call(vencimientos.create, {
    actor: "Emilio", vehiculoId, tipo: "soap", fechaVencimiento: "2027-03-01",
  });
  const cobroId = await call(cobros.create, {
    actor: "Viviana", vehiculoId, fecha: "2026-03-01", medio: "tarjeta", monto: 100000,
  });
  await call(pagos.abonar, { actor: "Viviana", persona: "Bea", monto: 5000, fecha: "2026-03-01" });
  const sinActor = await call(gastos.create, { vehiculoId, categoria: "uber", monto: 1000, fecha: "2026-03-01" });

  assert.equal((await ctx.db.get("gastos", gastoId)).registradoPor, "Ana");
  assert.equal((await ctx.db.get("arriendos", arriendoId)).registradoPor, "Ana");
  assert.equal((await ctx.db.get("mantenciones", mantId)).registradoPor, "Emilio");
  assert.equal((await ctx.db.get("vencimientos", vencId)).registradoPor, "Emilio");
  assert.equal((await ctx.db.get("cobros", cobroId)).registradoPor, "Viviana");
  assert.equal((await ctx.db.get("gastos", sinActor)).registradoPor, undefined);
  const abono = (await call(pagos.historial)).find((p) => p.tipo === "abono");
  assert.equal(abono.registradoPor, "Viviana");

  // Otra persona edita: registradoPor se mantiene
  await call(gastos.update, { actor: "Bea", id: gastoId, monto: 12000 });
  await call(arriendos.update, { actor: "Bea", id: arriendoId, cliente: "Pérez" });
  await call(mantenciones.update, { actor: "Bea", id: mantId, descripcion: "Pastillas y discos" });
  await call(vencimientos.update, { actor: "Bea", id: vencId, notas: "Online" });
  assert.equal((await ctx.db.get("gastos", gastoId)).registradoPor, "Ana");
  assert.equal((await ctx.db.get("arriendos", arriendoId)).registradoPor, "Ana");
  assert.equal((await ctx.db.get("mantenciones", mantId)).registradoPor, "Emilio");
  assert.equal((await ctx.db.get("vencimientos", vencId)).registradoPor, "Emilio");

  // Renovar crea un vencimiento nuevo a nombre de quien renueva
  const nuevo = await call(vencimientos.renovar, { actor: "Bea", id: vencId, nuevaFechaVencimiento: "2028-03-01" });
  assert.equal((await ctx.db.get("vencimientos", nuevo)).registradoPor, "Bea");
  const listaVenc = await call(vencimientos.list, { hoy: "2026-03-01" });
  assert.equal(listaVenc.find((v) => v._id === nuevo).registradoPor, "Bea");
  assert.equal((await call(mantenciones.list))[0].registradoPor, "Emilio");
});

test("gasto pagado por una persona: se le debe a ella", async () => {
  const { call, ctx, vehiculoId } = await setup();
  const id = await call(gastos.create, {
    actor: "Viviana", vehiculoId, categoria: "estacionamiento", monto: 3000, fecha: "2026-03-05", pagador: "Emilio",
  });
  const g = await ctx.db.get("gastos", id);
  assert.equal(g.senderNombre, "Emilio");
  assert.equal(g.pagado, false);
  assert.equal(g.pagadoPorEmpresa, undefined);
  assert.equal((await pendientesDe(call, "Emilio")).bruto, 3000);
  assert.equal(await pendientesDe(call, "Viviana"), undefined);

  // Sin pagador (app anterior) se mantiene el comportamiento: Viviana
  await call(gastos.create, { vehiculoId, categoria: "uber", monto: 2000, fecha: "2026-03-05" });
  assert.equal((await pendientesDe(call, "Viviana")).bruto, 2000);
  await assert.rejects(
    call(gastos.create, { vehiculoId, categoria: "uber", monto: 2000, fecha: "2026-03-05", pagador: "  " }),
    /Elige quién lo pagó/,
  );
});

test("gasto pagado por la empresa: nace pagado, sin deuda y cuenta en la liquidación del dueño", async () => {
  const { call, ctx, vehiculoId, duenoId } = await setup();
  const id = await call(gastos.create, {
    actor: "Viviana", vehiculoId, categoria: "otros", monto: 50000, fecha: "2026-03-05", pagador: null,
  });
  const g = await ctx.db.get("gastos", id);
  assert.equal(g.pagado, true);
  assert.equal(g.pagadoPorEmpresa, true);
  assert.equal(g.senderNombre, undefined);

  const pend = await call(reportes.pendientes);
  assert.equal(pend.porPersona.length, 0);
  assert.equal(pend.gastos, 0);
  // Una persona con efectivo a favor no "paga" un gasto de la empresa
  await call(gastos.create, { vehiculoId, categoria: "efectivo", monto: 80000, fecha: "2026-03-06", pagador: "Viviana" });
  assert.equal((await ctx.db.get("gastos", id)).pagado, true);
  assert.equal((await call(pagos.historial)).length, 0);

  const [dueno] = await call(reportes.porDueno, { mes: "2026-03" });
  assert.equal(dueno.duenoId, duenoId);
  assert.equal(dueno.gastos, 50000);
  assert.equal(dueno.efectivo, 80000);
  assert.equal(dueno.pendiente, 0);
  assert.equal(dueno.total, 50000 - 80000);

  // No se puede dejar pendiente a mano, y el efectivo no lo recibe la empresa
  await assert.rejects(call(gastos.update, { id, pagado: false }), /Lo pagó la empresa/);
  await assert.rejects(
    call(gastos.create, { vehiculoId, categoria: "efectivo", monto: 1000, fecha: "2026-03-06", pagador: null }),
    /El efectivo siempre lo recibe una persona/,
  );
});

test("cambiar quién pagó solo mientras no esté liquidado", async () => {
  const { call, ctx, vehiculoId } = await setup();
  // Abierto: Ana → Bea; la deuda se mueve
  const abierto = await call(gastos.create, { vehiculoId, categoria: "bencina", monto: 7000, fecha: "2026-04-01", pagador: "Ana" });
  await call(gastos.update, { id: abierto, pagador: "Bea" });
  assert.equal(await pendientesDe(call, "Ana"), undefined);
  assert.equal((await pendientesDe(call, "Bea")).bruto, 7000);

  // Persona → empresa: queda pagado sin deuda; empresa → persona: vuelve a ser deuda abierta
  await call(gastos.update, { id: abierto, pagador: null });
  let g = await ctx.db.get("gastos", abierto);
  assert.deepEqual([g.pagado, g.pagadoPorEmpresa, g.senderNombre], [true, true, undefined]);
  assert.equal(await pendientesDe(call, "Bea"), undefined);
  await call(gastos.update, { id: abierto, pagador: "Ana" });
  g = await ctx.db.get("gastos", abierto);
  assert.deepEqual([g.pagado, g.pagadoPorEmpresa, g.senderNombre], [false, undefined, "Ana"]);

  // Mismo pagador: no es un cambio (no se bloquea aunque esté pagado)
  await call(gastos.update, { id: abierto, pagado: true });
  await call(gastos.update, { id: abierto, pagador: "Ana", descripcion: "ok" });
  // Marcado pagado a mano: hay que desmarcar primero
  await assert.rejects(call(gastos.update, { id: abierto, pagador: "Bea" }), /desmárcalo antes de cambiar quién lo pagó/);
  await assert.rejects(call(gastos.update, { id: abierto, pagador: null }), /desmárcalo/);

  // Pagado desde el historial: hay que deshacer ese pago
  const otro = await call(gastos.create, { vehiculoId, categoria: "uber", monto: 4000, fecha: "2026-04-02", pagador: "Bea" });
  await call(pagos.pagarPendiente, { vehiculoIds: [vehiculoId] });
  assert.equal((await ctx.db.get("gastos", otro)).pagado, true);
  await assert.rejects(call(gastos.update, { id: otro, pagador: "Ana" }), /historial de pagos/);

  // Efectivo ya usado: no se cambia quién lo recibió; nunca la empresa
  const cargo = await call(gastos.create, { vehiculoId, categoria: "pasajes", monto: 1000, fecha: "2026-04-03", pagador: "Ana" });
  const efectivo = await call(gastos.create, { vehiculoId, categoria: "efectivo", monto: 5000, fecha: "2026-04-03", pagador: "Ana" });
  assert.equal((await ctx.db.get("gastos", cargo)).pagado, true);
  assert.equal((await ctx.db.get("gastos", efectivo)).aplicado, 1000);
  await assert.rejects(call(gastos.update, { id: efectivo, pagador: null }), /El efectivo siempre lo recibe una persona/);
  // Efectivo ya usado que en realidad recibió otra persona: se cambia y lo que pagó vuelve a pendiente
  await call(gastos.update, { id: efectivo, pagador: "Bea" });
  const movido = await ctx.db.get("gastos", efectivo);
  assert.deepEqual([movido.senderNombre, movido.aplicado, movido.pagado], ["Bea", undefined, false]);
  assert.equal((await ctx.db.get("gastos", cargo)).pagado, false);
  assert.equal((await pendientesDe(call, "Ana")).bruto, 1000);
  const efectivoLibre = await call(gastos.create, { vehiculoId, categoria: "efectivo", monto: 900, fecha: "2026-04-04", pagador: "Carla" });
  await call(gastos.update, { id: efectivoLibre, pagador: "Bea" });
  assert.equal((await ctx.db.get("gastos", efectivoLibre)).senderNombre, "Bea");
});

test("arriendo: la comisión se le debe a quien hizo la entrega", async () => {
  const { call, ctx, vehiculoId } = await setup();
  const id = await call(arriendos.create, { actor: "Viviana", vehiculoId, inicio: "2026-05-01", termino: "2026-05-03", persona: "Emilio" });
  const a = await ctx.db.get("arriendos", id);
  assert.equal(a.senderNombre, "Emilio");
  assert.equal((await pendientesDe(call, "Emilio")).bruto, a.comisionDias);

  await call(arriendos.update, { id, persona: "Viviana" });
  assert.equal(await pendientesDe(call, "Emilio"), undefined);
  assert.equal((await pendientesDe(call, "Viviana")).bruto, a.comisionDias);

  await call(pagos.pagarPendiente, { vehiculoIds: [vehiculoId] });
  await assert.rejects(call(arriendos.update, { id, persona: "Emilio" }), /historial de pagos/);
  // Sin cambio de persona se puede seguir editando
  await call(arriendos.update, { id, persona: "Viviana", notas: "ok" });

  const manual = await call(arriendos.create, { vehiculoId, inicio: "2026-05-05", termino: "2026-05-06" });
  assert.equal((await ctx.db.get("arriendos", manual)).senderNombre, undefined);
  await call(arriendos.update, { id: manual, pagado: true });
  await assert.rejects(call(arriendos.update, { id: manual, persona: "Emilio" }), /desmárcalo/);
});

test("mantención pagada por una persona: gasto ligado que se actualiza mientras está abierto y se borra con ella", async () => {
  const f = await setup();
  const { call, ctx, vehiculoId, putPhoto, storageFiles } = f;
  const foto = putPhoto("foto_1", 1);
  const mantId = await call(mantenciones.create, {
    actor: "Emilio", vehiculoId, fecha: "2026-06-01", tipo: "cambio_aceite", descripcion: "Aceite 5W-30",
    kilometraje: 80000, proximoKm: 90000, costo: 45000, fotoId: foto, pagador: "Emilio",
  });
  let m = await ctx.db.get("mantenciones", mantId);
  assert.ok(m.gastoId);
  let g = await ctx.db.get("gastos", m.gastoId);
  assert.equal(g.categoria, "cambio_aceite");
  assert.equal(g.monto, 45000);
  assert.equal(g.fecha, "2026-06-01");
  assert.equal(g.mes, "2026-06");
  assert.equal(g.descripcion, "Aceite 5W-30");
  assert.equal(g.fotoId, foto);
  assert.equal(g.senderNombre, "Emilio");
  assert.equal(g.registradoPor, "Emilio");
  assert.equal(g.pagado, false);
  assert.equal((await pendientesDe(call, "Emilio")).bruto, 45000);
  assert.deepEqual((await call(mantenciones.list))[0].pagador, { persona: "Emilio", pagado: false });

  // Abierto: sigue a la mantención, solo en lo que cambió (la app reenvía todos los campos)
  await ctx.db.patch("gastos", m.gastoId, { descripcion: "Aceite 5W-30 (Taller)\nnota" });
  await call(mantenciones.update, {
    id: mantId, costo: 50000, fecha: "2026-06-02", tipo: "frenos", descripcion: "Aceite 5W-30",
    kilometraje: null, proximoKm: null,
  });
  g = await ctx.db.get("gastos", m.gastoId);
  assert.deepEqual([g.monto, g.fecha, g.mes, g.categoria], [50000, "2026-06-02", "2026-06", "mantencion"]);
  assert.equal(g.descripcion, "Aceite 5W-30 (Taller)\nnota");
  await call(mantenciones.update, { id: mantId, descripcion: "Frenos delanteros" });
  assert.equal((await ctx.db.get("gastos", m.gastoId)).descripcion, "Frenos delanteros");
  // Cambia quién pagó mientras está abierto
  await call(mantenciones.update, { id: mantId, pagador: "Viviana" });
  assert.equal((await ctx.db.get("gastos", m.gastoId)).senderNombre, "Viviana");
  assert.equal(await pendientesDe(call, "Emilio"), undefined);
  assert.equal((await pendientesDe(call, "Viviana")).bruto, 50000);

  // Borrar la mantención borra el gasto abierto y la boleta (nadie más la usa)
  const gastoId = m.gastoId;
  await call(mantenciones.remove, { id: mantId });
  assert.equal(await ctx.db.get("gastos", gastoId), null);
  assert.equal(storageFiles.has(foto), false);
  assert.equal(await pendientesDe(call, "Viviana"), undefined);

  // Costo a 0 o pasa a la empresa: el gasto abierto se borra (la boleta sigue en Taller)
  const foto2 = putPhoto("foto_2", 2);
  const otra = await call(mantenciones.create, {
    vehiculoId, fecha: "2026-06-03", tipo: "bateria", descripcion: "Batería", costo: 90000, fotoId: foto2, pagador: "Ana",
  });
  m = await ctx.db.get("mantenciones", otra);
  await call(mantenciones.update, { id: otra, pagador: null });
  assert.equal(await ctx.db.get("gastos", m.gastoId), null);
  assert.equal((await ctx.db.get("mantenciones", otra)).gastoId, undefined);
  assert.equal(storageFiles.has(foto2), true);
  // Empresa → persona: se crea el gasto ligado
  await call(mantenciones.update, { actor: "Bea", id: otra, pagador: "Ana" });
  m = await ctx.db.get("mantenciones", otra);
  g = await ctx.db.get("gastos", m.gastoId);
  assert.deepEqual([g.monto, g.senderNombre, g.registradoPor, g.fotoId], [90000, "Ana", "Bea", foto2]);
  await call(mantenciones.update, { id: otra, costo: null });
  assert.equal(await ctx.db.get("gastos", m.gastoId), null);
  assert.equal((await ctx.db.get("mantenciones", otra)).gastoId, undefined);
});

test("mantención cuyo gasto ya se pagó: Taller se edita sin tocar el gasto, pero no cambia quién pagó", async () => {
  const { call, ctx, vehiculoId, putPhoto, storageFiles } = await setup();
  const foto = putPhoto("foto_p", 1);
  const mantId = await call(mantenciones.create, {
    vehiculoId, fecha: "2026-07-01", tipo: "neumaticos", descripcion: "4 neumáticos", costo: 200000, fotoId: foto, pagador: "Emilio",
  });
  const { gastoId } = await ctx.db.get("mantenciones", mantId);
  await call(pagos.pagarPendiente, { vehiculoIds: [vehiculoId] });
  const antes = await ctx.db.get("gastos", gastoId);
  assert.equal(antes.pagado, true);

  await call(mantenciones.update, { id: mantId, costo: 210000, descripcion: "4 neumáticos + alineación", kilometraje: 81000 });
  assert.deepEqual(await ctx.db.get("gastos", gastoId), antes);
  assert.equal((await ctx.db.get("mantenciones", mantId)).costo, 210000);
  assert.deepEqual((await call(mantenciones.list))[0].pagador, { persona: "Emilio", pagado: true });

  await assert.rejects(call(mantenciones.update, { id: mantId, pagador: null }), /ya se le pagó a Emilio/);
  await assert.rejects(call(mantenciones.update, { id: mantId, pagador: "Ana" }), /no se puede cambiar quién pagó/);
  await call(mantenciones.update, { id: mantId, pagador: "Emilio", notas: "garantía" });

  // Cambiar la boleta en Taller no borra la que respalda el gasto pagado
  const nueva = putPhoto("foto_n", 2);
  await call(mantenciones.update, { id: mantId, fotoId: nueva });
  assert.equal(storageFiles.has(foto), true);
  assert.equal((await ctx.db.get("gastos", gastoId)).fotoId, foto);

  // Borrar la mantención deja el gasto pagado (y su boleta) en Gastos
  await call(mantenciones.remove, { id: mantId });
  assert.deepEqual(await ctx.db.get("gastos", gastoId), antes);
  assert.equal(storageFiles.has(foto), true);
  assert.equal(storageFiles.has(nueva), false);
});

test("mantención pagada por la empresa: sin gasto; borrar el gasto ligado desde Gastos desliga la mantención", async () => {
  const { call, ctx, vehiculoId, table, putPhoto, storageFiles } = await setup();
  const id = await call(mantenciones.create, { vehiculoId, fecha: "2026-08-01", tipo: "frenos", descripcion: "Frenos", costo: 60000 });
  assert.equal((await ctx.db.get("mantenciones", id)).gastoId, undefined);
  await call(mantenciones.create, { vehiculoId, fecha: "2026-08-01", tipo: "frenos", descripcion: "Frenos", costo: 60000, pagador: null });
  // Una persona sin costo tampoco genera gasto
  await call(mantenciones.create, { vehiculoId, fecha: "2026-08-01", tipo: "otro", descripcion: "Revisión", pagador: "Ana" });
  assert.equal(table("gastos").size, 0);
  assert.equal((await call(mantenciones.list)).every((m) => m.pagador === null), true);

  const foto = putPhoto("foto_c", 1);
  const ligada = await call(mantenciones.create, {
    vehiculoId, fecha: "2026-08-02", tipo: "filtros", descripcion: "Filtros", costo: 15000, fotoId: foto, pagador: "Ana",
  });
  const { gastoId } = await ctx.db.get("mantenciones", ligada);
  await call(gastos.remove, { id: gastoId });
  assert.equal((await ctx.db.get("mantenciones", ligada)).gastoId, undefined);
  // La boleta sigue en Taller
  assert.equal(storageFiles.has(foto), true);
  await call(mantenciones.remove, { id: ligada });
  assert.equal(storageFiles.has(foto), false);
});
