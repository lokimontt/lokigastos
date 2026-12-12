import assert from "node:assert/strict";
import test from "node:test";
import { fixture, loadConvexModule } from "./convex-fixture.mjs";

const httpMod = await loadConvexModule("convex/http.ts");
const retentionMod = await loadConvexModule("convex/fotosRetention.ts");
const reportesMod = await loadConvexModule("convex/reportes.ts");
const pagosMod = await loadConvexModule("convex/pagos.ts");
const gastosMod = await loadConvexModule("convex/gastos.ts");
const arriendosMod = await loadConvexModule("convex/arriendos.ts");

const PIN = "4321";
process.env.APP_PIN = PIN;

test("pickOptimalPhoto elige la versión legible más pequeña (>=800px), cae a la mayor si todas son <800px e ignora >maxPhoto", () => {
  const { pickOptimalPhoto } = httpMod;

  // Telegram envía varias resoluciones: 90, 320, 800 y 1280px
  const telegramSizes = [
    { file_id: "thumb", width: 90, height: 67, file_size: 2_500 },
    { file_id: "small", width: 320, height: 240, file_size: 18_000 },
    { file_id: "medium_800", width: 800, height: 600, file_size: 72_000 },
    { file_id: "large_1280", width: 1280, height: 960, file_size: 290_000 },
  ];
  assert.equal(pickOptimalPhoto(telegramSizes)?.file_id, "medium_800");

  // Foto vertical: height >= 800 cuenta como legible y desempata por file_size menor
  const portraitTie = [
    { file_id: "p_heavy", width: 600, height: 800, file_size: 110_000 },
    { file_id: "p_light", width: 600, height: 800, file_size: 65_000 },
    { file_id: "p_huge", width: 960, height: 1280, file_size: 310_000 },
  ];
  assert.equal(pickOptimalPhoto(portraitTie)?.file_id, "p_light");

  // Si todas son menores a 800px, elige la más grande válida
  const onlySmall = [
    { file_id: "tiny", width: 160, height: 120, file_size: 5_000 },
    { file_id: "best_small", width: 640, height: 480, file_size: 42_000 },
    { file_id: "mid_small", width: 320, height: 240, file_size: 16_000 },
  ];
  assert.equal(pickOptimalPhoto(onlySmall)?.file_id, "best_small");

  // Ignora fotos sin file_id válido o que superan maxBytes
  const oversized = [
    { file_id: 12345, width: 800, height: 600, file_size: 50_000 },
    { file_id: "too_big", width: 800, height: 600, file_size: 7 * 1024 * 1024 },
    { file_id: "ok_big", width: 1280, height: 960, file_size: 300_000 },
  ];
  assert.equal(pickOptimalPhoto(oversized)?.file_id, "ok_big");

  // Si todas superan el límite, retorna undefined
  assert.equal(
    pickOptimalPhoto([
      { file_id: "too_big", width: 800, height: 600, file_size: 1000 },
    ], 500),
    undefined,
  );
  assert.equal(pickOptimalPhoto([]), undefined);
});

test("fotosRetention.limpiarAntiguas borra fotos >90d de gastos/borradores/huérfanas, conserva <90d y preserva mantenciones", async () => {
  const f = fixture();
  const DIA_MS = 24 * 60 * 60 * 1000;
  const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

  assert.equal(retentionMod.RETENCION_FOTOS_DIAS, 90);
  assert.equal(retentionMod.RETENCION_FOTOS_MS, 90 * DIA_MS);

  const duenoId = await f.db.insert("duenos", { nombre: "Carlos", activo: true });
  const vehiculoId = await f.db.insert("vehiculos", {
    patente: "ABCD12",
    duenoId,
    activo: true,
  });

  // 1) Foto de gasto antigua (91 días) -> debe borrarse del storage y limpiar fotoId, conservando el gasto
  const fotoGastoVieja = f.putPhoto("st_gasto_vieja", NOW - 91 * DIA_MS);
  const gastoViejoId = await f.db.insert("gastos", {
    vehiculoId,
    categoria: "bencina",
    monto: 15000,
    fecha: "2026-08-30",
    mes: "2026-08",
    fotoId: fotoGastoVieja,
    pagado: true,
  });

  // 2) Foto de gasto reciente (89 días) -> debe conservarse
  const fotoGastoReciente = f.putPhoto("st_gasto_reciente", NOW - 89 * DIA_MS);
  const gastoRecienteId = await f.db.insert("gastos", {
    vehiculoId,
    categoria: "pasajes",
    monto: 4000,
    fecha: "2026-09-02",
    mes: "2026-09",
    fotoId: fotoGastoReciente,
    pagado: false,
  });

  // 3) Foto de mantención antigua (180 días) -> debe preservarse intacta
  const fotoMantVieja = f.putPhoto("st_mant_vieja", NOW - 180 * DIA_MS);
  const mantId = await f.db.insert("mantenciones", {
    vehiculoId,
    fecha: "2026-06-01",
    tipo: "cambio_aceite",
    descripcion: "Cambio aceite taller",
    fotoId: fotoMantVieja,
  });

  // 4) Foto de borrador Telegram antiguo (100 días) -> borra foto y limpia draft.photo
  const fotoDraftVieja = f.putPhoto("st_draft_vieja", NOW - 100 * DIA_MS);
  const draftId = await f.db.insert("telegramDrafts", {
    user: "42",
    revision: 1,
    day: "2026-08-20",
    photo: fotoDraftVieja,
    notes: "borrador viejo",
  });

  // 5) Foto huérfana antigua (120 días) -> borra foto
  const fotoHuerfana = f.putPhoto("st_huerfana", NOW - 120 * DIA_MS);

  const res = await retentionMod.limpiarAntiguas._handler(f.ctx, { now: NOW });
  assert.deepEqual(res, {
    eliminadas: 3,
    gastosActualizados: 1,
    borradoresLimpiados: 1,
    quedanMas: false,
  });
  assert.equal(f.scheduled.length, 0);

  // Storage: se eliminaron las 3 antiguas no-mantención; se conservaron la reciente y la de mantención
  assert.deepEqual(
    [...f.deletedPhotos].sort(),
    [fotoDraftVieja, fotoGastoVieja, fotoHuerfana].sort(),
  );
  assert.equal(f.storageFiles.has(fotoGastoReciente), true);
  assert.equal(f.storageFiles.has(fotoMantVieja), true);

  // El gasto antiguo sigue existiendo con todos sus datos, solo sin fotoId
  const gastoViejo = await f.db.get("gastos", gastoViejoId);
  assert.ok(gastoViejo);
  assert.equal(gastoViejo.monto, 15000);
  assert.equal(gastoViejo.fotoId, undefined);

  // El gasto reciente y la mantención mantienen sus fotos
  assert.equal((await f.db.get("gastos", gastoRecienteId)).fotoId, fotoGastoReciente);
  assert.equal((await f.db.get("mantenciones", mantId)).fotoId, fotoMantVieja);

  // El borrador mantiene su registro pero sin photo
  assert.equal((await f.db.get("telegramDrafts", draftId)).photo, undefined);
});

