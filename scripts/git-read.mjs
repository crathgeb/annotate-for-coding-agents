#!/usr/bin/env node
// Read-only git history for the panel's chat. Node built-ins only.
//
//   node git-read.mjs <log|blame|show> [git options and paths…]
//
// Chat runs with no shell of its own (claude --restricted): this script is the one command it may run, so
// it can still answer "why is it like this?" from the history. It runs git without a shell, in the current
// directory (the product repo), and refuses the options that would write a file (--output), read files
// outside the repo (--no-index, -O), or run other programs (external diff and textconv drivers, --exec).
// There's no `diff`: given a path outside the repo, git diff compares files on disk as if --no-index were
// set, so it could read any file. `log -p` and `show` cover the history chat needs.
// Git accepts any unambiguous prefix of a long option (--out for --output), so prefixes are refused too.

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const COMMANDS = ['log', 'blame', 'show'];
const LONG_REFUSED = [
  'output',
  'output-directory',
  'no-index',
  'ext-diff',
  'textconv',
  'exec',
  'upload-pack',
  'receive-pack',
  'git-dir',
  'work-tree',
  'namespace',
  'config-env',
  'contents',
  'open-files-in-pager',
];
const MAX_OUT = 200_000;

/** Why these arguments are refused, or null when they're fine. */
export function refusal(args) {
  const [cmd, ...rest] = args;
  if (!COMMANDS.includes(cmd)) return `only ${COMMANDS.join(', ')} are allowed`;
  for (const a of rest) {
    if (a === '--') break; // paths from here on
    if (a.startsWith('--')) {
      const name = a.slice(2).split('=')[0];
      if (!name) continue;
      const bad = LONG_REFUSED.find((r) => r.startsWith(name) || name.startsWith(r));
      if (bad) return `--${bad} isn't allowed here`;
    } else if (/^-O/.test(a) || /^-c$/.test(a)) return `${a} isn't allowed here`;
  }
  return null;
}

/** The arguments git actually runs with: no pager, no external programs. */
export function gitArgs(args) {
  const [cmd, ...rest] = args;
  const safe = cmd === 'blame' ? ['--no-textconv'] : ['--no-ext-diff', '--no-textconv'];
  return ['-c', 'core.pager=cat', '-c', 'diff.external=', '--no-pager', cmd, ...safe, ...rest];
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const why = refusal(args);
  if (why) {
    console.error(`git-read: ${why}`);
    process.exit(2);
  }
  const r = spawnSync('git', gitArgs(args), {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_EXTERNAL_DIFF: '', GIT_PAGER: 'cat' },
  });
  const out = r.stdout || '';
  process.stdout.write(out.length > MAX_OUT ? `${out.slice(0, MAX_OUT)}\n… (cut at ${MAX_OUT} characters: narrow it with a path or -n)\n` : out);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exit(r.status ?? 1);
}
