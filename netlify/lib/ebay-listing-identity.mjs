/**
 * Listing identity helpers: clean model names, buyer-facing titles, and
 * camera-first photo order so wrong stock (Party Box / Pulse) doesn't lead.
 */

/** Prefer real unit photos ahead of catalog stock. */
export function cameraFirstRows(rows) {
  return [...(rows || [])].sort((a, b) => {
    const rank = (row) => (row?.source === "camera" || row?.source === "receive" ? 0 : 1);
    return rank(a) - rank(b) || Number(a?.sort_order || 0) - Number(b?.sort_order || 0);
  });
}

/** Drop junk model strings that are just the whole title or color fluff. */
export function cleanModelName(model, { brand = "", title = "" } = {}) {
  let m = String(model || "").trim();
  if (!m) return "";
  const brandRe = brand ? new RegExp(`^${escapeRe(brand)}\\s+`, "i") : null;
  if (brandRe) m = m.replace(brandRe, "").trim();
  // Strip trailing color / condition fluff when a real model token remains.
  m = m
    .replace(/\s*[—|-]\s*(black|white|blue|cream|pink|brass|matte black).*$/i, "")
    .replace(/\s*,\s*(black|white|blue|cream|pink).*$/i, "")
    .replace(/^portable\s+bluetooth\s+speaker\b.*$/i, "")
    .replace(/\s+portable bluetooth speaker.*$/i, "")
    .replace(/\s+bluetooth speaker.*$/i, "")
    .replace(/\s+wireless.*headphones?.*$/i, "")
    .replace(/\s+over-?ear.*$/i, "")
    .replace(/\s+on-?ear.*$/i, "")
    .trim();
  if (!m || /^(portable|speaker|headphones?)$/i.test(m)) return "";
  const known = m.match(
    /\b(Charge\s*5(?:\s*Wi-?Fi(?:\s*SE)?)?|Flip\s*[456]|Clip\s*[456]|Pulse\s*[45]|Go\s*[34]|Boom\s*(?:3i|V2)|Motion\+|Motion Boom(?: Plus)?|Stockwell(?:\s*I{1,3})?|Willen|Middleton|Kilburn(?:\s*I{1,3})?|Emberton(?:\s*I{1,3})?|Tune\s*\d{3}(?:BT)?|Live\s*\d{2,4}\s*NC|Quantum\s*\d{2,3}|Space One|Liberty\s*\d|SoundLink Flex(?:\s*SE)?|Pill)(?=$|[\s,./|-])/i,
  );
  if (known) return known[1].replace(/\s+/g, " ").trim();
  if (norm(m) === norm(title) || m.length > 48) return "";
  return m;
}

export function listingIdentityTitle({ brand, model, itemType, color }) {
  const parts = [brand, model, itemType, color].map((x) => String(x || "").trim()).filter(Boolean);
  // Avoid "Brand Brand Model"
  const deduped = [];
  for (const p of parts) {
    if (deduped.length && norm(deduped[deduped.length - 1]) === norm(p)) continue;
    if (deduped.length && norm(p).startsWith(norm(deduped.join(" ")))) continue;
    deduped.push(p);
  }
  return deduped.join(" ").replace(/\s+/g, " ").trim().slice(0, 80);
}

export function ebayAspectsFromIdentity({ brand, model, color, type }) {
  const aspects = {};
  if (brand) aspects.Brand = [String(brand)];
  if (model) aspects.Model = [String(model)];
  if (color) aspects.Color = [String(color)];
  if (type) aspects.Type = [String(type)];
  return aspects;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
