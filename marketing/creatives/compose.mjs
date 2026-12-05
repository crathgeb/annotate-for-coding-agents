#!/usr/bin/env node
// Frames the raw captures (shoot-stills.mjs) into the store's images: five 1280×800 screenshots, the
// 440×280 small tile, the 1400×560 marquee and a 1280×640 social preview for GitHub. The captures are
// unedited; this only puts them in a browser window with a caption.
//   node marketing/creatives/compose.mjs
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HERE, out, PANEL, ROOT, SITE } from './stage.mjs';

const RAW = join(HERE, 'raw');
const OUT = out('store');
const BUILD = out('build');
copyFileSync(join(ROOT, 'marketing/brand/logo/logo-512.png'), join(BUILD, 'logo.png'));
copyFileSync(join(ROOT, 'docs/assets/how-it-works-dark.svg'), join(BUILD, 'diagram.svg'));
const raw = (f) => pathToFileURL(join(RAW, f)).href;

const CSS = `
* { box-sizing: border-box; margin: 0; }
html, body { width: 100%; height: 100%; overflow: hidden; }
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Helvetica, Arial, sans-serif; color: #e8edf5; -webkit-font-smoothing: antialiased;
  background: radial-gradient(900px 500px at 15% -10%, rgba(76,141,255,.35), transparent 60%), radial-gradient(800px 520px at 95% 0%, rgba(139,92,246,.33), transparent 60%), linear-gradient(180deg, #0f1322, #0a0d15); }
.ink { background: linear-gradient(120deg, #8cc8ff, #7d95ff 50%, #c19bff); -webkit-background-clip: text; background-clip: text; color: transparent; }

/* A Chrome window in its dark theme, with the side panel open. */
.win { position: absolute; width: ${SITE.width + PANEL.width + 1}px; border-radius: 14px; overflow: hidden; background: #202124; box-shadow: 0 40px 100px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.09); transform-origin: top left; }
.tabs { height: 40px; display: flex; align-items: flex-end; gap: 8px; padding: 0 12px; background: #202124; }
.lights { display: flex; gap: 8px; align-self: center; margin-right: 10px; }
.lights i { width: 12px; height: 12px; border-radius: 50%; background: #ff5f57; } .lights i:nth-child(2) { background: #febc2e; } .lights i:nth-child(3) { background: #28c840; }
.tab { position: relative; height: 32px; width: 240px; display: flex; align-items: center; gap: 8px; padding: 0 12px; border-radius: 9px 9px 0 0; background: #35363a; font-size: 12.5px; color: #e8eaed; white-space: nowrap; overflow: hidden; }
.tab .fav { width: 14px; height: 14px; border-radius: 4px; background: linear-gradient(135deg,#818cf8,#4f46e5); transform: rotate(45deg) scale(.8); flex: none; }
.tab .x { margin-left: auto; color: #9aa0a6; }
.bar { height: 44px; display: flex; align-items: center; gap: 14px; padding: 0 14px; background: #35363a; color: #9aa0a6; font-size: 16px; }
.url { flex: 1; height: 32px; display: flex; align-items: center; gap: 10px; padding: 0 16px; border-radius: 16px; background: #202124; color: #e8eaed; font-size: 14px; }
.url .lock { color: #9aa0a6; font-size: 12px; }
.ext { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; background: rgba(138,180,248,.2); }
.ext img { width: 18px; height: 18px; }
.body { display: flex; height: ${SITE.height}px; background: #fff; }
.body .site { width: ${SITE.width}px; height: ${SITE.height}px; display: block; }
.side { width: 401px; border-left: 1px solid #3c4043; background: #0d1117; display: flex; flex-direction: column; }
.side img { width: ${PANEL.width}px; height: ${PANEL.height}px; display: block; }

.cap { position: absolute; left: 0; right: 0; text-align: center; }
.cap h1 { font-size: 44px; line-height: 1.1; letter-spacing: -.03em; font-weight: 760; }
.cap p { margin-top: 12px; font-size: 19px; color: #a9b3c7; }
`;

const chrome = (site, panel) => `
<div class="tabs"><div class="lights"><i></i><i></i><i></i></div><div class="tab"><span class="fav"></span>Kitefin · Invoicing for small studios<span class="x">✕</span></div></div>
<div class="bar"><span>←</span><span>→</span><span>↻</span><div class="url"><span class="lock">ⓘ</span>localhost:5173</div><span class="ext"><img src="logo.png"></span><span>⋮</span></div>
<div class="body"><img class="site" src="${site}"><div class="side"><img src="${panel}"></div></div>`;

