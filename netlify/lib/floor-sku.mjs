/** Digit SKUs, and pack SKUs such as 89032-3. */
export function isFloorSku(sku) {
  return /^\d{5}(-\d{1,3})?$/.test(String(sku || "").trim());
}

/** Map a retired pack SKU, such as 90023, onto the current Floor SKU. */
export async function resolveFloorSku(sb, sku) {
  const raw = String(sku || "").trim();
  if (!raw || raw === "UNMATCHED") return raw;
  const { data, error } = await sb.rpc("resolve_floor_sku", { p_sku: raw });
  if (error || data == null || data === "") return raw;
  return String(data);
}
