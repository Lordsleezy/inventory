/**
 * Manufacturer carton / Code-128 SKUs printed on sealed boxes (not GTIN barcodes).
 * Example: KF020315US-01XD-A002 → FUFU&GAGA pantry carton.
 * Compliance labels may list color variants: H26004BR / H26004WH / H26004BU01A.
 */

/**
 * Electrical ratings printed on lighting cartons (110-120V / 100W) are not model codes.
 * Gemini often reads the voltage line as box_sku and then stock search goes nowhere.
 */
export function isElectricalRatingCode(raw) {
  const text = String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!text) return !!0;
  // 110-120V, 110V, 120VAC, 12VDC
  if (/^\d{1,3}(?:-\d{1,3})?V(?:AC|DC)?$/.test(text)) return !!1;
  // 100W, Max.100W-ish tokens after normalize
  if (/^\d{1,4}W$/.test(text)) return !!1;
  // E26 / E12 bulb bases
  if (/^E\d{2}$/.test(text)) return !!1;
  return !!0;
}

/** Raw scanner / typed value looks like a manufacturer carton code, not UPC digits. */
export function isManufacturerCode(raw) {
  const text = String(raw || "").trim();
  // V81281-style short carton models are 5–6 chars; longer pantries stay under 48.
  if (!text || text.length < 5 || text.length > 48) return !!0;
  // Pure digit barcodes (UPC/EAN/Costco item #) stay on the GTIN path.
  if (/^\d{4,14}$/.test(text.replace(/[\s,-]/g, ""))) return !!0;
  // Voltage / wattage / bulb base on light cartons are not Model: codes.
  if (isElectricalRatingCode(text)) return !!0;
  // Must include a letter somewhere and mostly stay alphanumeric.
  if (!/[A-Za-z]/.test(text)) return !!0;
  if (!/^[A-Za-z0-9][A-Za-z0-9._\/+-]*$/.test(text)) return !!0;
  // At least 2 digits somewhere (carton SKUs always carry a numeric model).
  if ((text.match(/\d/g) || []).length < 2) return !!0;
  return !!1;
}

/**
 * Pull manufacturer codes out of a printed Model: line that lists color variants.
 * "H26004BR / H26004WH / H26004BU01A" → ["H26004BR", "H26004WH", "H26004BU01A"]
 */
export function extractManufacturerCodes(raw) {
  const text = String(raw || "").trim();
  if (!text) return [];
  if (isManufacturerCode(text)) return [normalizeManufacturerCode(text)];
  const tokens = text
    .split(/[\s,;|]+|(?:\s*\/\s*)/)
    .map((part) => part.trim())
    .filter(Boolean);
  const out = [];
  for (const token of tokens) {
    if (!isManufacturerCode(token)) continue;
    const code = normalizeManufacturerCode(token);
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * Pull a printed Model: / SKU: carton code from OCR-ish identity text when box_sku was missed.
 * "… Model: V81281" / "SKU: HOGA-F2240" → that code.
 */
export function extractPrintedBoxSku(...blobs) {
  const text = blobs.map((part) => String(part || "")).join("\n");
  if (!text.trim()) return "";
  const labeled = text.match(/\b(?:model|sku|mpn|item\s*#?)\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9._\/+-]{3,47})\b/i);
  if (labeled?.[1]) {
    const fromLabel = extractManufacturerCodes(labeled[1])[0]
      || (isManufacturerCode(labeled[1]) ? normalizeManufacturerCode(labeled[1]) : "");
    if (fromLabel) return fromLabel;
  }
  return extractManufacturerCodes(text)[0] || "";
}

/** Uppercase, strip spaces; keep hyphens for display variants. */
export function normalizeManufacturerCode(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/_/g, "-");
}

/**
 * Lookup keys from most specific to broadest.
 * KF020315US-01XD-A002 → that, KF020315US-01XD, KF020315US, KF020315
 * H26004BR → H26004BR, H26004
 */
export function manufacturerCodeCandidates(raw) {
  const codes = extractManufacturerCodes(raw);
  const full = codes[0] || normalizeManufacturerCode(raw);
  if (!full) return [];
  const out = [];
  const push = (value) => {
    if (value && !out.includes(value)) out.push(value);
  };
  push(full);
  for (const code of codes.slice(1, 3)) push(code);
  // Drop trailing carton / piece suffix like -A002, -B01, /1 — not model tokens like -F2240.
  push(full.replace(/[-/][ABCDabcd]\d{1,4}$/, ""));
  push(full.replace(/[-/]\d{1,2}$/, ""));
  const parts = full.split("-").filter(Boolean);
  if (parts.length >= 2) {
    // Prefer brand+model stem (HOGA-F2240) over bare brand (HOGA).
    // Never emit CTG-PB / HOGA alone — those match every sibling SKU on Amazon.
    if (parts.length >= 3) {
      const stem = parts.slice(0, 2).join("-");
      if (/\d/.test(stem)) push(stem);
    }
    // Only push the first segment when it still looks like a model core (has digits).
    if (/\d/.test(parts[0]) && parts[0].length >= 6) push(parts[0]);
  }
  // Letters+digits core before region suffix (KF020315US → KF020315)
  const core = parts[0] || full;
  const regionless = core.replace(/(US|EU|UK|CA|AU)$/i, "");
  if (regionless.length >= 6 && /\d/.test(regionless)) push(regionless);
  // Tribesigns factory codes: also try F2240 from HOGA-F2240
  if (/^HOGA-/i.test(full) && parts.length >= 2) push(parts.slice(1).join("-"));
  // Color / finish suffix on furniture MPNs (H26004BR → H26004)
  const colorStem = full.replace(/(BR|WH|BK|BU|BN|GR|GY|OE|NT|WAL|WHT|BLK)\d*[A-Z]?$/i, "");
  if (colorStem.length >= 5 && colorStem !== full && /\d/.test(colorStem)) push(colorStem);
  return out;
}

/** Accept for Receive enqueue: Costco/UPC digits OR manufacturer carton code. */
export function acceptReceiveScanCode(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/[\s,-]/g, "");
  if (/^\d{4,14}$/.test(digits)) return digits;
  const codes = extractManufacturerCodes(trimmed);
  if (codes.length) return codes[0];
  if (isManufacturerCode(trimmed)) return normalizeManufacturerCode(trimmed);
  return null;
}
