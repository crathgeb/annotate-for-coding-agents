// Follow-ups on a finished job: which ones the server allows (the job's `followups`), the pull request
// pair (pr, then merge-pr), and what their context packs tell the worker.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { listener, local, note, connectExtension, run, served, SITE } from './helpers.mjs';

const GH = { git: true, gh: true, trackers: [] };

describe('follow-ups', () => {
  let s;
  let ext;
  let L;
  before(async () => {
    s = await served();
    ext = await connectExtension(s);
    await local(s, 'POST', '/api/capabilities', GH);
    L = listener(s.dir, s.env);
    await L.next((l) => l.includes('connected'));
  });
  after(async () => {
    await L.stop();
    await s.srv.close();
  });

  const job = async (id) => (await ext('GET', '/api/project')).body.jobs.find((j) => j.id === id);
  const pack = (id) => readFileSync(join(s.dir, 'jobs', `${id}.md`), 'utf8');
  const followup = (id, action) => ext('POST', `/api/jobs/${id}/followup`, { action });
  const start = async (id) => {
    await L.next((l) => l.includes(id));
    assert.equal((await run('job.mjs', [s.dir, 'start', id], s.env)).code, 0);
  };
  const done = async (id, report) => {
    const r = await run('job.mjs', [s.dir, 'done', id, '--report', report], s.env);
    assert.equal(r.code, 0, r.stderr);
  };

  /** A finished Fix now job that changed src/App.jsx (and the user has a scratch file of their own). */
  async function fixNow(text, url = `${SITE}/fix`) {
    const n = note({ text });
    await ext('PUT', '/api/page', { url, notes: [n] });
    const { body } = await ext('POST', '/api/dispatch', { action: 'fix-now', url, noteIds: [n.id] });
    const id = body.job.id;
    await start(id);
    const app = join(s.repo, 'src', 'App.jsx');
    writeFileSync(app, readFileSync(app, 'utf8').replace(/className="[^"]*"/, `className="cta ${id}"`));
    await done(id, 'SUMMARY: Made the button blue.\nFILES: src/App.jsx');
    return id;
  }

  it('offers a pull request on a finished Fix now job, and lists it in the job', async () => {
    writeFileSync(join(s.repo, 'SCRATCH.md'), 'the user’s own work\n');
    const id = await fixNow('Make the Keep going button blue');
    const j = await job(id);
    assert.deepEqual(j.followups, ['pr']);
    assert.equal(j.refresh, true, 'it changed what the dev site serves');
    assert.equal(j.canUndo, true);

    const r = await followup(id, 'pr');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const pr = r.body.job;
    assert.equal(pr.action, 'pr');
    assert.equal(pr.actionTitle, 'Commit and open a pull request');
    assert.equal(pr.parent, id);
    assert.equal(pr.source, 'checkout');
    assert.equal(pr.base, 'main', 'the checkout’s branch when it was made');
    assert.equal(pr.edits, 'checkout');
    assert.deepEqual(pr.prFiles, ['src/App.jsx'], 'only what the parent changed, not the user’s scratch file');
    assert.equal(pr.prBranch, 'vibe/make-the-keep-going-button-blue');
    assert.deepEqual(pr.followups, []);

    const parent = await job(id);
    assert.deepEqual(parent.followups, [], 'one follow-up at a time');
    assert.equal(parent.canUndo, false, 'no Undo while its change goes into a pull request');
    assert.equal((await followup(id, 'pr')).status, 409, 'not while one runs');

    await start(pr.id);
    const p = pack(pr.id);
    assert.match(p, /## The pull request/);
    assert.match(p, /- BASE: `main`/);
    assert.match(p, /the only ones to commit:\n {2}- `src\/App\.jsx`\n/);
    assert.doesNotMatch(p, /SCRATCH\.md/);
    assert.match(p, /Stage ONLY the files listed/);
    assert.match(p, /Never `git add -A`/);
    assert.match(p, /git switch -c vibe\/make-the-keep-going-button-blue/);
    assert.match(p, /git push -u origin/);
    assert.match(p, /Never force-push/);
    assert.match(p, /gh pr create --base <BASE>/);
    assert.match(p, /Filed from Annotate for Coding Agents/);
    assert.match(p, /Stay on the new branch/);
    assert.match(p, /BASE: <the branch a pull request targets>/);
    assert.match(p, /Made the button blue/, 'the commit message comes from the parent’s summary');

    await done(
      pr.id,
      'SUMMARY: Opened #12; your checkout is now on vibe/make-the-keep-going-button-blue.\nLINK: https://github.com/me/site/pull/12\nBRANCH: vibe/make-the-keep-going-button-blue\nBASE: main',
    );
    const finished = await job(pr.id);
    assert.equal(finished.link, 'https://github.com/me/site/pull/12');
    assert.equal(finished.branch, 'vibe/make-the-keep-going-button-blue');
    assert.equal(finished.base, 'main');
    assert.equal(finished.canUndo, false);
    assert.equal(finished.refresh, false, 'committing changed no files');
    assert.deepEqual(finished.followups, ['merge-pr']);

    assert.deepEqual((await job(id)).followups, [], 'a done pull request is the only one');
    const twice = await followup(id, 'pr');
    assert.equal(twice.status, 409);
    assert.match(twice.body.error, /already opened/);
    assert.equal((await ext('POST', `/api/jobs/${id}/undo`)).status, 409, 'Undo would fight the commit');
  });

  it('merges a pull request only after a done pr job with a link, then switches back to BASE', async () => {
    const prJob = (await ext('GET', '/api/project')).body.jobs.find((j) => j.action === 'pr' && j.status === 'done');
    const fix = await job(prJob.parent);
    assert.equal((await followup(fix.id, 'merge-pr')).status, 409, 'not on the Fix now job itself');

    const r = await followup(prJob.id, 'merge-pr');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const m = r.body.job;
    assert.equal(m.actionTitle, 'Merge the pull request');
    assert.equal(m.link, 'https://github.com/me/site/pull/12');
    assert.equal(m.base, 'main');
    assert.equal(m.branch, 'vibe/make-the-keep-going-button-blue');
    assert.equal((await followup(prJob.id, 'merge-pr')).status, 409, 'one at a time');
    await start(m.id);
    const p = pack(m.id);
    assert.match(p, /gh pr merge <url> --squash --delete-branch/);
    assert.match(p, /https:\/\/github\.com\/me\/site\/pull\/12/);
    assert.match(p, /use a method it allows/);
    assert.match(p, /switch it back to BASE \(`git switch main`\) and `git pull --ff-only`/);
    assert.match(p, /don't stash, reset or discard/);
    assert.match(p, /FAILED:` giving gh's reason/);

    await run('job.mjs', [s.dir, 'fail', m.id, '--error', 'Required checks are pending.'], s.env);
    assert.deepEqual((await job(prJob.id)).followups, ['merge-pr'], 'a blocked merge can be tried again');
    const again = (await followup(prJob.id, 'merge-pr')).body.job;
    await start(again.id);
    await done(again.id, 'SUMMARY: Merged vibe/make-the-keep-going-button-blue into main (#12); your checkout is back on main.');
    const merged = await job(again.id);
    assert.equal(merged.refresh, true);
    assert.equal(merged.link, 'https://github.com/me/site/pull/12');
    assert.deepEqual((await job(prJob.id)).followups, []);
    assert.match((await followup(prJob.id, 'merge-pr')).body.error, /already merged/);
  });

  it('refuses a pr job without a link, and a pull request without GitHub', async () => {
    const id = await fixNow('Make it bigger', `${SITE}/nogh`);
    const pr = (await followup(id, 'pr')).body.job;
    await start(pr.id);
    await done(pr.id, 'SUMMARY: Committed, but the push went nowhere.\nBRANCH: vibe/make-it-bigger');
    assert.deepEqual((await job(pr.id)).followups, [], 'no link, nothing to merge');
    assert.match((await followup(pr.id, 'merge-pr')).body.error, /reported its link/);

    const other = await fixNow('Make it round', `${SITE}/nogh2`);
    await local(s, 'POST', '/api/capabilities', { git: true, gh: false, trackers: [] });
    assert.deepEqual((await job(other)).followups, [], 'not offered without gh');
    const r = await followup(other, 'pr');
    assert.equal(r.status, 409);
    assert.match(r.body.error, /gh auth login/);
    await local(s, 'POST', '/api/capabilities', GH);
    assert.deepEqual((await job(other)).followups, ['pr']);

    assert.equal((await ext('POST', `/api/jobs/${other}/undo`)).status, 200);
    const undone = await job(other);
    assert.deepEqual(undone.followups, [], 'an undone change has nothing to commit');
    assert.equal(undone.refresh, false);
    assert.match((await followup(other, 'pr')).body.error, /undone/);
  });

  it('refuses follow-ups on jobs that have nothing to follow up', async () => {
    const n = note({ text: 'why?' });
    await ext('PUT', '/api/page', { url: `${SITE}/ask`, notes: [n] });
    const a = (await ext('POST', '/api/dispatch', { action: 'answer', url: `${SITE}/ask`, noteIds: [n.id] })).body.job;
    assert.deepEqual(a.followups, [], 'nothing before it’s done');
    await start(a.id);
    assert.match((await followup(a.id, 'pr')).body.error, /hasn’t finished/);
    await done(a.id, 'SUMMARY: Because.');
    const answered = await job(a.id);
    assert.deepEqual(answered.followups, []);
    assert.equal(answered.refresh, false);
    assert.equal((await followup(a.id, 'pr')).status, 409);
    assert.equal((await followup(a.id, 'preview')).status, 409);
    assert.equal((await followup(a.id, 'nope')).status, 400);
  });

  it('opens a pull request from a worktree branch without touching the checkout', async () => {
    const n = note({ text: 'try a redesign' });
    await ext('PUT', '/api/page', { url: `${SITE}/wt`, notes: [n] });
    const id = (await ext('POST', '/api/dispatch', { action: 'fix-worktree', url: `${SITE}/wt`, noteIds: [n.id] })).body.job.id;
    await start(id);
    await done(id, 'SUMMARY: Redesigned on a branch.\nBRANCH: annotate/x\nWORKTREE: /tmp/wt-x');
    const wt = await job(id);
    assert.deepEqual(wt.followups, ['preview', 'merge', 'discard', 'pr']);
    assert.equal(wt.branch, 'annotate/x');
    assert.equal(wt.refresh, false);

    const pr = (await followup(id, 'pr')).body.job;
    assert.equal(pr.source, 'worktree');
    assert.equal(pr.edits, 'none', 'it only pushes the branch');
    assert.equal(pr.branch, 'annotate/x');
    await start(pr.id);
    const p = pack(pr.id);
    assert.match(p, /push the branch with upstream/i);
    assert.match(p, /gh pr create --base <BASE> --head <branch>/);
    assert.match(p, /isn't touched by this job/);
    assert.doesNotMatch(p, /git switch -c/);
    await done(pr.id, 'SUMMARY: Opened #13.\nLINK: https://github.com/me/site/pull/13\nBRANCH: annotate/x\nBASE: main');
    assert.deepEqual((await job(id)).followups, ['preview'], 'merge from the pull request now');
    assert.equal((await followup(id, 'merge')).status, 409);

    const m = (await followup(pr.id, 'merge-pr')).body.job;
    await start(m.id);
    const mp = pack(m.id);
    assert.match(mp, /gh pr merge <url> --squash --delete-branch/);
    assert.match(mp, /git worktree remove/);
    assert.doesNotMatch(mp, /switch it back to BASE/);
    await done(m.id, 'SUMMARY: Merged annotate/x into main (#13).');
    assert.deepEqual((await job(id)).followups, [], 'the branch is gone');
  });
});
