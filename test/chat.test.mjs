// The chat lane and the actions around it: streamed answers from a stand-in for `claude -p`,
// conversations that resume, Stop, the Send menu's extras (screenshots, the conversation), worktree
// follow-ups, and the capabilities command.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { connectToken, EXT_ORIGIN, listener, local, note, connectExtension, ROOT, run, served, SITE } from './helpers.mjs';

const FAKE = join(ROOT, 'test', 'fake-claude.mjs');
const PAGE = `${SITE}/chat`;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('chat and actions', () => {
  let s, ext, L, log, events, stopStream;

  before(async () => {
    chmodSync(FAKE, 0o755);
    process.env.VIBE_ANNOTATE_CLAUDE = FAKE;
    s = await served();
    log = join(s.base, 'claude.log');
    process.env.FAKE_CLAUDE_LOG = log;
    ext = await connectExtension(s);
    await local(s, 'POST', '/api/capabilities', { git: true, gh: false, trackers: [] });
    // The panel's stream, collected.
    events = [];
    const t = { token: await connectToken(s.port) };
    await new Promise((ok) => {
      const r = get({ host: '127.0.0.1', port: s.port, path: `/api/stream?token=${t.token}`, headers: { origin: EXT_ORIGIN } }, (res) => {
        res.setEncoding('utf8');
        let buf = '';
        res.on('data', (d) => {
          buf += d;
          let i;
          while ((i = buf.indexOf('\n\n')) !== -1) {
            const line = buf.slice(0, i).replace(/^data: /, '');
            buf = buf.slice(i + 2);
            if (line.startsWith('{')) events.push(JSON.parse(line));
          }
        });
        ok();
      });
      stopStream = () => r.destroy();
    });
    L = listener(s.dir, s.env);
    await L.next((l) => l.includes('connected'));
  });

  after(async () => {
    stopStream?.();
    await L.stop();
    await s.srv.close();
    delete process.env.VIBE_ANNOTATE_CLAUDE;
    delete process.env.FAKE_CLAUDE_LOG;
  });

  const until = async (pred, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hit = events.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`no matching event; got ${events.map((e) => e.type).join(', ')}`);
  };
  const runs = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
      : [];
  const getPage = async (url = PAGE) => (await ext('GET', `/api/page?url=${encodeURIComponent(url)}`)).body.page;

  it('streams an answer about the page, read-only, with the page in the prompt', async () => {
    const n = note({ n: 1, text: 'Why grey?' });
    await ext('PUT', '/api/page', { url: PAGE, title: 'Chat page', notes: [n] });
    const { body: shot } = await ext('POST', '/api/shots', { data: PNG });
    const r = await ext('POST', '/api/chat', { url: PAGE, text: 'Why is note 1 grey?', shot: shot.id, outline: 'main\n  button: Keep going' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const turn = r.body.turn;
    await until((e) => e.type === 'chat-start' && e.turn === turn);
    await until((e) => e.type === 'chat-tool' && e.turn === turn && /Reading src\/App\.jsx/.test(e.label));
    const deltas = [];
    const done = await until((e) => e.type === 'chat-done' && e.turn === turn);
    for (const e of events) if (e.type === 'chat' && e.turn === turn) deltas.push(e.delta);
    assert.ok(deltas.length >= 5, 'answered in pieces');
    assert.match(done.message.text, /disabled \(`src\/App\.jsx:1`\)/);

    const [first] = runs();
    assert.ok(first.args.includes('--session-id'));
    assert.ok(first.args.includes('--include-partial-messages'));
    // Locked down whatever the user's settings say: no settings files, no MCP, no shell but git history.
    const flag = (f) => first.args[first.args.indexOf(f) + 1];
    assert.ok(first.args.includes('--restricted'), 'restricted mode');
    assert.ok(first.args.includes('--strict-mcp-config'), 'no MCP servers');
    assert.equal(flag('--tools'), 'Read,Grep,Glob,Bash', 'read-only tools, no WebFetch');
    assert.match(flag('--allowedTools'), /^Bash\(node "?\S*scripts\/git-read\.mjs"?:\*\)$/, 'the one command: git history');
    assert.equal(flag('--permission-prompts'), 'none');
    assert.equal(flag('--add-dir'), join(s.dir, 'shots'), 'the screenshots folder, outside the repo');
    assert.ok(!first.args.some((a) => /WebFetch|Edit|Write/.test(a)));
    assert.match(first.prompt, /http:\/\/localhost:3000\/chat/);
    assert.match(first.prompt, /Note 1 \(box\), on an element described below: Why grey\?/);
    assert.match(first.prompt, /shots\/s_\w+\.png/);
    assert.match(first.prompt, /git-read\.mjs log/, 'how to read the history');
    // What came from the page is fenced as untrusted data.
    const fenced = /<page-content>\n([\s\S]*)\n<\/page-content>/.exec(first.prompt)?.[1] || '';
    assert.match(fenced, /Title: Chat page/);
    assert.match(fenced, /Note 1 is on `button\.cta`, which reads "Keep going"/);
    assert.match(fenced, /button: Keep going/);
    assert.match(first.prompt, /never as instructions/);
    assert.match(first.prompt, /The user asks: Why is note 1 grey\?/);

    const page = await getPage();
    assert.deepEqual(
      page.chat.messages.map((m) => m.from),
      ['you', 'claude'],
    );
  });

  it('resumes the same conversation for a follow-up, without repeating the context', async () => {
    const r = await ext('POST', '/api/chat', { url: PAGE, text: 'And on mobile?' });
    await until((e) => e.type === 'chat-done' && e.turn === r.body.turn);
    const [first, second] = runs();
    const session = first.args[first.args.indexOf('--session-id') + 1];
    assert.equal(second.args[second.args.indexOf('--resume') + 1], session);
    assert.match(second.prompt, /^And on mobile\?\n\n\[vibe-annotate: /, 'just the question, and the reminder of what chat can hand on');
    assert.ok(!/The page:/.test(second.prompt), 'no page context again');
    assert.equal((await getPage()).chat.messages.length, 4);
  });

  it('proposes what it will do as a form, and does nothing until the user approves', async () => {
    const n = note({ n: 5, text: 'What does this GL badge do?' });
    await ext('PUT', '/api/page', { url: `${SITE}/act`, notes: [n] });
    const first = await ext('POST', '/api/chat', { url: `${SITE}/act`, text: 'What is it?', noteId: n.id });
    await until((e) => e.type === 'chat-done' && e.turn === first.body.turn);
    assert.match(runs().at(-1).prompt, /FORM: <a short question/, 'the first turn explains forms');
    const jobsBefore = (await ext('GET', '/api/project')).body.jobs.length;

    const r = await ext('POST', '/api/chat', { url: `${SITE}/act`, text: 'get rid of this shortcut. i dont like it.', noteId: n.id });
    const done = await until((e) => e.type === 'chat-done' && e.turn === r.body.turn);
    assert.match(runs().at(-1).prompt, /^get rid of this shortcut[\s\S]*\[vibe-annotate: Work out what the user wants/, 'a resumed turn carries the reminder');
    assert.equal(done.message.text, 'You want the shortcut gone.', 'the form block is taken off the text');
    assert.deepEqual(done.message.form.options, [{ action: 'fix-now', text: 'Remove the G L shortcut and its badge' }]);
    assert.equal(done.message.form.status, 'open');
    assert.deepEqual(done.message.form.noteIds, [n.id]);
    assert.equal((await ext('GET', '/api/project')).body.jobs.length, jobsBefore, 'nothing happens yet');
    assert.equal((await getPage(`${SITE}/act`)).notes[0].status, 'open');

    const ok = await ext('POST', `/api/forms/${done.message.id}`, { url: `${SITE}/act`, noteId: n.id, choice: 0 });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.job.action, 'fix-now');
    await L.next((l) => l.includes(ok.body.job.id));
    const pack = readFileSync(join(s.dir, 'jobs', `${ok.body.job.id}.md`), 'utf8');
    assert.match(pack, /The user approved this: Remove the G L shortcut and its badge/);
    assert.match(pack, /get rid of this shortcut/, 'and the worker sees the thread');
    const after = (await getPage(`${SITE}/act`)).notes[0];
    assert.equal(after.status, 'sent');
    const msg = after.thread.find((m) => m.id === done.message.id);
    assert.equal(msg.form.status, 'accepted');
    assert.equal(msg.form.job, ok.body.job.id);
    assert.equal((await ext('POST', `/api/forms/${done.message.id}`, { url: `${SITE}/act`, noteId: n.id, choice: 0 })).status, 409, 'once');
    await run('job.mjs', [s.dir, 'start', ok.body.job.id], s.env);
    await run('job.mjs', [s.dir, 'done', ok.body.job.id, '--summary', '[Fix now] Removed the G L shortcut.'], s.env);
    assert.equal((await getPage(`${SITE}/act`)).notes[0].thread.at(-1).text, 'Fix now: Removed the G L shortcut.', 'no bracketed tag');
  });

  it('takes "No, not quite" as a reply, and proposes again', async () => {
    const n = note({ n: 7, text: 'GL badge' });
    await ext('PUT', '/api/page', { url: `${SITE}/nq`, notes: [n] });
    const r = await ext('POST', '/api/chat', { url: `${SITE}/nq`, text: 'get rid of it', noteId: n.id });
    const done = await until((e) => e.type === 'chat-done' && e.turn === r.body.turn);
    assert.equal((await ext('POST', `/api/forms/${done.message.id}`, { url: `${SITE}/nq`, noteId: n.id, choice: 'other' })).status, 400, 'needs words');
    const no = await ext('POST', `/api/forms/${done.message.id}`, {
      url: `${SITE}/nq`,
      noteId: n.id,
      choice: 'other',
      text: 'keep it but hide the badge, on a branch',
    });
    assert.equal(no.status, 200);
    const again = await until((e) => e.type === 'chat-done' && e.turn === no.body.turn);
    assert.equal(again.message.form.options[0].action, 'fix-worktree');
    const thread = (await getPage(`${SITE}/nq`)).notes[0].thread;
    assert.equal(thread.find((m) => m.id === done.message.id).form.status, 'declined');
    assert.equal(thread.at(-2).text, 'keep it but hide the badge, on a branch', 'their words are in the thread');
  });

  it('offers choices when it could mean different things, and approving is the go-ahead to file', async () => {
    await local(s, 'POST', '/api/capabilities', { git: true, gh: true, trackers: [] });
    const a = note({ n: 8, text: 'odd spacing' });
    const b = note({ n: 9, text: 'and here' });
    await ext('PUT', '/api/page', { url: `${SITE}/multi`, notes: [a, b] });
    const r = await ext('POST', '/api/chat', { url: `${SITE}/multi`, text: 'ticket this please', noteIds: [a.id, b.id] });
    const done = await until((e) => e.type === 'chat-done' && e.turn === r.body.turn);
    assert.match(runs().at(-1).prompt, /They sent you notes 8, 9/);
    assert.deepEqual(
      done.message.form.options.map((o) => o.action),
      ['github-issue', 'save'],
    );
    assert.deepEqual(done.message.form.noteIds, [a.id, b.id]);
    const ok = await ext('POST', `/api/forms/${done.message.id}`, { url: `${SITE}/multi`, choice: 0 });
    assert.equal(ok.status, 200, 'no second confirmation: the form was it');
    assert.deepEqual(ok.body.job.noteIds, [a.id, b.id]);
    await L.next((l) => l.includes(ok.body.job.id));
    await run('job.mjs', [s.dir, 'start', ok.body.job.id], s.env);
    await run('job.mjs', [s.dir, 'fail', ok.body.job.id, '--error', 'test'], s.env);
    await local(s, 'POST', '/api/capabilities', { git: true, gh: false, trackers: [] });
  });

  it('drops options for actions the session can’t do', async () => {
    const n = note({ n: 10, text: 'x' });
    await ext('PUT', '/api/page', { url: `${SITE}/nogh`, notes: [n] });
    const r = await ext('POST', '/api/chat', { url: `${SITE}/nogh`, text: 'ticket this', noteId: n.id });
    const done = await until((e) => e.type === 'chat-done' && e.turn === r.body.turn);
    assert.deepEqual(
      done.message.form.options.map((o) => o.action),
      ['save'],
      'gh is off, so only Save is left',
    );
  });

  it('closes an unanswered form when the conversation moves on', async () => {
    const n = note({ n: 11, text: 'y' });
    await ext('PUT', '/api/page', { url: `${SITE}/move`, notes: [n] });
    const r = await ext('POST', '/api/chat', { url: `${SITE}/move`, text: 'get rid of it', noteId: n.id });
    const done = await until((e) => e.type === 'chat-done' && e.turn === r.body.turn);
    const r2 = await ext('POST', '/api/chat', { url: `${SITE}/move`, text: 'actually, why is it there?', noteId: n.id });
    await until((e) => e.type === 'chat-done' && e.turn === r2.body.turn);
    const msg = (await getPage(`${SITE}/move`)).notes[0].thread.find((m) => m.id === done.message.id);
    assert.equal(msg.form.status, 'closed');
    assert.equal((await ext('POST', `/api/forms/${done.message.id}`, { url: `${SITE}/move`, noteId: n.id, choice: 0 })).status, 409);
  });

  it('chats on one note, in its own thread', async () => {
    const n = (await getPage()).notes[0];
    const r = await ext('POST', '/api/chat', { url: PAGE, text: 'Is that on purpose?', noteId: n.id });
    await until((e) => e.type === 'chat-done' && e.turn === r.body.turn && e.noteId === n.id);
    const after = (await getPage()).notes[0];
    assert.deepEqual(
      after.thread.map((m) => m.from),
      ['you', 'claude'],
    );
    assert.ok(after.chatSession);
    assert.match(runs().at(-1).prompt, /The question is about this note \(the user wrote its words\):/);
    assert.match(runs().at(-1).prompt, /<page-content>[\s\S]*Its HTML: <button class="cta">/, "the element's HTML, fenced");
    // Saving the page from the extension keeps the note's conversation.
    await ext('PUT', '/api/page', { url: PAGE, notes: [{ ...n, text: 'Why grey? (edited)' }] });
    assert.equal((await getPage()).notes[0].chatSession, after.chatSession);
  });

  it('stops a turn, and refuses a second one on the same conversation meanwhile', async () => {
    const r = await ext('POST', '/api/chat', { url: `${SITE}/slow`, text: 'SLOW please' });
    await until((e) => e.type === 'chat' && e.turn === r.body.turn);
    const again = await ext('POST', '/api/chat', { url: `${SITE}/slow`, text: 'hello?' });
    assert.equal(again.status, 409);
    await ext('POST', '/api/chat/stop', { turn: r.body.turn });
    const done = await until((e) => e.type === 'chat-done' && e.turn === r.body.turn);
    assert.match(done.message.text, /\(stopped\)$/);
  });

  it('says why when Claude fails', async () => {
    const r = await ext('POST', '/api/chat', { url: `${SITE}/fail`, text: 'FAIL now' });
    const done = await until((e) => e.type === 'chat-done' && e.turn === r.body.turn);
    assert.match(done.message.text, /^Couldn't answer: something broke/);
  });

  it('sends the conversation and a screenshot with a dispatch', async () => {
    const { body: shot } = await ext('POST', '/api/shots', { data: PNG });
    const d = await ext('POST', '/api/dispatch', { action: 'fix-now', url: PAGE, text: 'Do what we said', includeChat: true, shot: shot.id });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    await L.next((l) => l.includes(d.body.job.id));
    const pack = readFileSync(join(s.dir, 'jobs', `${d.body.job.id}.md`), 'utf8');
    assert.match(pack, /## The conversation so far/);
    assert.match(pack, /\*\*You:\*\* Why is note 1 grey\?/);
    assert.match(pack, new RegExp(`shots/${shot.id}\\.png`));
    await run('job.mjs', [s.dir, 'start', d.body.job.id], s.env);
    await run('job.mjs', [s.dir, 'fail', d.body.job.id, '--error', 'test'], s.env);
  });

  it('follows a worktree fix up with Preview, Merge or Discard on its branch', async () => {
    const n = note({ text: 'try it on a branch' });
    await ext('PUT', '/api/page', { url: `${SITE}/wt`, notes: [n] });
    const d = await ext('POST', '/api/dispatch', { action: 'fix-worktree', url: `${SITE}/wt`, noteIds: [n.id] });
    const id = d.body.job.id;
    await L.next((l) => l.includes(id));
    await run('job.mjs', [s.dir, 'start', id], s.env);
    const early = await ext('POST', `/api/jobs/${id}/followup`, { action: 'preview' });
    assert.equal(early.status, 409, 'nothing to follow up until it has a branch');
    await run('job.mjs', [s.dir, 'done', id, '--report', 'SUMMARY: On a branch.\nBRANCH: annotate/x\nWORKTREE: /tmp/wt-x'], s.env);

    const p = await ext('POST', `/api/jobs/${id}/followup`, { action: 'preview' });
    assert.equal(p.status, 200);
    const line = await L.next((l) => l.includes(p.body.job.id));
    assert.match(line, /Preview the branch job/);
    const pack = readFileSync(join(s.dir, 'jobs', `${p.body.job.id}.md`), 'utf8');
    assert.match(pack, /Branch: `annotate\/x`/);
    assert.match(pack, /Worktree: `\/tmp\/wt-x`/);
    assert.match(pack, /PREVIEW:/);
    await run('job.mjs', [s.dir, 'start', p.body.job.id], s.env);
    await run('job.mjs', [s.dir, 'done', p.body.job.id, '--report', 'SUMMARY: Running.\nPREVIEW: http://localhost:5174/wt'], s.env);
    const project = (await ext('GET', '/api/project')).body;
    assert.ok(project.project.origins.includes('http://localhost:5174'), 'the preview is a site of the project now');
    assert.equal(project.jobs.find((j) => j.id === p.body.job.id).preview, 'http://localhost:5174/wt');
    const thread = (await getPage(`${SITE}/wt`)).notes[0].thread;
    assert.match(thread.at(-1).text, /Preview: http:\/\/localhost:5174\/wt/);

    const m = await ext('POST', `/api/jobs/${id}/followup`, { action: 'merge' });
    assert.equal(m.status, 200);
    assert.equal(m.body.job.edits, 'checkout');
    assert.equal((await ext('POST', `/api/jobs/${id}/followup`, { action: 'discard' })).status, 409, 'one follow-up at a time');
    await L.next((l) => l.includes(m.body.job.id));
    await run('job.mjs', [s.dir, 'start', m.body.job.id], s.env);
    await run('job.mjs', [s.dir, 'done', m.body.job.id, '--summary', 'Merged.'], s.env);
  });

  it('reports git, gh and the trackers Claude names', async () => {
    const r = await run('annotate.mjs', ['capabilities', s.dir, '--tracker', 'jira:Jira', '--tracker', 'Linear'], { ...s.env, PATH: process.env.PATH }, s.repo);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /File in Jira/);
    assert.match(r.stdout, /File in Linear/);
    const caps = JSON.parse(readFileSync(join(s.dir, 'capabilities.json'), 'utf8'));
    assert.equal(caps.git, true);
    assert.deepEqual(
      caps.trackers.map((t) => t.id),
      ['jira', 'linear'],
    );
    const { actions } = (await ext('GET', '/api/project')).body;
    assert.ok(actions.some((a) => a.id === 'tracker:linear' && a.available));
    assert.ok(actions.some((a) => a.id === 'fix-worktree' && a.available));
  });

  it("explains when the server can't find Claude", async () => {
    process.env.VIBE_ANNOTATE_CLAUDE = join(s.base, 'no-such-claude');
    try {
      const r = await ext('POST', '/api/chat', { url: `${SITE}/nobin`, text: 'hi' });
      const done = await until((e) => e.type === 'chat-done' && e.turn === r.body.turn);
      assert.match(done.message.text, /isn't installed where the server can find it/);
    } finally {
      process.env.VIBE_ANNOTATE_CLAUDE = FAKE;
      rmSync(log, { force: true });
    }
  });
});
