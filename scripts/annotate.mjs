#!/usr/bin/env node
// Annotate for Coding Agents' command line. Node built-ins only.
//
//   node annotate.mjs setup [--origin URL] [--name NAME] [--json]   find the dev server, check what's
//                                                             installed, and create or update the project
//   node annotate.mjs status [project] [--json]               is it running, connected and listening?
//   node annotate.mjs init [--name NAME] [--origin URL]...    create or update this repo's project
//   node annotate.mjs serve [project] [--port N]              run the server (in the background, from Claude)
//   node annotate.mjs origins [project] [--add URL]...        list (or add) the sites this project annotates
//   node annotate.mjs capabilities [project] [--tracker id:Name]...  tell the server what this session can do
//                                                             (git and gh are checked here; trackers are the
//                                                             MCP servers Claude has, which only Claude knows)
//   node annotate.mjs approve <code> [project]                let the browser whose panel shows <code> connect
//   node annotate.mjs deny <code> [project]                   refuse it
//   node annotate.mjs requests [project]                      the connection requests waiting for approval
//   node annotate.mjs list                                    every project on this machine
//   node annotate.mjs path [project]                          the project's folder
//
// [project] is the project folder or repo name; by default, the repo this runs in.

import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { call, findServer } from '../lib/client.mjs';
import { initProject, listProjects, loadProject, normalizeOrigin, PLUGIN_ROOT, PROTOCOL, repoRoot, resolveProject, saveProject } from '../lib/project.mjs';
import { startServer } from '../lib/server.mjs';
import { detectSite } from '../lib/detect.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { STORE_URL } from '../lib/pairing.mjs';

