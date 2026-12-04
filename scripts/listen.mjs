#!/usr/bin/env node
// The link between a Claude Code session and a project's server. Node built-ins only.
//
//   node listen.mjs [project] [--port N]
//       Connects to the project's server and prints one line per event: once when connected, then one
//       per job the user dispatches from the browser. Meant for Claude Code's Monitor tool: each line
//       wakes Claude with the job. Reconnects if the server restarts; exits after ~30 s with no server.
//
//   node listen.mjs [project] --state <idle|working|ready|error> [--message "…"]
//       Tells the extension's panel what Claude is doing.
//
// [project] is the project folder or repo name; by default, the repo this runs in.

import { get } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { authHeaders, call, findServer, HOST } from '../lib/client.mjs';
import { env, loadProject, resolveProject } from '../lib/project.mjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const RETRY_MS = Number(env('LISTEN_RETRY_MS')) || 2000;
const GIVE_UP_AFTER = 15;

function usage(msg) {
  if (msg) console.error(`listen: ${msg}`);
  console.error('usage: node listen.mjs [project] [--port N]\n       node listen.mjs [project] --state <idle|working|ready|error> [--message TEXT]');
  process.exit(2);
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: { port: { type: 'string' }, state: { type: 'string' }, message: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
} catch (err) {
  usage(err.message);
}
const {
  values: o,
  positionals: [projectArg],
} = parsed;
if (o.help) usage();
let dir;
try {
  dir = resolveProject(projectArg);
} catch (err) {
  usage(err.message);
}
const port = o.port ? Number(o.port) : null;
const name = loadProject(dir)?.name || projectArg;

if (o.state) {
  const p = await findServer(dir, { port });
  if (!p) {
    console.error(`listen: no server is serving "${name}" (start it with annotate.mjs serve)`);
    process.exit(1);
  }
  const { status, body } = await call(p, dir, 'POST', '/api/claude/state', { phase: o.state, message: o.message || '' }).catch((e) => ({
    status: 0,
    body: { error: e.message },
  }));
  if (status === 200) console.log(`vibe-annotate: told the panel that Claude is ${o.state}${o.message ? `: ${o.message}` : ''}`);
  else console.error(`listen: the server refused (${status}: ${body?.error || body})`);
  process.exit(status === 200 ? 0 : 1);
}

const oneLine = (s, n = 200) => {
  const t = String(s || '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function describe(ev) {
  if (ev.type !== 'job') return `vibe-annotate: ${ev.type}`;
  const job = `node ${join(SCRIPTS, 'job.mjs')} ${dir}`;
  // The page's address, never its title: a title is the page's own text, and this line goes straight to Claude.
  const where = ev.url;
  const what = ev.text ? `: "${oneLine(ev.text)}"` : '';
  const how =
    ev.edits === 'checkout'
      ? ' It changes the working tree, so no other checkout job runs on this page until it is done.'
      : ev.edits === 'worktree'
        ? ' It works in its own git worktree and runs alongside anything.'
        : '';
  return (
    `vibe-annotate: ${ev.actionTitle} job ${ev.id} on ${where}, ${plural(ev.notes, 'note')}${what}.${how} ` +
    `Run \`${job} start ${ev.id}\`, then start a background subagent with the prompt "Read ${ev.pack} and do the job it describes.", ` +
    `and when it finishes pass its last lines (from SUMMARY: on) on stdin, never inside the command: \`${job} done ${ev.id} --report - <<'VIBE_REPORT'\` then the lines, then \`VIBE_REPORT\` (a FAILED: line fails the job).`
  );
}

// A server started before the plugin's code last changed is running an old copy: say so, once, so the
// session restarts it.
let staleSaid = false;
async function checkStale(port) {
  if (staleSaid) return;
  const h = await call(port, dir, 'GET', '/api/health').catch(() => null);
  if (!h?.body?.stale) return;
  staleSaid = true;
  console.log(
    `vibe-annotate: the server for "${name}" is running older code than the plugin has now, so new things in the panel will fail. ` +
      'Restart it: stop the `annotate.mjs serve` background task and run `annotate.mjs serve` again. This listener reconnects by itself.',
  );
}

let misses = 0;
let announced = false;
for (;;) {
  const p = await findServer(dir, { port });
  if (!p) {
    misses++;
    if (misses >= GIVE_UP_AFTER) {
      console.log(`vibe-annotate: the server for "${name}" has stopped; no longer listening. Start it again (annotate.mjs serve) and reconnect.`);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, RETRY_MS));
    continue;
  }
  misses = 0;
  staleSaid = false;
  await checkStale(p);
  const staleTimer = setInterval(() => checkStale(p), 60_000);
  await new Promise((done) => {
    const req = get({ host: HOST, port: p, path: '/api/claude/events', headers: { accept: 'text/event-stream', ...authHeaders(dir) } }, (res) => {
      if (res.statusCode !== 200) {
        console.log(`vibe-annotate: the server for "${name}" refused the connection (${res.statusCode}).`);
        process.exit(1);
      }
      res.setEncoding('utf8');
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = frame
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
            .join('\n');
          if (!data) continue;
          let ev;
          try {
            ev = JSON.parse(data);
          } catch {
            continue;
          }
          if (ev.type === 'hello') {
            if (!announced)
              console.log(
                `vibe-annotate: connected to "${ev.name || name}" at http://${HOST}:${p}/ (${plural(ev.queued || 0, 'job')} waiting).` +
                  (ev.connected
                    ? ''
                    : " The extension hasn't connected yet: tell the user to open their site, click the vibe-annotate button in Chrome's toolbar, and press Connect."),
              );
            announced = true;
          } else if (ev.type === 'connect-request') {
            const annotate = `node ${join(SCRIPTS, 'annotate.mjs')}`;
            console.log(
              `vibe-annotate: a browser asks to connect to "${name}" with code ${ev.code}. Ask the user whether they just pressed Connect and their side panel shows code ${ev.code}. ` +
                `Only if they say yes, run \`${annotate} approve ${ev.code} ${dir}\`. If they didn't, or the code differs, run \`${annotate} deny ${ev.code} ${dir}\`: something else on this machine is trying to connect, so tell them. Never approve it without asking.`,
            );
          } else if (ev.type === 'connected') {
            console.log(
              `vibe-annotate: the extension just connected to "${name}". It's ready: tell the user to draw on their site, ask about the page in the side panel, and press Send ▾ to choose what happens to a note.`,
            );
          } else console.log(describe(ev));
        }
      });
      res.on('end', done);
      res.on('error', done);
    });
    req.on('error', done);
  });
  clearInterval(staleTimer);
  await new Promise((r) => setTimeout(r, RETRY_MS));
}
