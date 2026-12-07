// The extension in a real Chromium: draw on a local site, pair from the side panel, save to the
// server, follow an element that moved, and show Claude's reply. Skipped when playwright-core or a
// Chromium isn't available (it's an optional dependency).
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { initProject } from '../lib/project.mjs';
import { startServer } from '../lib/server.mjs';
import { DEV_EXTENSION_ID } from '../lib/pairing.mjs';
import { connectToken, EXT_ORIGIN, listener, local, req, ROOT, sandbox } from './helpers.mjs';

let chromium = null;
try {
  chromium = (await import('playwright-core')).chromium;
} catch {}

/** playwright's own Chromium if downloaded, else the newest one in its cache, else $CHROME_PATH. */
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

// The site has keyboard shortcuts like many apps': single letters, ignored only when typed in an input or an
// editable element (by e.target), on document and on window in the capture phase.
const SHORTCUTS = `<script>
for (const [t, cap] of [[document, false], [window, true]]) t.addEventListener('keydown', (e) => {
  const el = e.target;
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
  if ('gtilnwhy'.includes((e.key || '').toLowerCase())) { e.preventDefault(); window.__shortcuts = (window.__shortcuts || 0) + 1; }
}, cap);
</script>`;
const SITE_HTML = (
  shift,
) => `<!doctype html><html><head><title>Settings</title><style>body{margin:0;font:16px system-ui} main{padding:40px} .cta{padding:12px 20px}</style>${SHORTCUTS}</head>
<body>${shift ? '<div style="height:200px;background:#eee">A banner that pushes everything down</div>' : ''}<main><h1>Settings</h1><p>Some text.</p><button class="cta" data-testid="keep">Keep going</button></main></body></html>`;

