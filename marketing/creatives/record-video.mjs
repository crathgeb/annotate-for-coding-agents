#!/usr/bin/env node
// Records the story in real time: Chrome's own screencast of the site and of the side panel (JPEG
// frames with timestamps), plus the time of each beat. edit-video.mjs turns them into the videos.
//   node marketing/creatives/record-video.mjs
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStage, out, wait } from './stage.mjs';
import { approveFixNow, askToFix, doIt, drawCtaNote, refresh, sendAndAwaitAnswer, showTools, tidyPanel } from './scenes.mjs';

const DIR = out('recording');
rmSync(DIR, { recursive: true, force: true });
const st = await openStage({ dpr: 2, realWindows: true });
console.log(
  'site',
  await st.page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]),
  'panel',
  await st.panel.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]),
);
await tidyPanel(st);

async function screencast(page, name) {
  const dir = join(DIR, name);
  mkdirSync(dir, { recursive: true });
  const frames = [];
  const cdp = await st.ctx.newCDPSession(page);
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const f = `${String(frames.length).padStart(5, '0')}.jpg`;
    writeFileSync(join(dir, f), Buffer.from(data, 'base64'));
    frames.push({ f, t: metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 4000, maxHeight: 4000, everyNthFrame: 1 });
  return { frames, stop: () => cdp.send('Page.stopScreencast').catch(() => {}) };
}

const site = await screencast(st.page, 'site');
const panel = await screencast(st.panel, 'panel');
await wait(800);
const beats = { start: Date.now() / 1000 };
try {
  await wait(700);
  await showTools(st, { real: true });
  await drawCtaNote(st);
  beats.ask = Date.now() / 1000;
  await sendAndAwaitAnswer(st);
  await wait(2600);
  beats.approve = Date.now() / 1000;
  await askToFix(st);
  await wait(1800);
  await approveFixNow(st);
  await doIt(st);
  beats.done = Date.now() / 1000;
  await wait(1600);
  await refresh(st);
  await wait(2600);
  beats.end = Date.now() / 1000;
} catch (e) {
  console.error(e);
  process.exitCode = 1;
}
await site.stop();
await panel.stop();
writeFileSync(join(DIR, 'timeline.json'), JSON.stringify({ beats, site: site.frames, panel: panel.frames }, null, 1));
console.log(`site ${site.frames.length} frames, panel ${panel.frames.length} frames, ${(beats.end - beats.start).toFixed(1)} s`);
await st.close();
