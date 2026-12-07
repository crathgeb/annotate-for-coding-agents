#!/usr/bin/env node
// One version for the whole project: the plugin, the extension and the npm package always match,
// so "plugin 0.1.4" and "extension 0.1.4" are the same release. package.json is the source.
//
//   npm run bump -- patch|minor|major|<x.y.z>    set it everywhere
//   node scripts/version.mjs --check             list any file that disagrees (the tests and the packager run this)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
/** Every file that carries the version, and where in it. */
const FILES = [
  ['package.json', (j) => [j]],
  ['package-lock.json', (j) => [j, j.packages['']]],
  ['.claude-plugin/plugin.json', (j) => [j]],
  ['extension/manifest.json', (j) => [j]],
];

const read = (f) => JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
export const projectVersion = (root = ROOT) => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

/** Files whose version isn't package.json's, as "file has x, not y". */
export function versionProblems() {
  const want = projectVersion();
  return FILES.flatMap(([f, at]) =>
    at(read(f))
      .map((o) => o.version)
      .filter((v) => v !== want)
      .map((v) => `${f} has version ${v}, not ${want} (run npm run bump -- ${want})`),
  );
}

/** Rewrites only the "version" lines (each file's own top-level one, and the lock's root package), so formatting stays. */
export function setVersion(next) {
  for (const [f, at] of FILES) {
    const want = at(read(f)).length;
    let n = 0;
    const text = readFileSync(join(ROOT, f), 'utf8').replace(/^( {2}| {6})"version": "[^"]*"/gm, (m, indent) =>
      n < want ? (n++, `${indent}"version": "${next}"`) : m,
    );
    writeFileSync(join(ROOT, f), text);
    const after = at(read(f)).map((o) => o.version);
    if (after.some((v) => v !== next)) throw new Error(`couldn't set the version in ${f}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = process.argv[2];
  if (arg === '--check' || !arg) {
    const problems = versionProblems();
    for (const p of problems) console.error(`✖ ${p}`);
    if (problems.length) process.exit(1);
    console.log(`✔ everything is ${projectVersion()}`);
  } else {
    const [maj, min, pat] = projectVersion().split('.').map(Number);
    const next = { major: `${maj + 1}.0.0`, minor: `${maj}.${min + 1}.0`, patch: `${maj}.${min}.${pat + 1}` }[arg] || arg;
    if (!/^\d+\.\d+\.\d+$/.test(next)) {
      console.error(`✖ "${arg}" isn't patch, minor, major or x.y.z`);
      process.exit(1);
    }
    setVersion(next);
    console.log(`✔ ${FILES.map(([f]) => f).join(', ')} → ${next}`);
  }
}