test("fotosRetention.limpiarAntiguas preserva las fotos de documentos de vencimientos aunque tengan más de 90 días", async () => {
  const f = fixture();
  const DIA_MS = 24 * 60 * 60 * 1000;
  const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

  const duenoId = await f.db.insert("duenos", { nombre: "Carlos", activo: true });
  const vehiculoId = await f.db.insert("vehiculos", { patente: "ABCD12", duenoId, activo: true });

  // Foto del permiso de circulación de hace 200 días (registro ya cumplido) -> se conserva
  const fotoVencVieja = f.putPhoto("st_venc_vieja", NOW - 200 * DIA_MS);
  const vencId = await f.db.insert("vencimientos", {
    vehiculoId,
    tipo: "permiso_circulacion",
    fechaVencimiento: "2026-03-31",
    avisarDiasAntes: 30,
    completado: true,
    fotoId: fotoVencVieja,
  });
  // Huérfana antigua -> se borra
  const fotoHuerfana = f.putPhoto("st_huerfana", NOW - 120 * DIA_MS);

  const res = await retentionMod.limpiarAntiguas._handler(f.ctx, { now: NOW });
  assert.deepEqual(res, { eliminadas: 1, gastosActualizados: 0, borradoresLimpiados: 0, quedanMas: false });
  assert.deepEqual(f.deletedPhotos, [fotoHuerfana]);
  assert.equal(f.storageFiles.has(fotoVencVieja), true);
  assert.equal((await f.db.get("vencimientos", vencId)).fotoId, fotoVencVieja);
});

test("fotosRetention.limpiarAntiguas corta en lotes de 50 y agenda continuación", async () => {
  const f = fixture();
  const DIA_MS = 24 * 60 * 60 * 1000;
  const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

  for (let i = 0; i < 55; i++) {
    f.putPhoto(`old_${i}`, NOW - (95 + i) * DIA_MS);
  }

  const batch1 = await retentionMod.limpiarAntiguas._handler(f.ctx, { now: NOW });
  assert.equal(batch1.eliminadas, 50);
  assert.equal(batch1.quedanMas, true);
  assert.equal(f.scheduled.length, 1);
  assert.equal(f.scheduled[0].delayMs, 0);
  assert.deepEqual(f.scheduled[0].args, { now: NOW });

  const batch2 = await retentionMod.limpiarAntiguas._handler(f.ctx, { now: NOW });
  assert.equal(batch2.eliminadas, 5);
  assert.equal(batch2.quedanMas, false);
  assert.equal(f.storageFiles.size, 0);
});

