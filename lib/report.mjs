// A worker's closing lines (SUMMARY:, LINK:, BRANCH:, BASE:, WORKTREE:, FILES:, PREVIEW:, FAILED:) as the fields `job.mjs done` sends.

/** Parse a worker's closing lines into the fields `done` takes. */
export function parseReport(text) {
  const out = { links: [], files: [] };
  for (const raw of String(text).split('\n')) {
    const m = /^\s*(SUMMARY|LINK|BRANCH|BASE|WORKTREE|FILES|PREVIEW|FAILED):\s*(.*)$/.exec(raw);
    if (!m) continue;
    const [, k, v] = m;
    if (k === 'SUMMARY') out.summary = v.trim();
    else if (k === 'LINK') out.links.push(v.trim());
    else if (k === 'BRANCH') out.branch = v.trim();
    else if (k === 'BASE') out.base = v.trim();
    else if (k === 'WORKTREE') out.worktree = v.trim();
    else if (k === 'FILES')
      out.files.push(
        ...v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
    else if (k === 'PREVIEW') out.preview = v.trim();
    else if (k === 'FAILED') out.failed = v.trim();
  }
  return out;
}
