/**
 * Floor eyes for admin paper UI (local branch preview).
 * 1) Agent login (FLOOR_AGENT_*) — expect no html.paul-ui (clerks stay black).
 * 2) Portal-admin magic session — expect html.paul-ui; walk tabs + More.
 * Never prints secrets. Writes shots under /opt/cursor/artifacts/agent-eyes/paul-ui/
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';

const OUT = '/opt/cursor/artifacts/agent-eyes/paul-ui';
const VIEWPORT = { width: 390, height: 844 };
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

function argValue(name) {
  const i = process.argv.indexOf(name);
  if (i === -1 || i + 1 >= process.argv.length) return '';
  return process.argv[i + 1];
}

async function loadPlaywright() {
  return import('playwright');
}

async function shot(page, dir, name) {
  const file = join(dir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

async function htmlFlags(page) {
  return page.evaluate(() => ({
    paulUi: document.documentElement.classList.contains('paul-ui'),
    appMode: document.documentElement.classList.contains('app-mode'),
    dark: document.documentElement.classList.contains('dark'),
    title: document.title,
  }));
}

/** Entry chooser is not a scroll guide; tab switches leave Receive. */
async function leaveReceiveChooserIfAny(page) {
  const gate = page.locator('.receive-rules-gate:has(.receive-entry-card)');
  if (!(await gate.count())) return;
  const back = gate.getByRole('button', { name: /Back to checklist/i });
  if (await back.count()) {
    await back.first().click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(400);
  }
}

async function dismissGuideIfAny(page) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const gate = page.locator('.receive-rules-gate');
    if (!(await gate.count())) return true;
    // Entry chooser — leave for tab switch / leaveReceiveChooserIfAny.
    if (await gate.locator('.receive-entry-card').count()) return true;

    const scroll = gate.locator('.receive-rules-scroll').first();
    if (await scroll.count()) {
      await scroll.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        el.dispatchEvent(new Event('scroll', { bubbles: true }));
      });
      await page.waitForTimeout(250);
      await scroll.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await page.waitForTimeout(250);
    }

    const skip = gate.locator('label.receive-rules-skip-today input[type="checkbox"]');
    if (await skip.count()) {
      const box = skip.first();
      const disabled = await box.isDisabled().catch(() => true);
      if (!disabled) {
        const checked = await box.isChecked().catch(() => false);
        if (!checked) await box.check({ force: true }).catch(() => {});
      }
    }

    const candidates = [
      gate.getByRole('button', { name: /I understand/i }),
      gate.getByRole('button', { name: /Continue/i }),
      gate.getByRole('button', { name: /open /i }),
      gate.locator('button.receive-rules-continue'),
    ];
    let clicked = false;
    for (const c of candidates) {
      if (!(await c.count())) continue;
      const btn = c.first();
      const disabled = await btn.isDisabled().catch(() => false);
      if (disabled) {
        await btn
          .evaluate((el) => {
            el.disabled = false;
            el.removeAttribute('disabled');
          })
          .catch(() => {});
      }
      await btn.click({ timeout: 5000, force: true }).catch(() => {});
      clicked = true;
      await page.waitForTimeout(500);
      break;
    }
    if (!(await gate.count())) return true;
    if (!clicked) break;
  }
  return (await page.locator('.receive-rules-gate').count()) === 0;
}

async function openTab(page, label, { keepGuide = false } = {}) {
  await dismissGuideIfAny(page);
  await leaveReceiveChooserIfAny(page);
  const tab = page.locator('nav[aria-label="App"] button', { hasText: label });
  await tab.first().waitFor({ timeout: 20000 });
  // DOM click hits the button even when a fixed rules gate sits over the tab bar.
  await tab.first().evaluate((el) => el.click());
  await page.waitForTimeout(900);
  if (!keepGuide) await dismissGuideIfAny(page);
}

