// The extension's background worker: opens the side panel, runs the content script on sites the user
// added, takes screenshots, and makes API calls for content scripts (which can't hold the token).
// The side panel holds the live stream while it's open; a note's box on the page gets the chat events it
// needs through a port to here (relayStream), which keeps this worker awake while it's open.

import { contentRefusal } from './lib/content-api.js';
import { api, isOwnServer, originOf, serverFor, tokenFor } from './lib/servers.js';

/** The drawing tools' scripts, in the order they load (the manifest's content_scripts lists them too). */
const OVERLAY_FILES = ['lib/done.js', 'overlay/geometry.js', 'overlay/overlay.js'];

chrome.runtime.onInstalled.addListener(async (details) => {
  // The welcome tab, once: on a first install, not on an update or a reload.
  if (details?.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html') }).catch(() => {});
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  await syncSiteScripts();
  reinjectOpenTabs();
});

/**
 * After an install, update or reload, the tools on pages that were already open are cut off from the
 * extension. Put fresh ones on every open tab the extension annotates, so nobody has to reload them.
 */
async function reinjectOpenTabs() {
  const { origins = [] } = await chrome.permissions.getAll();
  const sites = origins.filter((o) => o !== '<all_urls>').map((o) => o.replace(/\/\*$/, ''));
  const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//;
  for (const t of await chrome.tabs.query({})) {
    const url = t.url || '';
    const ours = local.test(url) || sites.some((s) => url.startsWith(s.replace(/\*\./, '')));
    if (!t.id || !ours || isOwnServer(originOf(url))) continue;
    chrome.scripting.executeScript({ target: { tabId: t.id }, files: OVERLAY_FILES }).catch(() => {});
  }
}
chrome.runtime.onStartup.addListener(syncSiteScripts);
chrome.permissions.onAdded.addListener(syncSiteScripts);
chrome.permissions.onRemoved.addListener(syncSiteScripts);

const SITE_SCRIPT = 'vibe-annotate-sites';

/**
 * Localhost is in the manifest. Every other site the user added (an optional host permission) gets the
 * same content script registered for it, and loses it when the permission is removed.
 */
async function syncSiteScripts() {
  const { origins = [] } = await chrome.permissions.getAll();
  // <all_urls> (granted for screenshots) isn't a request to draw on every site: only listed sites get the overlay.
  const sites = origins.filter((o) => o !== '<all_urls>' && !/^https?:\/\/(localhost|127\.0\.0\.1)\//.test(o));
  // Remove what's registered now (an older version may have registered only some of these).
  const ids = (await chrome.scripting.getRegisteredContentScripts().catch(() => [])).map((c) => c.id).filter((id) => id.startsWith(SITE_SCRIPT));
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids }).catch(() => {});
  if (!sites.length) return;
  await chrome.scripting.registerContentScripts([
    { id: `${SITE_SCRIPT}-guard`, matches: sites, js: ['overlay/guard.js'], runAt: 'document_start', persistAcrossSessions: true },
    { id: SITE_SCRIPT, matches: sites, js: OVERLAY_FILES, runAt: 'document_idle', persistAcrossSessions: true },
  ]);
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-overlay') return;
  const t = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (t?.id) chrome.tabs.sendMessage(t.id, { kind: 'toggle' }).catch(() => {});
});

// Messages come from two kinds of sender, trusted differently (Chrome's "Stay secure" guidance):
//   a content script, on a web page: runs beside pages we don't control, so it gets only what the drawing
//     tools need, for its own tab's site: the API calls in lib/content-api.js and sending a note;
//   one of our own pages (the side panel), served from chrome-extension://<our id>/: may also take
//     screenshots and inject the tools. Its URL, not sender.tab, says which: the panel opened in a tab
//     (as the tests do) has a tab too.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  const ownPage = !!sender.url?.startsWith(chrome.runtime.getURL(''));
  const contentScript = !ownPage && !!sender.tab;
  if (msg?.kind === 'api' && contentScript) {
    handleApi(msg, sender).then(reply);
    return true;
  }
  if (msg?.kind === 'tools-visible' && contentScript) {
    rememberTools(sender.tab.id, !!msg.visible);
    return false;
  }
  if (msg?.kind === 'tools-wanted' && contentScript) {
    toolsTabs().then((tabs) => reply({ visible: !!tabs[sender.tab.id] }));
    return true;
  }
  if (msg?.kind === 'send-note-direct' && contentScript) {
    sendNoteDirect(msg, sender);
    return false;
  }
  if (!ownPage) return false;
  if (msg?.kind === 'capture') {
    chrome.tabs
      .captureVisibleTab(msg.windowId, { format: 'png' })
      .then((data) => reply({ data }))
      .catch((e) => reply({ error: e.message }));
    return true;
  }
  if (msg?.kind === 'inject' && Number.isInteger(msg.tabId)) {
    chrome.scripting
      .executeScript({ target: { tabId: msg.tabId }, files: OVERLAY_FILES })
      .then(() => reply({ ok: true }))
      .catch((e) => reply({ error: e.message }));
    return true;
  }
  return false;
});

