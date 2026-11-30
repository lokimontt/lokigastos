import test from "node:test";
import assert from "node:assert/strict";
import { parseExpense } from "../convex/telegramParse.ts";

const vehicles = ["VLWJ29", "VRJD89"].map(patente => ({ _id: patente, patente, modelo: "Jolion" }));
const parse = text => parseExpense(text, vehicles, "2026-03-01");

test("un modelo repetido requiere selección y no duplica el gasto", () => {
  const result = parse("30 lucas de bencina para el Jolion");
  assert.equal(result.amount, 30000);
  assert.equal(result.category, "bencina");
  assert.equal(result.vehicleId, undefined);
  assert.deepEqual(result.vehicleCandidates, ["VLWJ29", "VRJD89"]);
});

test("separa números de patente y fecha del monto en pesos", () => {
  const result = parse("ayer $2.500 estacionamiento VL-WJ-29");
  assert.equal(result.vehicleId, "VLWJ29");
  assert.equal(result.date, "2026-02-28");
  assert.equal(result.amount, 2500);
  assert.equal(parse("VLWJ29").amount, undefined);
});

test("interpreta formatos chilenos y gastos de mantención", () => {
  assert.equal(parse("1,5 lucas de pasajes").amount, 1500);
  assert.equal(parse("cambio de aceite de 3000").category, "cambio_aceite");
  assert.equal(parse("cambio de aceite de 3000").amount, 3000);
});

test("no elige montos, fechas ni patentes por adivinación", () => {
  for (const text of ["bencina 30 lucas y 2500 estacionamiento", "30/02/2026",
    "ZZZZ99 $3000", "VLWJ29 y VRJD89 $2500", "12,5 pesos", "-2500"]) {
    assert.ok(parse(text).problem, text);
  }
});
