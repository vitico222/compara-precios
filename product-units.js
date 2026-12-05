/* ========================================== */
/* PRODUCT-UNITS.JS - TAMAÑO, NOMBRES EQUIVALENTES Y PRECIO POR KILO */
/* ========================================== */
/*
  Qué hace este archivo (trabaja con los nombres YA normalizados por normalizeProductName)

  1. TAMAÑO: lee "1kg", "500g", "1l", "750ml", "500 cm3", "30und", "docena", "x12" y lo convierte a
     una base común (kg, L o unidades). Con eso se calcula el PRECIO POR KILO, LITRO O UNIDAD, que
     permite comparar presentaciones distintas del mismo producto.

  2. NOMBRES EQUIVALENTES: cada tienda escribe el mismo producto de forma distinta
     ("azucar konfit 1kg" / "azucar konfiti 1kg" / "azucar konfit 1 kg (E)"). Dos nombres se
     consideran el MISMO producto solo si:
       - tienen el mismo tamaño (1kg = 1000g), y
       - comparten casi todas sus palabras, aceptando orden distinto, un error de tipeo en palabras
         de 6 letras o más, o la última palabra cortada por el ticket.
     Es deliberadamente conservador: es peor mezclar dos productos distintos que dejar separados dos
     que eran iguales. Los umbrales están al inicio y se pueden ajustar.
*/

const UNITS_SETTINGS = {
  sizeTolerance: 0.02, // diferencia de tamaño permitida entre dos nombres (2 %)
  minSharedRatio: 0.8, // proporción de palabras compartidas para considerarlos iguales
  typoMinLength: 6, // solo palabras de 6 letras o más admiten un error de tipeo
  truncationMinLength: 4, // una última palabra cortada debe conservar al menos 4 letras
  maxWeightKg: 50,
  maxVolumeL: 50,
  maxCount: 1000,
};

const UNITS_STOPWORDS = new Set([
  "de",
  "del",
  "la",
  "el",
  "los",
  "las",
  "y",
  "en",
  "con",
  "para",
  "un",
  "una",
  "al",
  "por",
]);

/** @returns { kind: "weight"|"volume"|"count", base: number, text: string } | null  (base en kg, L o unidades) */
function parseProductSize(key) {
  const text = String(key || "");
  let match = text.match(/(\d+(?:\.\d+)?)(kg|g|l|ml)(?=\s|$)/);
  if (match) {
    const amount = parseFloat(match[1]);
    const unit = match[2];
    if (unit === "kg") return { kind: "weight", base: amount, text: match[0] };
    if (unit === "g")
      return { kind: "weight", base: amount / 1000, text: match[0] };
    if (unit === "l") return { kind: "volume", base: amount, text: match[0] };
    return { kind: "volume", base: amount / 1000, text: match[0] };
  }
  match = text.match(/(?:^|\s)(\d+(?:\.\d+)?)\s*(?:cm3|cc)(?=\s|$)/);
  if (match)
    return {
      kind: "volume",
      base: parseFloat(match[1]) / 1000,
      text: match[0].trim(),
    };

  match =
    text.match(
      /(?:^|\s)(\d+)\s*(?:und|unds|unid|unidades|pzas|pza|pz)(?=\s|$)/,
    ) || text.match(/(?:^|\s)x(\d+)(?=\s|$)/);
  if (match)
    return {
      kind: "count",
      base: parseInt(match[1], 10),
      text: match[0].trim(),
    };
  if (/(?:^|\s)docena(?=\s|$)/.test(text))
    return { kind: "count", base: 12, text: "docena" };
  return null;
}

const sizeLooksValid = (size) =>
  Boolean(size) &&
  size.base > 0 &&
  ((size.kind === "weight" && size.base <= UNITS_SETTINGS.maxWeightKg) ||
    (size.kind === "volume" && size.base <= UNITS_SETTINGS.maxVolumeL) ||
    (size.kind === "count" && size.base <= UNITS_SETTINGS.maxCount));

