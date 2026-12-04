// The side panel: finds the companion server for the active tab's site, connects to it, and holds the
// live stream (the background worker can't). It's an inbox of conversations for the page: the page
// chat, and one per note. Open one to read it and reply. Claude answers questions, and for anything
// to be done it proposes what it will do in a form you approve; nothing happens until you do.

import {
  allServers,
  api,
  blocker,
  chooseServer,
  connect as connectServer,
  connectedDirs,
  forget,
  isOwnServer,
  originOf,
  PROTOCOLS,
  serverFor,
  stream,
  tokenFor,
} from '../lib/servers.js';

const $ = (s) => document.querySelector(s);
const views = ['nosite', 'servers', 'protocol', 'ready', 'settings'];
const showView = (v) => {
  if (v !== 'servers') watchForServers(false);
  views.forEach((x) => ($(`#v-${x}`).hidden = x !== v));
};

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const STATUS = { open: '', saved: 'Saved', sent: 'With Claude', done: 'Done' };
const PAGE = 'page'; // the page chat's thread id

let tab = null; // the active tab
let origin = null;
let server = null;
let source = null; // EventSource
let page = null; // { key, page } for the active tab
let claude = { connected: false, phase: 'idle', message: '' };
let actions = [];
let jobs = [];
let open = null; // the open thread: PAGE, a note id, or null for the inbox
const selected = new Set(); // note ids ticked in the inbox
const live = new Map(); // "<key>|<noteId or ''>" → { turn, text, tool }
let seen = {}; // "<key>|<thread>" → id of the last message read there
let heard = false; // the stream's hello has arrived: what `claude` says is real
let picking = null; // the servers view: 'none' (no server running) or 'pick' (which project is this site?)
let onboarding = null; // Get started: { note, sent, approved, dismissed }, kept in chrome.storage.local

// ---------- the header ----------

function pill() {
  const p = $('#pill');
  let state = 'off';
  let text = 'Claude offline';
  if (!server) text = 'Not connected';
  else if (claude.phase === 'error') [state, text] = ['error', claude.message || 'Claude hit a problem'];
  else if (claude.phase === 'working') [state, text] = ['busy', claude.message || 'Claude is working…'];
  else if (claude.connected) [state, text] = ['on', 'Claude connected'];
  p.dataset.state = state;
  $('#pill-text').textContent = text;
  p.title = server
    ? `${state === 'busy' || state === 'error' ? `${text}\n` : ''}${server.name} · port ${server.port}${claude.connected ? '' : ' · chat works; approved work waits until Claude reconnects'}`
    : '';
}

// ---------- the switcher: which Claude server this site's notes go to ----------

function switcherName() {
  $('#sw-name').textContent = server
    ? server.name
    : picking === 'pick'
      ? 'Pick a project'
      : origin && picking !== 'none'
        ? 'Not connected'
        : 'Annotate for Coding Agents';
  $('#switcher').title = server ? `${server.name} · ${server.origins.join(', ')}` : 'Claude servers';
}

async function openSwitcher() {
  const menu = $('#sw-menu');
  menu.hidden = false;
  $('#switcher').setAttribute('aria-expanded', 'true');
  $('#sw-site').textContent = origin || 'No site in this tab';
  const all = await allServers();
  $('#sw-none').hidden = all.length > 0;
  $('#sw-list').replaceChildren(
    ...all.map((s) => {
      const li = document.createElement('li');
      const current = !!server && s.dir === server.dir;
      li.className = `sw-item${current ? ' current' : ''}`;
      const text = document.createElement('span');
      text.className = 'sw-text';
      text.append(
        Object.assign(document.createElement('span'), { className: 'sw-title', textContent: s.name }),
        Object.assign(document.createElement('span'), {
          className: 'sw-meta',
          textContent: `${s.listening ? 'Claude listening' : 'Claude not listening'} · ${s.origins.join(', ') || 'no sites yet'}`,
        }),
      );
      const dot = Object.assign(document.createElement('span'), { className: `row-dot${s.listening ? ' on' : ''}` });
      li.append(dot, text);
      if (current) li.appendChild(Object.assign(document.createElement('span'), { className: 'icon i-check', title: 'This site’s notes go here' }));
      else if (origin) {
        const lists = s.origins.some((o) => originOf(o) === origin);
        const b = Object.assign(document.createElement('button'), { className: 'btn outline', textContent: lists ? 'Switch' : 'Use for this site' });
        b.addEventListener('click', async () => {
          if (lists) {
            await chooseServer(origin, s.dir);
            closeSwitcher();
            disconnect();
            return refresh();
          }
          await chooseServer(origin, s.dir);
          closeSwitcher();
          await useForSite(s, b);
        });
        li.appendChild(b);
      }
      return li;
    }),
  );
}

function closeSwitcher() {
  $('#sw-menu').hidden = true;
  $('#switcher').setAttribute('aria-expanded', 'false');
}

$('#switcher').addEventListener('click', () => ($('#sw-menu').hidden ? openSwitcher() : closeSwitcher()));
$('#sw-refresh').addEventListener('click', () => openSwitcher());
document.addEventListener('click', (e) => {
  if (!$('#sw-menu').hidden && !e.target.closest('#sw-menu, #switcher')) closeSwitcher();
});
document.addEventListener('keydown', (e) => e.key === 'Escape' && !$('#sw-menu').hidden && closeSwitcher());

function flash(text) {
  const p = $('#pill');
  p.dataset.state = 'error';
  $('#pill-text').textContent = text;
  p.title = text;
  setTimeout(pill, 4000);
}

// ---------- which tab, which site, which server ----------

// ?tab=<id> pins the panel to one tab (the browser tests open the panel as a page of its own).
const pinnedTab = Number(new URLSearchParams(location.search).get('tab')) || null;

async function activeTab() {
  if (pinnedTab) return chrome.tabs.get(pinnedTab).catch(() => null);
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t || null;
}

async function refresh() {
  tab = await activeTab();
  const o = originOf(tab?.url || '');
  toolsButton();
  if (!o || isOwnServer(o)) {
    origin = null;
    disconnect();
    return showView('nosite');
  }
  if (o !== origin) disconnect();
  origin = o;
  picking = null;
  server = await serverFor(origin, { fresh: true });
  pill();
  switcherName();
  if (!server) return showServers(null);
  const why = await blocker(server);
  if (why === 'protocol') {
    const newer = server.protocol > Math.max(...PROTOCOLS);
    $('#protocol-text').textContent = newer
      ? `The Claude plugin speaks a newer protocol (${server.protocol}) than this extension. Chrome updates extensions by itself; to update now, open chrome://extensions and press Update.`
      : `This extension needs a newer Annotate for Coding Agents plugin. In Claude Code, run /plugin update annotate-for-coding-agents, then restart the server.`;
    return showView('protocol');
  }
  if (why === 'unconnected') return showServers(server);
  await connect();
}

/**
 * Every Annotate for Coding Agents server running on this machine. With `here` (the server whose project lists this
 * site), just that one, to Connect to. Without it, all of them, to pick which project the site belongs to.
 * With none running yet, the steps to take in Claude Code; the panel watches and moves on by itself.
 */
