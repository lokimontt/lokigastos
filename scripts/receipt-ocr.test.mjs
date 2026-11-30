import { test } from "node:test";
import assert from "node:assert/strict";
import { extractReceipt } from "../convex/receiptOcr.ts";

test("recognizes final CLP amount and original date", () => {
  assert.deepEqual(extractReceipt("Fecha 1/2/2026\nSUBTOTAL: 20.000\nIVA 3.800\nTOTAL A PAGAR: $23.800\nVUELTO 200"),
    {amount:23800,day:"2026-02-01"});
  assert.deepEqual(extractReceipt("MONTO TOTAL\nCLP $ 2 500,00"), {amount:2500});
});
test("rejects subtotals, foreign currencies and unclear amounts", () => {
  for (const text of ["SUB TOTAL $ 230", "TOTAL IVA $ 500", "Total 3,99", "TOTAL $2.500\nUSD 1.25", "TOTAL $1.200\nTOTAL $1.500", "TOTAL $100\nTOTAL $4.O00"]) {
    assert.deepEqual(extractReceipt(text), {}, text);
  }
});
test("rejects invalid and conflicting dates independently", () => {
  assert.deepEqual(extractReceipt("31/02/2026 TOTAL\nTOTAL $2000"), {amount:2000});
  assert.deepEqual(extractReceipt("Fecha 2026-02-01\nVence 04/05/2026"), {});
  assert.deepEqual(extractReceipt("2024-02-29\n29.02.2024"), {day:"2024-02-29"});
});