describe('extension', { skip: SKIP }, () => {
  let sb, site, sitePort, origin, srv, dir, ctx, sw, extId;

  before(async () => {
    sb = sandbox();
    chmodSync(join(ROOT, 'test', 'fake-claude.mjs'), 0o755);
    process.env.ANNOTATE_CLAUDE = join(ROOT, 'test', 'fake-claude.mjs');
    site = createServer((rq, rs) => {
      rs.writeHead(200, { 'content-type': 'text/html' });
      rs.end(SITE_HTML(rq.url.includes('shift=1')));
    });
    await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
    sitePort = site.address().port;
    origin = `http://localhost:${sitePort}`;
    ({ dir } = initProject({ repo: sb.repo, name: 'My site', origins: [origin] }));
    srv = await startServer({ dir }); // the extension looks on 4590–4609
    const ext = join(ROOT, 'extension');
    ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'annotate-chrome-')), {
      executablePath: chrome,
      headless: true,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    });
    sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
    extId = new URL(sw.url()).host;
    assert.equal(extId, DEV_EXTENSION_ID, "the manifest's key fixes the extension's id");
  });

  after(async () => {
    await ctx?.close();
    await srv?.close();
    site?.close();
    delete process.env.ANNOTATE_CLAUDE;
  });

  const s = () => ({ port: srv.port, srv });
  const serverPageAt = async (u) => (await local(s(), 'GET', `/api/page?url=${encodeURIComponent(u)}`)).body.page;
  const serverPage = async () => (await local(s(), 'GET', `/api/page?url=${encodeURIComponent(origin + '/')}`)).body.page;
  const tabId = () => sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, origin);
  const fromTab = (msg) =>
    sw.evaluate(
      async ([u, m]) => {
        const t = (await chrome.tabs.query({})).find((x) => x.url?.startsWith(u));
        return chrome.tabs.sendMessage(t.id, m);
      },
      [origin, msg],
    );

  /** Show the tools on the tab at this URL, as the pencil or Alt+A does: they start hidden. */
  const showTools = (u) =>
    sw.evaluate(
      async ([u, m]) => {
        const t = (await chrome.tabs.query({})).find((x) => x.url?.startsWith(u));
        return chrome.tabs.sendMessage(t.id, m);
      },
      [u, { kind: 'show' }],
    );

  let page;

  it('puts the toolbar on a localhost site and draws a box with a note, before pairing', async () => {
    page = await ctx.newPage();
    await page.goto(`${origin}/`);
    await page.waitForSelector('annotate-root', { state: 'attached' });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await fromTab({ kind: 'get-page' })).visible, false, 'nothing shows on the page until asked for');
    await page.keyboard.press('b');
    assert.equal((await fromTab({ kind: 'get-page' })).tool, null, 'the tool keys do nothing while the tools are hidden');
    await showTools(origin);
    assert.equal((await fromTab({ kind: 'get-page' })).visible, true);
    const btn = await page.locator('.cta').boundingBox();
    await page.keyboard.press('b');
    await page.mouse.move(btn.x - 6, btn.y - 6);
    await page.mouse.down();
    await page.mouse.move(btn.x + btn.width / 2, btn.y + btn.height / 2, { steps: 4 });
    await page.mouse.move(btn.x + btn.width + 6, btn.y + btn.height + 6, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.type('Why is this button grey?');
    assert.equal(await page.evaluate(() => window.__shortcuts || 0), 0, "the site's shortcuts never saw the typing");
    // The shimmer's angle must be a registered property on the page, or the ring sits still.
    // (A registered <angle> rejects a colour and falls back to 0deg; an unregistered one keeps it.)
    const registered = await page.evaluate(() => {
      const d = document.createElement('div');
      d.style.setProperty('--vibe-ai-angle', 'red');
      document.body.appendChild(d);
      const v = getComputedStyle(d).getPropertyValue('--vibe-ai-angle').trim();
      d.remove();
      return v === '0deg';
    });
    assert.ok(registered, 'the shimmer angle is registered on the page, so the ring turns');
    await page.keyboard.press('Escape');
    const state = await fromTab({ kind: 'get-page' });
    assert.equal(state.connected, false, 'not connected yet');
    assert.equal(state.page.notes.length, 1);
    const n = state.page.notes[0];
    assert.equal(n.shape, 'box');
    assert.equal(n.text, 'Why is this button grey?');
    assert.equal(n.target.selector, '[data-testid="keep"]');
    assert.equal(n.target.text, 'Keep going');
  });

  it('with no Claude server running, says to install the plugin then set up, and moves on by itself when one starts', async () => {
    const id = await tabId();
    const panel = await ctx.newPage();
    panel.on('pageerror', (e) => console.log('panel error:', e.message));
    // No server answers until "setup" has run (only this test's server, so others on the machine don't count).
    let up = false;
    await panel.route(/^http:\/\/127\.0\.0\.1:\d+\/api\/health/, (route) =>
      up && new URL(route.request().url()).port === String(srv.port) ? route.continue() : route.abort(),
    );
    await panel.goto(`chrome-extension://${extId}/panel/panel.html?tab=${id}`);
    await panel.waitForSelector('#servers-none:not([hidden])');
    assert.equal(await panel.textContent('#servers-h'), 'Set up Claude Code');
    assert.equal(await panel.textContent('#sw-name'), 'Annotate for Coding Agents');
    const steps = await panel.textContent('#servers-none');
    const install = steps.indexOf('/plugin marketplace add crathgeb/annotate-for-coding-agents');
    assert.ok(install >= 0 && steps.includes('/plugin install annotate-for-coding-agents@annotate-for-coding-agents'), 'the plugin, first');
    assert.ok(steps.indexOf('set up Annotate for Coding Agents') > install, 'then "set up Annotate for Coding Agents" in the repo');
    assert.match(steps, /Plain words, not a slash command/);
    assert.deepEqual(
      await panel.locator('#servers-none [data-copy]').evaluateAll((els) => els.map((el) => el.dataset.copy)),
      [
        '/plugin marketplace add crathgeb/annotate-for-coding-agents',
        '/plugin install annotate-for-coding-agents@annotate-for-coding-agents',
        'set up Annotate for Coding Agents',
      ],
      'a Copy for each command (pasted together, Claude Code fails), then one for the words',
    );
    assert.match(await panel.textContent('#servers-wait'), /Watching for Claude… this panel moves on by itself/);
    assert.equal(await panel.isHidden('#retry'), true);
    // Setup ran: the server answers, and the panel moves on to Connect without a click.
    up = true;
    await panel.waitForFunction(() => document.querySelector('#servers-h').textContent === 'Connect to My site', null, { timeout: 8000 });
    assert.equal(await panel.isHidden('#servers-none'), true);
    assert.match(
      await panel.textContent('#servers-why'),
      /Only this extension can connect: no code to type\.[\s\S]*Next time it connects by itself\.[\s\S]*in My site's project\./,
    );
    await panel.close();
  });

  it('connects from the side panel with one click, and saves what was drawn', async () => {
    const id = await tabId();
    const panel = await ctx.newPage();
    panel.on('pageerror', (e) => console.log('panel error:', e.message));
    await panel.goto(`chrome-extension://${extId}/panel/panel.html?tab=${id}`);
    // The site's server, offered to connect to: one click, no code.
    await panel.waitForSelector('#v-servers:not([hidden])');
    assert.equal(await panel.textContent('#servers-h'), 'Connect to My site');
    assert.match(await panel.textContent('#servers .row-title'), /My site/);
    assert.match(await panel.textContent('#servers .row-last'), /localhost:\d+/);
    await panel.click('#servers button');
    await panel.waitForSelector('#v-ready:not([hidden])');
    // After that, it connects by itself.
    await panel.reload();
    await panel.waitForSelector('#v-ready:not([hidden])');
    // The header names the project; its dropdown lists the Claude servers, this one checked.
    await panel.waitForFunction(() => document.querySelector('#sw-name').textContent === 'My site');
    await panel.click('#switcher');
    await panel.waitForSelector('#sw-menu:not([hidden])');
    assert.equal(await panel.textContent('#sw-site'), origin);
    assert.equal(await panel.textContent('#sw-list .sw-item.current .sw-title'), 'My site');
    await panel.keyboard.press('Escape');
    await panel.waitForSelector('#sw-menu', { state: 'hidden' });
    // The inbox: the page chat, then the note.
    await panel.waitForFunction(() => document.querySelectorAll('#rows > li').length === 2);
    assert.match(await panel.textContent('#rows li:nth-child(1) .row-title'), /Page chat/);
    assert.match(await panel.textContent('#rows li:nth-child(2) .row-title'), /Why is this button grey\?/);
    assert.match(await panel.textContent('#rows li:nth-child(2) .row-last'), /Not sent yet/);
    // The overlay saved its note once the panel connected.
    let saved = null;
    for (let i = 0; i < 30 && !saved?.notes.length; i++) {
      saved = await serverPage();
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(saved.notes.length, 1);
    assert.equal(saved.notes[0].target.selector, '[data-testid="keep"]');
    assert.ok(saved.notes[0].target.at, 'where the box sits on its element');
    this_panel = panel;
  });

  let this_panel;

  it('keeps the mark on its element when the page reflows', async () => {
    const before = (await fromTab({ kind: 'get-page' })).marks[0];
    await page.goto(`${origin}/?shift=1`);
    await page.waitForSelector('annotate-root', { state: 'attached' });
    let after = null;
    for (let i = 0; i < 30; i++) {
      after = (await fromTab({ kind: 'get-page' }).catch(() => null))?.marks?.[0];
      if (after) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(after, 'the note came back from the server');
    assert.equal(after.lost, false);
    assert.ok(Math.abs(after.y - before.y - 200) < 2, `moved down with the button: ${before.y} → ${after.y}`);
    assert.ok(Math.abs(after.x - before.x) < 2);
  });

  it("shows Claude's reply in the panel as it arrives", async () => {
    const t = { token: await connectToken(srv.port, `chrome-extension://${extId}`) };
    const ext = (m, p, b) => req(srv.port, m, p, { headers: { origin: `chrome-extension://${extId}`, authorization: `Bearer ${t.token}` }, body: b });
    const note = (await serverPage()).notes[0];
    const d = await ext('POST', '/api/dispatch', { action: 'answer', url: `${origin}/`, noteIds: [note.id] });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    const row = '#rows li:nth-child(2)';
    await this_panel.waitForFunction((r) => document.querySelector(`${r} .status`)?.textContent === 'With Claude', row);
    await local(s(), 'POST', `/api/jobs/${d.body.job.id}/start`, {});
    await local(s(), 'POST', `/api/jobs/${d.body.job.id}/say`, { text: 'It is disabled until the form changes (src/App.jsx:1).' });
    // The row shows the latest message and an unread dot.
    await this_panel.waitForFunction(
      (r) => /Claude: It is disabled until the form changes/.test(document.querySelector(`${r} .row-last`)?.textContent || ''),
      row,
    );
    assert.equal(await this_panel.isHidden(`${row} .unread`), false);
    await local(s(), 'POST', `/api/jobs/${d.body.job.id}/done`, { summary: 'Disabled until the form changes.' });
    await this_panel.waitForFunction((r) => document.querySelector(`${r} .status`)?.textContent === 'Done', row);
    // Opening the thread shows the whole conversation and marks it read.
    await this_panel.click(`${row} .row-main`);
    await this_panel.waitForSelector('#thread-view:not([hidden])');
    assert.match(await this_panel.textContent('#msgs'), /It is disabled until the form changes \(src\/App\.jsx:1\)/);
    assert.match(await this_panel.textContent('#note-text'), /Why is this button grey\?/);
    await this_panel.click('#back');
    await this_panel.waitForSelector('#inbox:not([hidden])');
    assert.equal(await this_panel.isHidden(`${row} .unread`), true, 'read');
    const tab = await fromTab({ kind: 'get-page' });
    assert.equal(tab.page.notes[0].status, 'done', 'the overlay heard too');
    assert.equal(tab.page.notes[0].thread.at(-1).from, 'claude');
  });

  it('streams a chat answer into the page chat, with an outline of the page', async () => {
    await this_panel.fill('#ask', 'Why is the button grey?');
    await this_panel.press('#ask', 'Enter');
    await this_panel.waitForSelector('#thread-view:not([hidden])');
    assert.equal(await this_panel.textContent('#thread-title'), 'Page chat');
    await this_panel.waitForSelector('#msgs .cb-live .ai-shimmer');
    await this_panel.waitForFunction(() => document.querySelector('#ask-go').getAttribute('aria-label') === 'Stop');
    await this_panel.waitForFunction(() => /disabled \(src\/App\.jsx:1\)/.test(document.querySelector('#msgs .cb.claude:not(.cb-live)')?.textContent || ''));
    assert.equal(await this_panel.getAttribute('#ask-go', 'aria-label'), 'Send');
    const page = await serverPage();
    assert.deepEqual(
      page.chat.messages.map((m) => m.from),
      ['you', 'claude'],
    );
    // Headless Chrome has no toolbar click (activeTab) and no one to grant <all_urls>, so no screenshot:
    // the panel offers to allow them, and the answer came anyway.
    assert.equal(readdirSync(join(dir, 'shots')).length, 0);
    await this_panel.click('#back');
    assert.ok(!(await this_panel.isHidden('#shot-notice')), 'offers to allow screenshots');
    await this_panel.click('#shot-later');
  });

  it('opens a note’s thread from its mark on the page, and keeps its note box open to type in', async () => {
    const m = (await fromTab({ kind: 'get-page' })).marks[0];
    const id = (await fromTab({ kind: 'get-page' })).page.notes[0].id;
    await page.bringToFront();
    // The number sits at the box's top-left corner.
    await page.mouse.click(m.x - (await page.evaluate(() => scrollX)), m.y - (await page.evaluate(() => scrollY)));
    await this_panel.waitForSelector('#thread-view:not([hidden])');
    assert.match(await this_panel.textContent('#thread-title'), /Why is this button grey\?/);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await fromTab({ kind: 'get-page' })).editing, id, 'the note box is still open with the panel showing its thread');
    await page.keyboard.press('Escape');
  });

  it('keeps a note’s words after its thread is opened from the panel and the page is closed up', async () => {
    // A fresh page load, as after reopening a tab: the note box has never held anything.
    await page.reload();
    await page.waitForSelector('annotate-root', { state: 'attached' });
    await new Promise((r) => setTimeout(r, 300));
    await this_panel.bringToFront();
    if (await this_panel.isVisible('#back')) await this_panel.click('#back');
    await this_panel.waitForSelector('#inbox:not([hidden])');
    await this_panel.click('#rows li:nth-child(2) .row-main'); // highlights the mark, no note box
    await this_panel.waitForSelector('#thread-view:not([hidden])');
    await page.bringToFront();
    await page.keyboard.press('Escape');
    await page.keyboard.press('b');
    await page.keyboard.press('Escape');
    await new Promise((r) => setTimeout(r, 600)); // past the save delay
    const tab = await fromTab({ kind: 'get-page' });
    assert.equal(tab.page.notes[0].text, 'Why is this button grey?');
    assert.equal((await serverPage()).notes[0].text, 'Why is this button grey?');
    await this_panel.bringToFront();
  });

  it('proposes in a form, does nothing until approved, and "No, not quite" opens a box', async () => {
    await local(s(), 'POST', '/api/capabilities', { git: true, gh: true, trackers: [] });
    await this_panel.fill('#ask', 'get rid of this button');
    await this_panel.press('#ask', 'Enter');
    await this_panel.waitForSelector('#msgs .qs:not(.settled)');
    assert.equal(await this_panel.textContent('#msgs .qs .qs-text'), 'Shall I do this?');
    assert.match(await this_panel.textContent('#msgs .qs .qs-opt:not(.other)'), /Yes: Remove the G L shortcut and its badge\s*Fix now/);
    const jobsBefore = (await local(s(), 'GET', '/api/project')).body.jobs.length;
    // "No, not quite" reveals a box; Send waits for words.
    await this_panel.check('#msgs .qs .qs-opt.other input');
    assert.equal(await this_panel.isHidden('#msgs .qs .qs-own'), false);
    assert.equal(await this_panel.isDisabled('#msgs .qs button[type="submit"]'), true);
    // Changed their mind: yes after all.
    await this_panel.check('#msgs .qs .qs-opt:not(.other) input');
    assert.equal(await this_panel.isHidden('#msgs .qs .qs-own'), true);
    assert.equal((await local(s(), 'GET', '/api/project')).body.jobs.length, jobsBefore, 'nothing yet');
    await this_panel.click('#msgs .qs button[type="submit"]');
    await this_panel.waitForSelector('#msgs .qs.settled');
    assert.match(await this_panel.textContent('#msgs .qs .qs-k'), /Approved/);
    const job = (await local(s(), 'GET', '/api/project')).body.jobs.at(-1);
    assert.equal(job.action, 'fix-now');
    const record = JSON.parse(readFileSync(join(dir, 'jobs', `${job.id}.json`), 'utf8'));
    assert.equal(record.text, 'The user approved this: Remove the G L shortcut and its badge');
    assert.equal(record.status, 'queued', 'waits for a listener');
    await this_panel.waitForFunction(() => /Fix now: (waiting|Claude)/.test(document.querySelector('#job-actions')?.textContent || ''));
    await this_panel.click('#back');
    await this_panel.waitForFunction(() => document.querySelector('#rows li:nth-child(2) .status')?.textContent === 'With Claude');
  });

  /** Change a word in the sandbox repo's App.jsx, as a fix would. */
  const editApp = (from, to) => {
    const app = join(sb.repo, 'src', 'App.jsx');
    writeFileSync(app, readFileSync(app, 'utf8').replace(from, to));
  };
  const lastJob = async () => (await local(s(), 'GET', '/api/project')).body.jobs.at(-1);
  const card = (sel = '') => this_panel.textContent(`#msgs .done-card ${sel}`);
  const cardButtons = () =>
    this_panel.$$eval('#msgs .done-card button', (bs) =>
      bs.map((b) => `${b.textContent}${b.className.includes('outline') || b.className.includes('quiet') ? '' : ' (primary)'}`),
    );

  it('shows a Done card when a fix lands: Refresh page reloads the tab, and Commit and open a PR posts the follow-up', async () => {
    // The Fix now job approved above, worked: it changed src/App.jsx. (The session reported gh above.)
    const fix = await lastJob();
    assert.equal(fix.action, 'fix-now');
    await local(s(), 'POST', `/api/jobs/${fix.id}/start`, {});
    editApp('Keep going', 'Carry on');
    await local(s(), 'POST', `/api/jobs/${fix.id}/done`, { summary: 'Renamed the button to Carry on.', files: ['src/App.jsx'] });
    await this_panel.click('#rows li:nth-child(2) .row-main');
    await this_panel.waitForSelector('#msgs .done-card');
    assert.equal(await card('.dc-title'), 'Changed on your site');
    assert.equal(await card('.dc-files'), '1 file');
    assert.equal(await this_panel.getAttribute('#msgs .done-card .dc-files', 'title'), 'src/App.jsx');
    assert.equal(await card('.dc-sum'), 'Renamed the button to Carry on.');
    assert.deepEqual(await cardButtons(), ['Refresh page (primary)', 'Commit and open a PR', 'Undo']);
    assert.equal(await this_panel.locator('#msgs .done-card').count(), 1, 'in the conversation, where the job finished');

    // Refresh page reloads the tab the panel is on.
    await page.evaluate(() => (window.__before = 1));
    const loaded = page.waitForEvent('load');
    await this_panel.click('#msgs .done-card [data-do="refresh"]');
    await loaded;
    assert.equal(await page.evaluate(() => window.__before), undefined, 'a fresh page');
    await page.waitForSelector('annotate-root', { state: 'attached' });

    // Commit and open a PR: the pr follow-up, and the card says what's going on instead of its buttons.
    await this_panel.click('#msgs .done-card [data-do="pr"]');
    await this_panel.waitForFunction(() => /Committing and opening a PR…/.test(document.querySelector('#msgs .done-card .dc-working')?.textContent || ''));
    const pr = await lastJob();
    assert.equal(pr.action, 'pr');
    assert.equal(pr.parent, fix.id);
    assert.equal(await this_panel.locator('#msgs .done-card button').count(), 0, 'no buttons while it runs');
    assert.equal(await this_panel.locator('#msgs .done-card.ai-shimmer').count(), 1, 'the AI shimmer while it runs');

    // It fails: the error in red, and the buttons are back.
    await local(s(), 'POST', `/api/jobs/${pr.id}/start`, {});
    await local(s(), 'POST', `/api/jobs/${pr.id}/fail`, { error: 'gh: not logged in' });
    await this_panel.waitForSelector('#msgs .done-card .dc-err');
    assert.equal(await card('.dc-err'), 'gh: not logged in');
    assert.deepEqual(await cardButtons(), ['Refresh page (primary)', 'Commit and open a PR', 'Undo']);
  });

  it('shows "Pull request opened" with Open PR #n and Merge it, which asks first', async () => {
    await this_panel.click('#msgs .done-card [data-do="pr"]');
    await this_panel.waitForSelector('#msgs .done-card .dc-working');
    const pr = await lastJob();
    await local(s(), 'POST', `/api/jobs/${pr.id}/start`, {});
    await local(s(), 'POST', `/api/jobs/${pr.id}/done`, {
      summary: 'Opened #12; your checkout is on vibe/rename-it.',
      links: ['https://github.com/me/site/pull/12'],
      branch: 'vibe/rename-it',
      base: 'main',
    });
    await this_panel.waitForFunction(() => document.querySelector('#msgs .done-card .dc-title')?.textContent === 'Pull request opened');
    assert.equal(await card('.dc-link'), 'Open PR #12 ↗');
    assert.equal(await this_panel.getAttribute('#msgs .done-card .dc-link', 'href'), 'https://github.com/me/site/pull/12');
    assert.equal(await this_panel.getAttribute('#msgs .done-card .dc-link', 'target'), '_blank');
    // The checkout is on the pull request's branch now: Refresh page, then Merge it.
    assert.deepEqual(await cardButtons(), ['Refresh page', 'Merge it (primary)']);

    // Merge it asks first (whatever Ask before deleting says): Cancel does nothing.
    const before = (await local(s(), 'GET', '/api/project')).body.jobs.length;
    await this_panel.click('#msgs .done-card [data-do="merge-pr"]');
    await this_panel.waitForSelector('#msgs .done-card .dc-confirm');
    assert.equal(await card('.dc-confirm p'), 'Merge this pull request into main?');
    await this_panel.click('#msgs .done-card .dc-no');
    await this_panel.waitForSelector('#msgs .done-card .dc-confirm', { state: 'detached' });
    assert.equal((await local(s(), 'GET', '/api/project')).body.jobs.length, before, 'nothing yet');
    await this_panel.click('#msgs .done-card [data-do="merge-pr"]');
    await this_panel.click('#msgs .done-card .dc-yes');
    await this_panel.waitForFunction(() => /Merging…/.test(document.querySelector('#msgs .done-card .dc-working')?.textContent || ''));
    const merge = await lastJob();
    assert.equal(merge.action, 'merge-pr');
    assert.equal(merge.parent, pr.id);
    await local(s(), 'POST', `/api/jobs/${merge.id}/start`, {});
    await local(s(), 'POST', `/api/jobs/${merge.id}/done`, { summary: 'Merged #12 into main; your checkout is back on main.' });
    await this_panel.waitForFunction(() => document.querySelector('#msgs .done-card .dc-title')?.textContent === 'Merged into main');
    assert.deepEqual(await cardButtons(), ['Refresh page (primary)']);
    await this_panel.click('#back');
  });

  it('keeps the Done card where the job finished, and quiets it once you answer in your own words', async () => {
    // The merge above left a live card ("Merged into main", Refresh page). You write instead of pressing it:
    // your words land after the card, and the card loses its buttons.
    await this_panel.click('#rows li:nth-child(2) .row-main');
    await this_panel.waitForSelector('#msgs .done-card');
    assert.ok((await cardButtons()).length > 0, 'live before you write');
    await this_panel.fill('#ask', 'actually just leave it as it is');
    await this_panel.press('#ask', 'Enter');
    await this_panel.waitForFunction(() => [...document.querySelectorAll('#msgs > *')].some((el) => /leave it as it is/.test(el.textContent)));
    const order = await this_panel.$$eval('#msgs > *', (els) =>
      els.map((el) => (el.matches('.done-card') ? 'card' : /leave it as it is/.test(el.textContent) ? 'you' : 'msg')),
    );
    assert.ok(order.indexOf('card') < order.indexOf('you'), `the card stays before your reply: ${order.join(' ')}`);
    assert.deepEqual(await cardButtons(), [], 'no buttons once you answered past it');
    assert.equal(await this_panel.locator('#msgs .done-card.answered').count(), 1);
  });

  it('hides and shows the annotation tools with the pencil, remembers it in the tab, and shows them on every page when set to', async () => {
    await this_panel.bringToFront();
    if (await this_panel.isVisible('#back')) await this_panel.click('#back');
    await this_panel.waitForFunction(() => document.querySelector('#tools-btn').getAttribute('aria-pressed') === 'true');
    await this_panel.click('#tools-btn');
    await this_panel.waitForFunction(() => document.querySelector('#tools-btn').getAttribute('aria-pressed') === 'false');
    assert.equal((await fromTab({ kind: 'get-page' })).visible, false, 'hidden');
    await this_panel.click('#tools-btn');
    await this_panel.waitForFunction(() => document.querySelector('#tools-btn').getAttribute('aria-pressed') === 'true');
    assert.equal((await fromTab({ kind: 'get-page' })).visible, true, 'shown again');
    // Alt+A on the page (the extension's command) toggles too, and the pencil follows.
    await fromTab({ kind: 'toggle' });
    await this_panel.waitForFunction(() => document.querySelector('#tools-btn').getAttribute('aria-pressed') === 'false');
    await fromTab({ kind: 'toggle' });
    await this_panel.waitForFunction(() => document.querySelector('#tools-btn').getAttribute('aria-pressed') === 'true');

    // The tab remembers: shown stays shown through a reload, hidden stays hidden.
    const reloaded = async () => {
      await page.reload();
      await page.waitForSelector('annotate-root', { state: 'attached' });
      await new Promise((r) => setTimeout(r, 300));
      return (await fromTab({ kind: 'get-page' })).visible;
    };
    assert.equal(await reloaded(), true, 'still shown after a reload in this tab');
    await fromTab({ kind: 'toggle' });
    assert.equal(await reloaded(), false, 'still hidden after a reload in this tab');

    // Settings: off by default; on, the tools show on every page that opens. The connected server is listed.
    await this_panel.click('#settings-btn');
    await this_panel.waitForSelector('#v-settings:not([hidden])');
    await this_panel.waitForFunction(() => /My site[\s\S]*Disconnect/.test(document.querySelector('#set-servers').textContent));
    assert.equal(await this_panel.isChecked('#set-tools-on-load'), false, 'off by default');
    assert.match(await this_panel.textContent('#set-about'), /Annotate for Coding Agents \d+\.\d+\.\d+ · protocol 1/);
    await this_panel.check('#set-tools-on-load');
    assert.equal(await reloaded(), true, 'shown when the page opens');
    await this_panel.uncheck('#set-tools-on-load');
    await this_panel.click('#settings-back');
    await this_panel.waitForSelector('#v-ready:not([hidden])');
  });

  it('archives, unarchives and deletes a note from its thread’s ⋯', async () => {
    // A new note to manage: the first one is with Claude, so it can't be (the menu says why).
    await page.bringToFront();
    await page.keyboard.press('p');
    await page.mouse.click(400, 300);
    await page.keyboard.type('Temporary note');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    const tempId = () => fromTab({ kind: 'get-page' }).then((t) => t.page.notes.find((n) => n.text === 'Temporary note')?.id);
    await this_panel.bringToFront();
    if (await this_panel.isVisible('#back')) await this_panel.click('#back');
    const row = this_panel.locator('#rows li', { hasText: 'Temporary note' });
    await row.waitFor();
    await row.locator('.row-main').click();
    await this_panel.click('#thread-more');
    await this_panel.click('#thread-menu .mi:has-text("Archive")');
    await this_panel.waitForSelector('#inbox:not([hidden])');
    await this_panel.waitForFunction(() => !/Temporary note/.test(document.querySelector('#rows').textContent));
    assert.equal(await this_panel.isHidden('#archived'), false);
    await this_panel.click('#arch-toggle');
    assert.match(await this_panel.textContent('#arch-rows'), /Temporary note/);
    const id = await tempId();
    let tabNote = (await fromTab({ kind: 'get-page' })).page.notes.find((n) => n.id === id);
    for (let i = 0; i < 20 && !tabNote?.archived; i++) {
      await new Promise((r) => setTimeout(r, 100));
      tabNote = (await fromTab({ kind: 'get-page' })).page.notes.find((n) => n.id === id);
    }
    assert.ok(tabNote.archived, 'the page knows: its mark is off the page');

    // Unarchive from the archived thread; then delete, after the confirmation.
    await this_panel.locator('#arch-rows li', { hasText: 'Temporary note' }).locator('.row-main').click();
    assert.match(await this_panel.textContent('#archived-note'), /Archived/);
    assert.equal(await this_panel.isHidden('#composer'), true, 'no replying in an archived thread');
    await this_panel.click('#thread-more');
    await this_panel.click('#thread-menu .mi:has-text("Unarchive")');
    await this_panel.waitForFunction(() => document.querySelector('#archived-note').hidden);
    await this_panel.click('#thread-more');
    await this_panel.click('#thread-menu .mi.danger');
    await this_panel.waitForSelector('#confirm:not([hidden])');
    assert.match(await this_panel.textContent('#confirm-text'), /can’t be undone/);
    await this_panel.click('#confirm-yes');
    await this_panel.waitForSelector('#inbox:not([hidden])');
    let gone = false;
    for (let i = 0; i < 20 && !gone; i++) {
      await new Promise((r) => setTimeout(r, 100));
      gone = !(await fromTab({ kind: 'get-page' })).page.notes.some((n) => n.id === id);
    }
    assert.ok(gone, 'gone from the page too');
    assert.ok(!(await serverPage()).notes.some((n) => n.id === id), 'and from the server');
  });

  it('sends a note on Enter and opens its conversation in the panel', async () => {
    await this_panel.bringToFront();
    if (await this_panel.isVisible('#back')) await this_panel.click('#back');
    await page.bringToFront();
    await page.keyboard.press('p');
    await page.mouse.click(420, 320);
    await page.keyboard.type('Why is this bold?');
    await page.keyboard.press('Enter');
    await this_panel.waitForFunction(
      () => document.querySelector('#thread-title')?.textContent === 'Why is this bold?' && !document.querySelector('#thread-view').hidden,
    );
    await this_panel.waitForFunction(() => /disabled \(src\/App\.jsx:1\)/.test(document.querySelector('#msgs').textContent));
    assert.match(await this_panel.textContent('#msgs .cb.you'), /Why is this bold\?/);
    // Shift+Enter is a new line, not a send.
    await page.bringToFront();
    await page.keyboard.press('p');
    await page.mouse.click(460, 360);
    await page.keyboard.type('Line one');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('line two');
    await page.keyboard.press('Escape');
    const two = (await fromTab({ kind: 'get-page' })).page.notes.find((n) => n.text.startsWith('Line one'));
    assert.equal(two.text, 'Line one\nline two');
    assert.equal(two.thread.length, 0, 'not sent');
  });

  it('sends it even with the panel closed, and opens the conversation when the panel opens', async () => {
    const id = await tabId();
    await this_panel.close();
    await page.bringToFront();
    await page.keyboard.press('p');
    await page.mouse.click(500, 400);
    await page.keyboard.type('Sent with no panel');
    await page.keyboard.press('Enter');
    let note = null;
    for (let i = 0; i < 40 && !note?.thread?.some((m) => m.from === 'claude'); i++) {
      await new Promise((r) => setTimeout(r, 100));
      note = (await serverPage()).notes.find((n) => n.text === 'Sent with no panel');
    }
    assert.ok(
      note?.thread?.some((m) => m.from === 'claude'),
      'Claude answered without the panel',
    );
    this_panel = await ctx.newPage();
    await this_panel.goto(`chrome-extension://${extId}/panel/panel.html?tab=${id}`);
    await this_panel.waitForFunction(
      () => document.querySelector('#thread-title')?.textContent === 'Sent with no panel' && !document.querySelector('#thread-view').hidden,
    );
  });

  it('adds a site no project lists yet with “Use for this site”', async () => {
    const other = createServer((rq, rs) => {
      rs.writeHead(200, { 'content-type': 'text/html' });
      rs.end('<!doctype html><title>Docs</title><h1>Docs</h1>');
    });
    await new Promise((ok) => other.listen(0, '127.0.0.1', ok));
    const docs = `http://localhost:${other.address().port}`;
    try {
      const p = await ctx.newPage();
      await p.goto(`${docs}/`);
      await p.waitForSelector('annotate-root', { state: 'attached' });
      const id = await sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, docs);
      const panel = await ctx.newPage();
      await panel.goto(`chrome-extension://${extId}/panel/panel.html?tab=${id}`);
      await panel.waitForSelector('#v-servers:not([hidden])');
      assert.equal(await panel.textContent('#servers-h'), 'Which project is this site?');
      assert.equal(await panel.textContent('#sw-name'), 'Pick a project');
      assert.match(await panel.textContent('#servers-k'), /^Running on this machine · \d+$/);
      assert.equal(await panel.textContent('#servers-site'), docs);
      assert.equal(await panel.isHidden('#servers-perm'), true, 'a localhost site needs no permission from Chrome');
      // Pick this test's project by name: other servers on the machine (yours) are listed too.
      await panel.locator('#servers li', { hasText: 'My site' }).locator('button').click();
      await panel.waitForSelector('#v-ready:not([hidden])');
      const project = (await local(s(), 'GET', '/api/project')).body.project;
      assert.ok(project.origins.includes(docs), 'the site joined the project');
      await panel.close();
      await p.close();
    } finally {
      other.close();
    }
  });

  it('replaces tools the extension cut off, and the pencil brings tools back to a page with none', async () => {
    const id = await tabId();
    const inIsolatedWorld = (fn) => sw.evaluate(([t, f]) => chrome.scripting.executeScript({ target: { tabId: t }, func: new Function(f) }), [id, `(${fn})()`]);
    // A copy as an extension reload leaves it: on the page, but no longer connected.
    await inIsolatedWorld(() => {
      globalThis.__vibeAnnotate.alive = () => false;
    });
    await sw.evaluate((t) => chrome.scripting.executeScript({ target: { tabId: t }, files: ['lib/done.js', 'overlay/geometry.js', 'overlay/overlay.js'] }), id);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await page.evaluate(() => document.querySelectorAll('annotate-root').length), 1, 'one set of tools, not two');
    assert.ok((await fromTab({ kind: 'get-page' })).page.notes.length > 0, 'the new copy answers and has the notes');

    // A page with no tools at all: the pencil puts them on.
    await inIsolatedWorld(() => globalThis.__vibeAnnotate.destroy());
    assert.equal(await page.evaluate(() => document.querySelectorAll('annotate-root').length), 0);
    await this_panel.bringToFront();
    await this_panel.click('#tools-btn');
    await this_panel.waitForFunction(() => document.querySelector('#tools-btn').getAttribute('aria-pressed') === 'true');
    assert.equal(await page.evaluate(() => document.querySelectorAll('annotate-root').length), 1);
    assert.equal((await fromTab({ kind: 'get-page' })).visible, true);
  });

  // A page of the site with no notes yet, and the panel on it.
  const FRESH = () => `${origin}/first-run`;
  const freshTab = () => sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, FRESH());
  const fromFresh = (msg) =>
    sw.evaluate(
      async ([u, m]) => {
        const t = (await chrome.tabs.query({})).find((x) => x.url?.startsWith(u));
        return chrome.tabs.sendMessage(t.id, m);
      },
      [FRESH(), msg],
    );
  const until = async (fn, what, ms = 5000) => {
    for (let t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 100))) {
      const v = await fn().catch(() => null);
      if (v) return v;
    }
    assert.fail(`timed out waiting for ${what}`);
  };
  let fresh, freshPanel;

  it('shows a first-run tip beside the pin tool once, and it goes on Got it', async () => {
    await sw.evaluate(() => chrome.storage.local.remove('tips'));
    fresh = await ctx.newPage();
    await fresh.goto(FRESH());
    await fresh.waitForSelector('annotate-root', { state: 'attached' });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await fromFresh({ kind: 'get-page' })).tip, null, 'no tip while the tools are hidden');
    await showTools(FRESH());
    const tip = await until(async () => (await fromFresh({ kind: 'get-page' }))?.tip, 'the tip');
    // Beside the toolbar (on the right of the page), never over the middle of it.
    assert.ok(tip.x > (await fresh.evaluate(() => innerWidth)) / 2, `beside the toolbar: x=${tip.x}`);
    await fresh.mouse.click(tip.x + tip.w / 2, tip.y + tip.h / 2);
    await until(async () => (await fromFresh({ kind: 'get-page' })).tip === null, 'the tip to go');
    assert.deepEqual((await sw.evaluate(() => chrome.storage.local.get('tips'))).tips, { pin: true });
    // Once ever: not on the next page load either.
    await fresh.reload();
    await fresh.waitForSelector('annotate-root', { state: 'attached' });
    await new Promise((r) => setTimeout(r, 500));
    const after = await fromFresh({ kind: 'get-page' });
    assert.equal(after.page.notes.length, 0);
    assert.equal(after.tip, null);
  });

  it('Get started ticks "drop a note" by itself, and ✕ puts it away for good', async () => {
    await sw.evaluate(() => chrome.storage.local.remove('onboarding'));
    freshPanel = await ctx.newPage();
    freshPanel.on('pageerror', (e) => console.log('panel error:', e.message));
    await freshPanel.goto(`chrome-extension://${extId}/panel/panel.html?tab=${await freshTab()}`);
    await freshPanel.waitForSelector('#get-started:not([hidden])');
    assert.equal(await freshPanel.textContent('#gs-n'), '0 of 3');
    assert.match(await freshPanel.textContent('#get-started'), /Drop a pin and write a note[\s\S]*Send it to Claude[\s\S]*Approve a change/);
    assert.ok(await freshPanel.locator('.gs-step[data-step="note"].now').count(), 'step 1 is the one to do');
    await fresh.bringToFront();
    await fresh.keyboard.press('p');
    await fresh.mouse.click(300, 200);
    await fresh.keyboard.type('My first note');
    await fresh.keyboard.press('Escape');
    await fresh.keyboard.press('Escape');
    await freshPanel.bringToFront();
    await freshPanel.waitForFunction(() => document.querySelector('#gs-n').textContent === '1 of 3');
    assert.ok(await freshPanel.locator('.gs-step[data-step="note"].done').count(), 'step 1 ticked');
    assert.ok(await freshPanel.locator('.gs-step[data-step="sent"].now').count(), 'step 2 is next');
    await freshPanel.click('#gs-close');
    await freshPanel.waitForSelector('#get-started', { state: 'hidden' });
    await freshPanel.reload();
    await freshPanel.waitForSelector('#v-ready:not([hidden])');
    await freshPanel.waitForFunction(() => /My first note/.test(document.querySelector('#rows').textContent));
    assert.equal(await freshPanel.isHidden('#get-started'), true, 'still gone after the panel reloads');
    assert.equal((await sw.evaluate(() => chrome.storage.local.get('onboarding'))).onboarding.dismissed, true);
  });

  it("says when Claude isn't listening, and clears it when Claude is back", async () => {
    // No listener has run in these tests: connected to the server, but no Claude session listens.
    await freshPanel.waitForSelector('#listen-notice:not([hidden])');
    assert.match(await freshPanel.textContent('#listen-notice'), /Claude isn't listening[\s\S]*sent ones wait until Claude is back[\s\S]*listen for my notes/);
    assert.equal(await freshPanel.getAttribute('#listen-notice [data-copy]', 'data-copy'), 'listen for my notes');
    const l = listener(dir, sb.env);
    try {
      await freshPanel.waitForSelector('#listen-notice', { state: 'hidden', timeout: 8000 });
    } finally {
      await l.stop();
    }
    // The listener left: after the grace period, the notice is back.
    await freshPanel.waitForSelector('#listen-notice:not([hidden])', { timeout: 8000 });
    await freshPanel.close();
    await fresh.close();
  });

  // The note box as a small chat, on a page of its own, with no side panel open on it.
  const BOX = () => `${origin}/box`;
  const fromBox = (msg) =>
    sw.evaluate(
      async ([u, m]) => {
        const t = (await chrome.tabs.query({})).find((x) => x.url?.startsWith(u));
        return chrome.tabs.sendMessage(t.id, m);
      },
      [BOX(), msg],
    );
  const boxState = async () => (await fromBox({ kind: 'get-page' })).box;
  const press = async (p, name) => {
    const b = (await boxState())?.buttons?.[name];
    assert.ok(b, `the box's ${name} button is showing`);
    await p.mouse.click(b.x, b.y);
  };
  /** Click a note's number on the page. */
  const clickChip = async (p, id) => {
    const st = await fromBox({ kind: 'get-page' });
    const m = st.marks.find((x) => x.id === id);
    const n = st.page.notes.find((x) => x.id === id);
    const [sx, sy] = await p.evaluate(() => [scrollX, scrollY]);
    // A pin's number sits above its point; a box's on its corner.
    await p.mouse.click(m.x - sx, m.y - sy - (n.shape === 'pin' ? 11 : 0));
  };
  let boxPage;
  /** With $ANNOTATE_SHOTS set, a picture of the open box (and the panel beside it) for a person to look at. */
  const shot = async (p, name) => {
    if (!process.env.ANNOTATE_SHOTS) return;
    const r = (await boxState())?.rect;
    if (!r) return;
    await new Promise((ok) => setTimeout(ok, 250));
    await p.screenshot({
      path: join(process.env.ANNOTATE_SHOTS, `${name}.png`),
      clip: { x: Math.max(0, r.x - 24), y: Math.max(0, r.y - 24), width: r.width + 48, height: r.height + 48 },
    });
  };

  it('goes back to the pointer after placing a note', async () => {
    boxPage = await ctx.newPage();
    await boxPage.goto(BOX());
    await boxPage.waitForSelector('annotate-root', { state: 'attached' });
    await new Promise((r) => setTimeout(r, 300));
    await showTools(BOX());
    await boxPage.keyboard.press('p');
    assert.equal((await fromBox({ kind: 'get-page' })).tool, 'pin');
    await boxPage.mouse.click(300, 220);
    assert.equal((await fromBox({ kind: 'get-page' })).tool, null, 'no tool lit after the pin');
    await boxPage.keyboard.type('Why is this here?');
    await boxPage.keyboard.press('Escape');
    // The next click is just a click: no second note.
    await boxPage.mouse.click(520, 300);
    assert.equal((await fromBox({ kind: 'get-page' })).page.notes.length, 1);
    // Picking a tool again still works, and a box drawn with it puts the pointer back too.
    await boxPage.keyboard.press('b');
    await boxPage.mouse.move(600, 380);
    await boxPage.mouse.down();
    await boxPage.mouse.move(700, 440, { steps: 4 });
    await boxPage.mouse.up();
    const st = await fromBox({ kind: 'get-page' });
    assert.equal(st.page.notes.length, 2);
    assert.equal(st.tool, null);
    await boxPage.keyboard.press('Escape');
  });

  it('closes the note box with its ✕, keeping what was typed', async () => {
    const id = (await fromBox({ kind: 'get-page' })).page.notes.find((n) => n.shape === 'box').id;
    await clickChip(boxPage, id);
    assert.equal((await boxState())?.mode, 'note');
    await boxPage.keyboard.type('Too wide');
    await press(boxPage, 'close');
    const st = await fromBox({ kind: 'get-page' });
    assert.equal(st.editing, null, 'closed');
    assert.equal(st.box, null);
    assert.equal(st.page.notes.find((n) => n.id === id).text, 'Too wide');
  });

  it('starts a new note like a new chat: a header with ⋮, the composer with ↑, no Done or Delete buttons', async () => {
    await boxPage.keyboard.press('p');
    await boxPage.mouse.click(420, 520);
    const b = await boxState();
    assert.equal(b.mode, 'note');
    assert.equal(b.title, `Note ${(await fromBox({ kind: 'get-page' })).page.notes.length}`, 'its number until it has words');
    assert.equal(b.body, false, 'no conversation yet: no body');
    assert.equal(b.placeholder, 'Ask, or say what to do…');
    assert.equal(b.hint, 'Goes to Claude · Enter sends, Shift+Enter for a line');
    assert.equal(b.send, 'Send');
    assert.ok(b.buttons.send, 'the ↑ send button shows');
    assert.ok(b.buttons.more, 'the ⋮ button shows');
    assert.ok(!b.labels.includes('Done') && !b.labels.includes('Delete'), `no Done or Delete buttons: ${b.labels.join(', ')}`);
    assert.ok(b.rect.width >= 330 && b.rect.width <= 350, `about 340px wide: ${b.rect.width}`);
    await boxPage.keyboard.type('Sent with the arrow');
    const typed = await boxState();
    assert.equal(typed.title, 'Sent with the arrow', 'the title is its first words');
    await shot(boxPage, 'new-note');
    // ↑ sends it, as Enter does: the box closes and Claude answers.
    const id = typed.id;
    await press(boxPage, 'send');
    assert.equal((await fromBox({ kind: 'get-page' })).editing, null, 'the box closed');
    await until(
      async () => (await serverPageAt(BOX()))?.notes.find((n) => n.id === id)?.thread?.some((m) => m.from === 'claude'),
      'Claude’s answer to the note sent with ↑',
      10000,
    );
    const sent = (await serverPageAt(BOX())).notes.find((n) => n.id === id);
    assert.equal(sent.thread[0].text, 'Sent with the arrow');
    assert.equal(await boxPage.evaluate(() => window.__shortcuts || 0), 0, "the site's shortcuts never saw the typing");
    // Opened again, it is a conversation: the reply placeholder, the title, Done's status chip only if done.
    await new Promise((r) => setTimeout(r, 300));
    await clickChip(boxPage, id);
    const chat = await until(async () => {
      const x = await boxState();
      return x?.mode === 'chat' && x.messages.length >= 2 && x.live === null && x;
    }, 'the conversation in the box');
    assert.equal(chat.placeholder, 'Reply: ask, or say what to do…');
    assert.equal(chat.title, 'Sent with the arrow');
    assert.equal(chat.body, true);
    await shot(boxPage, 'conversation');
    await boxPage.keyboard.press('Escape');
  });

  it('shows a note’s conversation in its box, and a reply from there streams in without the side panel', async () => {
    const pagesBefore = ctx.pages().length;
    const id = (await fromBox({ kind: 'get-page' })).page.notes.find((n) => n.shape === 'pin').id;
    // Send the pin's note (Enter in its box): with no panel on this tab, the background asks Claude.
    await clickChip(boxPage, id);
    await boxPage.keyboard.press('Enter');
    await until(
      async () => (await serverPageAt(BOX()))?.notes.find((n) => n.id === id)?.thread?.some((m) => m.from === 'claude'),
      'Claude’s answer to the note',
      10000,
    );
    // Its number opens the conversation in the box.
    await new Promise((r) => setTimeout(r, 300));
    await clickChip(boxPage, id);
    const shown = await until(async () => {
      const b = await boxState();
      return b?.mode === 'chat' && b.messages.length >= 2 && b;
    }, 'the conversation in the box');
    assert.deepEqual(
      shown.messages.map((m) => m.from),
      ['you', 'claude'],
    );
    assert.match(shown.messages[0].text, /Why is this here\?/);
    assert.match(shown.messages[1].text, /disabled \(src\/App\.jsx:1\)/);
    // A long answer: it streams in the box, the number shimmers, and Stop ends it.
    await boxPage.keyboard.type('Tell me more, SLOW');
    await boxPage.keyboard.press('Enter');
    await until(async () => /slow/.test((await boxState())?.live || ''), 'the answer streaming in the box');
    assert.deepEqual((await fromBox({ kind: 'get-page' })).thinking, [id], 'its number shimmers while Claude answers');
    await press(boxPage, 'send'); // Stop, while it answers
    await until(async () => (await boxState())?.live === null, 'the answer to stop');
    await until(async () => (await fromBox({ kind: 'get-page' })).thinking.length === 0, 'the shimmer to stop');
    // A reply that finishes: it lands in the box.
    await boxPage.keyboard.type('And why grey?');
    await boxPage.keyboard.press('Enter');
    const done = await until(
      async () => {
        const b = await boxState();
        return b?.live === null && b.messages.length === 6 && b;
      },
      'the second answer in the box',
      10000,
    );
    assert.deepEqual(
      done.messages.map((m) => m.from),
      ['you', 'claude', 'you', 'claude', 'you', 'claude'],
    );
    assert.match(done.messages[3].text, /\(stopped\)/);
    assert.match(done.messages[5].text, /disabled/);
    const saved = (await serverPageAt(BOX())).notes.find((n) => n.id === id).thread;
    assert.equal(saved.length, 6, 'the same conversation on the server');
    assert.equal(ctx.pages().length, pagesBefore, 'no side panel opened for it');
    await boxPage.keyboard.press('Escape');
  });

  it('shows the Done card in the note box too: Commit and open a PR, Merge it asks first, Refresh page reloads', async () => {
    const id = (await fromBox({ kind: 'get-page' })).page.notes.find((n) => n.shape === 'pin').id;
    const token = await connectToken(srv.port, `chrome-extension://${extId}`);
    const ext = (m, p, b) => req(srv.port, m, p, { headers: { origin: `chrome-extension://${extId}`, authorization: `Bearer ${token}` }, body: b });
    const d = await ext('POST', '/api/dispatch', { action: 'fix-now', url: BOX(), noteIds: [id] });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    await local(s(), 'POST', `/api/jobs/${d.body.job.id}/start`, {});
    editApp('Carry on', 'Onwards');
    await local(s(), 'POST', `/api/jobs/${d.body.job.id}/done`, { summary: 'Renamed the button to Onwards.', files: ['src/App.jsx'] });
    await until(async () => (await serverPageAt(BOX()))?.notes.find((n) => n.id === id)?.status === 'done', 'the note to be done');
    await new Promise((r) => setTimeout(r, 300));
    await clickChip(boxPage, id);
    const shown = await until(async () => (await boxState())?.done?.title === 'Changed on your site' && (await boxState()).done, 'the Done card in the box');
    assert.equal(shown.summary, 'Renamed the button to Onwards.');
    assert.deepEqual(shown.buttons, ['Refresh page', 'Commit and open a PR', 'Undo']);
    assert.equal((await boxState()).status, 'Done', 'the panel’s status chip in the header');
    await shot(boxPage, 'done');
    // Commit and open a PR: the follow-up, then what's going on.
    await press(boxPage, 'do:pr');
    await until(async () => /Committing and opening a PR…/.test((await boxState())?.done?.working || ''), 'the working line in the box');
    const pr = await lastJob();
    assert.equal(pr.action, 'pr');
    assert.equal(pr.parent, d.body.job.id);
    await local(s(), 'POST', `/api/jobs/${pr.id}/start`, {});
    await local(s(), 'POST', `/api/jobs/${pr.id}/done`, {
      summary: 'Opened #13.',
      links: ['https://github.com/me/site/pull/13'],
      branch: 'vibe/onwards',
      base: 'main',
    });
    const opened = await until(
      async () => (await boxState())?.done?.title === 'Pull request opened' && (await boxState()).done,
      'Pull request opened in the box',
    );
    assert.equal(opened.linkText, 'Open PR #13 ↗');
    assert.deepEqual(opened.buttons, ['Refresh page', 'Merge it']);
    // Merge it asks first; Cancel leaves it.
    await press(boxPage, 'do:merge-pr');
    assert.equal((await boxState()).done.confirm, 'Merge this pull request into main?');
    await press(boxPage, 'do:dc-no');
    assert.equal((await boxState()).done.confirm, '');
    assert.equal((await lastJob()).id, pr.id, 'nothing yet');
    // Refresh page reloads the page itself.
    await boxPage.evaluate(() => (window.__before = 1));
    const loaded = boxPage.waitForEvent('load');
    await press(boxPage, 'do:refresh');
    await loaded;
    assert.equal(await boxPage.evaluate(() => window.__before), undefined, 'a fresh page');
    await boxPage.waitForSelector('annotate-root', { state: 'attached' });
    await until(async () => (await fromBox({ kind: 'get-page' }).catch(() => null))?.page?.notes?.length, 'the notes back after the reload');
  });

  it('deletes from the note box’s ⋮ menu: asks first by default, and deletes at once with the setting off', async () => {
    const id = (await fromBox({ kind: 'get-page' })).page.notes.find((n) => n.shape === 'box').id;
    await clickChip(boxPage, id);
    assert.equal((await boxState()).buttons.del, undefined, 'no Delete button in the box itself');
    await press(boxPage, 'more');
    assert.deepEqual((await boxState()).menu, ['Archive', 'Delete…'], 'the panel’s items for a note');
    await shot(boxPage, 'menu');
    await press(boxPage, 'mi:delete');
    const asking = await until(async () => (await boxState())?.confirm && (await boxState()), 'the delete strip');
    assert.equal(asking.menu, null, 'the menu closed');
    assert.equal(asking.confirmText, 'Delete this note and its conversation?');
    await shot(boxPage, 'confirm');
    await press(boxPage, 'no');
    assert.equal((await boxState()).confirm, false);
    assert.ok(
      (await fromBox({ kind: 'get-page' })).page.notes.some((n) => n.id === id),
      'still there',
    );
    // Esc closes the menu first, not the box.
    await press(boxPage, 'more');
    await boxPage.keyboard.press('Escape');
    assert.equal((await boxState())?.menu, null, 'Esc closed the menu');
    assert.ok(await boxState(), 'the box stays open');
    await press(boxPage, 'more');
    await press(boxPage, 'mi:delete');
    await until(async () => (await boxState())?.confirm, 'the delete strip');
    await press(boxPage, 'yes');
    assert.ok(!(await fromBox({ kind: 'get-page' })).page.notes.some((n) => n.id === id), 'deleted');
    // Settings › Ask before deleting, off: straight away.
    await sw.evaluate(async () => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, askBeforeDelete: false } });
    });
    await boxPage.keyboard.press('p');
    await boxPage.mouse.click(640, 420);
    await boxPage.keyboard.type('Gone soon');
    const temp = (await fromBox({ kind: 'get-page' })).page.notes.find((n) => n.text === 'Gone soon').id;
    await press(boxPage, 'more');
    await press(boxPage, 'mi:delete');
    await until(async () => !(await fromBox({ kind: 'get-page' })).page.notes.some((n) => n.id === temp), 'the note to go');
    assert.ok(!(await fromBox({ kind: 'get-page' })).page.notes.some((n) => n.id === temp), 'deleted without asking');
    await sw.evaluate(async () => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, askBeforeDelete: true } });
    });
    await boxPage.close();
  });

  it('refuses the extension origin trick from a web page', async () => {
    // A page can't make the browser send an extension Origin; the most it can do is call with its own.
    const r = await page.evaluate(async (p) => {
      try {
        const res = await fetch(`http://127.0.0.1:${p}/api/project`, { method: 'GET' });
        return res.status;
      } catch {
        return 'blocked';
      }
    }, srv.port);
    assert.ok(r === 'blocked' || r === 403, `got ${r}`);
    void EXT_ORIGIN;
  });

  it('shows a code to approve in Claude Code when it connects outside the window after setup', async () => {
    // Forget this browser's token, as Settings › Disconnect does: the next Connect is a new one.
    await sw.evaluate(() => chrome.storage.local.remove('tokens'));
    const id = await tabId();
    const panel = await ctx.newPage();
    await panel.goto(`chrome-extension://${extId}/panel/panel.html?tab=${id}`);
    await panel.waitForSelector('#v-servers:not([hidden])');
    await panel.click('#servers button');
    await panel.waitForSelector('#servers-approve:not([hidden])');
    const code = await panel.textContent('#approve-code');
    assert.match(code, /^\d{4}$/);
    assert.match(await panel.textContent('#servers-approve'), new RegExp(`Approve it in Claude Code: it will ask whether this panel shows code ${code}`));
    // The user says yes in Claude Code, which approves it.
    assert.deepEqual(
      (await local(s(), 'GET', '/api/connect/requests')).body.requests.map((r) => r.code),
      [code],
    );
    assert.equal((await local(s(), 'POST', '/api/connect/approve', { code })).status, 200);
    await panel.waitForSelector('#v-ready:not([hidden])', { timeout: 8000 });
    assert.equal(await panel.isHidden('#servers-approve'), true);
    await panel.close();
  });
});
