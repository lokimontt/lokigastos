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

const vencimientosMod = await loadConvexModule("convex/vencimientos.ts");
const mantencionesMod = await loadConvexModule("convex/mantenciones.ts");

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
  const storageFiles = new Set();
  const deletedPhotos = [];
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
    };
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
        if (name === "_storage" && storageFiles.has(id)) {
          return { _id: id, _creationTime: now };
        }
        return null;
      },
    },
    query(name) {
      const allRows = () => [...table(name).values()];
      return {
        async collect() {
          return allRows();
        },
        withIndex(_indexName, range) {
          const predicates = [];
          if (range) {
            const builder = {
              eq(field, value) {
                predicates.push([field, value]);
                return builder;
              },
            };
            range(builder);
          }
          const matches = allRows().filter((row) =>
            predicates.every(([field, value]) => row[field] === value),
          );
          return makeQueryResult(matches);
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
      async generateUploadUrl() {
        return "https://upload.test/signed";
      },
    },
  };

  function putPhoto(id) {
    storageFiles.add(id);
    return id;
  }

  async function seedVehicle(patente = "VLWJ29", duenoNombre = "Carlos") {
    const duenoId = await db.insert("duenos", {
      nombre: duenoNombre,
      activo: true,
    });
    const vehiculoId = await db.insert("vehiculos", {
      patente,
      marca: "Suzuki",
      modelo: "Swift",
      duenoId,
      activo: true,
    });
    return { duenoId, vehiculoId };
  }

  return { ctx, db, table, storageFiles, deletedPhotos, putPhoto, seedVehicle };
}

test("clasificarVencimiento clasifica vencido, hoy, por_vencer, vigente y cumplido", () => {
  const { clasificarVencimiento } = vencimientosMod;
  const hoy = "2026-11-30";

  assert.deepEqual(clasificarVencimiento("2026-11-25", hoy, 30, false), {
    diasRestantes: -5,
    estado: "vencido",
  });
  assert.deepEqual(clasificarVencimiento("2026-11-30", hoy, 30, false), {
    diasRestantes: 0,
    estado: "por_vencer",
  });
  assert.deepEqual(clasificarVencimiento("2026-12-15", hoy, 15, false), {
    diasRestantes: 15,
    estado: "por_vencer",
  });
  assert.deepEqual(clasificarVencimiento("2026-12-31", hoy, 30, false), {
    diasRestantes: 31,
    estado: "vigente",
  });
  assert.deepEqual(clasificarVencimiento("2026-11-20", hoy, 30, true), {
    diasRestantes: -10,
    estado: "cumplido",
  });
});

test("vencimientos.create y vencimientos.renovar validan datos, marcan completado y crean nuevo activo", async () => {
  const f = fixture();
  const { vehiculoId } = await f.seedVehicle("ABCD12");

  await assert.rejects(
    () =>
      vencimientosMod.create._handler(f.ctx, {
        pin: "0000",
        vehiculoId,
        tipo: "soap",
        fechaVencimiento: "2027-03-31",
      }),
    /PIN incorrecto/,
  );

  await assert.rejects(
    () =>
      vencimientosMod.create._handler(f.ctx, {
        pin: PIN,
        vehiculoId,
        tipo: "otro",
        fechaVencimiento: "2027-03-31",
      }),
    /Indica un título/,
  );

  const prevId = await vencimientosMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId,
    tipo: "revision_tecnica",
    fechaVencimiento: "2026-11-20",
    notas: "  Planta Maipú  ",
  });

  const creado = await f.db.get("vencimientos", prevId);
  assert.equal(creado.avisarDiasAntes, 30);
  assert.equal(creado.completado, false);
  assert.equal(creado.notas, "Planta Maipú");

  const nuevoId = await vencimientosMod.renovar._handler(f.ctx, {
    pin: PIN,
    id: prevId,
    nuevaFechaVencimiento: "2027-11-20",
  });

  assert.notEqual(nuevoId, prevId);
  const anterior = await f.db.get("vencimientos", prevId);
  const renovado = await f.db.get("vencimientos", nuevoId);
  assert.equal(anterior.completado, true);
  assert.equal(renovado.completado, false);
  assert.equal(renovado.vehiculoId, vehiculoId);
  assert.equal(renovado.tipo, "revision_tecnica");
  assert.equal(renovado.avisarDiasAntes, 30);
  assert.equal(renovado.fechaVencimiento, "2027-11-20");
  assert.equal(renovado.notas, "Planta Maipú");

  const listado = await vencimientosMod.list._handler(f.ctx, {
    pin: PIN,
    hoy: "2026-11-30",
  });
  assert.equal(listado.length, 2);
  assert.equal(listado[0]._id, nuevoId);
  assert.equal(listado[0].estado, "vigente");
  assert.equal(listado[1]._id, prevId);
  assert.equal(listado[1].estado, "cumplido");
});

