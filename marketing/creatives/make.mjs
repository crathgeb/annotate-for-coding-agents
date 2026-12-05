#!/usr/bin/env node
// Every marketing image and video, from the real extension, in one go (about three minutes):
// the store screenshots and tiles, the videos and the README GIF, then the copies the README and the
// landing page use. Run it again after a UI change.
//   node marketing/creatives/make.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { HERE, ROOT } from './stage.mjs';

const run = (f) => execFileSync(process.execPath, [join(HERE, f)], { stdio: 'inherit' });
for (const f of ['shoot-stills.mjs', 'compose.mjs', 'record-video.mjs', 'edit-video.mjs']) run(f);
const A = join(ROOT, 'docs/assets');
copyFileSync(join(HERE, 'video/demo.gif'), join(A, 'demo.gif'));
copyFileSync(join(HERE, 'video/demo-web.mp4'), join(A, 'demo.mp4'));
copyFileSync(join(HERE, 'store/social-preview.png'), join(A, 'social-preview.png'));
execFileSync('ffmpeg', [
  '-hide_banner',
  '-loglevel',
  'error',
  '-y',
  '-ss',
  '31',
  '-i',
  join(HERE, 'video/demo-1080p.mp4'),
  '-frames:v',
  '1',
  '-vf',
  'scale=1280:-1',
  '-q:v',
  '3',
  join(A, 'demo-poster.jpg'),
]);
console.log('docs/assets updated');
