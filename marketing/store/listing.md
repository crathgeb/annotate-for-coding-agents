# Chrome Web Store listing: Annotate for Coding Agents

What to paste into the developer dashboard. Every image and video is made by `node marketing/creatives/make.mjs` from the real extension. The title and summary come from `extension/manifest.json` (`name`, `description`); `npm run package` checks their lengths and builds the zip.

## Store listing tab

| Field | Value |
|---|---|
| Title (from the manifest, 70/75) | Annotate for Coding Agents – Draw on your site, chat and approve fixes |
| Summary (from the manifest, 131/132) | Mark up your localhost site and talk it over with Claude Code. Approve each fix, undo it, or send it to a worktree or GitHub issue. |
| Description | Paste [`description.txt`](description.txt) as it is (plain text; the store keeps line breaks and ignores Markdown). Phrases and where they go: [`keywords.md`](keywords.md). |
| Category | Developer Tools |
| Language | English |
| Icon | `extension/icons/icon128.png` |
| Screenshots (1280×800, in this order) | `marketing/creatives/store/screenshot-1-draw.png` … `screenshot-5-local.png` |
| Small promo tile (440×280) | `marketing/creatives/store/small-tile.png` |
| Marquee promo tile (1400×560) | `marketing/creatives/store/marquee.png` |
| Promo video | Upload `marketing/creatives/video/demo-1080p.mp4` to YouTube (unlisted is fine) and paste its URL |
| Official URL / Homepage | `https://crathgeb.github.io/annotate-for-coding-agents/` once GitHub Pages is on; the repo until then |
| Support URL | `https://github.com/crathgeb/annotate-for-coding-agents/issues` |

## Privacy tab

**Single purpose**

> Annotate pages of the website you are developing (boxes, arrows, pins, notes) and send those notes to your own coding agent session on your computer, so it can answer questions about the page and, when you approve, change your code.

**Permission justifications**

| Permission | Justification |
|---|---|
| `sidePanel` | The side panel lists your notes and their conversations with your coding agent, and is where you approve proposed changes. |
| `storage` | Keeps your settings, the token for your local server, and notes made while no server is running, in Chrome's local storage on your computer. |
| `scripting` | Adds the drawing tools to the page you're annotating, and to staging sites you choose to add. |
| `activeTab` | Lets the tools and a screenshot of the visible page run on the tab where you click the extension, without access to other sites. |
| Host: `http://localhost/*`, `http://127.0.0.1/*` | Your development site runs on localhost, and the extension's only server is the local one the plugin starts on 127.0.0.1. |
| Optional host: `<all_urls>` and single sites | Requested only when you ask: a single site when you add a staging or preview URL, or every site if you turn on "always allow screenshots". Never requested at install. |

**Remote code:** No, I am not using remote code. All JavaScript is in the package; the extension makes requests only to 127.0.0.1.

**Data usage**, collected or handled:

- [x] **Website content**: notes, the annotated elements' text and selectors, and screenshots of the visible page. They go only to the user's own local server and coding agent.
- [ ] Everything else (personally identifiable information, health, financial, authentication, personal communications, location, web history, user activity): not collected.

**Certifications** (tick all three):

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** `https://github.com/crathgeb/annotate-for-coding-agents/blob/main/docs/privacy.md` (move to the GitHub Pages copy once it's live).

## After the first upload

1. Copy the item's ID from the dashboard into `STORE_EXTENSION_IDS` in `lib/pairing.mjs`, and release a plugin update, so the local server accepts the store build. The unpacked build is then accepted only when `ANNOTATE_EXTENSION_IDS` names it.
2. Publish with **deferred publishing**, so approval can land before launch day.