/**
 * Precio por kilo, litro o unidad.
 * @returns { value, unit: "kg"|"L"|"unidad", redundant } | null
 *   redundant = true cuando el tamaño ya es 1 (el precio por unidad ES el precio del producto).
 */
function unitPriceInfo(price, key) {
  const size = parseProductSize(key);
  if (!sizeLooksValid(size) || !(price > 0)) return null;
  const unit =
    size.kind === "weight" ? "kg" : size.kind === "volume" ? "L" : "unidad";
  return {
    value: price / size.base,
    unit,
    redundant: Math.abs(size.base - 1) < 1e-9,
  };
}

/* ---------- Nombres equivalentes ---------- */
const signatureCache = new Map();

function productSignature(key) {
  let signature = signatureCache.get(key);
  if (!signature) {
    if (signatureCache.size > 30000) signatureCache.clear();
    const size = parseProductSize(key);
    let text = String(key || "");
    if (size) text = text.replace(size.text, " ");
    const tokens = text
      .split(/\s+/)
      .filter(
        (token) =>
          token &&
          !UNITS_STOPWORDS.has(token) &&
          !/^(?:und|unds|unid|pack)$/.test(token),
      );
    signature = { size, tokens, last: tokens[tokens.length - 1] || "" };
    signatureCache.set(key, signature);
  }
  return signature;
}

// ¿Se diferencian en una sola letra (sustituida, de más o de menos)?
function unitsWithinOneEdit(a, b) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (la > lb) i++;
    else if (lb > la) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (la - i) + (lb - j) <= 1;
}

function tokensEquivalent(a, b, aIsLast, bIsLast) {
  if (a === b) return true;
  const min = Math.min(a.length, b.length);
  if (min >= UNITS_SETTINGS.typoMinLength && unitsWithinOneEdit(a, b))
    return true;
  // El ticket corta el nombre al final: "salchic" frente a "salchichon"
  const [short, long, shortIsLast] =
    a.length <= b.length ? [a, b, aIsLast] : [b, a, bIsLast];
  return (
    shortIsLast &&
    short.length >= UNITS_SETTINGS.truncationMinLength &&
    long.startsWith(short)
  );
}

