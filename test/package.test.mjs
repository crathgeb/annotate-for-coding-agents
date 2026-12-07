// The Chrome Web Store upload: scripts/package-extension.mjs zips extension/ without the manifest's key,
// and refuses a build the store would refuse.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { build, check } from '../scripts/package-extension.mjs';
import { projectVersion, versionProblems } from '../scripts/version.mjs';

/** Every file in a zip: name → contents, read through the local headers. */
function unzip(buf) {
  const out = new Map();
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    const size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const extra = buf.readUInt16LE(at + 28);
    const name = buf.toString('utf8', at + 30, at + 30 + nameLen);
    const start = at + 30 + nameLen + extra;
    out.set(name, inflateRawSync(buf.subarray(start, start + size)));
    at = start + size;
  }
  return out;
}

describe('the version', () => {
  it('is the same for the plugin, the extension and the npm package', () => {
    assert.deepEqual(versionProblems(), []);
    const manifest = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
    assert.equal(manifest.version, projectVersion());
  });
});

describe('the store package', () => {
  it('zips every file of the extension, with the manifest minus its key', () => {
    const r = build({ out: mkdtempSync(join(tmpdir(), 'annotate-package-')) });
    assert.deepEqual(r.problems, []);
    const files = unzip(readFileSync(r.path));
    assert.deepEqual([...files.keys()], r.names);
    const manifest = JSON.parse(files.get('manifest.json'));
    assert.equal(manifest.key, undefined, 'no key');
    assert.ok(JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url))).key, 'the unpacked build keeps its key');
    assert.deepEqual(files.get('icons/icon128.png'), readFileSync(new URL('../extension/icons/icon128.png', import.meta.url)));
  });

  it('refuses what the store would: a long name or summary, a missing file, remote code', () => {
    const manifest = { name: 'x'.repeat(76), description: 'y'.repeat(133), icons: { 128: 'icons/gone.png' }, background: { service_worker: 'background.js' } };
    const problems = check(manifest, ['background.js', 'panel.html'], (f) =>
      f === 'panel.html' ? '<script src="https://cdn.example.com/a.js"></script>' : '',
    );
    assert.equal(problems.length, 4, problems.join('\n'));
    assert.match(problems.join('\n'), /name is 76.*\n.*description is 133.*\n.*icons\/gone\.png.*\n.*panel\.html loads code from the network/);
  });
});
