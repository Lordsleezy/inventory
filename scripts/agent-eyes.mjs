#!/usr/bin/env node
/**
 * Mobile Floor eyes for Cursor Cloud Agents.
 *
 * Reads FLOOR_AGENT_USERNAME, FLOOR_AGENT_EMAIL, and FLOOR_AGENT_PASSWORD
 * from the environment (Cloud Agent secrets). Signs into the phone UI,
 * screenshots the named tabs, writes them under /opt/cursor/artifacts/agent-eyes/,
 * then signs out.
 *
 *   npx --yes -p playwright@1.66.0 node scripts/agent-eyes.mjs --path receive
 *   npx --yes -p playwright@1.66.0 node scripts/agent-eyes.mjs --path receive,orders
 *   npx --yes -p playwright@1.66.0 node scripts/agent-eyes.mjs --path item --sku 11123
 *
 * https://inventoryobi.netlify.app is the functions host and has no login screen.
 * The UI is https://admin.openboxindustries.com.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PLAYWRIGHT = '1.66.0';
const UI = 'https://admin.openboxindustries.com';
const OUT = '/opt/cursor/artifacts/agent-eyes';
const VIEWPORT = { width: 390, height: 844 };
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

const TABS = {
  inventory: 'Inventory',
  receive: 'Receive',
  register: 'Register',
  orders: 'Orders',
  returns: 'Returns',
  locations: 'Locations',
  more: 'More',
  settings: 'Settings',
};

function argValue(name) {
  const i = process.argv.indexOf(name);
  if (i === -1 || i + 1 >= process.argv.length) return '';
  return process.argv[i + 1];
}

function missingEnv() {
  const missing = [];
  if (!(process.env.FLOOR_AGENT_EMAIL || process.env.FLOOR_AGENT_USERNAME || '').trim()) {
    missing.push('FLOOR_AGENT_EMAIL or FLOOR_AGENT_USERNAME');
  }
  if (!(process.env.FLOOR_AGENT_PASSWORD || '').trim()) missing.push('FLOOR_AGENT_PASSWORD');
  return missing;
}

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    process.stderr.write(
      `Playwright is not in this process. On the cloud VM run:\n  npx --yes -p playwright@${PLAYWRIGHT} node scripts/agent-eyes.mjs --path receive\n`,
    );
    process.exit(1);
  }
}

async function shot(page, dir, name) {
  const file = join(dir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

async function openTab(page, label) {
  const tab = page.locator('nav[aria-label="App"] button', { hasText: label });
  await tab.first().click({ timeout: 20000 });
  await page.waitForTimeout(1200);
}

async function openPath(page, name, sku) {
  if (name === 'item') {
    await openTab(page, 'Inventory');
    if (sku) {
      const hit = page.getByText(sku, { exact: false }).first();
      if (await hit.count()) await hit.click({ timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(800);
    }
    return;
  }
  if (name === 'settings') {
    await openSettings(page);
    await page.waitForTimeout(600);
    return;
  }
  const label = TABS[name];
  if (!label) throw new Error(`Unknown path "${name}". Use receive, orders, inventory, item, locations, more, or settings.`);
  await openTab(page, label);
}

async function fieldsMatch(page, login, password) {
  return page.evaluate((lens) => {
    const user = document.querySelector('input[autocomplete="username"]');
    const pass = document.querySelector('input[autocomplete="current-password"]');
    return !!user && !!pass && user.value.length === lens.user && pass.value.length === lens.pass;
  }, { user: login.length, pass: password.length });
}

/**
 * The admin app rewrites a bare URL to ?page=home with history.replaceState
 * on first paint. Filling before that finishes remounts the form empty, so
 * Sign in never runs and the shot stays on the login screen.
 */