async function showServers(here = null) {
  showView('servers');
  $('#servers-error').hidden = true;
  $('#retry').hidden = true;
  const all = here ? [here] : await allServers();
  picking = here ? null : all.length ? 'pick' : 'none';
  switcherName();
  $('#servers-none').hidden = all.length > 0;
  watchForServers(!all.length);
  $('#servers').hidden = !all.length;
  $('#servers-h').textContent = here ? `Connect to ${here.name}` : all.length ? 'Which project is this site?' : 'Set up Claude Code';
  const p = $('#servers-p');
  if (here)
    p.replaceChildren(
      'This site is part of ',
      Object.assign(document.createElement('b'), { textContent: here.name }),
      '. Connect once and this panel sends your notes and questions to its Claude session.',
    );
  else
    p.textContent = all.length
      ? "This site isn't in any project yet. Pick the one it belongs to and your notes go to that project's Claude session."
      : 'No Claude session is serving this site yet. Two things in Claude Code:';
  // Connect: what it means. Which project: the site, the servers by count, and Chrome's question to come.
  $('#servers-why').hidden = !here;
  if (here) $('#why-project').textContent = `Your notes stay on this machine, in ${here.name}'s project.`;
  const pick = !here && all.length > 0;
  $('#servers-site').hidden = !pick;
  $('#servers-site span').textContent = origin || '';
  $('#servers-k').hidden = !pick;
  $('#servers-k').textContent = `Running on this machine · ${all.length}`;
  $('#servers-perm').hidden = !pick || !origin || LOCAL.test(origin);
  $('#perm-host').textContent = origin ? new URL(origin).host : '';
  const tpl = $('#t-server');
  const bare = (o) => o.replace(/^https?:\/\//, '');
  $('#servers').replaceChildren(
    ...all.map((s) => {
      const li = tpl.content.firstElementChild.cloneNode(true);
      li.classList.toggle('here', s === here);
      li.classList.toggle('dim', s !== here && !s.listening);
      li.querySelector('.row-title').textContent = s.name;
      const last = li.querySelector('.row-last');
      const sites = s.origins.map(bare).join(', ') || 'no sites yet';
      const listening = s.listening ? 'Claude listening' : 'Claude not listening';
      last.replaceChildren(
        Object.assign(document.createElement('span'), { className: `row-dot${s.listening ? ' on' : ''}` }),
        document.createTextNode(here ? `${listening} · ${sites}` : listening),
      );
      if (!here) last.after(Object.assign(document.createElement('span'), { className: 'row-sub', textContent: sites, title: s.origins.join(', ') }));
      last.title = last.textContent;
      const b = li.querySelector('button');
      if (s === here) {
        b.textContent = 'Connect';
        b.addEventListener('click', () => connectTo(s, b));
      } else {
        b.textContent = 'Use for this site';
        if (!s.listening) b.classList.add('outline');
        b.addEventListener('click', () => useForSite(s, b));
      }
      return li;
    }),
  );
}

/** While the panel says to set up Claude Code: look for a server every 2 s, and move on when one runs. */
let watchTimer = null;
function watchForServers(on) {
  clearInterval(watchTimer);
  watchTimer = null;
  if (!on) return;
  watchTimer = setInterval(async () => {
    if ($('#v-servers').hidden || $('#servers-none').hidden) return watchForServers(false);
    if (!(await allServers()).length || !watchTimer) return;
    watchForServers(false);
    refresh();
  }, 2000);
}

function serversError(text) {
  $('#servers-error').textContent = text;
  $('#servers-error').hidden = false;
  $('#retry').hidden = false;
}

/**
 * Connect, showing the code to approve in Claude Code when the server asks for one (any Connect but the
 * first one right after setup: lib/pairing.mjs).
 */
async function connectWithApproval(s) {
  $('#servers-error').hidden = true;
  const r = await connectServer(s, {
    onCode: (code) => {
      $('#approve-code').textContent = code;
      $('#servers-approve').hidden = false;
    },
  });
  $('#servers-approve').hidden = true;
  return r;
}

async function connectTo(s, button) {
  button.disabled = true;
  const r = await connectWithApproval(s);
  if (!r.ok) {
    button.disabled = false;
    return serversError(r.error);
  }
  refresh();
}

/** This site joins a project: Chrome's permission for it (when it isn't this machine), then Connect, then the server lists it. */
async function useForSite(s, button) {
  // Must run straight from the click: Chrome only asks inside a user gesture.
  if (!LOCAL.test(origin) && !(await chrome.permissions.request({ origins: [`${origin}/*`] }))) return;
  button.disabled = true;
  if (!(await tokenFor(s.dir))) {
    const r = await connectWithApproval(s);
    if (!r.ok) {
      button.disabled = false;
      return serversError(r.error);
    }
  }
  const r = await api(s, 'POST', '/api/origins', { add: [origin] });
  if (r.status !== 200) {
    button.disabled = false;
    return serversError(r.body?.error || 'Couldn’t add the site');
  }
  if (tab?.id) await chrome.runtime.sendMessage({ kind: 'inject', tabId: tab.id }).catch(() => {});
  refresh();
}

// ---------- connecting ----------

function disconnect() {
  source?.close();
  source = null;
  server = null;
  page = null;
  open = null;
  live.clear();
  heard = false;
  claude = { connected: false, phase: 'idle', message: '' };
  pill();
  switcherName();
}

const liveKey = (key, noteId) => `${key}|${noteId || ''}`;

/** The page's number for a note shimmers while Claude answers about it: tell the tab when that starts and ends. */
function tellPage(ev, on) {
  if (!ev.noteId || !tab?.id) return;
  chrome.tabs
    .sendMessage(tab.id, { kind: 'chat-live', key: ev.key, noteId: ev.noteId, turn: ev.turn, live: on, message: on ? undefined : ev.message })
    .catch(() => {});
}

async function connect() {
  source?.close();
  source = await stream(server);
  if (!source) return refresh();
  source.onmessage = (e) => {
    let ev;
    try {
      ev = JSON.parse(e.data);
    } catch {
      return;
    }
    if (ev.type === 'hello') {
      heard = true;
      claude = ev.claude;
      actions = ev.actions || [];
      jobs = ev.jobs || [];
      pill();
      render();
    } else if (ev.type === 'claude') {
      claude = ev.claude;
      pill();
      render();
    } else if (ev.type === 'actions') actions = ev.actions || [];
    else if (ev.type === 'jobs') {
      jobs = ev.jobs || [];
      render();
    } else if (ev.type === 'page') {
      if (tab?.id) chrome.tabs.sendMessage(tab.id, { kind: 'server-page', key: ev.key, page: ev.page, from: ev.from }).catch(() => {});
      if (page && ev.key === page.key && ev.page) {
        page = { key: ev.key, page: mergeForTray(page.page, ev.page) };
        render();
      }
    } else if (ev.type === 'chat-start') {
      live.set(liveKey(ev.key, ev.noteId), { turn: ev.turn, text: '', tool: '' });
      tellPage(ev, true);
      render();
    } else if (ev.type === 'chat' || ev.type === 'chat-tool') {
      const l = live.get(liveKey(ev.key, ev.noteId));
      if (!l) return;
      if (ev.type === 'chat') {
        l.text += ev.delta;
        l.tool = '';
      } else l.tool = ev.label;
      render();
    } else if (ev.type === 'chat-done') {
      live.delete(liveKey(ev.key, ev.noteId));
      tellPage(ev, false);
      render();
    } else if (ev.type === 'project' && ev.project && !ev.project.origins.some((o) => originOf(o) === origin)) refresh();
  };
  source.onerror = () => {
    setTimeout(async () => {
      if (source && source.readyState === EventSource.CLOSED) refresh();
      else if (server && !(await serverFor(origin))) refresh();
    }, 1500);
  };
  showView('ready');
  $('#stale-notice').hidden = !server?.stale;
  if (tab?.id) {
    await ensureOverlay();
    chrome.tabs.sendMessage(tab.id, { kind: 'connected' }).catch(() => {});
  }
  await loadPage();
}

/** On a site the user added, the overlay may not be in this tab yet (it was open before). */
async function ensureOverlay() {
  try {
    await chrome.tabs.sendMessage(tab.id, { kind: 'get-page' });
  } catch {
    await chrome.runtime.sendMessage({ kind: 'inject', tabId: tab.id }).catch(() => {});
  }
}

async function loadPage() {
  let local = null;
  try {
    local = await chrome.tabs.sendMessage(tab.id, { kind: 'get-page' });
  } catch {}
  const r = await api(server, 'GET', `/api/page?url=${encodeURIComponent(tab.url)}`);
  if (r.status === 401) return refresh();
  const fromServer = r.body?.page || null;
  const key = r.body?.key || local?.key;
  if (page?.key !== key) open = null;
  page = { key, page: local?.page ? mergeForTray(local.page, fromServer) : fromServer };
  const stored = await chrome.storage.local.get(['seen', 'onboarding']).catch(() => ({}));
  seen = stored.seen || {};
  onboarding = stored.onboarding || {};
  render();
  await openPendingThread();
}

/** The tab's notes (its drawing and words), with the server's threads, statuses and chat. */
function mergeForTray(mine, theirs) {
  if (!theirs) return mine;
  if (!mine) return theirs;
  const byId = new Map(theirs.notes.map((n) => [n.id, n]));
  const gone = new Set(theirs.deleted || []);
  const notes = mine.notes
    .filter((n) => !gone.has(n.id))
    .map((n) => {
      const s = byId.get(n.id);
      return s ? { ...n, thread: s.thread, status: s.status, job: s.job, archived: s.archived } : n;
    });
  for (const s of theirs.notes) if (!notes.some((n) => n.id === s.id)) notes.push(s);
  return { ...mine, notes, chat: theirs.chat || mine.chat, chatArchive: theirs.chatArchive || [], deleted: theirs.deleted || [] };
}

// ---------- threads ----------

const allNotes = () => (page?.page?.notes || []).slice().sort((a, b) => a.n - b.n);
const notes = () => allNotes().filter((n) => !n.archived);
const archivedNotes = () => allNotes().filter((n) => n.archived);
const noteById = (id) => (page?.page?.notes || []).find((n) => n.id === id) || null;
// An archived page conversation's thread id is "archive:<id>".
const isOldChat = (thread) => typeof thread === 'string' && thread.startsWith('archive:');
const oldChat = (thread) => (page?.page?.chatArchive || []).find((c) => `archive:${c.id}` === thread) || null;
const when = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const messagesOf = (thread) =>
  thread === PAGE ? page?.page?.chat?.messages || [] : isOldChat(thread) ? oldChat(thread)?.messages || [] : noteById(thread)?.thread || [];
const liveOf = (thread) => live.get(liveKey(page?.key, thread === PAGE ? null : thread));
const openForm = (thread) => messagesOf(thread).some((m) => m.form?.status === 'open');
const seenKey = (thread) => `${page?.key}|${thread}`;

function unread(thread) {
  const msgs = messagesOf(thread).filter((m) => m.from === 'claude');
  const last = msgs[msgs.length - 1];
  return !!last && seen[seenKey(thread)] !== last.id;
}

function markSeen(thread) {
  const msgs = messagesOf(thread);
  const last = msgs[msgs.length - 1];
  if (!last || seen[seenKey(thread)] === last.id) return;
  seen[seenKey(thread)] = last.id;
  chrome.storage.local.set({ seen }).catch(() => {});
}

/**
 * Open a conversation. From the page (a mark was clicked, or its note sent), the page already shows that
 * note and its box may be open with you typing in it: the panel neither points back at the mark nor takes
 * the keyboard.
 */
function openThread(thread, { fromPage = false } = {}) {
  open = thread;
  $('#confirm').hidden = true;
  if (!fromPage && thread !== PAGE && tab?.id) chrome.tabs.sendMessage(tab.id, { kind: 'focus', id: thread, quiet: true }).catch(() => {});
  render();
  const v = $('#thread-view');
  v.scrollTop = v.scrollHeight;
  if (!fromPage) setTimeout(() => $('#ask').focus(), 0);
}

// ---------- rendering ----------

/** One line's bold, code and links, as nodes (never HTML from the message). */
function inline(el, text) {
  for (const p of String(text).split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|https?:\/\/[^\s)]+)/g)) {
    if (!p) continue;
    if (p.startsWith('**') && p.endsWith('**') && p.length > 4) el.appendChild(Object.assign(document.createElement('b'), { textContent: p.slice(2, -2) }));
    else if (p.startsWith('`') && p.endsWith('`') && p.length > 2)
      el.appendChild(Object.assign(document.createElement('code'), { textContent: p.slice(1, -1) }));
    else if (/^https?:\/\//.test(p))
      el.appendChild(Object.assign(document.createElement('a'), { href: p, target: '_blank', rel: 'noreferrer', textContent: p }));
    else el.appendChild(document.createTextNode(p));
  }
}

