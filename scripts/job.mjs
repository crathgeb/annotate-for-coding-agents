#!/usr/bin/env node
// Claim, report and close jobs. Node built-ins only.
//
//   node job.mjs <project> start <id>
//   node job.mjs <project> say <id> (--text "<one line>" | --file <path>)
//   node job.mjs <project> done <id> (--report - | --report "<the worker's last lines>" | --summary "…" [--link URL]… [--branch B] [--base B] [--worktree PATH] [--preview URL] [--files a,b])
//   node job.mjs <project> fail <id> --error (- | "<why>")
//   node job.mjs <project> undo <id>
//   node job.mjs <project> list
//
// --report takes the worker's closing lines as they are (SUMMARY:, LINK:, BRANCH:, BASE:, WORKTREE:,
// FILES:, PREVIEW: or FAILED:) and sends them as fields; a FAILED: line fails the job instead.
// `--report -` (and `--error -`) reads them from stdin. That's how the session passes a worker's words on:
// in a quoted heredoc (<<'VIBE_REPORT'), the shell reads nothing in them, so `$(…)` in a summary stays text.

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { call, findServer } from '../lib/client.mjs';
import { loadJobs } from '../lib/jobs.mjs';
import { resolveProject } from '../lib/project.mjs';
import { parseReport } from '../lib/report.mjs';

function usage(msg) {
  if (msg) console.error(`job: ${msg}`);
  console.error(
    'usage: node job.mjs <project> start|say|done|fail|undo <id> [options]\n       node job.mjs <project> list\n' +
      '  say:  --text TEXT | --file PATH | --text - (stdin)\n  done: --report - (stdin) | --report TEXT | --summary TEXT [--link URL]... [--branch B] [--base B] [--worktree PATH] [--files a,b]\n  fail: --error TEXT | --error - (stdin)',
  );
  process.exit(2);
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      text: { type: 'string' },
      file: { type: 'string' },
      report: { type: 'string' },
      summary: { type: 'string' },
      link: { type: 'string', multiple: true },
      branch: { type: 'string' },
      base: { type: 'string' },
      worktree: { type: 'string' },
      preview: { type: 'string' },
      files: { type: 'string' },
      error: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (err) {
  usage(err.message);
}
const { values: o, positionals } = parsed;
if (o.help) usage();
const [projectArg, verb, id] = positionals;
if (!projectArg || !verb) usage();
let dir;
try {
  dir = resolveProject(projectArg);
} catch (err) {
  usage(err.message);
}

if (verb === 'list') {
  for (const j of loadJobs(dir))
    console.log(`${j.id}  ${j.status.padEnd(8)} ${j.actionTitle.padEnd(20)} ${j.url}${j.summary ? `  — ${j.summary}` : ''}${j.error ? `  — ${j.error}` : ''}`);
  process.exit(0);
}
if (!['start', 'say', 'done', 'fail', 'undo'].includes(verb)) usage(`unknown command "${verb}"`);
if (!id) usage('which job?');

const stdin = () => readFileSync(0, 'utf8');
if (o.report === '-') o.report = stdin();
if (o.error === '-') o.error = stdin().trim();
if (o.text === '-') o.text = stdin();

let action = verb;
let payload = {};
if (verb === 'say') {
  const text = o.file ? readFileSync(o.file, 'utf8') : o.text;
  if (!text || !text.trim()) usage('say what? --text or --file');
  payload = { text };
} else if (verb === 'done') {
  const r = o.report
    ? parseReport(o.report)
    : {
        summary: o.summary,
        links: o.link || [],
        branch: o.branch,
        base: o.base,
        worktree: o.worktree,
        preview: o.preview,
        files: o.files ? o.files.split(',').map((s) => s.trim()) : [],
      };
  if (r.failed) {
    action = 'fail';
    payload = { error: r.failed };
  } else {
    if (!r.summary) usage('done needs a summary (--summary, or a SUMMARY: line in --report)');
    payload = r;
  }
} else if (verb === 'fail') {
  payload = { error: o.error || 'failed' };
}

const port = await findServer(dir);
if (!port) {
  console.error('job: no server is running for this project (start it with annotate.mjs serve)');
  process.exit(1);
}
const path = action === 'undo' ? `/api/jobs/${id}/undo` : `/api/jobs/${id}/${action}`;
const { status, body } = await call(port, dir, 'POST', path, payload).catch((e) => ({ status: 0, body: { error: e.message } }));
if (status !== 200) {
  console.error(`job: ${body?.error || `the server said ${status}`}`);
  process.exit(1);
}
if (action === 'undo') console.log(`job: ${id} undone: restored ${body.restored.length}, kept ${body.skipped.length}`);
else if (action === 'say') console.log(`job: posted to the user's note (${id} is still ${body.job.status})`);
else console.log(`job: ${id} is ${body.job.status}${body.job.summary && action === 'done' ? `: ${body.job.summary}` : ''}`);
