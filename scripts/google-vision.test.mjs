import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["convex/googleVision.ts"], bundle: true, platform: "node", format: "esm", write: false });
const { readReceipt } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

test("solo envía una foto con el servicio habilitado y mantiene la carga manual al agotar la cuota", async (t) => {
  const previous = process.env.GOOGLE_VISION_API_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.GOOGLE_VISION_API_KEY;
    else process.env.GOOGLE_VISION_API_KEY = previous;
  });
  const bytes = Buffer.alloc(38002, 255);
  const blob = new Blob([bytes], { type: "image/jpeg" });
  let status = 200;
  const fetchSpy = t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, "https://vision.googleapis.com/v1/images:annotate");
    assert.equal(request.headers["X-Goog-Api-Key"], "test-only");
    const [payload] = JSON.parse(request.body).requests;
    assert.equal(payload.image.content, bytes.toString("base64"));
    assert.equal(payload.features[0].type, "DOCUMENT_TEXT_DETECTION");
    return Response.json({responses:[{ fullTextAnnotation: { text: "TOTAL $15.000" } }]}, {status});
  });
  delete process.env.GOOGLE_VISION_API_KEY;
  assert.equal(await readReceipt(blob), undefined);
  assert.equal(fetchSpy.mock.callCount(), 0);
  process.env.GOOGLE_VISION_API_KEY = "test-only";
  assert.deepEqual(await readReceipt(blob), { amount: 15000 });
  status = 429;
  assert.deepEqual(await readReceipt(blob), {});
});