test("vencimientos.alertasResumen cuenta vencidos y por_vencer, ordena urgentes y limita a 5", async () => {
  const f = fixture();
  const v1 = (await f.seedVehicle("AAAA11")).vehiculoId;
  const v2 = (await f.seedVehicle("BBBB22")).vehiculoId;
  const hoy = "2026-11-30";

  // 2 vencidos
  await vencimientosMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId: v1,
    tipo: "permiso_circulacion",
    fechaVencimiento: "2026-11-10",
  });
  await vencimientosMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId: v2,
    tipo: "soap",
    fechaVencimiento: "2026-11-28",
  });

  // 4 por vencer (para verificar el tope de 5 en urgentes)
  for (const [fecha, tipo] of [
    ["2026-11-30", "revision_tecnica"],
    ["2026-12-05", "seguro"],
    ["2026-12-10", "mantencion"],
    ["2026-12-20", "soap"],
  ]) {
    await vencimientosMod.create._handler(f.ctx, {
      pin: PIN,
      vehiculoId: v1,
      tipo,
      fechaVencimiento: fecha,
    });
  }

  // 1 vigente (no cuenta en alertas)
  await vencimientosMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId: v2,
    tipo: "seguro",
    fechaVencimiento: "2027-06-01",
  });

  // 1 cumplido vencido (no cuenta en alertas)
  const cumplidoId = await vencimientosMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId: v2,
    tipo: "permiso_circulacion",
    fechaVencimiento: "2026-10-01",
  });
  await vencimientosMod.update._handler(f.ctx, {
    pin: PIN,
    id: cumplidoId,
    completado: true,
  });

  const resumen = await vencimientosMod.alertasResumen._handler(f.ctx, {
    pin: PIN,
    hoy,
  });

  assert.equal(resumen.vencidos, 2);
  assert.equal(resumen.porVencer, 4);
  assert.equal(resumen.totalAlertas, 6);
  assert.equal(resumen.urgentes.length, 5);
  assert.deepEqual(
    resumen.urgentes.map((u) => [u.fechaVencimiento, u.estado, u.patente]),
    [
      ["2026-11-10", "vencido", "AAAA11"],
      ["2026-11-28", "vencido", "BBBB22"],
      ["2026-11-30", "por_vencer", "AAAA11"],
      ["2026-12-05", "por_vencer", "AAAA11"],
      ["2026-12-10", "por_vencer", "AAAA11"],
    ],
  );
  assert.equal(resumen.urgentes[0].diasRestantes, -20);
  assert.equal(resumen.urgentes[2].diasRestantes, 0);
});

