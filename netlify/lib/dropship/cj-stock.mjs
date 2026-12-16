/**
 * CJ /product/stock/queryByVid helpers.
 * Sellable US qty = cjInventoryNum / stock[].inventory (not factoryInventory in China).
 */

/**
 * @param {object[]} rows
 * @returns {{
 *   usQty: number,
 *   cnQty: number,
 *   cnFactoryQty: number,
 *   usWarehouses: object[],
 *   sellableUs: boolean,
 *   known: boolean,
 * }}
 */
export function summarizeCjVidStock(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    return { usQty: 0, cnQty: 0, cnFactoryQty: 0, usWarehouses: [], sellableUs: false, known: false };
  }
  let usQty = 0;
  let cnQty = 0;
  let cnFactoryQty = 0;
  const usWarehouses = [];

  for (const row of list) {
    const cc = String(row?.countryCode || "").toUpperCase();
    const cjInv = Number(row?.cjInventoryNum);
    const total = Number(row?.totalInventoryNum ?? row?.storageNum);
    const factory = Number(row?.factoryInventoryNum);
    const stockRows = Array.isArray(row?.stock) ? row.stock : [];
    const stockInv = stockRows.reduce((sum, s) => sum + (Number(s?.inventory) || 0), 0);
    const stockFactory = stockRows.reduce((sum, s) => sum + (Number(s?.factoryInventory) || 0), 0);

    if (cc === "US") {
      const qty = Math.max(
        Number.isFinite(cjInv) && cjInv > 0 ? Math.trunc(cjInv) : 0,
        stockInv > 0 ? Math.trunc(stockInv) : 0,
        Number.isFinite(total) && total > 0 && stockInv === 0 && !(Number.isFinite(cjInv) && cjInv === 0)
          ? Math.trunc(total)
          : 0,
      );
      // Explicit cjInventoryNum 0 + stock inventory 0 → US empty even if total mirrors factory elsewhere.
      const explicitEmpty =
        (Number.isFinite(cjInv) && cjInv === 0) && stockInv === 0;
      const usRowQty = explicitEmpty ? 0 : qty;
      usQty += usRowQty;
      usWarehouses.push({
        areaId: row.areaId != null ? String(row.areaId) : null,
        areaEn: row.areaEn || null,
        countryCode: "US",
        qty: usRowQty,
        cjInventoryNum: Number.isFinite(cjInv) ? cjInv : null,
        storageNum: Number.isFinite(total) ? total : null,
      });
    } else if (cc === "CN" || /china/i.test(String(row?.areaEn || ""))) {
      const factoryQty = Math.max(
        Number.isFinite(factory) && factory > 0 ? Math.trunc(factory) : 0,
        stockFactory > 0 ? Math.trunc(stockFactory) : 0,
      );
      const cjQty = Number.isFinite(cjInv) && cjInv > 0 ? Math.trunc(cjInv) : 0;
      cnFactoryQty += factoryQty;
      cnQty += Math.max(cjQty, factoryQty);
    }
  }

  return {
    usQty,
    cnQty,
    cnFactoryQty,
    usWarehouses,
    sellableUs: usQty > 0,
    known: true,
  };
}

/** Prefer Jewel / non-VIP methods with real cents. */
export function pickCredibleLogistic(options) {
  const list = Array.isArray(options) ? options : [];
  return (
    list.find((row) => /jewel/i.test(String(row.method || ""))) ||
    list.find((row) => Number(row.cents) >= 100 && !/vip/i.test(String(row.method || ""))) ||
    list.find((row) => Number(row.cents) > 0) ||
    null
  );
}
