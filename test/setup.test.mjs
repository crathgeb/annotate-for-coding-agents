// Setup on fresh repos: finding the dev server from what the repo says and what's running, creating
// the project with no questions, refusing to guess, and the listener hearing when the extension pairs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { detectSite, portIn, readRepo } from '../lib/detect.mjs';
import { startServer } from '../lib/server.mjs';
import { EXT_ORIGIN, listener, req, run } from './helpers.mjs';

/** A fresh repo with these files, and a home of its own. */
function repo(files = {}) {
  const base = mkdtempSync(join(tmpdir(), 'vibe-annotate-setup-'));
  const dir = join(base, 'shop');
  mkdirSync(dir, { recursive: true });
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), typeof body === 'string' ? body : JSON.stringify(body));
  }
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const home = join(base, 'home');
  return { dir, home, env: { ...process.env, VIBE_ANNOTATE_HOME: home, VIBE_ANNOTATE_LISTEN_RETRY_MS: '200' } };
}

const pkg = (scripts) => ({ 'package.json': { name: 'shop', scripts } });
const none = async () => null; // nothing answers

describe('finding the dev server', () => {
  it('reads ports written into scripts', () => {
    assert.equal(portIn('vite --port 4000'), 4000);
    assert.equal(portIn('next dev -p 3005'), 3005);
    assert.equal(portIn('PORT=8081 react-scripts start'), 8081);
    assert.equal(portIn('vite --port=5199 --host'), 5199);
    assert.equal(portIn('tsc -p tsconfig.json'), null);
  });

  it('knows frameworks by their dev command', async () => {
    const cases = [
      [{ dev: 'vite' }, 5173, 'Vite'],
      [{ dev: 'next dev' }, 3000, 'Next.js'],
      [{ dev: 'astro dev' }, 4321, 'Astro'],
      [{ start: 'ng serve' }, 4200, 'Angular'],
      [{ dev: 'next dev -p 4100' }, 4100, 'Next.js'],
    ];
    for (const [scripts, port, fw] of cases) {
      const r = repo(pkg(scripts));
      const { best } = await detectSite(r.dir, { probe: none });
      assert.equal(best.port, port, JSON.stringify(scripts));
      assert.equal(best.framework, fw);
      assert.equal(best.running, false);
    }
  });

  it('takes .env and config ports over a framework default', async () => {
    const r = repo({ ...pkg({ dev: 'vite' }), '.env': 'API=x\nPORT=5555\n', 'vite.config.ts': 'export default { server: { port: 5600 } }' });
    const named = readRepo(r.dir).map((n) => `${n.port}:${n.how}`);
    assert.deepEqual(named.sort(), ['5173:default', '5555:explicit', '5600:explicit']);
    const { best } = await detectSite(r.dir, { probe: none });
    assert.equal(best.how, 'explicit');
  });

  it('prefers the candidate that is running', async () => {
    const r = repo({ ...pkg({ dev: 'vite' }), '.env': 'PORT=5555\n' });
    const { best } = await detectSite(r.dir, { probe: async (p) => (p === 5173 ? { port: p, status: 200, title: 'Shop' } : null) });
    assert.equal(best.port, 5173);
    assert.equal(best.running, true);
    assert.equal(best.title, 'Shop');
  });

  it("doesn't pick something running that the repo never mentions", async () => {
    const r = repo({ 'README.md': 'hi' });
    const d = await detectSite(r.dir, { probe: async (p) => (p === 8080 ? { port: p, status: 200, title: 'Something' } : null) });
    assert.equal(d.best, null);
    assert.equal(d.guess.port, 8080);
  });
});

describe('annotate.mjs setup', () => {
  it('sets up a fresh repo with no questions, and finds a running dev server', async () => {
    // A stand-in dev server on a port the repo names.
    const site = createServer((q, s) => {
      s.writeHead(200, { 'content-type': 'text/html' });
      s.end('<!doctype html><title>Shop</title><h1>Shop</h1>');
    });
    await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
    const port = site.address().port;
    const r = repo({ ...pkg({ dev: `vite --port ${port}` }) });
    try {
      const out = await run('annotate.mjs', ['setup', '--json'], r.env, r.dir);
      assert.equal(out.code, 0, out.stderr);
      const rep = JSON.parse(out.stdout);
      assert.equal(rep.site.origin, `http://localhost:${port}`);
      assert.equal(rep.site.running, true);
      assert.equal(rep.site.title, 'Shop');
      assert.equal(rep.project.created, true);
      assert.equal(rep.git, true);
      const project = JSON.parse(readFileSync(join(rep.project.dir, 'project.json'), 'utf8'));
      assert.deepEqual(project.origins, [`http://localhost:${port}`]);
      if (rep.claude) assert.equal(project.claude, rep.claude, 'remembers where claude is, for chat');

      const text = await run('annotate.mjs', ['setup'], r.env, r.dir);
      assert.match(text.stdout, /updated "shop"/);
      assert.match(text.stdout, /running now/);
      assert.match(text.stdout, /next: start the server/);
    } finally {
      site.close();
    }
  });

  it('says to start the dev server when it is not running', async () => {
    const r = repo({ ...pkg({ dev: 'vite --port 59123' }), 'pnpm-lock.yaml': '' });
    const out = await run('annotate.mjs', ['setup'], r.env, r.dir);
    assert.equal(out.code, 0);
    assert.match(out.stdout, /not running now/);
    assert.match(out.stdout, /pnpm dev/);
  });

  it('creates nothing when it would have to guess', async () => {
    const r = repo({ 'README.md': 'no site here' });
    const out = await run('annotate.mjs', ['setup', '--json'], r.env, r.dir);
    const rep = JSON.parse(out.stdout);
    assert.equal(rep.project, undefined);
    assert.ok(rep.problems.length >= 1);
    assert.equal(existsSync(join(r.home, 'projects', 'shop')), false);
    const given = await run('annotate.mjs', ['setup', '--origin', 'localhost:4444'], r.env, r.dir);
    assert.equal(given.code, 0);
    assert.match(given.stdout, /http:\/\/localhost:4444 +\(passed with --origin/);
  });

  it('reports status, and the listener hears when the extension connects', async () => {
    const r = repo({ ...pkg({ dev: 'vite --port 59124' }) });
    await run('annotate.mjs', ['setup'], r.env, r.dir);
    process.env.VIBE_ANNOTATE_HOME = r.home;
    const dir = join(r.home, 'projects', 'shop');
    const srv = await startServer({ dir, port: 0 });
    const L = listener(dir, r.env);
    try {
      await L.next((l) => /The extension hasn't connected yet/.test(l));
      const before = await run('annotate.mjs', ['status', dir], r.env, r.dir);
      assert.match(before.stdout, /extension +not connected/);
      assert.match(before.stdout, /claude +listening/);
      const p = await req(srv.port, 'POST', '/api/connect', { headers: { origin: EXT_ORIGIN }, body: {} });
      assert.equal(p.status, 200);
      await L.next((l) => /the extension just connected to "shop"/.test(l));
      const after = await run('annotate.mjs', ['status', dir, '--json'], r.env, r.dir);
      assert.equal(JSON.parse(after.stdout).connected, true);
    } finally {
      await L.stop();
      await srv.close();
    }
  });
});
