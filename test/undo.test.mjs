// Undo for "Fix now": what a job changed is worked out from git, and put back only if untouched since.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { listener, note, connectExtension, run, served, SITE } from './helpers.mjs';

describe('undo', () => {
  let s;
  let ext;
  let L;
  before(async () => {
    s = await served();
    ext = await connectExtension(s);
    L = listener(s.dir, s.env);
    await L.next((l) => l.includes('connected'));
  });
  after(async () => {
    await L.stop();
    await s.srv.close();
  });

  async function fixJob(text) {
    const n = note({ text });
    await ext('PUT', '/api/page', { url: SITE + '/', notes: [n] });
    const { body } = await ext('POST', '/api/dispatch', { action: 'fix-now', url: SITE + '/', noteIds: [n.id] });
    await L.next((l) => l.includes(body.job.id));
    await run('job.mjs', [s.dir, 'start', body.job.id], s.env);
    return body.job.id;
  }

  it('undoes what the job changed, and keeps the user’s own uncommitted work', async () => {
    const app = join(s.repo, 'src', 'App.jsx');
    const mine = join(s.repo, 'NOTES.md');
    writeFileSync(mine, 'my scratch file\n');
    const before = readFileSync(app, 'utf8');
    const id = await fixJob('make it blue');
    writeFileSync(app, before.replace('className="cta"', 'className="cta blue"'));
    writeFileSync(join(s.repo, 'src', 'blue.css'), '.blue { color: blue }\n');
    await run('job.mjs', [s.dir, 'done', id, '--summary', 'Blue.'], s.env);
    const job = (await ext('GET', '/api/project')).body.jobs.find((j) => j.id === id);
    assert.deepEqual(
      job.changes.map((c) => c.path),
      ['src/App.jsx', 'src/blue.css'],
    );
    assert.equal(job.canUndo, true);

    const r = await ext('POST', `/api/jobs/${id}/undo`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.restored.sort(), ['src/App.jsx', 'src/blue.css']);
    assert.equal(readFileSync(app, 'utf8'), before);
    assert.equal(existsSync(join(s.repo, 'src', 'blue.css')), false);
    assert.equal(readFileSync(mine, 'utf8'), 'my scratch file\n', 'untouched');
    assert.equal((await ext('POST', `/api/jobs/${id}/undo`)).status, 409, 'once');
  });

  it('keeps a file someone changed after the job', async () => {
    const app = join(s.repo, 'src', 'App.jsx');
    const id = await fixJob('make it red');
    writeFileSync(app, 'red\n');
    await run('job.mjs', [s.dir, 'done', id, '--summary', 'Red.'], s.env);
    writeFileSync(app, 'red, then edited by hand\n');
    const r = await ext('POST', `/api/jobs/${id}/undo`);
    assert.deepEqual(r.body.restored, []);
    assert.equal(r.body.skipped[0].path, 'src/App.jsx');
    assert.equal(readFileSync(app, 'utf8'), 'red, then edited by hand\n');
  });
});
