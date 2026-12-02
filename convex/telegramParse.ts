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

// Trabajos de Taller: se guardan en Taller (historial mecánico) y además como gasto.
// El orden importa: gana el primero que calce («mantención con cambio de aceite» = cambio de aceite).
const tallerPatterns = {
  cambio_aceite: /\bcambio (?:de )?aceite\b/,
  neumaticos: /\b(neumaticos?|ruedas?|llantas?|gomas?|pinchazos?|alineacion|balanceo)\b/,
  frenos: /\b(frenos?|pastillas?|discos?)\b/,
  bateria: /\bbaterias?\b/,
  filtros: /\bfiltros?\b/,
  reparacion: /\b(reparacion(?:es)?|arreglos?|mecanico|desabolladura|pintura|choque|embrague|suspension|amortiguadores?)\b/,
  revision_general: /\b(revision(?! tecnica)|scanner|diagnostico)\b/,
  mantencion: /\b(mantencion(?:es)?|mantenimiento|taller|afinamiento)\b/,
};
export type TallerTipo = keyof typeof tallerPatterns;
export const tallerLabels: Record<TallerTipo, string> = {
  cambio_aceite: "Cambio de aceite", neumaticos: "Neumáticos", frenos: "Frenos", bateria: "Batería",
  filtros: "Filtros", reparacion: "Reparación", revision_general: "Revisión general", mantencion: "Mantención",
};
export const tallerTipos = Object.keys(tallerPatterns) as TallerTipo[];
/** Categoría del gasto que acompaña al registro de Taller. */
export function tallerCategoria(tipo: TallerTipo): Categoria {
  return tipo === "cambio_aceite" ? "cambio_aceite" : "mantencion";
}
type Vehicle<ID extends string> = { _id: ID; patente: string; modelo?: string; marca?: string };
type Result<ID extends string> = {
  amount?: number;
  days?: number;
  category?: Categoria;
  tallerTipo?: TallerTipo;
  kilometraje?: number;
  proximoKm?: number;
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

  // Kilometraje: «próximo 95000», «km 85.000», «85000 km». Se separa antes de la patente («prox 95» parece patente) y del monto.
  const num = String.raw`(\d{1,3}(?:\.\d{3})+|\d+)`;
  const readKm = (raw: string) => Number(raw.replace(/\./g, ""));
  const kmPatterns: [RegExp, "proximoKm" | "kilometraje"][] = [
    [new RegExp(String.raw`\b(?:proximo|prox|siguiente)\.?(?:\s+cambio)?(?:\s+(?:a\s+los|en|al|a))?\s*:?\s*(?:km\s*)?${num}\s*(?:kms?|kilometros)?\b`), "proximoKm"],
    [new RegExp(String.raw`\b(?:km|kms|kilometraje|kilometros|odometro)\s*:?\s*(?:de\s+)?${num}\b`), "kilometraje"],
    [new RegExp(String.raw`\b${num}\s*(?:kms?|kilometros)\b`), "kilometraje"],
  ];
  for (const [pattern, field] of kmPatterns) {
    const match = pattern.exec(rest);
    if (!match || result[field] !== undefined) continue;
    const km = readKm(match[1]!);
    if (!Number.isSafeInteger(km) || km <= 0 || km > 2000000) return fail("Revisa el kilometraje: escríbelo como «km 85000».");
    result[field] = km;
    rest = rest.slice(0, match.index) + " " + rest.slice(match.index + match[0].length);
  }
  if (result.kilometraje !== undefined && result.proximoKm !== undefined && result.proximoKm <= result.kilometraje) {
    return fail("El próximo cambio debe ser mayor al kilometraje actual.");
  }

  // «azul 45» o «dias 15» calzan con el formato de patente: si tiene espacio y no es
  // un vehículo conocido, es texto normal y no una patente.
  const known = new Set(vehicles.map(v => compact(v.patente)));
  const isPlate = (m: string) => known.has(compact(m)) || !/\s/.test(m);
  const plates = (rest.match(platePattern) ?? []).filter(isPlate);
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
    rest = rest.replace(platePattern, m => isPlate(m) ? " " : m);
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

  const tallerTipo = tallerTipos.find(t => tallerPatterns[t].test(rest));
  const categories = (Object.keys(categoryPatterns) as Categoria[]).filter(c =>
    !(tallerTipo && (c === "aceite" || c === "cambio_aceite" || c === "mantencion" || c === "otros" || c === "efectivo")) &&
    categoryPatterns[c].test(rest)
    && !(c === "aceite" && categoryPatterns.cambio_aceite.test(rest))
    && !(c === "lavado" && categoryPatterns.comision.test(rest))
  );
  // «bencina pagada en efectivo» es bencina: efectivo solo cuenta si va solo.
  if (categories.length > 1 && categories.includes("efectivo")) {
    categories.splice(categories.indexOf("efectivo"), 1);
  }
  if (categories.length > 1) return fail("Veo varias categorías. Envíame un gasto a la vez para asignar bien los montos.");
  if (categories.length && tallerTipo) return fail("Veo un trabajo de taller y otro gasto. Envíame uno a la vez.");
  if (categories.length) result.category = categories[0];
  if (tallerTipo) {
    result.tallerTipo = tallerTipo;
    result.category = tallerCategoria(tallerTipo);
  }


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