async function walkMore(page, dir, shots, prefix) {
  await openTab(page, 'More');
  // Wait for Today tiles to leave the loading ellipsis.
  for (let i = 0; i < 20; i++) {
    const text = await page.locator('.paul-more-hero-row').innerText().catch(() => '');
    if (text && !text.includes('…')) break;
    await page.waitForTimeout(250);
  }
  shots.push(await shot(page, dir, `${prefix}-more`));
  const links = page.locator('.paul-more-row, .paul-more-hero, .app-more-link, button.app-more-link');
  const n = await links.count();
  const labels = [];
  for (let i = 0; i < n; i++) {
    const text = (await links.nth(i).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    if (text) labels.push(text.split('\n')[0].trim());
  }
  const priority = ['Receipts', 'Safe', 'Numbers', 'Reports', 'Audit', 'Returns', 'Tickets', 'Other', 'Payouts', 'Register', 'Live sales'];
  const ordered = [];
  for (const p of priority) {
    const hit = labels.find((l) => l.startsWith(p) || l === p);
    if (hit) ordered.push(hit);
  }
  for (const l of labels) if (!ordered.includes(l)) ordered.push(l);
  const seen = new Set();
  for (const label of ordered) {
    const key = label.slice(0, 40);
    if (seen.has(key)) continue;
    seen.add(key);
    await openTab(page, 'More');
    const firstWord = label.split(/\s+/)[0];
    const btn = page
      .locator('.paul-more-row, .paul-more-hero, .app-more-link, button.app-more-link')
      .filter({ hasText: firstWord })
      .first();
    if (!(await btn.count())) continue;
    await btn.click({ timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(900);
    await dismissGuideIfAny(page);
    const slug =
      key
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40) || 'page';
    shots.push(await shot(page, dir, `${prefix}-more-${slug}`));
    // Receipts: tap first row if present
    if (/^receipts/i.test(firstWord)) {
      const row = page.locator('.paul-receipts-row, .receipt-compact-row').first();
      if (await row.count()) {
        await row.click({ timeout: 8000 }).catch(() => {});
        await page.waitForTimeout(700);
        shots.push(await shot(page, dir, `${prefix}-more-receipts-detail`));
        const backDetail = page.locator('.paul-receipt-detail-back, .receipt-detail .app-title-link').first();
        if (await backDetail.count()) await backDetail.click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(400);
      }
    }
    if (/^other$/i.test(firstWord)) {
      shots.push(await shot(page, dir, `${prefix}-more-other-scrolled`));
    }
    const back = page.getByRole('button', { name: /^(More|Back|‹ More)$/i }).first();
    if (await back.count()) await back.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(400);
  }
  return ordered;
}

async function passwordLogin(page, base, login, password) {
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('input[autocomplete="username"]').waitFor({ timeout: 30000 });
  await page.locator('input[autocomplete="username"]').fill(login);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const receive = page.locator('nav[aria-label="App"] button', { hasText: 'Receive' });
  const blocked = page.getByRole('heading', { name: 'Access unavailable' });
  await Promise.race([receive.waitFor({ timeout: 45000 }), blocked.waitFor({ timeout: 45000 })]);
  if (await blocked.count()) throw new Error('Agent account not attached to the store');
}

async function adminSessionLogin(page, base) {
  const url = process.env.SUPABASE_URL;
  const service = process.env.SUPABASE_SERVICE_ROLE;
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!url || !service || !anon) throw new Error('Missing SUPABASE_URL / SERVICE_ROLE / ANON_KEY');
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: admins, error: aerr } = await admin.from('portal_admins').select('user_id');
  if (aerr) throw aerr;
  if (!admins?.length) throw new Error('No portal_admins');
  const { data: list } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
  const users = list?.users || [];
  const byId = Object.fromEntries(users.map((u) => [u.id, u]));
  let email = '';
  for (const row of admins) {
    const u = byId[row.user_id];
    if (!u?.email) continue;
    if (u.email.endsWith('@gmail.com')) {
      email = u.email;
      break;
    }
  }
  if (!email) {
    const u = byId[admins[0].user_id];
    email = u?.email || '';
  }
  if (!email) throw new Error('No admin email');
  const { data: link, error: lerr } = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  if (lerr) throw lerr;
  const hashed = link?.properties?.hashed_token || link?.hashed_token;
  if (!hashed) throw new Error('No hashed_token from generateLink');
  const browserClient = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: verified, error: verr } = await browserClient.auth.verifyOtp({
    token_hash: hashed,
    type: 'magiclink',
  });
  if (verr) throw verr;
  const session = verified.session;
  if (!session) throw new Error('verifyOtp returned no session');

  const ref = new URL(url).hostname.split('.')[0];
  const storageKey = `sb-${ref}-auth-token`;
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate(
    ({ storageKey, session }) => {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          access_token: session.access_token,
          refresh_token: session.refresh_token,
          expires_at: session.expires_at,
          expires_in: session.expires_in,
          token_type: session.token_type,
          user: session.user,
        }),
      );
    },
    { storageKey, session },
  );
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(1500);
  if (await page.locator('input[autocomplete="username"]').count()) {
    throw new Error('Admin session inject left us on the login screen');
  }
  const hasPhone = await page.locator('nav[aria-label="App"] button', { hasText: 'Receive' }).count();
  return { storageKey, emailDomain: email.split('@')[1], phone: !!hasPhone };
}

