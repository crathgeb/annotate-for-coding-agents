// The welcome tab, opened once on install (background.js): four steps that tick themselves as they happen
// (pinned, plugin, a localhost site open, Claude set up in the repo), then one button that takes the
// person to their site with the side panel open, ready to Connect.

import { allServers, isOwnServer, originOf } from '../lib/servers.js';

const POLL_MS = 1500;
const $ = (id) => document.getElementById(id);

const state = {
  pinned: false,
  localTabs: [], // open localhost tabs: { id, windowId, origin }
  servers: [], // from allServers()
};

/** What the Go button goes to: { tabId, windowId, origin } for an open tab, or { url, origin } for a new one. */
let target = null;

$('version').textContent = chrome.runtime.getManifest().version;

// ---------- watching ----------

async function checkPinned() {
  try {
    state.pinned = !!(await chrome.action.getUserSettings()).isOnToolbar;
  } catch {
    state.pinned = false;
  }
}

async function checkTabs() {
  const tabs = await chrome.tabs.query({}).catch(() => []);
  state.localTabs = tabs
    .map((t) => ({ id: t.id, windowId: t.windowId, active: t.active, origin: originOf(t.url || t.pendingUrl || '') }))
    .filter((t) => t.id && t.origin && new URL(t.origin).hostname === 'localhost' && !isOwnServer(t.origin));
}

async function checkServers() {
  state.servers = await allServers().catch(() => []);
}

let busy = false;
async function refresh(parts = ['pinned', 'tabs', 'servers']) {
  const full = parts.length === 3;
  if (full && busy) return; // the last full check (20 port probes) is still out
  if (full) busy = true;
  try {
    await Promise.all([parts.includes('pinned') && checkPinned(), parts.includes('tabs') && checkTabs(), parts.includes('servers') && checkServers()]);
    render();
  } finally {
    if (full) busy = false;
  }
}

setInterval(() => {
  if (!document.hidden) refresh();
}, POLL_MS);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.url || info.status) refresh(['tabs']);
});
chrome.tabs.onRemoved.addListener(() => refresh(['tabs']));
chrome.tabs.onCreated.addListener(() => refresh(['tabs']));
chrome.action.onUserSettingsChanged?.addListener?.(() => refresh(['pinned']));

// ---------- showing ----------

const host = (origin) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

/** The folder with the home folder as ~, when it's recognisably under one (/Users/x, /home/x, C:\Users\x). */
const tidy = (dir = '') => dir.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[/\\]|$)/, '~');

function setStatus(n, kind, text) {
  const st = $(`st-${n}`);
  st.className = `st ${kind}`;
  st.replaceChildren();
  if (kind === 'live') {
    const dot = document.createElement('span');
    dot.className = 'vp-pulse';
    st.append(dot);
  }
  st.append(text);
}

function setStep(n, cls, num) {
  const el = $(`step-${n}`);
  el.className = `wl-step ${cls}`;
  el.dataset.state = cls;
  el.querySelector('.wl-n').textContent = cls === 'done' ? '✓' : String(num);
}

function computeTarget() {
  const listed = new Set(state.servers.flatMap((s) => (s.origins || []).map(originOf).filter(Boolean)));
  const pick = (tabs) => tabs.find((t) => t.active) || tabs[0];
  const tab = pick(state.localTabs.filter((t) => listed.has(t.origin))) || pick(state.localTabs);
  if (tab) return { tabId: tab.id, windowId: tab.windowId, origin: tab.origin };
  const first = state.servers.find((s) => s.origins?.length)?.origins[0];
  return first ? { url: first, origin: originOf(first) || first } : null;
}

function renderServers() {
  const box = $('servers');
  box.replaceChildren(
    ...state.servers.map((s) => {
      const row = document.createElement('div');
      row.className = 'wl-found';
      const n = document.createElement('span');
      n.className = 'vp-row-n pg';
      n.textContent = '✦';
      const main = document.createElement('span');
      main.className = 'vp-item-main';
      const name = document.createElement('b');
      name.textContent = s.name || 'A project';
      const line = document.createElement('span');
      const dot = document.createElement('i');
      dot.className = `vp-dot${s.listening ? ' on' : ''}`;
      const sites = (s.origins || []).map(host).join(', ');
      line.append(dot, `${s.listening ? 'Claude listening' : 'Claude not listening'} in ${tidy(s.repo || s.dir)}${sites ? ` · knows ${sites}` : ''}`);
      main.append(name, line);
      row.append(n, main);
      return row;
    }),
  );
}

