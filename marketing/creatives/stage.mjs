// The stage for the store screenshots and the video: the demo site in a throwaway git repo, served on
// localhost; the plugin's real server; Chromium with the real extension; the side panel open as a page
// beside the site. Claude is the scripted demo-claude.mjs, and the "session" that works an approved job
// is this script, which edits the demo repo and reports through the same API the plugin's job.mjs uses.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..', '..');
export const SITE = { width: 960, height: 680 };
export const PANEL = { width: 400, height: 680 };
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome(chromium) {
  try {
    const p = chromium.executablePath();
    if (existsSync(p)) return p;
  } catch {}
  const cache = join(homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright');
  for (const d of readdirSync(cache)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort()
    .reverse())
    for (const rel of ['chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-linux64/chrome']) {
      const f = join(cache, d, rel);
      if (existsSync(f)) return f;
    }
  throw new Error('No Chromium: npx playwright-core install chromium');
}

// A cursor drawn into each page, since a headless browser draws none.
const CURSOR = `(() => {
  if (window.__demoCursor) return; window.__demoCursor = 1;
  const add = () => {
    const c = document.createElement('div');
    c.id = '__demo-cursor';
    c.innerHTML = '<svg width="26" height="26" viewBox="0 0 26 26"><path d="M5 3l15 9.2-6.6 1.3 3.8 7.4-2.9 1.4-3.8-7.4L5 19.4z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;opacity:0;transform:translate(-200px,-200px);filter:drop-shadow(0 2px 3px rgba(0,0,0,.3));transition:opacity .2s';
    document.documentElement.appendChild(c);
    addEventListener('mousemove', (e) => { c.style.transform = 'translate(' + (e.clientX - 5) + 'px,' + (e.clientY - 3) + 'px)'; c.style.opacity = 1; }, true);
    window.__hideCursor = () => (c.style.opacity = 0);
  };
  if (document.documentElement) add(); else addEventListener('DOMContentLoaded', add);
})();`;

export async function openStage({ dpr = 2, realWindows = false } = {}) {
  const { chromium } = await import('playwright-core');
  const { initProject } = await import(join(ROOT, 'lib/project.mjs'));
  const { startServer } = await import(join(ROOT, 'lib/server.mjs'));

  // The demo repo.
  const base = mkdtempSync(join(tmpdir(), 'annotate-demo-'));
  const repo = join(base, 'kitefin');
  cpSync(join(ROOT, 'marketing/demo-site'), repo, { recursive: true });
  const g = (...a) => execFileSync('git', ['-c', 'user.email=demo@example.com', '-c', 'user.name=Demo', ...a], { cwd: repo, stdio: 'ignore' });
  g('init', '-q', '-b', 'main');
  g('add', '.');
  g('commit', '-q', '-m', 'Kitefin landing page');

  process.env.ANNOTATE_HOME = join(base, 'home');
  const claude = join(HERE, 'demo-claude.mjs');
  chmodSync(claude, 0o755);
  process.env.ANNOTATE_CLAUDE = claude;

  // The dev site: the repo's files as they are on disk, so a fix shows on reload.
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };
  const site = createServer((rq, rs) => {
    const p = new URL(rq.url, 'http://x').pathname;
    const f = join(repo, p === '/' ? 'index.html' : p.slice(1));
    if (!f.startsWith(repo) || !existsSync(f)) return rs.writeHead(404).end();
    rs.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    rs.end(readFileSync(f));
  });
  let port = 5173;
  for (; ; port++) {
    const ok = await new Promise((res) => {
      site.once('error', () => res(false));
      site.listen(port, '127.0.0.1', () => res(true));
    });
    if (ok) break;
  }
  const origin = `http://localhost:${port}`;
  const { dir } = initProject({ repo, name: 'Kitefin', origins: [origin] });
  const srv = await startServer({ dir });
  const api = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-annotate-secret': srv.secret },
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.json().catch(() => ({}));
  };
  await api('POST', '/api/capabilities', { git: true, gh: true, trackers: [] });
  // The listener, as the plugin's session runs it, so the panel shows Claude as listening.
  const listen = spawn(process.execPath, [join(ROOT, 'scripts/listen.mjs'), dir], { env: process.env, stdio: 'ignore' });

  const ext = join(ROOT, 'extension');
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'annotate-demo-chrome-')), {
    executablePath: findChrome(chromium),
    headless: true,
    // For recording, real window sizes instead of emulated ones: Chrome's screencast captures the window.
    ...(realWindows ? { viewport: null } : { viewport: SITE, deviceScaleFactor: dpr }),
    args: [
      `--disable-extensions-except=${ext}`,
      `--load-extension=${ext}`,
      '--hide-scrollbars',
      ...(realWindows ? [`--force-device-scale-factor=${dpr}`, `--window-size=${SITE.width},${SITE.height + 87}`] : []),
    ],
  });
  await ctx.addInitScript(CURSOR);
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  // A returning user: the first-run tip on the page was seen before.
  await sw.evaluate(() => chrome.storage.local.set({ tips: { pin: true } }));

  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(`${origin}/`);
  await page.waitForSelector('annotate-root', { state: 'attached' });
  const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, origin);
  let panel;
  if (realWindows) {
    // Its own window, so each can have its own size; the size Chrome takes includes its toolbar.
    const pcdp = await ctx.newCDPSession(page);
    const opened = ctx.waitForEvent('page');
    await pcdp.send('Target.createTarget', { url: 'about:blank', newWindow: true });
    panel = await opened;
    const fit = async (p, want) => {
      const cdp = await ctx.newCDPSession(p);
      const { windowId } = await cdp.send('Browser.getWindowForTarget');
      for (let i = 0; i < 3; i++) {
        const [iw, ih, ow, oh] = await p.evaluate(() => [innerWidth, innerHeight, outerWidth, outerHeight]);
        if (iw === want.width && ih === want.height) return;
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: ow + want.width - iw, height: oh + want.height - ih } });
        await wait(150);
      }
    };
    await fit(page, SITE);
    await fit(panel, PANEL);
  } else {
    panel = await ctx.newPage();
    await panel.setViewportSize(PANEL);
  }
  panel.on('pageerror', (e) => console.log('panel error:', e.message));
  await panel.goto(`chrome-extension://${extId}/panel/panel.html?tab=${tabId}`);
  await panel.waitForSelector('#v-servers:not([hidden])');
  await panel.click('#servers button');
  await panel.waitForSelector('#v-ready:not([hidden])');
  await panel.evaluate(() => window.__hideCursor?.());
  await page.evaluate(() => window.__hideCursor?.());

  const toTab = (msg) => sw.evaluate(async ([id, m]) => chrome.tabs.sendMessage(id, m), [tabId, msg]);

  stagePages.add(page);
  stagePages.add(panel);
  return {
    base,
    repo,
    origin,
    srv,
    api,
    ctx,
    sw,
    extId,
    page,
    panel,
    tabId,
    toTab,
    async close() {
      listen.kill();
      await ctx.close();
      await srv.close();
      site.close();
    },
  };
}

