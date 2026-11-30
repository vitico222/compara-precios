/* ========================================== */
/* RECEIPT-PARSE.JS - LECTURA ROBUSTA DE MONTOS */
/* ========================================== */
/*
  Qué resuelve este archivo
  Cada impresora fiscal escribe los tickets a su manera, y la IA puede equivocarse al agrupar los
  números. Aquí no se confía en ninguna agrupación: se comprueba con la aritmética.

  1. Formato numérico. Algunos tickets escriben 2.781,70 ("ve": punto para miles, coma para
     decimales) y otros 2,781.70 ("us"). Se decide con pistas, con la aritmética y con el subtotal.
  2. A qué producto pertenece cada renglón "N x precio". Puede ir ENCIMA o DEBAJO del producto: el
     que multiplicado da el importe de un producto es el suyo. Si el ticket tiene una orientación
     clara (por ejemplo, todos encima), un renglón de cálculo que no cuadra deja a su producto
     "no verificado" en vez de adivinarse.
  3. Cada línea se verifica: cantidad x precio unitario = importe. Lo que no cuadra NO se comparte.
*/

// Diferencia permitida entre cantidad x precio y el importe impreso. En los tickets reales la
// diferencia máxima fue de 0,17 % (la cantidad impresa tiene 2 o 3 decimales y el importe se
// redondea); se acepta hasta 0,6 %.
const AMOUNT_TOLERANCE = { relative: 0.006, absolute: 0.05 };

// Países donde lo habitual es la coma decimal (1.234,56)
const DECIMAL_COMMA_COUNTRIES = [
  "VE",
  "CO",
  "AR",
  "CL",
  "ES",
  "UY",
  "EC",
  "BO",
  "PY",
];

const defaultAmountFormat = (country) =>
  DECIMAL_COMMA_COUNTRIES.includes(country) ? "ve" : "us";

// Rango en el que suele estar el precio MEDIANO de un producto de supermercado en cada moneda
// [mínimo, máximo]. Sirve para desempatar el formato y para avisar de errores de escala de 1000.
// Ajusta estos valores si cambia la moneda (por ejemplo, tras una reconversión).
const PLAUSIBLE_UNIT_RANGE = {
  VES: [50, 2000000],
  COP: [500, 5000000],
  ARS: [100, 5000000],
  CLP: [300, 500000],
  MXN: [5, 5000],
  PEN: [0.5, 1000],
  USD: [0.3, 500],
  EUR: [0.3, 500],
  BOB: [2, 2000],
  CRC: [300, 200000],
  DOP: [20, 20000],
  GTQ: [1, 2000],
  HNL: [5, 5000],
  NIO: [5, 8000],
  PYG: [1000, 3000000],
  UYU: [10, 20000],
};

function medianOf(values) {
  const sorted = values
    .filter((v) => v !== null && v > 0)
    .sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
}

const isPlausibleMedian = (median, currency) => {
  const range = PLAUSIBLE_UNIT_RANGE[currency];
  return (
    !range || median === null || (median >= range[0] && median <= range[1])
  );
};

// Convierte "1,201", "2.781,70" o "452.22" en número según el formato. Los números se dejan igual.
function parseAmountWith(value, format) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  let text = String(value ?? "").replace(/[^\d.,]/g, "");
  if (!text) return null;
  text =
    format === "us"
      ? text.replace(/,/g, "")
      : text.replace(/\./g, "").replace(",", ".");
  const number = parseFloat(text);
  return Number.isFinite(number) ? number : null;
}

// Las cantidades ("0.19", "1,235", "3") nunca llevan separador de miles
function parseQuantityText(value) {
  if (typeof value === "number")
    return Number.isFinite(value) && value > 0 ? value : null;
  const text = String(value ?? "")
    .replace(/[^\d.,]/g, "")
    .replace(",", ".");
  const number = parseFloat(text);
  return Number.isFinite(number) && number > 0 ? number : null;
}

// Renglón de cálculo impreso aparte: "2x Bs 1.195,77", "0.67xBs 9.152,21", "3 X Bs 2.781,70"
const CALC_LINE = /(\d[\d.,]*)\s*[xX×]\s*(?:[A-Za-z$₡₲/.]{1,4}\s*)?(\d[\d.,]*)/;

function parseCalcLine(text, format) {
  if (typeof text !== "string") return null;
  const match = text.match(CALC_LINE);
  if (!match) return null;
  const quantity = parseQuantityText(match[1]);
  const unitPrice = parseAmountWith(match[2], format);
  return quantity && unitPrice ? { quantity, unitPrice } : null;
}

function amountsAgree(quantity, unitPrice, lineTotal) {
  const tolerance = Math.max(
    AMOUNT_TOLERANCE.absolute,
    lineTotal * AMOUNT_TOLERANCE.relative,
  );
  return Math.abs(quantity * unitPrice - lineTotal) <= tolerance;
}

