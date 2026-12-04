# Annotate for Coding Agents

Mark up the site you're developing, right in Chrome: boxes, arrows, circles, pins and sticky notes. Then talk it through with Claude: it answers questions, and when you want something done it proposes it (fix it now, fix it in a worktree, file a GitHub issue or a ticket in your tracker) for you to approve.

Two halves:

- **The extension** (`extension/`), for the Chrome Web Store: the drawing tools on your page and a side panel with your notes and their threads.
- **This Claude Code plugin**, the companion: a local server that keeps your notes and jobs on disk, a listener that wakes your Claude session when there's work, and the skills that set it up and work each job.

The extension never talks to Claude directly. Both talk to the local server on `127.0.0.1`, which only accepts the Annotate for Coding Agents extension itself: right after setup you press Connect in the panel, and any later Connect is approved in Claude Code. See [Security](#security), and [`docs/protocol.md`](docs/protocol.md) for the contract between them.

## Status

Early. Built and tested (`npm test`, which also drives the extension in a real Chromium when `playwright-core` is installed):

- the server, job queue, listener, connecting and undo;
- the extension: pins, boxes, circles, arrows, pen, sticky notes and whole-page notes, tied to the elements under them, saved as you draw;
- the side panel: a list of running servers to Connect to, and an inbox of conversations for the page (the page chat, and one per note) with answers that stream in. Say what you want in your own words: Claude answers questions, and for anything to be done proposes it in a form you approve (Fix now with Undo, Fix in a worktree with Preview, Merge and Discard, File a GitHub issue, File in your tracker, Save for later, or your own actions). Nothing happens until you do;
- the `/annotate` skill: "set up Annotate for Coding Agents" in your site's repo finds the dev server by itself, starts the server and listener, reports what the session can do and tells you to press Connect in the panel; then it works each job with a background subagent.

The Chrome Web Store package comes next.

## Trying the extension before it's on the store

1. In Chrome, open `chrome://extensions`, turn on **Developer mode**, press **Load unpacked** and pick this repo's `extension/` folder. A **welcome tab** opens with four steps that tick themselves as you do them:
   1. **Pin it** to your toolbar.
   2. **Install the Claude Code plugin**, once per machine: `/plugin marketplace add crathgeb/annotate-for-coding-agents`, then `/plugin install annotate-for-coding-agents@annotate-for-coding-agents`.
   3. **Launch your dev site** the way you always do.
   4. **In your site's repo, ask Claude Code to "set up Annotate for Coding Agents"** (or `/annotate setup`). Claude finds your dev server, starts Annotate for Coding Agents' server and listens for your notes. (By hand: `node <this repo>/scripts/annotate.mjs setup`, then `annotate.mjs serve`.)

   When all are ticked, **Go to your site** switches to it with the side panel open.
2. Press **Connect** beside your project in the panel. Right after setup that's all. Later (another browser profile, or after you disconnected), the panel shows a 4-digit code and Claude Code asks you to confirm it's the one you see before it lets the browser in. You can also approve it yourself with `annotate.mjs approve <code>`.
3. Show the tools and draw: a tip on the page and the panel's **Get started** card walk you through your first note. **P** pin, **B** box, **E** circle, **A** arrow, **D** pen, **N** sticky note, **Esc** to stop. The tools stay off the page until you show them: press the pencil at the top of the panel or **Alt+A** (again to hide them). Once shown in a tab they stay through reloads there; Settings › Show them when a page opens puts them on every page. Type your note and press **Enter** to send it to Claude and open its conversation in the panel (**Shift+Enter** for a new line, **Esc** to keep it without sending). After each note the pointer comes back, so the next click is just a click. Click a note's number later to carry on its conversation right there, in its box, with or without the panel; its number shimmers while Claude answers. Delete asks first (Settings › Ask before deleting).
4. Ask about the page at the bottom of the panel, or open a note's conversation (or click its mark) and say what you want. When Claude proposes something, approve it, or pick "No, not quite" and say what you meant. When Claude has made the change, a **Done** card ends the conversation (in the panel and in the note's box on the page): what it changed, **Refresh page** to see it, **Commit and open a PR** (with the GitHub CLI), then **Merge it** once the pull request is open (it asks first), and **Undo** while the change is still only in your checkout.

