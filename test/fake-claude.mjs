#!/usr/bin/env node
// A stand-in for `claude -p --output-format stream-json` in the tests: it reads the prompt, records its
// arguments, and streams an answer the way Claude Code does (deltas, a tool use, a result).
//   FAKE_CLAUDE_LOG   a file to append { args, prompt } to, one JSON line per run
//   FAKE_CLAUDE_DELAY ms between deltas (default 30)
// A prompt containing "FAIL" ends in an error; "SLOW" streams for a long time (to test Stop).
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', async () => {
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args, prompt }) + '\n');
  const session = args[args.indexOf('--session-id') + 1] || args[args.indexOf('--resume') + 1];
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const delay = Number(process.env.FAKE_CLAUDE_DELAY || 30);
  out({ type: 'system', subtype: 'init', session_id: session });
  if (prompt.includes('FAIL')) {
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'something broke', session_id: session });
    process.exit(1);
  }
  // A tool use first, like reading a file.
  out({ type: 'stream_event', event: { type: 'message_start', message: {} } });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'Read' } } });
  out({
    type: 'stream_event',
    event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path": "/repo/src/App.jsx"}' } },
  });
  out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  await wait(delay);
  out({ type: 'stream_event', event: { type: 'message_start', message: {} } });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  // The user's own words are the first line of a resumed turn, or after "The user asks:" in a first one.
  const ask = (/The user asks: (.*)/.exec(prompt)?.[1] || prompt.split('\n')[0]).toLowerCase();
  const words = prompt.includes('SLOW')
    ? Array(400).fill('slow ')
    : /get rid|remove it/.test(ask)
      ? ['You want the ', 'shortcut gone.', '\nFORM: Shall I do this?', '\nOPTION: fix-now | Remove the G L shortcut and its badge']
      : /ticket|file it/.test(ask)
        ? [
            "That's ",
            'worth an issue.',
            '\nFORM: Where should it go?',
            '\nOPTION: github-issue | File a GitHub issue about the spacing',
            '\nOPTION: save | Keep it for later',
          ]
        : /keep it but/.test(ask)
          ? ['Got it.', '\nFORM: Shall I do this?', '\nOPTION: fix-worktree | Hide the badge on a branch you can preview']
          : ['The button ', 'is **grey** ', 'because it is ', 'disabled ', '(`src/App.jsx:1`).'];
  for (const w of words) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } } });
    await wait(delay);
  }
  out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  out({ type: 'result', subtype: 'success', is_error: false, result: words.join(''), session_id: session });
});
