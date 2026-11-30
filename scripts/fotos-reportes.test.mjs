import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadConvexModule(entryPoint) {
  const bundle = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
  });
  return await import(
    "data:text/javascript;base64," +
      Buffer.from(bundle.outputFiles[0].contents).toString("base64")
  );
}

const httpMod = await loadConvexModule("convex/http.ts");
const retentionMod = await loadConvexModule("convex/fotosRetention.ts");
const reportesMod = await loadConvexModule("convex/reportes.ts");
const pagosMod = await loadConvexModule("convex/pagos.ts");

const PIN = "4321";
process.env.APP_PIN = PIN;

function stripUndefined(obj) {
  const out = {};
  for (const [k, val] of Object.entries(obj)) {
    if (val !== undefined) out[k] = val;
  }
  return out;
}

function fixture() {
  const tables = new Map();
  const storageFiles = new Map(); // id -> { _id, _creationTime }
  const deletedPhotos = [];
  const scheduled = [];
  let sequence = 0;
  let now = 1_700_000_000_000;

  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  };

  function makeQueryResult(rows) {
    return {
      order(dir) {
        const ordered = dir === "desc" ? [...rows].reverse() : [...rows];
        return makeQueryResult(ordered);
      },
      async take(n) {
        return rows.slice(0, n);
      },
      async first() {
        return rows[0] ?? null;
      },
      async collect() {
        return [...rows];
      },
      async *[Symbol.asyncIterator]() {
        for (const row of [...rows]) {
          yield row;
        }
      },
    };
  }

  function applyRange(allRows, range) {
    const predicates = [];
    if (range) {
      const builder = {
        eq(field, value) {
          predicates.push((row) => row[field] === value);
          return builder;
        },
        lt(field, value) {
          predicates.push((row) => row[field] < value);
          return builder;
        },
        lte(field, value) {
          predicates.push((row) => row[field] <= value);
          return builder;
        },
        gt(field, value) {
          predicates.push((row) => row[field] > value);
          return builder;
        },
        gte(field, value) {
          predicates.push((row) => row[field] >= value);
          return builder;
        },
      };
      range(builder);
    }
    return allRows.filter((row) => predicates.every((fn) => fn(row)));
  }

  const db = {
    async insert(name, row) {
      const id = `${name}_${++sequence}`;
      const doc = {
        ...stripUndefined(row),
        _id: id,
        _creationTime: ++now,
      };
      table(name).set(id, doc);
      return id;
    },
    async get(name, id) {
      return table(name).get(id) ?? null;
    },
    async patch(name, id, fields) {
      const prev = table(name).get(id);
      if (!prev) throw new Error(`Missing document ${name}/${id}`);
      const next = { ...prev };
      for (const [k, val] of Object.entries(fields)) {
        if (val === undefined) {
          delete next[k];
        } else {
          next[k] = val;
        }
      }
      table(name).set(id, next);
    },
    async delete(name, id) {
      table(name).delete(id);
    },
    system: {
      async get(name, id) {
        if (name === "_storage") {
          return storageFiles.get(id) ?? null;
        }
        return null;
      },
      query(name) {
        assert.equal(name, "_storage");
        const allRows = () =>
          [...storageFiles.values()].sort(
            (a, b) => a._creationTime - b._creationTime,
          );
        return {
          ...makeQueryResult(allRows()),
          withIndex(_indexName, range) {
            return makeQueryResult(applyRange(allRows(), range));
          },
        };
      },
    },
    query(name) {
      const allRows = () => [...table(name).values()];
      return {
        ...makeQueryResult(allRows()),
        withIndex(_indexName, range) {
          return makeQueryResult(applyRange(allRows(), range));
        },
      };
    },
  };

  const ctx = {
    db,
    storage: {
      async getUrl(id) {
        return storageFiles.has(id) ? `https://storage.test/${id}` : null;
      },
      async delete(id) {
        storageFiles.delete(id);
        deletedPhotos.push(id);
      },
    },
    scheduler: {
      async runAfter(delayMs, fnRef, args) {
        scheduled.push({ delayMs, fnRef, args });
        return `sched_${scheduled.length}`;
      },
    },
  };

  function putPhoto(id, creationTime) {
    storageFiles.set(id, { _id: id, _creationTime: creationTime });
    return id;
  }

  return { ctx, db, table, storageFiles, deletedPhotos, scheduled, putPhoto };
}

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

