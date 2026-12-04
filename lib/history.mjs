// Undo for jobs that change the checkout. Node built-ins and git.
//
// When a "Fix now" job starts, the server records a baseline: a commit of the working tree as it is
// (uncommitted changes included), built in a temporary index so nothing of the user's is touched.
// When the job is done, the files it changed are the ones that differ from the baseline now but didn't
// before, plus new untracked files. Their contents after the job are hashed, so Undo can refuse to put
// back a file that someone changed since.
//
// Undo restores each file from the baseline (or deletes it, if the job created it), only if it still
// matches the job's result. A repo that isn't a git repository has no undo.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

const git = (repo, args, opts = {}) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...opts });

export function isGitRepo(repo) {
  try {
    return git(repo, ['rev-parse', '--is-inside-work-tree']).trim() === 'true';
  } catch {
    return false;
  }
}

const lines = (s) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** Files that differ between the tree and a commit (tracked), plus untracked files. */
function dirty(repo, base) {
  const changed = base ? lines(git(repo, ['diff', '--name-only', base])) : [];
  const untracked = lines(git(repo, ['ls-files', '--others', '--exclude-standard']));
  return new Set([...changed, ...untracked]);
}

const hashFile = (f) => (existsSync(f) ? createHash('sha256').update(readFileSync(f)).digest('hex') : null);

function hasHead(repo) {
  try {
    git(repo, ['rev-parse', '--verify', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

/** The baseline before a job: { commit, dirty: [files differing from HEAD then] } or null without git. */
export function baseline(repo) {
  if (!isGitRepo(repo) || !hasHead(repo)) return null;
  // A commit of the working tree as it is (tracked files, uncommitted changes included), made through a
  // temporary index so the user's own index and stash are never touched.
  const index = join(tmpdir(), `annotate-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  let commit;
  try {
    git(repo, ['read-tree', 'HEAD'], { env });
    git(repo, ['add', '-u', '--', '.'], { env });
    const tree = git(repo, ['write-tree'], { env }).trim();
    commit = git(
      repo,
      [
        '-c',
        'user.name=annotate-for-coding-agents',
        '-c',
        'user.email=annotate-for-coding-agents@localhost',
        'commit-tree',
        tree,
        '-p',
        'HEAD',
        '-m',
        'annotate: before a job',
      ],
      { env },
    ).trim();
  } finally {
    rmSync(index, { force: true });
  }
  const before = {};
  for (const f of dirty(repo, 'HEAD')) before[f] = hashFile(join(repo, f));
  return { commit, before };
}

/** What a job changed since its baseline: [{ path, hash, created }]. */
export function changes(repo, base) {
  if (!base) return [];
  const out = [];
  for (const f of dirty(repo, base.commit)) {
    const now = hashFile(join(repo, f));
    // A file that was already dirty before the job, and is the same now, wasn't the job's.
    if (f in base.before && base.before[f] === now) continue;
    let created = false;
    try {
      git(repo, ['cat-file', '-e', `${base.commit}:${f}`]);
    } catch {
      created = true;
    }
    // An untracked file the user already had, which the job then changed: git has no copy to go back to.
    const lost = created && f in base.before;
    out.push({ path: f, hash: now, created: created && !lost, ...(lost ? { noUndo: true } : {}) });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * Put back what a job changed. Returns { restored: [paths], skipped: [{ path, why }] }.
 */
export function undo(repo, base, changed) {
  const restored = [];
  const skipped = [];
  for (const c of changed) {
    const f = resolve(repo, c.path);
    if (!f.startsWith(resolve(repo) + sep)) {
      skipped.push({ path: c.path, why: 'outside the repo' });
      continue;
    }
    if (c.noUndo) {
      skipped.push({ path: c.path, why: 'it was an untracked file before the job, so there is no copy to go back to' });
      continue;
    }
    if (hashFile(f) !== c.hash) {
      skipped.push({ path: c.path, why: 'changed since the job finished' });
      continue;
    }
    if (c.created) rmSync(f, { force: true });
    else {
      const content = execFileSync('git', ['show', `${base.commit}:${c.path}`], { cwd: repo, maxBuffer: 64 * 1024 * 1024 });
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, content);
    }
    restored.push(c.path);
  }
  return { restored, skipped };
}

/** The branch the checkout is on, or null (not git, or a detached HEAD). */
export function currentBranch(repo) {
  try {
    return git(repo, ['branch', '--show-current']).trim() || null;
  } catch {
    return null;
  }
}
