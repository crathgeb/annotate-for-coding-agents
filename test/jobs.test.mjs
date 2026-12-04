// Notes in, jobs out: saving a page, dispatching with an action, the listener's lines, and closing a job.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { listener, local, note, connectExtension, run, served, SITE } from './helpers.mjs';

const PAGE = `${SITE}/settings`;

describe('jobs', () => {
  let s;
  let ext;
  let L;
  before(async () => {
    s = await served();
    ext = await connectExtension(s);
    await local(s, 'POST', '/api/capabilities', { git: true, gh: true, trackers: [{ id: 'jira', name: 'Jira' }] });
    L = listener(s.dir, s.env);
    await L.next((l) => l.includes('connected to "My site"'));
  });
  after(async () => {
    await L.stop();
    await s.srv.close();
  });

  it('saves a page and keeps the server’s thread', async () => {
    const a = note({ n: 1 });
    const r = await ext('PUT', '/api/page', {
      url: `${PAGE}?tab=2#x`,
      title: 'Settings',
      viewport: { width: 1440, height: 900 },
      notes: [{ ...a, thread: [{ from: 'claude', text: 'forged' }] }],
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.key, PAGE, 'the page key drops query and hash');
    assert.equal(r.body.page.notes[0].thread.length, 0, 'the extension cannot write Claude’s messages');
    const g = await ext('GET', `/api/page?url=${encodeURIComponent(PAGE)}`);
    assert.equal(g.body.page.notes[0].target.selector, 'button.cta');
  });

  it('lists actions from the session’s capabilities', async () => {
    const { body } = await ext('GET', '/api/project');
    const byId = Object.fromEntries(body.actions.map((a) => [a.id, a]));
    assert.equal(byId['answer'].available, true);
    assert.equal(byId['github-issue'].available, true);
    assert.equal(byId['tracker:jira'].title, 'File in Jira');
    assert.equal(byId['fix-worktree'].available, true);
  });

  it('dispatches an answer, wakes the listener, and posts the reply on the note', async () => {
    const n = note({ n: 2, text: 'Why is this a modal?' });
    await ext('PUT', '/api/page', { url: PAGE, notes: [n] });
    const d = await ext('POST', '/api/dispatch', { action: 'answer', url: PAGE, noteIds: [n.id] });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    const id = d.body.job.id;
    const line = await L.next((l) => l.includes(id));
    assert.match(line, /Answer job j_\w+ on .*settings/);
    assert.match(line, /Read .*jobs\/j_\w+\.md and do the job it describes/);

    const page = (await ext('GET', `/api/page?url=${encodeURIComponent(PAGE)}`)).body.page;
    assert.equal(page.notes.find((x) => x.id === n.id).status, 'sent');

    assert.equal((await run('job.mjs', [s.dir, 'start', id], s.env)).code, 0);
    assert.equal((await run('job.mjs', [s.dir, 'say', id, '--text', 'It is a modal because the form is short (src/App.jsx:1).'], s.env)).code, 0);
    const done = await run('job.mjs', [s.dir, 'done', id, '--report', 'blah\nSUMMARY: It is a modal because the form is short.'], s.env);
    assert.equal(done.code, 0, done.stderr);

    const after = (await ext('GET', `/api/page?url=${encodeURIComponent(PAGE)}`)).body.page.notes.find((x) => x.id === n.id);
    assert.equal(after.status, 'done');
    assert.equal(after.thread.length, 1, 'an answer posted with say is not repeated by its summary');
    assert.match(after.thread[0].text, /form is short/);
    assert.equal(after.thread[0].from, 'claude');
  });

  it('turns a request with no notes into a page note', async () => {
    const d = await ext('POST', '/api/dispatch', { action: 'answer', url: PAGE, text: 'What does this page do?' });
    assert.equal(d.status, 200);
    const page = (await ext('GET', `/api/page?url=${encodeURIComponent(PAGE)}`)).body.page;
    const pn = page.notes.find((x) => x.shape === 'page');
    assert.equal(pn.text, 'What does this page do?');
    assert.equal(pn.job, d.body.job.id);
    await L.next((l) => l.includes(d.body.job.id));
    await run('job.mjs', [s.dir, 'start', d.body.job.id], s.env);
    await run('job.mjs', [s.dir, 'done', d.body.job.id, '--summary', 'It edits settings.'], s.env);
  });

  it('holds a page for one checkout job at a time, and runs others alongside', async () => {
    const a = note({ text: 'make it blue' });
    const b = note({ text: 'make it bigger' });
    const c = note({ text: 'why?' });
    const w = note({ text: 'try a redesign' });
    await ext('PUT', '/api/page', { url: `${SITE}/held`, notes: [a, b, c, w] });
    const j1 = (await ext('POST', '/api/dispatch', { action: 'fix-now', url: `${SITE}/held`, noteIds: [a.id] })).body.job;
    const j2 = (await ext('POST', '/api/dispatch', { action: 'fix-now', url: `${SITE}/held`, noteIds: [b.id] })).body.job;
    const j3 = (await ext('POST', '/api/dispatch', { action: 'answer', url: `${SITE}/held`, noteIds: [c.id] })).body.job;
    const j4 = (await ext('POST', '/api/dispatch', { action: 'fix-worktree', url: `${SITE}/held`, noteIds: [w.id] })).body.job;
    await L.next((l) => l.includes(j1.id));
    await L.next((l) => l.includes(j3.id));
    await L.next((l) => l.includes(j4.id));
    assert.equal(j2.status, 'queued');
    assert.ok(!L.lines.some((l) => l.includes(j2.id)), 'the second fix waits');
    await run('job.mjs', [s.dir, 'start', j1.id], s.env);
    await run('job.mjs', [s.dir, 'done', j1.id, '--summary', 'Blue now.'], s.env);
    await L.next((l) => l.includes(j2.id));
    for (const j of [j2, j3, j4]) {
      await run('job.mjs', [s.dir, 'start', j.id], s.env);
      await run('job.mjs', [s.dir, 'fail', j.id, '--error', 'test'], s.env);
    }
    const page = (await ext('GET', `/api/page?url=${encodeURIComponent(`${SITE}/held`)}`)).body.page;
    assert.equal(page.notes.find((x) => x.id === b.id).status, 'open', 'a failed job gives its notes back');
    assert.match(page.notes.find((x) => x.id === b.id).thread.at(-1).text, /Couldn't finish: test/);
  });

  it('asks once before sending notes off the machine', async () => {
    const n = note({ text: 'ticket this' });
    await ext('PUT', '/api/page', { url: `${SITE}/ext`, notes: [n] });
    const first = await ext('POST', '/api/dispatch', { action: 'github-issue', url: `${SITE}/ext`, noteIds: [n.id] });
    assert.equal(first.status, 409);
    assert.equal(first.body.needsConfirm, true);
    const ok = await ext('POST', '/api/dispatch', { action: 'github-issue', url: `${SITE}/ext`, noteIds: [n.id], confirm: true });
    assert.equal(ok.status, 200);
    const id = ok.body.job.id;
    await L.next((l) => l.includes(id));
    await run('job.mjs', [s.dir, 'start', id], s.env);
    const r = await run('job.mjs', [s.dir, 'done', id, '--report', 'SUMMARY: Filed it.\nLINK: https://github.com/me/site/issues/7'], s.env);
    assert.equal(r.code, 0, r.stderr);
    const note2 = (await ext('GET', `/api/page?url=${encodeURIComponent(`${SITE}/ext`)}`)).body.page.notes[0];
    assert.match(note2.thread.at(-1).text, /issues\/7/);
    const n2 = note({ text: 'and this' });
    await ext('PUT', '/api/page', { url: `${SITE}/ext`, notes: [note2, n2] });
    const second = await ext('POST', '/api/dispatch', { action: 'github-issue', url: `${SITE}/ext`, noteIds: [n2.id] });
    assert.equal(second.status, 200, 'confirmed once per session');
    await L.next((l) => l.includes(second.body.job.id));
    await run('job.mjs', [s.dir, 'start', second.body.job.id], s.env);
    await run('job.mjs', [s.dir, 'fail', second.body.job.id, '--error', 'x'], s.env);
  });

  it('saves for later without a job, and refuses what the session can’t do', async () => {
    const n = note({ text: 'later' });
    await ext('PUT', '/api/page', { url: `${SITE}/later`, notes: [n] });
    const r = await ext('POST', '/api/dispatch', { action: 'save', url: `${SITE}/later`, noteIds: [n.id] });
    assert.deepEqual(r.body.saved, [n.id]);
    const page = (await ext('GET', `/api/page?url=${encodeURIComponent(`${SITE}/later`)}`)).body.page;
    assert.equal(page.notes[0].status, 'saved');
    await local(s, 'POST', '/api/capabilities', { git: true, gh: false, trackers: [] });
    const no = await ext('POST', '/api/dispatch', { action: 'github-issue', url: `${SITE}/later`, noteIds: [n.id], confirm: true });
    assert.equal(no.status, 409);
    assert.match(no.body.error, /gh auth login/);
    const { body } = await ext('GET', '/api/project');
    assert.equal(body.actions.find((a) => a.id === 'tracker').available, false);
    await local(s, 'POST', '/api/capabilities', { git: true, gh: true, trackers: [{ id: 'jira', name: 'Jira' }] });
  });

  it('lets the user reply on a note, and reopens it', async () => {
    const page = (await ext('GET', `/api/page?url=${encodeURIComponent(PAGE)}`)).body.page;
    const done = page.notes.find((x) => x.status === 'done');
    const r = await ext('POST', `/api/notes/${done.id}/reply`, { text: 'Could it be a page instead?' });
    assert.equal(r.status, 200);
    assert.equal(r.body.note.status, 'open');
    assert.equal(r.body.note.thread.at(-1).from, 'you');
  });

  it('offers queued jobs to a listener that connects later', async () => {
    await L.stop();
    const n = note({ text: 'while away' });
    await ext('PUT', '/api/page', { url: `${SITE}/away`, notes: [n] });
    const d = await ext('POST', '/api/dispatch', { action: 'answer', url: `${SITE}/away`, noteIds: [n.id] });
    assert.equal(d.body.job.status, 'queued');
    L = listener(s.dir, s.env);
    await L.next((l) => /connected to .*\(\d+ jobs? waiting\)/.test(l));
    await L.next((l) => l.includes(d.body.job.id));
  });
});