test("reportes.resumen y reportes.porDueno separan comisión, lavado, gastos, pendiente, porPersona y porDueno sin doble conteo", async () => {
  const f = fixture();

  const duenoCarlos = await f.db.insert("duenos", { nombre: "Carlos", activo: true });
  const duenoMaria = await f.db.insert("duenos", { nombre: "María", activo: true });

  const veh1 = await f.db.insert("vehiculos", {
    patente: "ABCD11",
    duenoId: duenoCarlos,
    activo: true,
  });
  const veh2 = await f.db.insert("vehiculos", {
    patente: "EFGH22",
    duenoId: duenoCarlos,
    activo: true,
  });
  const veh3 = await f.db.insert("vehiculos", {
    patente: "IJKL33",
    duenoId: duenoMaria,
    activo: true,
  });

  // Arriendos 2026-11
  await f.db.insert("arriendos", {
    vehiculoId: veh1,
    inicio: "2026-11-02",
    termino: "2026-11-04",
    dias: 3,
    comisionDias: 15000,
    lavado: 10000,
    mes: "2026-11",
    pagado: false,
    // sin senderNombre -> default "Viviana"
  });
  await f.db.insert("arriendos", {
    vehiculoId: veh2,
    inicio: "2026-11-05",
    termino: "2026-11-06",
    dias: 2,
    comisionDias: 10000,
    lavado: 10000,
    mes: "2026-11",
    pagado: true,
    senderNombre: "  Pedro  ",
  });
  await f.db.insert("arriendos", {
    vehiculoId: veh3,
    inicio: "2026-11-10",
    termino: "2026-11-13",
    dias: 4,
    comisionDias: 20000,
    lavado: 10000,
    mes: "2026-11",
    pagado: false,
    senderNombre: "Pedro",
  });

  // Gastos 2026-11 (incluye lavado y comisión sueltos enviados por Telegram)
  await f.db.insert("gastos", {
    vehiculoId: veh1,
    categoria: "bencina",
    monto: 18000,
    fecha: "2026-11-03",
    mes: "2026-11",
    pagado: false,
    senderNombre: "Viviana",
  });
  await f.db.insert("gastos", {
    vehiculoId: veh1,
    categoria: "lavado",
    monto: 10000,
    fecha: "2026-11-04",
    mes: "2026-11",
    pagado: false,
    senderNombre: "Viviana",
  });
  await f.db.insert("gastos", {
    vehiculoId: veh2,
    categoria: "comision",
    monto: 15000,
    fecha: "2026-11-08",
    mes: "2026-11",
    pagado: true,
    senderNombre: "   ", // vacío -> default "Viviana"
  });
  await f.db.insert("gastos", {
    vehiculoId: veh3,
    categoria: "estacionamiento",
    monto: 4500,
    fecha: "2026-11-11",
    mes: "2026-11",
    pagado: true,
    senderNombre: "Ana",
  });
  await f.db.insert("gastos", {
    vehiculoId: veh3,
    categoria: "bencina",
    monto: 12000,
    fecha: "2026-11-12",
    mes: "2026-11",
    pagado: false,
    senderNombre: "Ana",
  });

  // Gasto de otro mes (no debe contaminar 2026-11)
  await f.db.insert("gastos", {
    vehiculoId: veh1,
    categoria: "bencina",
    monto: 99000,
    fecha: "2026-10-20",
    mes: "2026-10",
    pagado: false,
    senderNombre: "Viviana",
  });

  const resumen = await reportesMod.resumen._handler(f.ctx, {
    pin: PIN,
    mes: "2026-11",
  });

  assert.equal(resumen.arriendos, 3);
  assert.equal(resumen.totalDias, 9);
  assert.equal(resumen.comisionDias, 60000);
  assert.equal(resumen.comisionLavado, 40000);
  assert.equal(resumen.totalComision, 100000);
  assert.equal(resumen.totalGastos, 34500);
  assert.equal(resumen.totalPagarViviana, 134500);
  assert.equal(resumen.totalPagarViviana, resumen.totalComision + resumen.totalGastos);
  assert.equal(resumen.totalPendiente, 95000);

  assert.deepEqual(resumen.porCategoria, [
    { categoria: "bencina", total: 30000 },
    { categoria: "comision", total: 15000 },
    { categoria: "lavado", total: 10000 },
    { categoria: "estacionamiento", total: 4500 },
  ]);

  assert.deepEqual(resumen.porPersona, [
    {
      nombre: "Viviana",
      dias: 3,
      comisionDias: 30000,
      lavado: 20000,
      totalComision: 50000,
      gastos: 18000,
      efectivo: 0,
      total: 68000,
      pendiente: 53000,
    },
    {
      nombre: "Pedro",
      dias: 6,
      comisionDias: 30000,
      lavado: 20000,
      totalComision: 50000,
      gastos: 0,
      efectivo: 0,
      total: 50000,
      pendiente: 30000,
    },
    {
      nombre: "Ana",
      dias: 0,
      comisionDias: 0,
      lavado: 0,
      totalComision: 0,
      gastos: 16500,
      efectivo: 0,
      total: 16500,
      pendiente: 12000,
    },
  ]);

  assert.deepEqual(resumen.porVehiculo, [
    {
      vehiculoId: veh1,
      patente: "ABCD11",
      duenoId: duenoCarlos,
      dueno: "Carlos",
      dias: 3,
      comisionDias: 15000,
      lavado: 20000,
      comision: 35000,
      gastos: 18000,
      efectivo: 0,
      total: 53000,
      pendiente: 53000,
    },
    {
      vehiculoId: veh3,
      patente: "IJKL33",
      duenoId: duenoMaria,
      dueno: "María",
      dias: 4,
      comisionDias: 20000,
      lavado: 10000,
      comision: 30000,
      gastos: 16500,
      efectivo: 0,
      total: 46500,
      pendiente: 42000,
    },
    {
      vehiculoId: veh2,
      patente: "EFGH22",
      duenoId: duenoCarlos,
      dueno: "Carlos",
      dias: 2,
      comisionDias: 25000,
      lavado: 10000,
      comision: 35000,
      gastos: 0,
      efectivo: 0,
      total: 35000,
      pendiente: 0,
    },
  ]);

  const duenos = await reportesMod.porDueno._handler(f.ctx, {
    pin: PIN,
    mes: "2026-11",
  });

  assert.deepEqual(duenos, [
    {
      duenoId: duenoCarlos,
      nombre: "Carlos",
      vehiculos: [
        {
          vehiculoId: veh1,
          patente: "ABCD11",
          dias: 3,
          comisionDias: 15000,
          lavado: 20000,
          comision: 35000,
          gastos: 18000,
          efectivo: 0,
          total: 53000,
          pendiente: 53000,
        },
        {
          vehiculoId: veh2,
          patente: "EFGH22",
          dias: 2,
          comisionDias: 25000,
          lavado: 10000,
          comision: 35000,
          gastos: 0,
          efectivo: 0,
          total: 35000,
          pendiente: 0,
        },
      ],
      dias: 5,
      comisionDias: 40000,
      lavado: 30000,
      comision: 70000,
      gastos: 18000,
      efectivo: 0,
      total: 88000,
      pendiente: 53000,
    },
    {
      duenoId: duenoMaria,
      nombre: "María",
      vehiculos: [
        {
          vehiculoId: veh3,
          patente: "IJKL33",
          dias: 4,
          comisionDias: 20000,
          lavado: 10000,
          comision: 30000,
          gastos: 16500,
          efectivo: 0,
          total: 46500,
          pendiente: 42000,
        },
      ],
      dias: 4,
      comisionDias: 20000,
      lavado: 10000,
      comision: 30000,
      gastos: 16500,
      efectivo: 0,
      total: 46500,
      pendiente: 42000,
    },
  ]);

  // Invariantes: cada fila cumple total === comisionDias + lavado + gastos
  for (const pv of resumen.porVehiculo) {
    assert.equal(pv.comision, pv.comisionDias + pv.lavado);
    assert.equal(pv.total, pv.comisionDias + pv.lavado + pv.gastos);
  }
  for (const pp of resumen.porPersona) {
    assert.equal(pp.totalComision, pp.comisionDias + pp.lavado);
    assert.equal(pp.total, pp.comisionDias + pp.lavado + pp.gastos);
  }
  for (const d of duenos) {
    assert.equal(d.comision, d.comisionDias + d.lavado);
    assert.equal(d.total, d.comisionDias + d.lavado + d.gastos);
  }
});

