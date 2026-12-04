# Security

Annotate for Coding Agents runs a local server that can start Claude Code with access to your repository, next to web pages that may be hostile. Reports about anything that lets a page, another extension or another program on the machine get past that boundary are very welcome.

## Reporting a vulnerability

Please report it privately through a [GitHub security advisory](https://github.com/crathgeb/annotate-for-coding-agents/security/advisories/new), not in a public issue or pull request. Include what you did, what happened, and the version (`extension/manifest.json` and `package.json`).

You'll get an answer within a week. Once a fix is out, the advisory is published with credit to you, unless you'd rather not be named.

## In scope

- The local server (`lib/server.mjs`, `lib/pairing.mjs`): reaching its API without a connected extension's token or the local secret, from a web page (CORS, DNS rebinding, CSRF), another extension, or another user on the machine.
- Connecting: getting a token without the user's approval.
- The extension: a web page reaching the extension's privileges, or a content script getting more than the calls in `extension/lib/content-api.js`.
- Chat (`lib/chat.mjs`, `scripts/git-read.mjs`): page text that makes chat write files, run commands, read outside the repo, or send data anywhere but the panel.
- Page text that reaches a job's instructions outside the untrusted fence.

## Out of scope

- What a job does after you approve it. Jobs run in your Claude Code session with its permissions. See the README's [Security](README.md#security) section, and turn on Claude Code's sandboxing for more protection.
- Programs already running as your user, which can read your files anyway.
- Model behaviour inside the fence, for example chat repeating a page's misleading text back to you, unless it leads to one of the in-scope effects above.

## Supported versions

Only the latest release gets fixes.
