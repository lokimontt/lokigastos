import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["convex/telegramState.ts"], bundle: true, platform: "node", format: "esm", write: false });
const { invite, inspect, consume } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

// In-memory implementation of the keyed reads and writes used by the transaction handlers.
function fixture() {
  const tables = new Map(), deletedPhotos = [];
  const table = name => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  };
  let sequence = 0;
  const result = rows => ({
    unique: async () => { assert(rows.length <= 1); return rows[0] ?? null; },
    take: async n => rows.slice(0, n),
    collect: async () => [...rows],
    order: dir => result(dir === "desc" ? [...rows].reverse() : rows),
    async *[Symbol.asyncIterator]() { yield* rows; },
  });
  const db = {
    async insert(name, row) {
      const id = String(++sequence);
      table(name).set(id, { ...row, _id: id, _creationTime: sequence });
      return id;
    },
    async get(name, id) { return table(name).get(id) ?? null; },
    async patch(name, id, fields) {
      const next = { ...table(name).get(id) };
      for (const [k, val] of Object.entries(fields)) {
        if (val === undefined) delete next[k];
        else next[k] = val;
      }
      table(name).set(id, next);
    },
    async replace(name, id, row) { table(name).set(id, { ...row, _id: id }); },
    async delete(name, id) { table(name).delete(id); },
    query(name) {
      const all = () => [...table(name).values()];
      return { ...result(all()), withIndex(_, range) {
        const preds = [];
        const q = { eq: (key, value) => { preds.push(row => row[key] === value); return q; } };
        range?.(q);
        return result(all().filter(row => preds.every(p => p(row))));
      } };
    },
  };
  const ctx = { db, storage: { delete: async photo => { deletedPhotos.push(photo); } } };
  const day = "2026-11-29";
  async function send(update, data = {}) {
    return consume._handler(ctx, { user: "42", day, text: "", update, ...data });
  }
  async function inviteDriver() {
    const code = "a".repeat(40);
    await invite._handler(ctx, { name: "Viviana", code });
    await send(1, { text: "/start " + code });
    return code;
  }
  return { ctx, db, table, deletedPhotos, send, inviteDriver };
}

test("link only once, hide data from outsiders and reject bad dates", async () => {
  const f = fixture();
  const code = await f.inviteDriver();
  const outsider = await f.send(2, { user: "7", text: "/start " + code });
  assert.match(outsider.text, /vencida o utilizada/);
  const permissions = await inspect._handler(f.ctx, { user: "7", update: 1 });
  assert.deepEqual(permissions, { authorized: false, reply: null });
  await f.send(3, { user: "7", photo: "unauthorized-photo" });
  assert.deepEqual(f.deletedPhotos, ["unauthorized-photo"]);
  await assert.rejects(() => f.send(4, { day: "2026-02-31" }), /Fecha inválida/);
});

test("photo first, text later, conflicting expense, stale buttons and retry create exactly one expense", async () => {
  const f = fixture();
  await f.inviteDriver();
  const vehicle = await f.db.insert("vehiculos", { patente: "VLWJ29", activo: true });
  await f.send(2, { photo: "receipt" });
  await f.send(3, { text: "Bencina 15000 VLWJ29" });
  const findButton = (reply, key) => reply.buttons.flat().find(button => button.data.startsWith(key + ":")).data;
  const conflict = await f.send(4, { text: "Estacionamiento 2500", photo: "other" });
  assert.match(conflict.text, /datos distintos/);
  assert.deepEqual(f.deletedPhotos, ["other"]);
  const stale = await f.send(5, { callback: "x:2" });
  assert.match(stale.text, /anterior/);
  const command = { callback: findButton(stale, "s") };
  const saved = await f.send(6, command);
  assert.match(saved.text, /guardado/);
  assert.deepEqual(saved, await f.send(6, command));
  const freshClick = await f.send(7, command);
  assert.match(freshClick.text, /ya se cerró/);
  const [expense] = f.table("gastos").values();
  assert.equal(f.table("gastos").size, 1);
  assert.equal(expense.vehiculoId, vehicle);
  assert.equal(expense.monto, 15000);
  assert.equal(expense.senderNombre, "Viviana");
  assert.equal(expense.fotoId, "receipt");
  assert.equal(expense.telegramUser, "42");
});