test("reportes.porDueno (liquidación) sigue incluyendo lo pagado; el efectivo resta del total pero no del pendiente", async () => {
  const f = fixture();
  const dueno = await f.db.insert("duenos", { nombre: "Carlos", activo: true });
  const veh = await f.db.insert("vehiculos", { patente: "ABCD11", duenoId: dueno, activo: true });
  await f.db.insert("arriendos", {
    vehiculoId: veh, inicio: "2026-11-02", termino: "2026-11-04", dias: 3,
    comisionDias: 15000, lavado: 10000, mes: "2026-11", pagado: false,
  });
  await f.db.insert("arriendos", {
    vehiculoId: veh, inicio: "2026-11-08", termino: "2026-11-09", dias: 1,
    comisionDias: 5000, lavado: 0, mes: "2026-11", pagado: true,
  });
  await f.db.insert("gastos", { vehiculoId: veh, categoria: "bencina", monto: 8000, fecha: "2026-11-03", mes: "2026-11", pagado: false });
  await f.db.insert("gastos", { vehiculoId: veh, categoria: "efectivo", monto: 20000, fecha: "2026-11-04", mes: "2026-11", pagado: false });
  await f.db.insert("gastos", { vehiculoId: veh, categoria: "efectivo", monto: 5000, fecha: "2026-11-05", mes: "2026-11", pagado: true });

  const [d] = await reportesMod.porDueno._handler(f.ctx, { pin: PIN, mes: "2026-11" });
  assert.equal(d.comision, 30000);
  assert.equal(d.efectivo, 25000);
  assert.equal(d.total, 30000 + 8000 - 25000);
  // Pendiente = cargos abiertos (el efectivo se concilia por persona)
  assert.equal(d.pendiente, 25000 + 8000);
});

// ---- Pagos, abonos y efectivo ----

async function base(f) {
  const carlos = await f.db.insert("duenos", { nombre: "Carlos", activo: true });
  const maria = await f.db.insert("duenos", { nombre: "María", activo: true });
  const veh1 = await f.db.insert("vehiculos", { patente: "ABCD11", duenoId: carlos, activo: true });
  const veh2 = await f.db.insert("vehiculos", { patente: "EFGH22", duenoId: carlos, activo: true });
  const veh3 = await f.db.insert("vehiculos", { patente: "IJKL33", duenoId: maria, activo: true });
  return { carlos, maria, veh1, veh2, veh3 };
}

function arriendo(f, vehiculoId, inicio, comisionDias, extra = {}) {
  return f.db.insert("arriendos", {
    vehiculoId, inicio, termino: inicio, dias: comisionDias / 5000, comisionDias, lavado: 0,
    mes: inicio.slice(0, 7), pagado: false, ...extra,
  });
}

function gasto(f, vehiculoId, categoria, monto, fecha, extra = {}) {
  return f.db.insert("gastos", { vehiculoId, categoria, monto, fecha, mes: fecha.slice(0, 7), pagado: false, ...extra });
}

const pagosRows = (f) => [...f.table("pagos").values()];
const pendientes = (f, mes) => reportesMod.pendientes._handler(f.ctx, { pin: PIN, mes });

test("efectivo menor que la deuda: cierra los cargos más antiguos que caben (saltando los que no) y el resto queda a favor", async () => {
  const f = fixture();
  const { veh1, veh2 } = await base(f);
  const a1 = await arriendo(f, veh1, "2026-11-01", 15000);
  const a2 = await arriendo(f, veh2, "2026-11-02", 20000);
  const bencina = await gasto(f, veh1, "bencina", 8000, "2026-11-03");

  const efId = await gastosMod.create._handler(f.ctx, {
    pin: PIN, vehiculoId: veh1, categoria: "efectivo", monto: 25000, fecha: "2026-11-04",
  });

  assert.equal((await f.db.get("arriendos", a1)).pagado, true);
  assert.equal((await f.db.get("arriendos", a2)).pagado, false, "20.000 no cabe en 10.000 restantes");
  assert.equal((await f.db.get("gastos", bencina)).pagado, true, "uno posterior más chico sí cabe");
  const ef = await f.db.get("gastos", efId);
  assert.equal(ef.aplicado, 23000);
  assert.equal(ef.pagado, false);

  const rows = pagosRows(f);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tipo, "efectivo");
  assert.equal(rows[0].persona, "Viviana");
  assert.equal(rows[0].monto, 23000);
  assert.deepEqual(rows[0].arriendoIds, [a1]);
  assert.deepEqual(rows[0].gastoIds, [bencina]);
  assert.deepEqual(rows[0].consumos, [{ tipo: "gasto", id: efId, monto: 23000 }]);

  // Idempotente
  const again = await pagosMod.conciliarPersona(f.ctx, "Viviana", "2026-11-05");
  assert.equal(again.cerrados, 0);
  assert.equal(pagosRows(f).length, 1);

  const r = await pendientes(f);
  assert.equal(r.bruto, 20000);
  assert.equal(r.creditoDescontado, 2000);
  assert.equal(r.porPagar, 18000);
  assert.equal(r.totalEntregar, 0);
  assert.deepEqual(r.porPersona, [
    { nombre: "Viviana", bruto: 20000, abono: 0, efectivo: 2000, saldo: 18000, entregar: [] },
  ]);
  assert.deepEqual(r.porVehiculo.map((v) => [v.patente, v.pendiente]), [["EFGH22", 20000]]);
  assert.deepEqual(r.porCategoria, []);
});

