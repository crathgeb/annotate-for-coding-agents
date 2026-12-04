// A Annotate for Coding Agents project on disk: where it lives, reading and writing its files atomically, ids, and
// the shape of notes. Node built-ins only.
//
// One project per product repo, at $ANNOTATE_HOME/projects/<repo>/ ($ANNOTATE_HOME defaults to
// ~/.annotate-for-coding-agents), where <repo> is the basename of the repo's git root. Nothing is written into the
// product repo itself.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const APP = 'annotate-for-coding-agents';
/** The protocol between the extension and the server (docs/protocol.md). Bump on any breaking change. */
export const PROTOCOL = 1;
export const FIRST_PORT = 4590;
export const PORT_TRIES = 20;

/** An environment setting: ANNOTATE_<name>. */
export const env = (name, vars = process.env) => vars[`ANNOTATE_${name}`] || undefined;

/** Where projects live: $ANNOTATE_HOME, else ~/.annotate-for-coding-agents. */
export function home() {
  const set = env('HOME');
  return set ? resolve(set) : join(homedir(), '.annotate-for-coding-agents');
}
export const projectsRoot = () => join(home(), 'projects');
export const nowIso = () => new Date().toISOString();

// ---------- ids ----------

/** A short random id with a prefix: j_k3j2x9…, n_…, s_… */
export const newId = (prefix) => `${prefix}_${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`;
const ID_RE = /^[a-z]_[a-z0-9]{4,20}$/;
export const isId = (s, prefix) => typeof s === 'string' && ID_RE.test(s) && (!prefix || s.startsWith(prefix + '_'));

// ---------- files ----------

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Write JSON through a temp file and a rename, so a reader never sees half a file. */
export function writeJsonAtomic(file, data, mode) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', mode ? { mode } : undefined);
  renameSync(tmp, file);
}

export const paths = (dir) => ({
  project: join(dir, 'project.json'),
  notes: join(dir, 'notes.json'),
  actions: join(dir, 'actions.json'),
  capabilities: join(dir, 'capabilities.json'),
  server: join(dir, 'server.json'),
  pairing: join(dir, 'pairing.json'),
  log: join(dir, 'log.jsonl'),
  jobs: join(dir, 'jobs'),
  shots: join(dir, 'shots'),
});

// ---------- the repo and the project folder ----------

/** The git root of a directory, or the directory itself when it isn't in a repo. */
export function repoRoot(cwd = process.cwd()) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return resolve(cwd);
  }
}

export const repoKey = (repo) =>
  basename(repo)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'repo';

export const projectDir = (repo) => join(projectsRoot(), repoKey(repo));

/**
 * The project folder for an argument: a folder holding project.json, a repo key, or (none) the repo the
 * command runs in. Throws when there is no such project.
 */
export function resolveProject(arg, cwd = process.cwd()) {
  const candidates = arg ? [resolve(cwd, arg), join(projectsRoot(), arg), projectDir(resolve(cwd, arg))] : [projectDir(repoRoot(cwd))];
  for (const c of candidates) if (existsSync(join(c, 'project.json'))) return c;
  throw new Error(
    arg
      ? `no Annotate for Coding Agents project "${arg}" (run: annotate.mjs init in its repo)`
      : `this repo has no Annotate for Coding Agents project yet (run: annotate.mjs init)`,
  );
}

export function listProjects() {
  let names = [];
  try {
    names = readdirSync(projectsRoot());
  } catch {}
  return names
    .map((n) => join(projectsRoot(), n))
    .filter((d) => existsSync(join(d, 'project.json')))
    .map((dir) => ({ dir, ...loadProject(dir) }));
}

/**
 * A site address the extension may annotate, normalised to its origin: "localhost:3000" →
 * "http://localhost:3000". Returns null for anything that isn't http(s).
 */
export function normalizeOrigin(s) {
  if (typeof s !== 'string' || !s.trim()) return null;
  let t = s.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = `http://${t}`;
  try {
    const u = new URL(t);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return loopback(u).origin;
  } catch {
    return null;
  }
}

/**
 * This machine has several names: localhost, 127.0.0.1, [::1], 0.0.0.0. A dev server answers on all of
 * them, so they're one site: every address is stored and compared as "localhost".
 */
const LOOPBACK = new Set(['127.0.0.1', '[::1]', '::1', '0.0.0.0']);
function loopback(u) {
  if (LOOPBACK.has(u.hostname)) u.hostname = 'localhost';
  return u;
}

