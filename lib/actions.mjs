// What can happen to a note. The extension knows no actions of its own: it shows the list the server
// gives it, which is the starter actions, marked available or not by what the connected session
// reported it can do (capabilities.json), plus the user's own actions (actions.json). Node built-ins only.
//
// An action: { id, title, description, edits, external, available, hint?, instruction?, custom? }
//   edits     "checkout" (changes the repo's working tree: one job per page at a time),
//             "worktree" (changes a git worktree: runs alongside anything), or "none"
//   external  true when the result leaves the machine (an issue, a ticket): the first one in a session
//             is confirmed by the user before it's sent
//   available whether the session can do it now; when false, `hint` says how to enable it
//
// capabilities.json, posted by the session when it connects (POST /api/capabilities):
//   { git: bool, gh: bool, trackers: [{ id, name }], at }

import { paths, readJson, writeJsonAtomic, nowIso } from './project.mjs';

export const AUTO = 'auto';

const STARTERS = [
  {
    id: 'answer',
    title: 'Answer',
    description: 'Reply on the thread. Reads the code and docs; changes nothing.',
    edits: 'none',
    external: false,
    needs: null,
  },
  {
    id: 'fix-now',
    title: 'Fix now',
    description: 'Change the code in your checkout; your dev server reloads. Undo puts it back.',
    edits: 'checkout',
    external: false,
    needs: null,
  },
  {
    id: 'fix-worktree',
    title: 'Fix in a worktree',
    description: 'Make the change on a new branch in its own worktree, with a preview, and merge when you like it.',
    edits: 'worktree',
    external: false,
    needs: 'git',
    hint: 'The repo needs to be a git repository.',
  },
  {
    id: 'github-issue',
    title: 'File a GitHub issue',
    description: 'Open an issue with the screenshot, the element and your notes.',
    edits: 'none',
    external: true,
    needs: 'gh',
    hint: 'Install the GitHub CLI and run `gh auth login`.',
  },
  {
    id: 'save',
    title: 'Save for later',
    description: 'Keep the note in your backlog, untouched.',
    edits: 'none',
    external: false,
    needs: null,
    local: true,
  },
];

/** The tracker action's id for a tracker the session reported: "tracker:jira". */
export const trackerActionId = (tracker) => `tracker:${tracker.id}`;

export const loadCapabilities = (dir) => readJson(paths(dir).capabilities, null);

export function saveCapabilities(dir, caps) {
  const trackers = Array.isArray(caps?.trackers)
    ? caps.trackers.filter((t) => t && /^[a-z0-9-]{1,40}$/.test(t.id)).map((t) => ({ id: t.id, name: String(t.name || t.id).slice(0, 60) }))
    : [];
  const clean = { git: !!caps?.git, gh: !!caps?.gh, trackers, at: nowIso() };
  writeJsonAtomic(paths(dir).capabilities, clean);
  return clean;
}

export function loadCustomActions(dir) {
  const raw = readJson(paths(dir).actions, { actions: [] });
  const list = Array.isArray(raw?.actions) ? raw.actions : [];
  return list
    .filter((a) => a && /^[a-z0-9-]{1,40}$/.test(a.id) && typeof a.instruction === 'string' && a.instruction.trim())
    .map((a) => ({
      id: `custom:${a.id}`,
      title: String(a.title || a.id).slice(0, 60),
      description: String(a.description || a.instruction).slice(0, 200),
      instruction: a.instruction.slice(0, 4000),
      edits: ['checkout', 'worktree', 'none'].includes(a.edits) ? a.edits : 'none',
      external: !!a.external,
      available: true,
      custom: true,
    }));
}

/**
 * Every action, for the panel's Send menu. Without capabilities (no session has connected yet), the
 * actions that need something are listed as unavailable, with "waiting for Claude" as the hint.
 */
export function listActions(dir) {
  const caps = loadCapabilities(dir);
  const out = [];
  for (const s of STARTERS) {
    const { needs, local: _local, ...a } = s;
    const available = !needs || (caps ? !!caps[needs] : false);
    out.push({ ...a, available, ...(available ? { hint: undefined } : { hint: caps ? s.hint : 'Waiting for Claude to connect and report what it can do.' }) });
  }
  const trackers = caps?.trackers || [];
  if (trackers.length) {
    for (const t of trackers)
      out.push({
        id: trackerActionId(t),
        title: `File in ${t.name}`,
        description: `Create a ${t.name} ticket with the screenshot, the element and your notes.`,
        edits: 'none',
        external: true,
        available: true,
      });
  } else {
    out.push({
      id: 'tracker',
      title: 'File in your tracker',
      description: 'Create a ticket in Jira, Linear, Asana or any tracker the session has an MCP for.',
      edits: 'none',
      external: true,
      available: false,
      hint: caps ? "Connect your tracker's MCP server to the Claude session, then reconnect." : 'Waiting for Claude to connect and report what it can do.',
    });
  }
  out.push(...loadCustomActions(dir));
  return out.map((a) => JSON.parse(JSON.stringify(a)));
}

/** The action with this id ("auto" lets Claude pick from the note's words), or null. */
export function findAction(dir, id) {
  if (id === AUTO)
    return {
      id: AUTO,
      title: 'Claude decides',
      description: 'Claude picks the action from your words, and says which it picked.',
      edits: 'checkout',
      external: false,
      available: true,
    };
  return listActions(dir).find((a) => a.id === id) || null;
}

/** Actions that are handled by the server alone, never sent to the session. */
export const isLocalAction = (id) => STARTERS.some((s) => s.id === id && s.local);
