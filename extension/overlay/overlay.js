// The drawing layer on the user's site: a toolbar, the marks, and a note editor, all inside a closed
// shadow root so the page's styles and scripts can't reach them (and ours can't reach the page).
//
// Marks are stored in document coordinates (CSS pixels from the top-left of the page) and tied to the
// element under them (target.selector + target.at), so they follow it when the page reflows or reloads.
// Notes save as you draw: to the companion's server through the background worker, and to
// chrome.storage.local as a backup for when no server is running.
//
// A classic script; it runs once per page (a second injection only toggles the toolbar).
(function () {
  // Already on this page and working: leave it as it is (shown or hidden). A copy the extension left
  // behind when it was reloaded or updated is cut off (no messages, no saving): this one takes its place.
  if (globalThis.__vibeAnnotate) {
    if (globalThis.__vibeAnnotate.alive()) return;
    globalThis.__vibeAnnotate.destroy();
  }
  /** Is this copy still connected to the extension? */
  const alive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  };
  const cleanups = []; // undoes everything this copy hooked into the page
  const G = globalThis.AnnotateGeometry;
  const NS = 'http://www.w3.org/2000/svg';
  const SAVE_MS = 400;

  const TOOLS = [
    { id: 'select', key: 'v', label: 'Select', icon: 'M5 3l12 8-6 1 3 6-2 1-3-6-4 4z' },
    { id: 'pin', key: 'p', label: 'Pin', icon: 'M12 2a6 6 0 0 1 6 6c0 4.5-6 12-6 12S6 12.5 6 8a6 6 0 0 1 6-6zm0 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4z' },
    { id: 'box', key: 'b', label: 'Box', icon: 'M4 5h16v14H4z' },
    { id: 'ellipse', key: 'e', label: 'Circle', icon: 'M12 5c5 0 8 3 8 7s-3 7-8 7-8-3-8-7 3-7 8-7z' },
    { id: 'arrow', key: 'a', label: 'Arrow', icon: 'M4 20L18 6M10 6h8v8' },
    { id: 'pen', key: 'd', label: 'Pen', icon: 'M4 20c3-1 4-4 6-7s5-7 8-8l1 1c-1 3-5 6-8 8s-6 3-7 6z' },
    { id: 'sticky', key: 'n', label: 'Sticky note', icon: 'M5 4h14v10l-5 6H5zM14 20v-6h5' },
  ];

  // ---------- state ----------

  let notes = []; // the page's notes, as the protocol defines them
  let tool = null; // null: browse the page; otherwise the drawing tool
  let visible = false; // hidden until asked for: the pencil, Alt+A, the setting, or shown before in this tab
  let selected = null; // the highlighted note: its box is open, or the panel is showing its conversation
  let editing = null; // the note whose box is open, the only one typing can change
  let mode = 'note'; // the open box: 'note' (its words, not sent yet) or 'chat' (its conversation, and a reply)
  let other = null; // a proposal's id, while the reply box holds its "No, not quite" answer
  const drafts = new Map(); // note id → a reply typed and not sent
  const live = new Map(); // note id → { turn, text, tool }: Claude answering there now
  let jobs = []; // the project's jobs (as /api/project gives them), for a note's Done card
  let doneUi = { id: null, confirm: false, busy: false, error: '' }; // the Done card's confirm strip, a press on its way, an error
  const removed = new Set(); // notes deleted here, until the server has dropped them too
  let draft = null; // the mark being drawn
  let pageKey = keyOf(location.href);
  let connected = false;
  let saveTimer = null;
  let dirty = false;
  let loaded = false; // the page's notes have loaded (the tip waits for them)
  let tipSeen = true; // the first-run tip was seen, on any page (chrome.storage.local tips.pin); true until we know
  let tipDone = false; // seen here, before the stored answer arrived
  const clientId = Math.random().toString(36).slice(2, 10);

  function keyOf(url) {
    try {
      const u = new URL(url);
      // The server keys pages this way: this machine's other names count as localhost.
      if (['127.0.0.1', '[::1]', '::1', '0.0.0.0'].includes(u.hostname)) u.hostname = 'localhost';
      return `${u.origin}${u.pathname}`;
    } catch {
      return url;
    }
  }
  const newId = (p) => `${p}_${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`;
  const nextN = () => notes.reduce((m, n) => Math.max(m, n.n || 0), 0) + 1;

  // ---------- DOM ----------

  // The AI shimmer turns a gradient by an animated angle, which only animates once the angle is a registered
  // property. @property is ignored inside a shadow root, and CSS.registerProperty() from this content
  // script's isolated world doesn't reach the page either, so a one-rule stylesheet in the page's own
  // document registers it (for the whole document, our shadow root included), under our own name.
  if (!document.getElementById('annotate-angle')) {
    const reg = document.createElement('style');
    reg.id = 'annotate-angle';
    reg.textContent = '@property --vibe-ai-angle { syntax: "<angle>"; initial-value: 0deg; inherits: false; }';
    (document.head || document.documentElement).appendChild(reg);
  }
  const host = document.createElement('annotate-root');
  host.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;z-index:2147483646;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${CSS()}</style>
    <div class="layer" part="layer"><svg class="marks" xmlns="${NS}"></svg><div class="chips"></div></div>
    <div class="bar" role="toolbar" aria-label="Annotate for Coding Agents">
      <div class="grip" title="Annotate for Coding Agents · drag to move · Alt+A hides">✦</div>
      ${TOOLS.map((t) => `<button class="tool" data-tool="${t.id}" title="${t.label} (${t.key.toUpperCase()})" aria-label="${t.label}"><svg viewBox="0 0 24 24"><path d="${t.icon}"/></svg></button>`).join('')}
      <button class="tool" data-act="page" title="A note on the whole page" aria-label="Page note"><svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM9 11h7M9 15h7"/></svg></button>
      <span class="sep"></span>
      <span class="status" title=""></span>
      <button class="tool" data-act="hide" title="Hide (Alt+A)" aria-label="Hide"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>
    <div class="editor" role="dialog" aria-label="Note" hidden>
      <div class="ed-head">
        <span class="ed-n"></span><h2 class="ed-title"></h2><span class="ed-state badge"></span>
        <button class="ed-more" aria-haspopup="menu" aria-expanded="false" title="Manage this note" aria-label="Manage this note"><span class="icon i-more-v"></span></button>
        <button class="ed-x" title="Close (Esc)" aria-label="Close">✕</button>
      </div>
      <div class="ed-menu" role="menu" hidden></div>
      <div class="ed-confirm" role="alertdialog" hidden><p>Delete this note and its conversation?</p><div class="ed-row"><button class="ed-no">Cancel</button><button class="ed-yes">Delete</button></div></div>
      <div class="ed-body" hidden>
        <p class="ed-note" hidden></p>
        <ol class="ed-msgs"></ol>
      </div>
      <div class="ed-composer">
        <p class="ed-err" hidden></p>
        <div class="ed-crow">
          <textarea rows="1" placeholder="Ask, or say what to do…" aria-label="Ask Claude"></textarea>
          <button class="ed-send" type="button" title="Send (Enter)" aria-label="Send"><span class="icon i-arrow"></span></button>
        </div>
        <p class="ed-hint"></p>
      </div>
    </div>
    <div class="tip right" role="dialog" aria-label="Tip" hidden>
      <small>Tip</small>
      <b>Drop a note</b>
      <p>Press P or pick the pin tool, then click anything on the page.</p>
      <div class="tip-foot"><button class="tip-ok">Got it</button></div>
    </div>`;
  const $ = (s) => root.querySelector(s);
  const layer = $('.layer');
  const svg = $('.marks');
  const chips = $('.chips');
  const bar = $('.bar');
  const editor = $('.editor');
  const textarea = editor.querySelector('textarea');
  const msgsEl = editor.querySelector('.ed-msgs');
  const bodyEl = editor.querySelector('.ed-body');
  const menuEl = editor.querySelector('.ed-menu');
  const tip = $('.tip');

  (document.documentElement || document.body).appendChild(host);

  // ---------- layout ----------

  function sizeLayer() {
    const d = document.documentElement;
    const w = Math.max(d.scrollWidth, document.body?.scrollWidth || 0, innerWidth);
    const h = Math.max(d.scrollHeight, document.body?.scrollHeight || 0, innerHeight);
    layer.style.width = `${w}px`;
    layer.style.height = `${h}px`;
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);
  }

  /** Where a note is drawn now: moved with its element when that element can be found. */
  function placed(n) {
    const t = n.target;
    if (!t?.selector || !t.at || n.shape === 'page') return { mark: n, lost: false };
    let el = null;
    try {
      el = document.querySelector(t.selector);
    } catch {}
    if (!el || el === host) return { mark: n, lost: true };
    const r = G.docRect(el);
    if (!r.w && !r.h) return { mark: n, lost: true };
    return { mark: G.follow(n, t.at, r), lost: false };
  }

  // ---------- drawing ----------

  const el = (tag, attrs = {}, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  };

  function drawShape(m, cls, parent = svg) {
    const g = el('g', { class: `mark ${cls}`, 'data-id': m.id || '' }, parent);
    if (m.shape === 'box') el('rect', { x: m.x, y: m.y, width: Math.max(m.w, 1), height: Math.max(m.h, 1), rx: 4 }, g);
    else if (m.shape === 'ellipse') el('ellipse', { cx: m.x + m.w / 2, cy: m.y + m.h / 2, rx: Math.max(m.w / 2, 1), ry: Math.max(m.h / 2, 1) }, g);
    else if (m.shape === 'arrow' && m.points?.length >= 2) {
      const [[x1, y1], [x2, y2]] = [m.points[0], m.points[m.points.length - 1]];
      el('line', { x1, y1, x2, y2 }, g);
      const a = Math.atan2(y2 - y1, x2 - x1);
      const s = 14;
      const p = (d) => `${x2 - s * Math.cos(a + d)},${y2 - s * Math.sin(a + d)}`;
      el('polyline', { points: `${p(0.45)} ${x2},${y2} ${p(-0.45)}`, class: 'head' }, g);
    } else if (m.shape === 'pen' && m.points?.length) el('polyline', { points: m.points.map((p) => p.join(',')).join(' ') }, g);
    return g;
  }

  function render() {
    sizeLayer();
    svg.replaceChildren();
    chips.replaceChildren();
    for (const n of notes) {
      // Archived notes keep their place in the list, but not on the page.
      if (n.shape === 'page' || n.archived) continue;
      const { mark, lost } = placed(n);
      const cls = `st-${n.status || 'open'}${lost ? ' lost' : ''}${selected === n.id ? ' sel' : ''}`;
      // Claude is thinking about it: answering in its conversation, or doing its work.
      const thinking = live.has(n.id) || n.status === 'sent';
      if (n.shape !== 'pin' && n.shape !== 'sticky') drawShape(mark, cls);
      const a = chipPoint(mark);
      const chip = document.createElement('button');
      chip.className = `chip ${n.shape === 'sticky' ? 'sticky' : ''} ${n.shape === 'pin' ? 'pin' : ''} ${cls}${thinking ? ' thinking' : ''}`;
      chip.dataset.id = n.id;
      chip.style.left = `${a.x}px`;
      chip.style.top = `${a.y}px`;
      chip.title = (lost ? '(its element has moved or gone) ' : '') + (n.text || 'No note yet');
      if (n.shape === 'sticky') {
        chip.innerHTML = `<b>${n.n}</b><span></span>`;
        chip.querySelector('span').textContent = n.text || 'New note';
      } else chip.textContent = n.n;
      const last = n.thread?.[n.thread.length - 1];
      if (last?.from === 'claude') chip.classList.add('replied');
      chips.appendChild(chip);
    }
    if (draft) drawShape(draft, 'draft');
    bar.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
    layer.classList.toggle('drawing', !!tool && tool !== 'select');
    host.style.display = visible ? '' : 'none';
    showTip();
    const status = $('.status');
    status.className = `status ${connected ? 'ok' : 'off'}`;
    status.title = connected
      ? 'Connected: notes save to your Claude session'
      : 'Not connected: notes are kept in this browser. Open the Annotate for Coding Agents panel.';
  }

  /** Where a mark's number sits: off the corner of a box, at the tail of an arrow, never over its target. */
  function chipPoint(m) {
    if (m.shape === 'box' || m.shape === 'ellipse') return { x: m.x, y: m.y };
    if ((m.shape === 'arrow' || m.shape === 'pen') && m.points?.length) return { x: m.points[0][0], y: m.points[0][1] };
    return { x: m.x, y: m.y };
  }

  // ---------- targeting ----------

  /** The page element under a point in document coordinates (not ours). */
  function elementAt(x, y) {
    const prev = host.style.pointerEvents;
    host.style.pointerEvents = 'none';
    layer.style.pointerEvents = 'none';
    const e = document.elementFromPoint(x - scrollX, y - scrollY);
    host.style.pointerEvents = prev;
    layer.style.pointerEvents = '';
    return e && e !== host && e !== document.documentElement && e !== document.body ? e : null;
  }

  function targetFor(mark) {
    const a = G.anchorPoint(mark);
    const e = elementAt(a.x, a.y);
    if (!e) return null;
    const r = G.docRect(e);
    return { selector: G.selectorFor(e), text: G.textOf(e), html: G.htmlOf(e), rect: [r.x, r.y, r.w, r.h], at: G.relativeTo(mark, r) };
  }

  // ---------- creating marks ----------

  function addNote(mark) {
    tipGone();
    const n = { id: newId('n'), n: nextN(), text: '', status: 'open', thread: [], createdAt: new Date().toISOString(), x: 0, y: 0, w: 0, h: 0, ...mark };
    if (n.shape !== 'page') {
      const t = targetFor(n);
      if (t) n.target = t;
    }
    notes.push(n);
    // Back to the pointer: the next click on the page is a click, not another note.
    tool = null;
    changed();
    open(n.id);
  }

  const docPoint = (e) => [e.clientX + scrollX, e.clientY + scrollY];

  layer.addEventListener('pointerdown', (e) => {
    if (!tool || tool === 'select' || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    close();
    const [x, y] = docPoint(e);
    if (tool === 'pin' || tool === 'sticky') {
      addNote({ shape: tool, x, y });
      return;
    }
    draft = { shape: tool, x, y, w: 0, h: 0, start: [x, y], points: [[x, y]] };
    layer.setPointerCapture(e.pointerId);
  });

  layer.addEventListener('pointermove', (e) => {
    if (!draft) return;
    const [x, y] = docPoint(e);
    const [sx, sy] = draft.start;
    if (draft.shape === 'box' || draft.shape === 'ellipse')
      Object.assign(draft, { x: Math.min(sx, x), y: Math.min(sy, y), w: Math.abs(x - sx), h: Math.abs(y - sy) });
    else if (draft.shape === 'arrow')
      draft.points = [
        [sx, sy],
        [x, y],
      ];
    else draft.points.push([x, y]);
    render();
  });

  layer.addEventListener('pointerup', () => {
    if (!draft) return;
    const d = draft;
    draft = null;
    let mark;
    if (d.shape === 'box' || d.shape === 'ellipse') {
      if (d.w < 6 || d.h < 6) mark = { shape: d.shape, x: d.start[0] - 60, y: d.start[1] - 30, w: 120, h: 60 };
      else mark = { shape: d.shape, x: d.x, y: d.y, w: d.w, h: d.h };
    } else if (d.shape === 'arrow') {
      const [a, b] = d.points.length >= 2 ? d.points : [d.start, [d.start[0] + 60, d.start[1] - 40]];
      const far = Math.hypot(b[0] - a[0], b[1] - a[1]) >= 8 ? b : [a[0] + 60, a[1] - 40];
      mark = { shape: 'arrow', x: a[0], y: a[1], points: [a, far] };
    } else {
      const pts = G.simplify(d.points);
      if (pts.length < 2) return render();
      const bb = G.bounds(pts);
      mark = { shape: 'pen', x: pts[0][0], y: pts[0][1], w: bb.w, h: bb.h, points: pts };
    }
    addNote(mark);
  });

  chips.addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    e.preventDefault();
    e.stopPropagation();
    open(c.dataset.id);
    // The panel, if it's open, shows this note's conversation.
    try {
      chrome.runtime.sendMessage({ kind: 'open-thread', id: c.dataset.id }).catch(() => {});
    } catch {}
  });

  // ---------- the note editor ----------

  /** A note has a conversation once it was sent: its box shows it, with a reply box. */
  const hasChat = (n) => (n.thread || []).length > 0 || n.status === 'sent' || n.status === 'done';

  function open(id) {
    const n = notes.find((x) => x.id === id);
    if (!n) return;
    if (editing && editing !== id) close();
    selected = id;
    editing = id;
    mode = hasChat(n) ? 'chat' : 'note';
    other = null;
    editor.hidden = false;
    editor.querySelector('.ed-confirm').hidden = true;
    editor.querySelector('.ed-err').hidden = true;
    closeMenu();
    delete msgsEl.dataset.seen;
    textarea.value = mode === 'chat' ? drafts.get(id) || '' : n.text || '';
    fillBox();
    grow();
    place(n);
    render();
    if (!textarea.readOnly) {
      textarea.focus();
      setTimeout(() => editor.hidden || textarea.focus(), 0);
    }
    if (mode === 'chat') {
      // The conversation may have moved on while the panel was closed: catch up, and hear what comes.
      openStream();
      refreshPage();
      refreshJobs();
    }
  }

  /** Beside the mark, inside the viewport. */
  function place(n) {
    const { mark } = placed(n);
    const a =
      n.shape === 'page'
        ? { x: scrollX + innerWidth / 2 - 170, y: scrollY + 80 }
        : n.shape === 'pin' || n.shape === 'sticky'
          ? { x: mark.x, y: mark.y }
          : G.anchorPoint(mark);
    const h = editor.offsetHeight || 200;
    editor.style.left = `${Math.max(scrollX + 8, Math.min(a.x + 18, scrollX + innerWidth - 348))}px`;
    editor.style.top = `${Math.max(scrollY + 8, Math.min(a.y + 18, scrollY + innerHeight - h - 8))}px`;
  }

  /** The panel's words for a note's state (its thread header's chip): needs your OK, answering, or its status. */
  const STATUS = { open: '', saved: 'Saved', sent: 'With Claude', done: 'Done' };
  function statusOf(n) {
    if ((n.thread || []).some((m) => m.form?.status === 'open')) return ['Needs your OK', 'ask'];
    if (live.has(n.id)) return ['Answering', 'sent'];
    return [STATUS[n.status] || '', n.status || ''];
  }
  /** The header's title: the note's first words once it has any, else its number. */
  const titleOf = (n, words) => (words ?? n.text ?? '').trim().replace(/\s+/g, ' ') || `Note ${n.n}`;

  /** The box's header, as the panel's thread header: the number, the title, the status chip. */
  function fillHead(n) {
    const badge = editor.querySelector('.ed-n');
    badge.textContent = n.n;
    badge.dataset.status = n.status || 'open';
    badge.classList.toggle('thinking', live.has(n.id) || n.status === 'sent');
    const title = editor.querySelector('.ed-title');
    title.textContent = titleOf(n, mode === 'note' ? textarea.value : n.text);
    title.title = title.textContent;
    const [label, cls] = statusOf(n);
    const st = editor.querySelector('.ed-state');
    st.className = `ed-state badge ${cls}`;
    st.textContent = label;
  }

  /** The reply box grows with what's typed, a few lines at most (as the panel's). */
  function grow() {
    textarea.style.height = '';
    textarea.style.height = `${Math.min(textarea.scrollHeight + 2, 120)}px`;
  }

  /** What the open box shows: a header, the conversation (once there is one), and the composer. */
  function fillBox() {
    const n = notes.find((x) => x.id === editing);
    if (!n || editor.hidden) return;
    const chat = mode === 'chat';
    // Claude is doing this note's work (a job): replies wait until it's done.
    const held = n.status === 'sent' && !live.has(n.id);
    const l = live.get(n.id);
    editor.classList.toggle('chat', chat);
    fillHead(n);
    textarea.readOnly = held || (chat && !!l);
    textarea.placeholder = !chat ? 'Ask, or say what to do…' : other ? 'What do you want instead?' : 'Reply: ask, or say what to do…';
    const hint = editor.querySelector('.ed-hint');
    hint.textContent = held
      ? 'Claude is working on this note: you can reply when it’s done.'
      : l
        ? 'Claude is answering · the square stops it'
        : 'Goes to Claude · Enter sends, Shift+Enter for a line';
    hint.classList.toggle('held', held);
    editor.querySelector('.ed-crow').hidden = held;
    const send = editor.querySelector('.ed-send');
    send.classList.toggle('stop', !!l);
    send.querySelector('.icon').className = `icon ${l ? 'i-stop' : 'i-arrow'}`;
    send.setAttribute('aria-label', l ? 'Stop' : 'Send');
    send.title = l ? 'Stop' : 'Send (Enter)';
    // The conversation: your words and Claude's, newest at the bottom. A new note has none: no body at all.
    const noteLine = editor.querySelector('.ed-note');
    bodyEl.hidden = !chat;
    noteLine.hidden = true;
    if (!chat) return msgsEl.replaceChildren();
    const thread = (n.thread || []).slice();
    if (n.text?.trim() && !(thread[0]?.from === 'you' && thread[0].text.trim() === n.text.trim())) {
      noteLine.hidden = false;
      noteLine.textContent = n.text;
    }
    const atBottom = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight < 40;
    const done = globalThis.AnnotateDone?.card(jobs, n.id);
    msgsEl.replaceChildren(...globalThis.AnnotateDone.weave(thread, done || null, (m) => bubble(m, n), doneCard), ...(l ? [liveBubble(l)] : []));
    if (atBottom || l || !msgsEl.dataset.seen) bodyEl.scrollTop = bodyEl.scrollHeight;
    msgsEl.dataset.seen = '1';
    // Grown past the bottom of the window (the conversation came in): move it up to stay on screen.
    if (editor.getBoundingClientRect().bottom > innerHeight - 8) place(n);
    // After Stop or an answer picked, typing goes on in the reply box (not to the page's tool keys).
    const focus = root.activeElement;
    if (
      !textarea.readOnly &&
      focus &&
      focus !== textarea &&
      editor.contains(focus) &&
      !menuEl.contains(focus) &&
      !editor.querySelector('.ed-confirm').contains(focus)
    )
      textarea.focus();
  }

  const plainText = (t) =>
    String(t)
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1');
  const withoutForm = (t) =>
    String(t)
      .replace(/\n?[ \t]*FORM:[\s\S]*$/i, '')
      .replace(/\n?[ \t]*FORM?$/i, '');

  function bubble(m, n) {
    const li = document.createElement('li');
    const err = m.from === 'claude' && /^Couldn't answer:/.test(m.text);
    li.className = `cb ${m.from}${err ? ' err' : ''}`;
    li.dataset.id = m.id || '';
    if (m.text?.trim()) li.appendChild(Object.assign(document.createElement('div'), { className: 'cb-body', textContent: plainText(m.text) }));
    if (m.form) li.appendChild(proposal(m, n));
    return li;
  }

  function liveBubble(l) {
    const li = document.createElement('li');
    li.className = 'cb claude live';
    const body = Object.assign(document.createElement('div'), { className: 'cb-body shimmer' });
    const words = withoutForm(l.text);
    if (words.trim()) body.appendChild(Object.assign(document.createElement('span'), { textContent: plainText(words) }));
    if (l.tool || !words.trim()) {
      const act = Object.assign(document.createElement('span'), { className: 'cb-act' });
      act.append(Object.assign(document.createElement('i'), { className: 'pulse' }), document.createTextNode(l.tool || 'Thinking'));
      body.appendChild(act);
    }
    li.appendChild(body);
    return li;
  }

  /** Claude's proposal: pick an option to approve it, or "No, not quite" and say what you meant. */
  function proposal(m, n) {
    const f = m.form;
    const box = document.createElement('div');
    box.className = `qs ${f.status}`;
    box.appendChild(
      Object.assign(document.createElement('span'), {
        className: 'qs-k',
        textContent: { open: 'Needs your OK', accepted: 'Approved', declined: 'You said not quite', closed: 'Not answered' }[f.status] || '',
      }),
    );
    box.appendChild(Object.assign(document.createElement('p'), { className: 'qs-q', textContent: f.question }));
    if (f.status !== 'open') {
      if (f.status === 'accepted' && f.options[f.choice])
        box.appendChild(Object.assign(document.createElement('p'), { className: 'qs-picked', textContent: f.options[f.choice].text }));
      return box;
    }
    const one = f.options.length === 1;
    f.options.forEach((o, i) => {
      const b = Object.assign(document.createElement('button'), { className: 'qs-opt', textContent: one ? `Yes: ${o.text}` : o.text });
      b.dataset.choice = String(i);
      b.addEventListener('click', async (e) => {
        e.stopPropagation();
        box.querySelectorAll('button').forEach((x) => (x.disabled = true));
        const r = await call('POST', `/api/forms/${m.id}`, { url: location.href, noteId: n.id, choice: i });
        if (r.status !== 200) {
          box.querySelectorAll('button').forEach((x) => (x.disabled = false));
          return boxError(r.body?.error || 'Couldn’t send that');
        }
        refreshPage();
      });
      box.appendChild(b);
    });
    const no = Object.assign(document.createElement('button'), { className: 'qs-opt other', textContent: 'No, not quite' });
    no.dataset.choice = 'other';
    no.addEventListener('click', (e) => {
      e.stopPropagation();
      other = m.id;
      fillBox();
      textarea.focus();
    });
    box.appendChild(no);
    return box;
  }

  /**
   * The Done card, compact: what the note's finished job did, and its buttons (the rules are in
   * lib/done.js, shared with the panel). Refresh page reloads this page; Merge it asks first.
   */
  function doneCard(c) {
    if (doneUi.id !== c.job.id) doneUi = { id: c.job.id, confirm: false, busy: false, error: '' };
    if (c.working) doneUi.busy = false;
    const li = document.createElement('li');
    li.className = `dc${c.working ? ' shimmer working' : ''}${c.undone ? ' undone' : ''}${c.answered ? ' answered' : ''}`;
    const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text || '' });
    const head = el('div', 'dc-head');
    head.append(el('span', 'dc-tick', '✓'), el('span', 'dc-title', c.title));
    if (c.files?.length)
      head.appendChild(Object.assign(el('span', 'dc-files', c.files.length === 1 ? '1 file' : `${c.files.length} files`), { title: c.files.join('\n') }));
    li.appendChild(head);
    if (c.link) li.appendChild(Object.assign(el('a', 'dc-link', c.linkText || c.link), { href: c.link, target: '_blank', rel: 'noopener noreferrer' }));
    if (c.summary) li.appendChild(Object.assign(el('p', 'dc-sum', c.summary), { title: c.summary }));
    if (c.working) {
      const w = el('p', 'dc-working');
      w.append(el('i', 'pulse'), document.createTextNode(c.working));
      li.appendChild(w);
      return li;
    }
    const err = doneUi.error || c.error;
    if (err) li.appendChild(el('p', 'dc-err', err));
    const asking = doneUi.confirm && c.buttons.find((b) => b.confirm);
    const btn = (b, cls, label, fn) => {
      const x = el('button', cls, label);
      x.dataset.do = b;
      x.disabled = doneUi.busy;
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
      return x;
    };
    if (asking) {
      const strip = el('div', 'dc-confirm');
      strip.setAttribute('role', 'alertdialog');
      const row = el('div', 'ed-row');
      row.append(
        btn('dc-no', 'dc-no', 'Cancel', () => {
          doneUi.confirm = false;
          fillBox();
        }),
        btn('dc-yes', 'dc-yes', asking.confirm.yes, () => {
          doneUi.confirm = false;
          donePress(c, asking);
        }),
      );
      strip.append(el('p', '', asking.confirm.text), row);
      li.appendChild(strip);
      return li;
    }
    if (!c.buttons.length) return li;
    const row = el('div', 'dc-actions');
    for (const b of c.buttons)
      row.appendChild(
        btn(b.id, `dc-btn ${b.style}`, b.label, () => {
          if (!b.confirm) return donePress(c, b);
          doneUi.confirm = true;
          doneUi.error = '';
          fillBox();
        }),
      );
    li.appendChild(row);
    return li;
  }

  async function donePress(c, b) {
    if (b.id === 'refresh') return location.reload();
    if (b.id === 'open-preview') return window.open(b.url, '_blank', 'noopener');
    doneUi.busy = true;
    doneUi.error = '';
    fillBox();
    const r =
      b.id === 'undo' ? await call('POST', `/api/jobs/${c.job.id}/undo`, {}) : await call('POST', `/api/jobs/${c.job.id}/followup`, { action: b.followup });
    if (doneUi.id !== c.job.id) return;
    doneUi.busy = false;
    if (r.status !== 200)
      doneUi.error =
        r.body?.error === 'no-server' ? 'Not connected: open the Annotate for Coding Agents panel to connect.' : r.body?.error || 'Couldn’t do that';
    await refreshJobs();
    fillBox();
  }

  async function refreshJobs() {
    const r = await call('GET', '/api/project');
    if (r.status === 200 && Array.isArray(r.body?.jobs)) {
      jobs = r.body.jobs;
      if (editing && mode === 'chat') fillBox();
    }
  }

  function boxError(text) {
    const el = editor.querySelector('.ed-err');
    el.textContent = text;
    el.hidden = !text;
  }

  function close() {
    if (!selected) return;
    const n = notes.find((x) => x.id === editing);
    const wasEditing = editing;
    selected = null;
    editing = null;
    textarea.blur();
    closeMenu();
    editor.hidden = true;
    // Only the note whose box was open takes what's in the box, and only while it's the note's words (not
    // a reply). A mark highlighted from the panel (selected, never opened) keeps its words.
    if (wasEditing && n && mode === 'note' && !textarea.readOnly && n.text !== textarea.value) {
      n.text = textarea.value;
      changed();
    }
    if (wasEditing && mode === 'chat') drafts.set(wasEditing, textarea.value);
    mode = 'note';
    other = null;
    render();
    closeStream();
  }

  textarea.addEventListener('input', () => {
    grow();
    const n = notes.find((x) => x.id === editing);
    if (n && mode === 'note' && !textarea.readOnly) {
      n.text = textarea.value;
      changed({ quiet: true });
      fillHead(n);
    }
  });
  /**
   * Keys typed in the note box. The page's own shortcuts must never see them: from outside our closed
   * shadow root a key typed here looks like it came from our wrapper, not a text box, so a site that skips
   * keys typed in inputs (single-letter shortcuts like G-then-L, canvas keys) would swallow letters. guard.js, which loads
   * before the page's scripts, stops them first and hands them here; without it (tools put on a page after
   * it loaded), the wrapper says it's editable while you type, which is what those shortcuts check for.
   */
  const typing = () => !editor.hidden && root.activeElement === textarea;
  // Only for the note box: an editable wrapper reflows our other controls (a button pressed would lose its click).
  root.addEventListener('focusin', (e) => e.target === textarea && host.setAttribute('contenteditable', 'plaintext-only'));
  root.addEventListener('focusout', () => host.removeAttribute('contenteditable'));
  const onEditorKey = (e) => {
    if (e.type !== 'keydown') return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (escBox()) return;
      if (other) {
        other = null;
        fillBox();
      } else close();
    } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  };
  /** Esc with the ⋮ menu or the delete strip open closes that first. */
  function escBox() {
    if (!menuEl.hidden) return (closeMenu(), true);
    const c = editor.querySelector('.ed-confirm');
    if (!c.hidden) return ((c.hidden = true), true);
    return false;
  }
  /** Enter, or the ↑ button: a new note goes to Claude; in a conversation, the reply goes from here. */
  function submit() {
    const id = editing;
    const words = textarea.value.trim();
    if (textarea.readOnly || !id || !words) return;
    if (mode === 'chat') {
      // In its conversation: the reply goes from here, and the panel stays as it is.
      reply(id, words);
      return;
    }
    // A new note: it goes to Claude and its conversation opens in the panel; Shift+Enter is a new line.
    close();
    sendNote(id);
  }
  textarea.addEventListener('keydown', (e) => {
    e.stopPropagation();
    onEditorKey(e);
  });

  /**
   * Send a note to Claude from the page: save it first (the server must have it), then the panel, if
   * it's open on this tab, opens the conversation and asks; if not, the background asks and opens the
   * panel where Chrome allows it.
   */
  async function sendNote(id) {
    // Hear its answer start and end (the number's shimmer), whether or not the panel is open.
    awaiting.add(id);
    setTimeout(() => {
      awaiting.delete(id);
      closeStream();
    }, 120000);
    openStream();
    dirty = true;
    await save();
    let handled = false;
    try {
      handled = !!(await chrome.runtime.sendMessage({ kind: 'send-note', id, key: pageKey }));
    } catch {}
    if (!handled) chrome.runtime.sendMessage({ kind: 'send-note-direct', id, url: location.href }).catch(() => {});
  }

  /** A reply in a note's conversation, from its box: the same chat the panel uses; Claude's answer streams in here. */
  async function reply(id, text) {
    const n = notes.find((x) => x.id === id);
    if (!n) return;
    const answering = other;
    textarea.value = '';
    grow();
    drafts.delete(id);
    other = null;
    boxError('');
    await openStream();
    // Yours shows at once; the server's copy replaces it.
    n.thread = [...(n.thread || []), { id: '', from: 'you', text }];
    live.set(id, { turn: null, text: '', tool: '' });
    fillBox();
    const r = answering
      ? await call('POST', `/api/forms/${answering}`, { url: location.href, noteId: id, choice: 'other', text })
      : await call('POST', '/api/chat', { url: location.href, text, noteId: id });
    if (r.status !== 200 || !r.body?.turn) {
      live.delete(id);
      n.thread = n.thread.filter((m) => m.id !== '');
      if (editing === id) {
        textarea.value = text;
        grow();
        boxError(
          r.body?.error === 'no-server' ? 'Not connected: open the Annotate for Coding Agents panel to connect.' : r.body?.error || 'Claude couldn’t take that',
        );
      }
      fillBox();
      return;
    }
    const l = live.get(id);
    if (l && !l.turn) l.turn = r.body.turn;
    if (!streaming) pollAnswer(id);
  }

  async function stopReply(id) {
    const l = live.get(id);
    if (l?.turn) await call('POST', '/api/chat/stop', { turn: l.turn });
  }

  editor.querySelector('.ed-x').addEventListener('click', (e) => {
    e.stopPropagation();
    close();
  });
  const send = editor.querySelector('.ed-send');
  // Pressing ↑ keeps the focus in the box (and the key guard on it), as Enter does.
  send.addEventListener('pointerdown', (e) => e.preventDefault());
  send.addEventListener('click', (e) => {
    e.stopPropagation();
    const id = editing;
    if (!id) return;
    if (live.has(id)) return stopReply(id);
    submit();
  });

  // The ⋮ menu, as the panel's for a note: Archive (or Unarchive) and Delete….
  function closeMenu() {
    menuEl.hidden = true;
    editor.querySelector('.ed-more').setAttribute('aria-expanded', 'false');
  }
  function openMenu() {
    const n = notes.find((x) => x.id === editing);
    if (!n) return;
    const busy = live.has(n.id) || n.status === 'sent';
    const item = (id, label, icon, fn, cls = '') => {
      const b = document.createElement('button');
      b.className = `mi ${cls}`;
      b.dataset.mi = id;
      b.setAttribute('role', 'menuitem');
      b.disabled = busy;
      if (busy) b.title = n.status === 'sent' ? 'Claude is working on this note: wait until it finishes' : 'Claude is still answering';
      b.append(
        Object.assign(document.createElement('span'), { className: `icon ${icon}` }),
        Object.assign(document.createElement('span'), { textContent: label }),
      );
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMenu();
        fn();
      });
      return b;
    };
    menuEl.replaceChildren(
      n.archived ? item('unarchive', 'Unarchive', 'i-inbox', () => archive(n, false)) : item('archive', 'Archive', 'i-inbox', () => archive(n, true)),
      item('delete', 'Delete…', 'i-trash', () => askDelete(), 'danger'),
    );
    menuEl.hidden = false;
    editor.querySelector('.ed-more').setAttribute('aria-expanded', 'true');
  }
  editor.querySelector('.ed-more').addEventListener('click', (e) => {
    e.stopPropagation();
    menuEl.hidden ? openMenu() : closeMenu();
  });
  // A click anywhere else closes the menu: in the box, or on the page.
  editor.addEventListener('click', (e) => {
    if (!menuEl.hidden && !menuEl.contains(e.target)) closeMenu();
  });
  const onDown = (e) => {
    if (!menuEl.hidden && e.composedPath()[0] !== host && !e.composedPath().includes(host)) closeMenu();
  };
  addEventListener('pointerdown', onDown, true);
  cleanups.push(() => removeEventListener('pointerdown', onDown, true));

  /** Archive: its mark leaves the page and the box closes; Unarchive brings it back. */
  async function archive(n, on) {
    boxError('');
    if (dirty) await save();
    const r = await call('POST', `/api/notes/${n.id}/${on ? 'archive' : 'unarchive'}`, {});
    if (r.status !== 200)
      return boxError(
        r.body?.error === 'no-server' ? 'Not connected: open the Annotate for Coding Agents panel to connect.' : r.body?.error || 'Couldn’t do that',
      );
    if (on && editing === n.id) close();
    await refreshPage();
  }

  // Delete: asks first, unless Settings › "Ask before deleting" is off.
  const askBeforeDeleting = async () => {
    try {
      return ((await chrome.storage.local.get('settings')).settings || {}).askBeforeDelete !== false;
    } catch {
      return true;
    }
  };
  async function askDelete() {
    if (!(await askBeforeDeleting())) return deleteOpen();
    editor.querySelector('.ed-confirm').hidden = false;
    editor.querySelector('.ed-no').focus();
  }
  function deleteOpen() {
    const id = editing;
    if (!id) return;
    // Gone for good: the server forgets it too, and a page update already on its way can't bring it back.
    removed.add(id);
    call('POST', `/api/notes/${id}/delete`, {});
    notes = notes.filter((x) => x.id !== id);
    drafts.delete(id);
    selected = null;
    editing = null;
    mode = 'note';
    closeMenu();
    editor.querySelector('.ed-confirm').hidden = true;
    editor.hidden = true;
    renumber();
    changed();
    closeStream();
  }
  editor.querySelector('.ed-no').addEventListener('click', (e) => {
    e.stopPropagation();
    editor.querySelector('.ed-confirm').hidden = true;
    if (!textarea.readOnly) textarea.focus();
  });
  editor.querySelector('.ed-yes').addEventListener('click', (e) => {
    e.stopPropagation();
    deleteOpen();
  });

  // ---------- Claude's answers as they come, with or without the panel ----------

  /**
   * The server's live stream, relayed by the background (a page can't reach the server: only the extension
   * may). Open while a conversation's box is open or an answer is coming; the background stops when it closes.
   */
  let port = null;
  let streaming = false; // the relay said the stream is up
  let portReady = null;
  let beat = null;
  const awaiting = new Set(); // notes just sent from the page whose answer hasn't started yet
  function openStream() {
    if (port) return portReady;
    let ready;
    portReady = new Promise((r) => (ready = r));
    setTimeout(() => ready(false), 2500);
    try {
      port = chrome.runtime.connect({ name: 'stream' });
    } catch {
      port = null;
      ready(false);
      return portReady;
    }
    const mine = port;
    mine.onMessage.addListener((ev) => {
      if (ev?.type === 'ready') {
        streaming = true;
        return ready(true);
      }
      onStreamEvent(ev);
    });
    mine.onDisconnect.addListener(() => {
      if (port !== mine) return;
      port = null;
      streaming = false;
      clearInterval(beat);
      ready(false);
      // Still waiting on an answer: catch it by asking.
      for (const id of live.keys()) pollAnswer(id);
    });
    // Keeps the background awake while it relays.
    clearInterval(beat);
    beat = setInterval(() => {
      try {
        port?.postMessage({ type: 'beat' });
      } catch {}
    }, 15000);
    return portReady;
  }

  function closeStream() {
    if (!port || (!editor.hidden && mode === 'chat') || live.size || awaiting.size) return;
    const p = port;
    port = null;
    streaming = false;
    clearInterval(beat);
    try {
      p.disconnect();
    } catch {}
  }

  function onStreamEvent(ev) {
    if (!ev?.type) return;
    if (ev.type === 'page') {
      if (ev.key === pageKey && ev.page && ev.from !== clientId) mergeServer(ev.page);
      return;
    }
    if (ev.type === 'jobs') {
      jobs = ev.jobs || [];
      if (editing && mode === 'chat') fillBox();
      return;
    }
    if (ev.key !== pageKey || !ev.noteId) return;
    const id = ev.noteId;
    if (ev.type === 'chat-start' || ev.type === 'chat-done') awaiting.delete(id);
    if (ev.type === 'chat-start') {
      const had = live.get(id);
      if (!had || had.turn !== ev.turn) live.set(id, { turn: ev.turn, text: had && !had.turn ? had.text : '', tool: '' });
    } else if (ev.type === 'chat' || ev.type === 'chat-tool') {
      let l = live.get(id);
      if (!l) live.set(id, (l = { turn: ev.turn, text: '', tool: '' }));
      if (!l.turn) l.turn = ev.turn;
      if (ev.type === 'chat') {
        l.text += ev.delta || '';
        l.tool = '';
      } else l.tool = ev.label || '';
    } else if (ev.type === 'chat-done') {
      live.delete(id);
      const n = notes.find((x) => x.id === id);
      if (n && ev.message?.text?.trim() && !(n.thread || []).some((m) => m.id === ev.message.id)) n.thread = [...(n.thread || []), ev.message];
      closeStream();
      render();
    } else return;
    if (ev.type === 'chat-start') render();
    if (editing === id) fillBox();
  }

  /** Without the stream: ask for the page until Claude's answer is in (or a while has passed). */
  async function pollAnswer(id) {
    for (let i = 0; i < 180 && live.has(id) && !streaming; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const before = (notes.find((x) => x.id === id)?.thread || []).filter((m) => m.from === 'claude').length;
      await refreshPage();
      const n = notes.find((x) => x.id === id);
      const now = (n?.thread || []).filter((m) => m.from === 'claude').length;
      if (now > before || (n && n.thread?.at(-1)?.from === 'claude' && n.thread.at(-1).id)) {
        live.delete(id);
        if (editing === id) fillBox();
      }
    }
  }

  /** The open box, for the browser tests (its shadow root is closed): what it shows, and where its buttons are. */
  function boxState() {
    if (editor.hidden) return null;
    const at = (sel) => {
      const el = editor.querySelector(sel);
      if (!el || el.hidden || !el.offsetParent) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };
    return {
      mode,
      id: editing,
      messages: [...msgsEl.querySelectorAll('.cb:not(.live)')].map((li) => ({
        from: li.classList.contains('you') ? 'you' : 'claude',
        text: li.querySelector('.cb-body')?.textContent || '',
      })),
      live: msgsEl.querySelector('.cb.live')?.textContent ?? null,
      hint: editor.querySelector('.ed-hint').textContent,
      title: editor.querySelector('.ed-title').textContent,
      status: editor.querySelector('.ed-state').textContent,
      placeholder: textarea.placeholder,
      send: editor.querySelector('.ed-send').getAttribute('aria-label'),
      body: !bodyEl.hidden,
      // Every button showing in the box, by its words (or its label when it's an icon).
      labels: [...editor.querySelectorAll('button')].filter((b) => b.offsetParent).map((b) => b.textContent.trim() || b.getAttribute('aria-label') || ''),
      menu: menuEl.hidden ? null : [...menuEl.querySelectorAll('.mi')].map((b) => b.textContent),
      readOnly: textarea.readOnly,
      confirm: !editor.querySelector('.ed-confirm').hidden,
      confirmText: editor.querySelector('.ed-confirm p').textContent,
      error: editor.querySelector('.ed-err').hidden ? '' : editor.querySelector('.ed-err').textContent,
      rect: (({ x, y, width, height }) => ({ x, y, width, height }))(editor.getBoundingClientRect()),
      buttons: {
        close: at('.ed-x'),
        more: at('.ed-more'),
        'mi:archive': at('.ed-menu [data-mi="archive"]'),
        'mi:unarchive': at('.ed-menu [data-mi="unarchive"]'),
        'mi:delete': at('.ed-menu [data-mi="delete"]'),
        yes: at('.ed-yes'),
        no: at('.ed-no'),
        send: at('.ed-send'),
        textarea: at('textarea'),
        ...doneButtons(at),
      },
      done: doneState(),
    };
  }

  /** The Done card's buttons, as `do:<id>` (do:refresh, do:pr, do:merge-pr, do:dc-yes…). */
  function doneButtons(at) {
    const out = {};
    for (const b of msgsEl.querySelectorAll('.dc button')) out[`do:${b.dataset.do}`] = at(`.dc button[data-do="${b.dataset.do}"]`);
    return out;
  }
  function doneState() {
    const d = msgsEl.querySelector('.dc');
    if (!d) return null;
    const t = (s) => d.querySelector(s)?.textContent || '';
    return {
      title: t('.dc-title'),
      link: d.querySelector('.dc-link')?.href || '',
      linkText: t('.dc-link'),
      summary: t('.dc-sum'),
      working: t('.dc-working'),
      error: t('.dc-err'),
      confirm: t('.dc-confirm p'),
      buttons: [...d.querySelectorAll('button')].map((b) => b.textContent),
    };
  }

  async function refreshPage() {
    const r = await call('GET', `/api/page?url=${encodeURIComponent(location.href)}`);
    if (r.status === 200 && r.body?.page) mergeServer(r.body.page);
  }

  function renumber() {
    // Numbers stay stable while notes are with Claude; open ones close up the gaps.
    notes.sort((a, b) => a.n - b.n).forEach((n, i) => n.status === 'open' && (n.n = i + 1));
  }

  // ---------- the first-run tip ----------

  /**
   * Once ever, beside the pin tool: how to drop a note. Only while the tools show on a page with no notes
   * and no tool picked; it goes for good on Got it, on picking any tool, or on placing a note.
   */
  function showTip() {
    const on = !tipSeen && loaded && visible && !notes.length && !tool;
    tip.hidden = !on;
    if (!on) return;
    const pin = bar.querySelector('[data-tool="pin"]').getBoundingClientRect();
    const b = bar.getBoundingClientRect();
    const w = 260;
    // Beside the toolbar, on whichever side has room; its arrow at the pin tool.
    const right = b.left - w - 12 >= 8;
    tip.classList.toggle('right', right);
    tip.classList.toggle('left', !right);
    tip.style.left = `${right ? b.left - w - 12 : b.right + 12}px`;
    tip.style.top = `${Math.max(8, pin.top + pin.height / 2 - 28)}px`;
  }

  function tipGone() {
    tipDone = true;
    if (tipSeen) return;
    tipSeen = true;
    tip.hidden = true;
    store({ tips: { pin: true } });
  }

  tip.querySelector('.tip-ok').addEventListener('click', (e) => {
    e.stopPropagation();
    tipGone();
  });

  chrome.storage.local
    .get('tips')
    .then(({ tips }) => {
      if (tipDone) return;
      tipSeen = !!tips?.pin;
      render();
    })
    .catch(() => {});

  // ---------- toolbar ----------

  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tool) setTool(tool === b.dataset.tool ? null : b.dataset.tool);
    else if (b.dataset.act === 'page') addNote({ shape: 'page' });
    else if (b.dataset.act === 'hide') hide();
  });

  // Drag the toolbar by its grip; remembered for this site.
  (function dragBar() {
    const grip = $('.grip');
    let from = null;
    grip.addEventListener('pointerdown', (e) => {
      from = { x: e.clientX, y: e.clientY, left: bar.offsetLeft, top: bar.offsetTop };
      grip.setPointerCapture(e.pointerId);
    });
    grip.addEventListener('pointermove', (e) => {
      if (!from) return;
      bar.style.left = `${Math.max(4, Math.min(innerWidth - bar.offsetWidth - 4, from.left + e.clientX - from.x))}px`;
      bar.style.top = `${Math.max(4, Math.min(innerHeight - bar.offsetHeight - 4, from.top + e.clientY - from.y))}px`;
      bar.style.right = 'auto';
      bar.style.transform = 'none';
    });
    grip.addEventListener('pointerup', () => {
      if (!from) return;
      from = null;
      store({ bar: { left: bar.style.left, top: bar.style.top } });
    });
  })();

  function setTool(t) {
    if (t) tipGone();
    tool = t;
    if (t && t !== 'select') close();
    render();
  }
  function hide() {
    visible = false;
    tool = null;
    close();
    render();
    tellPanel();
  }
  function show() {
    visible = true;
    render();
    tellPanel();
  }
  /** The panel's pencil follows whether the tools show, however they were toggled (Alt+A included). */
  function tellPanel() {
    try {
      chrome.runtime.sendMessage({ kind: 'tools-visible', visible }).catch(() => {});
    } catch {}
  }

  const onKey = (e) => {
    if (e.altKey && (e.key === 'a' || e.key === 'å' || e.code === 'KeyA')) return; // the extension command handles it
    if (!visible || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.composedPath()[0];
    // From outside a closed shadow root, typing in our own note box shows up as the host itself.
    if (t === host && !editor.hidden && root.activeElement === textarea) return;
    if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName || ''))) return;
    if (e.key === 'Escape') {
      if (!editor.hidden && escBox()) {
        e.preventDefault();
        return;
      }
      if (selected) close();
      else if (tool) setTool(null);
      else return;
      e.preventDefault();
      return;
    }
    const hit = TOOLS.find((x) => x.key === e.key.toLowerCase());
    if (hit) {
      e.preventDefault();
      setTool(tool === hit.id ? null : hit.id);
    }
  };
  addEventListener('keydown', onKey, true);
  cleanups.push(() => removeEventListener('keydown', onKey, true));

  // ---------- saving and loading ----------

  const storageKey = () => `page:${pageKey}`;
  const pageData = () => ({
    url: location.href,
    title: document.title,
    viewport: { width: innerWidth, height: innerHeight },
    notes: notes.map(({ ...n }) => n),
    client: clientId,
  });

  function store(extra) {
    try {
      chrome.storage.local.set(extra);
    } catch {}
  }

  /** Something changed: redraw, tell the panel, and save soon. */
  function changed({ quiet = false } = {}) {
    dirty = true;
    if (!quiet) render();
    try {
      chrome.runtime.sendMessage({ kind: 'page-changed', key: pageKey, page: pageData() }).catch(() => {});
    } catch {}
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_MS);
  }

  const call = (method, path, body) =>
    new Promise((ok) => {
      try {
        chrome.runtime.sendMessage({ kind: 'api', method, path, body, url: location.href }, (r) => ok(r || { status: 0, body: null }));
      } catch {
        ok({ status: 0, body: null });
      }
    });

  async function save() {
    if (!dirty) return;
    dirty = false;
    const data = pageData();
    store({ [storageKey()]: { savedAt: Date.now(), page: data } });
    const r = await call('PUT', '/api/page', data);
    setConnected(r.status === 200);
    if (r.status === 200 && r.body?.page) mergeServer(r.body.page);
  }

  /** Take the server's threads, statuses and archiving, and drop what it deleted; keep our drawing and words. */
  function mergeServer(page) {
    const gone = new Set(page.deleted || []);
    for (const id of [...removed]) if (gone.has(id) || !page.notes.some((n) => n.id === id)) removed.delete(id);
    page = { ...page, notes: page.notes.filter((n) => !removed.has(n.id)) };
    if (gone.size && notes.some((n) => gone.has(n.id))) {
      notes = notes.filter((n) => !gone.has(n.id));
      if (selected && gone.has(selected)) close();
      store({ [storageKey()]: { savedAt: Date.now(), page: pageData() } });
    }
    const byId = new Map(page.notes.map((n) => [n.id, n]));
    for (const n of notes) {
      const s = byId.get(n.id);
      if (!s) continue;
      n.thread = s.thread;
      n.status = s.status;
      if (s.archived) n.archived = s.archived;
      else delete n.archived;
      if (s.job) n.job = s.job;
      else delete n.job;
    }
    // Notes the server made (a request sent from the panel becomes a page note) appear here too.
    for (const s of page.notes) if (!notes.some((n) => n.id === s.id)) notes.push(s);
    render();
    if (editing && mode === 'chat') fillBox();
  }

  function setConnected(v) {
    if (connected !== v) {
      connected = v;
      render();
    }
  }

  async function load() {
    const r = await call('GET', `/api/page?url=${encodeURIComponent(location.href)}`);
    const local = (await chrome.storage.local.get(storageKey()).catch(() => ({})))[storageKey()];
    setConnected(r.status === 200);
    if (r.status === 200 && r.body?.page) {
      notes = r.body.page.notes;
      // Notes drawn while no server was running are kept and saved now.
      const gone = new Set(r.body.page.deleted || []);
      const extra = (local?.page?.notes || []).filter((n) => !notes.some((s) => s.id === n.id) && !gone.has(n.id));
      if (extra.length) {
        notes.push(...extra);
        changed();
      }
    } else if (r.status === 200) {
      notes = local?.page?.notes || [];
      if (notes.length) changed();
    } else notes = local?.page?.notes || [];
    loaded = true;
    render();
  }

  // ---------- messages from the panel ----------

  const onMessage = (msg, _sender, reply) => {
    if (!msg?.kind) return false;
    if (msg.kind === 'toggle') visible ? hide() : show();
    else if (msg.kind === 'show') show();
    else if (msg.kind === 'set-tool') {
      show();
      setTool(msg.tool || null);
    } else if (msg.kind === 'focus') {
      const n = notes.find((x) => x.id === msg.id);
      if (n) {
        show();
        if (n.shape !== 'page') {
          const { mark } = placed(n);
          const off = mark.y < scrollY || mark.y > scrollY + innerHeight - 40 || mark.x < scrollX || mark.x > scrollX + innerWidth - 40;
          if (off || !msg.quiet) scrollTo({ top: Math.max(0, mark.y - innerHeight / 3), left: Math.max(0, mark.x - innerWidth / 3), behavior: 'smooth' });
        }
        // Opened from the panel's list: point at the mark; the conversation is in the panel. A note box
        // that's open on this very note stays open (you may be typing in it).
        if (msg.quiet) {
          if (editing !== n.id) close();
          selected = n.id;
          render();
        } else setTimeout(() => open(n.id), 250);
      }
    } else if (msg.kind === 'server-page') {
      if (msg.key === pageKey && msg.from !== clientId && msg.page) mergeServer(msg.page);
      setConnected(true);
    } else if (msg.kind === 'connected') {
      setConnected(true);
      if (dirty || notes.length) {
        dirty = true;
        save();
      }
    } else if (msg.kind === 'chat-live') {
      // The panel heard Claude start or finish answering about a note (it holds the stream when it's open).
      if (msg.key === pageKey && msg.noteId)
        onStreamEvent({ type: msg.live ? 'chat-start' : 'chat-done', key: msg.key, noteId: msg.noteId, turn: msg.turn, message: msg.message });
      render();
    } else if (msg.kind === 'outline') {
      reply({ outline: outline() });
      return false;
    } else if (msg.kind === 'get-page') {
      const marks = notes.map((n) => {
        const { mark, lost } = placed(n);
        return { id: n.id, x: mark.x, y: mark.y, w: mark.w, h: mark.h, lost };
      });
      const ok = tip.hidden ? null : tip.querySelector('.tip-ok').getBoundingClientRect();
      reply({
        key: pageKey,
        page: pageData(),
        visible,
        tool,
        connected,
        marks,
        editing: editor.hidden ? null : editing,
        tip: ok && { x: ok.x, y: ok.y, w: ok.width, h: ok.height },
        box: boxState(),
        thinking: [...chips.querySelectorAll('.chip.thinking')].map((c) => c.dataset.id),
      });
      return false;
    } else return false;
    reply?.({ ok: true });
    return false;
  };
  chrome.runtime.onMessage.addListener(onMessage);
  cleanups.push(() => chrome.runtime.onMessage.removeListener(onMessage));

  /** A short outline of the page for chat: landmarks, headings and controls, indented by depth. */
  function outline(max = 3500) {
    const out = [];
    let size = 0;
    const want =
      'header,nav,main,aside,footer,form,section,dialog,h1,h2,h3,h4,button,a[href],input,select,textarea,[role=button],[role=tab],[role=dialog],label';
    const walk = (node, depth) => {
      for (const c of node.children) {
        if (size > max || c === host) continue;
        const style = getComputedStyle(c);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        let next = depth;
        if (c.matches(want)) {
          const tag = c.localName;
          const label = (
            c.getAttribute('aria-label') ||
            c.getAttribute('placeholder') ||
            (/^(input|select|textarea)$/.test(tag) ? c.name || c.type : '') ||
            G.textOf(c, 60)
          ).trim();
          const line = `${'  '.repeat(Math.min(depth, 6))}${tag}${c.id ? '#' + c.id : ''}${label ? `: ${label}` : ''}`;
          out.push(line);
          size += line.length + 1;
          next = depth + 1;
          if (/^(button|a|h[1-4]|label|input|select|textarea)$/.test(tag)) continue;
        }
        walk(c, next);
      }
    };
    if (document.body) walk(document.body, 0);
    return out.join('\n');
  }

  // ---------- following the page ----------

  let renderTimer = null;
  const soon = () => {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 120);
  };
  const observer = new MutationObserver((list) => {
    if (list.some((m) => m.target !== host && !host.contains(m.target))) soon();
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  addEventListener('resize', soon);
  addEventListener('load', soon);
  cleanups.push(
    () => observer.disconnect(),
    () => removeEventListener('resize', soon),
    () => removeEventListener('load', soon),
    () => clearTimeout(renderTimer),
  );

  // Single-page apps change the URL without a reload: load that page's notes.
  const ticker = setInterval(() => {
    // Cut off by an extension reload or update: step aside (a fresh copy takes over).
    if (!alive()) return destroy();
    const k = keyOf(location.href);
    if (k === pageKey) return;
    if (dirty) save();
    close();
    pageKey = k;
    notes = [];
    loaded = false;
    load();
  }, 500);
  const onHide = () => dirty && save();
  addEventListener('pagehide', onHide);
  cleanups.push(
    () => clearInterval(ticker),
    () => removeEventListener('pagehide', onHide),
  );

  /** Take this copy off the page: its toolbar, marks and every listener. */
  function destroy() {
    for (const undo of cleanups.splice(0)) {
      try {
        undo();
      } catch {}
    }
    host.remove();
    if (globalThis.__vibeAnnotate === self) delete globalThis.__vibeAnnotate;
  }

  // The tools start hidden: nothing shows on a page until you ask for it. They show when a page opens
  // only if Settings › "Show them when a page opens" is on, or you had them showing in this tab (they
  // stay through reloads and navigation there, until you hide them).
  Promise.all([
    chrome.storage.local.get('settings').then(
      ({ settings }) => settings?.toolsOnLoad === true,
      () => false,
    ),
    chrome.runtime.sendMessage({ kind: 'tools-wanted' }).then(
      (r) => !!r?.visible,
      () => false,
    ),
  ]).then(([onLoad, inTab]) => {
    if ((onLoad || inTab) && !visible && alive()) show();
  });

  chrome.storage.local
    .get('bar')
    .then(({ bar: pos }) => {
      if (pos?.left) Object.assign(bar.style, { left: pos.left, top: pos.top, right: 'auto', transform: 'none' });
    })
    .catch(() => {});

  const self = { show, hide, alive, destroy, typing, onEditorKey, notes: () => notes };
  globalThis.__vibeAnnotate = self;
  load();

  // ---------- styles ----------

  function CSS() {
    // The panel's look (see panel/panel.css): the same tokens, always dark.
    return `
:host { all: initial;
  --bg:#0d1117;--chrome:#161b22;--surface:#161b22;--surface-2:#21262d;--surface-3:#30363d;
  --text:#e6edf3;--muted:#8b949e;--faint:#6e7681;--border:#30363d;
  --accent:#58a6ff;--l1:#58a6ff;--l2:#a371f7;--l1-soft:rgba(88,166,255,.14);--l2-soft:rgba(163,113,247,.14);
  --success:#3fb950;--success-soft:rgba(63,185,80,.14);--warning:#d29922;--warning-soft:rgba(210,153,34,.15);--danger:#f85149;--danger-soft:rgba(248,81,73,.15);--border-soft:#21262d;
  --shadow-pop:0 8px 24px rgba(0,0,0,.45);
  --font:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif; }
* { box-sizing: border-box; }
/* While you type, the wrapper is editable, and Chrome's style for that (white-space: pre-wrap) would reach in
   and show the template's line breaks as gaps. */
.bar, .editor, .tip, .chips { white-space: normal; }
.layer { position: absolute; left: 0; top: 0; pointer-events: none; }
.layer.drawing { pointer-events: auto; cursor: crosshair; }
.marks { position: absolute; left: 0; top: 0; overflow: visible; }
/* Marks: blue while they're yours, violet while Claude has them, green when done, grey when kept for later */
.mark * { fill: none; stroke: var(--l1); stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
.mark rect, .mark ellipse { fill: var(--l1-soft); }
.mark.st-sent * { stroke: var(--l2); } .mark.st-sent rect, .mark.st-sent ellipse { fill: var(--l2-soft); }
.mark.st-done * { stroke: var(--success); } .mark.st-done rect, .mark.st-done ellipse { fill: var(--success-soft); }
.mark.st-saved * { stroke: var(--faint); } .mark.st-saved rect, .mark.st-saved ellipse { fill: none; }
.mark.lost * { stroke-dasharray: 6 5; }
.mark.sel * { stroke-width: 3.5; }
.mark.draft * { stroke: var(--l1); stroke-dasharray: 4 4; }
.chips { position: absolute; left: 0; top: 0; }
.chip { position: absolute; transform: translate(-50%, -50%); min-width: 22px; height: 22px; padding: 0 6px; border: 0; border-radius: 999px;
  background: var(--l1); color: #fff; font: 700 12px/22px var(--font); cursor: pointer; pointer-events: auto; text-align: center;
  box-shadow: 0 0 0 2px var(--bg), 0 2px 8px rgba(0,0,0,.35); }
.chip.pin { transform: translate(-50%, -100%); border-radius: 11px 11px 11px 2px; }
.chip.st-sent { background: var(--l2); }
.chip.st-done { background: var(--success); }
.chip.st-saved { background: var(--surface-3); color: var(--muted); }
.chip.lost { opacity: .6; }
.chip.sel { box-shadow: 0 0 0 2px var(--bg), 0 0 0 5px color-mix(in srgb, var(--l1) 45%, transparent); }
.chip.replied::after { content: ""; position: absolute; top: -3px; right: -3px; width: 8px; height: 8px; border-radius: 50%; background: var(--warning); box-shadow: 0 0 0 2px var(--bg); }
/* The AI shimmer on a mark Claude is working on */
@keyframes ai-travel { to { --vibe-ai-angle: 360deg; } }
.chip.st-sent::before, .chip.thinking::before { content: ""; position: absolute; inset: -4px; border-radius: inherit; padding: 2px; pointer-events: none;
  background: conic-gradient(from var(--vibe-ai-angle, 0deg), transparent 0deg, transparent 200deg, var(--l1) 270deg, var(--l2) 340deg, transparent 360deg);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude; animation: ai-travel 2.4s linear infinite; }
@media (prefers-reduced-motion: reduce) { .chip.st-sent::before, .chip.thinking::before, .shimmer::after, .ed-n.thinking::before { animation: none !important; background: linear-gradient(135deg, var(--l1), var(--l2)) !important; } .pulse { animation: none !important; } }
.chip.sticky { transform: none; width: 200px; height: auto; min-height: 52px; padding: 8px 10px 9px 12px; border-radius: 8px; background: var(--surface); color: var(--text);
  font-weight: 500; line-height: 1.45; text-align: left; white-space: pre-wrap; overflow-wrap: anywhere; border-left: 3px solid var(--l1); box-shadow: var(--shadow-pop); }
.chip.sticky b { display: inline-block; margin-right: 6px; color: var(--l1); }
.chip.sticky.st-sent { border-left-color: var(--l2); } .chip.sticky.st-sent b { color: var(--l2); }
.chip.sticky.st-done { border-left-color: var(--success); } .chip.sticky.st-done b { color: var(--success); }
.chip.sticky.st-sent::before, .chip.sticky.thinking::before { inset: -2px; border-radius: 9px; }
/* The toolbar */
.bar { position: fixed; top: 50%; right: 12px; transform: translateY(-50%); display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 6px;
  background: var(--chrome); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow-pop); pointer-events: auto; }
.grip { color: var(--l2); font: 15px/1 sans-serif; padding: 4px 0 6px; cursor: grab; user-select: none; }
.tool { width: 34px; height: 34px; display: grid; place-items: center; border: 0; border-radius: 8px; background: transparent; cursor: pointer; padding: 0; }
.tool svg { width: 18px; height: 18px; fill: none; stroke: var(--muted); stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
.tool:hover { background: var(--surface-3); } .tool:hover svg { stroke: var(--text); }
.tool.on { background: var(--accent); } .tool.on svg { stroke: #fff; }
.tool:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.sep { width: 20px; height: 1px; background: var(--border); margin: 4px 0; }
.status { width: 8px; height: 8px; border-radius: 50%; margin: 6px 0; background: var(--faint); }
.status.ok { background: var(--success); }
/* The note box: a small side panel (its thread header, its conversation, its composer) */
.editor { position: absolute; width: 340px; max-height: min(560px, calc(100vh - 16px)); background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow-pop);
  font: 14px/1.5 var(--font); font-variant-numeric: tabular-nums lining-nums; -webkit-font-smoothing: antialiased; pointer-events: auto; display: flex; flex-direction: column; }
.editor[hidden], .editor [hidden] { display: none !important; }
.icon { display: inline-block; width: 18px; height: 18px; flex: none; background: currentColor; -webkit-mask: var(--icon) center/contain no-repeat; mask: var(--icon) center/contain no-repeat; }
.i-arrow { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.1' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 19V5M6 11l6-6 6 6'/%3E%3C/svg%3E"); }
.i-stop { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='7' y='7' width='10' height='10' rx='2' fill='black'/%3E%3C/svg%3E"); }
.i-more-v { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3' stroke-linecap='round'%3E%3Cpath d='M12 5.5v.01M12 12v.01M12 18.5v.01'/%3E%3C/svg%3E"); }
.i-trash { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3'/%3E%3C/svg%3E"); }
.i-inbox { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 13.5l2.5-8h11l2.5 8V19H4z'/%3E%3Cpath d='M4 13.5h4.5l1 2h5l1-2H20'/%3E%3C/svg%3E"); }
.editor button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
/* The header, as the panel's thread header: number, title, status, ⋮, ✕ */
.ed-head { flex: none; display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 12px; border-bottom: 1px solid var(--border-soft); background: color-mix(in srgb, var(--bg) 92%, transparent); border-radius: 12px 12px 0 0; }
.ed-n { position: relative; flex: none; display: inline-grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 999px; background: var(--surface-3); color: var(--text); font-size: 12px; font-weight: 700; }
.ed-n[data-status="sent"] { background: var(--l1-soft); color: var(--l1); }
.ed-n[data-status="done"] { background: var(--success-soft); color: var(--success); }
.ed-n[data-status="saved"] { background: var(--surface-2); color: var(--faint); }
.ed-n.thinking::before { content: ""; position: absolute; inset: -3px; border-radius: inherit; padding: 2px; pointer-events: none;
  background: conic-gradient(from var(--vibe-ai-angle, 0deg), transparent 0deg, transparent 200deg, var(--l1) 270deg, var(--l2) 340deg, transparent 360deg);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude; animation: ai-travel 2.4s linear infinite; }
.ed-title { flex: 1; min-width: 0; margin: 0; font-size: 14px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.badge { flex: none; display: inline-block; font-size: 11.5px; font-weight: 500; line-height: 1.5; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); white-space: nowrap; }
.badge:empty { display: none; }
.badge.ask { color: var(--warning); border-color: var(--warning); background: var(--warning-soft); }
.badge.sent { color: var(--l1); border-color: color-mix(in srgb, var(--l1) 50%, transparent); }
.badge.done { color: var(--success); border-color: color-mix(in srgb, var(--success) 50%, transparent); }
.ed-more, .ed-x { all: unset; flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; color: var(--muted); cursor: pointer; font: 13px/1 var(--font); }
.ed-more:hover, .ed-more[aria-expanded="true"], .ed-x:hover { background: var(--surface-3); color: var(--text); }
.ed-more .icon { width: 18px; height: 18px; }
/* The ⋮ menu, as the panel's */
.ed-menu { position: absolute; z-index: 3; top: 42px; right: 8px; min-width: 180px; padding: 4px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow-pop); display: flex; flex-direction: column; }
.mi { all: unset; display: flex; align-items: center; gap: 8px; padding: 7px 8px; border-radius: 8px; cursor: pointer; font-size: 13.5px; color: var(--text); }
.mi:hover, .mi:focus-visible { background: var(--surface-2); }
.mi .icon { width: 16px; height: 16px; color: var(--muted); }
.mi.danger, .mi.danger .icon { color: var(--danger); }
.mi:disabled { opacity: .45; cursor: default; }
/* Delete: asked first, as the panel's strip */
.ed-confirm { flex: none; margin: 10px 12px 0; padding: 10px 12px; border-radius: 12px; background: var(--danger-soft); border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent); display: flex; flex-direction: column; gap: 10px; }
.ed-confirm p { margin: 0; font-size: 13.5px; line-height: 1.45; color: var(--text); }
.ed-row { display: flex; justify-content: flex-end; gap: 8px; }
.ed-row button { height: 30px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--chrome); color: var(--muted); font: 500 13px/1 var(--font); cursor: pointer; }
.ed-row button:hover { background: var(--surface-3); color: var(--text); }
.ed-row .ed-yes { background: var(--danger); border-color: transparent; color: #fff; }
.ed-row .ed-yes:hover { background: color-mix(in srgb, var(--danger) 80%, transparent); color: #fff; }
/* The conversation, scrolling */
.ed-body { flex: 1 1 auto; min-height: 0; max-height: 380px; overflow-y: auto; padding: 12px; }
.ed-note { margin: 0 0 10px; padding: 6px 10px; border-left: 2px solid var(--border); font-size: 13px; color: var(--muted); white-space: pre-wrap; overflow-wrap: anywhere; }
/* The composer, as the panel's: a rounded box that grows, a round ↑ that stops while Claude answers */
.ed-composer { flex: none; display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; background: var(--chrome); border-top: 1px solid var(--border); border-radius: 0 0 12px 12px; }
.editor:not(.chat) .ed-composer { border-top: 0; }
.ed-crow { display: flex; gap: 8px; align-items: flex-end; }
textarea { flex: 1; min-width: 0; min-height: 36px; max-height: 120px; resize: none; overflow-y: auto; font: 14px/1.45 var(--font); color: var(--text);
  background: color-mix(in srgb, var(--surface-2) 50%, transparent); border: 1px solid color-mix(in srgb, var(--border) 60%, transparent); border-radius: 8px; padding: 7px 12px; margin: 0; }
textarea:focus { outline: 2px solid color-mix(in srgb, var(--accent) 70%, transparent); outline-offset: -1px; }
textarea::placeholder { color: var(--faint); }
textarea[readonly] { color: var(--muted); }
.ed-send { flex: none; display: grid; place-items: center; width: 36px; height: 36px; padding: 0; border: 0; border-radius: 999px; background: var(--accent); color: #fff; cursor: pointer; transition: background .15s, opacity .15s; }
.ed-send:hover { background: color-mix(in srgb, var(--accent) 80%, transparent); }
.ed-send .icon { width: 18px; height: 18px; }
.ed-composer:has(textarea:placeholder-shown) .ed-send:not(.stop) { opacity: .4; pointer-events: none; }
.ed-send.stop { background: var(--surface-3); color: var(--text); }
.ed-hint { margin: 0; padding: 0 4px; font-size: 12px; line-height: 1.5; color: var(--faint); }
.ed-hint.held { color: var(--l2); }
.ed-err { margin: 0; padding: 0 4px; font-size: 12px; color: var(--danger); }
/* The conversation, as the panel's bubbles, small */
.ed-msgs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.cb { display: flex; flex-direction: column; max-width: 90%; min-width: 0; }
.cb.you { align-self: flex-end; align-items: flex-end; }
.cb.claude { align-self: flex-start; }
.cb.claude:has(.qs) { max-width: 100%; align-self: stretch; }
.cb-body { padding: 7px 11px; border-radius: 12px; font-size: 13px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.cb.you .cb-body { background: color-mix(in srgb, var(--accent) 45%, transparent); color: #fff; border-bottom-right-radius: 4px; }
.cb.claude .cb-body { background: var(--surface-2); border-bottom-left-radius: 4px; }
.cb.err .cb-body { background: rgba(248,81,73,.15); color: #f85149; }
.cb-act { display: flex; align-items: center; gap: 7px; color: var(--muted); font-size: 12.5px; }
.cb-body span + .cb-act { margin-top: 4px; }
.pulse { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--l1); box-shadow: 0 0 0 3px var(--l1-soft); animation: ed-pulse 1.6s ease-in-out infinite; }
@keyframes ed-pulse { 50% { opacity: .35; } }
.shimmer { position: relative; }
.shimmer::after { content: ""; position: absolute; inset: 0; border-radius: inherit; padding: 1.5px; pointer-events: none; background: conic-gradient(from var(--vibe-ai-angle, 0deg), transparent 0deg, transparent 235deg, var(--l1) 285deg, var(--l2) 340deg, transparent 360deg); -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude; animation: ai-travel 3s linear infinite; }
/* Claude's proposal */
.qs { margin-top: 6px; padding: 8px 10px 10px; border-radius: 10px; background: var(--bg); border-top: 3px solid var(--warning); display: flex; flex-direction: column; gap: 6px; }
.qs-k { font-size: 10.5px; font-weight: 650; letter-spacing: .09em; text-transform: uppercase; color: var(--warning); }
.qs-q { margin: 0; font-size: 13px; font-weight: 650; }
.qs-picked { margin: 0; font-size: 12.5px; color: var(--muted); }
.qs-opt { text-align: left; padding: 7px 10px; border: 1px solid var(--border); border-radius: 8px; background: transparent; color: var(--text); font: 600 12.5px/1.35 var(--font); cursor: pointer; }
.qs-opt:hover { border-color: var(--l1); background: var(--l1-soft); }
.qs-opt.other { font-weight: 500; color: var(--muted); }
.qs-opt:disabled { opacity: .5; cursor: default; }
.qs.accepted { border-top-color: var(--success); } .qs.accepted .qs-k { color: var(--success); }
.qs.declined, .qs.closed { border-top-color: var(--border); } .qs.declined .qs-k, .qs.closed .qs-k { color: var(--muted); }
/* The Done card: a finished job (the panel's, compact), with the green line of an approved proposal */
.dc.answered { opacity: .72; border-top-color: color-mix(in srgb, var(--success) 55%, transparent); }
.dc { list-style: none; align-self: stretch; padding: 8px 10px 10px; border-radius: 10px; background: var(--bg); border-top: 3px solid var(--success); display: flex; flex-direction: column; gap: 5px; }
.dc.undone { border-top-color: var(--border); } .dc.undone .dc-tick { color: var(--muted); }
.dc-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dc-tick { flex: none; color: var(--success); font: 700 13px/1 var(--font); }
.dc-title { flex: 1; min-width: 0; font-size: 13px; font-weight: 650; overflow-wrap: anywhere; }
.dc-files { flex: none; font-size: 11px; color: var(--muted); padding: 0 6px; border: 1px solid var(--border); border-radius: 999px; }
.dc-link { align-self: flex-start; font-size: 12.5px; font-weight: 600; color: var(--accent); text-decoration: none; }
.dc-link:hover { text-decoration: underline; }
.dc-sum { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.dc-working { margin: 0; display: flex; align-items: center; gap: 7px; font-size: 12.5px; color: var(--muted); }
.dc-err { margin: 0; font-size: 12px; color: #f85149; }
.dc-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
.dc button { height: 28px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); color: var(--muted); font: 500 12.5px/1 var(--font); cursor: pointer; }
.dc button:hover { color: var(--text); background: var(--surface-3); }
.dc button.primary, .dc .dc-yes { background: var(--accent); border-color: transparent; color: #fff; }
.dc button.quiet { background: transparent; border-color: transparent; }
.dc button:disabled { opacity: .5; cursor: default; }
.dc button:focus-visible, .dc-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.dc-confirm { margin-top: 2px; padding: 8px 10px; border-radius: 8px; background: rgba(210,153,34,.15); border: 1px solid rgba(210,153,34,.45); }
.dc-confirm p { margin: 0 0 8px; font-size: 12.5px; }
/* The first-run tip, beside the pin tool (violet, like everything that teaches) */
.tip { position: fixed; width: 260px; padding: 12px 14px; border-radius: 12px; background: var(--l2); color: #fff; box-shadow: 0 10px 30px rgba(0,0,0,.5);
  font: 13px/1.45 var(--font); pointer-events: auto; }
.tip[hidden] { display: none; }
.tip small { display: block; opacity: .8; font-size: 11px; margin-bottom: 2px; letter-spacing: .04em; }
.tip b { display: block; font-size: 14px; margin-bottom: 3px; }
.tip p { margin: 0; }
.tip::after { content: ""; position: absolute; top: 22px; width: 12px; height: 12px; background: var(--l2); transform: rotate(45deg); }
.tip.right::after { right: -6px; } .tip.left::after { left: -6px; }
.tip-foot { display: flex; justify-content: flex-end; margin-top: 10px; }
.tip-ok { border: 0; background: #fff; color: #3b2470; border-radius: 6px; padding: 4px 10px; font: 600 12px/1.3 var(--font); cursor: pointer; }
.tip-ok:hover { background: #efe7ff; }
.tip-ok:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }`;
  }
})();
