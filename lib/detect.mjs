// Finding a repo's dev server, so setup needs no questions: read how the repo starts its site, then
// look for something answering on those ports. Node built-ins only.
//
// Evidence, strongest first:
//   running   something answers HTTP on a candidate port right now
//   explicit  a port written in a dev script (--port 4000, -p 4000, PORT=4000), a .env PORT, or a
//             vite/astro config's server.port
//   default   the framework's default port (vite 5173, next 3000, …)

import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';

/** Frameworks we recognise in a dev command, with their default ports. */
const FRAMEWORKS = [
  { re: /\bnext\b/, name: 'Next.js', port: 3000 },
  { re: /\bnuxt|nuxi\b/, name: 'Nuxt', port: 3000 },
  { re: /\bremix\b/, name: 'Remix', port: 3000 },
  { re: /\bastro\b/, name: 'Astro', port: 4321 },
  { re: /\bng serve\b|\bng\s/, name: 'Angular', port: 4200 },
  { re: /\bgatsby\b/, name: 'Gatsby', port: 8000 },
  { re: /\bstorybook\b/, name: 'Storybook', port: 6006 },
  { re: /\bvue-cli-service\b/, name: 'Vue CLI', port: 8080 },
  { re: /\bwebpack(-dev-server| serve)\b/, name: 'webpack', port: 8080 },
  { re: /\breact-scripts\b/, name: 'Create React App', port: 3000 },
  { re: /\bvite\b|\bsvelte-kit\b|\bsveltekit\b/, name: 'Vite', port: 5173 },
  { re: /\beleventy\b/, name: 'Eleventy', port: 8080 },
  { re: /\bhugo\b/, name: 'Hugo', port: 1313 },
  { re: /\bjekyll\b/, name: 'Jekyll', port: 4000 },
  { re: /\brails\b/, name: 'Rails', port: 3000 },
  { re: /\bmanage\.py runserver\b/, name: 'Django', port: 8000 },
  { re: /\bflask\b/, name: 'Flask', port: 5000 },
  { re: /\bparcel\b/, name: 'Parcel', port: 1234 },
];

/** Ports to look at even with no evidence: the common ones. */
const COMMON = [3000, 5173, 8080, 4321, 4200, 8000, 5000, 3001, 5174, 1234, 4000, 6006];

const readText = (f) => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};

/** A port written into a command: --port 4000, --port=4000, -p 4000, PORT=4000. */
export function portIn(cmd) {
  const m = /(?:--port[= ]|\s-p[= ]?|\bPORT=)(\d{2,5})\b/.exec(` ${cmd}`);
  return m ? Number(m[1]) : null;
}

/** What the repo says about how it runs its site: [{ port, how, evidence, framework? }]. */
export function readRepo(repo) {
  const found = [];
  const add = (port, how, evidence, framework) => {
    if (!port || port < 1 || port > 65535) return;
    if (!found.some((f) => f.port === port && f.how === how)) found.push({ port, how, evidence, ...(framework ? { framework } : {}) });
  };
  const pkg = JSON.parse(readText(join(repo, 'package.json')) || 'null');
  const scripts = pkg?.scripts || {};
  for (const name of ['dev', 'start', 'serve', 'develop', 'preview']) {
    const cmd = scripts[name];
    if (!cmd) continue;
    const fw = FRAMEWORKS.find((f) => f.re.test(cmd));
    const explicit = portIn(cmd);
    if (explicit) add(explicit, 'explicit', `"${name}": "${cmd}"`, fw?.name);
    else if (fw && !(name === 'start' && fw.name === 'Next.js')) add(fw.port, 'default', `"${name}": "${cmd}" (${fw.name}'s default port)`, fw.name);
  }
  for (const env of ['.env.local', '.env.development', '.env']) {
    const t = readText(join(repo, env));
    const m = t && /^\s*PORT\s*=\s*["']?(\d{2,5})/m.exec(t);
    if (m) add(Number(m[1]), 'explicit', `PORT=${m[1]} in ${env}`);
  }
  for (const cfg of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'astro.config.mjs', 'astro.config.ts', 'svelte.config.js']) {
    const t = readText(join(repo, cfg));
    const m = t && /server\s*:\s*\{[^}]*?\bport\s*:\s*(\d{2,5})/s.exec(t);
    if (m) add(Number(m[1]), 'explicit', `server.port ${m[1]} in ${cfg}`);
  }
  if (existsSync(join(repo, 'Gemfile')) && /\brails\b/.test(readText(join(repo, 'Gemfile')) || ''))
    add(3000, 'default', 'Rails (Gemfile), its default port', 'Rails');
  if (existsSync(join(repo, 'manage.py'))) add(8000, 'default', 'Django (manage.py), its default port', 'Django');
  return found;
}

/** Does something answer HTTP on localhost:port? Resolves { port, status, title } or null. */
export function probeHttp(port, timeout = 700) {
  return new Promise((ok) => {
    const req = request({ host: '127.0.0.1', port, path: '/', method: 'GET', timeout, headers: { host: `localhost:${port}`, accept: 'text/html' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        if (body.length < 20000) body += c;
      });
      res.on('end', () => {
        const title = /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1]?.trim() || '';
        // Our own servers and plan-maker pages answer too: they aren't the site. Nor is something that
        // refuses or sends no page (macOS's AirPlay receiver answers 403 on 5000 and 7000).
        const ours = /"app"\s*:\s*"(vibe|ai)-annotate"/.test(body) || /plan-maker/i.test(body);
        const page = res.statusCode < 400 && (/html/i.test(res.headers['content-type'] || '') || /<html|<!doctype/i.test(body));
        ok(ours || !page ? null : { port, status: res.statusCode, title });
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => ok(null));
    req.end();
  });
}

/**
 * Where the repo's site runs: { best, candidates, guess }, each { origin, port, how, evidence, running, title? }.
 * A port the repo names and that answers wins; then one the repo names. When the repo names nothing,
 * `best` is null and `guess` is a page answering on a common port, for setup to ask about.
 */
export async function detectSite(repo, { probe = probeHttp } = {}) {
  const named = readRepo(repo);
  const ports = [...new Set([...named.map((n) => n.port), ...(named.length ? [] : COMMON)])];
  const answers = new Map((await Promise.all(ports.map((p) => probe(p)))).filter(Boolean).map((r) => [r.port, r]));
  const rank = { explicit: 0, default: 1 };
  const candidates = ports.map((port) => {
    const n = named.filter((x) => x.port === port).sort((a, b) => rank[a.how] - rank[b.how])[0];
    const a = answers.get(port);
    return {
      origin: `http://localhost:${port}`,
      port,
      how: n?.how || 'running',
      evidence: n?.evidence || 'something answers here',
      ...(n?.framework ? { framework: n.framework } : {}),
      running: !!a,
      ...(a?.title ? { title: a.title } : {}),
    };
  });
  const score = (c) => (c.running ? 0 : 10) + (c.how === 'explicit' ? 0 : c.how === 'default' ? 1 : 2);
  const usable = candidates.filter((c) => c.how !== 'running' || c.running).sort((a, b) => score(a) - score(b));
  // Something answering that the repo never mentions may not be this repo's site: offer it, don't pick it.
  const best = usable[0] && usable[0].how !== 'running' ? usable[0] : null;
  return { best, candidates: usable, guess: best ? null : usable[0] || null };
}