test("mantenciones.create, update y remove validan campos y limpian fotos en storage", async () => {
  const f = fixture();
  const { vehiculoId } = await f.seedVehicle("ZZYY99");
  const foto1 = f.putPhoto("storage_1");
  const foto2 = f.putPhoto("storage_2");
  const fotoLibre = f.putPhoto("storage_3");

  await assert.rejects(
    () =>
      mantencionesMod.create._handler(f.ctx, {
        pin: PIN,
        vehiculoId,
        fecha: "2026-11-29",
        tipo: "cambio_aceite",
        descripcion: "   ",
      }),
    /descripción es obligatoria/,
  );

  await assert.rejects(
    () =>
      mantencionesMod.create._handler(f.ctx, {
        pin: PIN,
        vehiculoId,
        fecha: "2026-11-29",
        tipo: "cambio_aceite",
        descripcion: "Aceite 5W30",
        costo: -100,
      }),
    /entero mayor o igual a 0/,
  );

  const id = await mantencionesMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId,
    fecha: "2026-11-29",
    tipo: "cambio_aceite",
    descripcion: "  Cambio de aceite 5W30 + filtro  ",
    kilometraje: 45000,
    costo: 65000,
    taller: "  Lubricentro Sur ",
    proximoKm: 55000,
    proximaFecha: "2027-05-29",
    fotoId: foto1,
    notas: "  Sin observaciones ",
  });

  // descartarFoto rechaza foto referenciada y borra foto libre
  await assert.rejects(
    () =>
      mantencionesMod.descartarFoto._handler(f.ctx, {
        pin: PIN,
        fotoId: foto1,
      }),
    /asociada a una mantención/,
  );
  await mantencionesMod.descartarFoto._handler(f.ctx, {
    pin: PIN,
    fotoId: fotoLibre,
  });
  assert.deepEqual(f.deletedPhotos, [fotoLibre]);

  // list enriquece con vehiculo, dueno y fotoUrl
  const listado = await mantencionesMod.list._handler(f.ctx, {
    pin: PIN,
    vehiculoId,
    tipo: "cambio_aceite",
  });
  assert.equal(listado.length, 1);
  assert.equal(listado[0].descripcion, "Cambio de aceite 5W30 + filtro");
  assert.equal(listado[0].vehiculo.patente, "ZZYY99");
  assert.equal(listado[0].dueno.nombre, "Carlos");
  assert.equal(listado[0].fotoUrl, "https://storage.test/storage_1");

  // update reemplaza foto1 por foto2 -> borra foto1 del storage
  await mantencionesMod.update._handler(f.ctx, {
    pin: PIN,
    id,
    fotoId: foto2,
    taller: null,
  });
  assert.deepEqual(f.deletedPhotos, [fotoLibre, foto1]);
  const actualizada = await f.db.get("mantenciones", id);
  assert.equal(actualizada.fotoId, foto2);
  assert.equal(actualizada.taller, undefined);

  // remove borra foto2 y elimina la fila
  await mantencionesMod.remove._handler(f.ctx, { pin: PIN, id });
  assert.deepEqual(f.deletedPhotos, [fotoLibre, foto1, foto2]);
  assert.equal(await f.db.get("mantenciones", id), null);
});

