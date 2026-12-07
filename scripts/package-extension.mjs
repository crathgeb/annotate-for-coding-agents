#!/usr/bin/env node
// Builds the Chrome Web Store upload: dist/annotate-for-coding-agents-<version>.zip from extension/.
// Node built-ins only. It strips the manifest's `key` (it pins the unpacked build's id, and a first
// upload that carries one is reported to be refused), then checks what the store checks before review:
// the versions match the plugin's, the name and summary fit, every file the manifest names is in the zip, and no page loads remote code.
//
//   node scripts/package-extension.mjs            build and print what went in
//   node scripts/package-extension.mjs --check    only run the checks
import { readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { versionProblems } from './version.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const SRC = join(ROOT, 'extension');
const SLUG = 'annotate-for-coding-agents';

/** Every file under dir, as posix paths relative to it, sorted; dotfiles left out. */
function files(dir, base = dir) {
  return readdirSync(dir)
    .filter((n) => !n.startsWith('.'))
    .flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p, base) : [relative(base, p).split(sep).join('/')];
    })
    .sort();
}

/** The store's own limits, and the files the manifest points at. Returns a list of problems. */
export function check(manifest, names, read) {
  const problems = [];
  if ([...manifest.name].length > 75) problems.push(`name is ${[...manifest.name].length} characters; the store allows 75`);
  if ([...(manifest.description || '')].length > 132) problems.push(`description is ${[...manifest.description].length} characters; the store allows 132`);
  if (!manifest.icons?.['128']) problems.push('no 128 px icon in "icons"');
  const named = [
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {}),
    manifest.background?.service_worker,
    manifest.side_panel?.default_path,
    ...(manifest.content_scripts || []).flatMap((c) => [...(c.js || []), ...(c.css || [])]),
  ].filter(Boolean);
  for (const f of named) if (!names.includes(f)) problems.push(`the manifest names ${f}, which isn't in extension/`);
  // Remote code is refused at review: no page or script may load from the network.
  for (const f of names.filter((n) => /\.(html|js|css)$/.test(n))) {
    const text = read(f);
    if (/<script[^>]+src=["']https?:/i.test(text) || /import\s*\(?\s*["']https?:/.test(text) || /@import\s+url\(["']?https?:/i.test(text))
      problems.push(`${f} loads code from the network`);
  }
  return problems;
}

// ---- a minimal zip writer (deflate, no zip64): enough for an extension of a few hundred files ----
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
export function zip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4); // version needed
    head.writeUInt16LE(0x0800, 6); // utf-8 names
    head.writeUInt16LE(8, 8); // deflate
    head.writeUInt32LE(0x00210000, 10); // a fixed time and date (1980-01-01), so builds are reproducible
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    local.push(head, nameBuf, packed);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(0x00210000, 12);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, nameBuf);
    offset += head.length + nameBuf.length + packed.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dirBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dirBuf, end]);
}

/** The store manifest (no `key`), the files and their problems; writes the zip unless checkOnly. */
export function build({ src = SRC, out = join(ROOT, 'dist'), checkOnly = false } = {}) {
  const names = files(src);
  const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
  delete manifest.key;
  const problems = check(manifest, names, (f) => readFileSync(join(src, f), 'utf8'));
  // The extension ships with the plugin of the same version.
  if (src === SRC) problems.push(...versionProblems());
  const entries = names.map((name) => ({
    name,
    data: name === 'manifest.json' ? Buffer.from(JSON.stringify(manifest, null, 2) + '\n') : readFileSync(join(src, name)),
  }));
  const path = join(out, `${SLUG}-${manifest.version}.zip`);
  if (!checkOnly && !problems.length) {
    mkdirSync(out, { recursive: true });
    writeFileSync(path, zip(entries));
  }
  return { path, manifest, names, problems };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const checkOnly = process.argv.includes('--check');
  const r = build({ checkOnly });
  if (r.problems.length) {
    for (const p of r.problems) console.error(`✖ ${p}`);
    process.exit(1);
  }
  console.log(`✔ ${r.manifest.name} ${r.manifest.version}: ${r.names.length} files, no key, checks pass`);
  if (!checkOnly) console.log(`  ${relative(process.cwd(), r.path)}`);
}