test("efectivo mayor que la deuda: todo queda pagado y lo que sobra se debe entregar al dueño de ese auto; un cargo nuevo se descuenta solo", async () => {
  const f = fixture();
  const { veh1, veh3, maria } = await base(f);
  const a1 = await arriendo(f, veh1, "2026-11-01", 15000);
  const efId = await gastosMod.create._handler(f.ctx, {
    pin: PIN, vehiculoId: veh3, categoria: "efectivo", monto: 40000, fecha: "2026-11-02",
  });
  assert.equal((await f.db.get("arriendos", a1)).pagado, true);

  let r = await pendientes(f);
  assert.equal(r.porPagar, 0);
  assert.equal(r.bruto, 0);
  assert.deepEqual(r.porVehiculo, []);
  assert.equal(r.totalEntregar, 25000);
  assert.deepEqual(r.porPersona, [
    { nombre: "Viviana", bruto: 0, abono: 0, efectivo: 25000, saldo: -25000, entregar: [{ duenoId: maria, dueno: "María", monto: 25000 }] },
  ]);

  // Arriendo nuevo desde la web: queda pagado al tiro con el efectivo que tiene
  const a2 = await arriendosMod.create._handler(f.ctx, {
    pin: PIN, vehiculoId: veh1, inicio: "2026-11-05", termino: "2026-11-07",
  });
  assert.equal((await f.db.get("arriendos", a2)).pagado, true);
  assert.equal((await f.db.get("gastos", efId)).aplicado, 25000);
  r = await pendientes(f);
  assert.equal(r.totalEntregar, 15000);
  assert.equal(pagosRows(f).filter((p) => p.tipo === "efectivo").length, 2);

  // Entregó el efectivo a María
  const entregado = await pagosMod.entregarEfectivo._handler(f.ctx, { pin: PIN, persona: "Viviana", duenoId: maria });
  assert.equal(entregado, 15000);
  const ef = await f.db.get("gastos", efId);
  assert.equal(ef.aplicado, 40000);
  assert.equal(ef.pagado, true);
  r = await pendientes(f);
  assert.deepEqual(r.porPersona, []);
  assert.equal(r.totalEntregar, 0);
  await assert.rejects(
    () => pagosMod.entregarEfectivo._handler(f.ctx, { pin: PIN, persona: "Viviana", duenoId: maria }),
    /No hay efectivo/,
  );

  const hist = await pagosMod.historial._handler(f.ctx, { pin: PIN });
  const entrega = hist.find((h) => h.tipo === "entrega");
  assert.equal(entrega.dueno, "María");
  assert.equal(entrega.monto, 15000);

  // Deshacer la entrega devuelve el efectivo por entregar
  await pagosMod.deshacer._handler(f.ctx, { pin: PIN, id: entrega._id });
  const ef2 = await f.db.get("gastos", efId);
  assert.equal(ef2.aplicado, 25000);
  assert.equal(ef2.pagado, false);
  assert.equal((await pendientes(f)).totalEntregar, 15000);
});

test("pagos.pagarPendiente descuenta el crédito de la persona, deja fila de transferencia y se puede deshacer", async () => {
  const f = fixture();
  const { veh1, veh2 } = await base(f);
  const a1 = await arriendo(f, veh1, "2026-11-02", 20000);
  const g1 = await gasto(f, veh1, "bencina", 8000, "2026-11-03");
  const gOct = await gasto(f, veh1, "bencina", 7000, "2026-10-03");
  await gasto(f, veh2, "pasajes", 6000, "2026-11-04");
  // 5.000 en efectivo: no alcanza para ningún cargo, queda a favor
  const efId = await gastosMod.create._handler(f.ctx, {
    pin: PIN, vehiculoId: veh2, categoria: "efectivo", monto: 5000, fecha: "2026-11-05",
  });
  assert.equal(pagosRows(f).length, 0);

  const prev = await pagosMod.previsualizarPago._handler(f.ctx, { pin: PIN, vehiculoIds: [veh1], mes: "2026-11" });
  assert.deepEqual(prev, {
    bruto: 28000, creditoUsado: 5000, aTransferir: 23000,
    porPersona: [{ persona: "Viviana", bruto: 28000, creditoUsado: 5000, aTransferir: 23000 }],
  });

  const res = await pagosMod.pagarPendiente._handler(f.ctx, { pin: PIN, vehiculoIds: [veh1], mes: "2026-11" });
  assert.deepEqual(res, { arriendos: 1, gastos: 1, monto: 23000 });
  assert.equal((await f.db.get("arriendos", a1)).pagado, true);
  assert.equal((await f.db.get("gastos", g1)).pagado, true);
  assert.equal((await f.db.get("gastos", gOct)).pagado, false);
  const ef = await f.db.get("gastos", efId);
  assert.equal(ef.pagado, true);
  assert.equal(ef.aplicado, 5000);

  const [row] = pagosRows(f);
  assert.equal(row.tipo, "transferencia");
  assert.equal(row.monto, 23000);
  assert.deepEqual(row.arriendoIds, [a1]);
  assert.deepEqual(row.gastoIds, [g1]);
  assert.deepEqual(row.consumos, [{ tipo: "gasto", id: efId, monto: 5000 }]);

  const nov = await pendientes(f, "2026-11");
  assert.deepEqual(nov.porVehiculo.map((v) => [v.patente, v.pendiente]), [["EFGH22", 6000]]);
  assert.equal(nov.porPagar, 6000);
  const oct = await pendientes(f, "2026-10");
  assert.equal(oct.porPagar, 7000);

  const hist = await pagosMod.historial._handler(f.ctx, { pin: PIN });
  assert.equal(hist.length, 1);
  assert.equal(hist[0].creditoUsado, 5000);
  assert.equal(hist[0].arriendos, 1);
  assert.equal(hist[0].gastos, 1);

  // Deshacer: reabre los cargos y devuelve el efectivo
  await pagosMod.deshacer._handler(f.ctx, { pin: PIN, id: row._id });
  assert.equal(pagosRows(f).length, 0);
  assert.equal((await f.db.get("arriendos", a1)).pagado, false);
  assert.equal((await f.db.get("gastos", g1)).pagado, false);
  const ef2 = await f.db.get("gastos", efId);
  assert.equal(ef2.pagado, false);
  assert.equal(ef2.aplicado, undefined);
  assert.equal((await pendientes(f)).porPagar, 20000 + 8000 + 7000 + 6000 - 5000);

  await assert.rejects(() => pagosMod.pagarPendiente._handler(f.ctx, { pin: "0000", vehiculoIds: [veh2] }));
  await assert.rejects(() => pagosMod.pagarPendiente._handler(f.ctx, { pin: PIN, vehiculoIds: [] }), /al menos un vehículo/);
});

