// Finding the companion's server for a site, and calling its API with this extension's pairing token.
// An ES module, shared by the background worker and the side panel. docs/protocol.md is the contract.

export const PROTOCOLS = [1];
export const FIRST_PORT = 4590;
export const PORT_TRIES = 20;
const HOST = '127.0.0.1';

const base = (port) => `http://${HOST}:${port}`;

async function health(port, ms = 600) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`${base(port)}/api/health`, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    return j?.app === 'annotate-for-coding-agents' ? { port, ...j } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** Every Annotate for Coding Agents server running on this machine. */
export async function allServers() {
  const ports = Array.from({ length: PORT_TRIES }, (_, i) => FIRST_PORT + i);
  return (await Promise.all(ports.map((p) => health(p)))).filter(Boolean);
}

const LOOPBACK = new Set(['127.0.0.1', '[::1]', '::1', '0.0.0.0']);

/**
 * An origin ("http://localhost:3000") for any URL, or null for pages we never annotate. This machine's
 * other names (127.0.0.1, [::1]) count as localhost: a dev server answers on all of them.
 */
export function originOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (LOOPBACK.has(u.hostname)) u.hostname = 'localhost';
    return u.origin;
  } catch {
    return null;
  }
}

/** Does this server's project list the site? (Its list may predate localhost and 127.0.0.1 being one.) */
const lists = (s, origin) => (s.origins || []).some((o) => originOf(o) === origin);

/** Is this the address of one of our own servers? We don't annotate those. */
export const isOwnServer = (origin) => {
  try {
    const u = new URL(origin);
    const port = Number(u.port);
    return (u.hostname === HOST || u.hostname === 'localhost' || LOOPBACK.has(u.hostname)) && port >= FIRST_PORT && port < FIRST_PORT + PORT_TRIES;
  } catch {
    return false;
  }
};

const cacheKey = 'servers';

/**
 * The server whose project lists this origin: { port, dir, name, protocol, connected, listening, origins } or null.
 * Remembered for the browser session; looked up again when the remembered one stops answering.
 */
export async function serverFor(origin, { fresh = false } = {}) {
  if (!origin) return null;
  const cache = (await chrome.storage.session.get(cacheKey))[cacheKey] || {};
  const known = cache[origin];
  if (known && !fresh) {
    const h = await health(known.port);
    if (h && h.dir === known.dir && lists(h, origin)) return h;
  }
  // When several projects list the site, the one picked in the panel's switcher wins.
  const chosen = ((await chrome.storage.local.get('chosen')).chosen || {})[origin];
  const all = (await allServers()).filter((s) => lists(s, origin));
  const hit = all.find((s) => s.dir === chosen) || all[0] || null;
  if (hit) cache[origin] = { port: hit.port, dir: hit.dir };
  else delete cache[origin];
  await chrome.storage.session.set({ [cacheKey]: cache });
  return hit;
}

/** Use this server for this site from now on (the panel's switcher). */
export async function chooseServer(origin, dir) {
  const chosen = (await chrome.storage.local.get('chosen')).chosen || {};
  chosen[origin] = dir;
  await chrome.storage.local.set({ chosen });
}

/** Forget this extension's token for a server (Settings › Disconnect). */
export const forget = (dir) => setToken(dir, null);

/** Every server this browser has a token for, by its folder. */
export async function connectedDirs() {
  return Object.keys((await chrome.storage.local.get('tokens')).tokens || {});
}

export async function tokenFor(dir) {
  const tokens = (await chrome.storage.local.get('tokens')).tokens || {};
  return tokens[dir] || null;
}

async function setToken(dir, token) {
  const tokens = (await chrome.storage.local.get('tokens')).tokens || {};
  if (token) tokens[dir] = token;
  else delete tokens[dir];
  await chrome.storage.local.set({ tokens });
}

/**
 * Connect to a server: it gives this extension a token (it accepts no other extension). Right after setup
 * that's immediate; otherwise the server answers with a code, `onCode(code)` shows it, and this waits
 * until the user approves it in Claude Code (polling every `every` ms). Resolves { ok, error? }.
 */
export async function connect(server, { onCode = () => {}, every = 1500, signal } = {}) {
  try {
    const r = await fetch(`${base(server.port)}/api/connect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const j = await r.json().catch(() => ({}));
    if (r.status === 202 && j.pending) return await waitForApproval(server, j, { onCode, every, signal });
    if (!r.ok) return { ok: false, error: j.error || `the server said ${r.status}` };
    await setToken(server.dir, j.token);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function waitForApproval(server, { pending, code }, { onCode, every, signal }) {
  onCode(code);
  for (;;) {
    await new Promise((ok) => setTimeout(ok, every));
    if (signal?.aborted) return { ok: false, error: 'stopped waiting', stopped: true };
    const r = await fetch(`${base(server.port)}/api/connect/${pending}`, { cache: 'no-store' }).catch(() => null);
    if (!r) continue; // the server restarting: keep waiting while the request may still be there
    const j = await r.json().catch(() => ({}));
    if (r.status === 202) continue;
    if (!r.ok) return { ok: false, error: j.error || `the server said ${r.status}` };
    await setToken(server.dir, j.token);
    return { ok: true };
  }
}

/**
 * A call to a server's API as the connected extension. Resolves { status, body }; a 401 forgets the token,
 * so the panel offers Connect again.
 */
export async function api(server, method, path, body) {
  const token = await tokenFor(server.dir);
  if (!token) return { status: 401, body: { error: 'not connected' } };
  try {
    const r = await fetch(`${base(server.port)}${path}`, {
      method,
      cache: 'no-store',
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => null);
    if (r.status === 401) await setToken(server.dir, null);
    return { status: r.status, body: j };
  } catch (e) {
    return { status: 0, body: { error: e.message } };
  }
}

/** The panel's live stream from a server. */
export async function stream(server) {
  const token = await tokenFor(server.dir);
  return token ? new EventSource(`${base(server.port)}/api/stream?token=${encodeURIComponent(token)}`) : null;
}

/** Why this server can't be used yet, or null: "protocol" (one side needs updating) or "unconnected". */
export async function blocker(server) {
  if (!PROTOCOLS.includes(server.protocol)) return 'protocol';
  if (!(await tokenFor(server.dir))) return 'unconnected';
  return null;
}
