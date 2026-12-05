// Shared test helpers: a temp $ANNOTATE_HOME and product repo, an in-process server, and requests
// made as the extension (an extension origin and a token) or as a local script (the secret).
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEV_EXTENSION_ID } from '../lib/pairing.mjs';
import { initProject } from '../lib/project.mjs';
import { startServer } from '../lib/server.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const script = (name) => join(ROOT, 'scripts', name);

/** The Annotate for Coding Agents extension's id (its manifest key fixes it) and its origin; and some other extension's. */
export const EXT_ID = DEV_EXTENSION_ID;
export const OTHER_ORIGIN = 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba';
export const EXT_ORIGIN = `chrome-extension://${EXT_ID}`;
export const SITE = 'http://localhost:3000';

// The tests drive the unpacked build. Once the store's ids are set, the server accepts it only when
// $ANNOTATE_EXTENSION_IDS names it, as a developer working on the extension would set it.
process.env.ANNOTATE_EXTENSION_IDS = EXT_ID;

/** A fresh home and a git repo with one commit. Sets process.env.ANNOTATE_HOME. */
export function sandbox() {
  const base = mkdtempSync(join(tmpdir(), 'annotate-test-'));
  const home = join(base, 'home');
  const repo = join(base, 'my-site');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'App.jsx'), 'export const App = () => <button className="cta">Keep going</button>;\n');
  const g = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
  g('init', '-q', '-b', 'main');
  g('-c', 'user.email=t@example.com', '-c', 'user.name=T', 'add', '.');
  g('-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '-m', 'init');
  process.env.ANNOTATE_HOME = home;
  process.env.ANNOTATE_CLAUDE_GRACE_MS = '200';
  const env = { ...process.env, ANNOTATE_HOME: home, ANNOTATE_LISTEN_RETRY_MS: '200', ANNOTATE_CLAUDE_GRACE_MS: '200' };
  return { base, home, repo, env };
}

/** A project for the sandbox repo, served in-process on a free port. */
export async function served() {
  const sb = sandbox();
  const { dir } = initProject({ repo: sb.repo, name: 'My site', origins: [SITE] });
  const srv = await startServer({ dir, port: 0 });
  return { ...sb, dir, srv, port: srv.port };
}

/** A raw request. Resolves { status, headers, body } (body parsed when JSON). */
export function req(port, method, path, { headers = {}, body } = {}) {
  return new Promise((ok, bad) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const h = {
      host: `127.0.0.1:${port}`,
      ...headers,
      ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
    };
    const r = request({ host: '127.0.0.1', port, path, method, headers: h }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        let parsed = b;
        try {
          parsed = b ? JSON.parse(b) : null;
        } catch {}
        ok({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    r.on('error', bad);
    r.end(payload || undefined);
  });
}

/** As a local script: the server's secret, no Origin. */
export const local = (s, method, path, body) => req(s.port, method, path, { headers: { 'x-annotate-secret': s.srv.secret }, body });

/** The running server's local secret, as annotate.mjs reads it (server.json in the project folder). */
export async function secretOf(port) {
  const { body } = await req(port, 'GET', '/api/health');
  return JSON.parse(readFileSync(join(body.dir, 'server.json'), 'utf8')).secret;
}

/**
 * A token for the extension, as its Connect button gets one: at once right after setup, else by asking,
 * having the user approve the code in Claude Code (annotate.mjs approve, a local script), and collecting it.
 */
export async function connectToken(port, origin = EXT_ORIGIN) {
  const { status, body } = await req(port, 'POST', '/api/connect', { headers: { origin }, body: {} });
  if (status === 200) return body.token;
  if (status !== 202) throw new Error(`connect failed: ${status} ${JSON.stringify(body)}`);
  const secret = await secretOf(port);
  const ok = await req(port, 'POST', '/api/connect/approve', { headers: { 'x-annotate-secret': secret }, body: { code: body.code } });
  if (ok.status !== 200) throw new Error(`approve failed: ${ok.status} ${JSON.stringify(ok.body)}`);
  const got = await req(port, 'GET', `/api/connect/${body.pending}`, { headers: { origin } });
  if (got.status !== 200) throw new Error(`collecting the token failed: ${got.status} ${JSON.stringify(got.body)}`);
  return got.body.token;
}

/** Connect as the extension; returns a function making requests with the token. */
export async function connectExtension(s, origin = EXT_ORIGIN) {
  const token = await connectToken(s.port, origin);
  const body = { token };
  return (method, path, b) => req(s.port, method, path, { headers: { origin, authorization: `Bearer ${body.token}` }, body: b });
}

/** Run a script to completion. Resolves { code, stdout, stderr }. */
export function run(name, args, env, cwd) {
  return new Promise((ok) => {
    const p = spawn(process.execPath, [script(name), ...args], { env, cwd });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (code) => ok({ code, stdout, stderr }));
  });
}

/** Start the listener; collects its lines. `next(pred)` waits for a matching line. */
export function listener(dir, env) {
  const p = spawn(process.execPath, [script('listen.mjs'), dir], { env });
  const lines = [];
  const waiters = [];
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      lines.push(line);
      for (const w of [...waiters])
        if (w.pred(line)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.ok(line);
        }
    }
  });
  return {
    lines,
    next: (pred, ms = 5000) =>
      new Promise((ok, bad) => {
        const hit = lines.find(pred);
        if (hit) return ok(hit);
        const t = setTimeout(() => bad(new Error(`no matching line in ${ms} ms; got:\n${lines.join('\n')}`)), ms);
        waiters.push({ pred, ok: (l) => (clearTimeout(t), ok(l)) });
      }),
    stop: () => new Promise((ok) => (p.exitCode !== null ? ok() : (p.once('close', ok), p.kill()))),
  };
}

export const note = (over = {}) => ({
  id: `n_${Math.random().toString(36).slice(2, 10)}`,
  shape: 'box',
  text: 'Why is this button grey?',
  x: 10,
  y: 20,
  w: 100,
  h: 40,
  target: { selector: 'button.cta', text: 'Keep going', html: '<button class="cta">Keep going</button>', rect: [10, 20, 100, 40] },
  ...over,
});
