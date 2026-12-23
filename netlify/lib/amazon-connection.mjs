/** Pure Amazon connection rules. Env credentials only bootstrap a store with no connections row. */

export function amazonRowConnected(row) {
  return Boolean(row && row.status === "connected" && row.refresh_ciphertext);
}

export function amazonEnvMayBootstrap(row) {
  return !row;
}

export function amazonStatusConnected(row, envRefreshLen) {
  if (row) return amazonRowConnected(row);
  return Number(envRefreshLen) > 40;
}

export function amazonSellerFromConnection(row, envSellerId) {
  if (row?.status === "disconnected") return "";
  const label = String(row?.account_label || "").trim();
  if (row?.status === "connected" && label) return label;
  if (!row || row.status === "connected") return String(envSellerId || "").trim();
  return "";
}