/** A message's text as paragraphs and bullet lists: the little Markdown Claude writes. */
function richText(el, text) {
  const box = document.createElement('div');
  box.className = 'md';
  let list = null;
  for (const raw of String(text).split('\n')) {
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(raw) || /^\s*\d+[.)]\s+(.*)$/.exec(raw);
    if (bullet) {
      if (!list) box.appendChild((list = document.createElement('ul')));
      const li = document.createElement('li');
      inline(li, bullet[1]);
      list.appendChild(li);
    } else if (raw.trim()) {
      list = null;
      const p = document.createElement('p');
      inline(p, raw.replace(/^#+\s*/, ''));
      box.appendChild(p);
    } else list = null;
  }
  el.appendChild(box);
}

/** While an answer streams, its closing form block isn't for reading: the form appears when it's done. */
const withoutForm = (t) =>
  String(t)
    .replace(/\n?[ \t]*FORM:[\s\S]*$/i, '')
    .replace(/\n?[ \t]*FORM?$/i, '');

/** Plain text for a one-line preview. */
const plain = (t) =>
  withoutForm(t)
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function messageEl(m, thread) {
  const li = document.createElement('li');
  const err = m.from === 'claude' && /^Couldn't answer:/.test(m.text);
  li.className = `cb ${m.from}${err ? ' err' : ''}`;
  li.appendChild(Object.assign(document.createElement('span'), { className: 'cb-who', textContent: m.from === 'claude' ? 'Claude' : 'You' }));
  if (m.text.trim()) {
    const body = document.createElement('div');
    body.className = 'cb-body';
    richText(body, m.text);
    li.appendChild(body);
  }
  if (m.form) li.appendChild(formEl(m, thread));
  return li;
}

/**
 * Claude's proposal, as a question card: what it will do as rows to pick from, and "No, not quite",
 * which opens a box in its own row for what you meant. Nothing happens until you press Do it (or Send).
 */
function formEl(m, thread) {
  const f = $('#t-form').content.firstElementChild.cloneNode(true);
  const name = `choice-${m.id}`;
  const one = m.form.options.length === 1;
  f.querySelector('.qs-text').textContent = m.form.question;
  const opts = f.querySelector('.qs-opts');
  const row = (value, label, detail, extra) => {
    const l = document.createElement('label');
    l.className = 'qs-opt';
    const input = Object.assign(document.createElement('input'), { type: 'radio', name, value });
    const body = document.createElement('span');
    body.className = 'qs-opt-body';
    body.appendChild(Object.assign(document.createElement('span'), { className: 'qs-opt-label', textContent: label }));
    if (detail) body.appendChild(Object.assign(document.createElement('span'), { className: 'qs-opt-detail', textContent: detail }));
    if (extra) body.appendChild(extra);
    l.append(input, body);
    opts.appendChild(l);
    return l;
  };
  m.form.options.forEach((o, i) => row(String(i), one ? `Yes: ${o.text}` : o.text, actions.find((a) => a.id === o.action)?.title || o.action));
  const box = Object.assign(document.createElement('textarea'), { className: 'qs-own', rows: 2, placeholder: 'What do you want instead?' });
  const otherRow = row('other', 'No, not quite', '', box);
  otherRow.classList.add('other');
  const go = f.querySelector('button[type="submit"]');
  const status = f.querySelector('.qs-status');
  const kicker = f.querySelector('.qs-k');

  if (m.form.status !== 'open') {
    f.classList.add(m.form.status === 'accepted' ? 'settled' : m.form.status);
    f.querySelectorAll('input, textarea').forEach((i) => (i.disabled = true));
    if (m.form.status === 'accepted') f.querySelector(`input[value="${m.form.choice}"]`).checked = true;
    kicker.textContent = { accepted: 'Approved', declined: 'You said not quite', closed: 'Not answered' }[m.form.status] || '';
    return f;
  }
  f.addEventListener('change', () => {
    const v = f.querySelector(`input[name="${name}"]:checked`)?.value;
    if (v === 'other') box.focus();
    go.disabled = !v || (v === 'other' && !box.value.trim());
    go.textContent = v === 'other' ? 'Send' : 'Do it';
  });
  box.addEventListener('input', () => (go.disabled = !box.value.trim()));
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!go.disabled) f.requestSubmit();
    }
  });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = f.querySelector(`input[name="${name}"]:checked`)?.value;
    if (!v) return;
    go.disabled = true;
    status.textContent = 'Sending…';
    const choice = v === 'other' ? 'other' : Number(v);
    const r = await api(server, 'POST', `/api/forms/${m.id}`, {
      url: tab.url,
      noteId: thread === PAGE ? null : thread,
      choice,
      text: v === 'other' ? box.value.trim() : undefined,
    });
    if (r.status !== 200) {
      status.textContent = r.body?.error || 'Couldn’t send that';
      go.disabled = false;
    }
  });
  return f;
}

