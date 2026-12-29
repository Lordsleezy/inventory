/**
 * Label computer worker. Stays logged into Pirate Ship and buys only the
 * cheapest rate Floor asks for. Packers never open this browser.
 *
 * Credentials stay in a local file on the label computer, not in Floor.
 *
 *   PACKING_STORE_ID=... PACKING_WORKER_SECRET=... \
 *   PIRATESHIP_EMAIL=... PIRATESHIP_PASSWORD=... \
 *   node scripts/shipping-label-worker.mjs
 */
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const base = (process.env.FLOOR_FUNCTIONS_URL || "https://inventoryobi.netlify.app").replace(/\/$/, "");
const storeId = process.env.PACKING_STORE_ID || "";
const secret = process.env.PACKING_WORKER_SECRET || "";
const email = process.env.PIRATESHIP_EMAIL || "";
const password = process.env.PIRATESHIP_PASSWORD || "";
const profileDir = process.env.PIRATESHIP_PROFILE || "/var/lib/shipping-label-worker";

if (!storeId || !secret || !email || !password) {
  console.error("Set PACKING_STORE_ID, PACKING_WORKER_SECRET, PIRATESHIP_EMAIL, and PIRATESHIP_PASSWORD.");
  process.exit(1);
}

async function api(action, extra = {}) {
  const res = await fetch(`${base}/.netlify/functions/packing-labels`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action, store_id: storeId, ...extra }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `worker ${action} failed`);
  return body;
}

async function ensureLogin(page) {
  await page.goto("https://ship.pirateship.com/ship", { waitUntil: "domcontentloaded" });
  const passwordBox = page.locator('input[type="password"]').first();
  if (!(await passwordBox.count()) || !(await passwordBox.isVisible().catch(() => false))) return;
  const emailBox = page.locator('input[type="email"], input[name="email"], input[autocomplete="username"]').first();
  await emailBox.fill(email);
  await passwordBox.fill(password);
  await page.getByRole("button", { name: /log in|sign in/i }).first().click();
  await page.waitForTimeout(2500);
  if (await page.locator('input[type="password"]').first().isVisible().catch(() => false)) {
    throw new Error("needs_login");
  }
}

function moneyToCents(text) {
  const match = String(text).replace(/,/g, "").match(/\$?\s*(\d+)(?:\.(\d{2}))?/);
  if (!match) return null;
  return Number(match[1]) * 100 + Number(match[2] || "0");
}

async function readRates(page) {
  const text = await page.locator("body").innerText();
  const rates = [];
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const cents = moneyToCents(lines[i]);
    if (cents == null || cents < 100) continue;
    const service = lines[i - 1] || lines[i];
    if (!/[a-z]/i.test(service)) continue;
    rates.push({
      carrier: /ups/i.test(service) ? "UPS" : /fedex/i.test(service) ? "FedEx" : "USPS",
      service: service.slice(0, 80),
      cents,
    });
  }
  return rates;
}

async function fillShipment(page, order, job) {
  await ensureLogin(page);
  await page.goto("https://ship.pirateship.com/ship", { waitUntil: "domcontentloaded" });
  await ensureLogin(page);
  const fill = async (label, value) => {
    const field = page.getByLabel(label, { exact: false }).first();
    if (await field.count()) await field.fill(String(value));
  };
  await fill("Name", order.buyer_name || "");
  await fill("Address", order.ship_line1 || "");
  await fill("City", order.ship_city || "");
  await fill("State", order.ship_region || "");
  await fill("Zip", order.ship_postal || "");
  await fill("Weight", job.weight_lb);
  await fill("Length", job.length_in);
  await fill("Width", job.width_in);
  await fill("Height", job.height_in);
  const rateButton = page.getByRole("button", { name: /get rates|see rates|continue/i }).first();
  if (await rateButton.count()) await rateButton.click();
  await page.waitForTimeout(4000);
}

async function cheapestOnPage(page) {
  const rates = await readRates(page);
  rates.sort((a, b) => a.cents - b.cents);
  if (!rates.length) throw new Error("Pirate Ship returned no rates.");
  return rates[0];
}

async function downloadLabel(page) {
  const downloadPromise = page.waitForEvent("download", { timeout: 15000 }).catch(() => null);
  const print = page.getByRole("button", { name: /print|download/i }).first();
  if (await print.count()) await print.click();
  const download = await downloadPromise;
  if (!download) return null;
  const path = await download.path();
  if (!path) return null;
  const { readFile } = await import("node:fs/promises");
  return (await readFile(path)).toString("base64");
}

async function runJob(page, job, order) {
  await fillShipment(page, order, job);
  const rate = await cheapestOnPage(page);
  if (job.status !== "buying") {
    await api("worker_quoted", { job_id: job.id, ...rate });
    return;
  }
  if (job.cheapest_cents != null && rate.cents !== job.cheapest_cents) {
    throw new Error("The cheapest Pirate Ship price changed. Get the label again.");
  }
  const buy = page.getByRole("button", { name: /buy|purchase|print label/i }).first();
  if (!(await buy.count())) throw new Error("Pirate Ship buy button was not found.");
  await buy.click();
  await page.waitForTimeout(5000);
  const body = await page.locator("body").innerText();
  const tracking = (body.match(/\b9\d{15,21}\b/) || [])[0];
  if (!tracking) throw new Error("Pirate Ship did not show a tracking number.");
  const label = await downloadLabel(page);
  await api("worker_bought", {
    job_id: job.id,
    carrier: rate.carrier,
    cents: rate.cents,
    tracking,
    label_base64: label,
  });
}

await mkdir(profileDir, { recursive: true });
const context = await chromium.launchPersistentContext(profileDir, { headless: true });
const page = context.pages()[0] || await context.newPage();
console.log("Shipping label worker started.");
let currentJob = null;

for (;;) {
  try {
    await ensureLogin(page);
    await api("worker_heartbeat", { status: "online", detail: "Pirate Ship session is ready" });
    const claimed = await api("worker_claim");
    currentJob = claimed.job || null;
    if (claimed.job) await runJob(page, claimed.job, claimed.order || {});
    currentJob = null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const needsLogin = /needs_login|log in|sign in/i.test(message);
    if (currentJob?.id) {
      await api("worker_failed", { job_id: currentJob.id, error: message }).catch(() => {});
      currentJob = null;
    }
    await api("worker_heartbeat", {
      status: needsLogin ? "needs_login" : "online",
      detail: message.slice(0, 200),
    }).catch(() => {});
    console.error(message);
  }
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