/** Create the project for a repo, or update its name and origins. Returns { dir, project, created }. */
/** How long after setup the extension may connect without approving it in Claude Code. */
export const PAIR_WINDOW_MS = 15 * 60_000;

export function initProject({ repo, name, origins = [] }) {
  const root = resolve(repo);
  const dir = projectDir(root);
  const p = paths(dir);
  const existing = loadProject(dir);
  const clean = [...new Set(origins.map(normalizeOrigin).filter(Boolean))];
  // Setting up opens a short window in which the next Connect needs no approval (lib/pairing.mjs).
  const pairUntil = new Date(Date.now() + PAIR_WINDOW_MS).toISOString();
  const project = existing
    ? { ...existing, name: name || existing.name, origins: [...new Set([...(existing.origins || []), ...clean])], pairUntil, updatedAt: nowIso() }
    : { name: name || basename(root), repo: root, origins: clean, pairUntil, createdAt: nowIso(), updatedAt: nowIso() };
  if (existing && existing.repo !== root) throw new Error(`${dir} belongs to another repo (${existing.repo})`);
  for (const d of [p.jobs, p.shots]) mkdirSync(d, { recursive: true });
  writeJsonAtomic(p.project, project);
  if (!existsSync(p.notes)) saveNotes(dir, emptyNotes());
  if (!existsSync(p.actions)) writeJsonAtomic(p.actions, { actions: [] });
  return { dir, project, created: !existing };
}

/** project.json, with its sites as stored addresses (older projects may list 127.0.0.1 and localhost apart). */
export function loadProject(dir) {
  const p = readJson(paths(dir).project);
  if (p && Array.isArray(p.origins)) p.origins = [...new Set(p.origins.map(normalizeOrigin).filter(Boolean))];
  return p;
}
export const saveProject = (dir, project) => writeJsonAtomic(paths(dir).project, { ...project, updatedAt: nowIso() });

export function log(dir, event) {
  try {
    writeFileSync(paths(dir).log, JSON.stringify({ at: nowIso(), ...event }) + '\n', { flag: 'a' });
  } catch {}
}

// ---------- notes ----------
//
// notes.json: { pages: { "<page key>": { url, title, viewport, notes: [Note], chat: { session?, messages: [Message] } } } }
// A page key is the URL's origin + path (no query or hash): one page of the site.
// Note: { id, n, shape, text, x, y, w, h, points?, target?, shot?, status, job?, thread: [Message], chatSession?, archived?, createdAt }
// A page also keeps chatArchive: [{ id, messages, archivedAt }] (earlier page conversations) and deleted: [note ids]
// (so a tab that still has a deleted note doesn't bring it back).
// Message: { id, from: "you"|"claude", text, job?, action?, form?, at }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const SHAPES = ['pin', 'box', 'ellipse', 'arrow', 'pen', 'sticky', 'page'];
export const NOTE_STATUS = ['open', 'saved', 'sent', 'done'];

/** The page a URL is on: its origin and path, without query or hash. */
export function pageKey(url) {
  try {
    const u = loopback(new URL(url));
    return `${u.origin}${u.pathname}`;
  } catch {
    return null;
  }
}

export const emptyNotes = () => ({ pages: {} });
export const loadNotes = (dir) => normalizeNotes(readJson(paths(dir).notes, emptyNotes()));
export const saveNotes = (dir, notes) => writeJsonAtomic(paths(dir).notes, normalizeNotes(notes));