/** Claude's bubble while it answers: the shimmer on its border, the words as they come, what it's doing. */
function liveEl(l) {
  const li = document.createElement('li');
  li.className = 'cb claude cb-live';
  li.setAttribute('role', 'status');
  li.appendChild(Object.assign(document.createElement('span'), { className: 'cb-who', textContent: 'Claude' }));
  const body = document.createElement('div');
  body.className = 'cb-body ai-shimmer';
  const words = withoutForm(l.text);
  if (words.trim()) {
    const stream = document.createElement('div');
    stream.className = 'cb-stream';
    richText(stream, words);
    body.appendChild(stream);
  }
  if (l.tool || !words.trim()) {
    const act = document.createElement('p');
    act.className = 'cb-activity';
    act.append(Object.assign(document.createElement('span'), { className: 'th-pulse' }), document.createTextNode(l.tool || 'Thinking'));
    body.appendChild(act);
  }
  li.appendChild(body);
  return li;
}

function render() {
  if (!page) return;
  if (open && open !== PAGE && !(isOldChat(open) ? oldChat(open) : noteById(open))) open = null;
  closeThreadMenu();
  listenNotice();
  $('#inbox').hidden = !!open;
  $('#thread-view').hidden = !open;
  if (!open) $('#composer').hidden = false;
  if (open) renderThread();
  else renderInbox();
  composerState();
}

/** Connected to the server, but no Claude session listens: say the one thing that brings it back. */
function listenNotice() {
  $('#listen-notice').hidden = !(server && heard && claude && claude.connected === false);
}

/** A row's state, in order of what needs you most: waiting on your OK, Claude writing, the note's status. */
function rowStatus(thread, n) {
  if (openForm(thread)) return ['Needs your OK', 'ask'];
  if (liveOf(thread)) return ['Answering', 'sent'];
  if (n) return [STATUS[n.status] || '', n.status];
  return ['', ''];
}

/** Is Claude working on this conversation right now: answering in it, or doing the note's work? */
function working(thread, n) {
  if (liveOf(thread)) return true;
  return !!n && jobs.some((j) => j.noteIds?.includes(n.id) && j.status === 'running');
}

function renderInbox() {
  getStarted();
  const list = notes();
  const rows = [];
  const tpl = $('#t-row');
  const row = (thread, n) => {
    const li = tpl.content.firstElementChild.cloneNode(true);
    const old = isOldChat(thread) ? oldChat(thread) : null;
    const msgs = messagesOf(thread);
    const last = msgs[msgs.length - 1];
    const l = liveOf(thread);
    const badge = li.querySelector('.n');
    const title = li.querySelector('.row-title');
    if (n) {
      li.dataset.status = n.status || 'open';
      badge.textContent = n.n;
      title.textContent = n.text || (n.shape === 'page' ? 'A note on the page' : 'A mark with no words');
      title.classList.toggle('none', !n.text);
      const pick = li.querySelector('.pick');
      pick.checked = selected.has(n.id);
      pick.addEventListener('change', () => {
        pick.checked ? selected.add(n.id) : selected.delete(n.id);
        renderInbox();
      });
    } else {
      li.classList.add('page');
      li.querySelector('.pick').remove();
      badge.replaceChildren(Object.assign(document.createElement('span'), { className: 'icon i-sparkle' }));
      badge.classList.add('page');
      title.textContent = old ? `Page chat · ${when(old.archivedAt)}` : 'Page chat';
    }
    const lastEl = li.querySelector('.row-last');
    if (l) {
      lastEl.textContent = plain(l.text) || l.tool || 'Thinking';
      lastEl.classList.add('live');
    } else if (last) lastEl.textContent = `${last.from === 'claude' ? 'Claude' : 'You'}: ${plain(last.text)}`;
    else lastEl.textContent = n ? 'Not sent yet' : 'Ask anything about this page';
    const [label, cls] = rowStatus(thread, n);
    const st = li.querySelector('.status');
    st.textContent = label;
    if (cls) st.classList.add(cls);
    li.classList.toggle('attention', cls === 'ask');
    li.classList.toggle('ai-shimmer', working(thread, n));
    li.querySelector('.unread').hidden = !unread(thread);
    li.querySelector('.row-main').addEventListener('click', () => openThread(thread));
    return li;
  };
  rows.push(row(PAGE, null));
  for (const n of list) rows.push(row(n.id, n));
  $('#rows').replaceChildren(...rows);
  // Archived: notes, then earlier page conversations, folded away.
  const old = [...archivedNotes().map((n) => row(n.id, n)), ...[...(page.page?.chatArchive || [])].reverse().map((c) => row(`archive:${c.id}`, null))];
  $('#archived').hidden = !old.length;
  $('#arch-n').textContent = old.length ? String(old.length) : '';
  $('#arch-rows').replaceChildren(...old);
  for (const li of old) li.querySelector('.pick')?.remove();
  $('#empty').hidden = list.length > 0;
  for (const id of [...selected]) if (!list.some((n) => n.id === id && n.status !== 'sent')) selected.delete(id);
  const b = $('#send-selected');
  b.hidden = selected.size === 0;
  b.textContent = `Send ${selected.size} to Claude`;
}

