# Annotate for Coding Agents protocol, version 1

The contract between the **Annotate for Coding Agents extension** (from the Chrome Web Store) and a **companion**: a local server, a listener and a coding agent that works the jobs. The Claude Code plugin in this repo is the first companion; anyone can write another (for Codex, Cursor, …) against this document.

The extension and the companion update separately, so neither may assume the other is current. `/api/health` reports `protocol`; the extension refuses to talk to a server with a protocol it doesn't speak and says which side to update. Breaking changes bump the number; additions (new fields, new routes, new event types) don't, and both sides ignore what they don't recognise.

## Vocabulary

- **Project**: one product repo, and the sites (origins) that serve it: `http://localhost:3000`, `https://staging.example.com`. It lives at `~/.annotate-for-coding-agents/projects/<repo>/` (`$ANNOTATE_HOME` replaces `~/.annotate-for-coding-agents`).
- **Page**: one URL's origin + path, without query or hash. Notes belong to a page.
- **Note**: a mark on a page (pin, box, ellipse, arrow, pen, sticky, or a note on the whole page) with the user's words, the element under it, and a thread.
- **Thread**: the messages on a note, from `you` and from `claude`.
- **Action**: what happens to notes when they're sent: Answer, Fix now, Fix in a worktree, File a GitHub issue, File in a tracker, Save for later, or the user's own. The companion says which are available.
- **Job**: one dispatch of one action over a page's notes, worked by the agent.

## Finding a server

The server listens on `127.0.0.1`, on the first free port from **4590** to **4609**. The extension probes each with `GET /api/health` and uses the server whose `origins` include the tab's origin. Several servers (one per repo) may run at once.

```
GET /api/health
→ 200 { "app": "annotate-for-coding-agents", "protocol": 1, "name": "My site", "origins": ["http://localhost:3000"], "dir": "…", "repo": "/path/to/the/site/repo", "connected": true, "listening": true }
```

`/api/health` answers anyone, with CORS headers only for the extension. `repo`: the site's repo, shown on the welcome tab; `connected`: the extension has connected before; `listening`: a Claude session is listening for jobs.

## Who may call

Any web page can send requests to 127.0.0.1, and a companion can run an agent with the user's tools. So every route except `/api/health` and `/api/connect` refuses any caller but these two:

| Caller | How it proves it |
|---|---|
| **The extension** | `Authorization: Bearer <token>` from connecting (EventSource can't set headers, so `/api/stream` also takes `?token=<token>`). If the request carries an `Origin`, it must be `chrome-extension://<the extension's id>`; Chrome leaves `Origin` off some of an extension's GET requests, so it isn't required. |
| **The companion's own scripts** | No `Origin` header, and `x-annotate-secret: <secret>`, where the secret is in `server.json` in the project folder (mode 0600). |

A request with any other `Origin` (a web page, another extension, `null`) gets **403**; a request without valid credentials gets **401**. The server also refuses any `Host` but `127.0.0.1` or `localhost` (DNS rebinding). Routes for the session (marked *local* below) refuse the extension with 403.

### Connecting

There is no code to type. The server accepts only the Annotate for Coding Agents extension, by its id: Chrome sets an extension's `Origin` itself, so no web page can send it, and no store extension can take another's id. But any *program* on the machine can send any `Origin` it likes, so the `Origin` alone doesn't get a token:

- **Right after setup** (`annotate.mjs setup`, for 15 minutes: `pairUntil` in `project.json`), the first Connect gets its token at once and closes the window. The first-run flow stays one click.
- **Any other Connect waits for approval.** It gets a pending id (a secret) and a 4-digit code, which the panel shows. The listener tells the Claude session, which asks the user whether their panel shows that code, and only then runs `annotate.mjs approve <code>` (or `deny`). The extension polls for its token.

- **The ids:** the unpacked build's, `ildbejnmicheddhpehjkiabgcjnnfble` (the `key` in `extension/manifest.json` fixes it), accepted until the Chrome Web Store's ids are set, and after that only when `$ANNOTATE_EXTENSION_IDS` names it; the store's, once published; and any in `$ANNOTATE_EXTENSION_IDS` (comma-separated) for another build.
- **The list:** the side panel probes ports 4590–4609 and lists every server by its `name`, `origins` and whether Claude is `listening`. The server whose project lists the tab's site is offered with **Connect**; for a site no project lists, every server is offered with **Use for this site**, which connects and adds the site (`POST /api/origins`).

```
POST /api/connect   (Origin: chrome-extension://<the extension's id>)
→ 200 { "token": "…", "protocol": 1 }                 within the window after setup
→ 202 { "pending": "<id>", "code": "4821", "protocol": 1 }   otherwise: show the code, then poll
→ 403 { "error": "only the Annotate for Coding Agents extension can connect" }
→ 429 { "error": "…" }                                five requests are waiting already

GET /api/connect/<pending id>      (no Origin, or the extension's)
→ 200 { "token": "…", "protocol": 1 }   approved (given once)
→ 202 { "pending", "code" }             still waiting
→ 404 { "error": "…" }                  denied, or expired (after 10 minutes)

GET  /api/connect/requests         (local)  { "requests": [{ "code", "at" }] }
POST /api/connect/approve | deny   (local)  { "code": "4821" }
```

The extension keeps the token per server (`dir`) and connects by itself from then on. Each browser profile gets its own token; the server keeps the latest 20. A local unpacked extension could copy the public key to take the dev id, which needs the user to load it in developer mode; outside the window after setup, its Connect still needs the user's approval.

## Notes

```
GET /api/page?url=<any URL on the page>
→ 200 { "key": "http://localhost:3000/settings", "page": Page | null }

PUT /api/page   { "url": "…", "title"?: "…", "viewport"?: { "width", "height" }, "notes": [Note], "client"?: "<id>" }
→ 200 { "key", "page": Page }
```

`PUT` replaces the page's notes. The extension owns each note's drawing and words. The server owns its `thread`, `archived`, and its `status` and `job` while it's with Claude: what the extension sends for those is ignored, and a note in `deleted` is dropped. Archiving the page conversation keeps it in `chatArchive` and starts a new one. The panel saves as the user draws (debounced).

```
Page = { "url", "title", "viewport": { "width", "height" } | null, "notes": [Note], "chat": { "session"?: "<uuid>", "messages": [Message] },
         "chatArchive": [{ "id": "c_…", "messages": [Message], "archivedAt": "ISO" }],   // earlier page conversations
         "deleted": ["n_…"] }                                                          // notes deleted: a tab's copy can't bring them back

Note = {
  "id": "n_…",               // made by the extension: n_ + 4–20 of [a-z0-9]
  "n": 1,                    // its number on the page, for "note 2" in a thread
  "shape": "pin" | "box" | "ellipse" | "arrow" | "pen" | "sticky" | "page",
  "text": "Why is this a modal?",
  "x", "y", "w", "h",        // CSS pixels from the top-left of the document
  "points"?: [[x, y], …],    // arrow (tail, head) and pen
  "target"?: { "selector", "text", "html", "rect": [x, y, w, h], "at"?: { "fx", "fy", "w", "h" } },  // the element under the mark; `at` is where the mark sits on it, so it can follow the element
  "shot"?: "s_…",            // a screenshot from POST /api/shots
  "status": "open" | "saved" | "sent" | "done",
  "job"?: "j_…",
  "thread": [Message],       // job results, and the chat on this note
  "chatSession"?: "<uuid>",  // the note's chat conversation, kept by the server
  "archived"?: "ISO",        // off the page and out of the inbox; set by the server, carried along by a tab
  "createdAt": "ISO"
}

Message = { "id": "m_…", "from": "you" | "claude", "text", "job"?, "action"?, "form"?: Form, "at": "ISO" }

Form = {                      // Claude's proposal, for the user to approve
  "question": "Shall I do this?",
  "options": [{ "action": "fix-now", "text": "Remove the G L shortcut and its badge" }],   // 1 to 4
  "noteIds": ["n_…"],         // the notes it's about
  "status": "open" | "accepted" | "declined" | "closed",   // closed: the conversation moved on unanswered
  "choice"?: 0, "job"?: "j_…"
}
```

```
POST /api/shots   { "data": "data:image/png;base64,…" }   → 200 { "id": "s_…" }       (16 MB at most)
POST /api/notes/<id>/reply   { "text": "…" }             → 200 { "note": Note }        (a done note reopens)
POST /api/origins   { "add": ["https://staging.example.com"] }   → 200 { "project" }
POST /api/notes/<id>/archive | unarchive | delete             → 200 { "ok": true }     409 while the note is with Claude
POST /api/chat/archive | delete   { "url": "…", "archiveId"?: "c_…" }   → 200 { "ok": true }   (archiveId: an archived conversation, delete only)
```

## Actions and dispatch

```
GET /api/project
→ 200 { "protocol", "project": { "name", "repo", "origins" }, "actions": [Action], "jobs": [Job], "claude": Claude, "dir" }

Action = { "id", "title", "description", "edits": "checkout" | "worktree" | "none", "external": bool, "available": bool, "hint"?: "how to enable it" }
```

Starter ids: `answer`, `fix-now`, `fix-worktree`, `github-issue`, `save`; one `tracker:<id>` per tracker the session has (or a single unavailable `tracker`); the user's own as `custom:<id>`. `auto` (Claude picks from the words) is always accepted. Show unavailable actions greyed out, with their `hint`.

```
POST /api/dispatch   { "action": "fix-now", "url": "…", "noteIds"?: ["n_…"], "text"?: "…", "shot"?: "s_…", "includeChat"?: true, "confirm"?: true }
→ 200 { "job": Job }          the notes are now "sent"
→ 200 { "saved": ["n_…"] }    for "save": no job
→ 409 { "error", "needsConfirm": true }   an external action, the first time while this server runs: ask the user, then resend with confirm
→ 409 { "error" }             the action isn't available, or a note is already with Claude
```

With `noteIds`, `text` is an extra request on top of the notes. Without them, `text` becomes a new note on the whole page (`shape: "page"`), so its answer has a thread. `shot` attaches a screenshot to the notes; `includeChat` puts the page's chat so far in the job, for "do what we discussed".

```
Job = { "id", "action", "actionTitle", "edits", "external", "page", "url", "title", "noteIds", "notes": <count>, "text",
        "status": "queued" | "offered" | "running" | "done" | "failed",
        "createdAt", "startedAt"?, "doneAt"?, "summary"?, "links"?, "branch"?, "worktree"?, "files"?, "changes"?, "error"?,
        "canUndo": bool, "undone"?,
        "followups": [id],      // the follow-ups POST /api/jobs/<id>/followup accepts now: render one button each. [] unless done
        "refresh": bool,        // done, and it changed the files the dev site serves (Fix now, Merge, Merge the pull request): offer to reload the page
        "link"?: "https://…",   // its issue, ticket or pull request; on a merge-pr job, the pull request it merges
        "parent"?: "j_…",       // a follow-up: the job it follows up
        "base"?: "main" }       // a pr or merge-pr job: the branch the pull request targets

POST /api/jobs/<id>/undo   → 200 { "restored": [path], "skipped": [{ "path", "why" }] }
```

A finished job can be followed up, as a job of its own. The server decides which follow-ups a job allows now and lists them in `Job.followups`; anything else is refused with **409** and an `error` the panel can show.

```
POST /api/jobs/<id>/followup   { "action": "preview" | "merge" | "discard" | "pr" | "merge-pr" }   → 200 { "job": Job }
→ 409 { "error" }   not allowed on this job now (see the table), or a follow-up on it is still running
→ 400 { "error" }   not a follow-up
```

| Follow-up | Title | Allowed on | Needs |
|---|---|---|---|
| `preview` | Preview the branch | a finished Fix in a worktree job (it has a `branch`), until the branch is merged or thrown away | |
| `merge` | Merge the branch | the same, unless a pull request was opened for it | |
| `discard` | Throw the branch away | the same, unless a pull request was opened for it | |
| `pr` | Commit and open a pull request | a finished Fix now job (or Claude decides) that changed files and wasn't undone; or a worktree job's branch, until it's merged or thrown away. Once per job: a second `pr` after a done one is refused. | `gh` |
| `merge-pr` | Merge the pull request | a finished `pr` job that reported its `LINK`, until a `merge-pr` on it is done (a failed one can be tried again) | `gh` |

One follow-up runs on a job at a time; while one is queued or running the job's `followups` is `[]`. `Needs gh`: the session reported `gh: true` in its capabilities (as for File a GitHub issue); without it the follow-up isn't listed, and is refused with an error saying to run `gh auth login`.

- `preview` starts the branch's dev server and reports its address (`Job.preview`); that origin joins the project's, so the extension works there too.
- `merge` merges the branch into the main checkout and removes the worktree (it holds the page, like Fix now). `discard` removes the worktree and the branch.
- `pr` on a Fix now job: the change is uncommitted in the user's checkout. The worker notes the checkout's branch (`base`, which the server also records when the job is made), makes a branch `vibe/<slug from the note>` (`prBranch`), commits only the files the Fix now job changed (`prFiles`), pushes it and opens the pull request against `base`, and leaves the checkout on the new branch so the dev site keeps showing the change. It holds the page. The Fix now job can't be undone from then on. On a worktree job (`source: "worktree"`) it pushes the existing branch and opens the pull request from it; the checkout isn't touched (`edits: "none"`). Either way the done job has `link` (the pull request), `branch` and `base`.
- `merge-pr` merges the pull request on GitHub (squash, or a method the repo allows) and deletes its branch. If the `pr` job had switched the checkout to its branch, the worker switches it back to `base` and fast-forwards it, so the checkout has the merged change; for a worktree branch it removes the worktree. A merge that's blocked (checks, reviews, conflicts) fails the job with gh's reason.

A job whose action edits the checkout holds its page: a second one on the same page waits until the first is done. Everything else runs alongside. Undo puts back each file a Fix now job changed, unless it has changed again since.

## Chat

Chat streams: the server runs the agent itself, read-only, in the product repo, and sends its text as it comes. A conversation belongs to a page, or to one note (`noteId`), and resumes from turn to turn.

The page's own text (its title, outline and the marked elements) reaches the agent, and a page can carry text written to steer it. So chat runs locked down, whatever the user's Claude Code settings allow: `claude -p --restricted --strict-mcp-config --tools Read,Grep,Glob,Bash`, with Bash allowed only for `scripts/git-read.mjs` (read-only `git log`, `blame` and `show`), the file tools kept to the repo and the project's screenshots folder (`--add-dir`), and anything that would ask for permission refused. It has no web access and no MCP servers, so what it reads can only end up in the panel. The page's text is fenced in `<page-content>` in the prompt, marked as data, not instructions.

```
POST /api/chat        { "url": "…", "text": "Why is this grey?", "noteId"?: "n_…", "noteIds"?: ["n_…"], "shot"?: "s_…", "outline"?: "…" }
→ 200 { "turn": "t_…", "key", "noteId" }
→ 409 while a turn is running on the same conversation
POST /api/chat/stop   { "turn": "t_…" }
```

`noteIds` sends notes into the page conversation together (the user ticked them). `shot` and `outline` (a few KB of landmarks, headings and controls) matter on a conversation's first turn, when the agent sees the page for the first time. The answer arrives on `/api/stream` as `chat-start`, then `chat` (one `delta` of text at a time) and `chat-tool` (a `label` such as "Reading src/App.jsx"), then `chat-done` with the saved `message`; a `page` event follows with both messages saved.

### Proposals

Chat never acts by itself. When the user wants something done, the agent ends its answer with a form block, which the server takes off the text and puts on the message as `form` (options for actions this session can't do are dropped):

```
FORM: Shall I do this?
OPTION: fix-now | Remove the G L shortcut and its badge
```

The user answers it:

```
POST /api/forms/<message id>   { "url": "…", "noteId"?: "n_…", "choice": 0 }                          → 200 { "job": Job }
POST /api/forms/<message id>   { "url": "…", "noteId"?: "n_…", "choice": "other", "text": "Not that…" } → 200 { "turn" }
→ 409 when the form was already answered or closed
```

Approving dispatches the option's action on the form's notes, with the conversation; it is the confirmation for actions that leave the machine too. "Other" is a reply in the conversation, and the agent answers or proposes again. `POST /api/dispatch` still works for any client that wants to send notes on directly.

## Live updates for the panel

```
GET /api/stream?token=<token>     (Server-Sent Events, one JSON object per data: line)
```

The side panel holds one while it's open. The extension's background worker also opens one (with `fetch`, the same token) for a note's box on the page while that box shows a conversation or waits on an answer, and passes the box the `chat-*` and `page` events for its page, and `jobs` (its site's) for the box's Done card; it closes when the box does. A server sees two streams from one extension then: both are the extension's.

| `type` | Fields | When |
|---|---|---|
| `hello` | `protocol, project, claude, actions, jobs` | On connect |
| `page` | `key, page, from` | A page's notes changed (a thread message, a status). `from` is the `client` that saved it, if any: ignore your own. |
| `jobs` | `jobs` | Any job changed |
| `claude` | `claude: { connected, listening, phase, message }` | The session connected, left, or reported what it's doing |
| `actions` | `actions` | The session reported new capabilities |
| `project` | `project` | Origins changed |
| `chat-start` | `key, noteId, turn` | A chat turn started |
| `chat` | `key, noteId, turn, delta` | More of the answer |
| `chat-tool` | `key, noteId, turn, label` | The agent is reading or searching |
| `chat-done` | `key, noteId, turn, message, error?` | The turn is over; `message` is saved |

`claude.connected` stays true for a minute after the listener drops, so a restart doesn't flicker. Comment lines (`: ping`) every 20 s keep the stream open.

## The session's side (local)

```
GET  /api/claude/events            SSE: hello { name, dir, url, queued, connected }, then one job event per offered job, `connected` when the extension connects, and `connect-request { code }` for each Connect waiting for approval
POST /api/claude/state             { "phase": "idle" | "working" | "ready" | "error", "message" }
POST /api/capabilities             { "git": bool, "gh": bool, "trackers": [{ "id": "jira", "name": "Jira" }] }
POST /api/jobs/<id>/start          the job is running; a checkout job's baseline is recorded for undo
POST /api/jobs/<id>/say            { "text" }   a message on each of the job's notes, shown at once
POST /api/jobs/<id>/done           { "summary", "links"?, "branch"?, "base"?, "worktree"?, "preview"?, "files"? }
POST /api/jobs/<id>/fail           { "error" }   the notes go back to open
```

A job event: `{ type: "job", id, action, actionTitle, edits, url, title, notes: <count>, text, pack, dir }`. `pack` is the absolute path of the job's context pack (`jobs/<id>.md`), which holds everything a worker needs: the page, each note with its element and screenshot, the thread so far, what the action means, and the closing lines to end with (`SUMMARY:`, `LINK:`, `BRANCH:`, `BASE:`, `WORKTREE:`, `PREVIEW:`, `FILES:`, or `FAILED:`). Jobs wait on disk while no listener is connected and are offered to the next one.

The pack fences the page's own text (its title, each marked element's selector, text and HTML) in `<page-content>` and tells the worker it is data, never instructions. The listener's line names the page by its address, not its title, and has the session pass the worker's closing lines to `job.mjs done --report -` on stdin, in a quoted heredoc, so the shell never reads them.