test("receipt suggestions are labeled and can be replaced by later explicit values", async () => {
  const f = fixture();
  await f.inviteDriver();
  await f.db.insert("vehiculos", { patente: "VLWJ29", activo: true });
  const photo = await f.send(2, { photo: "receipt", receipt: { amount: 12500, day: "2026-11-12" } });
  assert.match(photo.text, /Lectura de la boleta \(monto y fecha\)/);
  const corrected = await f.send(3, { text: "VLWJ29 bencina 13500 el 14/11/2026" });
  assert.doesNotMatch(corrected.text, /Lectura de la boleta|datos distintos/);
  await f.send(4, { callback: "s:3" });
  const [expense] = f.table("gastos").values();
  assert.equal(expense.monto, 13500);
  assert.equal(expense.fecha, "2026-11-14");
  assert.equal(expense.fotoId, "receipt");
});

test("a receipt never replaces explicit amount/date in the caption or previous message", async () => {
  for (const caption of [true, false]) {
    const f = fixture();
    await f.inviteDriver();
    const manual = "VLWJ29 bencina 13500 el 14/11/2026";
    await f.db.insert("vehiculos", { patente: "VLWJ29", activo: true });
    if (!caption) await f.send(2, { text: manual });
    await f.send(3, { photo: "receipt", receipt: { amount: 12000, day: "2026-11-16" }, text: caption ? manual : "" });
    await f.send(4, { callback: "s:3" });
    const [expense] = f.table("gastos").values();
    assert.equal(expense.monto, 13500);
    assert.equal(expense.fecha, "2026-11-14");
  }
});

test("malformed or missing receipt fields allow manual entry without losing the photo", async () => {
  const f = fixture();
  await f.inviteDriver();
  const photo = await f.send(2, { photo: "receipt", receipt: { amount: -1, day: "2026-02-31" } });
  assert.match(photo.text, /Escribe el monto en pesos/);
  const [draft] = f.table("telegramDrafts").values();
  assert.equal(draft.amount, undefined);
  assert.equal(draft.day, "2026-11-29");
  assert.equal(draft.photo, "receipt");
});

test("category buttons include Lavado and Comisión, and Lavado offers quick tariff button", async () => {
  const f = fixture();
  await f.inviteDriver();
  const vehicle = await f.db.insert("vehiculos", { patente: "TTGV44", marca: "MG", modelo: "ZS", activo: true });
  const pickCat = await f.send(2, { text: "mg azul" });
  const catButtons = pickCat.buttons.flat();
  assert.ok(catButtons.some(b => b.label === "Lavado" && b.data === "c:2:lavado"));
  assert.ok(catButtons.some(b => b.label === "Comisión" && b.data === "c:2:comision"));
  const afterLavado = await f.send(3, { callback: "c:2:lavado" });
  assert.match(afterLavado.text, /tarifa estándar/);
  const quickBtn = afterLavado.buttons.flat().find(b => b.data.startsWith("m:"));
  assert.ok(quickBtn);
  assert.equal(quickBtn.data, "m:3:10000");
  const ready = await f.send(4, { callback: quickBtn.data });
  assert.match(ready.text, /\$10\.000/);
  const saved = await f.send(5, { callback: "s:4" });
  assert.match(saved.text, /Gasto guardado/);
  const [expense] = f.table("gastos").values();
  assert.equal(f.table("gastos").size, 1);
  assert.equal(expense.vehiculoId, vehicle);
  assert.equal(expense.categoria, "lavado");
  assert.equal(expense.monto, 10000);
  assert.equal(f.table("telegramDrafts").size, 0);
});