function detectAmountFormat(
  rawItems,
  rawSubtotal,
  rawTotal,
  country,
  currency,
) {
  const texts = [];
  rawItems.forEach((item) => {
    [
      item?.unit_price,
      item?.unitPrice,
      item?.line_total,
      item?.lineTotal,
      item?.price,
    ].forEach((v) => {
      if (typeof v === "string") texts.push(v);
    });
    [item?.calc_line_above, item?.calc_line_below].forEach((v) => {
      const match = typeof v === "string" ? v.match(CALC_LINE) : null;
      if (match) texts.push(match[2]);
    });
  });
  [rawSubtotal, rawTotal].forEach((v) => {
    if (typeof v === "string") texts.push(v);
  });
  if (texts.length === 0) return defaultAmountFormat(country); // todo llegó ya como número

  // 1) Pista directa: decimales de uno o dos dígitos
  let dotDecimals = 0;
  let commaDecimals = 0;
  texts.forEach((text) => {
    const clean = text.replace(/[^\d.,]/g, "");
    if (/\.\d{1,2}$/.test(clean)) dotDecimals += 1;
    if (/,\d{1,2}$/.test(clean)) commaDecimals += 1;
  });
  if (dotDecimals > 0 && commaDecimals === 0) return "us";
  if (commaDecimals > 0 && dotDecimals === 0) return "ve";

  // 2) Sin pista clara: gana el formato que hace cuadrar las cuentas
  const score = (format) => {
    let checked = 0;
    let agree = 0;
    let sum = 0;
    rawItems.forEach((item) => {
      const quantity = parseQuantityText(item?.quantity) || 1;
      const unit = parseAmountWith(
        item?.unit_price ?? item?.unitPrice ?? item?.price,
        format,
      );
      const total = parseAmountWith(
        item?.line_total ?? item?.lineTotal,
        format,
      );
      if (total !== null) sum += total;
      if (unit !== null && total !== null) {
        checked += 1;
        if (amountsAgree(quantity, unit, total)) agree += 1;
      } else if (total !== null) {
        // Sin par propio: se prueban los renglones de cálculo vecinos
        const candidates = [item?.calc_line_above, item?.calc_line_below]
          .map((v) => parseCalcLine(v, format))
          .filter(Boolean);
        if (candidates.length) {
          checked += 1;
          if (
            candidates.some((c) => amountsAgree(c.quantity, c.unitPrice, total))
          )
            agree += 1;
        }
      }
    });
    let points = checked ? agree / checked : 0;
    const subtotal = parseAmountWith(rawSubtotal, format);
    if (subtotal && Math.abs(sum - subtotal) / subtotal <= 0.03) points += 1; // el subtotal decide
    return points;
  };
  const us = score("us");
  const ve = score("ve");
  if (us !== ve) return us > ve ? "us" : "ve";

  // 3) Empate: se descarta la lectura que da precios imposibles para esa moneda
  if (PLAUSIBLE_UNIT_RANGE[currency]) {
    const medianUnit = (format) =>
      medianOf(
        rawItems.map((item) =>
          parseAmountWith(
            item?.unit_price ?? item?.unitPrice ?? item?.price,
            format,
          ),
        ),
      );
    const usOk = isPlausibleMedian(medianUnit("us"), currency);
    const veOk = isPlausibleMedian(medianUnit("ve"), currency);
    if (usOk !== veOk) return usOk ? "us" : "ve";
  }
  return defaultAmountFormat(country);
}

/**
 * Ajusta una línea con lo que se leyó de cantidad, precio unitario e importe.
 * candidates: renglones "N x precio" vecinos: [{ side: "above"|"below", quantity, unitPrice }]
 * @returns { quantity, unitPrice, verified, source }
 *   verified: true = cuadra, false = no cuadra, null = no hay dos montos para comprobarlo.
 *   source:   "own" | "above" | "below" | "derived" | "single" (de dónde salió la cantidad y el precio)
 */
function reconcileLine(
  quantityRead,
  unitPrice,
  lineTotal,
  candidates = [],
  borrowedFromNext = false,
) {
  const quantity = quantityRead && quantityRead > 0 ? quantityRead : 1;
  const hasUnit = unitPrice !== null && unitPrice > 0;
  const hasTotal = lineTotal !== null && lineTotal > 0;

  if (hasTotal) {
    if (hasUnit && amountsAgree(quantity, unitPrice, lineTotal)) {
      return { quantity, unitPrice, verified: true, source: "own" };
    }
    // El renglón "N x precio" que multiplicado da el importe de ESTE producto es el suyo
    for (const candidate of candidates) {
      if (amountsAgree(candidate.quantity, candidate.unitPrice, lineTotal)) {
        return {
          quantity: candidate.quantity,
          unitPrice: candidate.unitPrice,
          verified: true,
          source: candidate.side,
        };
      }
    }
  }

  // Producto de una sola unidad al que la IA le pegó el renglón del producto SIGUIENTE
  if (hasTotal && borrowedFromNext)
    return {
      quantity: 1,
      unitPrice: lineTotal,
      verified: null,
      source: "single",
    };

  if (hasUnit && hasTotal) {
    // La IA puso el importe de la línea como si fuera el precio de una unidad
    if (quantity > 1 && Math.abs(unitPrice - lineTotal) <= lineTotal * 0.01) {
      return {
        quantity,
        unitPrice: lineTotal / quantity,
        verified: true,
        source: "derived",
      };
    }
    // La cantidad se leyó mal (p. ej. el "17" de un nombre cortado): se deduce de los montos,
    // solo si sale un entero casi exacto
    const implied = lineTotal / unitPrice;
    const rounded = Math.round(implied);
    if (rounded >= 1 && Math.abs(implied - rounded) <= 0.03 + implied * 0.002) {
      return {
        quantity: rounded,
        unitPrice,
        verified: true,
        source: "derived",
      };
    }
    return { quantity, unitPrice, verified: false, source: "own" };
  }
  if (hasTotal)
    return {
      quantity,
      unitPrice: lineTotal / quantity,
      verified: null,
      source: "single",
    };
  if (hasUnit) return { quantity, unitPrice, verified: null, source: "own" };
  return { quantity, unitPrice: null, verified: false, source: "own" };
}

