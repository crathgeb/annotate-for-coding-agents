// The Done card: what a note's finished job did, and what you can do next (Refresh page, Commit and open
// a PR, Merge it, Undo…). One set of rules for the side panel and the note's box on the page, which each
// draw it their own way.
//
// A classic script (content scripts can't be modules): it defines globalThis.VibeAnnotateDone. The panel
// loads it with a <script> tag before panel.js.
(function () {
  const ACTIVE = ['queued', 'offered', 'running'];

  /** The order follow-up buttons come in, after Refresh page and before Undo. */
  const ORDER = ['pr', 'merge-pr', 'preview', 'merge', 'discard'];
  const LABEL = { pr: 'Commit and open a PR', 'merge-pr': 'Merge it', preview: 'Preview', merge: 'Merge branch', discard: 'Discard' };
  const WORKING = {
    pr: 'Committing and opening a PR…',
    'merge-pr': 'Merging…',
    merge: 'Merging…',
    discard: 'Throwing the branch away…',
    preview: 'Starting a preview…',
  };

  const changed = (j) => (j.changes?.length ? j.changes.map((c) => c.path) : j.files || []);
  const num = (link, kind) => (new RegExp(`/${kind}/(\\d+)`).exec(link || '') || [])[1];

  /** The card's ✓ title, its link, and the files line, by what kind of job it was. Null: no card. */
  function heading(job) {
    const files = changed(job);
    const a = job.action;
    if (a === 'fix-now' || a === 'auto') {
      if (job.undone) return { title: 'Change undone', undone: true };
      if (files.length) return { title: 'Changed on your site', files };
      if (job.link) return filed(job);
      return a === 'fix-now' ? { title: 'Done' } : null;
    }
    if (a === 'fix-worktree') return { title: job.branch ? `Ready on branch ${job.branch}` : 'Ready on a branch' };
    if (a === 'pr')
      return {
        title: 'Pull request opened',
        link: job.link,
        linkText: num(job.link, 'pull') ? `Open PR #${num(job.link, 'pull')} ↗` : 'Open the pull request ↗',
      };
    if (a === 'merge-pr') return { title: job.base ? `Merged into ${job.base}` : 'Merged' };
    if (a === 'merge') return { title: 'Merged' };
    if (a === 'discard') return { title: 'Branch thrown away' };
    if (a === 'github-issue' || a === 'tracker' || a.startsWith('tracker:')) return filed(job);
    if (a.startsWith('custom:')) return { title: 'Done', ...(job.link ? { link: job.link, linkText: 'Open ↗' } : {}) };
    return null; // an answer, saved for later, a preview on its own
  }

  function filed(job) {
    const n = num(job.link, 'issues');
    return { title: 'Filed', link: job.link, linkText: job.link ? (n ? `Open issue #${n} ↗` : 'Open ticket ↗') : '' };
  }

  /**
   * The Done card for a note, from all the jobs: about its latest job, or, while a follow-up on it runs
   * or after one failed, about the job it follows up (with what's going on, or the error). Null when
   * the note's latest job isn't a finished one worth a card.
   *   { job, title, files?, link?, linkText?, summary, buttons: [{ id, label, style, followup?, url?, confirm? }],
   *     working: string|null, queued: bool, error: string|null, undone? }
   * A button's id is refresh, undo, open-preview or a follow-up id; `confirm` (Merge it) asks first.
   */
  function card(jobs, noteId) {
    const mine = (jobs || []).filter((j) => j.noteIds?.includes(noteId));
    const last = mine[mine.length - 1];
    if (!last) return null;
    const byId = (id) => jobs.find((j) => j.id === id);
    let job = last;
    let working = null;
    let queued = false;
    let error = null;
    if (last.parent && last.status !== 'done') {
      job = byId(last.parent);
      if (ACTIVE.includes(last.status)) {
        working = WORKING[last.action] || `${last.actionTitle || 'Working'}…`;
        queued = last.status !== 'running';
      } else if (last.status === 'failed') error = last.error || `${last.actionTitle || 'That'} didn’t work`;
    }
    // A preview belongs on its branch's card, as Open preview.
    if (job?.parent && job.action === 'preview') job = byId(job.parent);
    if (!job || job.status !== 'done') return null;
    const head = heading(job);
    if (!head) return null;

    const buttons = [];
    if (!working) {
      const refresh = !job.undone && (job.refresh || (job.action === 'pr' && job.source === 'checkout') || job.action === 'merge-pr');
      if (refresh) buttons.push({ id: 'refresh', label: 'Refresh page', style: job.refresh ? 'primary' : 'outline' });
      const preview = [...jobs].reverse().find((j) => j.parent === job.id && j.preview)?.preview;
      for (const id of ORDER) {
        if (!(job.followups || []).includes(id)) continue;
        if (id === 'preview' && preview) buttons.push({ id: 'open-preview', label: 'Open preview', style: 'outline', url: preview });
        else
          buttons.push({
            id,
            label: LABEL[id],
            style: id === 'discard' ? 'quiet' : 'outline',
            followup: id,
            ...(id === 'merge-pr' ? { confirm: { text: `Merge this pull request into ${job.base || 'its base branch'}?`, yes: 'Merge' } } : {}),
          });
      }
      if (job.canUndo) buttons.push({ id: 'undo', label: 'Undo', style: 'outline' });
      // One primary: Refresh page when the page shows the change now, else the first step on.
      if (!buttons.some((b) => b.style === 'primary')) {
        const first = buttons.find((b) => b.followup && b.id !== 'discard');
        if (first) first.style = 'primary';
      }
    }
    return { job, jobs, ...head, summary: job.summary || '', buttons, working, queued, error };
  }

  /**
   * Where the card goes in the conversation, and whether the conversation has moved on past it.
   * It sits right after the last message about its job (or any job in its chain of follow-ups), else where
   * the job finished. Once you've written anything after that point, the card is a record: what was done,
   * no buttons (you answered in your own words; Claude's reply carries on from there). A follow-up that's
   * running keeps it live.
   * @returns {{ index: number, answered: boolean }} index: insert before thread[index]
   */
  function place(c, thread = []) {
    const chain = new Set([c.job.id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const j of c.jobs || []) if (j.parent && chain.has(j.parent) && !chain.has(j.id)) (chain.add(j.id), (grew = true));
    }
    let index = -1;
    thread.forEach((m, i) => m.job && chain.has(m.job) && (index = i));
    if (index < 0) {
      const at = c.job.doneAt || c.job.finishedAt || '';
      index = at ? thread.findIndex((m) => (m.at || '') > at) - 1 : thread.length - 1;
      if (index < -1 || (at && thread.every((m) => (m.at || '') <= at))) index = thread.length - 1;
    }
    index += 1;
    const answered = !c.working && thread.slice(index).some((m) => m.from === 'you');
    return { index, answered };
  }

  /** The conversation's items in order, with the card placed: [...messages, card, ...messages]. */
  function weave(thread, c, mk, mkCard) {
    const items = thread.map(mk);
    if (!c) return items;
    const { index, answered } = place(c, thread);
    items.splice(index, 0, mkCard(answered ? { ...c, buttons: [], answered: true } : c));
    return items;
  }

  globalThis.VibeAnnotateDone = { card, changed, place, weave };
})();
