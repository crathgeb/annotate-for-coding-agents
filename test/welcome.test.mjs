// The welcome tab in a real Chromium: it opens by itself on install, its steps tick as a localhost site
// opens and a Annotate for Coding Agents server starts, and its Go button takes you to the site's tab. Skipped when
// playwright-core or a Chromium isn't available (it's an optional dependency).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { initProject } from '../lib/project.mjs';
import { startServer } from '../lib/server.mjs';
import { DEV_EXTENSION_ID } from '../lib/pairing.mjs';
import { listener, ROOT, sandbox } from './helpers.mjs';

let chromium = null;
try {
  chromium = (await import('playwright-core')).chromium;
} catch {}

/** playwright's own Chromium if downloaded, else the newest one in its cache, else $CHROME_PATH. (As in extension.test.mjs.) */
function findChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  try {
    const p = chromium.executablePath();
    if (existsSync(p)) return p;
  } catch {}
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === 'darwin' ? join(homedir(), 'Library/Caches/ms-playwright') : join(homedir(), '.cache/ms-playwright'));
  let dirs = [];
  try {
    dirs = readdirSync(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  } catch {}
  for (const d of dirs)
    for (const rel of [
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-linux64/chrome',
      'chrome-linux/chrome',
    ]) {
      const f = join(cache, d, rel);
      if (existsSync(f)) return f;
    }
  return null;
}

const chrome = chromium ? findChrome() : null;
const SKIP = !chrome && 'needs playwright-core and a Chromium (npm install; npx playwright-core install chromium)';