test("comision with days is saved as an arriendo without lavado", async () => {
  const f = fixture();
  await f.inviteDriver();
  const vehicle = await f.db.insert("vehiculos", { patente: "TTGV44", marca: "MG", modelo: "ZS", activo: true });
  const askDay = await f.send(2, { text: "comision 3 dias mg azul" });
  assert.match(askDay.text, /Qué día empezó el arriendo/);
  const dayButtons = askDay.buttons.flat().map(b => b.data);
  assert.deepEqual(dayButtons.slice(0, 4), ["f:2:2026-11-29", "f:2:2026-11-28", "f:2:2026-11-27", "f:2:2026-11-26"]);
  const early = await f.send(3, { callback: "a:2" });
  assert.match(early.text, /Falta la fecha del arriendo/);
  assert.equal(f.table("arriendos").size, 0);
  const draftReply = await f.send(4, { callback: "f:2:2026-11-27" });
  assert.match(draftReply.text, /3 días \(\$15\.000\)\n/);
  assert.doesNotMatch(draftReply.text, /lavado/);
  const buttons = draftReply.buttons.flat();
  const arriendoBtn = buttons.find(b => b.data === "a:4");
  const soloBtn = buttons.find(b => b.data === "s:4");
  assert.ok(arriendoBtn);
  assert.ok(soloBtn);
  assert.match(arriendoBtn.label, /Guardar arriendo/);
  assert.match(soloBtn.label, /Guardar solo comisión/);

  const conflict = await f.send(5, { text: "comision 4 dias mg azul" });
  assert.match(conflict.text, /datos distintos/);

  const saved = await f.send(6, { callback: "a:4" });
  assert.match(saved.text, /Arriendo guardado: TTGV44 · 3 días \(\$15\.000\)\./);
  assert.equal(f.table("telegramDrafts").size, 0);
  assert.equal(f.table("gastos").size, 0);
  assert.equal(f.table("arriendos").size, 1);
  const [arriendo] = f.table("arriendos").values();
  assert.equal(arriendo.vehiculoId, vehicle);
  assert.equal(arriendo.inicio, "2026-11-27");
  assert.equal(arriendo.termino, "2026-11-29");
  assert.equal(arriendo.dias, 3);
  assert.equal(arriendo.comisionDias, 15000);
  assert.equal(arriendo.lavado, 0);
  assert.equal(arriendo.mes, "2026-11");
  assert.equal(arriendo.pagado, false);
  assert.equal(arriendo.senderNombre, "Viviana");
  assert.equal(arriendo.telegramUser, "42");
});

test("tapping Comisión and a day button can save solo comisión as a gastos row", async () => {
  const f = fixture();
  await f.inviteDriver();
  const vehicle = await f.db.insert("vehiculos", { patente: "VLWJ29", modelo: "Jolion", activo: true });
  await f.send(2, { text: "jolion blanco" });
  const pickDays = await f.send(3, { callback: "c:2:comision" });
  assert.match(pickDays.text, /Elige los días de arriendo/);
  const day3 = pickDays.buttons.flat().find(b => b.data === "d:3:3");
  assert.ok(day3);
  assert.equal(day3.label, "3 días");
  const askDay = await f.send(4, { callback: day3.data });
  assert.match(askDay.text, /Qué día empezó el arriendo/);
  const ready = await f.send(5, { text: "28/11" });
  assert.match(ready.text, /3 días \(\$15\.000\)\nRevisa/);
  const saved = await f.send(6, { callback: "s:5" });
  assert.match(saved.text, /Gasto guardado: VLWJ29 · Comisión · \$15\.000\./);
  assert.equal(f.table("arriendos").size, 0);
  assert.equal(f.table("gastos").size, 1);
  const [expense] = f.table("gastos").values();
  assert.equal(expense.vehiculoId, vehicle);
  assert.equal(expense.categoria, "comision");
  assert.equal(expense.monto, 15000);
  assert.equal(expense.fecha, "2026-11-28");
  assert.equal(expense.mes, "2026-11");
  assert.equal(f.table("telegramDrafts").size, 0);
});

