// OCR suggestions for a draft. Ignore unlabeled amounts, tax breakdowns and tendered cash.
const foreignCurrency = /\b(?:usd|eur|ars|brl|pen|mxn|cop|uy[u]|uf|gbp|dolares?|dolar|euros?|soles|reales|pesos argentinos|pesos mexicanos|pesos colombianos)\b|us\s*\$|u\$s|r\s*\$|s\s*\/|[€£¥]/i;
const totalLabel = /^(?:(?:monto|importe|valor)\s+total|total)(?:\s+(?:final|general|a\s+pagar|venta|boleta))?\b\s*[:=]?\s*/;
const pesos = /^(?:(?:clp|\$)\s*)*(\d{1,3}(?:\.\d{3})+|\d{1,3}(?: \d{3})+|\d+)(?:,00)?(?:\s*(?:clp|pesos(?: chilenos)?))?$/;

function parseDay(token: string): string | undefined {
  const fields = token.split(/[-/.]/);
  const iso = fields[0]!.length === 4 ? fields : fields.reverse();
  const [year, month, day] = iso;
  if (!year || !month || !day) return;
  const date = year + "-" + month.padStart(2, "0") + "-" + day.padStart(2, "0");
  const time = Date.parse(date + "T00:00:00Z");
  if (Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === date) return date;
}

export function extractReceipt(text: string): { amount?: number; day?: string } {
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (foreignCurrency.test(normalized)) return {};
  const lines = normalized.split(/\r?\n/).map(line => line.trim().replace(/\s+/g, " ")).filter(Boolean);
  const amounts = new Set<number>();
  let unclearTotal = false;
  for (const [i, line] of lines.entries()) {
    const label = line.match(totalLabel);
    if (!label) continue;
    const remainder = line.slice(label[0].length);
    // "total neto", "total IVA", "total exento" are breakdowns.
    if (/^[a-z]/.test(remainder) && !/^clp\b/.test(remainder)) continue;
    const value = remainder || lines[i + 1] || "";
    const match = value.match(pesos);
    const amount = match ? Number(match[1]!.replace(/[. ]/g, "")) : NaN;
    if (Number.isSafeInteger(amount) && amount > 0) amounts.add(amount);
    else unclearTotal = true;
  }

  const days = new Set<string>();
  let badDate = false;
  for (const match of normalized.matchAll(/\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})\b/g)) {
    const value = parseDay(match[0]);
    if (value) days.add(value);
    else badDate = true;
  }
  const result: { amount?: number; day?: string } = {};
  if (!unclearTotal && amounts.size === 1) result.amount = [...amounts][0]!;
  if (!badDate && days.size === 1) result.day = [...days][0]!;
  return result;
}
