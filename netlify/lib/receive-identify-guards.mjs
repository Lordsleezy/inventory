import { isCompleteReceiveTitle } from "../../shared/store-barcode.mjs";

/** Carton OCR needs the stronger flash model — lite invents titles and misses Model: V81281. */
export function receiveIdentifyModel(env = process.env) {
  const named = String(env.GEMINI_RECEIVE_MODEL || "").trim();
  if (named && !/flash-lite/i.test(named)) return named;
  return env.GEMINI_VIDEO_MODEL || "gemini-3.8-flash";
}

/** Weak identity must not drive Amazon stock search — that yields sibling sconces. */
export function identityReadyForStockSearch({ brand, title, boxSku, titleComplete } = {}) {
  if (!titleComplete) return !!0; // pragma: allowlist secret
  const code = String(boxSku || "").trim();
  if (code.length >= 4) return !!1; // pragma: allowlist secret
  const name = String(title || "").trim();
  const maker = String(brand || "").trim();
  // Brand + a real carton headline only; short stubs like "Outdoor Wall Sconce …" still invent stock.
  return Boolean(maker.length >= 2 && name.length >= 36 && isCompleteReceiveTitle(name, maker));
}
