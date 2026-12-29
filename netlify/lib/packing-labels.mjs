/** Pick the single cheapest Pirate Ship rate. Packers never see the other rates. */
export function cheapestRate(rates) {
  const valid = (rates || [])
    .map((rate) => ({
      carrier: String(rate.carrier || "").trim(),
      service: String(rate.service || "").trim(),
      cents: Math.round(Number(rate.cents)),
    }))
    .filter((rate) => rate.service && Number.isInteger(rate.cents) && rate.cents > 0);
  if (!valid.length) return null;
  valid.sort((a, b) => a.cents - b.cents || a.service.localeCompare(b.service));
  return valid[0];
}

export function workerOnline(worker, now = Date.now()) {
  if (!worker?.last_seen_at) return false;
  const seen = Date.parse(worker.last_seen_at);
  return Number.isFinite(seen) && now - seen < 90_000 && worker.status === "online";
}

export function packageReady(body) {
  const weight = Number(body.weight_lb);
  const length = Number(body.length_in);
  const width = Number(body.width_in);
  const height = Number(body.height_in);
  if (![weight, length, width, height].every((n) => Number.isFinite(n) && n > 0)) return null;
  return { weight_lb: weight, length_in: length, width_in: width, height_in: height };
}