/**
 * Convierte lo que devolvió la IA (montos como texto) en líneas con números fiables.
 * @returns { format, orientation, lines: [{ name, lineTotal, quantity, unitPrice, verified, source }],
 *            scaleSuspect, subtotal, total }
 */
function parseReceiptLines(rawItems, rawSubtotal, rawTotal, country, currency) {
  const format = detectAmountFormat(
    rawItems,
    rawSubtotal,
    rawTotal,
    country,
    currency,
  );
  const lines = rawItems.map((item) => {
    const name = String(item?.name ?? "")
      .trim()
      .slice(0, 120);
    const unit = parseAmountWith(
      item?.unit_price ?? item?.unitPrice ?? item?.price,
      format,
    );
    const total = parseAmountWith(item?.line_total ?? item?.lineTotal, format);
    const candidates = [
      {
        side: "above",
        ...(parseCalcLine(item?.calc_line_above, format) || {}),
      },
      {
        side: "below",
        ...(parseCalcLine(item?.calc_line_below, format) || {}),
      },
    ].filter((candidate) => candidate.quantity);

    // ¿Lo que la IA dio como cantidad y precio es, en realidad, el renglón de DEBAJO? Y el de arriba
    // no existe (null): entonces el producto era de una sola unidad.
    const quantityRead = parseQuantityText(item?.quantity);
    const below = candidates.find((candidate) => candidate.side === "below");
    const borrowedFromNext = Boolean(
      item?.calc_line_above === null &&
      below &&
      quantityRead &&
      unit &&
      Math.abs(below.quantity - quantityRead) < 1e-9 &&
      Math.abs(below.unitPrice - unit) / unit < 0.005,
    );
    return {
      name,
      lineTotal: total,
      ...reconcileLine(quantityRead, unit, total, candidates, borrowedFromNext),
    };
  });

  // Orientación del ticket: ¿el renglón "N x precio" va encima o debajo de su producto?
  const counts = { above: 0, below: 0 };
  lines.forEach((line) => {
    if (line.source === "above") counts.above += 1;
    else if (line.source === "below") counts.below += 1;
  });
  const orientation =
    counts.above > counts.below
      ? "above"
      : counts.below > counts.above
        ? "below"
        : null;

  // Si el ticket tiene una orientación clara y a un producto le toca un renglón de cálculo que NO
  // cuadra con su importe, algo se leyó mal: no se supone que era de una sola unidad.
  if (orientation) {
    lines.forEach((line, index) => {
      if (line.verified === true) return;
      const field =
        orientation === "above"
          ? rawItems[index]?.calc_line_above
          : rawItems[index]?.calc_line_below;
      if (parseCalcLine(field, format)) line.verified = false;
    });
  }

  // Dos productos DISTINTOS con exactamente la misma cantidad, precio e importe (con cantidad
  // distinta de 1) casi siempre significan que a uno se le copió el renglón del otro.
  const repeated = new Map();
  lines.forEach((line, index) => {
    if (line.verified !== true || line.quantity === 1 || !line.lineTotal)
      return;
    const key = `${line.quantity}|${line.unitPrice.toFixed(2)}|${line.lineTotal.toFixed(2)}`;
    repeated.set(key, [...(repeated.get(key) || []), index]);
  });
  repeated.forEach((indexes) => {
    const names = new Set(
      indexes.map((i) =>
        lines[i].name.toLowerCase().replace(/\s+/g, " ").trim(),
      ),
    );
    if (indexes.length > 1 && names.size > 1)
      indexes.forEach((i) => (lines[i].verified = false));
  });

  // ¿Los precios leídos son imposibles para esta moneda? (típico error de escala de 1000)
  const scaleSuspect = !isPlausibleMedian(
    medianOf(lines.map((line) => line.unitPrice)),
    currency,
  );
  return {
    format,
    orientation,
    lines,
    scaleSuspect,
    subtotal: parseAmountWith(rawSubtotal, format),
    total: parseAmountWith(rawTotal, format),
  };
}
