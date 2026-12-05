#!/usr/bin/env node
// Turns the recording (record-video.mjs) into:
//   video/demo-1080p.mp4      the listing and launch video, 1920×1080, captions burned in, end card
//   video/demo-vertical.mp4   a 1080×1920 cut for X and Shorts, sped up to about 20 s
//   video/demo-web.mp4        a smaller 1280×720 copy for the landing page
//   video/demo.gif            the README's GIF, 960 wide
// Captions and frames are rendered as images by Chromium; ffmpeg only scales, places and fades them.
//   node marketing/creatives/edit-video.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HERE, out, ROOT } from './stage.mjs';

const REC = join(HERE, 'recording');
const VID = out('video');
const BUILD = out('build');
copyFileSync(join(ROOT, 'marketing/brand/logo/logo-512.png'), join(BUILD, 'logo.png'));
const { beats, site, panel } = JSON.parse(readFileSync(join(REC, 'timeline.json'), 'utf8'));
const T0 = beats.start;
const LEN = beats.end - T0;
const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });

// ---------- 1. each stream as a constant-rate clip, from the start beat ----------
function concatList(name, frames) {
  let i = frames.findLastIndex((f) => f.t <= T0);
  if (i < 0) i = 0;
  const lines = [];
  for (let k = i; k < frames.length; k++) {
    const from = Math.max(frames[k].t, T0);
    const to = Math.min(k + 1 < frames.length ? frames[k + 1].t : beats.end, beats.end);
    if (to <= from) continue;
    lines.push(`file '${join(REC, name, frames[k].f)}'`, `duration ${(to - from).toFixed(4)}`);
  }
  lines.push(`file '${join(REC, name, frames.at(-1).f)}'`);
  const f = join(BUILD, `${name}.txt`);
  writeFileSync(f, lines.join('\n') + '\n');
  return f;
}
for (const [name, frames] of [
  ['site', site],
  ['panel', panel],
])
  ff([
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    concatList(name, frames),
    '-vf',
    'fps=30,format=yuv420p',
    '-c:v',
    'libx264',
    '-crf',
    '12',
    '-preset',
    'medium',
    join(BUILD, `${name}.mp4`),
  ]);

// ---------- 2. the frame, the captions and the end card, as images ----------
// 1920×1080: a Chrome window scaled 1.12× (site 960×680 → 1076×762, panel 500×680 → 560×762).
const L = { left: 142, top: 186, bar: 94, siteW: 1076, panelW: 560, h: 762 };
L.siteX = L.left;
L.panelX = L.left + L.siteW + 1;
L.y = L.top + L.bar;

const BG = `background: radial-gradient(1300px 700px at 12% -15%, rgba(76,141,255,.36), transparent 60%), radial-gradient(1100px 700px at 96% -5%, rgba(139,92,246,.34), transparent 60%), linear-gradient(180deg, #0f1322, #0a0d15);`;
const BASE = `* { box-sizing: border-box; margin: 0; } html, body { width: 100%; height: 100%; overflow: hidden; }
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Helvetica, Arial, sans-serif; color: #e8edf5; -webkit-font-smoothing: antialiased; }
.ink { background: linear-gradient(120deg, #8cc8ff, #7d95ff 50%, #c19bff); -webkit-background-clip: text; background-clip: text; color: transparent; }`;

const frameHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${BASE}
body { ${BG} }
.win { position: absolute; left: ${L.left}px; top: ${L.top}px; width: ${L.siteW + 1 + L.panelW}px; height: ${L.bar + L.h}px; border-radius: 16px; overflow: hidden; background: #202124; box-shadow: 0 50px 120px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.09); }
.tabs { height: 45px; display: flex; align-items: flex-end; gap: 9px; padding: 0 14px; }
.lights { display: flex; gap: 9px; align-self: center; margin-right: 12px; } .lights i { width: 13px; height: 13px; border-radius: 50%; background: #ff5f57; } .lights i:nth-child(2) { background: #febc2e; } .lights i:nth-child(3) { background: #28c840; }
.tab { height: 36px; width: 270px; display: flex; align-items: center; gap: 9px; padding: 0 14px; border-radius: 10px 10px 0 0; background: #35363a; font-size: 14px; color: #e8eaed; white-space: nowrap; }
.tab .fav { width: 15px; height: 15px; border-radius: 4px; background: linear-gradient(135deg,#818cf8,#4f46e5); transform: rotate(45deg) scale(.8); }
.bar { height: 49px; display: flex; align-items: center; gap: 16px; padding: 0 16px; background: #35363a; color: #9aa0a6; font-size: 18px; }
.url { flex: 1; height: 35px; display: flex; align-items: center; gap: 10px; padding: 0 18px; border-radius: 18px; background: #202124; color: #e8eaed; font-size: 15.5px; }
.ext { width: 31px; height: 31px; border-radius: 50%; display: grid; place-items: center; background: rgba(138,180,248,.2); } .ext img { width: 20px; }
.side-line { position: absolute; left: ${L.siteW}px; top: ${L.bar}px; width: 1px; height: ${L.h}px; background: #3c4043; }
</style></head><body><div class="win">
<div class="tabs"><div class="lights"><i></i><i></i><i></i></div><div class="tab"><span class="fav"></span>Kitefin · Invoicing for small studios</div></div>
<div class="bar"><span>←</span><span>→</span><span>↻</span><div class="url">localhost:5173</div><span class="ext"><img src="logo.png"></span><span>⋮</span></div>
<div class="side-line"></div></div></body></html>`;

const CAPS = [
  { id: 'cap1', h: '<span class="ink">Draw</span> on the site you’re building.', from: 0, to: beats.ask - T0 + 0.4 },
  { id: 'cap2', h: '<span class="ink">Ask</span> Claude about anything on the page.', from: beats.ask - T0 + 0.4, to: beats.approve - T0 },
  { id: 'cap3', h: 'Nothing changes until you <span class="ink">say so</span>.', from: beats.approve - T0, to: beats.done - T0 },
  { id: 'cap4', h: 'Done, with <span class="ink">Undo</span>.', from: beats.done - T0, to: LEN },
];
const capHtml = (h, w, top, size) => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${BASE}
html, body { background: transparent; } h1 { position: absolute; left: 0; right: 0; top: ${top}px; text-align: center; font-size: ${size}px; line-height: 1.12; letter-spacing: -.03em; font-weight: 760; padding: 0 60px; }
</style></head><body><h1>${h}</h1></body></html>`;

const endHtml = (w, h, s) => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${BASE}
body { ${BG} display: grid; place-items: center; text-align: center; }
.c { display: grid; justify-items: center; gap: ${28 * s}px; }
img { width: ${150 * s}px; filter: drop-shadow(0 20px 50px rgba(91,108,246,.55)); }
h1 { font-size: ${64 * s}px; letter-spacing: -.035em; font-weight: 770; }
p { font-size: ${26 * s}px; color: #a9b3c7; }
code { display: inline-block; margin-top: ${6 * s}px; padding: ${12 * s}px ${20 * s}px; border-radius: 12px; background: rgba(10,13,19,.8); border: 1px solid #2b3445; font: ${21 * s}px ui-monospace, SFMono-Regular, Menlo, monospace; color: #d2dcf0; }
</style></head><body><div class="c"><img src="logo.png"><h1>Annotate for Coding Agents</h1>
<p>A Chrome extension for Claude Code. Free and open source.</p>
<code>/plugin marketplace add crathgeb/annotate-for-coding-agents</code>
<p style="font-size:${20 * s}px">github.com/crathgeb/annotate-for-coding-agents</p></div></body></html>`;

const { chromium } = await import('playwright-core');
const browser = await chromium.launch();
async function png(name, html, width, height, transparent = false) {
  const f = join(BUILD, `${name}.html`);
  writeFileSync(f, html);
  const p = await browser.newPage({ viewport: { width, height } });
  await p.goto(pathToFileURL(f).href);
  await p.waitForLoadState('networkidle');
  const outFile = join(BUILD, `${name}.png`);
  await p.screenshot({ path: outFile, omitBackground: transparent });
  await p.close();
  return outFile;
}
const framePng = await png('v-frame', frameHtml, 1920, 1080);
const capPngs = [];
for (const c of CAPS) capPngs.push(await png(`v-${c.id}`, capHtml(c.h, 1920, 62, 60), 1920, 180, true));
const vCapPngs = [];
for (const c of CAPS) vCapPngs.push(await png(`vv-${c.id}`, capHtml(c.h, 1080, 120, 66), 1080, 360, true));
const endPng = await png('v-end', endHtml(1920, 1080, 1), 1920, 1080);
// The vertical frame: the site and the panel as two cards.
const V = { sx: 40, sy: 372, sw: 1000, sh: Math.round((1000 * 680) / 960 / 2) * 2, pw: 820, ph: 760 };
V.px = (1080 - V.pw) / 2;
V.py = V.sy + V.sh + 44;
const card = (x, y, w, h) =>
  `<div style="position:absolute;left:${x - 3}px;top:${y - 3}px;width:${w + 6}px;height:${h + 6}px;border-radius:14px;background:#202124;box-shadow:0 30px 80px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.1)"></div>`;
const vFramePng = await png(
  'vv-frame',
  `<!DOCTYPE html><html><head><style>${BASE} body { ${BG} }</style></head><body>${card(V.sx, V.sy, V.sw, V.sh)}${card(V.px, V.py, V.pw, V.ph)}</body></html>`,
  1080,
  1920,
);
const vEndPng = await png('vv-end', endHtml(1080, 1920, 0.9), 1080, 1920);
await browser.close();

// ---------- 3. compose ----------
const capFilters = (pngIdx, startLabel) => {
  let f = '';
  let last = startLabel;
  CAPS.forEach((c, i) => {
    const fadeIn = i === 0 ? '' : `,fade=t=in:st=${c.from.toFixed(2)}:d=0.35:alpha=1`;
    const fadeOut = i === CAPS.length - 1 ? '' : `,fade=t=out:st=${(c.to - 0.35).toFixed(2)}:d=0.35:alpha=1`;
    f += `[${pngIdx + i}:v]format=rgba${fadeIn}${fadeOut}[c${i}];[${last}][c${i}]overlay=0:0:enable='between(t,${Math.max(0, c.from - 0.4).toFixed(2)},${(c.to + 0.4).toFixed(2)})'[k${i}];`;
    last = `k${i}`;
  });
  return { f, last };
};

const END = 4.2;
const XF = 0.7;
// Landscape.
{
  const inputs = ['-loop', '1', '-t', LEN.toFixed(2), '-i', framePng, '-i', join(BUILD, 'site.mp4'), '-i', join(BUILD, 'panel.mp4')];
  for (const p of capPngs) inputs.push('-loop', '1', '-t', LEN.toFixed(2), '-i', p);
  inputs.push('-loop', '1', '-t', END.toFixed(2), '-i', endPng);
  const caps = capFilters(3, 'b');
  const filter =
    `[1:v]scale=${L.siteW}:${L.h}:flags=lanczos[s];[2:v]scale=${L.panelW}:${L.h}:flags=lanczos[p];` +
    `[0:v][s]overlay=${L.siteX}:${L.y}[a];[a][p]overlay=${L.panelX}:${L.y}[b];` +
    caps.f +
    `[${caps.last}]fps=30,format=yuv420p,settb=AVTB[main];[${3 + CAPS.length}:v]fps=30,format=yuv420p,settb=AVTB[end];` +
    `[main][end]xfade=transition=fade:duration=${XF}:offset=${(LEN - XF).toFixed(2)}[v]`;
  ff([
    ...inputs,
    '-filter_complex',
    filter,
    '-map',
    '[v]',
    '-c:v',
    'libx264',
    '-crf',
    '17',
    '-preset',
    'slow',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    join(VID, 'demo-1080p.mp4'),
  ]);
  ff([
    '-i',
    join(VID, 'demo-1080p.mp4'),
    '-vf',
    'scale=1280:-2:flags=lanczos',
    '-c:v',
    'libx264',
    '-crf',
    '24',
    '-preset',
    'slow',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-an',
    join(VID, 'demo-web.mp4'),
  ]);
  // The README GIF: the story without the end card, a little faster.
  ff([
    '-t',
    LEN.toFixed(2),
    '-i',
    join(VID, 'demo-1080p.mp4'),
    '-vf',
    'setpts=PTS/1.3,fps=12,scale=960:-1:flags=lanczos,split[x][y];[x]palettegen=max_colors=160:stats_mode=diff[pal];[y][pal]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    join(VID, 'demo.gif'),
  ]);
}
// Vertical, about 20 s: the site on top, the bottom of the panel (where the answers and the form are) below.
{
  const SPEED = LEN / 19;
  const vLen = LEN / SPEED;
  const { sw, sh, pw, ph } = V; // the panel: its bottom ph px, scaled to pw wide
  const inputs = ['-loop', '1', '-t', vLen.toFixed(2), '-i', vFramePng, '-i', join(BUILD, 'site.mp4'), '-i', join(BUILD, 'panel.mp4')];
  for (const p of vCapPngs) inputs.push('-loop', '1', '-t', LEN.toFixed(2), '-i', p);
  inputs.push('-loop', '1', '-t', END.toFixed(2), '-i', vEndPng);
  const caps = capFilters(3, 'b');
  const filter =
    `[1:v]scale=${sw}:${sh}:flags=lanczos,setpts=PTS/${SPEED.toFixed(4)}[s];` +
    `[2:v]scale=${pw}:-2:flags=lanczos,crop=${pw}:${ph}:0:ih-${ph},setpts=PTS/${SPEED.toFixed(4)}[p];` +
    `[0:v][s]overlay=${V.sx}:${V.sy}[a];[a][p]overlay=${V.px}:${V.py}[b0];` +
    // the captions are timed in recording time: slow the composite's clock to match them, then speed it up again
    `[b0]setpts=PTS*${SPEED.toFixed(4)}[b];` +
    caps.f +
    `[${caps.last}]setpts=PTS/${SPEED.toFixed(4)},fps=30,format=yuv420p,settb=AVTB[main];[${3 + CAPS.length}:v]fps=30,format=yuv420p,settb=AVTB[end];` +
    `[main][end]xfade=transition=fade:duration=${XF}:offset=${(vLen - XF).toFixed(2)}[v]`;
  ff([
    ...inputs,
    '-filter_complex',
    filter,
    '-map',
    '[v]',
    '-c:v',
    'libx264',
    '-crf',
    '19',
    '-preset',
    'slow',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    join(VID, 'demo-vertical.mp4'),
  ]);
}
for (const f of ['demo-1080p.mp4', 'demo-web.mp4', 'demo-vertical.mp4', 'demo.gif'])
  console.log(
    f,
    execFileSync('du', ['-h', join(VID, f)])
      .toString()
      .split('\t')[0],
  );
