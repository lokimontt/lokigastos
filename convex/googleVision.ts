import { extractReceipt } from "./receiptOcr";

export type ReceiptFields = { amount?: number; day?: string };

// Base64 chunks must end on a three-byte boundary so only the last has padding.
function encodeImage(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const chunkSize = 3 * 8192;
  for (let start = 0; start < bytes.length; start += chunkSize) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(start, start + chunkSize))));
  }
  return chunks.join("");
}

/** Undefined means disabled; an empty result leaves the receipt available for manual entry. */
export async function readReceipt(blob: Blob): Promise<ReceiptFields | undefined> {
  const apiKey = process.env.GOOGLE_VISION_API_KEY;
  if (!apiKey) return undefined;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const content = encodeImage(new Uint8Array(await blob.arrayBuffer()));
    const response = await fetch("https://vision.googleapis.com/v1/images:annotate", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": apiKey },
      body: JSON.stringify({ requests: [{
        image: { content },
        features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
        imageContext: { languageHints: ["es"] },
      }] }),
      signal: controller.signal,
    });
    if (!response.ok) {
      console.warn("Google Vision: HTTP", response.status);
      return {};
    }
    const data = await response.json();
    const annotation = data?.responses?.[0];
    const text = annotation?.fullTextAnnotation?.text;
    return !annotation?.error && typeof text === "string" ? extractReceipt(text) : {};
  } catch {
    console.warn("Google Vision: lectura no disponible");
    return {};
  } finally {
    clearTimeout(timer);
  }
}