function sizesEquivalent(a, b) {
  if (!a && !b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return (
    Math.abs(a.base - b.base) <=
    Math.max(a.base, b.base) * UNITS_SETTINGS.sizeTolerance
  );
}

/** ¿Son el mismo producto? (mismo tamaño y casi las mismas palabras) */
function sameProduct(keyA, keyB) {
  if (keyA === keyB) return true;
  const A = productSignature(keyA);
  const B = productSignature(keyB);
  if (!sizesEquivalent(A.size, B.size)) return false;
  if (A.tokens.length === 0 || B.tokens.length === 0) return false;

  const [small, big] = A.tokens.length <= B.tokens.length ? [A, B] : [B, A];
  // Compartir el 80 % de las palabras es imposible si uno tiene muchas más que el otro
  if (small.tokens.length / big.tokens.length < UNITS_SETTINGS.minSharedRatio)
    return false;
  const used = new Set();
  let matched = 0;
  small.tokens.forEach((token) => {
    for (let i = 0; i < big.tokens.length; i++) {
      if (used.has(i)) continue;
      if (
        tokensEquivalent(
          token,
          big.tokens[i],
          token === small.last,
          big.tokens[i] === big.last,
        )
      ) {
        used.add(i);
        matched += 1;
        return;
      }
    }
  });
  const union = small.tokens.length + big.tokens.length - matched;
  return (
    matched / small.tokens.length >= UNITS_SETTINGS.minSharedRatio &&
    matched / union >= UNITS_SETTINGS.minSharedRatio
  );
}

const sizeBucket = (signature) =>
  signature.size
    ? `${signature.size.kind}:${Number(signature.size.base.toFixed(4))}`
    : "sin-tamano";

/**
 * Agrupa los nombres que son el mismo producto.
 * @param keys    nombres normalizados (los standardName de los recibos)
 * @param counts  (opcional) Map nombre → cuántos recibos lo traen; el más frecuente representa al grupo
 * @returns índice con { groups, groupOf, representativeOf, variantsOf, bucketCandidates }
 */
function buildVariantIndex(keys, counts = new Map()) {
  const unique = [...new Set(keys)];
  const parent = new Map(unique.map((key) => [key, key]));
  const find = (key) => {
    while (parent.get(key) !== key) {
      parent.set(key, parent.get(parent.get(key)));
      key = parent.get(key);
    }
    return key;
  };

  // Para no comparar todos con todos: solo dentro del mismo tamaño y compartiendo el inicio de una palabra
  const buckets = new Map();
  const prefixesOf = new Map();
  const prefixSetOf = new Map();
  unique.forEach((key) => {
    const signature = productSignature(key);
    const bucket = sizeBucket(signature);
    if (!buckets.has(bucket)) buckets.set(bucket, new Map());
    const byPrefix = buckets.get(bucket);
    const prefixes = [
      ...new Set(signature.tokens.map((token) => token.slice(0, 4))),
    ].sort();
    prefixesOf.set(key, prefixes);
    prefixSetOf.set(key, new Set(prefixes));
    prefixes.forEach((prefix) => {
      if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
      byPrefix.get(prefix).push(key);
    });
  });
  // Dos nombres que comparten varios prefijos se compararían varias veces: solo se comparan en el
  // primero (el menor) que tienen en común.
  const firstSharedPrefix = (a, b) => {
    const setB = prefixSetOf.get(b);
    return prefixesOf.get(a).find((prefix) => setB.has(prefix));
  };
  buckets.forEach((byPrefix) => {
    byPrefix.forEach((members, prefix) => {
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          if (find(members[i]) === find(members[j])) continue;
          if (firstSharedPrefix(members[i], members[j]) !== prefix) continue;
          if (sameProduct(members[i], members[j]))
            parent.set(find(members[i]), find(members[j]));
        }
      }
    });
  });

  const groups = new Map();
  unique.forEach((key) => {
    const root = find(key);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(key);
  });
  const countOf = (key) => counts.get(key) || 0;
  const representativeOf = new Map();
  const groupOf = new Map();
  groups.forEach((members) => {
    members.sort(
      (a, b) =>
        countOf(b) - countOf(a) || b.length - a.length || a.localeCompare(b),
    );
    members.forEach((key) => {
      groupOf.set(key, members);
      representativeOf.set(key, members[0]);
    });
  });
  return { groupOf, representativeOf, buckets, size: unique.length };
}

/** Los nombres equivalentes a uno dado (incluye el propio). Sirve aunque ese nombre no esté en el índice. */
function variantsOf(key, index, limit = 30) {
  if (!index) return [key];
  const known = index.groupOf.get(key);
  if (known)
    return [key, ...known.filter((member) => member !== key)].slice(0, limit);
  // Un nombre nuevo: se compara con los del mismo tamaño que empiezan igual
  const signature = productSignature(key);
  const byPrefix = index.buckets.get(sizeBucket(signature));
  const found = new Set([key]);
  if (byPrefix) {
    new Set(signature.tokens.map((token) => token.slice(0, 4))).forEach(
      (prefix) => {
        (byPrefix.get(prefix) || []).forEach((other) => {
          if (!found.has(other) && sameProduct(key, other)) found.add(other);
        });
      },
    );
  }
  // Si coincide con alguien, se suma su grupo completo (por si el grupo es más amplio)
  [...found].forEach((member) => {
    (index.groupOf.get(member) || []).forEach((m) => found.add(m));
  });
  return [key, ...[...found].filter((item) => item !== key)].slice(0, limit);
}

/** El nombre que representa al grupo (el más frecuente). */
const canonicalKeyOf = (key, index) =>
  (index && index.representativeOf.get(key)) || key;
