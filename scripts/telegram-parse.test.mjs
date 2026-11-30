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

test("resuelve los apodos MG de la flota y mantiene ambiguo MG solo", () => {
  const fleet = [
    { _id: "RTTD15", patente: "RTTD15", marca: "MG" },
    { _id: "TTGV44", patente: "TTGV44", marca: "MG", modelo: "ZS" },
    { _id: "TCBC80", patente: "TCBC80", marca: "MG" },
  ];
  for (const [text, expected] of [
    ["mg papi bencina 20 lucas", "RTTD15"],
    ["20 lucas de bencina para el MG AZUL", "TTGV44"],
    ["20.000 bencina mg zs azul", "TTGV44"],
    ["bencina 20 lucas Mg blanco   Caco", "TCBC80"],
  ]) {
    const expense = parseExpense(text, fleet, "2026-11-30");
    assert.equal(expense.vehicleId, expected, text);
    assert.equal(expense.amount, 20000, text);
    assert.equal(expense.category, "bencina", text);
  }
  for (const text of ["mg azul RTTD15", "mg azul y mg papi"]) {
    assert.ok(parseExpense(text, fleet, "2026-11-30").problem, text);
  }
  assert.equal(parseExpense("mg azul TTGV44", fleet, "2026-11-30").vehicleId, "TTGV44");
  assert.equal(parseExpense("mg", fleet, "2026-11-30").vehicleCandidates.length, 3);
  assert.ok(parseExpense("mg azul", fleet.slice(2), "2026-11-30").problem);
});