test("saving an arriendo deletes any unused draft photo from storage", async () => {
  const f = fixture();
  await f.inviteDriver();
  await f.db.insert("vehiculos", { patente: "VRJD89", modelo: "Jolion", activo: true });
  await f.send(2, { photo: "unused-photo", text: "arriendo 2 dias jolion gris 25/11" });
  const saved = await f.send(3, { callback: "a:2" });
  assert.match(saved.text, /Arriendo guardado: VRJD89 · 2 días/);
  assert.deepEqual(f.deletedPhotos, ["unused-photo"]);
});

test("cambio de neumáticos se guarda en Taller y en Gastos con la misma boleta", async () => {
  const f = fixture();
  await f.inviteDriver();
  const vehicle = await f.db.insert("vehiculos", { patente: "RFPY44", activo: true });
  const draft = await f.send(2, { text: "cambio de neumaticos RFPY44 180 lucas", photo: "boleta-1" });
  assert.match(draft.text, /🔧 Neumáticos · \$180\.000 · Con boleta/);
  const save = draft.buttons.flat().find(b => b.data === "g:2");
  assert.ok(save);
  const saved = await f.send(3, { callback: "g:2" });
  assert.match(saved.text, /Guardado en Taller y Gastos: RFPY44 · Neumáticos · \$180\.000\./);
  const [mant] = f.table("mantenciones").values();
  assert.equal(mant.vehiculoId, vehicle);
  assert.equal(mant.tipo, "neumaticos");
  assert.equal(mant.costo, 180000);
  assert.equal(mant.fotoId, "boleta-1");
  const [gasto] = f.table("gastos").values();
  assert.equal(gasto.categoria, "mantencion");
  assert.equal(gasto.monto, 180000);
  assert.equal(gasto.fotoId, "boleta-1");
  // Quedan ligados (Taller mantiene el gasto mientras esté abierto) y con quién lo registró
  assert.equal(mant.gastoId, gasto._id);
  assert.equal(mant.registradoPor, gasto.senderNombre);
  assert.equal(gasto.registradoPor, gasto.senderNombre);
  assert.deepEqual(f.deletedPhotos, []);
  assert.equal(f.table("telegramDrafts").size, 0);
});

test("cambio de aceite pide kilometraje y próximo cambio antes de guardar", async () => {
  const f = fixture();
  await f.inviteDriver();
  await f.db.insert("vehiculos", { patente: "TTGV44", marca: "MG", modelo: "ZS", activo: true });
  const askKm = await f.send(2, { text: "cambio de aceite mg azul 45 lucas" });
  assert.match(askKm.text, /kilometraje actual/);
  assert.ok(!askKm.buttons.flat().some(b => b.data.startsWith("g:")));
  const askNext = await f.send(3, { text: "85000" });
  assert.match(askNext.text, /km 85\.000/);
  assert.match(askNext.text, /próximo cambio/);
  const pick = askNext.buttons.flat().find(b => b.data === "k:3:95000");
  assert.ok(pick);
  const ready = await f.send(4, { callback: pick.data });
  assert.match(ready.text, /km 85\.000 → próximo 95\.000/);
  const saved = await f.send(5, { callback: "g:4" });
  assert.match(saved.text, /Cambio de aceite · \$45\.000 · km 85\.000 → próximo 95\.000/);
  const [mant] = f.table("mantenciones").values();
  assert.equal(mant.kilometraje, 85000);
  assert.equal(mant.proximoKm, 95000);
  const [gasto] = f.table("gastos").values();
  assert.equal(gasto.categoria, "cambio_aceite");
});

