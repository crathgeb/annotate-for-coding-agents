# Privacy policy

_Annotate for Coding Agents: the Chrome extension and its Claude Code plugin. Last updated 4 December 2026._

Annotate for Coding Agents is free, open-source software ([MIT](https://github.com/crathgeb/annotate-for-coding-agents/blob/main/LICENSE)). It has no servers of its own, no accounts, no analytics and no tracking. The extension talks to one place only: a server that runs on your own computer, at `127.0.0.1`.

## What the extension handles

When you mark up a page of the site you're developing, the extension handles:

- **Your notes and drawings**: the text you type, the shapes you draw, and the page elements they're attached to (their position, a selector and a little of their text).
- **The page's address**, so notes stay with the page they belong to.
- **Screenshots of the visible page**, taken only when you send a note or message while the side panel is open (with a conversation's first message), and only on a tab where you've clicked the extension or pressed its shortcut. A setting lets you allow them without the click; turning it on asks Chrome for access to every site.
- **Your settings**, and a token that lets it reconnect to your local server.

## Where it goes

- **To the local server on your computer** (`127.0.0.1`), started by the Claude Code plugin in your own terminal. That server keeps your notes and screenshots in files under `~/.annotate-for-coding-agents/`, on your machine.
- **Into Chrome's own storage** on your computer: settings, the connection token, and a copy of notes made while no server was running.
- **Nowhere else.** The extension sends nothing to us or to any third party. It loads no remote code.

## Your coding agent

The local server passes your notes, the page's address and screenshots to **your own coding agent session** (today, Claude Code) so it can answer and, when you approve, make changes. What your agent does with them is governed by that agent's terms and privacy policy and your own settings. For Claude Code, see [Anthropic's privacy policy](https://www.anthropic.com/legal/privacy). This project receives none of it.

## What we don't do

We don't sell, share or transfer your data, use it for advertising, or use it to decide creditworthiness or lending. We don't collect it at all: everything stays on your computer and with the agent you chose.

## Removing it

Delete a note or conversation from the side panel. To remove everything, uninstall the extension (which clears Chrome's storage of it) and delete `~/.annotate-for-coding-agents/`.

## Contact

Questions or concerns: [open an issue](https://github.com/crathgeb/annotate-for-coding-agents/issues). Security reports: see [SECURITY.md](https://github.com/crathgeb/annotate-for-coding-agents/blob/main/SECURITY.md).