test("pagos.pagarPersona paga todo lo de esa persona en todos los autos, usa su crédito y no toca a las demás", async () => {
  const f = fixture();
  const { veh1, veh2, veh3 } = await base(f);
  await f.db.insert("personas", { nombre: "Ana", activo: true });
  await f.db.insert("personas", { nombre: "Sin Nada", activo: true });
  // Viviana: cargos en tres autos y dos meses + abono y efectivo a favor
  const a1 = await arriendo(f, veh1, "2026-10-02", 20000);
  const g1 = await gasto(f, veh2, "bencina", 8000, "2026-11-03");
  const g2 = await gasto(f, veh3, "pasajes", 6000, "2026-11-04");
  const abono = await f.db.insert("pagos", {
    fecha: "2026-11-01", mes: "2026-11", persona: "Viviana", tipo: "abono", monto: 3000, aplicado: 0,
    arriendoIds: [], gastoIds: [], consumos: [],
  });
  const ef = await gasto(f, veh2, "efectivo", 4000, "2026-11-05");
  // Ana: cargos propios que no se deben tocar
  const aAna = await arriendo(f, veh1, "2026-11-06", 10000, { senderNombre: "Ana" });
  const gAna = await gasto(f, veh3, "bencina", 5000, "2026-11-07", { senderNombre: "Ana" });

  const prev = await pagosMod.previsualizarPago._handler(f.ctx, { pin: PIN, persona: " Viviana " });
  assert.deepEqual(prev, {
    bruto: 34000, creditoUsado: 7000, aTransferir: 27000,
    porPersona: [{ persona: "Viviana", bruto: 34000, creditoUsado: 7000, aTransferir: 27000 }],
  });
  // Mismo monto que muestra Inicio como saldo de la persona
  const viv = (await pendientes(f)).porPersona.find((p) => p.nombre === "Viviana");
  assert.equal(viv.saldo, prev.aTransferir);

  const res = await pagosMod.pagarPersona._handler(f.ctx, { pin: PIN, actor: "Caco", persona: "Viviana" });
  assert.deepEqual(res, { arriendos: 1, gastos: 2, monto: 27000 });
  assert.equal((await f.db.get("arriendos", a1)).pagado, true);
  assert.equal((await f.db.get("gastos", g1)).pagado, true);
  assert.equal((await f.db.get("gastos", g2)).pagado, true);
  assert.equal((await f.db.get("pagos", abono)).aplicado, 3000);
  const efDoc = await f.db.get("gastos", ef);
  assert.equal(efDoc.aplicado, 4000);
  assert.equal(efDoc.pagado, true);
  // Ana intacta
  assert.equal((await f.db.get("arriendos", aAna)).pagado, false);
  assert.equal((await f.db.get("gastos", gAna)).pagado, false);

  const row = pagosRows(f).find((p) => p.tipo === "transferencia");
  assert.equal(row.persona, "Viviana");
  assert.equal(row.monto, 27000);
  assert.equal(row.registradoPor, "Caco");
  assert.deepEqual(row.arriendoIds, [a1]);
  assert.deepEqual(row.gastoIds.sort(), [g1, g2].sort());
  assert.deepEqual(row.consumos, [
    { tipo: "pago", id: abono, monto: 3000 },
    { tipo: "gasto", id: ef, monto: 4000 },
  ]);
  const hist = await pagosMod.historial._handler(f.ctx, { pin: PIN });
  assert.equal(hist.filter((h) => h.tipo === "transferencia").length, 1);

  const r = await pendientes(f);
  assert.deepEqual(r.porPersona.map((p) => [p.nombre, p.saldo]), [["Ana", 15000]]);

  // Nada pendiente, persona vacía o desconocida: mensajes claros
  await assert.rejects(() => pagosMod.pagarPersona._handler(f.ctx, { pin: PIN, persona: "Viviana" }), /No hay nada pendiente de pagarle a Viviana/);
  await assert.rejects(() => pagosMod.pagarPersona._handler(f.ctx, { pin: PIN, persona: "Sin Nada" }), /No hay nada pendiente de pagarle a Sin Nada/);
  await assert.rejects(() => pagosMod.pagarPersona._handler(f.ctx, { pin: PIN, persona: "  " }), /Elige a quién pagarle/);
  await assert.rejects(() => pagosMod.pagarPersona._handler(f.ctx, { pin: PIN, persona: "Pedro" }), /No existe la persona "Pedro"/);
  await assert.rejects(() => pagosMod.previsualizarPago._handler(f.ctx, { pin: PIN, persona: "Pedro" }), /No existe la persona/);
  await assert.rejects(() => pagosMod.pagarPersona._handler(f.ctx, { pin: "0000", persona: "Ana" }), /PIN incorrecto/);
  assert.equal(pagosRows(f).filter((p) => p.tipo === "transferencia").length, 1);

  // Deshacer devuelve todo a pendiente, incluido el crédito
  await pagosMod.deshacer._handler(f.ctx, { pin: PIN, id: row._id });
  assert.equal((await f.db.get("arriendos", a1)).pagado, false);
  assert.equal((await f.db.get("pagos", abono)).aplicado, 0);
  assert.equal((await f.db.get("gastos", ef)).pagado, false);
});