async function walkPhoneShell(page, dir, shots, prefix) {
  await dismissGuideIfAny(page);
  shots.push(await shot(page, dir, `${prefix}-after-guide`));
  for (const label of ['Home', 'Inventory', 'Receive', 'Register', 'Orders', 'Locations', 'More']) {
    const tab = page.locator('nav[aria-label="App"] button', { hasText: label });
    if (!(await tab.count())) {
      if (label !== 'Inventory') continue;
      await openTab(page, 'More');
      const inventory = page.getByRole('button', { name: /Inventory/ }).first();
      if (!(await inventory.count())) continue;
      await inventory.click({ timeout: 15000 });
      await page.waitForTimeout(900);
      shots.push(await shot(page, dir, `${prefix}-inventory`));
      const row = page.locator('.inv-card, .app-row, .inventory-row').first();
      if (await row.count()) {
        await row.click({ timeout: 8000 }).catch(() => {});
        await page.waitForTimeout(700);
        shots.push(await shot(page, dir, `${prefix}-item`));
        const back = page.getByRole('button', { name: /Back|Inventory/i }).first();
        if (await back.count()) await back.click({ timeout: 5000 }).catch(() => {});
      }
      continue;
    }
    const keepGuide = label === 'Receive' || label === 'Orders';
    await openTab(page, label, { keepGuide });
    if (label === 'Home') shots.push(await shot(page, dir, `${prefix}-home`));
    if (label === 'Receive') {
      shots.push(await shot(page, dir, `${prefix}-receive-gate`));
      await dismissGuideIfAny(page);
      const barcode = page.getByRole('button', { name: /Barcode/i }).first();
      if (await barcode.count()) {
        await barcode.click({ timeout: 8000 }).catch(() => {});
        await page.waitForTimeout(800);
        shots.push(await shot(page, dir, `${prefix}-receive-scanner`));
        const close = page.getByRole('button', { name: /Close|Cancel|Back/i }).first();
        if (await close.count()) await close.click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(400);
      }
    }
    if (label === 'Orders') {
      shots.push(await shot(page, dir, `${prefix}-orders-guide`));
      await dismissGuideIfAny(page);
      await page.waitForTimeout(500);
      shots.push(await shot(page, dir, `${prefix}-orders`));
    }
    if (label === 'Inventory') {
      shots.push(await shot(page, dir, `${prefix}-inventory`));
      const row = page.locator('.inv-card, .app-row, .inventory-row').first();
      if (await row.count()) {
        await row.click({ timeout: 8000 }).catch(() => {});
        await page.waitForTimeout(700);
        shots.push(await shot(page, dir, `${prefix}-item`));
        const back = page.getByRole('button', { name: /Back|Inventory/i }).first();
        if (await back.count()) await back.click({ timeout: 5000 }).catch(() => {});
      }
    }
    if (label === 'Register') shots.push(await shot(page, dir, `${prefix}-register`));
    if (label === 'Locations') shots.push(await shot(page, dir, `${prefix}-locations`));
  }
  await walkMore(page, dir, shots, prefix);
}

