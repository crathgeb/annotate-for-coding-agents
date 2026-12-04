// A server whose code changed on disk after it started is running an old copy: it says so, and the
// listener asks the session to restart it.
import assert from 'node:assert/strict';
import { statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { listener, req, ROOT, served } from './helpers.mjs';

describe('an out-of-date server', () => {
  let s;
  const file = join(ROOT, 'lib', 'report.mjs');
  let was;
  before(async () => {
    s = await served();
    was = statSync(file);
  });
  after(async () => {
    utimesSync(file, was.atime, was.mtime); // the file's contents never change; only its time is put back
    await s.srv.close();
  });

  it('is current when it starts', async () => {
    assert.equal((await req(s.port, 'GET', '/api/health')).body.stale, undefined);
  });

  it('says so when the plugin’s code is newer, and the listener asks for a restart', async () => {
    const later = new Date(Date.now() + 5000);
    utimesSync(file, later, later);
    assert.equal((await req(s.port, 'GET', '/api/health')).body.stale, true);
    const L = listener(s.dir, s.env);
    try {
      const line = await L.next((l) => /running older code/.test(l));
      assert.match(line, /stop the `annotate\.mjs serve` background task and run `annotate\.mjs serve` again/);
    } finally {
      await L.stop();
    }
  });
});