describe('welcome tab', { skip: SKIP }, () => {
  let sb, site, sitePort, origin, srv, dir, ctx, sw, extId, welcome, sitePage, listen;

  before(async () => {
    sb = sandbox();
    site = createServer((rq, rs) => {
      rs.writeHead(200, { 'content-type': 'text/html' });
      rs.end('<!doctype html><title>My site</title><h1>My site</h1>');
    });
    await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
    sitePort = site.address().port;
    origin = `http://localhost:${sitePort}`;
    const ext = join(ROOT, 'extension');
    ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'annotate-chrome-')), {
      executablePath: chrome,
      headless: true,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    });
    // Only this test's server answers the welcome tab's look on 4590–4609: any other Annotate for Coding Agents server
    // running on this machine (yours, another test run) doesn't count, so "no server yet" means it.
    await ctx.route(/^http:\/\/127\.0\.0\.1:\d+\/api\/health/, (route) =>
      srv && new URL(route.request().url()).port === String(srv.port) ? route.continue() : route.abort(),
    );
    sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
    extId = new URL(sw.url()).host;
    assert.equal(extId, DEV_EXTENSION_ID, "the manifest's key fixes the extension's id");
  });

  after(async () => {
    await listen?.stop();
    await ctx?.close();
    await srv?.close();
    site?.close();
  });

  const stepState = (n) => welcome.getAttribute(`#step-${n}`, 'data-state');
  const waitStep = (n, s) => welcome.waitForFunction(([n, s]) => document.getElementById(`step-${n}`)?.dataset.state === s, [n, s], { timeout: 15000 });

  it('opens by itself on a first install', async () => {
    const url = `chrome-extension://${extId}/welcome/welcome.html`;
    welcome = ctx.pages().find((p) => p.url() === url);
    for (let i = 0; !welcome && i < 50; i++) {
      await new Promise((r) => setTimeout(r, 100));
      welcome = ctx.pages().find((p) => p.url() === url);
    }
    assert.ok(
      welcome,
      `a tab at ${url}; open: ${ctx
        .pages()
        .map((p) => p.url())
        .join(', ')}`,
    );
    welcome.on('pageerror', (e) => console.log('welcome error:', e.message));
    await welcome.waitForLoadState();
    assert.equal(
      await welcome.textContent('.wl-brand small'),
      JSON.parse(readFileSync(join(ROOT, 'extension', 'manifest.json'), 'utf8')).version,
      "the brand line shows the manifest's version",
    );
    assert.equal(await welcome.textContent('.wl-foot'), 'Works on localhost sites. Your notes stay on this machine.');
  });

  it('waits on steps 3 and 4 with no localhost tab and no server, and shows no Go button', async () => {
    await welcome.waitForFunction(() => document.getElementById('st-3')?.textContent === 'Watching for localhost…');
    // A look made after the route above (one made before it may have seen another server).
    await new Promise((r) => setTimeout(r, 1800));
    await welcome.waitForFunction(() => document.getElementById('st-4')?.textContent === 'Looking for Claude…', null, { timeout: 5000 });
    assert.notEqual(await stepState(3), 'done');
    assert.match(await welcome.textContent('#st-3'), /Watching for localhost…/);
    // Steps 1 and 2 come first: the first one not done has the ring.
    assert.ok(['now', 'done'].includes(await stepState(1)));
    if ((await stepState(1)) === 'done') assert.equal(await stepState(2), 'now');
    assert.equal(await welcome.textContent('#st-2'), 'Ticks with step 4');
    // One command per line, each with its own Copy: pasted together, Claude Code fails.
    assert.deepEqual(await welcome.locator('#cmds .vp-code > span').allTextContents(), [
      '/plugin marketplace add crathgeb/annotate-for-coding-agents',
      '/plugin install annotate-for-coding-agents@annotate-for-coding-agents',
    ]);
    assert.equal(await welcome.locator('#cmds .vp-copy').count(), 2);
    assert.notEqual(await stepState(4), 'done');
    assert.equal(await welcome.textContent('#st-4'), 'Looking for Claude…');
    assert.equal(await stepState(2), (await stepState(1)) === 'done' ? 'now' : 'later');
    assert.equal(await welcome.isHidden('#go-step'), true, 'no Go button yet');
    assert.equal(await welcome.isVisible('#next'), true);
    assert.equal(await welcome.textContent('#title'), "Four things and you're drawing");
  });

  it('ticks step 3 when a localhost page opens', async () => {
    sitePage = await ctx.newPage();
    await sitePage.goto(`${origin}/`);
    await waitStep(3, 'done');
    assert.equal(await welcome.textContent('#st-3'), 'Done');
    assert.equal(await welcome.textContent('#d-3-done'), `localhost:${sitePort} is open in a tab.`);
  });

  it('ticks steps 4 and 2 when a server for the site starts, and offers Go', async () => {
    ({ dir } = initProject({ repo: sb.repo, name: 'My site', origins: [origin] }));
    srv = await startServer({ dir }); // the extension looks on 4590–4609
    await waitStep(4, 'done');
    assert.equal(await stepState(2), 'done', 'the plugin ticks with step 4');
    await welcome.waitForFunction(() => [...document.querySelectorAll('#servers .wl-found b')].some((b) => b.textContent === 'My site'));
    const row = welcome.locator('#servers .wl-found', { hasText: 'My site' });
    assert.match(await row.textContent(), /Claude not listening in .*my-site/);
    assert.match(await row.textContent(), new RegExp(`knows localhost:${sitePort}`));
    await welcome.waitForSelector('#go-step:not([hidden])');
    assert.equal(await welcome.textContent('#go'), `Go to localhost:${sitePort} →`);
    assert.equal(await welcome.isHidden('#next'), true);
    // No Claude listening: "All set" and how to start it.
    assert.equal(await welcome.textContent('#title'), 'All set');
    assert.match(await welcome.textContent('#sub'), /listen for my notes/);
  });

  it('says Claude is listening once a listener starts', async () => {
    listen = listener(dir, sb.env);
    await welcome.waitForFunction(() => document.getElementById('title')?.textContent === 'All set: Claude is listening', null, { timeout: 15000 });
    const row = welcome.locator('#servers .wl-found', { hasText: 'My site' });
    assert.match(await row.textContent(), /Claude listening in /);
    assert.equal(await row.locator('.vp-dot.on').count(), 1);
  });

  it("Go switches to the site's tab", async () => {
    await welcome.bringToFront();
    const active = () => sw.evaluate(async () => (await chrome.tabs.query({ active: true })).map((t) => t.url));
    assert.ok(
      (await active()).some((u) => u.includes('/welcome/welcome.html')),
      'the welcome tab is in front',
    );
    await welcome.click('#go');
    let urls = [];
    for (let i = 0; i < 50; i++) {
      urls = await active();
      if (urls.some((u) => u.startsWith(origin))) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(
      urls.some((u) => u.startsWith(origin)),
      `the site's tab is active; active: ${urls.join(', ')}`,
    );
  });
});