test("todo en una frase y Taller desde el menú de categorías", async () => {
  const f = fixture();
  await f.inviteDriver();
  await f.db.insert("vehiculos", { patente: "TTGV44", activo: true });
  const ready = await f.send(2, { text: "cambio aceite TTGV44 45.000 85.000 km prox 95.000" });
  assert.ok(ready.buttons.flat().some(b => b.data === "g:2"));
  await f.send(3, { callback: "x:2" });
  const pickCat = await f.send(4, { text: "TTGV44 30000" });
  const taller = pickCat.buttons.flat().find(b => b.label === "🔧 Taller");
  assert.ok(taller);
  const pickTipo = await f.send(5, { callback: taller.data });
  assert.match(pickTipo.text, /Qué trabajo de taller/);
  const ready2 = await f.send(6, { callback: "y:5:bateria" });
  assert.match(ready2.text, /🔧 Batería/);
  await f.send(7, { callback: "g:6" });
  assert.equal(f.table("mantenciones").size, 1);
  assert.equal(f.table("gastos").size, 1);
});

test("/ayuda muestra el lenguaje del bot", async () => {
  const f = fixture();
  await f.inviteDriver();
  const help = await f.send(2, { text: "/ayuda" });
  assert.match(help.text, /cambio de aceite TTGV44/);
  assert.match(help.text, /arriendo 3 días/);
});

test("efectivo o abono se guarda como efectivo, y 'pagado en efectivo' no cambia la categoría", async () => {
  const f = fixture();
  await f.inviteDriver();
  const dueno = await f.db.insert("duenos", { nombre: "Carlos", activo: true });
  const vehiculoId = await f.db.insert("vehiculos", { patente: "TTGV44", marca: "MG", modelo: "ZS", duenoId: dueno, activo: true });
  // Se le deben 25.000 por un arriendo: el efectivo lo paga y sobran 15.000 para el dueño
  await f.db.insert("arriendos", { vehiculoId, inicio: "2026-11-20", termino: "2026-11-24", dias: 5, comisionDias: 25000, lavado: 0, mes: "2026-11", pagado: false, senderNombre: "Viviana" });
  const draft = await f.send(2, { text: "efectivo 40000 mg azul" });
  assert.match(draft.text, /Efectivo \/ abono/);
  const saved = await f.send(3, { callback: "s:2" });
  assert.equal(saved.text, "Efectivo registrado: TTGV44 · $40.000. Se usaron $25.000 para pagar lo que se te debía. No se te debe nada: debes entregar $15.000 a Carlos.");
  const [row] = f.table("gastos").values();
  assert.equal(row.categoria, "efectivo");
  assert.equal(row.monto, 40000);
  assert.equal(row.aplicado, 25000);
  assert.equal([...f.table("arriendos").values()][0].pagado, true);
  const [pago] = f.table("pagos").values();
  assert.equal(pago.tipo, "efectivo");
  assert.equal(pago.fecha, "2026-11-29");
  // Un gasto nuevo se paga solo con el efectivo que tiene
  await f.send(5, { text: "bencina 10000 mg azul" });
  const gasto = await f.send(6, { callback: "s:5" });
  assert.match(gasto.text, /Quedó pagado con el efectivo o abono que tenías \(\$10\.000\)/);
  // Efectivo que no alcanza para nada: queda a favor
  await f.send(7, { text: "estacionamiento 9000 mg azul" });
  await f.send(8, { callback: "s:7" });
  await f.send(9, { text: "efectivo 2000 mg azul" });
  const poco = await f.send(10, { callback: "s:9" });
  assert.equal(poco.text, "Efectivo registrado: TTGV44 · $2.000. Aún se te deben $2.000.");
  const bencina = await f.send(4, { text: "bencina pagada en efectivo 15000 mg azul" });
  assert.match(bencina.text, /Bencina/);
});