test("pagos.abonar: el abono paga lo más antiguo que cabe, se usa antes que el efectivo y no se puede deshacer si ya se usó", async () => {
  const f = fixture();
  const { veh1 } = await base(f);
  const a1 = await arriendo(f, veh1, "2026-11-01", 15000);
  const a2 = await arriendo(f, veh1, "2026-11-02", 20000);

  await assert.rejects(
    () => pagosMod.abonar._handler(f.ctx, { pin: PIN, persona: "Viviana", monto: 0, fecha: "2026-11-05" }),
    /mayor a 0/,
  );
  const res = await pagosMod.abonar._handler(f.ctx, { pin: PIN, persona: "Viviana", monto: 30000, fecha: "2026-11-05", nota: " adelanto " });
  assert.deepEqual(res, { cubierto: 15000, saldo: 5000 });
  assert.equal((await f.db.get("arriendos", a1)).pagado, true);
  assert.equal((await f.db.get("arriendos", a2)).pagado, false);

  const abono = pagosRows(f).find((p) => p.tipo === "abono");
  assert.equal(abono.aplicado, 15000);
  assert.equal(abono.nota, "adelanto");
  const auto = pagosRows(f).find((p) => p.tipo === "efectivo");
  assert.deepEqual(auto.consumos, [{ tipo: "pago", id: abono._id, monto: 15000 }]);

  // Efectivo nuevo: se usa primero el abono, así lo que sobra es efectivo
  const efId = await gastosMod.create._handler(f.ctx, {
    pin: PIN, vehiculoId: veh1, categoria: "efectivo", monto: 10000, fecha: "2026-11-06",
  });
  assert.equal((await f.db.get("arriendos", a2)).pagado, true);
  assert.equal(pagosRows(f).find((p) => p._id === abono._id).aplicado, 30000);
  assert.equal((await f.db.get("gastos", efId)).aplicado, 5000);

  let r = await pendientes(f);
  assert.deepEqual(r.porPersona.map((p) => [p.nombre, p.abono, p.efectivo, p.saldo]), [["Viviana", 0, 5000, -5000]]);

  await assert.rejects(() => pagosMod.deshacer._handler(f.ctx, { pin: PIN, id: abono._id }), /deshaz primero/);
  // Deshaciendo los pagos automáticos el abono queda libre y se puede borrar
  for (const p of pagosRows(f).filter((p) => p.tipo === "efectivo")) {
    await pagosMod.deshacer._handler(f.ctx, { pin: PIN, id: p._id });
  }
  assert.equal(pagosRows(f).find((p) => p._id === abono._id).aplicado, 0);
  await pagosMod.deshacer._handler(f.ctx, { pin: PIN, id: abono._id });
  assert.equal(pagosRows(f).length, 0);
  r = await pendientes(f);
  assert.equal(r.bruto, 35000);
  assert.equal(r.porPagar, 25000, "35.000 − 10.000 de efectivo sin usar");
});

test("gastos y arriendos: guardas del efectivo ya usado y de cargos pagados desde el historial", async () => {
  const f = fixture();
  const { veh1, veh2 } = await base(f);
  const a1 = await arriendo(f, veh1, "2026-11-01", 15000);
  const efId = await gastosMod.create._handler(f.ctx, {
    pin: PIN, vehiculoId: veh1, categoria: "efectivo", monto: 20000, fecha: "2026-11-02",
  });
  assert.equal((await f.db.get("gastos", efId)).aplicado, 15000);

  // El efectivo se descuenta solo: no se marca a mano (eliminar o corregir el monto sí, ver pagos-correcciones.test.mjs)
  const ya = /no se marca como pagado a mano/;
  await assert.rejects(() => gastosMod.update._handler(f.ctx, { pin: PIN, id: efId, pagado: true }), ya);
  // Cambios que no tocan lo aplicado sí se permiten
  await gastosMod.update._handler(f.ctx, { pin: PIN, id: efId, descripcion: "cliente Pérez", monto: 15000 });
  let ef = await f.db.get("gastos", efId);
  assert.equal(ef.pagado, true, "monto = aplicado: quedó usado por completo");
  await assert.rejects(() => gastosMod.update._handler(f.ctx, { pin: PIN, id: efId, pagado: false }), ya);
  await gastosMod.update._handler(f.ctx, { pin: PIN, id: efId, monto: 18000 });
  ef = await f.db.get("gastos", efId);
  assert.equal(ef.pagado, false);
  assert.equal(ef.aplicado, 15000);

  // El arriendo lo pagó el efectivo (fila en el historial): no se desmarca a mano
  await assert.rejects(
    () => arriendosMod.update._handler(f.ctx, { pin: PIN, id: a1, pagado: false }),
    /Se pagó con efectivo que recibió Viviana\. Para cambiarlo, elimina o corrige ese efectivo\./,
  );

  // Un cargo marcado a mano sí se desmarca, y al desmarcarlo se concilia
  const g = await gasto(f, veh2, "pasajes", 2000, "2026-11-03", { pagado: true });
  await gastosMod.update._handler(f.ctx, { pin: PIN, id: g, pagado: false });
  assert.equal((await f.db.get("gastos", g)).pagado, true, "lo cubren los 3.000 de efectivo sin usar");
  assert.equal((await f.db.get("gastos", efId)).aplicado, 17000);
  const g2 = await gasto(f, veh2, "pasajes", 9000, "2026-11-04", { pagado: true });
  await gastosMod.update._handler(f.ctx, { pin: PIN, id: g2, pagado: false });
  assert.equal((await f.db.get("gastos", g2)).pagado, false);

  // Efectivo sin usar se puede borrar
  const ef3 = await gastosMod.create._handler(f.ctx, {
    pin: PIN, vehiculoId: veh2, categoria: "efectivo", monto: 500, fecha: "2026-11-05",
  });
  assert.equal((await f.db.get("gastos", ef3)).aplicado, undefined);
  await gastosMod.remove._handler(f.ctx, { pin: PIN, id: ef3 });
  assert.equal(await f.db.get("gastos", ef3), null);
});

