#!/usr/bin/env node
// The raw captures for the store screenshots: the site and the side panel at each beat of the story,
// at 2× (raw/<beat>-site.png, raw/<beat>-panel.png). compose.mjs frames them.
//   node marketing/creatives/shoot-stills.mjs
import { join } from 'node:path';
import { openStage, out, wait } from './stage.mjs';
import { approveFixNow, askToFix, doIt, drawCtaNote, drawMoreNotes, refresh, sendAndAwaitAnswer, showTools, tidyPanel } from './scenes.mjs';

const RAW = out('raw');
const st = await openStage({ dpr: 2 });
const snap = async (beat) => {
  await tidyPanel(st);
  for (const p of [st.page, st.panel]) await p.evaluate(() => window.__hideCursor?.());
  await wait(250);
  await st.page.screenshot({ path: join(RAW, `${beat}-site.png`) });
  await st.panel.screenshot({ path: join(RAW, `${beat}-panel.png`) });
  console.log('captured', beat);
};
try {
  await showTools(st);
  await drawCtaNote(st, { pace: 0.3 });
  await sendAndAwaitAnswer(st);
  await wait(400);
  await st.panel.click('#back');
  await drawMoreNotes(st);
  await snap('1-draw');
  await st.panel.click('#rows li:has-text("hard to read") .row-main');
  await st.panel.waitForSelector('#thread-view:not([hidden])');
  await wait(400);
  await snap('2-ask');
  await askToFix(st, { pace: 0.3 });
  await approveFixNow(st, { pace: 0.3 });
  await snap('3-approve');
  await doIt(st, { pace: 0.3 });
  await refresh(st, { pace: 0.3 });
  await snap('4-done');
} catch (e) {
  console.error(e);
  await snap('error');
  process.exitCode = 1;
}
await st.close();