function renderThread() {
  const thread = open;
  const n = thread === PAGE ? null : noteById(thread);
  const badge = $('#thread-n');
  badge.className = 'n';
  if (n) {
    badge.textContent = n.n;
    badge.dataset.status = n.status || 'open';
  } else {
    badge.replaceChildren(Object.assign(document.createElement('span'), { className: 'icon i-sparkle' }));
    badge.classList.add('page');
    delete badge.dataset.status;
  }
  const old = isOldChat(thread) ? oldChat(thread) : null;
  $('#thread-title').textContent = n ? n.text || 'A mark with no words' : old ? `Page chat · archived ${when(old.archivedAt)}` : 'Page chat';
  const archived = !!old || !!n?.archived;
  $('#archived-note').hidden = !archived;
  $('#archived-note').textContent = old
    ? 'An earlier conversation about this page, archived. You can read it or delete it.'
    : n?.archived
      ? 'Archived: its mark is off the page. Unarchive it from ⋯ to carry on.'
      : '';
  $('#composer').hidden = archived;
  const [label, cls] = rowStatus(thread, n);
  const st = $('#thread-status');
  st.className = `badge ${cls}`;
  st.textContent = label;

  const card = $('#note-card');
  card.hidden = !n;
  if (n) {
    $('#note-text').textContent = n.text || 'No words: Claude will look at what the mark points at.';
    const t = n.target;
    const shape =
      { pin: 'A pin', box: 'A box', ellipse: 'A circle', arrow: 'An arrow', pen: 'A drawing', sticky: 'A sticky note', page: 'On the whole page' }[n.shape] ||
      n.shape;
    $('#note-target').textContent = n.shape === 'page' ? shape : t?.selector ? `${shape} on ${t.text ? `“${t.text}”` : t.selector}` : shape;
    $('#show-on-page').hidden = n.shape === 'page';
    $('#send-note').hidden = (n.thread || []).length > 0 || n.status === 'sent' || !!n.archived;
  }

  const v = $('#thread-view');
  const atBottom = v.scrollHeight - v.scrollTop - v.clientHeight < 60;
  const l = liveOf(thread);
  // The Done card sits in the conversation where its job finished (lib/done.js), not pinned to the end.
  const done = n && globalThis.AnnotateDone.card(jobs, n.id);
  $('#msgs').replaceChildren(...globalThis.AnnotateDone.weave(messagesOf(thread), done, (m) => messageEl(m, thread), doneCardEl), ...(l ? [liveEl(l)] : []));
  renderJobActions($('#job-actions'), n, !!done);
  if (atBottom || l) v.scrollTop = v.scrollHeight;
  markSeen(thread);
}

/**
 * What's happening with a note's latest job: a line while it waits or runs; once it's done, the Done card
 * (what it did, and Refresh page, the follow-ups the server allows, Undo). The rules are in lib/done.js.
 */
function renderJobActions(box, n, carded = false) {
  box.replaceChildren();
  if (!n) return;
  const mine = jobs.filter((j) => j.noteIds?.includes(n.id));
  const last = mine[mine.length - 1];
  if (!last || carded) return;
  if (last.parent) return;
  const line = (text, busy) => {
    const el = Object.assign(document.createElement('span'), { className: 'job-line' });
    if (busy) el.appendChild(Object.assign(document.createElement('span'), { className: 'th-pulse' }));
    el.appendChild(document.createTextNode(text));
    box.appendChild(el);
  };
  if (last.status === 'queued' || last.status === 'offered')
    line(`${last.actionTitle}: ${claude.connected ? 'waiting for Claude…' : 'waiting until Claude reconnects'}`);
  else if (last.status === 'running') line(`${last.actionTitle}: Claude is on it`, true);
}

// The Done card's own state, kept across renders: Merge it's confirm strip, a press on its way, an error.
let doneUi = { id: null, confirm: false, busy: false, error: '' };

/** The Done card, a form card with a green line: ✓ what was done, the summary, its buttons. */
function doneCardEl(c) {
  if (doneUi.id !== c.job.id) doneUi = { id: c.job.id, confirm: false, busy: false, error: '' };
  if (c.working) doneUi.busy = false;
  const el = document.createElement('section');
  el.className = `done-card${c.working ? ' ai-shimmer working' : ''}${c.undone ? ' undone' : ''}${c.answered ? ' answered' : ''}`;
  el.setAttribute('aria-label', c.title);
  const head = document.createElement('div');
  head.className = 'dc-head';
  head.append(
    Object.assign(document.createElement('span'), { className: 'icon i-check dc-tick', ariaHidden: 'true' }),
    Object.assign(document.createElement('span'), { className: 'dc-title', textContent: c.title }),
  );
  if (c.files?.length)
    head.appendChild(
      Object.assign(document.createElement('span'), {
        className: 'dc-files',
        textContent: c.files.length === 1 ? '1 file' : `${c.files.length} files`,
        title: c.files.join('\n'),
      }),
    );
  el.appendChild(head);
  if (c.link) {
    const a = Object.assign(document.createElement('a'), {
      className: 'dc-link',
      href: c.link,
      target: '_blank',
      rel: 'noopener noreferrer',
      textContent: c.linkText || c.link,
    });
    el.appendChild(a);
  }
  if (c.summary) el.appendChild(Object.assign(document.createElement('p'), { className: 'dc-sum', textContent: c.summary, title: c.summary }));
  if (c.working) {
    const w = document.createElement('p');
    w.className = 'dc-working';
    w.setAttribute('role', 'status');
    w.append(
      Object.assign(document.createElement('span'), { className: 'th-pulse' }),
      document.createTextNode(c.queued && !claude.connected ? `${c.working} (waiting until Claude reconnects)` : c.working),
    );
    el.appendChild(w);
    return el;
  }
  const err = doneUi.error || c.error;
  if (err) el.appendChild(Object.assign(document.createElement('p'), { className: 'dc-err', textContent: err, role: 'alert' }));
  const asking = doneUi.confirm && c.buttons.find((b) => b.confirm);
  if (asking) {
    const strip = document.createElement('div');
    strip.className = 'dc-confirm';
    strip.setAttribute('role', 'alertdialog');
    strip.appendChild(Object.assign(document.createElement('p'), { textContent: asking.confirm.text }));
    const row = document.createElement('div');
    row.className = 'confirm-row';
    const no = Object.assign(document.createElement('button'), { className: 'btn outline dc-no', textContent: 'Cancel' });
    const yes = Object.assign(document.createElement('button'), { className: 'btn dc-yes', textContent: asking.confirm.yes });
    no.addEventListener('click', () => {
      doneUi.confirm = false;
      render();
    });
    yes.addEventListener('click', () => {
      doneUi.confirm = false;
      press(c, asking);
    });
    row.append(no, yes);
    strip.appendChild(row);
    el.appendChild(strip);
    if (doneUi.focus) {
      doneUi.focus = false;
      setTimeout(() => no.focus(), 0);
    }
    return el;
  }
  if (!c.undone && !err) finished(c.job.id);
  if (c.buttons.length) el.appendChild(doneActions(c));
  if (!c.undone && rateDue()) el.appendChild(rateEl());
  return el;
}

