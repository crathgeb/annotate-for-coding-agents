#!/usr/bin/env node
// A scripted stand-in for `claude -p --output-format stream-json`, for recording the demo: it streams
// the answers the story needs, in the same event format Claude Code uses, so the extension and the
// server run exactly as they do for real. The words are written to be true of the demo site in
// marketing/demo-site/ (line numbers are read from its files at run time).
//   DEMO_CLAUDE_DELAY  ms between words (default 45)
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', async () => {
  const session = args[args.indexOf('--session-id') + 1] || args[args.indexOf('--resume') + 1];
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const delay = Number(process.env.DEMO_CLAUDE_DELAY || 45);
  const lineOf = (file, needle) => {
    try {
      return (
        readFileSync(file, 'utf8')
          .split('\n')
          .findIndex((l) => l.includes(needle)) + 1 || 1
      );
    } catch {
      return 1;
    }
  };
  const ask = (/The user asks: (.*)/.exec(prompt)?.[1] || prompt.split('\n')[0]).toLowerCase();
  const about = prompt.toLowerCase();

  let tool = { name: 'Read', input: { file_path: 'styles.css' } };
  let text;
  if (/readable|fix it|make it/.test(ask)) {
    tool = null;
    text = [
      "I'll switch it to `--brand-600`, the colour your links and the New badge already use, and darken it a step on hover. The white text stays.",
      'FORM: How should I do it?',
      'OPTION: fix-now | Darken the trial button to brand-600 (contrast 6.3:1)',
      'OPTION: fix-worktree | Make the change on a branch you can preview first',
      'OPTION: github-issue | File an issue about the button’s contrast',
    ].join('\n');
  } else if (/hard to read|button|contrast/.test(about)) {
    const css = lineOf('styles.css', 'background: var(--brand-300)');
    text = [
      `It's white text on \`--brand-300\` (#a5b4fc), a contrast of about **2.0:1**. Text this size needs 4.5:1 to pass WCAG AA.`,
      '',
      `The colour is set on \`.cta\` at \`styles.css:${css}\`. \`--brand-600\` (#4f46e5) would give **6.3:1** and match your links.`,
    ].join('\n');
  } else {
    text = 'That part of the page comes from `index.html`. Want me to look into it?';
  }

  out({ type: 'system', subtype: 'init', session_id: session });
  if (tool) {
    out({ type: 'stream_event', event: { type: 'message_start', message: {} } });
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: tool.name } } });
    out({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) } },
    });
    out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
    await wait(900);
  }
  out({ type: 'stream_event', event: { type: 'message_start', message: {} } });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  for (const w of text.match(/\S+\s*|\s+/g)) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } } });
    await wait(delay);
  }
  out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session });
});