// ---------- moving like a person ----------

const pos = new WeakMap();
const stagePages = new Set();
let active = null;
/** One cursor on screen: hide it in the other window when this one takes the mouse. */
async function takeMouse(page) {
  if (active === page) return;
  active = page;
  for (const p of stagePages) if (p !== page) await p.evaluate(() => window.__hideCursor?.()).catch(() => {});
}
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Move the mouse to (x, y) over `ms`, eased. */
export async function glide(page, x, y, ms = 500) {
  await takeMouse(page);
  const [x0, y0] = pos.get(page) || [x - 80, y + 120];
  const steps = Math.max(6, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) {
    const t = ease(i / steps);
    await page.mouse.move(x0 + (x - x0) * t, y0 + (y - y0) * t);
    await wait(ms / steps);
  }
  pos.set(page, [x, y]);
}

/** Drag from (x1, y1) to (x2, y2), as drawing a shape. */
export async function drag(page, x1, y1, x2, y2, ms = 600) {
  await glide(page, x1, y1, 450);
  await page.mouse.down();
  await glide(page, x2, y2, ms);
  await page.mouse.up();
}

export async function clickAt(page, x, y, ms = 450) {
  await glide(page, x, y, ms);
  await wait(120);
  await page.mouse.down();
  await wait(70);
  await page.mouse.up();
}

/** Click an element's centre (or a point inside it), gliding there first. */
export async function clickEl(page, selector, { dx = 0.5, dy = 0.5, ms = 500 } = {}) {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`not on the page: ${selector}`);
  await clickAt(page, b.x + b.width * dx, b.y + b.height * dy, ms);
}

export const box = async (page, selector) => {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`not on the page: ${selector}`);
  return b;
};

export async function typeLike(page, text, perChar = 42) {
  for (const ch of text) {
    await page.keyboard.type(ch);
    await wait(perChar + (ch === ' ' ? 30 : Math.random() * 25));
  }
}

/** The approved job's turn: what the plugin's session does, then the edit, then Done. */
export async function workFix(st, { summary, edit, files }) {
  let job = null;
  for (let i = 0; i < 100 && !job; i++) {
    job = (await st.api('GET', '/api/project')).jobs?.findLast((j) => j.action === 'fix-now' && ['queued', 'offered'].includes(j.status));
    if (!job) await wait(100);
  }
  if (!job) throw new Error('no fix-now job was queued');
  await st.api('POST', `/api/jobs/${job.id}/start`, {});
  await wait(900);
  await st.api('POST', `/api/jobs/${job.id}/say`, { text: 'Changing `.cta` in styles.css…' });
  await wait(1500);
  edit();
  await st.api('POST', `/api/jobs/${job.id}/done`, { summary, files });
  return job;
}

export function editCss(repo, from, to) {
  const f = join(repo, 'styles.css');
  const t = readFileSync(f, 'utf8');
  if (!t.includes(from)) throw new Error(`not in styles.css: ${from}`);
  writeFileSync(f, t.replace(from, to));
}

export const FIX = {
  summary: 'The trial button is now brand-600 with white text, a 6.3:1 contrast, and darkens to brand-700 on hover.',
  files: ['styles.css'],
  from: '  background: var(--brand-300);\n  color: #ffffff;',
  to: '  background: var(--brand-600);\n  color: #ffffff;\n  box-shadow: 0 8px 20px -8px rgba(79, 70, 229, .6);',
  hover: '.cta-link {',
  hoverTo: '.cta:hover { background: var(--brand-700); }\n.cta-link {',
};

export const applyFix = (repo) => {
  editCss(repo, FIX.from, FIX.to);
  editCss(repo, FIX.hover, FIX.hoverTo);
};

export const out = (...p) => {
  const d = join(ROOT, 'marketing/creatives', ...p);
  mkdirSync(d, { recursive: true });
  return d;
};