// After a few finished fixes, one quiet line under the Done card asks for a rating, until it's used or
// dismissed. Store installs only: an unpacked build has no listing to rate.
const RATE_AFTER = 3;
const rating = { url: '', finished: [], dismissed: false };
chrome.management
  .getSelf()
  .then(async (self) => {
    if (self.installType !== 'normal') return;
    const { rating: saved } = await chrome.storage.local.get('rating').catch(() => ({}));
    Object.assign(rating, saved || {}, { url: `https://chromewebstore.google.com/detail/${chrome.runtime.id}/reviews` });
    render();
  })
  .catch(() => {});
const saveRating = () => chrome.storage.local.set({ rating: { finished: rating.finished, dismissed: rating.dismissed } }).catch(() => {});
/** A job that finished well, counted once. */
function finished(id) {
  if (!rating.url || rating.finished.includes(id)) return;
  rating.finished = [...rating.finished, id].slice(-20);
  saveRating();
}
const rateDue = () => !!rating.url && !rating.dismissed && rating.finished.length >= RATE_AFTER;
function rateEl() {
  const p = Object.assign(document.createElement('p'), { className: 'dc-rate' });
  const a = Object.assign(document.createElement('a'), {
    href: rating.url,
    target: '_blank',
    rel: 'noopener noreferrer',
    textContent: 'Rate it on the Chrome Web Store',
  });
  const no = Object.assign(document.createElement('button'), { className: 'link', textContent: 'Not now' });
  const done = () => {
    rating.dismissed = true;
    saveRating();
    render();
  };
  a.addEventListener('click', done);
  no.addEventListener('click', done);
  p.append(document.createTextNode('Finding this useful? '), a, no);
  return p;
}

/** A Done card's row of buttons. */
function doneActions(c) {
  const row = document.createElement('div');
  row.className = 'dc-actions';
  for (const b of c.buttons) {
    const btn = Object.assign(document.createElement('button'), { className: `btn ${b.style === 'primary' ? '' : b.style}`.trim(), textContent: b.label });
    btn.dataset.do = b.id;
    btn.disabled = doneUi.busy;
    btn.addEventListener('click', () => {
      if (b.confirm) {
        doneUi.confirm = true;
        doneUi.focus = true;
        doneUi.error = '';
        return render();
      }
      press(c, b);
    });
    row.appendChild(btn);
  }
  return row;
}

/** A Done card's button pressed. */
async function press(c, b) {
  if (b.id === 'refresh') return tab?.id && chrome.tabs.reload(tab.id);
  if (b.id === 'open-preview') return chrome.tabs.create({ url: b.url });
  doneUi.busy = true;
  doneUi.error = '';
  render();
  const r =
    b.id === 'undo'
      ? await api(server, 'POST', `/api/jobs/${c.job.id}/undo`)
      : await api(server, 'POST', `/api/jobs/${c.job.id}/followup`, { action: b.followup });
  if (doneUi.id !== c.job.id) return;
  doneUi.busy = false;
  if (r.status !== 200) doneUi.error = r.body?.error || 'Couldn’t do that';
  else if (b.id === 'undo' && r.body?.skipped?.length) doneUi.error = `Not put back: ${r.body.skipped.map((s) => `${s.path} (${s.why})`).join(', ')}`;
  render();
}

function composerState() {
  const thread = open || PAGE;
  const running = page && liveOf(thread);
  const go = $('#ask-go');
  go.classList.toggle('stop', !!running);
  go.querySelector('.icon').className = `icon ${running ? 'i-stop' : 'i-arrow'}`;
  go.setAttribute('aria-label', running ? 'Stop' : 'Send');
  $('#ask').placeholder = !open ? 'Ask about this page…' : open === PAGE ? 'Ask, or say what to do…' : 'Reply: ask, or say what to do…';
  $('#composer-hint').textContent = running ? 'Claude is answering · the square stops it' : 'Goes to Claude · Enter sends, Shift+Enter for a line';
}

// ---------- first run: Get started, and Copy ----------

const STEPS = ['note', 'sent', 'approved'];

/**
 * Get started: drop a note, send it, approve a change. Each step ticks itself from what this page shows
 * and stays ticked (kept in chrome.storage.local, so another page carries on where this one left off).
 * When all three are done, or on ✕, the card goes for good.
 */
function getStarted() {
  const card = $('#get-started');
  if (!onboarding || onboarding.dismissed || !page) return (card.hidden = true);
  const all = page.page?.notes || [];
  const msgs = [
    ...(page.page?.chat?.messages || []),
    ...(page.page?.chatArchive || []).flatMap((c) => c.messages || []),
    ...all.flatMap((n) => n.thread || []),
  ];
  const now = {
    note: all.length > 0,
    sent: all.some((n) => n.status === 'sent' || n.status === 'done' || (n.thread || []).length > 0),
    approved: msgs.some((m) => m.form?.status === 'accepted'),
  };
  let changed = false;
  for (const k of STEPS)
    if (now[k] && !onboarding[k]) {
      onboarding[k] = true;
      changed = true;
    }
  const done = STEPS.filter((k) => onboarding[k]).length;
  if (done === STEPS.length) onboarding.dismissed = true;
  if (changed || onboarding.dismissed) chrome.storage.local.set({ onboarding }).catch(() => {});
  card.hidden = !!onboarding.dismissed;
  $('#gs-n').textContent = `${done} of ${STEPS.length}`;
  const next = STEPS.find((k) => !onboarding[k]);
  for (const li of card.querySelectorAll('.gs-step')) {
    li.classList.toggle('done', !!onboarding[li.dataset.step]);
    li.classList.toggle('now', li.dataset.step === next);
  }
}

$('#gs-close').addEventListener('click', () => {
  onboarding = { ...(onboarding || {}), dismissed: true };
  chrome.storage.local.set({ onboarding }).catch(() => {});
  $('#get-started').hidden = true;
});

// Copy: what to say or paste in Claude Code.
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  try {
    await navigator.clipboard.writeText(b.dataset.copy);
    b.textContent = 'Copied';
    b.classList.add('done');
  } catch {
    b.textContent = 'Select it to copy';
  }
  setTimeout(() => {
    b.textContent = 'Copy';
    b.classList.remove('done');
  }, 1600);
});

// ---------- managing a thread: archive, unarchive, delete ----------

function closeThreadMenu() {
  $('#thread-menu').hidden = true;
  $('#thread-more').setAttribute('aria-expanded', 'false');
}