function render() {
  const done = {
    1: state.pinned,
    3: state.localTabs.length > 0,
    4: state.servers.length > 0,
  };
  done[2] = done[4];
  const ready = done[3] && done[4];
  const now = [1, 2, 3, 4].find((n) => !done[n]);
  for (const n of [1, 2, 3, 4]) setStep(n, done[n] ? 'done' : n === now ? 'now' : 'later', n);

  // 1: pinned
  setStatus(1, done[1] ? 'ok' : 'wait', done[1] ? 'Done' : 'Not pinned yet');
  $('d-1-done').hidden = !done[1] || ready;
  $('d-1-todo').hidden = done[1];

  // 2: the plugin (nothing answers until setup runs, so it ticks with step 4)
  setStatus(2, done[2] ? 'ok' : 'wait', done[2] ? 'Done' : 'Ticks with step 4');
  $('once-2').hidden = done[2];
  $('body-2').hidden = done[2];

  // 3: a localhost site open in a tab
  const site = state.localTabs[0];
  setStatus(3, done[3] ? 'ok' : 'live', done[3] ? 'Done' : 'Watching for localhost…');
  $('d-3-todo').hidden = done[3];
  $('d-3-done').hidden = !done[3];
  if (site) $('site-host').textContent = host(computeTarget()?.origin || site.origin);

  // 4: Claude set up in the repo
  setStatus(4, done[4] ? 'ok' : 'live', done[4] ? 'Done' : 'Looking for Claude…');
  $('body-4').hidden = done[4];
  $('servers').hidden = !done[4];
  renderServers();

  // All set
  const listening = state.servers.some((s) => s.listening);
  if (ready) {
    $('title').textContent = listening ? 'All set: Claude is listening' : 'All set';
    $('sub').textContent = listening
      ? `${done[1] ? 'All four are done. ' : ''}Go to your site and press Connect in the panel.`
      : 'Claude isn\u2019t listening right now. In Claude Code, say \u201clisten for my notes\u201d, then go to your site and press Connect in the panel.';
  } else {
    $('title').textContent = "Four things and you're drawing";
    $('sub').textContent = 'Each one ticks itself as it happens. Keep this tab open.';
  }
  document.body.dataset.ready = ready ? 'yes' : 'no';

  target = ready ? computeTarget() : null;
  $('next').hidden = ready;
  $('go-step').hidden = !target;
  if (target) {
    const h = host(target.origin);
    $('go').textContent = `Go to ${h} →`;
    const d = $('go-d');
    const b = document.createElement('b');
    b.textContent = h;
    d.replaceChildren(
      ...(target.tabId
        ? ["We'll switch to your ", b, ' tab and open the panel beside it, ready to Connect.']
        : ["We'll open ", b, ' in a new tab and the panel beside it, ready to Connect.']),
    );
  }
}

// ---------- doing ----------

$('go').addEventListener('click', () => {
  const t = target;
  if (!t) return;
  const hint = $('go-hint');
  hint.hidden = true;
  if (t.tabId) {
    // sidePanel.open only works inside the click's user gesture: first, synchronously.
    chrome.sidePanel.open({ tabId: t.tabId }).catch(() => (hint.hidden = false));
    chrome.tabs.update(t.tabId, { active: true }).catch(() => {});
    if (t.windowId !== undefined) chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
    return;
  }
  chrome.tabs.create({ url: t.url, active: true }).then(
    (tab) => chrome.sidePanel.open({ tabId: tab.id }).catch(() => (hint.hidden = false)),
    () => (hint.hidden = false),
  );
});

async function copy(button, text) {
  const label = button.dataset.label || (button.dataset.label = button.textContent);
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(ta);
    ta.select();
    try {
      ok = document.execCommand('copy');
    } catch {}
    ta.remove();
  }
  if (!ok) return;
  button.textContent = 'Copied';
  clearTimeout(button._t);
  button._t = setTimeout(() => (button.textContent = label), 1500);
}

$('copy-market').addEventListener('click', (e) => copy(e.currentTarget, '/plugin marketplace add crathgeb/annotate-for-coding-agents'));
$('copy-install').addEventListener('click', (e) => copy(e.currentTarget, '/plugin install annotate-for-coding-agents@annotate-for-coding-agents'));
$('copy-say').addEventListener('click', (e) => copy(e.currentTarget, 'set up Annotate for Coding Agents'));

render();
refresh();
