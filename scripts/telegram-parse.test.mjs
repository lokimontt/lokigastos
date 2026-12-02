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

test("resuelve los apodos MG y Jolion de la flota y mantiene ambiguo el modelo solo", () => {
  const fleet = [
    { _id: "RTTD15", patente: "RTTD15", marca: "MG" },
    { _id: "TTGV44", patente: "TTGV44", marca: "MG", modelo: "ZS" },
    { _id: "TCBC80", patente: "TCBC80", marca: "MG" },
    { _id: "VRJD89", patente: "VRJD89", marca: "Haval", modelo: "Jolion" },
    { _id: "VLWJ29", patente: "VLWJ29", marca: "Haval", modelo: "Jolion" },
  ];
  for (const [text, expected] of [
    ["mg papi bencina 20 lucas", "RTTD15"],
    ["20 lucas de bencina para el MG AZUL", "TTGV44"],
    ["20.000 bencina mg zs azul", "TTGV44"],
    ["bencina 20 lucas Mg blanco   Caco", "TCBC80"],
    ["bencina 20 lucas jolion gris", "VRJD89"],
    ["20 lucas de bencina para el Jolion Blanco", "VLWJ29"],
  ]) {
    const expense = parseExpense(text, fleet, "2026-11-30");
    assert.equal(expense.vehicleId, expected, text);
    assert.equal(expense.amount, 20000, text);
    assert.equal(expense.category, "bencina", text);
  }
  for (const text of ["mg azul RTTD15", "mg azul y mg papi", "jolion gris y jolion blanco"]) {
    assert.ok(parseExpense(text, fleet, "2026-11-30").problem, text);
  }
  assert.equal(parseExpense("mg azul TTGV44", fleet, "2026-11-30").vehicleId, "TTGV44");
  assert.equal(parseExpense("jolion blanco VLWJ29", fleet, "2026-11-30").vehicleId, "VLWJ29");
  assert.equal(parseExpense("mg", fleet, "2026-11-30").vehicleCandidates.length, 3);
  assert.equal(parseExpense("jolion", fleet, "2026-11-30").vehicleId, undefined);
  assert.deepEqual(parseExpense("jolion", fleet, "2026-11-30").vehicleCandidates, ["VRJD89", "VLWJ29"]);
  assert.ok(parseExpense("mg azul", fleet.slice(2), "2026-11-30").problem);
});

test("interpreta lavado, comisión y días sin confundir días con montos", () => {
  const fleet = [
    { _id: "TTGV44", patente: "TTGV44", marca: "MG", modelo: "ZS" },
    { _id: "VLWJ29", patente: "VLWJ29", marca: "Haval", modelo: "Jolion" },
    { _id: "VRJD89", patente: "VRJD89", marca: "Haval", modelo: "Jolion" },
  ];
  const lavado = parseExpense("lavado 10000 jolion gris", fleet, "2026-11-30");
  assert.equal(lavado.category, "lavado");
  assert.equal(lavado.amount, 10000);
  assert.equal(lavado.vehicleId, "VRJD89");

  const comision = parseExpense("comision 3 dias mg azul", fleet, "2026-11-30");
  assert.equal(comision.category, "comision");
  assert.equal(comision.days, 3);
  assert.equal(comision.amount, undefined);
  assert.equal(comision.vehicleId, "TTGV44");

  const combo = parseExpense("comision y lavado 2 dias jolion blanco", fleet, "2026-11-30");
  assert.equal(combo.problem, undefined);
  assert.equal(combo.category, "comision");
  assert.equal(combo.days, 2);
  assert.equal(combo.amount, undefined);
  assert.equal(combo.vehicleId, "VLWJ29");

  const followUp = parseExpense("4 días", fleet, "2026-11-30");
  assert.equal(followUp.days, 4);
  assert.equal(followUp.amount, undefined);

  assert.ok(parseExpense("comision lavado bencina 3 dias", fleet, "2026-11-30").problem);
  for (const bad of ["0 dias", "61 dias", "2 dias y 3 dias", "comision 0 dias mg azul"]) {
    assert.ok(parseExpense(bad, fleet, "2026-11-30").problem, bad);
  }
});

test("entiende trabajos de taller con kilometraje en lenguaje natural", () => {
  const fleet = ["TTGV44", "RFPY44"].map(patente => ({ _id: patente, patente }));
  const p = text => parseExpense(text, fleet, "2026-12-02");
  const aceite = p("cambio de aceite TTGV44 45 lucas km 85.000 proximo 95000");
  assert.equal(aceite.tallerTipo, "cambio_aceite");
  assert.equal(aceite.category, "cambio_aceite");
  assert.equal(aceite.amount, 45000);
  assert.equal(aceite.kilometraje, 85000);
  assert.equal(aceite.proximoKm, 95000);
  const gomas = p("cambio de neumaticos RFPY44 180 lucas ayer");
  assert.equal(gomas.tallerTipo, "neumaticos");
  assert.equal(gomas.category, "mantencion");
  assert.equal(gomas.date, "2026-12-01");
  assert.equal(p("filtro de aceite 15000 TTGV44").tallerTipo, "filtros");
  assert.equal(p("aceite 8000 TTGV44").tallerTipo, undefined);
  assert.equal(p("revision tecnica 30000 TTGV44").tallerTipo, undefined);
  assert.ok(p("cambio de aceite km 90000 proximo 80000").problem);
  assert.ok(p("bencina y neumaticos 20000").problem);
});
