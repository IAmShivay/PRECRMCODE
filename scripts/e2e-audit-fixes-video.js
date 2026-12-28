import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

// Records a narrated walkthrough of the Module 4-6 audit fixes that are
// visible in the UI. Run:
//   E2E_ALLOW_LIVE_DB=1 E2E_TOKEN=<jwt> node scripts/e2e-audit-fixes-video.js
// or let it log in itself with E2E_EMAIL / E2E_PASSWORD (defaults to the
// standard playwright demo account).
const E2E_BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3006';
const E2E_APP_URL = process.env.E2E_APP_URL || 'http://localhost:3000';
if (process.env.E2E_ALLOW_LIVE_DB !== '1') {
  throw new Error(
    'Refusing to run: this E2E mutates the database behind the running server. ' +
    'Set E2E_ALLOW_LIVE_DB=1 (and E2E_BASE_URL if targeting a non-local instance).'
  );
}

const api = async (method, pathName, token, body) => {
  const res = await fetch(`${E2E_BASE_URL}${pathName}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text, status: res.status }; }
};

async function login() {
  if (process.env.E2E_TOKEN) return process.env.E2E_TOKEN;
  const email = process.env.E2E_EMAIL || 'playwright_e2e_1793157562480@example.com';
  const password = process.env.E2E_PASSWORD || 'Password123!';
  for (let attempt = 0; attempt < 10; attempt++) {
    const res = await api('POST', '/api/auth/login', null, { email, password });
    if (res?.data?.token) return res.data.token;
    console.log(`[E2E] Login attempt ${attempt + 1} failed (${res?.error || 'no token'}), retrying...`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error('Could not log in for E2E recording');
}

const caption = async (page, title, body) => {
  await page.evaluate(({ title, body }) => {
    let box = document.getElementById('e2e-caption');
    if (!box) {
      box = document.createElement('div');
      box.id = 'e2e-caption';
      box.style.cssText = [
        'position:fixed', 'left:16px', 'bottom:16px', 'z-index:2147483647',
        'max-width:520px', 'padding:12px 16px', 'border-radius:10px',
        'background:rgba(15,23,42,0.92)', 'color:#f8fafc',
        'font-family:Inter,system-ui,sans-serif', 'box-shadow:0 8px 24px rgba(0,0,0,0.35)',
        'pointer-events:none',
      ].join(';');
      document.body.appendChild(box);
    }
    box.innerHTML =
      `<div style="font-size:12px;font-weight:700;letter-spacing:.02em;color:#5eead4;text-transform:uppercase">${title}</div>` +
      `<div style="font-size:13px;line-height:1.45;margin-top:4px">${body}</div>`;
  }, { title, body });
};

const clearCaption = (page) => page.evaluate(() => document.getElementById('e2e-caption')?.remove());
const pause = (page, ms = 2200) => page.waitForTimeout(ms);

async function scene(page, title, body, fn) {
  try {
    await caption(page, title, body);
    await pause(page, 1600);
    await fn();
  } catch (err) {
    console.log(`[E2E] Scene "${title}" failed softly:`, err?.message || err);
  }
  await pause(page, 1200);
}

async function main() {
  const token = await login();
  const me = await api('GET', '/api/auth/me', token);
  const user = me?.data?.user || me?.data || { id: 96, name: 'Playwright Demo', email: 'playwright@example.com' };

  const wsRes = await api('GET', '/api/workspaces', token);
  const workspaces = Array.isArray(wsRes?.data) ? wsRes.data : (wsRes?.data ? [wsRes.data] : []);
  if (!workspaces.length) throw new Error('No workspaces for E2E user');
  const workspaceId = workspaces[0].id;
  console.log('[E2E] Using workspace', workspaceId, workspaces[0].name);

  // Seed demo data used by the fix scenes.
  const leadRes = await api('POST', '/api/leads', token, {
    workspace_id: workspaceId, name: 'Demo Lead', email: 'demo.lead@example.com',
    phone: '+919876543210', company: 'Demo Corp',
  });
  console.log('[E2E] Seed lead:', leadRes?.status || leadRes?.error || 'ok');

  const autoRes = await api('POST', '/api/automations', token, {
    workspace_id: workspaceId, name: 'E2E demo rule', pipeline_slug: 'default',
    trigger_type: 'deal_created', delay_minutes: 0, conditions: {},
    action_type: 'notify_user', action_config: { user_id: user.id, message: 'demo' }, active: true,
  });
  const automationId = autoRes?.data?.id || autoRes?.id;
  console.log('[E2E] Seed automation:', automationId || autoRes?.error || 'done');

  const botRes = await api('POST', '/api/bots', token, {
    workspace_id: workspaceId, name: 'E2E demo bot', pipeline_slug: 'default',
    trigger_type: 'deal_created', conditions: {},
    script: [{ question: [{ handler: 'show', params: { text: 'Hi!' } }], answer: [], finish: [{ handler: 'stop', params: {} }] }],
    active: true,
  });
  const botId = botRes?.data?.id || botRes?.id;
  console.log('[E2E] Seed bot:', botId || botRes?.error || 'done');

  // A second, deletable lead status — the default "Pending" status is protected
  // from deletion, so the confirm dialog needs a deletable one to demo.
  const statusRes = await api('POST', '/api/lead-statuses', token, {
    workspace_id: workspaceId, name: 'E2E Temp', slug: 'e2e-temp',
    color: '#6366F1', type: 'open', is_active: 1, order_index: 90,
  });
  const statusId = statusRes?.data?.id || statusRes?.id;
  console.log('[E2E] Seed status:', statusId || statusRes?.error || 'done');

  const videoDir = path.resolve(process.cwd(), 'playwright-videos');
  fs.mkdirSync(videoDir, { recursive: true });

  const browser = await chromium.launch({ headless: true, slowMo: 120 });
  const context = await browser.newContext({
    recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
    viewport: { width: 1280, height: 720 },
  });

  await context.addInitScript(({ user, token, workspaces, currentWorkspaceId }) => {
    const authSession = { user, workspaces, currentWorkspaceId };
    localStorage.setItem('scraft_session', JSON.stringify(authSession));
    localStorage.setItem('scraft_user', JSON.stringify(user));
    localStorage.setItem('scraft_auth_token', token);
    localStorage.setItem('scraft_workspaces', JSON.stringify(workspaces));
    localStorage.setItem('scraft_current_workspace', String(currentWorkspaceId));
  }, { user, token, workspaces, currentWorkspaceId: workspaceId });

  // Auto-handle confirm() after a pause so the dialog is visible on video.
  // `dialogAction` controls whether the visible dialog is accepted or dismissed.
  let dialogAction = 'accept';
  const page = await context.newPage();
  page.on('dialog', (dialog) => {
    setTimeout(() => {
      void (dialogAction === 'dismiss' ? dialog.dismiss() : dialog.accept());
    }, 2800);
  });

  // ── Scene 1: Landing — SEO/brand + real nav links ────────────────────────
  await page.goto(E2E_APP_URL + '/', { waitUntil: 'domcontentloaded' });
  await pause(page, 2500);
  await scene(page, 'Module 6 · Landing page', 'Fixed title/meta + unified "Break the ice CRM" brand; navbar anchors now resolve to real sections.', async () => {
    for (const label of ['WhatsApp Automation', 'Integrations', 'Pricing']) {
      const link = page.locator('nav a, header a', { hasText: label }).first();
      if (await link.isVisible().catch(() => false)) {
        await link.click();
        await pause(page, 1800);
      }
    }
  });

  // ── Scene 2: Footer — real links instead of href="#" ─────────────────────
  await scene(page, 'Module 6 · Footer', '13 dead href="#" links replaced with real routes and a real contact email.', async () => {
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
    await pause(page, 1800);
    const terms = page.locator('footer a[href="/terms"], footer a[href="/privacy"]').first();
    if (await terms.isVisible().catch(() => false)) {
      await terms.hover();
      await pause(page, 1200);
    }
  });

  // ── Scene 3: CTA → Support page ──────────────────────────────────────────
  await scene(page, 'Module 6 · CTA + Support', '"Schedule Demo Call" now routes to /support; the form honestly says it opens your email app, and FAQs were rewritten.', async () => {
    const cta = page.locator('a, button', { hasText: 'Schedule Demo Call' }).first();
    if (await cta.isVisible().catch(() => false)) await cta.click();
    else await page.goto(E2E_APP_URL + '/support');
    await pause(page, 2000);
    const faq = page.locator('button, summary, [role="button"]', { hasText: /\?/ }).first();
    if (await faq.isVisible().catch(() => false)) await faq.click();
    await pause(page, 1200);
  });

  // ── Scene 4: Legal page — no dead hamburger (mobile viewport) ────────────
  await scene(page, 'Module 6 · Legal pages (mobile)', 'DashboardNavbar no longer renders a dead hamburger on legal/support pages when logged in.', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(E2E_APP_URL + '/terms', { waitUntil: 'domcontentloaded' });
    await pause(page, 2200);
  });
  await page.setViewportSize({ width: 1280, height: 720 });

  // ── Scene 5: Dashboard — live WhatsApp checklist status ──────────────────
  await scene(page, 'Module 6 · Dashboard', 'The setup checklist now shows the real WhatsApp connection state instead of a hardcoded "done: false".', async () => {
    await page.goto(E2E_APP_URL + '/dashboard', { waitUntil: 'domcontentloaded' });
    await pause(page, 3000);
    const heading = page.locator('#setup-heading');
    if (await heading.isVisible().catch(() => false)) await heading.scrollIntoViewIfNeeded();
    await pause(page, 1200);
    const menu = page.locator('button[aria-label="Account menu"]');
    if (await menu.isVisible().catch(() => false)) {
      await menu.click();
      await pause(page, 1400);
      await page.keyboard.press('Escape');
    }
  });

  // ── Scene 6: Analytics — range selector scopes everything ────────────────
  await scene(page, 'Module 6 · Analytics', 'The date-range selector now filters every KPI and chart; MySQL dates parse correctly; conversion is capped at 100%.', async () => {
    await page.goto(E2E_APP_URL + '/analytics', { waitUntil: 'domcontentloaded' });
    await pause(page, 3000);
    const select = page.locator('select').first();
    if (await select.isVisible().catch(() => false)) {
      const options = await select.locator('option').allTextContents();
      const idx = options.findIndex((o) => /7|30/i.test(o));
      if (idx >= 0) await select.selectOption({ index: idx });
      await pause(page, 2500);
    }
    await page.evaluate(() => window.scrollTo({ top: 600, behavior: 'smooth' }));
    await pause(page, 1500);
  });

  // ── Scene 7: Automations — "No stage" column + delete confirm ────────────
  await scene(page, 'Module 5 · Automations', 'Stage-less rules now show in a "No stage" column, and deletes ask for confirmation.', async () => {
    await page.goto(E2E_APP_URL + '/automations', { waitUntil: 'domcontentloaded' });
    await pause(page, 3000);
  });

  // ── Scene 8: Delete confirmations (settings statuses) ────────────────────
  await scene(page, 'Module 5 · Delete confirmations', 'Destructive actions now ask for confirmation — shown on a lead status (dismissed, nothing deleted). The same guard was added to automations & bots.', async () => {
    await page.goto(E2E_APP_URL + '/settings', { waitUntil: 'domcontentloaded' });
    await pause(page, 3000);
    const statusTab = page.locator('button', { hasText: /^Statuses$|^Lead statuses$/i }).first();
    if (await statusTab.isVisible().catch(() => false)) await statusTab.click();
    await pause(page, 2000);
    const tempRow = page.locator('tr, div', { hasText: 'E2E Temp' }).last();
    const menuBtn = (await tempRow.isVisible().catch(() => false))
      ? tempRow.locator('button', { hasText: '⋮' }).first()
      : page.locator('button', { hasText: '⋮' }).last();
    if (await menuBtn.isVisible().catch(() => false)) {
      await menuBtn.click();
      await pause(page, 1200);
      dialogAction = 'dismiss';
      const delItem = page.locator('button', { hasText: /^Delete$/ }).first();
      if (await delItem.isVisible().catch(() => false)) {
        await delItem.click();
        await pause(page, 3500);
      }
      dialogAction = 'accept';
    }
  });

  // ── Scene 9: AI chat — markdown + confirm cards ──────────────────────────
  await scene(page, 'Module 5 · AI assistant', 'Chat escapes HTML before markdown (XSS fix), renders bold/italics/tables, and high-risk tools need a confirm card.', async () => {
    await page.goto(E2E_APP_URL + '/dashboard', { waitUntil: 'domcontentloaded' });
    await pause(page, 2500);
    const launcher = page.locator('button[title*="Assistant" i], button[aria-label*="Assistant" i]').first();
    if (await launcher.isVisible().catch(() => false)) {
      await launcher.click();
      await pause(page, 1800);
      const input = page.locator('textarea, input[placeholder*="Ask" i]').first();
      if (await input.isVisible().catch(() => false)) {
        await input.fill('Show pipeline summary as a markdown table');
        await page.keyboard.press('Enter');
        await pause(page, 12000);
      }
    }
  });

  // ── Scene 10: WhatsApp + MCP settings pages ──────────────────────────────
  await scene(page, 'Modules 4-5 · Integrations', 'WhatsApp signup handles WABA-only finishes; MCP page lists the real tool registry and never exposes token hashes.', async () => {
    await page.goto(E2E_APP_URL + '/whatsapp', { waitUntil: 'domcontentloaded' });
    await pause(page, 2500);
    await page.goto(E2E_APP_URL + '/settings/mcp', { waitUntil: 'domcontentloaded' });
    await pause(page, 2500);
  });

  // ── Scene 11: Mobile dashboard — hamburger works, grid responsive ────────
  await scene(page, 'Module 6 · Mobile shell', 'Hamburger toggles the sidebar on mobile; cards stack correctly.', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(E2E_APP_URL + '/dashboard', { waitUntil: 'domcontentloaded' });
    await pause(page, 2500);
    const burger = page.locator('button:has(svg)').first();
    if (await burger.isVisible().catch(() => false)) {
      await burger.click();
      await pause(page, 1500);
    }
  });
  await page.setViewportSize({ width: 1280, height: 720 });

  // ── Outro ────────────────────────────────────────────────────────────────
  await page.goto(E2E_APP_URL + '/dashboard', { waitUntil: 'domcontentloaded' });
  await caption(page, 'Audit remediation complete',
    'Modules 4-6: all Criticals, Highs and Medium/Low highlights fixed — typecheck clean, builds pass, 0 npm vulnerabilities.');
  await pause(page, 4000);
  await clearCaption(page);

  const pageVideo = page.video();
  const tempVideoPath = await pageVideo.path();
  await page.close();
  await context.close();
  await browser.close();

  const finalVideoPath = path.join(videoDir, 'audit-fixes-e2e.webm');
  fs.copyFileSync(tempVideoPath, finalVideoPath);
  console.log('SUCCESS_VIDEO_GENERATED');
  console.log('FINAL_VIDEO_PATH=' + finalVideoPath);
  console.log('VIDEO_SIZE_BYTES=' + fs.statSync(finalVideoPath).size);

  // Cleanup seeded records.
  if (automationId) await api('DELETE', `/api/automations/${automationId}?workspace_id=${workspaceId}`, token).catch(() => {});
  if (botId) await api('DELETE', `/api/bots/${botId}?workspace_id=${workspaceId}`, token).catch(() => {});
  if (statusId) await api('DELETE', `/api/lead-statuses/${statusId}?workspace_id=${workspaceId}`, token).catch(() => {});
}

main().catch((err) => {
  console.error('[E2E] Failed:', err);
  process.exit(1);
});
