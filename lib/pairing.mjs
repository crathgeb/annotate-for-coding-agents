// Who may talk to a project's server, and how they prove it. Node built-ins only.
//
// Any web page can send requests to 127.0.0.1, and this server can start Claude with the user's tools,
// so every API call (except /api/health) must come from one of two callers:
//
//   local      the plugin's own scripts (listen.mjs, job.mjs, annotate.mjs): no Origin header, and the
//              header x-annotate-secret set to the secret in server.json (mode 0600, readable only
//              by the user who started the server).
//   extension  the Annotate for Coding Agents extension: a token it got by connecting (Authorization: Bearer <token>,
//              or ?token= for EventSource, which can't set headers). When the request has an Origin, it
//              must be chrome-extension://<the id that connected>; Chrome omits Origin on some extension GETs.
//
// Connecting: the user picks a server in the extension's panel and presses Connect; the extension posts
// to /api/connect. Only the Annotate for Coding Agents extension may connect: its Origin must carry one of the ids
// below. Chrome sets an extension's Origin itself, so a web page or another extension can't claim ours.
// But any program on this machine can send whatever Origin it likes (curl -H 'Origin: …'), so the Origin
// alone doesn't let it in:
//
//   - for a while after setup (project.json's pairUntil, PAIR_WINDOW_MS), the next Connect gets its token
//     at once, and closes the window: the first-run flow stays one click;
//   - any other Connect waits for approval: it gets a pending id (secret) and a 4-digit code, which the
//     panel shows. The listener tells the Claude session, which asks the user whether their panel shows
//     that code, and approves it with `annotate.mjs approve <code>` (a local script, with the secret).
//     The extension polls GET /api/connect/<pending id> for its token.
//
// Tokens are kept in pairing.json (mode 0600), so the extension stays connected across restarts.
//
// The ids: the unpacked build's (fixed by the `key` in extension/manifest.json) until the store's are set,
// the store's (set at publish), and any in $ANNOTATE_EXTENSION_IDS (comma-separated, for another
// build, or the unpacked one alongside the store's).

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { env, nowIso, paths, readJson, writeJsonAtomic } from './project.mjs';

/** The unpacked extension's id: extension/manifest.json's `key` fixes it. */
export const DEV_EXTENSION_ID = 'ildbejnmicheddhpehjkiabgcjnnfble';
/** The Chrome Web Store id(s) of the published extension. Filled in when Chrome assigns one. */
export const STORE_EXTENSION_IDS = ['ghcckacgmhijphjboafeccphiefcnioe'];
/** The extension's Chrome Web Store page, which setup gives anyone who hasn't installed it. */
export const STORE_URL = 'https://chromewebstore.google.com/detail/annotate-for-coding-agent/ghcckacgmhijphjboafeccphiefcnioe';

const SECRET_HEADER = 'x-annotate-secret';
export { SECRET_HEADER };

export const newSecret = () => randomBytes(24).toString('base64url');

export function allowedExtensionIds(vars = process.env) {
  const extra = (env('EXTENSION_IDS', vars) || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // Anyone can build an extension with the unpacked build's id (its key is in the repo), so once the store's
  // ids exist, the unpacked one is only accepted when $ANNOTATE_EXTENSION_IDS names it.
  return [...(STORE_EXTENSION_IDS.length ? [] : [DEV_EXTENSION_ID]), ...STORE_EXTENSION_IDS, ...extra];
}

/** Is the window after setup still open, in which Connect needs no approval? */
export const pairWindowOpen = (project, now = Date.now()) => !!project?.pairUntil && Date.parse(project.pairUntil) > now;

/** How long a Connect waits for approval, and how many may wait at once. */
export const PENDING_MS = 10 * 60_000;
export const MAX_PENDING = 5;

/** chrome-extension://<id> → <id>, for the Annotate for Coding Agents extension; otherwise null. */
export function extensionId(origin, allowed = allowedExtensionIds()) {
  const m = /^chrome-extension:\/\/([a-p]{32})$/.exec(origin || '');
  return m && allowed.includes(m[1]) ? m[1] : null;
}

function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createPairing(dir) {
  const file = paths(dir).pairing;
  const load = () => {
    const p = readJson(file, {});
    return { tokens: Array.isArray(p.tokens) ? p.tokens : [] };
  };
  const save = (p) => writeJsonAtomic(file, p, 0o600);

  return {
    /** Has the extension ever connected? */
    connected: () => load().tokens.length > 0,

    /** A token for the Annotate for Coding Agents extension. Returns { token } or { error, status }. */
    connect(origin) {
      const id = extensionId(origin);
      if (!id) return { status: 403, error: 'only the Annotate for Coding Agents extension can connect' };
      const p = load();
      const token = randomBytes(32).toString('base64url');
      // Each browser profile that connects gets its own token; the oldest go once there are many.
      p.tokens = [...p.tokens, { token, extension: id, createdAt: nowIso() }].slice(-20);
      save(p);
      return { token };
    },

    /** Forget every connected extension. */
    disconnectAll() {
      save({ tokens: [] });
    },

    /**
     * Who is calling: "local", "extension", or null (refuse). `secret` is this server's local secret.
     */
    authorize(req, url, secret) {
      const origin = req.headers.origin;
      // A web page's Origin is refused outright, whatever else it sends.
      const id = origin ? extensionId(origin) : null;
      if (origin && !id) return null;
      const auth = req.headers.authorization || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : url.searchParams.get('token');
      if (token) {
        // Chrome leaves Origin off some of an extension's own requests (a GET with host permission),
        // so the token alone identifies it; when Origin is there, it must be the extension that connected.
        const hit = load().tokens.find((t) => same(t.token, token));
        return hit && (!id || hit.extension === id) ? 'extension' : null;
      }
      if (origin) return null;
      const given = req.headers[SECRET_HEADER];
      return given && secret && same(given, secret) ? 'local' : null;
    },
  };
}
