// Managing threads: archiving and deleting a note, archiving and deleting the page conversation, and
// what a tab that still has a deleted note can't do.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { connectExtension, listener, local, note, run, served, SITE } from './helpers.mjs';

const PAGE = `${SITE}/manage`;

describe('managing threads', () => {
  let s, ext, L;
  before(async () => {
    s = await served();
    ext = await connectExtension(s);
    L = listener(s.dir, s.env);
    await L.next((l) => l.includes('connected to'));
  });
  after(async () => {
    await L.stop();
    await s.srv.close();
  });
  const getPage = async () => (await ext('GET', `/api/page?url=${encodeURIComponent(PAGE)}`)).body.page;

  it('archives a note and brings it back, keeping its thread', async () => {
    const n = note({ text: 'archive me' });
    await ext('PUT', '/api/page', { url: PAGE, notes: [n] });
    assert.equal((await ext('POST', `/api/notes/${n.id}/archive`)).status, 200);
    let got = (await getPage()).notes[0];
    assert.ok(got.archived, 'archived');
    // A tab saving the page carries the archiving along; it can't undo it.
    await ext('PUT', '/api/page', { url: PAGE, notes: [{ ...n, archived: undefined }] });
    assert.ok((await getPage()).notes[0].archived, 'still archived after the tab saves');
    assert.equal((await ext('POST', `/api/notes/${n.id}/unarchive`)).status, 200);
    got = (await getPage()).notes[0];
    assert.equal(got.archived, undefined);
  });

  it('deletes a note for good, even from a tab that still has it', async () => {
    const keep = note({ text: 'keep' });
    const del = note({ text: 'delete me' });
    await ext('PUT', '/api/page', { url: PAGE, notes: [keep, del] });
    assert.equal((await ext('POST', `/api/notes/${del.id}/delete`)).status, 200);
    let page = await getPage();
    assert.deepEqual(
      page.notes.map((x) => x.text),
      ['keep'],
    );
    assert.ok(page.deleted.includes(del.id));
    // The tab still has it and saves: it stays deleted.
    await ext('PUT', '/api/page', { url: PAGE, notes: [keep, del] });
    page = await getPage();
    assert.deepEqual(
      page.notes.map((x) => x.text),
      ['keep'],
    );
    assert.equal((await ext('POST', `/api/notes/${del.id}/delete`)).status, 404);
  });

  it("won't archive or delete a note while Claude is working on it", async () => {
    const n = note({ text: 'busy' });
    await ext('PUT', '/api/page', { url: PAGE, notes: [n] });
    const d = await ext('POST', '/api/dispatch', { action: 'answer', url: PAGE, noteIds: [n.id] });
    assert.equal((await ext('POST', `/api/notes/${n.id}/archive`)).status, 409);
    assert.equal((await ext('POST', `/api/notes/${n.id}/delete`)).status, 409);
    await L.next((l) => l.includes(d.body.job.id));
    await run('job.mjs', [s.dir, 'start', d.body.job.id], s.env);
    await run('job.mjs', [s.dir, 'done', d.body.job.id, '--summary', 'ok'], s.env);
    assert.equal((await ext('POST', `/api/notes/${n.id}/delete`)).status, 200, 'once it is done');
  });

  it('archives the page conversation and starts a fresh one, and deletes either', async () => {
    // A conversation, written as the server would have it.
    await ext('PUT', '/api/page', { url: PAGE, notes: [] });
    const { loadNotes, saveNotes } = await import('../lib/project.mjs');
    const notes = loadNotes(s.dir);
    notes.pages[PAGE].chat = {
      session: '11111111-2222-4333-8444-555555555555',
      messages: [
        { from: 'you', text: 'hi' },
        { from: 'claude', text: 'hello' },
      ],
    };
    saveNotes(s.dir, notes);
    assert.equal((await ext('POST', '/api/chat/archive', { url: PAGE })).status, 200);
    let page = await getPage();
    assert.deepEqual(page.chat.messages, []);
    assert.equal(page.chat.session, undefined, 'a new conversation');
    assert.equal(page.chatArchive.length, 1);
    assert.deepEqual(
      page.chatArchive[0].messages.map((m) => m.text),
      ['hi', 'hello'],
    );
    assert.equal((await ext('POST', '/api/chat/archive', { url: PAGE, archiveId: page.chatArchive[0].id })).status, 400);
    assert.equal((await ext('POST', '/api/chat/delete', { url: PAGE, archiveId: page.chatArchive[0].id })).status, 200);
    page = await getPage();
    assert.equal(page.chatArchive.length, 0);
    assert.equal((await ext('POST', '/api/chat/delete', { url: PAGE })).status, 200);
  });

  it('is refused to web pages, like every other route', async () => {
    const r = await local(s, 'GET', '/api/health');
    assert.equal(r.status, 200);
    const { req } = await import('./helpers.mjs');
    assert.equal((await req(s.port, 'POST', '/api/chat/delete', { headers: { origin: 'https://evil.example' }, body: { url: PAGE } })).status, 403);
  });
});