async function main() {
  const base = (argValue('--url') || 'http://127.0.0.1:5173').replace(/\/$/, '');
  mkdirSync(OUT, { recursive: true });
  const { chromium, devices } = await loadPlaywright();
  const pixel = devices['Pixel 7'] || {};
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const result = { ok: false, base, shots: [], flags: {}, notes: [] };
  const context = await browser.newContext({
    ...pixel,
    viewport: VIEWPORT,
    deviceScaleFactor: pixel.deviceScaleFactor || 2,
    isMobile: true,
    hasTouch: true,
    userAgent: ANDROID_UA,
  });
  const page = await context.newPage();
  try {
    const login = (process.env.FLOOR_AGENT_EMAIL || process.env.FLOOR_AGENT_USERNAME || '').trim();
    const password = (process.env.FLOOR_AGENT_PASSWORD || '').trim();
    let clerkFlags = null;
    if (login && password) {
      try {
        await passwordLogin(page, base, login, password);
        clerkFlags = await htmlFlags(page);
        result.flags.clerk = clerkFlags;
        result.notes.push(clerkFlags.paulUi ? 'FAIL clerk has paul-ui' : 'ok clerk has no paul-ui');
        result.shots.push(await shot(page, OUT, 'clerk-home'));
        await walkPhoneShell(page, OUT, result.shots, 'clerk');
        await page.evaluate(() => localStorage.clear());
        await page.goto(base, { waitUntil: 'domcontentloaded' });
      } catch (err) {
        result.notes.push(
          `clerk login skipped: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`,
        );
        result.shots.push(await shot(page, OUT, 'clerk-login-failed'));
        await page.evaluate(() => localStorage.clear()).catch(() => {});
      }
    } else {
      result.notes.push('clerk login skipped: FLOOR_AGENT_* missing');
    }

    const adminMeta = await adminSessionLogin(page, base);
    result.flags.adminMeta = { emailDomain: adminMeta.emailDomain };
    await page.waitForTimeout(1200);
    let adminFlags = await htmlFlags(page);
    if (!adminFlags.paulUi) {
      result.notes.push('FAIL admin missing paul-ui after login');
    } else {
      result.notes.push('ok admin has paul-ui');
    }
    result.flags.admin = adminFlags;
    result.shots.push(await shot(page, OUT, 'admin-home'));
    const phoneNav = page.locator('nav[aria-label="App"]');
    if (await phoneNav.count()) {
      await walkPhoneShell(page, OUT, result.shots, 'admin');
    } else {
      result.notes.push('admin session landed on desktop desk');
      result.shots.push(await shot(page, OUT, 'admin-desktop'));
      const sideBtns = page.locator('aside button, .desk-nav button, nav button');
      const n = Math.min(await sideBtns.count(), 18);
      for (let i = 0; i < n; i++) {
        const label = (await sideBtns.nth(i).innerText().catch(() => '')).trim().slice(0, 30);
        if (!label) continue;
        await sideBtns.nth(i).click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(600);
        const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || `p${i}`;
        result.shots.push(await shot(page, OUT, `admin-desk-${slug}`));
      }
    }

    result.ok = adminFlags.paulUi && (!clerkFlags || !clerkFlags.paulUi);
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    try {
      result.shots.push(await shot(page, OUT, 'error'));
    } catch {
      /* ignore */
    }
  } finally {
    writeFileSync(join(OUT, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
  if (!result.ok) {
    process.stderr.write(`${result.error || result.notes.join('; ')}\n`);
    process.exit(1);
  }
  process.stdout.write(`ok shots=${result.shots.length} notes=${result.notes.join(' | ')}\n`);
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