async function signIn(page, login, password) {
  const user = page.locator('input[autocomplete="username"]');
  const pass = page.locator('input[autocomplete="current-password"]');
  await user.waitFor({ timeout: 30000 });
  await page.waitForURL(/[?&]page=/, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(400);
  for (let attempt = 0; attempt < 3; attempt++) {
    await user.waitFor({ timeout: 10000 });
    await user.fill(login);
    await pass.fill(password);
    const stuck = await page.waitForFunction((lens) => {
      const userEl = document.querySelector('input[autocomplete="username"]');
      const passEl = document.querySelector('input[autocomplete="current-password"]');
      return !!userEl && !!passEl && userEl.value.length === lens.user && passEl.value.length === lens.pass;
    }, { user: login.length, pass: password.length }, { timeout: 2000 }).then(() => true).catch(() => false);
    if (!stuck) continue;
    await page.waitForTimeout(300);
    if (!(await fieldsMatch(page, login, password))) continue;
    await page.getByRole('button', { name: 'Sign in' }).click();
    return;
  }
  throw new Error('Login form reset before Sign in. The admin URL was still settling.');
}

/** Camera scan covers the tab bar. This VM has no camera, so Close lands on the screen under it. */
async function dismissBlockers(page) {
  for (let i = 0; i < 4; i++) {
    const dialog = page.locator('[role="dialog"]');
    if (!(await dialog.count())) return;
    const close = dialog.getByRole('button', { name: 'Close' }).first();
    if (await close.count()) await close.click({ timeout: 4000 }).catch(() => {});
    else await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(400);
  }
}

async function settleView(page) {
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.waitForFunction(
    () => !document.body.innerText.includes('Loading…'),
    null,
    { timeout: 12000 },
  ).catch(() => {});
}

/** Managers keep Settings under More → Other. Associates may have a Settings tab. */
async function openSettings(page) {
  const settingsTab = page.locator('nav[aria-label="App"] button', { hasText: 'Settings' });
  if (await settingsTab.count()) {
    await settingsTab.first().click({ timeout: 10000 });
    return;
  }
  const more = page.locator('nav[aria-label="App"] button', { hasText: 'More' });
  if (await more.count()) await more.first().click({ timeout: 10000 });
  await page.waitForTimeout(400);
  const row = (label) => page.locator('button.app-more-link').filter({ hasText: label });
  let settings = row('Settings');
  if (!(await settings.count())) {
    await row('Other').click({ timeout: 10000 });
    await page.waitForTimeout(400);
    settings = row('Settings');
  }
  await settings.click({ timeout: 15000 });
}

async function signOut(page) {
  await dismissBlockers(page);
  await openSettings(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click({ timeout: 15000 });
  await page.getByRole('button', { name: 'Sign in' }).waitFor({ timeout: 20000 });
}

async function main() {
  const missing = missingEnv();
  if (missing.length) {
    process.stderr.write(`Missing ${missing.join(' and ')}. Cloud Agents receive these when the agent starts.\n`);
    process.exit(1);
  }
  const login = (process.env.FLOOR_AGENT_EMAIL || process.env.FLOOR_AGENT_USERNAME).trim();
  const password = process.env.FLOOR_AGENT_PASSWORD.trim();
  const base = (argValue('--url') || process.env.FLOOR_EYES_URL || UI).replace(/\/$/, '');
  const names = (argValue('--path') || 'receive').split(',').map((s) => s.trim()).filter(Boolean);
  const sku = argValue('--sku');
  const dir = argValue('--out') || OUT;
  mkdirSync(dir, { recursive: true });

  const { chromium, devices } = await loadPlaywright();
  const pixel = devices['Pixel 7'] || {};
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `Chromium did not launch (${message.split('\n')[0]}).\nInstall it once in the cloud environment:\n  npx --yes playwright@${PLAYWRIGHT} install --with-deps chromium\n`,
    );
    process.exit(1);
  }

  const result = {
    ok: false,
    url: base,
    viewport: VIEWPORT,
    shell: 'unknown',
    paths: names,
    shots: [],
    signedOut: false,
  };
  const context = await browser.newContext({
    ...pixel,
    viewport: VIEWPORT,
    deviceScaleFactor: pixel.deviceScaleFactor || 2,
    isMobile: true,
    hasTouch: true,
    userAgent: ANDROID_UA,
  });
  await context.addInitScript(() => {
    const orig = window.matchMedia.bind(window);
    const fake = (matches, media) => ({
      matches,
      media,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return false; },
    });
    window.matchMedia = (query) => {
      const q = String(query);
      if (q.includes('pointer') && q.includes('coarse')) return fake(true, q);
      if (q.includes('pointer') && q.includes('fine')) return fake(false, q);
      return orig(query);
    };
  });
  const page = await context.newPage();
  try {
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await signIn(page, login, password);

    const receive = page.locator('nav[aria-label="App"] button', { hasText: 'Receive' });
    const blocked = page.getByRole('heading', { name: 'Access unavailable' });
    await Promise.race([
      receive.waitFor({ timeout: 45000 }),
      blocked.waitFor({ timeout: 45000 }),
    ]);
    if (await blocked.count()) {
      result.shots.push(await shot(page, dir, 'access-unavailable'));
      throw new Error('Signed in, but this account is not attached to the store.');
    }
    result.shell = 'phone';
    await settleView(page);
    result.shots.push(await shot(page, dir, 'home'));

    for (const name of names) {
      await openPath(page, name, sku);
      await dismissBlockers(page);
      if (name === 'receive') {
        await page.getByRole('heading', { name: 'Receive' }).waitFor({ timeout: 15000 });
      }
      await settleView(page);
      result.shots.push(await shot(page, dir, name.replace(/[^a-z0-9-]+/gi, '-')));
    }

    await signOut(page);
    result.signedOut = true;
    result.ok = true;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    try { result.shots.push(await shot(page, dir, 'error')); } catch { /* page may be gone */ }
    try {
      if (!result.signedOut) await signOut(page).then(() => { result.signedOut = true; });
    } catch { /* leave the session; the next run signs in again */ }
    throw error;
  } finally {
    writeFileSync(join(dir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
