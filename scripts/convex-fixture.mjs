import assert from "node:assert/strict";
import { build } from "esbuild";

/*
 * Utilidades compartidas por los tests de funciones Convex: empaqueta un módulo
 * de convex/ con esbuild y arma un ctx en memoria (db con índices simplificados,
 * storage y scheduler) para llamar a `fn._handler(ctx, args)`.
 */

export async function loadConvexModule(entryPoint) {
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

export function stripUndefined(obj) {
  const out = {};
  for (const [k, val] of Object.entries(obj)) {
    if (val !== undefined) out[k] = val;
  }
  return out;
}

export function fixture() {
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
      async unique() {
        assert.ok(rows.length <= 1, "unique() con más de un resultado");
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
