// The project's local server: owns notes, jobs, screenshots and undo history on disk, and connects the
// extension (the browser side) to the Claude session (the listener). It never calls a model in this
// phase. Node built-ins only. The full contract is docs/protocol.md.
//
// Anyone:     GET  /api/health            { app, protocol, name, origins, dir }
// Extension:  POST /api/connect           → { token } right after setup, else 202 { pending, code }   (lib/pairing.mjs)
//             GET  /api/connect/<pending> → { token } once approved; 202 while waiting; 404 denied or expired
// Connected extension or local scripts:
//             GET  /api/project           { protocol, project, actions, jobs, claude }
//             GET  /api/page?url=         one page's notes
//             PUT  /api/page              { url, title?, viewport?, notes } → the page, as saved
//             POST /api/shots             { data: "data:image/png;base64,…" } → { id }
//             POST /api/dispatch          { action, url, noteIds?, text?, confirm? } → { job } or { saved }
//             POST /api/notes/<id>/reply  { text } → the note
//             POST /api/chat              { url, text, noteId?, noteIds?, outline?, shot? } → { turn }; streams chat events
//             POST /api/forms/<message id> { url, noteId?, choice: <option index> | "other", text? } → { job } or { turn }
//             POST /api/chat/stop         { turn }
//             POST /api/notes/<id>/archive | unarchive | delete   (not while Claude has the note)
//             POST /api/chat/archive | delete  { url, archiveId? }   the page conversation (or an archived one)
//             POST /api/jobs/<id>/followup { action: preview|merge|discard|pr|merge-pr } → { job }   (Job.followups lists what's allowed)
//             POST /api/jobs/<id>/undo    → { restored, skipped }
//             POST /api/origins           { add: [origin] } → project
//             GET  /api/stream            SSE for the panel: hello, page, jobs, claude, actions, project,
//                                         chat-start, chat (a text delta), chat-tool, chat-done
// Local scripts only:
//             GET  /api/connect/requests  { requests: [{ code, at }] } waiting for approval
//             POST /api/connect/approve | deny  { code }
//             GET  /api/claude/events     SSE for the listener: hello, connected, connect-request, then jobs
//             POST /api/claude/state      { phase: idle|working|ready|error, message }
//             POST /api/capabilities      { git, gh, trackers: [{ id, name }] }
//             POST /api/jobs/<id>/start | say { text } | done { summary, links?, branch?, base?, worktree?, files? } | fail { error }

import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { findAction, isLocalAction, listActions, loadCapabilities, saveCapabilities } from './actions.mjs';
import { actionReminder, contextPrompt, newSession, runTurn, takeForm } from './chat.mjs';
import { baseline, changes, currentBranch, undo } from './history.mjs';
import {
  ACTIVE,
  createJob,
  followupExtra,
  followupRefusal,
  followupsFor,
  FOLLOWUPS,
  inPullRequest,
  loadJob,
  loadJobs,
  prLink,
  runnable,
  saveJob,
  writePack,
} from './jobs.mjs';
import { createPairing, extensionId, MAX_PENDING, newSecret, pairWindowOpen, PENDING_MS } from './pairing.mjs';
import {
  APP,
  env,
  findNote,
  FIRST_PORT,
  loadNotes,
  loadProject,
  log,
  newId,
  normalizeMessage,
  normalizeNote,
  normalizeOrigin,
  nowIso,
  pageKey,
  paths,
  PORT_TRIES,
  PLUGIN_ROOT,
  PROTOCOL,
  saveNotes,
  saveProject,
  writeJsonAtomic,
} from './project.mjs';

const MAX_BODY = 16 * 1024 * 1024; // screenshots
/** Screenshots are kept until their notes go: past this, new ones are refused rather than filling the disk. */
const maxShotsBytes = () => Number(env('MAX_SHOTS_BYTES')) || 2 * 2 ** 30;

const folderSize = (d) => {
  let total = 0;
  try {
    for (const n of readdirSync(d)) total += statSync(join(d, n)).size;
  } catch {}
  return total;
};

/**
 * When the plugin's code last changed on disk (its lib/ and scripts/). A server compares it with the
 * moment it started: newer code on disk means it's running an old copy and should be restarted.
 */
export function codeTime() {
  let t = 0;
  for (const sub of ['lib', 'scripts']) {
    const d = join(PLUGIN_ROOT, sub);
    let names = [];
    try {
      names = readdirSync(d);
    } catch {}
    for (const n of names) if (n.endsWith('.mjs')) t = Math.max(t, statSync(join(d, n)).mtimeMs);
  }
  return t;
}

const GRACE = () => Number(env('CLAUDE_GRACE_MS')) || 60_000;
const PHASES = ['idle', 'working', 'ready', 'error'];

/**
 * Start a project's server on 127.0.0.1, from the first free port at or after `port`.
 * @returns {Promise<{ server, port, url, app, secret, close(): Promise<void> }>}
 */
export async function startServer({ dir, port = FIRST_PORT, tries = PORT_TRIES, quiet = true } = {}) {
  const secret = newSecret();
  const app = createApp({ dir, secret, quiet });
  const server = createServer(app.handle);
  const p = await listen(server, port, tries);
  const url = `http://127.0.0.1:${p}/`;
  app.url = url;
  writeJsonAtomic(paths(dir).server, { port: p, pid: process.pid, startedAt: nowIso(), secret }, 0o600);
  return {
    server,
    port: p,
    url,
    app,
    secret,
    close: () =>
      new Promise((ok) => {
        app.stop();
        try {
          const s = paths(dir).server;
          if (existsSync(s)) rmSync(s);
        } catch {}
        server.close(() => ok());
        server.closeAllConnections?.();
      }),
  };
}