test("pagos.conciliarTodo migra los datos existentes; el efectivo descontado con el sistema anterior se ignora", async () => {
  const f = fixture();
  const { veh1, veh3 } = await base(f);
  const a1 = await arriendo(f, veh1, "2026-10-01", 10000);
  const a2 = await arriendo(f, veh1, "2026-10-02", 10000, { senderNombre: "Pedro" });
  await gasto(f, veh1, "efectivo", 50000, "2026-09-01", { pagado: true }); // ya descontado antes
  await gasto(f, veh3, "efectivo", 12000, "2026-10-03");
  await gasto(f, veh3, "efectivo", 4000, "2026-10-04", { senderNombre: "Pedro" });

  const res = await pagosMod.conciliarTodo._handler(f.ctx, {});
  assert.deepEqual(res, { personas: 2, cerrados: 1, cubierto: 10000 });
  assert.equal((await f.db.get("arriendos", a1)).pagado, true);
  assert.equal((await f.db.get("arriendos", a2)).pagado, false);
  assert.deepEqual(await pagosMod.conciliarTodo._handler(f.ctx, {}), { personas: 2, cerrados: 0, cubierto: 0 });

  const r = await pendientes(f);
  const byName = Object.fromEntries(r.porPersona.map((p) => [p.nombre, p]));
  assert.equal(byName.Viviana.saldo, -2000);
  assert.deepEqual(byName.Viviana.entregar.map((e) => [e.dueno, e.monto]), [["María", 2000]]);
  assert.equal(byName.Pedro.saldo, 6000);
  assert.equal(r.porPagar, 6000);
  assert.equal(r.creditoDescontado, 4000);
});

test("reportes.pendientes no devuelve nada cuando todo está pagado", async () => {
  const f = fixture();
  const { veh1 } = await base(f);
  await arriendo(f, veh1, "2026-11-01", 15000, { pagado: true });
  await gasto(f, veh1, "bencina", 8000, "2026-11-02", { pagado: true });
  await gasto(f, veh1, "efectivo", 5000, "2026-11-03", { pagado: true });
  await gasto(f, veh1, "efectivo", 3000, "2026-11-04", { pagado: true, aplicado: 3000 });
  for (const mes of [undefined, "2026-11"]) {
    const r = await pendientes(f, mes);
    assert.deepEqual(r, {
      porPagar: 0, bruto: 0, creditoDescontado: 0, dias: 0, comisionDias: 0, lavado: 0, gastos: 0,
      entregas: 0, totalEntregar: 0, porCategoria: [], porPersona: [], porVehiculo: [],
    });
  }
});

test("reportes.pendientes: desglose por categoría, comisión y lavado solo con lo abierto del mes", async () => {
  const f = fixture();
  const { veh1, veh3 } = await base(f);
  await f.db.insert("arriendos", {
    vehiculoId: veh1, inicio: "2026-11-02", termino: "2026-11-04", dias: 3,
    comisionDias: 15000, lavado: 10000, mes: "2026-11", pagado: false,
  });
  await arriendo(f, veh3, "2026-11-05", 10000, { pagado: true });
  await gasto(f, veh1, "lavado", 10000, "2026-11-04");
  await gasto(f, veh1, "comision", 5000, "2026-11-04");
  await gasto(f, veh3, "bencina", 12000, "2026-11-06");
  await gasto(f, veh3, "bencina", 99000, "2026-10-06");
  const r = await pendientes(f, "2026-11");
  assert.equal(r.bruto, 25000 + 10000 + 5000 + 12000);
  assert.equal(r.porPagar, r.bruto);
  assert.equal(r.comisionDias, 20000);
  assert.equal(r.lavado, 20000);
  assert.equal(r.gastos, 12000);
  assert.equal(r.dias, 3);
  assert.equal(r.entregas, 1);
  assert.deepEqual(r.porCategoria, [
    { categoria: "bencina", total: 12000 },
    { categoria: "lavado", total: 10000 },
    { categoria: "comision", total: 5000 },
  ]);
  assert.deepEqual(r.porVehiculo.map((v) => [v.patente, v.pendiente, v.dias]), [["ABCD11", 40000, 3], ["IJKL33", 12000, 0]]);
  // El saldo de la persona no depende del mes
  assert.equal(r.porPersona[0].saldo, 52000 + 99000);
});
