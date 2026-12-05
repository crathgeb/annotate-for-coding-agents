<p align="center">
  <img src="docs/assets/logo-512.png" width="112" alt="">
</p>

<h1 align="center">Annotate for Coding Agents</h1>

<p align="center">
  <b>A Chrome extension for Claude Code.</b> Draw on the localhost site you're building, talk it over, and approve each fix before it happens.
</p>

<p align="center">
  <a href="https://crathgeb.github.io/annotate-for-coding-agents/">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-fits-together">How it works</a> ·
  <a href="#security">Security</a> ·
  <a href="docs/privacy.md">Privacy</a>
</p>

<p align="center">
  <img alt="Chrome Web Store: coming soon" src="https://img.shields.io/badge/Chrome_Web_Store-coming_soon-4c8dff?logo=googlechrome&logoColor=white">
  <img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-8b5cf6">
</p>

<p align="center">
  <img src="docs/assets/demo.gif" width="100%" alt="Drawing a box on a hard-to-read button, asking Claude Code why, approving the fix, and the button changing">
</p>

Box a button, circle a gap or point an arrow at the page in Chrome, then ask about it or say what you'd like changed. Each note goes to your Claude Code session with the element and your words, plus a screenshot of the visible page when Chrome allows one, so you don't have to describe where things are.

## What you get

- **A conversation per note.** Ask why a margin looks off or which file a component lives in. Chat reads your repo and answers; it can't change anything.
- **Nothing changes until you approve it.** When you want something done, Claude proposes it and waits: fix it now (with Undo), fix it in a git worktree you can preview and merge, file a GitHub issue, file a ticket in your tracker, or save it for later.
- **Local and open source.** The extension talks only to a server on `127.0.0.1` that the plugin starts. No accounts, no analytics, MIT licensed.

## How it fits together

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/how-it-works-dark.svg">
  <img alt="The Chrome extension sends your notes to a local server on 127.0.0.1, which wakes your Claude Code session. Chat only reads your code; a job changes your repo only after you approve it." src="docs/assets/how-it-works-light.svg" width="100%">
</picture>

Two halves:

- **The extension** (`extension/`): the drawing tools on your page, and a side panel with your notes and their conversations.
- **The Claude Code plugin** (this repo): a local server that keeps notes and jobs on disk, a listener that wakes your Claude session when there's work, and the `/annotate` skill that sets it up and works each job.

The extension never talks to Claude directly. Both talk to the local server, which only lets in this extension: right after setup you press Connect in the panel, and any later Connect is approved in Claude Code. The contract between them is in [`docs/protocol.md`](docs/protocol.md).

## Quick start

Needs Chrome 116 or newer, [Claude Code](https://docs.claude.com/en/docs/claude-code/overview), Node 20 or newer and git.

1. **Install the extension** and pin it. Until it's on the Chrome Web Store: open `chrome://extensions`, turn on **Developer mode**, press **Load unpacked** and pick this repo's `extension/` folder. A welcome tab opens and ticks off the next steps as you do them. The plugin trusts the unpacked build only when you name it, so also add `export ANNOTATE_EXTENSION_IDS=ildbejnmicheddhpehjkiabgcjnnfble` to your shell profile and restart Claude Code.
2. **Install the Claude Code plugin**, once per machine:
   ```
   /plugin marketplace add crathgeb/annotate-for-coding-agents
   /plugin install annotate-for-coding-agents@annotate-for-coding-agents
   ```
3. **Start your dev site** the way you always do.
4. **In your site's repo, ask Claude Code to "set up Annotate for Coding Agents"** (or run `/annotate setup`). It finds your dev server, starts the local server and listens for your notes. Then press **Connect** beside your project in the side panel.

### Using it

- **Show the tools** with the pencil at the top of the panel or **Alt+A** (Option+A on a Mac). **V** select, **P** pin, **B** box, **E** circle, **A** arrow, **D** pen, **N** sticky note, **Esc** to stop.
- **Type your note** and press **Enter** to send it and open its conversation (**Shift+Enter** for a new line, **Esc** to keep it without sending). Click a note's number later to carry on right there on the page.
- **Ask about the whole page** at the bottom of the panel.
- **When Claude proposes something**, approve it, or pick "No, not quite" and say what you meant.
- **When it's done**, a Done card says what changed, with **Refresh page**, **Commit and open a PR** (needs the GitHub CLI), and **Undo** while the change is still only in your checkout.

Connecting later, from another browser profile or after you disconnected, shows a 4-digit code in the panel; Claude Code asks you to confirm it's the one you see. To use it on a staging or preview site, click the extension's toolbar button while you're on it and pick your project in the side panel; Chrome asks you to allow that one site. The panel's Settings cover showing the tools on every page, confirming deletes, screenshots, and the sites you've added.

## Commands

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

To work on the extension, load `extension/` unpacked and set `ANNOTATE_EXTENSION_IDS=ildbejnmicheddhpehjkiabgcjnnfble` (the unpacked build's id; anyone can build it, so the server only accepts it when you name it). To try a change, press the reload button on its card in `chrome://extensions`; pages it was on get fresh tools by themselves. After changing the server (`lib/`, `scripts/`), restart it: the panel says when a server is running older code.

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