test("vencimientos: foto del documento en create/list/update/remove, renovar no la copia y no se borra una foto compartida", async () => {
  const f = fixture();
  const { vehiculoId } = await f.seedVehicle("PERM01");
  const foto1 = f.putPhoto("storage_v1");
  const foto2 = f.putPhoto("storage_v2");
  const foto3 = f.putPhoto("storage_v3");
  const fotoLibre = f.putPhoto("storage_v4");

  await assert.rejects(
    () =>
      vencimientosMod.create._handler(f.ctx, {
        pin: PIN,
        vehiculoId,
        tipo: "soap",
        fechaVencimiento: "2027-03-31",
        fotoId: "storage_inexistente",
      }),
    /La foto no existe/,
  );

  assert.equal(
    await vencimientosMod.generateUploadUrl._handler(f.ctx, { pin: PIN }),
    "https://upload.test/signed",
  );

  // create con foto -> list devuelve fotoUrl; sin foto -> null
  const id = await vencimientosMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId,
    tipo: "permiso_circulacion",
    fechaVencimiento: "2027-03-31",
    fotoId: foto1,
  });
  const sinFotoId = await vencimientosMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId,
    tipo: "soap",
    fechaVencimiento: "2027-03-31",
  });
  let listado = await vencimientosMod.list._handler(f.ctx, { pin: PIN, hoy: "2026-11-30" });
  assert.equal(listado.find((v) => v._id === id).fotoUrl, "https://storage.test/storage_v1");
  assert.equal(listado.find((v) => v._id === sinFotoId).fotoUrl, null);

  // descartarFoto rechaza la foto en uso y borra una libre
  await assert.rejects(
    () => vencimientosMod.descartarFoto._handler(f.ctx, { pin: PIN, fotoId: foto1 }),
    /asociada a un vencimiento/,
  );
  await vencimientosMod.descartarFoto._handler(f.ctx, { pin: PIN, fotoId: fotoLibre });
  assert.deepEqual(f.deletedPhotos, [fotoLibre]);

  // update sin fotoId no toca la foto
  await vencimientosMod.update._handler(f.ctx, { pin: PIN, id, notas: "Pagado online" });
  assert.equal((await f.db.get("vencimientos", id)).fotoId, foto1);
  assert.deepEqual(f.deletedPhotos, [fotoLibre]);

  // update reemplaza foto1 por foto2 -> borra foto1
  await vencimientosMod.update._handler(f.ctx, { pin: PIN, id, fotoId: foto2 });
  assert.equal((await f.db.get("vencimientos", id)).fotoId, foto2);
  assert.deepEqual(f.deletedPhotos, [fotoLibre, foto1]);

  // update con null quita la foto -> borra foto2
  await vencimientosMod.update._handler(f.ctx, { pin: PIN, id, fotoId: null });
  assert.equal((await f.db.get("vencimientos", id)).fotoId, undefined);
  assert.deepEqual(f.deletedPhotos, [fotoLibre, foto1, foto2]);

  // renovar: el nuevo periodo parte sin foto y el anterior conserva la suya
  await vencimientosMod.update._handler(f.ctx, { pin: PIN, id, fotoId: foto3 });
  const nuevoId = await vencimientosMod.renovar._handler(f.ctx, {
    pin: PIN,
    id,
    nuevaFechaVencimiento: "2028-03-31",
  });
  const anterior = await f.db.get("vencimientos", id);
  assert.equal(anterior.completado, true);
  assert.equal(anterior.fotoId, foto3);
  assert.equal((await f.db.get("vencimientos", nuevoId)).fotoId, undefined);
  listado = await vencimientosMod.list._handler(f.ctx, { pin: PIN, hoy: "2026-11-30" });
  assert.equal(listado.find((v) => v._id === nuevoId).fotoUrl, null);
  assert.equal(listado.find((v) => v._id === id).fotoUrl, "https://storage.test/storage_v3");

  // remove borra la foto
  await vencimientosMod.remove._handler(f.ctx, { pin: PIN, id });
  assert.equal(await f.db.get("vencimientos", id), null);
  assert.deepEqual(f.deletedPhotos, [fotoLibre, foto1, foto2, foto3]);

  // Foto compartida con una mantención: ni remove/update del vencimiento ni de la mantención la borran mientras otro la use
  const compartida = f.putPhoto("storage_compartida");
  const mantId = await f.db.insert("mantenciones", {
    vehiculoId,
    fecha: "2026-11-29",
    tipo: "otro",
    descripcion: "Revisión técnica",
    fotoId: compartida,
  });
  const vencComp = await vencimientosMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId,
    tipo: "revision_tecnica",
    fechaVencimiento: "2027-11-29",
    fotoId: compartida,
  });
  const vencComp2 = await vencimientosMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId,
    tipo: "seguro",
    fechaVencimiento: "2027-11-29",
    fotoId: compartida,
  });
  await vencimientosMod.update._handler(f.ctx, { pin: PIN, id: vencComp, fotoId: null });
  await vencimientosMod.remove._handler(f.ctx, { pin: PIN, id: vencComp2 });
  assert.equal(f.storageFiles.has(compartida), true);

  // La mantención ya no es la única dueña: al borrarla tampoco se borra si un vencimiento la usa
  const vencComp3 = await vencimientosMod.create._handler(f.ctx, {
    pin: PIN,
    vehiculoId,
    tipo: "seguro",
    fechaVencimiento: "2027-12-29",
    fotoId: compartida,
  });
  await mantencionesMod.remove._handler(f.ctx, { pin: PIN, id: mantId });
  assert.equal(f.storageFiles.has(compartida), true);
  // Último registro que la usa -> ahora sí se borra
  await vencimientosMod.remove._handler(f.ctx, { pin: PIN, id: vencComp3 });
  assert.equal(f.storageFiles.has(compartida), false);
  assert.deepEqual(f.deletedPhotos, [fotoLibre, foto1, foto2, foto3, compartida]);
});