function listen(server, port, tries) {
  return new Promise((ok, bad) => {
    const attempt = (p, left) => {
      const onErr = (err) => {
        server.off('listening', onListen);
        if (err.code === 'EADDRINUSE' && left > 1 && p !== 0) attempt(p + 1, left - 1);
        else bad(err);
      };
      const onListen = () => {
        server.off('error', onErr);
        ok(server.address().port);
      };
      server.once('error', onErr);
      server.once('listening', onListen);
      server.listen(p, '127.0.0.1');
    };
    attempt(port, tries);
  });
}

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
const fail = (status, message, extra) => {
  throw new HttpError(status, message, extra);
};

export function createApp({ dir, secret, quiet = true }) {
  const startedCode = codeTime();
  const stale = () => codeTime() > startedCode;
  const say = (m) => !quiet && console.log(`annotate: ${m}`);
  const pairing = createPairing(dir);
  const confirmedExternal = new Set(); // action ids the user has confirmed once while this server runs

  // ---------- one writer at a time ----------
  let chain = Promise.resolve();
  const serial = (fn) => {
    const p = chain.then(() => fn());
    chain = p.catch(() => {});
    return p;
  };

  // ---------- the panel's live stream ----------
  const panels = new Set();
  const broadcast = (ev) => {
    const frame = `data: ${JSON.stringify(ev)}\n\n`;
    for (const r of panels) r.write(frame);
  };
  /** Jobs as the panel sees them (each with the follow-ups it allows now). */
  const publicJobs = () => {
    const jobs = loadJobs(dir);
    const caps = loadCapabilities(dir);
    return jobs.map((j) => publicJob(j, jobs, caps));
  };
  const pub = (job) => publicJob(job, loadJobs(dir), loadCapabilities(dir));
  const jobsChanged = () => broadcast({ type: 'jobs', jobs: publicJobs() });
  const pageChanged = (key, from = null) => broadcast({ type: 'page', key, from, page: loadNotes(dir).pages[key] || null });

  // ---------- Claude: listeners, offers, state ----------
  const listeners = new Map(); // res → Set of offered job ids
  let lastSeen = 0;
  let claudeState = { phase: 'idle', message: '' };
  const connected = () => listeners.size > 0 || (lastSeen > 0 && Date.now() - lastSeen < GRACE());
  const claude = () => ({ connected: connected(), listening: listeners.size > 0, ...claudeState });
  const claudeChanged = () => broadcast({ type: 'claude', claude: claude() });

  function kick() {
    const target = [...listeners.keys()].pop();
    if (!target) return;
    let any = false;
    for (const job of runnable(loadJobs(dir))) {
      const pack = writePack(dir, job);
      job.status = 'offered';
      job.offeredAt = nowIso();
      saveJob(dir, job);
      listeners.get(target).add(job.id);
      target.write(`data: ${JSON.stringify(jobEvent(job, pack))}\n\n`);
      any = true;
    }
    if (any) jobsChanged();
  }

  const jobEvent = (job, pack) => ({
    type: 'job',
    id: job.id,
    action: job.action,
    actionTitle: job.actionTitle,
    edits: job.edits,
    url: job.url,
    title: job.title,
    notes: job.notes.length,
    text: job.text || job.notes[0]?.text || '',
    pack,
    dir,
  });

  function attachListener(req, res) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    const project = loadProject(dir) || {};
    serial(() => {
      // A new session is offered everything waiting, including offers a session that left never started.
      for (const j of loadJobs(dir)) if (j.status === 'offered') saveJob(dir, { ...j, status: 'queued' });
      const queued = loadJobs(dir).filter((j) => j.status === 'queued').length;
      res.write(`data: ${JSON.stringify({ type: 'hello', name: project.name, dir, url: app.url, queued, connected: pairing.connected() })}\n\n`);
      // Connect requests made while no session listened: the session hears them now.
      sweepPending();
      for (const p of pending.values()) if (!p.token) res.write(`data: ${JSON.stringify({ type: 'connect-request', code: p.code })}\n\n`);
      listeners.set(res, new Set());
      lastSeen = Date.now();
      kick();
      claudeChanged();
    });
    req.on('close', () => {
      const offered = listeners.get(res) || new Set();
      listeners.delete(res);
      lastSeen = Date.now();
      serial(() => {
        for (const id of offered) {
          const j = loadJob(dir, id);
          if (j?.status === 'offered') saveJob(dir, { ...j, status: 'queued' });
        }
        kick();
        jobsChanged();
        claudeChanged();
      });
      const t = setTimeout(claudeChanged, GRACE() + 50);
      t.unref?.();
    });
  }

  function attachPanel(req, res, origin) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', ...cors(origin) });
    res.write(
      `data: ${JSON.stringify({ type: 'hello', protocol: PROTOCOL, project: loadProject(dir), claude: claude(), actions: listActions(dir), jobs: publicJobs() })}\n\n`,
    );
    panels.add(res);
    req.on('close', () => panels.delete(res));
  }

  const ping = setInterval(() => {
    for (const r of [...panels, ...listeners.keys()]) r.write(': ping\n\n');
  }, 20_000);
  ping.unref?.();

  // ---------- connecting ----------

  const pending = new Map(); // pending id → { code, origin, at, token }
  const sweepPending = () => {
    for (const [id, p] of pending) if (Date.now() - p.at > PENDING_MS) pending.delete(id);
  };
  function announceConnected() {
    say('the extension connected');
    log(dir, { event: 'connected' });
    // The session hears it too: during setup, that's the moment to tell the user it's ready.
    for (const l of listeners.keys()) l.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
  }

  // ---------- notes ----------

  /** Change notes.json under the writer lock. fn(notes) may return a value; the page key is announced. */
  const editNotes = (fn) =>
    serial(() => {
      const notes = loadNotes(dir);
      const out = fn(notes);
      saveNotes(dir, notes);
      return out;
    });

  /** Add a message to each of a job's notes. */
  function postToNotes(notes, job, message) {
    const touched = new Set();
    for (const id of job.noteIds) {
      const hit = findNote(notes, id);
      if (!hit) continue;
      hit.note.thread.push(normalizeMessage({ ...message, job: job.id, action: job.action }));
      touched.add(hit.key);
    }
    return touched;
  }

  /**
   * Merge a page sent by the extension with the server's copy. The extension owns the drawing and the
   * words; the server owns each note's thread, and its status and job while it's with Claude.
   */
  function mergePage(server, incoming) {
    const byId = new Map((server?.notes || []).map((n) => [n.id, n]));
    // A deleted note stays deleted, even from a tab that still has it.
    const gone = new Set(server?.deleted || []);
    return incoming
      .filter((raw) => !gone.has(raw?.id))
      .map((raw, i) => {
        const n = normalizeNote(raw, i);
        const s = byId.get(n.id);
        if (!s) return { ...n, thread: [], status: n.status === 'saved' ? 'saved' : 'open', job: undefined, archived: undefined };
        const held = s.status === 'sent';
        // Archiving is the server's too: the panel sets it, a tab only carries it along.
        return {
          ...n,
          thread: s.thread,
          status: held ? 'sent' : n.status === 'sent' ? s.status : n.status,
          job: s.job,
          chatSession: s.chatSession,
          archived: s.archived,
        };
      });
  }

  // ---------- dispatching ----------

  /**
   * Send notes (or a request) on with an action: the Send menu, and chat when Claude decides to act.
   * Resolves { job } or { saved }; throws an HttpError a route turns into a reply.
   */
  async function dispatch(b) {
    const key = pageKey(b.url || '') || fail(400, 'url is not a page address');
    const action = findAction(dir, b.action) || fail(404, `no action "${b.action}"`);
    if (!action.available) fail(409, `${action.title} isn't available: ${action.hint || 'the session can’t do it'}`, { action: action.id });
    if (action.external && !b.confirm && !confirmedExternal.has(action.id))
      fail(409, `${action.title} sends your notes off this machine. Confirm to go ahead.`, { needsConfirm: true, action: action.id });
    if (action.external) confirmedExternal.add(action.id);
    const ids = Array.isArray(b.noteIds) ? b.noteIds : [];
    const text = typeof b.text === 'string' ? b.text.trim().slice(0, 8000) : '';
    const shot = /^s_[a-z0-9]{4,20}$/.test(b.shot || '') ? b.shot : null;
    if (!ids.length && !text) fail(400, 'nothing to send: pick notes or write a request');

    const result = await editNotes((notes) => {
      const page = notes.pages[key] || (notes.pages[key] = { url: b.url, title: '', viewport: null, notes: [] });
      const picked = ids.map((id) => page.notes.find((n) => n.id === id) || fail(404, `no note ${id} on this page`));
      for (const n of picked) if (n.status === 'sent') fail(409, `note ${n.n} is already with Claude`);
      if (isLocalAction(action.id)) {
        for (const n of picked) n.status = 'saved';
        return { saved: picked.map((n) => n.id) };
      }
      // A request with no notes becomes a note on the whole page, so its answer has a thread to go on.
      if (!picked.length) {
        const n = normalizeNote({ shape: 'page', text, n: page.notes.reduce((x, y) => Math.max(x, y.n), 0) + 1 });
        page.notes.push(n);
        picked.push(n);
      }
      if (shot) for (const n of picked) n.shot = shot;
      const chat = b.includeChat ? (page.chat?.messages || []).slice(-30) : [];
      const job = createJob(dir, {
        action,
        page: key,
        url: b.url,
        title: page.title,
        viewport: page.viewport,
        notes: picked.map((n) => JSON.parse(JSON.stringify(n))),
        text: picked.length && ids.length ? text : '',
        chat,
      });
      for (const n of picked) {
        n.status = 'sent';
        n.job = job.id;
      }
      return { job };
    });
    pageChanged(key);
    if (result.job) {
      log(dir, { event: 'job', id: result.job.id, action: action.id, page: key });
      say(`job ${result.job.id}: ${action.title} on ${key}`);
      await serial(kick);
      jobsChanged();
      return { job: pub(loadJob(dir, result.job.id)) };
    }
    return result;
  }

  // ---------- chat ----------

  const turns = new Map(); // turn id → { stop, key, noteId }
  const busy = (key, noteId) => [...turns.values()].some((t) => t.key === key && t.noteId === (noteId || null));

  /** Start a chat turn on a page, or on one note. Streams to the panel; saves both sides. */
  async function startChat(b) {
    const key = pageKey(b.url || '') || fail(400, 'url is not a page address');
    const text = typeof b.text === 'string' ? b.text.trim().slice(0, 8000) : '';
    if (!text) fail(400, 'ask something');
    const noteId = b.noteId || null;
    const sent = Array.isArray(b.noteIds) ? b.noteIds.filter((id) => /^n_[a-z0-9]+$/.test(id)).slice(0, 50) : [];
    if (busy(key, noteId)) fail(409, 'Claude is still answering here: wait, or stop it');
    const project = loadProject(dir);
    const shot = /^s_[a-z0-9]{4,20}$/.test(b.shot || '') ? b.shot : null;
    const outline = typeof b.outline === 'string' ? b.outline.slice(0, 4000) : '';
    const setup = await editNotes((notes) => {
      const page = notes.pages[key] || (notes.pages[key] = { url: b.url, title: '', viewport: null, notes: [], chat: { messages: [] } });
      page.chat ||= { messages: [] };
      const note = noteId ? page.notes.find((n) => n.id === noteId) || fail(404, 'no such note on this page') : null;
      const thread = note ? note.thread : page.chat.messages;
      const history = thread.slice();
      // A new message moves the conversation on: an earlier form nobody answered no longer applies.
      for (const m of thread) if (m.form?.status === 'open') m.form.status = 'closed';
      thread.push(normalizeMessage({ from: 'you', text }));
      const had = note ? note.chatSession : page.chat.session;
      const session = had || newSession();
      if (note) note.chatSession = session;
      else page.chat.session = session;
      return { page: JSON.parse(JSON.stringify(page)), note: note && JSON.parse(JSON.stringify(note)), history, session, resume: !!had };
    });
    pageChanged(key);
    const turn = newId('t');
    // Notes the user ticked and sent together: Claude should know which they mean.
    const sentNotes = sent.map((id) => setup.page.notes.find((n) => n.id === id)).filter(Boolean);
    const about = sentNotes.length
      ? `\n\n(They sent you ${sentNotes.length === 1 ? 'note' : 'notes'} ${sentNotes.map((n) => n.n).join(', ')}: ${sentNotes.map((n) => `${n.n}. ${n.text || '(no words)'}`).join(' ')})`
      : '';
    const first = () =>
      [
        contextPrompt({ project, dir, page: setup.page, url: b.url, note: setup.note, notes: setup.page.notes, outline, shot, actions: listActions(dir) }),
        ...(setup.history.length
          ? ['', 'The conversation on this so far:', ...setup.history.map((m) => `${m.from === 'claude' ? 'Claude' : 'User'}: ${m.text}`)]
          : []),
        '',
        `The user asks: ${text}${about}`,
      ].join('\n');
    const ev = (type, extra) => broadcast({ type, key, noteId, turn, ...extra });
    const go = (session, resume) =>
      runTurn({
        bin: project.claude,
        repo: project.repo,
        session,
        resume,
        // Chat's file tools stay in the repo; screenshots are kept in the project folder, so it may read those too.
        readDirs: [paths(dir).shots],
        // Every turn ends with the actions chat can hand work to, so a resumed conversation knows them too.
        prompt: resume ? `${text}${about}\n\n${actionReminder(listActions(dir))}` : first(),
        on: { delta: (d) => ev('chat', { delta: d }), tool: (label) => ev('chat-tool', { label }) },
      });
    let run = go(setup.session, setup.resume);
    turns.set(turn, { key, noteId, stop: () => run.stop() });
    ev('chat-start', {});
    (async () => {
      let r = await run.done;
      // Claude may have forgotten an old conversation: start it again, with the page in front of it.
      if (r.error && setup.resume && !r.stopped) {
        const fresh = newSession();
        run = go(fresh, false);
        r = await run.done;
        r.session = fresh;
      }
      turns.delete(turn);
      // Claude thinks the user wants something done: it ends with a form for them to approve.
      const known = listActions(dir)
        .filter((a) => a.available)
        .map((a) => a.id);
      const taken = r.error || r.stopped ? { text: r.text, form: null } : takeForm(r.text, known);
      const said = r.error ? `Couldn't answer: ${r.error}` : taken.text + (r.stopped ? ' (stopped)' : '');
      const message = normalizeMessage({
        from: 'claude',
        text: said,
        ...(taken.form ? { form: { ...taken.form, noteIds: noteId ? [noteId] : sent, status: 'open' } } : {}),
      });
      await editNotes((notes) => {
        const page = notes.pages[key];
        const note = noteId ? page?.notes.find((n) => n.id === noteId) : null;
        const target = note ? note.thread : page?.chat?.messages;
        if (!target) return;
        if (message.text.trim()) target.push(message);
        if (note) note.chatSession = r.session;
        else page.chat.session = r.session;
      });
      ev('chat-done', { message, ...(r.error ? { error: r.error } : {}) });
      pageChanged(key);
    })().catch((e) => console.error(e));
    return { turn, key, noteId };
  }

  // ---------- routing ----------

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const origin = req.headers.origin || null;
    // Only requests addressed to this machine by name (blocks DNS rebinding).
    const hostName = (req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost'].includes(hostName)) return send(res, 403, { error: 'forbidden' });
    const isExt = !!extensionId(origin);
    const path = url.pathname;
    const m = req.method;

    if (m === 'OPTIONS') {
      if (!isExt) return send(res, 403, { error: 'forbidden' });
      res.writeHead(204, { ...cors(origin), 'access-control-max-age': '600', 'access-control-allow-private-network': 'true' });
      return res.end();
    }
    const reply = (status, body) => send(res, status, body, isExt ? cors(origin) : {});

    if (m === 'GET' && path === '/api/health') {
      const p = loadProject(dir) || {};
      return reply(200, {
        app: APP,
        protocol: PROTOCOL,
        name: p.name,
        origins: p.origins || [],
        dir,
        repo: p.repo,
        connected: pairing.connected(),
        listening: listeners.size > 0,
        ...(stale() ? { stale: true } : {}),
      });
    }

    const body = async () => {
      if (!(req.headers['content-type'] || '').startsWith('application/json')) fail(415, 'expected JSON');
      const text = await readBody(req);
      try {
        return text ? JSON.parse(text) : {};
      } catch {
        fail(400, 'bad JSON');
      }
    };

    let mm;
    if (m === 'POST' && path === '/api/connect') {
      if (!isExt) return reply(403, { error: 'only the Annotate for Coding Agents extension can connect' });
      // Right after setup, the first Connect goes straight through, and closes the window.
      const open = await serial(() => {
        const project = loadProject(dir);
        if (!pairWindowOpen(project)) return false;
        const { pairUntil: _p, ...rest } = project;
        saveProject(dir, rest);
        return true;
      });
      if (open) {
        const r = pairing.connect(origin);
        if (r.error) return reply(r.status, { error: r.error });
        announceConnected();
        return reply(200, { token: r.token, protocol: PROTOCOL });
      }
      // Otherwise it waits for the user to approve it in Claude Code.
      sweepPending();
      if (pending.size >= MAX_PENDING) return reply(429, { error: 'Too many connection requests are waiting. Approve or deny them in Claude Code first.' });
      const id = randomBytes(24).toString('base64url');
      let code;
      do code = String(randomInt(1000, 10000));
      while ([...pending.values()].some((p) => p.code === code));
      pending.set(id, { code, origin, at: Date.now(), token: null });
      say(`a browser asks to connect, code ${code}: approve it with annotate.mjs approve ${code}`);
      log(dir, { event: 'connect request', code });
      for (const l of listeners.keys()) l.write(`data: ${JSON.stringify({ type: 'connect-request', code })}\n\n`);
      return reply(202, { pending: id, code, protocol: PROTOCOL });
    }

    // The extension waits on its request. The pending id is the secret; Chrome may leave Origin off this GET.
    if (m === 'GET' && (mm = /^\/api\/connect\/([A-Za-z0-9_-]{32})$/.exec(path))) {
      if (origin && !isExt) return reply(403, { error: 'forbidden' });
      sweepPending();
      const p = pending.get(mm[1]);
      if (!p) return reply(404, { error: 'This connection wasn’t approved (it was denied, or it expired). Press Connect to ask again.' });
      if (!p.token) return reply(202, { pending: mm[1], code: p.code });
      pending.delete(mm[1]);
      return reply(200, { token: p.token, protocol: PROTOCOL });
    }

    const who = pairing.authorize(req, url, secret);
    if (!who) return reply(origin && !isExt ? 403 : 401, { error: origin && !isExt ? 'forbidden' : 'not connected' });
    const localOnly = () => who === 'local' || fail(403, 'local scripts only');

    // ---------- approving a Connect (local scripts only: the user, through Claude Code) ----------

    if (m === 'GET' && path === '/api/connect/requests') {
      localOnly();
      sweepPending();
      return reply(200, { requests: [...pending.values()].filter((p) => !p.token).map((p) => ({ code: p.code, at: new Date(p.at).toISOString() })) });
    }

    if (m === 'POST' && (mm = /^\/api\/connect\/(approve|deny)$/.exec(path))) {
      localOnly();
      const { code } = await body();
      sweepPending();
      const hit = [...pending.entries()].find(([, p]) => p.code === String(code || '').trim() && !p.token);
      if (!hit) fail(404, `no connection request with code ${code} is waiting`);
      const [id, p] = hit;
      if (mm[1] === 'deny') {
        pending.delete(id);
        log(dir, { event: 'connect denied', code: p.code });
        return reply(200, { denied: p.code });
      }
      const r = pairing.connect(p.origin);
      if (r.error) fail(r.status, r.error);
      p.token = r.token;
      p.at = Date.now(); // the extension has a while to pick it up
      announceConnected();
      return reply(200, { approved: p.code });
    }

    // ---------- the extension and scripts ----------

    if (m === 'GET' && path === '/api/project') {
      return reply(200, { protocol: PROTOCOL, project: loadProject(dir), actions: listActions(dir), jobs: publicJobs(), claude: claude(), dir });
    }

    if (m === 'GET' && path === '/api/stream') return attachPanel(req, res, isExt ? origin : null);

    if (m === 'GET' && path === '/api/page') {
      const key = pageKey(url.searchParams.get('url') || '') || fail(400, 'which page? pass ?url=');
      return reply(200, { key, page: loadNotes(dir).pages[key] || null });
    }

    if (m === 'PUT' && path === '/api/page') {
      const b = await body();
      const key = pageKey(b.url || '') || fail(400, 'url is not a page address');
      if (!Array.isArray(b.notes)) fail(400, 'notes must be a list');
      const page = await editNotes((notes) => {
        const prev = notes.pages[key];
        notes.pages[key] = {
          url: String(b.url).slice(0, 2000),
          title: typeof b.title === 'string' ? b.title.slice(0, 300) : prev?.title || '',
          viewport: b.viewport || prev?.viewport || null,
          notes: mergePage(prev, b.notes),
          chat: prev?.chat || { messages: [] },
          chatArchive: prev?.chatArchive || [],
          deleted: prev?.deleted || [],
        };
        return notes.pages[key];
      });
      pageChanged(key, b.client || null);
      return reply(200, { key, page: loadNotes(dir).pages[key] || page });
    }

    if (m === 'POST' && path === '/api/shots') {
      const { data } = await body();
      const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(data || '');
      if (!match) fail(400, 'expected a PNG data URL');
      const png = Buffer.from(match[1], 'base64');
      if (folderSize(paths(dir).shots) + png.length > maxShotsBytes())
        fail(
          507,
          `The screenshots folder is full (${+(maxShotsBytes() / 2 ** 30).toFixed(2)} GB). Delete old notes' screenshots from ${paths(dir).shots} to make room.`,
        );
      const id = newId('s');
      writeFileSync(join(paths(dir).shots, `${id}.png`), png);
      return reply(200, { id });
    }

    if (m === 'POST' && path === '/api/dispatch') return reply(200, await dispatch(await body()));

    if (m === 'POST' && (mm = /^\/api\/notes\/(n_[a-z0-9]+)\/reply$/.exec(path))) {
      const { text } = await body();
      if (!text || !String(text).trim()) fail(400, 'empty reply');
      const out = await editNotes((notes) => {
        const hit = findNote(notes, mm[1]) || fail(404, 'no such note');
        hit.note.thread.push(normalizeMessage({ from: 'you', text: String(text).trim() }));
        if (hit.note.status === 'done') hit.note.status = 'open';
        return hit;
      });
      pageChanged(out.key);
      return reply(200, { note: out.note });
    }

    if (m === 'POST' && path === '/api/chat') {
      const b = await body();
      return reply(200, await startChat(b));
    }

    if (m === 'POST' && (mm = /^\/api\/forms\/(m_[a-z0-9]+)$/.exec(path))) {
      const b = await body();
      const key = pageKey(b.url || '') || fail(400, 'url is not a page address');
      const noteId = b.noteId || null;
      // Find the form, and settle it under the lock so it can't be answered twice.
      const found = await editNotes((notes) => {
        const page = notes.pages[key] || fail(404, 'no such page');
        const thread = noteId ? (page.notes.find((n) => n.id === noteId) || fail(404, 'no such note')).thread : page.chat?.messages || [];
        const msg = thread.find((x) => x.id === mm[1]) || fail(404, 'no such message');
        if (!msg.form) fail(400, 'that message has no form');
        if (msg.form.status !== 'open') fail(409, `this was already ${msg.form.status === 'accepted' ? 'approved' : 'answered'}`);
        if (b.choice === 'other') {
          if (!String(b.text || '').trim()) fail(400, 'say what you want instead');
          msg.form.status = 'declined';
        } else {
          const i = Number(b.choice);
          if (!Number.isInteger(i) || !msg.form.options[i]) fail(400, 'which option?');
          msg.form.status = 'accepted';
          msg.form.choice = i;
        }
        return JSON.parse(JSON.stringify(msg.form));
      });
      if (b.choice === 'other') {
        pageChanged(key);
        return reply(200, await startChat({ url: b.url, noteId, noteIds: found.noteIds, text: String(b.text).trim() }));
      }
      const option = found.options[found.choice];
      let out;
      try {
        // Approving the form is the go-ahead, for actions that leave the machine too.
        out = await dispatch({
          action: option.action,
          url: b.url,
          noteIds: found.noteIds,
          text: `The user approved this: ${option.text}`,
          includeChat: !noteId,
          confirm: true,
        });
      } catch (e) {
        // It couldn't go: put the form back so they can try again or say something else.
        await editNotes((notes) => {
          const page = notes.pages[key];
          const thread = noteId ? page.notes.find((n) => n.id === noteId).thread : page.chat.messages;
          const msg = thread.find((x) => x.id === mm[1]);
          msg.form.status = 'open';
          delete msg.form.choice;
        });
        pageChanged(key);
        throw e;
      }
      await editNotes((notes) => {
        const page = notes.pages[key];
        const thread = noteId ? page.notes.find((n) => n.id === noteId)?.thread : page.chat?.messages;
        const msg = thread?.find((x) => x.id === mm[1]);
        if (msg && out.job) msg.form.job = out.job.id;
      });
      pageChanged(key);
      return reply(200, out);
    }

    if (m === 'POST' && path === '/api/chat/stop') {
      const { turn } = await body();
      const t = turns.get(turn) || fail(404, 'no such turn');
      t.stop();
      return reply(200, { ok: true });
    }

    if (m === 'POST' && (mm = /^\/api\/jobs\/(j_[a-z0-9]+)\/followup$/.exec(path))) {
      const { action: which } = await body();
      if (!FOLLOWUPS[which]) fail(400, `a follow-up is one of ${Object.keys(FOLLOWUPS).join(', ')}`);
      const job = await serial(() => {
        const parent = loadJob(dir, mm[1]) || fail(404, 'no such job');
        const why = followupRefusal(parent, which, loadJobs(dir), loadCapabilities(dir));
        if (why) fail(409, why);
        const { needs: _n, ...def } = FOLLOWUPS[which];
        const extra = followupExtra(parent, which, { base: which === 'pr' ? currentBranch(loadProject(dir).repo) : null });
        // A pull request from a worktree branch only pushes it: the checkout isn't touched, so it holds nothing.
        if (which === 'pr' && extra.source === 'worktree') def.edits = 'none';
        const notes = loadNotes(dir);
        const picked = parent.noteIds.map((id) => findNote(notes, id)?.note).filter(Boolean);
        return createJob(dir, {
          action: { id: which, ...def },
          page: parent.page,
          url: parent.url,
          title: parent.title,
          viewport: parent.viewport,
          notes: picked.map((n) => JSON.parse(JSON.stringify(n))),
          text: '',
          parent,
          extra,
        });
      });
      log(dir, { event: 'job', id: job.id, action: which, parent: mm[1] });
      await serial(kick);
      jobsChanged();
      return reply(200, { job: pub(loadJob(dir, job.id)) });
    }

    // ---------- managing threads ----------

    if (m === 'POST' && (mm = /^\/api\/notes\/(n_[a-z0-9]+)\/(archive|unarchive|delete)$/.exec(path))) {
      const [, id, verb] = mm;
      const out = await editNotes((notes) => {
        const hit = findNote(notes, id) || fail(404, 'no such note');
        if (hit.note.status === 'sent') fail(409, 'Claude is working on this note: wait until it finishes');
        if (busy(hit.key, id)) fail(409, 'Claude is still answering here: wait, or stop it');
        if (verb === 'delete') {
          hit.page.notes = hit.page.notes.filter((n) => n.id !== id);
          hit.page.deleted = [...(hit.page.deleted || []), id].slice(-500);
        } else if (verb === 'archive') hit.note.archived = nowIso();
        else delete hit.note.archived;
        return { key: hit.key };
      });
      log(dir, { event: `note ${verb}`, id });
      pageChanged(out.key);
      return reply(200, { ok: true });
    }

    if (m === 'POST' && (mm = /^\/api\/chat\/(archive|delete)$/.exec(path))) {
      const b = await body();
      const key = pageKey(b.url || '') || fail(400, 'url is not a page address');
      const verb = mm[1];
      await editNotes((notes) => {
        const page = notes.pages[key] || fail(404, 'no such page');
        if (b.archiveId) {
          // An archived conversation: only deleting applies.
          if (verb !== 'delete') fail(400, 'that conversation is archived already');
          page.chatArchive = (page.chatArchive || []).filter((c) => c.id !== b.archiveId);
          return;
        }
        if (busy(key, null)) fail(409, 'Claude is still answering here: wait, or stop it');
        if (verb === 'archive' && page.chat?.messages?.length)
          page.chatArchive = [...(page.chatArchive || []), { id: newId('c'), messages: page.chat.messages, archivedAt: nowIso() }].slice(-20);
        // Either way the page chat starts over, as a new conversation.
        page.chat = { messages: [] };
      });
      log(dir, { event: `chat ${verb}`, page: key });
      pageChanged(key);
      return reply(200, { ok: true });
    }

    if (m === 'POST' && path === '/api/origins') {
      const { add = [] } = await body();
      const clean = (Array.isArray(add) ? add : []).map(normalizeOrigin).filter(Boolean);
      const p = await serial(() => {
        const project = loadProject(dir);
        project.origins = [...new Set([...(project.origins || []), ...clean])];
        saveProject(dir, project);
        return loadProject(dir);
      });
      broadcast({ type: 'project', project: p });
      return reply(200, { project: p });
    }

    if (m === 'POST' && (mm = /^\/api\/jobs\/(j_[a-z0-9]+)\/undo$/.exec(path))) {
      const out = await serial(() => {
        const job = loadJob(dir, mm[1]) || fail(404, 'no such job');
        if (job.status !== 'done' || !job.baseline || !job.changes?.length) fail(409, 'this job has nothing to undo');
        if (job.undone) fail(409, 'already undone');
        if (inPullRequest(job, loadJobs(dir))) fail(409, 'this change is committed for a pull request now, so Undo would fight it');
        const project = loadProject(dir);
        const r = undo(project.repo, job.baseline, job.changes);
        saveJob(dir, { ...job, undone: { at: nowIso(), ...r } });
        const notes = loadNotes(dir);
        const touched = postToNotes(notes, job, {
          from: 'claude',
          text: r.skipped.length
            ? `Undid ${r.restored.length} file(s). Kept ${r.skipped.map((s) => `${s.path} (${s.why})`).join(', ')}.`
            : `Undone: put back ${r.restored.join(', ')}.`,
        });
        saveNotes(dir, notes);
        return { r, touched };
      });
      for (const k of out.touched) pageChanged(k);
      jobsChanged();
      log(dir, { event: 'undo', id: mm[1] });
      return reply(200, out.r);
    }

    // ---------- the session (local scripts only) ----------

    if (m === 'GET' && path === '/api/claude/events') {
      localOnly();
      return attachListener(req, res);
    }

    if (m === 'POST' && path === '/api/claude/state') {
      localOnly();
      const { phase = 'idle', message = '' } = await body();
      if (!PHASES.includes(phase)) fail(400, `phase is one of ${PHASES.join(', ')}`);
      claudeState = { phase, message: String(message).slice(0, 300) };
      claudeChanged();
      return reply(200, { ok: true });
    }

    if (m === 'POST' && path === '/api/capabilities') {
      localOnly();
      const caps = saveCapabilities(dir, await body());
      broadcast({ type: 'actions', actions: listActions(dir) });
      jobsChanged(); // the follow-ups a job allows depend on what the session can do
      return reply(200, { capabilities: caps, actions: listActions(dir) });
    }

    if (m === 'POST' && (mm = /^\/api\/jobs\/(j_[a-z0-9]+)\/(start|say|done|fail)$/.exec(path))) {
      localOnly();
      const [, id, verb] = mm;
      const b = await body();
      const out = await serial(() => {
        const job = loadJob(dir, id) || fail(404, 'no such job');
        const project = loadProject(dir);
        const notes = loadNotes(dir);
        let touched = new Set();
        if (verb === 'start') {
          if (!['queued', 'offered'].includes(job.status)) fail(409, `job is ${job.status}`);
          job.status = 'running';
          job.startedAt = nowIso();
          // Pull request follow-ups commit, switch branches and pull: nothing there for Undo to put back.
          if (job.edits === 'checkout' && !['pr', 'merge-pr'].includes(job.action)) job.baseline = baseline(project.repo);
        } else if (verb === 'say') {
          if (!ACTIVE.includes(job.status)) fail(409, `job is ${job.status}`);
          const text = String(b.text || '').trim() || fail(400, 'nothing to say');
          job.said = (job.said || 0) + 1;
          touched = postToNotes(notes, job, { from: 'claude', text });
        } else if (verb === 'done') {
          if (!ACTIVE.includes(job.status)) fail(409, `job is ${job.status}`);
          job.status = 'done';
          job.doneAt = nowIso();
          job.summary = String(b.summary || '').slice(0, 2000);
          job.links = (Array.isArray(b.links) ? b.links : []).filter((l) => /^https?:\/\//.test(l)).slice(0, 10);
          if (b.branch) job.branch = String(b.branch).slice(0, 200);
          if (b.base) job.base = String(b.base).slice(0, 200);
          if (b.worktree) job.worktree = String(b.worktree).slice(0, 1000);
          if (b.preview && normalizeOrigin(b.preview)) {
            job.preview = String(b.preview).slice(0, 2000);
            // The preview is a site of this project too, so the extension connects there.
            const o = normalizeOrigin(b.preview);
            if (!(project.origins || []).includes(o)) saveProject(dir, { ...project, origins: [...(project.origins || []), o] });
          }
          if (Array.isArray(b.files)) job.files = b.files.map(String).slice(0, 200);
          if (job.baseline) job.changes = changes(project.repo, job.baseline);
          const lines = [];
          // An answer was already posted in full with `say`; the summary would only repeat it.
          // "Claude decides" jobs start their summary with the action taken ("[Fix now] …"): the thread says it plainly.
          if (!(job.action === 'answer' && job.said))
            lines.push((job.summary || 'Done.').replace(/^\[([^\]]+)\]\s*/, (_, a) => (a === 'Answer' ? '' : `${a}: `)));
          if (job.links.length) lines.push(...job.links);
          if (job.branch && ['fix-worktree', 'pr'].includes(job.action)) lines.push(`Branch: ${job.branch}`);
          if (job.preview) lines.push(`Preview: ${job.preview}`);
          if (lines.length) touched = postToNotes(notes, job, { from: 'claude', text: lines.join('\n') });
          for (const nid of job.noteIds) {
            const hit = findNote(notes, nid);
            if (hit && hit.note.job === job.id) hit.note.status = 'done';
            if (hit) touched.add(hit.key);
          }
        } else {
          if (!ACTIVE.includes(job.status)) fail(409, `job is ${job.status}`);
          job.status = 'failed';
          job.doneAt = nowIso();
          job.error = String(b.error || 'failed').slice(0, 2000);
          touched = postToNotes(notes, job, { from: 'claude', text: `Couldn't finish: ${job.error}` });
          for (const nid of job.noteIds) {
            const hit = findNote(notes, nid);
            if (hit && hit.note.job === job.id) hit.note.status = 'open';
            if (hit) touched.add(hit.key);
          }
        }
        saveJob(dir, job);
        saveNotes(dir, notes);
        if (verb === 'done' || verb === 'fail') kick();
        return { job, touched };
      });
      for (const k of out.touched) pageChanged(k);
      if (verb !== 'say') {
        jobsChanged();
        log(dir, { event: `job ${verb}`, id });
      }
      return reply(200, { job: pub(out.job) });
    }

    return reply(404, { error: 'not found' });
  }

  const app = {
    url: null,
    pairing,
    handle(req, res) {
      route(req, res).catch((err) => {
        // Only our own HttpErrors carry a status for the client; anything else (a git failure…) is a 500.
        const status = err instanceof HttpError ? err.status : 500;
        if (status === 500) console.error(err);
        if (!res.headersSent) {
          const origin = req.headers.origin;
          send(res, status, { error: err.message || 'error', ...(err.extra || {}) }, extensionId(origin) ? cors(origin) : {});
        } else res.end();
      });
    },
    stop() {
      clearInterval(ping);
      for (const t of turns.values()) t.stop();
      for (const r of [...panels, ...listeners.keys()]) r.end();
    },
  };
  return app;
}

