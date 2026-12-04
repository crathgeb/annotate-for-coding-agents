// localhost, 127.0.0.1 and [::1] are one site: a project listing one finds the page under another, and
// notes saved under either show up together.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { initProject, loadNotes, normalizeOrigin, pageKey } from '../lib/project.mjs';
import { startServer } from '../lib/server.mjs';
import { EXT_ORIGIN, note, connectExtension, req, sandbox } from './helpers.mjs';

describe('this machine’s names', () => {
  it('stores every loopback address as localhost', () => {
    assert.equal(normalizeOrigin('127.0.0.1:4141'), 'http://localhost:4141');
    assert.equal(normalizeOrigin('http://[::1]:4141'), 'http://localhost:4141');
    assert.equal(normalizeOrigin('http://0.0.0.0:3000'), 'http://localhost:3000');
    assert.equal(normalizeOrigin('https://staging.example.com'), 'https://staging.example.com');
    assert.equal(pageKey('http://127.0.0.1:4141/library?x=1'), 'http://localhost:4141/library');
  });

  describe('with a project that lists 127.0.0.1', () => {
    let sb, dir, srv, ext;
    before(async () => {
      sb = sandbox();
      ({ dir } = initProject({ repo: sb.repo, name: 'my-site', origins: [] }));
      // A project from before: its site stored as 127.0.0.1.
      const pj = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
      writeFileSync(join(dir, 'project.json'), JSON.stringify({ ...pj, origins: ['http://127.0.0.1:4141'] }));
      // Notes saved under both names by an older version.
      const a = note({ id: 'n_aaaa1111', n: 1, text: 'saved under 127' });
      const b = note({ id: 'n_bbbb2222', n: 2, text: 'saved under localhost' });
      writeFileSync(
        join(dir, 'notes.json'),
        JSON.stringify({ pages: { 'http://127.0.0.1:4141/library': { notes: [a] }, 'http://localhost:4141/library': { notes: [b] } } }),
      );
      srv = await startServer({ dir, port: 0 });
      ext = await connectExtension({ port: srv.port, srv });
    });
    after(() => srv.close());

    it('says it serves localhost, so the extension finds it from either address', async () => {
      const h = await req(srv.port, 'GET', '/api/health', { headers: { origin: EXT_ORIGIN } });
      assert.deepEqual(h.body.origins, ['http://localhost:4141']);
    });

    it('shows notes saved under either name on the one page', async () => {
      for (const url of ['http://localhost:4141/library', 'http://127.0.0.1:4141/library']) {
        const r = await ext('GET', `/api/page?url=${encodeURIComponent(url)}`);
        assert.equal(r.body.key, 'http://localhost:4141/library');
        assert.deepEqual(r.body.page.notes.map((n) => n.text).sort(), ['saved under 127', 'saved under localhost']);
      }
      assert.deepEqual(Object.keys(loadNotes(dir).pages), ['http://localhost:4141/library']);
    });
  });
});