test("reportes: el efectivo recibido resta del total y del pendiente (persona, vehículo y dueño)", async () => {
  const f = fixture();
  const dueno = await f.db.insert("duenos", { nombre: "Carlos", activo: true });
  const veh = await f.db.insert("vehiculos", { patente: "ABCD11", duenoId: dueno, activo: true });
  await f.db.insert("arriendos", {
    vehiculoId: veh, inicio: "2026-11-02", termino: "2026-11-04", dias: 3,
    comisionDias: 15000, lavado: 10000, mes: "2026-11", pagado: false,
  });
  await f.db.insert("gastos", { vehiculoId: veh, categoria: "bencina", monto: 8000, fecha: "2026-11-03", mes: "2026-11", pagado: false });
  // Efectivo que el cliente le pagó a Viviana: se descuenta
  await f.db.insert("gastos", { vehiculoId: veh, categoria: "efectivo", monto: 20000, fecha: "2026-11-04", mes: "2026-11", pagado: false });
  // Efectivo ya descontado en una liquidación anterior: resta del total, no del pendiente
  await f.db.insert("gastos", { vehiculoId: veh, categoria: "efectivo", monto: 5000, fecha: "2026-11-05", mes: "2026-11", pagado: true });

  const r = await reportesMod.resumen._handler(f.ctx, { pin: PIN, mes: "2026-11" });
  assert.equal(r.totalGastos, 8000);
  assert.equal(r.totalEfectivo, 25000);
  assert.equal(r.totalPagarViviana, 25000 + 8000 - 25000);
  assert.equal(r.totalPendiente, 25000 + 8000 - 20000);
  assert.equal(r.porPersona[0].efectivo, 25000);
  assert.equal(r.porPersona[0].pendiente, 13000);
  assert.equal(r.porVehiculo[0].efectivo, 25000);
  assert.equal(r.porVehiculo[0].pendiente, 13000);
  assert.equal(r.porVehiculo[0].total, 8000);

  const [d] = await reportesMod.porDueno._handler(f.ctx, { pin: PIN, mes: "2026-11" });
  assert.equal(d.efectivo, 25000);
  assert.equal(d.pendiente, 13000);
  assert.equal(d.total, 8000);

  // Si el efectivo supera lo adeudado, el pendiente queda negativo (tiene plata de más)
  await f.db.insert("gastos", { vehiculoId: veh, categoria: "efectivo", monto: 50000, fecha: "2026-11-06", mes: "2026-11", pagado: false });
  const r2 = await reportesMod.resumen._handler(f.ctx, { pin: PIN, mes: "2026-11" });
  assert.equal(r2.totalPendiente, -37000);
});

test("pagos.pagarPendiente deja al día solo el vehículo y el mes elegidos (efectivo queda descontado)", async () => {
  const f = fixture();
  const dueno = await f.db.insert("duenos", { nombre: "Carlos", activo: true });
  const veh1 = await f.db.insert("vehiculos", { patente: "ABCD11", duenoId: dueno, activo: true });
  const veh2 = await f.db.insert("vehiculos", { patente: "EFGH22", duenoId: dueno, activo: true });
  await f.db.insert("arriendos", { vehiculoId: veh1, inicio: "2026-11-02", termino: "2026-11-03", dias: 2, comisionDias: 10000, lavado: 10000, mes: "2026-11", pagado: false });
  await f.db.insert("gastos", { vehiculoId: veh1, categoria: "bencina", monto: 8000, fecha: "2026-11-03", mes: "2026-11", pagado: false });
  await f.db.insert("gastos", { vehiculoId: veh1, categoria: "efectivo", monto: 5000, fecha: "2026-11-03", mes: "2026-11", pagado: false });
  await f.db.insert("gastos", { vehiculoId: veh1, categoria: "bencina", monto: 7000, fecha: "2026-10-03", mes: "2026-10", pagado: false });
  await f.db.insert("gastos", { vehiculoId: veh2, categoria: "pasajes", monto: 3000, fecha: "2026-11-04", mes: "2026-11", pagado: false });

  const res = await pagosMod.pagarPendiente._handler(f.ctx, { pin: PIN, vehiculoIds: [veh1], mes: "2026-11" });
  assert.deepEqual(res, { arriendos: 1, gastos: 2, monto: 20000 + 8000 - 5000 });

  const nov = await reportesMod.resumen._handler(f.ctx, { pin: PIN, mes: "2026-11" });
  const byPat = Object.fromEntries(nov.porVehiculo.map((v) => [v.patente, v]));
  assert.equal(byPat.ABCD11.pendiente, 0);
  assert.equal(byPat.EFGH22.pendiente, 3000);
  const oct = await reportesMod.resumen._handler(f.ctx, { pin: PIN, mes: "2026-10" });
  assert.equal(oct.totalPendiente, 7000);

  await assert.rejects(() => pagosMod.pagarPendiente._handler(f.ctx, { pin: "0000", vehiculoIds: [veh2] }));
  await assert.rejects(() => pagosMod.pagarPendiente._handler(f.ctx, { pin: PIN, vehiculoIds: [] }), /al menos un vehículo/);
});