/**
 * A job as the panel sees it: no baseline internals, plus what it offers now. `jobs` (all of them) and
 * `caps` decide `followups` and `canUndo`.
 *   followups  the follow-up ids POST /api/jobs/<id>/followup accepts now ([] unless the job is done)
 *   link       its issue, ticket or pull request URL (a merge-pr job: the pull request it merges)
 *   refresh    the job changed the files the dev site serves: offer to reload the page
 */
function publicJob(job, jobs = [], caps = null) {
  if (!job) return job;
  const { baseline: _b, notes, instruction: _i, ...rest } = job;
  const done = job.status === 'done';
  const link = job.action === 'pr' ? prLink(job) : job.link || job.links?.[0] || null;
  return {
    ...rest,
    notes: notes?.length || 0,
    canUndo: done && !!job.changes?.length && !job.undone && !inPullRequest(job, jobs),
    followups: followupsFor(job, jobs, caps),
    refresh: done && !job.undone && (!!job.changes?.length || ['merge', 'merge-pr'].includes(job.action)),
    ...(link ? { link } : {}),
  };
}

const cors = (origin) =>
  origin
    ? {
        'access-control-allow-origin': origin,
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
        vary: 'origin',
      }
    : {};

function readBody(req) {
  return new Promise((ok, bad) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        bad(new HttpError(413, 'too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', bad);
  });
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(JSON.stringify(body));
}