const SHOTS = [
  {
    id: '1-draw',
    h: '<span class="ink">Draw</span> on the site you’re building.',
    p: 'Boxes, circles, arrows, pins and sticky notes, attached to the elements under them.',
  },
  {
    id: '2-ask',
    h: '<span class="ink">Ask</span> Claude about anything on the page.',
    p: 'Every note is its own conversation. Claude reads your repo and answers; chat changes nothing.',
  },
  {
    id: '3-approve',
    h: 'Nothing changes until you <span class="ink">say so</span>.',
    p: 'Fix it now, try it in a git worktree, or file a GitHub issue. You choose.',
  },
  {
    id: '4-done',
    h: 'Done, with <span class="ink">Undo</span>.',
    p: 'Refresh to see the change, commit and open a pull request, or undo it.',
  },
];

function shotHtml(s) {
  const scale = 1180 / (SITE.width + PANEL.width + 1);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>
<div class="cap" style="top:30px"><h1>${s.h}</h1><p>${s.p}</p></div>
<div class="win" style="left:50px;top:142px;transform:scale(${scale})">${chrome(raw(`${s.id}-site.png`), raw(`${s.id}-panel.png`))}</div>
</body></html>`;
}

const diagramHtml = () => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}
.dia { position: absolute; left: 60px; top: 196px; width: 1160px; border-radius: 22px; box-shadow: 0 40px 100px rgba(0,0,0,.5), 0 0 0 1px rgba(255,255,255,.08); }
.foot { position: absolute; left: 0; right: 0; bottom: 44px; text-align: center; color: #8b95a8; font-size: 17px; }
.foot b { color: #d7def0; font-weight: 600; }
</style></head><body>
<div class="cap" style="top:46px"><h1><span class="ink">Local</span> and open source.</h1><p>Notes go to a server on 127.0.0.1 and your own Claude Code session. No account, no analytics.</p></div>
<img class="dia" src="diagram.svg">
<p class="foot"><b>MIT licensed</b> · github.com/crathgeb/annotate-for-coding-agents</p>
</body></html>`;

// A crop of the real window for the tiles: the fixed button and the Done card.
const cropWin = (left, top, scale) =>
  `<div class="win" style="left:${left}px;top:${top}px;transform:scale(${scale})">${chrome(raw('4-done-site.png'), raw('4-done-panel.png'))}</div>`;

const brand = (size) => `<div class="brand" style="font-size:${size}px"><img src="logo.png"><span>Annotate for<br>Coding Agents</span></div>`;
const BRAND_CSS = `.brand { display: flex; align-items: center; gap: .55em; font-weight: 760; letter-spacing: -.025em; line-height: 1.02; }
.brand img { width: 2.3em; height: 2.3em; filter: drop-shadow(0 10px 24px rgba(91,108,246,.5)); }`;

const smallTile = () => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}${BRAND_CSS}
.wrap { position: absolute; inset: 0; padding: 34px 30px; display: flex; flex-direction: column; justify-content: center; gap: 22px; }
.tag { font-size: 21px; font-weight: 650; letter-spacing: -.015em; line-height: 1.25; }
</style></head><body><div class="wrap">${brand(27)}<p class="tag">Draw on your site.<br><span class="ink">Approve the fix.</span></p></div></body></html>`;

const marquee = (w, h, scale, left, top) => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}${BRAND_CSS}
.copy { position: absolute; left: 80px; top: 0; bottom: 0; width: 460px; display: flex; flex-direction: column; justify-content: center; gap: 26px; }
.tag { font-size: 40px; font-weight: 750; letter-spacing: -.03em; line-height: 1.08; }
.sub { font-size: 19px; color: #a9b3c7; line-height: 1.45; }
</style></head><body>
${cropWin(left, top, scale)}
<div class="copy">${brand(30)}<p class="tag">Draw on your site.<br><span class="ink">Approve the fix.</span></p><p class="sub">A Chrome extension for Claude Code.<br>Free and open source.</p></div>
</body></html>`;

const { chromium } = await import('playwright-core');
const browser = await chromium.launch();
async function render(name, html, width, height) {
  const f = join(BUILD, `${name}.html`);
  writeFileSync(f, html);
  const p = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await p.goto(pathToFileURL(f).href);
  await p.waitForLoadState('networkidle');
  await p.screenshot({ path: join(OUT, `${name}.png`) });
  await p.close();
  console.log(`${name}.png ${width}×${height}`);
}

for (const s of SHOTS) await render(`screenshot-${s.id}`, shotHtml(s), 1280, 800);
await render('screenshot-5-local', diagramHtml(), 1280, 800);
await render('small-tile', smallTile(), 440, 280);
await render('marquee', marquee(1400, 560, 0.68, 650, 70), 1400, 560);
await render('social-preview', marquee(1280, 640, 0.66, 590, 110), 1280, 640);
await render('youtube-thumbnail', marquee(1280, 720, 0.72, 580, 130), 1280, 720);
await browser.close();
