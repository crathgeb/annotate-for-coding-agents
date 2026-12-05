// The story, played on the stage: the CTA nobody can read, asked about, fixed with approval, undone-able.
// Used by shoot-stills.mjs (pausing at each beat for a capture) and record-video.mjs (in real time).
import { applyFix, box, clickEl, drag, FIX, glide, typeLike, wait, workFix } from './stage.mjs';

/** The page rect of a word in the page's text. */
async function wordBox(page, word) {
  return page.evaluate((w) => {
    const it = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = it.nextNode());) {
      const i = n.data.indexOf(w);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + w.length);
      const b = r.getBoundingClientRect();
      return { x: b.x, y: b.y, width: b.width, height: b.height };
    }
    return null;
  }, word);
}

/** Show the tools as the pencil in the panel does. */
export async function showTools(st, { real = false } = {}) {
  if (real) await clickEl(st.panel, '#tools-btn', { ms: 600 });
  else await st.toTab({ kind: 'show' });
  await wait(400);
}

export async function drawCtaNote(st, { pace = 1 } = {}) {
  const b = await box(st.page, '.cta');
  await glide(st.page, b.x + 260, b.y + 150, 500 * pace);
  await st.page.keyboard.press('b');
  await wait(250 * pace);
  await drag(st.page, b.x - 10, b.y - 10, b.x + b.width + 10, b.y + b.height + 10, 700 * pace);
  await wait(350 * pace);
  await typeLike(st.page, 'Why is this button so hard to read?', 40 * pace);
  await wait(450 * pace);
}

export async function sendAndAwaitAnswer(st) {
  await st.page.keyboard.press('Enter');
  await st.panel.waitForFunction(() => /6\.3:1 and match/.test(document.querySelector('#msgs')?.textContent || ''), null, { timeout: 20000 });
}

/** Three more marks for the "draw" still: a circle on a typo, an arrow at the chart, a sticky note. */
export async function drawMoreNotes(st) {
  const w = await wordBox(st.page, 'recieve');
  await st.page.keyboard.press('e');
  await drag(st.page, w.x - 12, w.y - 8, w.x + w.width + 12, w.y + w.height + 8, 400);
  await typeLike(st.page, 'Typo: receive', 10);
  await st.page.keyboard.press('Escape');
  await wait(300);

  const c = await box(st.page, '.bars');
  await st.page.keyboard.press('a');
  await drag(st.page, c.x + c.width * 0.55, c.y + c.height + 110, c.x + c.width * 0.4, c.y + c.height + 10, 400);
  await typeLike(st.page, 'Can these grow in on scroll?', 10);
  await st.page.keyboard.press('Escape');
  await wait(300);

  const f = await wordBox(st.page, 'No card needed');
  await st.page.keyboard.press('n');
  await drag(st.page, f.x + f.width + 40, f.y - 22, f.x + f.width + 240, f.y + 36, 300);
  await typeLike(st.page, 'Add a customer quote under the hero', 10);
  await st.page.keyboard.press('Escape');
  await wait(300);
}

export async function askToFix(st, { pace = 1 } = {}) {
  await clickEl(st.panel, '#ask', { ms: 600 * pace });
  await typeLike(st.panel, 'Make it readable, keep the same feel', 40 * pace);
  await wait(300 * pace);
  await st.panel.keyboard.press('Enter');
  await st.panel.waitForSelector('#msgs .qs:not(.settled)', { timeout: 20000 });
}

export async function approveFixNow(st, { pace = 1 } = {}) {
  await clickEl(st.panel, '#msgs .qs .qs-opt:not(.other)', { dx: 0.3, ms: 600 * pace });
  await wait(500 * pace);
}

export async function doIt(st, { pace = 1 } = {}) {
  await clickEl(st.panel, '#msgs .qs button[type="submit"]', { ms: 500 * pace });
  await workFix(st, { summary: FIX.summary, files: FIX.files, edit: () => applyFix(st.repo) });
  await st.panel.waitForSelector('#msgs .done-card', { timeout: 20000 });
}

export async function refresh(st, { pace = 1 } = {}) {
  await clickEl(st.panel, '#msgs .done-card button', { ms: 600 * pace });
  await st.page.waitForSelector('annotate-root', { state: 'attached' });
  await wait(900);
}

/** Close the first-run card and the screenshot notice, as a user past setup would have. */
export async function tidyPanel(st) {
  await st.panel.evaluate(() => {
    for (const id of ['gs-close', 'shot-later']) {
      const b = document.getElementById(id);
      if (b && b.offsetParent) b.click();
    }
  });
  await wait(200);
}
