// Who may talk to the server: only the plugin's scripts (with the local secret) and the Annotate for Coding Agents
// extension, which connects without a code because no web page or other extension can carry its id.
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { allowedExtensionIds, DEV_EXTENSION_ID, STORE_EXTENSION_IDS } from '../lib/pairing.mjs';
import { connectExtension, connectToken, EXT_ORIGIN, local, OTHER_ORIGIN, req, served } from './helpers.mjs';

describe('security', () => {
  let s;
  before(async () => (s = await served()));
  after(() => s.srv.close());

  it('answers /api/health to anyone, with CORS only for the extension', async () => {
    const web = await req(s.port, 'GET', '/api/health', { headers: { origin: 'https://evil.example' } });
    assert.equal(web.status, 200);
    assert.equal(web.body.app, 'annotate-for-coding-agents');
    assert.equal(web.body.protocol, 1);
    assert.equal(web.headers['access-control-allow-origin'], undefined);
    const other = await req(s.port, 'GET', '/api/health', { headers: { origin: OTHER_ORIGIN } });
    assert.equal(other.headers['access-control-allow-origin'], undefined, 'not for another extension either');
    const ext = await req(s.port, 'GET', '/api/health', { headers: { origin: EXT_ORIGIN } });
    assert.equal(ext.headers['access-control-allow-origin'], EXT_ORIGIN);
    assert.deepEqual(ext.body.origins, ['http://localhost:3000']);
    assert.equal(ext.body.connected, false);
  });

  it('refuses web pages, even with a valid-looking secret', async () => {
    for (const origin of ['https://evil.example', 'http://localhost:3000', 'null']) {
      const r = await req(s.port, 'GET', '/api/project', { headers: { origin, 'x-annotate-secret': s.srv.secret } });
      assert.equal(r.status, 403, origin);
    }
    assert.equal((await req(s.port, 'OPTIONS', '/api/dispatch', { headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await req(s.port, 'POST', '/api/connect', { headers: { origin: 'https://evil.example' }, body: {} })).status, 403);
  });

  it('refuses a request without the secret, or with the wrong one', async () => {
    assert.equal((await req(s.port, 'GET', '/api/project')).status, 401);
    assert.equal((await req(s.port, 'GET', '/api/project', { headers: { 'x-annotate-secret': 'nope' } })).status, 401);
    assert.equal((await local(s, 'GET', '/api/project')).status, 200);
  });

  it('refuses another host name (DNS rebinding)', async () => {
    const r = await req(s.port, 'GET', '/api/health', { headers: { host: 'evil.example' } });
    assert.equal(r.status, 403);
  });

  it('connects the Annotate for Coding Agents extension with no code to type, and no other extension', async () => {
    const before = await req(s.port, 'GET', '/api/project', { headers: { origin: EXT_ORIGIN } });
    assert.equal(before.status, 401, 'not connected yet');
    assert.equal((await req(s.port, 'POST', '/api/connect', { headers: { origin: OTHER_ORIGIN }, body: {} })).status, 403);
    assert.equal((await req(s.port, 'POST', '/api/connect', { body: {} })).status, 403, 'not without an Origin either');
    const token = await connectToken(s.port);
    assert.ok(token.length > 30);
    const ok = await req(s.port, 'GET', '/api/project', { headers: { origin: EXT_ORIGIN, authorization: `Bearer ${token}` } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['access-control-allow-origin'], EXT_ORIGIN);
    assert.equal((await req(s.port, 'GET', '/api/health')).body.connected, true);
  });

  it('keeps every profile connected: a second Connect doesn’t sign out the first', async () => {
    const a = await connectToken(s.port);
    const b = await connectToken(s.port);
    for (const t of [a, b])
      assert.equal((await req(s.port, 'GET', '/api/project', { headers: { origin: EXT_ORIGIN, authorization: `Bearer ${t}` } })).status, 200);
  });

  it("doesn't take the token from another extension or a web page", async () => {
    const token = await connectToken(s.port);
    assert.equal((await req(s.port, 'GET', '/api/project', { headers: { origin: OTHER_ORIGIN, authorization: `Bearer ${token}` } })).status, 403);
    assert.equal((await req(s.port, 'GET', '/api/project', { headers: { origin: 'https://evil.example', authorization: `Bearer ${token}` } })).status, 403);
    assert.equal((await req(s.port, 'GET', '/api/project', { headers: { authorization: 'Bearer forged' } })).status, 401);
  });

  it('opens the panel stream with the token in the query', async () => {
    const token = await connectToken(s.port);
    const first = await new Promise((ok, bad) => {
      const r = get({ host: '127.0.0.1', port: s.port, path: `/api/stream?token=${token}`, headers: { origin: EXT_ORIGIN } }, (res) => {
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['access-control-allow-origin'], EXT_ORIGIN);
        res.setEncoding('utf8');
        res.once('data', (d) => {
          r.destroy();
          ok(JSON.parse(d.replace(/^data: /, '')));
        });
      });
      r.on('error', bad);
    });
    assert.equal(first.type, 'hello');
    assert.equal(first.protocol, 1);
    assert.equal((await req(s.port, 'GET', '/api/stream?token=wrong', { headers: { origin: EXT_ORIGIN } })).status, 401);
  });

  it('takes the token without an Origin (Chrome omits it on some extension GETs), never with a web one', async () => {
    const token = await connectToken(s.port);
    assert.equal((await req(s.port, 'GET', '/api/project', { headers: { authorization: `Bearer ${token}` } })).status, 200);
    assert.equal((await req(s.port, 'GET', '/api/claude/events', { headers: { authorization: `Bearer ${token}` } })).status, 403, 'still not a local script');
  });

  it('keeps the session endpoints for local scripts', async () => {
    const ext = await connectExtension(s);
    assert.equal((await ext('POST', '/api/claude/state', { phase: 'working' })).status, 403);
    assert.equal((await ext('POST', '/api/capabilities', { gh: true })).status, 403);
    assert.equal((await ext('POST', '/api/jobs/j_abcdef/done', { summary: 'x' })).status, 403);
  });

  it('accepts another build named in ANNOTATE_EXTENSION_IDS', async () => {
    assert.equal((await req(s.port, 'POST', '/api/connect', { headers: { origin: OTHER_ORIGIN }, body: {} })).status, 403);
    const before = process.env.ANNOTATE_EXTENSION_IDS;
    process.env.ANNOTATE_EXTENSION_IDS = `${before},ponmlkjihgfedcbaponmlkjihgfedcba`;
    try {
      // Recognised, so it may ask; outside the window after setup, it waits for approval like any Connect.
      assert.equal((await req(s.port, 'POST', '/api/connect', { headers: { origin: OTHER_ORIGIN }, body: {} })).status, 202);
    } finally {
      process.env.ANNOTATE_EXTENSION_IDS = before;
    }
  });

  it('accepts the store build, and the unpacked one only when ANNOTATE_EXTENSION_IDS names it', () => {
    assert.ok(STORE_EXTENSION_IDS.length, 'the store id is set');
    const plain = allowedExtensionIds({});
    for (const id of STORE_EXTENSION_IDS) assert.ok(plain.includes(id));
    assert.ok(!plain.includes(DEV_EXTENSION_ID), 'anyone can build the unpacked id, so it is not trusted by default');
    assert.ok(allowedExtensionIds({ ANNOTATE_EXTENSION_IDS: DEV_EXTENSION_ID }).includes(DEV_EXTENSION_ID));
  });
});