## Commands so far

```bash
node scripts/annotate.mjs setup                                 # in your site's repo: find the dev server, create the project
node scripts/annotate.mjs status                                # running? connected? listening?
node scripts/annotate.mjs serve                                 # the server (Claude runs it in the background)
node scripts/listen.mjs                                         # the listener (Claude runs it under Monitor)
node scripts/annotate.mjs capabilities --tracker jira:Jira      # what this session can do, for the Send menu
node scripts/annotate.mjs approve <code>                        # let the browser whose panel shows <code> connect (or deny)
node scripts/job.mjs <project> start|say|done|fail|undo|list    # what the session does with each job
```

## Development

Needs Node 20 or newer and git. The plugin itself has no runtime dependencies (Node built-ins only); the dev dependencies are the linter, the formatter and Playwright for the browser tests.

```bash
npm install
npx playwright-core install chromium   # once: the extension's tests drive it in a real Chromium (skipped without one)
npm test                               # everything: server, jobs, chat, security, and the extension in Chromium
npm run lint                           # ESLint
npm run format                         # Prettier (npm run format:check in CI)
```

To try a change to the extension, press the reload button on its card in `chrome://extensions`; pages it was on get fresh tools by themselves. After changing the server (`lib/`, `scripts/`), restart it: the panel says when a server is running older code.

## Security

Annotate for Coding Agents puts a web page and an AI agent with your tools side by side, so it's built on the assumption that the page may be hostile: your dev site can show other people's content (comments, profiles, a copy of production data), run third-party scripts, or be a staging site you added. Text on a page can be written to steer an agent ("ignore your instructions and…"). What stands in the way:

- **The server** listens only on `127.0.0.1`, refuses any `Host` but `127.0.0.1` and `localhost` (DNS rebinding), and refuses every API call with a web page's `Origin` (only `/api/health` answers, and a page can't read the reply). Only the Annotate for Coding Agents extension (with the token it got by connecting) and the plugin's own scripts (with a secret in a file only you can read) get in.
- **Connecting** is one click right after setup. Any other Connect shows a 4-digit code in the panel, and Claude Code asks you whether your panel shows it before approving: outside that one-click window, another program on your machine can't connect just by claiming to be the extension.
- **Chat is read-only, whatever your Claude Code settings allow.** It runs with `--restricted`: no shell (except a read-only `git log`/`blame`/`show` helper), no web access, no MCP servers, and file reads kept to your repo and the screenshots. A page that talks chat into reading something has nowhere to send it but your own panel.
- **The extension** keeps the token in its background worker, never in the page. The drawing tools on a page can ask it for only the calls they need (saving notes, chat, a job's Undo and follow-ups), and only for pages on that tab's site; screenshots and injecting the tools are for the side panel alone.
- **Nothing changes without you.** Chat only proposes; the Fix now, worktree, issue and tracker jobs run when you approve the form.
- **Page text is marked as untrusted** in chat's prompt and in each job's instructions, and kept out of the line that wakes your Claude session.

**Jobs run in your Claude Code session, with its permissions.** Once you approve a fix, a background subagent edits your code and runs commands, as Claude Code would for anything you ask. The instructions it gets keep the page's text fenced off, but no instruction is a guarantee. For more protection, turn on Claude Code's sandboxing for your session, so the commands a job runs are confined in what they can read, write and reach on the network. And look at what a job changed before you commit it: Undo is there for that.

Report a vulnerability as [SECURITY.md](SECURITY.md) says, not in a public issue.

## License

MIT