function openThreadMenu() {
  const thread = open;
  const n = thread && thread !== PAGE && !isOldChat(thread) ? noteById(thread) : null;
  const busy = !!liveOf(thread) || n?.status === 'sent';
  const items = [];
  const item = (label, icon, fn, cls = '') => {
    const b = document.createElement('button');
    b.className = `mi ${cls}`;
    b.setAttribute('role', 'menuitem');
    b.disabled = busy;
    if (busy) b.title = n?.status === 'sent' ? 'Claude is working on this note: wait until it finishes' : 'Claude is still answering';
    b.append(
      Object.assign(document.createElement('span'), { className: `icon ${icon}` }),
      Object.assign(document.createElement('span'), { textContent: label }),
    );
    b.addEventListener('click', () => {
      closeThreadMenu();
      fn();
    });
    items.push(b);
  };
  if (thread === PAGE) {
    if (messagesOf(PAGE).length) item('Archive conversation', 'i-inbox', () => manage('/api/chat/archive', { url: tab.url }));
    item(
      'Delete conversation…',
      'i-trash',
      () => confirmDelete('Delete this conversation about the page? It can’t be undone.', () => manage('/api/chat/delete', { url: tab.url })),
      'danger',
    );
  } else if (isOldChat(thread)) {
    const id = thread.slice('archive:'.length);
    item(
      'Delete conversation…',
      'i-trash',
      () => confirmDelete('Delete this archived conversation? It can’t be undone.', () => manage('/api/chat/delete', { url: tab.url, archiveId: id })),
      'danger',
    );
  } else if (n) {
    if (n.archived) item('Unarchive', 'i-inbox', () => manage(`/api/notes/${n.id}/unarchive`, {}, false));
    else item('Archive', 'i-inbox', () => manage(`/api/notes/${n.id}/archive`, {}));
    item(
      'Delete…',
      'i-trash',
      () => confirmDelete('Delete this note, its mark and its conversation? It can’t be undone.', () => manage(`/api/notes/${n.id}/delete`, {})),
      'danger',
    );
  }
  $('#thread-menu').replaceChildren(...items);
  $('#thread-menu').hidden = false;
  $('#thread-more').setAttribute('aria-expanded', 'true');
}

/** Archive, unarchive or delete; then back to the list (unarchiving stays in the thread). */
async function manage(path, body, leave = true) {
  const r = await api(server, 'POST', path, body);
  // A bare "not found" is an older server that doesn't know this yet.
  if (r.status === 404 && r.body?.error === 'not found') return flash('Restart the server: it’s running older code');
  if (r.status !== 200) return flash(r.body?.error || 'Couldn’t do that');
  if (leave) {
    open = null;
    $('#confirm').hidden = true;
  }
  await loadPage();
}

async function confirmDelete(text, go) {
  // Settings › "Ask before deleting" off: straight away.
  if ((await loadSettings()).askBeforeDelete === false) return go();
  $('#confirm-text').textContent = text;
  $('#confirm').hidden = false;
  $('#confirm-yes').onclick = async () => {
    $('#confirm-yes').disabled = true;
    await go();
    $('#confirm-yes').disabled = false;
    $('#confirm').hidden = true;
  };
  $('#confirm-no').focus();
}

$('#thread-more').addEventListener('click', () => ($('#thread-menu').hidden ? openThreadMenu() : closeThreadMenu()));
$('#confirm-no').addEventListener('click', () => ($('#confirm').hidden = true));
document.addEventListener('click', (e) => {
  if (!$('#thread-menu').hidden && !e.target.closest('#thread-menu, #thread-more')) closeThreadMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  closeThreadMenu();
  $('#confirm').hidden = true;
  if (doneUi.confirm) {
    doneUi.confirm = false;
    render();
  }
});
$('#arch-toggle').addEventListener('click', () => {
  const show = $('#arch-rows').hidden;
  $('#arch-rows').hidden = !show;
  $('#arch-toggle').setAttribute('aria-expanded', String(show));
});

// ---------- asking ----------

let shotsDeclined = false;

/**
 * A screenshot of the tab, saved on the server. Chrome allows it with activeTab (after a click on the
 * toolbar button or Alt+A, until the page reloads) or the optional <all_urls> permission; without
 * either, the panel offers to allow it and Claude works without one.
 */
async function capture() {
  try {
    const r = await chrome.runtime.sendMessage({ kind: 'capture', windowId: tab.windowId });
    if (!r?.data) {
      if (/permission/i.test(r?.error || '') && !shotsDeclined) $('#shot-notice').hidden = false;
      return null;
    }
    const s = await api(server, 'POST', '/api/shots', { data: r.data });
    return s.status === 200 ? s.body.id : null;
  } catch {
    return null;
  }
}

async function outline() {
  try {
    return (await chrome.tabs.sendMessage(tab.id, { kind: 'outline' }))?.outline || '';
  } catch {
    return '';
  }
}

/** Say something in a thread. The first message of a conversation carries a screenshot and an outline. */
async function ask(text, thread, noteIds = []) {
  const noteId = thread === PAGE ? null : thread;
  const fresh = !messagesOf(thread).length;
  const [shot, out] = fresh ? await Promise.all([capture(), outline()]) : [null, ''];
  const r = await api(server, 'POST', '/api/chat', { url: tab.url, text, noteId, noteIds, shot, outline: out });
  if (r.status !== 200) flash(r.body?.error || 'Claude couldn’t take that');
}

$('#composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!page) return;
  const thread = open || PAGE;
  const running = liveOf(thread);
  if (running) return api(server, 'POST', '/api/chat/stop', { turn: running.turn });
  const box = $('#ask');
  const text = box.value.trim();
  if (!text) return;
  box.value = '';
  box.style.height = '';
  if (!open) openThread(PAGE);
  await ask(text, thread);
});
$('#ask').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('#composer').requestSubmit();
  }
  if (e.key === 'Escape' && open && !e.target.value) {
    open = null;
    render();
  }
});
$('#ask').addEventListener('input', (e) => {
  e.target.style.height = '';
  e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
});

// Send a note as it is: its words are the message.
$('#send-note').addEventListener('click', async () => {
  const n = noteById(open);
  if (!n) return;
  await ask(n.text || 'What do you make of this?', n.id);
});

// Several ticked notes go to the page chat together.
$('#send-selected').addEventListener('click', async () => {
  const picked = notes().filter((n) => selected.has(n.id));
  if (!picked.length) return;
  selected.clear();
  openThread(PAGE);
  const words = picked.length === 1 ? `Note ${picked[0].n}` : `Notes ${picked.map((n) => n.n).join(', ')}`;
  await ask(
    `${words}: what do you make of ${picked.length === 1 ? 'it' : 'them'}?`,
    PAGE,
    picked.map((n) => n.id),
  );
});

$('#back').addEventListener('click', () => {
  open = null;
  $('#confirm').hidden = true;
  render();
});
$('#show-on-page').addEventListener('click', () => open && tab?.id && chrome.tabs.sendMessage(tab.id, { kind: 'focus', id: open }).catch(() => {}));

// ---------- events ----------

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.tab?.id !== tab?.id) return;
  if (msg?.kind === 'page-changed' && msg.page) {
    if (page && page.key !== msg.key) open = null;
    page = { key: msg.key, page: page && page.key === msg.key ? mergeForTray(msg.page, page.page) : msg.page };
    render();
  } else if (msg?.kind === 'tools-visible') {
    toolsButton();
  } else if (msg?.kind === 'open-thread' && msg.id && page) {
    // A mark clicked on the page opens its conversation here.
    if (noteById(msg.id)) openThread(msg.id, { fromPage: true });
  } else if (msg?.kind === 'send-note' && msg.id && server && page) {
    // Enter in a note's box on the page: open its conversation and send it (unless it has one already).
    sendNoteFromPage(msg.id).then(() => reply(true));
    return true;
  }
});