const num = (v) => (Number.isFinite(v) ? v : 0);
const str = (v, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * A form Claude puts on a message to have the user approve what it will do:
 * { question, options: [{ action, text }], noteIds, status: open|accepted|declined|closed, choice?, job? }
 */
const FORM_STATUS = ['open', 'accepted', 'declined', 'closed'];
function normalizeForm(f) {
  return {
    question: str(f.question, 200) || 'Shall I do this?',
    options: f.options.slice(0, 4).map((o) => ({ action: str(o?.action, 60), text: str(o?.text, 300) })),
    noteIds: Array.isArray(f.noteIds) ? f.noteIds.filter((id) => isId(id, 'n')).slice(0, 50) : [],
    status: FORM_STATUS.includes(f.status) ? f.status : 'open',
    ...(Number.isInteger(f.choice) ? { choice: f.choice } : {}),
    ...(f.job ? { job: str(f.job, 40) } : {}),
  };
}

export function normalizeMessage(m) {
  return {
    id: isId(m?.id, 'm') ? m.id : newId('m'),
    from: m?.from === 'claude' ? 'claude' : 'you',
    text: str(m?.text, 20000),
    ...(m?.job ? { job: str(m.job, 40) } : {}),
    ...(m?.action ? { action: str(m.action, 60) } : {}),
    ...(m?.form && Array.isArray(m.form.options) && m.form.options.length ? { form: normalizeForm(m.form) } : {}),
    at: str(m?.at, 40) || nowIso(),
  };
}

export function normalizeNote(n, i = 0) {
  const t = n?.target && typeof n.target === 'object' ? n.target : null;
  return {
    id: isId(n?.id, 'n') ? n.id : newId('n'),
    n: Number.isInteger(n?.n) && n.n > 0 ? n.n : i + 1,
    shape: SHAPES.includes(n?.shape) ? n.shape : 'pin',
    text: str(n?.text),
    x: num(n?.x),
    y: num(n?.y),
    w: num(n?.w),
    h: num(n?.h),
    ...(Array.isArray(n?.points) ? { points: n.points.slice(0, 2000).map((p) => [num(p?.[0]), num(p?.[1])]) } : {}),
    ...(t
      ? {
          target: {
            selector: str(t.selector, 1000),
            text: str(t.text, 200),
            html: str(t.html, 2000),
            rect: Array.isArray(t.rect) ? t.rect.slice(0, 4).map(num) : [0, 0, 0, 0],
            ...(t.at && typeof t.at === 'object' ? { at: { fx: num(t.at.fx), fy: num(t.at.fy), w: num(t.at.w), h: num(t.at.h) } } : {}),
          },
        }
      : {}),
    ...(isId(n?.shot, 's') ? { shot: n.shot } : {}),
    status: NOTE_STATUS.includes(n?.status) ? n.status : 'open',
    ...(n?.job ? { job: str(n.job, 40) } : {}),
    ...(UUID_RE.test(n?.chatSession || '') ? { chatSession: n.chatSession } : {}),
    ...(n?.archived ? { archived: str(n.archived, 40) || nowIso() } : {}),
    thread: Array.isArray(n?.thread) ? n.thread.map(normalizeMessage) : [],
    createdAt: str(n?.createdAt, 40) || nowIso(),
  };
}

export function normalizePage(key, page) {
  return {
    url: str(page?.url, 2000) || key,
    title: str(page?.title, 300),
    viewport: page?.viewport && typeof page.viewport === 'object' ? { width: num(page.viewport.width), height: num(page.viewport.height) } : null,
    notes: Array.isArray(page?.notes) ? page.notes.map(normalizeNote) : [],
    chat: {
      ...(UUID_RE.test(page?.chat?.session || '') ? { session: page.chat.session } : {}),
      messages: Array.isArray(page?.chat?.messages) ? page.chat.messages.map(normalizeMessage) : [],
    },
    chatArchive: Array.isArray(page?.chatArchive)
      ? page.chatArchive.slice(-20).map((c) => ({
          id: isId(c?.id, 'c') ? c.id : newId('c'),
          messages: Array.isArray(c?.messages) ? c.messages.map(normalizeMessage) : [],
          archivedAt: str(c?.archivedAt, 40) || nowIso(),
        }))
      : [],
    deleted: Array.isArray(page?.deleted) ? page.deleted.filter((id) => isId(id, 'n')).slice(-500) : [],
  };
}

export function normalizeNotes(raw) {
  const pages = {};
  const src = raw && typeof raw === 'object' && raw.pages && typeof raw.pages === 'object' ? raw.pages : {};
  for (const [key, page] of Object.entries(src)) {
    const k = pageKey(key);
    if (!k) continue;
    const p = normalizePage(k, page);
    // Notes saved under 127.0.0.1 and under localhost are the same page's: keep both sets.
    if (pages[k]) {
      const have = new Set(pages[k].notes.map((n) => n.id));
      pages[k].notes.push(...p.notes.filter((n) => !have.has(n.id)));
      if (!pages[k].chat.messages.length) pages[k].chat = p.chat;
      pages[k].deleted = [...new Set([...pages[k].deleted, ...p.deleted])];
      pages[k].chatArchive.push(...p.chatArchive);
    } else pages[k] = p;
  }
  return { pages };
}

/** Find a note anywhere: { page, note } or null. */
export function findNote(notes, id) {
  for (const [key, page] of Object.entries(notes.pages)) {
    const note = page.notes.find((n) => n.id === id);
    if (note) return { key, page, note };
  }
  return null;
}