function usage(msg) {
  if (msg) console.error(`annotate: ${msg}`);
  console.error(`usage: node annotate.mjs setup [--origin URL] [--name NAME] [--json]
       node annotate.mjs status [project] [--json]
       node annotate.mjs init [--name NAME] [--origin URL]...
       node annotate.mjs serve [project] [--port N]
       node annotate.mjs origins [project] [--add URL]...
       node annotate.mjs capabilities [project] [--tracker id:Name]...
       node annotate.mjs approve|deny <code> [project]
       node annotate.mjs requests [project]
       node annotate.mjs list
       node annotate.mjs path [project]`);
  process.exit(2);
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      origin: { type: 'string', multiple: true },
      add: { type: 'string', multiple: true },
      tracker: { type: 'string', multiple: true },
      port: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (err) {
  usage(err.message);
}
const { values: o, positionals } = parsed;
// approve and deny take the code first: annotate.mjs approve 4821 [project]
const [cmd, ...rest] = positionals;
const code = ['approve', 'deny'].includes(cmd) ? rest.shift() : null;
const projectArg = rest[0];
if (o.help || !cmd) usage();

const project = () => {
  try {
    return resolveProject(projectArg);
  } catch (err) {
    usage(err.message);
  }
};

/** Run a command quietly: its trimmed output, or null when it fails. */
function quiet(bin, args, cwd) {
  try {
    return execFileSync(bin, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
  } catch {
    return null;
  }
}

/** How this repo installs and runs scripts: npm, pnpm, yarn or bun. */
function runner(repo) {
  if (existsSync(join(repo, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(repo, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(repo, 'bun.lockb')) || existsSync(join(repo, 'bun.lock'))) return 'bun';
  return 'npm run';
}

if (cmd === 'setup') {
  const repo = repoRoot();
  const report = { repo, problems: [], notes: [] };
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 20) report.problems.push(`Node ${process.versions.node} is too old: Annotate for Coding Agents needs Node 20 or newer.`);

  // The site.
  let site;
  if (o.origin?.length) {
    const origin = normalizeOrigin(o.origin[0]) || usage(`not a site address: ${o.origin[0]}`);
    site = { origin, how: 'given', evidence: 'passed with --origin', running: null };
  } else {
    const d = await detectSite(repo);
    site = d.best;
    report.candidates = d.candidates;
    if (!site && d.guess) {
      report.guess = d.guess;
      report.problems.push(
        `The repo doesn't say where its dev server runs. Something answers at ${d.guess.origin}${d.guess.title ? ` ("${d.guess.title}")` : ''}: if that's this site, run setup again with --origin ${d.guess.origin}.`,
      );
    } else if (!site)
      report.problems.push(
        "Couldn't find the dev server: nothing in the repo names a port and no page answers on the usual ones. Start it, or pass --origin http://localhost:<port>.",
      );
    else if (!site.running)
      report.notes.push(`The dev server isn't running now. Start it with \`${runner(repo)} dev\` (or the repo's usual command), then open ${site.origin}.`);
    if (d.candidates.length > 1)
      report.notes.push(
        `Also possible: ${d.candidates
          .slice(1)
          .map((c) => `${c.origin} (${c.evidence}${c.running ? ', running' : ''})`)
          .join('; ')}. Add one with \`annotate.mjs origins --add <url>\`.`,
      );
  }
  report.site = site;

  // What chat and the actions will need.
  const claudePath = quiet('/bin/sh', ['-c', 'command -v claude']);
  report.claude = claudePath || null;
  if (!claudePath)
    report.problems.push(
      "Claude Code's `claude` command isn't on this PATH, so chat in the panel can't run. Set ANNOTATE_CLAUDE to its full path before serving.",
    );
  report.git = quiet('git', ['rev-parse', '--is-inside-work-tree'], repo) === 'true';
  if (!report.git) report.notes.push("This isn't a git repository: Undo and Fix in a worktree need one.");
  const ghVersion = quiet('gh', ['--version']);
  report.gh = !ghVersion ? 'missing' : quiet('gh', ['auth', 'status'], repo) !== null ? 'signed-in' : 'signed-out';
  if (report.gh === 'signed-out') report.notes.push('The GitHub CLI isn\'t signed in, so "File a GitHub issue" is off. Run `gh auth login` to turn it on.');
  if (report.gh === 'missing') report.notes.push('The GitHub CLI (gh) isn\'t installed, so "File a GitHub issue" is off.');

  // The project.
  if (site) {
    const { dir, project, created } = initProject({ repo, name: o.name, origins: [site.origin] });
    if (claudePath && project.claude !== claudePath) saveProject(dir, { ...loadProject(dir), claude: claudePath });
    report.project = { dir, name: project.name, origins: loadProject(dir).origins, created };
    const port = await findServer(dir);
    report.server = port ? `http://127.0.0.1:${port}/` : null;
  }
  report.extension = STORE_URL || `chrome://extensions → Developer mode → Load unpacked → ${join(PLUGIN_ROOT, 'extension')}`;

  if (o.json) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.problems.length && !report.project ? 1 : 0);
  }
  const line = (k, v) => console.log(`  ${k.padEnd(10)}${v}`);
  if (report.project) console.log(`annotate: ${report.project.created ? 'set up' : 'updated'} "${report.project.name}" for ${repo}`);
  else console.log(`annotate: couldn't set up ${repo} yet`);
  if (site)
    line(
      'site',
      `${site.origin}  (${site.evidence}${site.framework ? `, ${site.framework}` : ''}${site.running === true ? ', running now' : site.running === false ? ', not running now' : ''})`,
    );
  line('chat', claudePath ? `claude at ${claudePath}` : 'unavailable: no `claude` on PATH');
  line('git', report.git ? 'yes' : 'no');
  line('github', { 'signed-in': 'gh is signed in', 'signed-out': 'gh is installed but not signed in', missing: 'gh is not installed' }[report.gh]);
  if (report.project) line('project', report.project.dir);
  line('server', report.server || 'not running yet');
  line('extension', report.extension);
  for (const p of report.problems) console.log(`  problem  ${p}`);
  for (const n of report.notes) console.log(`  note     ${n}`);
  if (report.project)
    console.log(
      `next: start the server in the background (annotate.mjs serve), listen with the Monitor tool (listen.mjs), report trackers (annotate.mjs capabilities --tracker id:Name), and tell the user to press Connect in the Annotate for Coding Agents side panel.`,
    );
  process.exit(report.project ? 0 : 1);
} else if (cmd === 'status') {
  let dir;
  try {
    dir = resolveProject(projectArg);
  } catch (err) {
    console.log(o.json ? JSON.stringify({ project: null, error: err.message }) : `annotate: ${err.message}`);
    process.exit(1);
  }
  const p = loadProject(dir);
  const port = await findServer(dir);
  let info = null;
  if (port) {
    const r = await call(port, dir, 'GET', '/api/project').catch(() => null);
    const h = await call(port, dir, 'GET', '/api/health').catch(() => null);
    if (r?.status === 200)
      info = {
        connected: h?.body?.connected,
        claude: r.body.claude,
        actions: r.body.actions.filter((a) => a.available).map((a) => a.title),
        jobs: r.body.jobs.filter((j) => ['queued', 'offered', 'running'].includes(j.status)).length,
      };
  }
  const status = { project: p.name, dir, repo: p.repo, origins: p.origins, server: port ? `http://127.0.0.1:${port}/` : null, ...(info || {}) };
  if (o.json) console.log(JSON.stringify(status, null, 2));
  else {
    console.log(`annotate: "${p.name}" (${p.origins.join(', ') || 'no sites'})`);
    console.log(`  server    ${status.server || 'not running: annotate.mjs serve'}`);
    if (info) {
      console.log(`  extension ${info.connected ? 'connected' : 'not connected yet: press Connect in the Annotate for Coding Agents side panel'}`);
      console.log(`  claude    ${info.claude.listening ? 'listening' : 'not listening: run listen.mjs under the Monitor tool'}`);
      console.log(`  actions   ${info.actions.join(', ')}`);
      console.log(`  jobs      ${info.jobs} waiting or running`);
    }
  }
} else if (cmd === 'init') {
  const bad = (o.origin || []).filter((x) => !normalizeOrigin(x));
  if (bad.length) usage(`not a site address: ${bad.join(', ')}`);
  const { dir, project: p, created } = initProject({ repo: repoRoot(), name: o.name, origins: o.origin || [] });
  console.log(`annotate: ${created ? 'created' : 'updated'} "${p.name}" for ${p.repo}`);
  console.log(`  folder  ${dir}`);
  console.log(`  sites   ${p.origins.join(', ') || '(none yet: add one with --origin http://localhost:3000)'}`);
} else if (cmd === 'serve') {
  const dir = project();
  const running = await findServer(dir);
  if (running) {
    console.log(`annotate: already serving "${loadProject(dir).name}" at http://127.0.0.1:${running}/`);
    process.exit(0);
  }
  const s = await startServer({ dir, port: o.port ? Number(o.port) : undefined, quiet: false });
  const p = loadProject(dir);
  console.log(`annotate: serving "${p.name}" at ${s.url} (protocol ${PROTOCOL})`);
  console.log(`  sites   ${p.origins.join(', ') || '(none: add one with annotate.mjs origins --add <url>)'}`);
  if (!s.app.pairing.connected())
    console.log(`  connect  open the site, click the Annotate for Coding Agents button in Chrome's toolbar, and press Connect beside "${p.name}".`);
  const stop = () => s.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} else if (cmd === 'origins') {
  const dir = project();
  const p = loadProject(dir);
  const add = (o.add || []).map((x) => normalizeOrigin(x) || usage(`not a site address: ${x}`));
  if (add.length) {
    const port = await findServer(dir);
    if (port) await call(port, dir, 'POST', '/api/origins', { add });
    else saveProject(dir, { ...p, origins: [...new Set([...(p.origins || []), ...add])] });
  }
  for (const x of loadProject(dir).origins || []) console.log(x);
} else if (cmd === 'capabilities') {
  const dir = project();
  const p = loadProject(dir);
  const ok = (bin, args) => {
    try {
      execFileSync(bin, args, { cwd: p.repo, stdio: 'ignore', timeout: 10_000 });
      return true;
    } catch {
      return false;
    }
  };
  const trackers = (o.tracker || []).map((t) => {
    const [id, ...name] = t.split(':');
    const clean = id
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-');
    return { id: clean, name: name.join(':').trim() || id.trim() };
  });
  const caps = { git: ok('git', ['rev-parse', '--is-inside-work-tree']), gh: ok('gh', ['auth', 'status']), trackers };
  const port = await findServer(dir);
  if (!port) {
    console.error('annotate: no server is running for this project (start it with annotate.mjs serve)');
    process.exit(1);
  }
  const { status, body } = await call(port, dir, 'POST', '/api/capabilities', caps);
  if (status !== 200) {
    console.error(`annotate: ${body?.error || status}`);
    process.exit(1);
  }
  const on = body.actions.filter((a) => a.available).map((a) => a.title);
  const off = body.actions.filter((a) => !a.available).map((a) => `${a.title} (${a.hint})`);
  console.log(`annotate: the panel offers ${on.join(', ')}.`);
  if (off.length) console.log(`  not available: ${off.join('; ')}`);
} else if (cmd === 'approve' || cmd === 'deny') {
  if (!/^\d{4}$/.test(code || '')) usage(`${cmd} which request? pass the 4-digit code the panel shows`);
  const dir = project();
  const port = (await findServer(dir)) || usage('no server is running for this project (start it with annotate.mjs serve)');
  const { status, body } = await call(port, dir, 'POST', `/api/connect/${cmd}`, { code });
  if (status !== 200) {
    console.error(`annotate: ${body?.error || `the server said ${status}`}`);
    process.exit(1);
  }
  console.log(
    cmd === 'approve'
      ? `annotate: approved: the browser showing code ${code} is connected to "${loadProject(dir).name}".`
      : `annotate: denied the request with code ${code}.`,
  );
} else if (cmd === 'requests') {
  const dir = project();
  const port = (await findServer(dir)) || usage('no server is running for this project (start it with annotate.mjs serve)');
  const { body } = await call(port, dir, 'GET', '/api/connect/requests');
  const list = body?.requests || [];
  if (!list.length) console.log('annotate: no connection requests are waiting.');
  for (const r of list) console.log(`code ${r.code}  asked at ${r.at}`);
} else if (cmd === 'list') {
  for (const p of listProjects()) console.log(`${p.name}  ${p.repo}  ${(p.origins || []).join(', ')}`);
} else if (cmd === 'path') {
  console.log(project());
} else usage(`unknown command "${cmd}"`);