// ---------- the tools, per tab ----------

// The tabs where the tools show, so they come back after a reload or a navigation in that tab. Session
// storage: it ends with the browser, and the tools start hidden everywhere again.
const TOOLS_TABS = 'toolsTabs';
const toolsTabs = async () => (await chrome.storage.session.get(TOOLS_TABS).catch(() => ({})))[TOOLS_TABS] || {};
async function rememberTools(tabId, visible) {
  const tabs = await toolsTabs();
  if (!!tabs[tabId] === visible) return;
  if (visible) tabs[tabId] = true;
  else delete tabs[tabId];
  await chrome.storage.session.set({ [TOOLS_TABS]: tabs }).catch(() => {});
}
chrome.tabs.onRemoved.addListener((tabId) => rememberTools(tabId, false));

/** A content script's API call, for the server that owns its tab's origin. */
async function handleApi(msg, sender) {
  const origin = originOf(sender.tab?.url || '');
  if (!origin || isOwnServer(origin)) return { status: 0, body: { error: 'not a site' } };
  const why = contentRefusal(msg, origin);
  if (why) return { status: 403, body: { error: why } };
  let server = await serverFor(origin);
  if (!server) return { status: 0, body: { error: 'no-server' } };
  let r = await api(server, msg.method, msg.path, msg.body);
  if (r.status === 0) {
    server = await serverFor(origin, { fresh: true });
    if (server) r = await api(server, msg.method, msg.path, msg.body);
  }
  return r;
}

/**
 * A note sent from the page while the panel isn't open on that tab: ask Claude about it here, and open
 * the panel on its conversation (Chrome may refuse to open it without a click on our button; the
 * conversation then opens the next time the panel does).
 */
async function sendNoteDirect(msg, sender) {
  const tabId = sender.tab?.id;
  if (tabId) {
    await chrome.storage.session.set({ openThread: { tabId, id: msg.id } });
    chrome.sidePanel.open({ tabId }).catch(() => {});
  }
  const r = await handleApi({ method: 'GET', path: `/api/page?url=${encodeURIComponent(msg.url)}`, url: msg.url }, sender);
  const note = r.body?.page?.notes?.find((n) => n.id === msg.id);
  if (!note || note.thread?.length || note.status === 'sent' || !note.text?.trim()) return;
  await handleApi({ method: 'POST', path: '/api/chat', body: { url: msg.url, text: note.text, noteId: note.id }, url: msg.url }, sender);
}

// ---------- the live stream, for a note's box on the page ----------

/** The chat events a note's box needs (`page` for its thread, `jobs` for its Done card). The rest stays with the panel. */
const RELAYED = new Set(['chat-start', 'chat', 'chat-tool', 'chat-done', 'page', 'jobs']);

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'stream' && port.sender?.tab) relayStream(port);
});

/**
 * A content script can't open the server's stream (only the extension may call the server), and a worker
 * has no EventSource: read /api/stream with fetch, take its SSE apart, and pass the events for this tab's
 * page over the port. It ends when the port does; the port's messages keep the worker awake meanwhile.
 */
async function relayStream(port) {
  const ctl = new AbortController();
  let open = true;
  port.onDisconnect.addListener(() => {
    open = false;
    ctl.abort();
  });
  port.onMessage.addListener(() => {}); // the page's heartbeat
  const post = (m) => {
    if (!open) return;
    try {
      port.postMessage(m);
    } catch {
      open = false;
      ctl.abort();
    }
  };
  const tabUrl = port.sender.tab.url || '';
  const origin = originOf(tabUrl);
  const server = origin && !isOwnServer(origin) ? await serverFor(origin).catch(() => null) : null;
  const token = server && (await tokenFor(server.dir));
  if (!token) return end();
  try {
    const r = await fetch(`http://127.0.0.1:${server.port}/api/stream?token=${encodeURIComponent(token)}`, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok || !r.body) return end();
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    while (open) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = block
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n');
        if (!data) {
          post({ type: 'ping' }); // the server's keep-alive: passing it on keeps this worker awake
          continue;
        }
        let ev;
        try {
          ev = JSON.parse(data);
        } catch {
          continue;
        }
        // Jobs only for this tab's site.
        if (ev.jobs) ev = { ...ev, jobs: ev.jobs.filter((j) => originOf(j.url || j.page || '') === origin) };
        if (ev.type === 'hello') {
          post({ type: 'ready' });
          post({ type: 'jobs', jobs: ev.jobs || [] });
        } else if (RELAYED.has(ev.type)) post(ev);
      }
    }
  } catch {}
  end();

  function end() {
    if (!open) return;
    open = false;
    try {
      port.disconnect();
    } catch {}
  }
}
