// Parse only unambiguous fields. The driver confirms the resulting draft.
const categoryPatterns = {
  pasajes: /\b(pasajes?|micro|metro|bus)\b/,
  estacionamiento: /\b(estacionamientos?|parking|parquimetro)\b/,
  bencina: /\b(bencina|gasolina|combustible|diesel|petroleo)\b/,
  uber: /\b(uber|cabify|didi)\b/,
  alimentacion: /\b(alimentacion|almuerzo|comida|colacion|desayuno|once)\b/,
  lavado: /\b(lavados?|lavar)\b/,
  comision: /\b(comision(?:es)?|arriendos?|entregas?)\b/,
  cambio_aceite: /\bcambio (?:de )?aceite\b/,
  aceite: /\baceite\b/,
  mantencion: /\b(mantencion|mantenimiento|taller)\b/,
  otros: /\botros?\b/,
  // Efectivo recibido de un cliente o abono: se descuenta del saldo.
  efectivo: /\b(efectivo|abonos?)\b/,
};

export type Categoria = keyof typeof categoryPatterns;
type Vehicle<ID extends string> = { _id: ID; patente: string; modelo?: string; marca?: string };
type Result<ID extends string> = {
  amount?: number;
  days?: number;
  category?: Categoria;
  vehicleId?: ID;
  vehicleCandidates: ID[];
  date?: string;
  problem?: string;
};

function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function words(value: string): string {
  return " " + normalize(value).replace(/[^a-z0-9]+/g, " ").trim() + " ";
}

const vehicleAliases = [
  { name: "mg papi", plate: "RTTD15" },
  { name: "mg azul", plate: "TTGV44" },
  { name: "mg zs azul", plate: "TTGV44" },
  { name: "mg blanco caco", plate: "TCBC80" },
  { name: "jolion gris", plate: "VRJD89" },
  { name: "jolion blanco", plate: "VLWJ29" },
];

// Covers both older AA1234 and newer BBBB12 Chilean car plates.
const platePattern = /\b(?:[a-z]{2}[ .-]?[a-z]{2}[ .-]?\d{2}|[a-z]{2}[-.]?\d{2}[ .-]?\d{2})\b/g;
const compact = (p: string) => normalize(p).replace(/[^a-z0-9]/g, "");

export function parseExpense<ID extends string>(text: string, vehicles: readonly Vehicle<ID>[], day: string): Result<ID> {
  const result: Result<ID> = { vehicleCandidates: [] };
  let rest = normalize(text);
  const fail = (problem: string): Result<ID> => ({ vehicleCandidates: [], problem });

  const dates = rest.match(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{4})?|hoy|ayer)\b/g) ?? [];
  if (dates.length > 1) return fail("Envía un gasto con una sola fecha por mensaje.");
  if (dates.length) {
    const token = dates[0]!;
    let date = token;
    if (token === "ayer" || token === "hoy") {
      const today = Date.parse(day + "T00:00:00Z");
      if (!Number.isFinite(today)) return fail("Indica la fecha como DD/MM/AAAA.");
      date = new Date(today - (token === "ayer" ? 86400000 : 0)).toISOString().slice(0, 10);
    } else if (!/^\d{4}-/.test(token)) {
      const [d, m, y = day.slice(0, 4)] = token.split(/[/-]/);
      date = [y, m!.padStart(2, "0"), d!.padStart(2, "0")].join("-");
    }
    const value = new Date(date + "T00:00:00Z");
    if (!Number.isFinite(+value) || value.toISOString().slice(0, 10) !== date) return fail("Fecha inválida. Usa DD/MM/AAAA.");
    result.date = date;
    rest = rest.replace(token, " ");
  }

  const plates = rest.match(platePattern) ?? [];
  const description = words(rest);
  const distinct = new Set(plates.map(compact));
  for (const alias of vehicleAliases) {
    if (description.includes(words(alias.name))) distinct.add(compact(alias.plate));
  }
  let matches: readonly Vehicle<ID>[] = [];
  if (distinct.size) {
    if (distinct.size > 1) return fail("Indica una sola patente para este gasto.");
    matches = vehicles.filter(v => distinct.has(compact(v.patente)));
    if (!matches.length) return fail("Esa patente no está entre los vehículos activos. Revisa la patente.");
    rest = rest.replace(platePattern, " ");
  } else {
    matches = vehicles.filter(v => v.modelo && description.includes(words(v.modelo)));
    if (!matches.length) matches = vehicles.filter(v => v.marca && description.includes(words(v.marca)));
    // A numeric model name must not become the price.
    for (const v of matches) {
      if (v.modelo && normalize(v.modelo)) rest = rest.replace(normalize(v.modelo), " ");
    }
  }
  result.vehicleCandidates = matches.map(v => v._id);
  if (matches.length === 1) result.vehicleId = matches[0]!._id;

  const categories = (Object.keys(categoryPatterns) as Categoria[]).filter(c =>
    categoryPatterns[c].test(rest)
    && !(c === "aceite" && categoryPatterns.cambio_aceite.test(rest))
    && !(c === "lavado" && categoryPatterns.comision.test(rest))
  );
  // «bencina pagada en efectivo» es bencina: efectivo solo cuenta si va solo.
  if (categories.length > 1 && categories.includes("efectivo")) {
    categories.splice(categories.indexOf("efectivo"), 1);
  }
  if (categories.length > 1) return fail("Veo varias categorías. Envíame un gasto a la vez para asignar bien los montos.");
  if (categories.length) result.category = categories[0];

  const dayMatches = [...rest.matchAll(/\b(\d+)\s*dias?\b/g)];
  if (dayMatches.length > 1) return fail("Indica una sola cantidad de días.");
  if (dayMatches.length) {
    const match = dayMatches[0]!;
    if (/-\s*$/.test(rest.slice(0, match.index))) return fail("Indica entre 1 y 60 días.");
    const days = Number(match[1]);
    if (!Number.isSafeInteger(days) || days < 1 || days > 60) {
      return fail("Indica entre 1 y 60 días.");
    }
    result.days = days;
    rest = rest.slice(0, match.index) + " " + rest.slice(match.index! + match[0].length);
  }

  const amounts = [...rest.matchAll(/(?:\$\s*)?\b(\d+(?:[.,]\d+)*)(?:\s*(lucas?|mil|pesos?|clp))?\b/g)];
  if (amounts.length > 1) return fail("Veo varios números. Envía el monto de un solo gasto en pesos.");
  if (amounts.length) {
    const match = amounts[0]!;
    if (/-\s*$/.test(rest.slice(0, match.index))) return fail("El monto debe ser positivo.");
    const raw = match[1]!;
    const thousands = /^(?:lucas?|mil)$/.test(match[2] ?? "");
    const grouped = /^\d{1,3}(?:\.\d{3})+$/.test(raw);
    if (!/^\d+$/.test(raw) && !grouped && !(thousands && /^\d+,\d{1,3}$/.test(raw))) {
      return fail("Escribe el monto en pesos, por ejemplo $12.500.");
    }
    const amount = Math.round(Number(raw.replace(/\./g, "").replace(",", ".")) * (thousands ? 1000 : 1));
    if (!Number.isSafeInteger(amount) || amount <= 0) return fail("El monto debe ser un entero positivo en pesos.");
    result.amount = amount;
  }
  return result;
}