async function sendNoteFromPage(id) {
  if (!noteById(id)) await loadPage();
  const n = noteById(id);
  if (!n) return;
  openThread(id, { fromPage: true });
  if (!(n.thread || []).length && n.status !== 'sent' && n.text?.trim()) await ask(n.text.trim(), id);
}

/** The background asked Claude about a note while the panel was closed: open that conversation now. */
async function openPendingThread() {
  const { openThread: pending } = await chrome.storage.session.get('openThread').catch(() => ({}));
  if (!pending || pending.tabId !== tab?.id) return;
  await chrome.storage.session.remove('openThread');
  if (noteById(pending.id)) openThread(pending.id, { fromPage: true });
}

chrome.tabs.onActivated.addListener(() => refresh());
chrome.tabs.onUpdated.addListener((id, info) => {
  if (id !== tab?.id) return;
  if (info.url && originOf(info.url) !== origin) refresh();
  else if (info.url || info.status === 'complete') {
    chrome.tabs.get(id).then((t) => {
      tab = t;
      if (server) loadPage();
    });
  }
});
chrome.windows?.onFocusChanged.addListener(() => refresh());

$('#retry').addEventListener('click', refresh);

$('#shot-allow').addEventListener('click', async () => {
  const ok = await chrome.permissions.request({ origins: ['<all_urls>'] });
  $('#shot-notice').hidden = true;
  if (!ok) shotsDeclined = true;
});
$('#shot-later').addEventListener('click', () => {
  shotsDeclined = true;
  $('#shot-notice').hidden = true;
});

// ---------- ⋯: the annotation tools on the page, and settings ----------

/** Are the annotation tools showing on this tab? null when the page has none (not a site we annotate). */
async function toolsShowing() {
  try {
    return !!(await chrome.tabs.sendMessage(tab.id, { kind: 'get-page' }))?.visible;
  } catch {
    return null;
  }
}

/**
 * The pencil: lit while the tools show on this tab. It works on any website: where the page has no
 * tools that answer (opened before the extension, or cut off when it was reloaded), it puts them on.
 */
async function toolsButton() {
  const site = !!originOf(tab?.url || '') && !isOwnServer(originOf(tab?.url || ''));
  const showing = tab?.id && site ? await toolsShowing() : null;
  const b = $('#tools-btn');
  b.disabled = !site;
  b.setAttribute('aria-pressed', String(!!showing));
  b.title = !site ? 'No annotation tools on this page' : showing ? 'Hide annotation tools (Alt+A)' : 'Show annotation tools (Alt+A)';
}

$('#tools-btn').addEventListener('click', async () => {
  if (!tab?.id) return;
  const answered = await chrome.tabs.sendMessage(tab.id, { kind: 'toggle' }).then(
    () => true,
    () => false,
  );
  if (!answered) {
    // No tools that answer on this page: put fresh ones on (they take the place of any cut-off copy).
    await chrome.runtime.sendMessage({ kind: 'inject', tabId: tab.id }).catch(() => {});
    await new Promise((r) => setTimeout(r, 150));
    await chrome.tabs.sendMessage(tab.id, { kind: 'show' }).catch(() => {});
    if (server) chrome.tabs.sendMessage(tab.id, { kind: 'connected' }).catch(() => {});
  }
  toolsButton();
});

$('#settings-btn').addEventListener('click', () => openSettings());

// ---------- settings ----------

const loadSettings = async () => ({ toolsOnLoad: false, askBeforeDelete: true, ...((await chrome.storage.local.get('settings')).settings || {}) });
const saveSettings = async (patch) => chrome.storage.local.set({ settings: { ...(await loadSettings()), ...patch } });

async function openSettings() {
  showView('settings');
  const settings = await loadSettings();
  $('#set-tools-on-load').checked = settings.toolsOnLoad === true;
  $('#set-ask-delete').checked = settings.askBeforeDelete !== false;

  const cmd = (await chrome.commands.getAll().catch(() => [])).find((c) => c.name === 'toggle-overlay');
  $('#set-shortcut').textContent = cmd?.shortcut ? `${cmd.shortcut} shows or hides them.` : 'No shortcut set.';

  const always = await chrome.permissions.contains({ origins: ['<all_urls>'] });
  $('#set-shots-h').textContent = always ? 'Allowed on every page' : 'After a click, until the page reloads';
  $('#set-shots-p').textContent = always
    ? 'Claude gets a screenshot with your first question and with notes you send.'
    : 'Chrome allows one after you click the Annotate for Coding Agents button or press Alt+A. Allowing them always asks Chrome for access to every site.';
  $('#set-shots-go').textContent = always ? 'Turn off' : 'Allow always';
  $('#set-shots-go').onclick = async () => {
    if (always) await chrome.permissions.remove({ origins: ['<all_urls>'] });
    else await chrome.permissions.request({ origins: ['<all_urls>'] });
    openSettings();
  };

  // Claude servers this browser is connected to, running or not.
  const running = await allServers();
  const dirs = await connectedDirs();
  $('#set-servers-none').hidden = dirs.length > 0;
  $('#set-servers').replaceChildren(
    ...dirs.map((dir) => {
      const s = running.find((x) => x.dir === dir);
      const li = document.createElement('li');
      const text = document.createElement('span');
      text.className = 'set-text';
      text.append(
        Object.assign(document.createElement('b'), { textContent: s?.name || dir.split('/').pop() }),
        Object.assign(document.createElement('span'), {
          textContent: s ? `${s.listening ? 'Claude listening' : 'Claude not listening'} · ${s.origins.join(', ') || 'no sites'}` : 'Not running now',
        }),
      );
      const b = Object.assign(document.createElement('button'), { className: 'btn outline', textContent: 'Disconnect' });
      b.addEventListener('click', async () => {
        await forget(dir);
        if (server?.dir === dir) disconnect();
        openSettings();
      });
      li.append(text, b);
      return li;
    }),
  );

  // Sites beyond this machine that Chrome lets the tools run on.
  const { origins = [] } = await chrome.permissions.getAll();
  const sites = origins.filter((o) => o !== '<all_urls>' && !/^https?:\/\/(localhost|127\.0\.0\.1)\//.test(o));
  $('#set-sites-none').hidden = sites.length > 0;
  $('#set-sites').replaceChildren(
    ...sites.map((o) => {
      const li = document.createElement('li');
      const text = document.createElement('span');
      text.className = 'set-text';
      text.appendChild(Object.assign(document.createElement('b'), { textContent: o.replace(/\/\*$/, '') }));
      const b = Object.assign(document.createElement('button'), { className: 'btn outline', textContent: 'Remove' });
      b.addEventListener('click', async () => {
        await chrome.permissions.remove({ origins: [o] });
        openSettings();
      });
      li.append(text, b);
      return li;
    }),
  );

  const m = chrome.runtime.getManifest();
  $('#set-about').textContent = `Annotate for Coding Agents ${m.version} · protocol ${PROTOCOLS.join(', ')}`;
}

$('#set-tools-on-load').addEventListener('change', (e) => saveSettings({ toolsOnLoad: e.target.checked }));
$('#set-ask-delete').addEventListener('change', (e) => saveSettings({ askBeforeDelete: e.target.checked }));
$('#set-shortcut-go').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
$('#settings-back').addEventListener('click', () => refresh());

refresh();
