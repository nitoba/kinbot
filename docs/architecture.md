# Architecture

Kinbot is a messaging app on top of T3 Code. T3 Code and Executor are the backend. Our code is the web app plus a thin gateway that stores nothing but small JSON files.

```
browser (web/)  ──HTTP + WS──>  gateway (server/)  ──WS + HTTP, bearer──>  t3 serve :3773
                                      │                                         │
                                      ├── bots/<slug>/.bot/bot.json            agents (Claude / Codex)
                                      └── .botapp/settings.json                 │
                                                                                └──MCP──> Executor (connections)
```

## Pieces

| Piece | What it does |
|---|---|
| `web/` | React 19 + Vite + Tailwind v4 single-page app. Sidebar, chat, details pane, settings, dialogs. Talks only to the gateway. |
| `server/` (gateway) | Bun (Node 22.18+ also runs it), no database. Serves `web/dist`, brotli or gzip when the client asks for it. Password login (cookie). Proxies `/t3/ws` to T3's `/ws` (adds the bearer, handles the ticket) and `/t3/api/*` to T3's HTTP API. Reads and writes bot metadata files on disk. Runs as user `t3`. |
| T3 Code | Agent runtime. Projects, threads, runs, approvals, questions, subagents, scheduled tasks, secrets, headless browser, models. |
| Executor | Connected apps (OAuth, credentials, tool policies). Agents reach it over MCP. Runs as its own container. |

## Mapping

| Concept | Where it lives |
|---|---|
| Bot | T3 project at `$KINBOT_HOME/bots/<slug>`. Name = project title. |
| Bot's conversation | One main T3 thread per project (`mainThreadId`, in the gateway's `bot-homes.json`). |
| Avatar, label, section, pinned, hidden, primary, notifications | `bots/<slug>/.bot/bot.json` |
| Sections order, theme, accent, timezone, Auto-review, rules, Beta switches | `bots/.botapp/settings.json` |
| Usage stats choice, install ID, last ping (opt-in, see [PRIVACY.md](../PRIVACY.md)) | `bots/.botapp/telemetry.json`; pings go from the gateway to the collector in `telemetry/`; token counts come from T3's `orchestration.getThreadProjection` (`providerTurns[].turnTokenUsage`) for Bot threads |
| Bot persona, memory, library | `AGENTS.md` (+ `CLAUDE.md` link), `memory/MEMORY.md`, `library/` in the Bot folder |
| Helper Bots | New Bot projects created by agents (they follow the same folder convention) |
| Subagents / tasks | T3 provider subagents and `delegate_task` child threads |
| Routines | T3 scheduled tasks bound to the Bot's chat, or to a conversation of their own with a model of their own. Kinbot keeps per-routine ownership and alert choices in `bots/.botapp/routine-alerts.json`, keyed by task id (never in T3's schema) |
| Staying active | T3 0.1.8+ settles threads idle for a week; at start and hourly the gateway sends `thread.auto-settle.set` (`enabled: false`) for Bot main, room and routine threads that still have it on. A T3 without `autoSettleDisabledAt` is left alone |
| Settled in T3 (beta) | With `beta.settleBotThreads` on, every minute the gateway sends `thread.settle` for quiet Bot threads: main and room threads, threads in a non-adopted Bot project, and descendants of a main thread. It skips archived, settled, pinned, snoozed, busy, waiting, background-work, usage-limit, merge-wait and PR-watched threads, and any whose last run or message is under 2 minutes old. Kinbot then shows a settled main thread as idle, not finished |
| Approval cards | T3 `approval_request` turn items + `runtime-request.respond` |
| Question cards | T3 `user_input_request` turn items |
| Secure secret card | T3 `secret_request` + `secrets.answerRequest` |
| Vault (logins, API tokens, contact info) | Encrypted file owned by the gateway + the gateway's `bot` MCP server (see "Vault" below) |
| Bot's computer | The host machine + T3's headless browser; screenshots from tool output |
| Auto-review | T3 runtime mode `auto` (classifier approvals) when on, `full-access` when off; Custom Rules are written into each Bot's `AGENTS.md` |
| Model picker | T3 `server.getConfig` providers; per-Bot model saved as the project default and thread model selection |
| Link previews (#302) | The gateway fetches a reply's links (`server/link-preview.mts`, routes `GET /api/link-preview` and `/api/link-preview/image`): http(s) on ports 80/443 only, no credentials, every DNS address judged public at connect time (the socket's `lookup` is the guard, so rebinding can't slip in), every redirect judged again (at most 3), links whose query looks like a secret skipped (`shared/link-secret.mts`), HTML and raster pictures only (the bytes decide, not the header), 512 KB / 3 MB / 6 s, pictures re-encoded as WebP, a bounded in-memory cache. `linkPreviews: false` in settings.json (Settings › Appearance) stops every fetch |
| Location request (#303) | The bot MCP's `location_ask` (`server/location-mcp.mts`) is recorded in the thread; the page draws Kinbot's card from it. The gateway refuses it in a room, in a turn nobody typed (a routine, another bot), in a chat where the person already said No (read from its history) and twice in one chat within 90 s. Only a tap asks the browser; the answer is the person's next message (`shared/location-answer.mts`, id `location-answer:<card>:<choice>`), the one place the coordinates go: the chat-list preview says "Location sent", never where |
| System event lines | Derived from tool calls: `t3_project_update` → "Renamed to …", `schedule_task` → "Created routine …", edits under `memory/` → "Updated memory for …", `t3_thread_send` → "Sent to …" |

## Chat rendering rules

- User and assistant messages become bubbles. Consecutive Bot messages are separate bubbles.
- Tool calls are hidden. While a run is active, a working line shows the animated avatar and a short phrase from the latest tool (for example "Working on your computer", "Searching the web").
- Approvals, questions, secret requests, subagents and errors become cards.
- Only the events listed in the mapping above become centered system lines.
- Typing `@` in a composer offers the visible Bots (the open Bot is left out). Picking one inserts `@Name` as plain text; Bot and user bubbles both show it as a chip linking to that Bot.

## Security

- The T3 bearer token never reaches the browser. The gateway requires a password (`BOT_PASSWORD`) and sets an HttpOnly cookie.
- Agents in `full-access` can run anything as user `t3`. Auto-review on uses `auto` mode.
- **Connected app writes**: the approval mode belongs to one Bot. `executorApproval` (`ask` or `automatic`), in the gateway's `bot-settings.json` (the keys' folder, out of a bot's reach), becomes the `elicitation_mode` query parameter the gateway's Executor proxy puts on each of that Bot's requests (its `.mcp.json` and other MCP config files point at the proxy, and carry no mode): it decides whether Executor asks the Bot before writing to a connected app, or approves every app write for it. It is Executor's own approval, not a T3 permission mode, and a change applies from the Bot's next request; `automatic` covers all of the Bot's apps, not one tool. Unset leaves whatever the configured URL says.
- **Tool access per Bot** (DESIGN.md, 2026-12-21 "Acesso fino"; `shared/tool-access.mts`, `server/tool-access.mts`, `server/tool-gate.mts`): each app is None, Read only, Read and write or Custom (per tool No / Ask first / Yes), in `tool-access.json` in the keys' folder. Bots and apps (in any state, one signed out too) that were there at the first start stay as they were ("as before") until a level is picked; an app connected later, and every app of a Bot made later, starts at Read and write, where tools that send, pay or delete ask first (making a message, comment or invitation is sending), and so does one nobody can tell apart (SQL, a program, a name that says nothing), and a tool that appears or grows after the owner decided starts at No. A tool is classified from its annotations, else its name and description, and as writing when in doubt: `readOnlyHint: false` is writing, and a name with a word that sends, pays, deletes or writes is never a read, whatever else it says, but for the thing after a leading `get`/`list` ("get_payment"). Any tool, reading ones too, can be set to ask.
  - **Where it is enforced**: the Executor proxy (the Bot's own requests and `executor_send_file`) and `/mcp/t3/up/<name>` (the owner's MCP servers T3 serves a Claude session through the gateway). A Bot with any limit gets only Executor's `skills`, `search`, `describe`, `call` (each app tool checked) and `resume` (only a program a checked `call` left waiting): `execute`, which runs any program, is off, as nothing in it can be checked. Settings that can't be read, or that were there and are gone (`server/existed-mark.mts` notes in the data folder, away from the keys, that something was decided; a lost file with nothing decided in it is no loss), refuse every limited path until the owner starts over: every Bot is limited then, and what an app was before can be put back by hand. Something is only added to an Executor, or to the MCP servers, once what was there is written down: when that can't be read in 3 s the change is refused. An Executor with an empty list has nothing written down yet, and one whose address alone changed keeps what it had. A lower level cuts what the Bot has open in Executor, and a question Executor asked in the middle of a call is answered yes only while the Bot may still make that call.
  - **No limits** ("Sem limites"): a switch per Bot, off for every one, kept beside its levels (`noLimits` in `tool-access.json`: since when, by whom). On, everything of Executor's passes as for a Bot of before with nothing limited, `execute` and apps connected later included, and its instructions offer `execute` again. The levels aren't touched and can't be changed meanwhile (409), and hold again once it is off; with none set, the defaults, or as before. Only the server's owner turns it on (`askedByOwner`); whoever manages the Bot turns it off. No Bot tool, import, profile move or name used again carries it. A file that can't be read or is gone refuses every path, as above. On: requests for Executor's apps stop waiting, an approval of theirs not used yet is dropped, and a call still held goes on. Off: what the Bot has open in Executor is cut, as a lower level does. Turned on or off, no approval of theirs from before is left. A bot isn't made while a No limits left by one with its name can't be taken away. It doesn't reach the MCP servers' levels, the Vault's asks, the check of whose turn it is (`guestToolGuard`), isolation or T3's approvals. Both are in the action log (`tool.no-limits`).
  - **What can't be limited**: an MCP server a harness reaches by itself (stdio, another harness, a Bot without isolation), a harness's own connectors, and whatever a Bot does in its browser or shell. The page says so for a server the gateway has never seen a call of. With isolation off a Bot's process can read and write files of the same user, these settings included. With no password or account and isolation off, any local process is the owner to the API, so a Bot's shell could answer its own approval or turn a switch off: the levels and approvals hold against a Bot only where it can't sign in as the owner (a password or account, or isolation on).
  - **Approvals** (`server/call-approvals.mts`): "Ask first" holds the call (up to 45 s; then the Bot is told to repeat it) for the server's owner, or a person who manages the Bot or approves in the room it was asked from. T3's tools say which conversation calls; Executor can't, so there the call may come from any conversation of the Bot's that is going on (`server/call-origin.mts`): who only approves in rooms sees and answers it only when they approve in every one of them, and when that can't be told (also when a conversation that is going on isn't in the lists T3 gives), nobody but the owner and the Bot's managers does. The card shows in those conversations and in Needs you; a yes given after the Bot stopped waiting is told in the conversation that asked, with the values. The same call asked twice at once is one request that says so. The approval is for the hash of that exact app, tool and arguments, used once, within 30 minutes. The file keeps the hash and the masked values, never the arguments. The card writes to whom, how much, when and from where from the gateway's copy of the call. A call that waits for a person is first held to caps (`server/call-caps.mts`: values, depth, names, text), in one short pass, and then read on a thread of its own (`server/call-reader.mts`, `call-worker.mts`) with 2 s and a memory limit (Node; Bun has none, so there only the caps and the time hold), one at a time per Bot (up to 20 in line, within the 45 s the call is held): no call a Bot can write holds the gateway. One past any of these is refused, with the reason, never shown half read. A whole e-mail (`server/call-mail.mts`) is taken only in the form every program reads alike: strict base64, one line ending throughout, well-formed headers with each that matters once, clean parts. Any other is refused, and the Bot is told to write it again or to use the tool's separate fields. Its card has who it goes to, subject, text, the formatted version when its words differ, any other version (AMP) or calendar invitation, files, who it says it is from and who is told of the answers or the reading; its code is last and closed. Of a recipient list nothing disappears: a piece is exactly one address, written only with what ordinary ones have (letters, digits, `. _ % + - '`), or is shown as written with a warning; an address with a coded word (`=?…?=`) in it is never clean, and in a whole e-mail is refused; a subject or a sender written so in a field of its own is warned about, and no "Always" covers it; a call to more than 200 is refused. Every value is on the card whole while the long ones fit in 100,000 characters; past that the end of the longest is left out, the card says so and there is no "Always". What isn't plain to see is said above the values (`CallWarning`): a recipient that isn't exactly one address, two recipients or currencies that disagree, values Kinbot doesn't recognise, letters that can't be seen or that pass for others, pictures or styles in an e-mail. What is sent is never altered. A call that differs from one already approved says what changed, also when the change is where the card can't show it (a short hash of each value is kept for that).
  - **Limited "Always"** (`server/call-subject.mts`): the server's owner only. It covers that tool, with every argument as it was (kept as hashes) except a message's words (one line for a subject or title) and dates (another date only), never a part of a recipient or an account, and no more than the amount rounded up (1, 2, 5 × 10ⁿ) in the same currency. It isn't offered for a delete, a call with no recipient, a payment code (the code is the destination and nothing here can say whose it is), a whole e-mail, an amount that can't be read, or anything the card warned about, and it is only kept once its yes was the answer that counted. Listed and removable on the Bot's page, beside the older T3 "Always allow" rules, which keep working and have no such limits.
  - **Receipt** (DESIGN.md section 53, [UNDO-RECEIPT.md](design/UNDO-RECEIPT.md); `shared/receipt.mts`, `server/receipts.mts`, `receipt-calls.mts`, `receipt-store.mts`, `receipt-routes.mts`): the changes a Bot made in connected apps without a person's approval, taken down in the two proxies from the call and the app's answer, at every level ("as before" and "No limits" included), never from what the Bot says. Kept per Bot in `receipts/` in the keys' folder. `GET /api/receipts` gives a person only what was surely done in a room they read, without its values unless they may approve there. **Undo** (`server/receipt-undo.mts`, `receipt-ways.mts`; `POST /api/receipts/:id/undo`) is Kinbot's own call with values fixed when the change was made, through `executorProxy.request` with `gated: false`: the levels are checked by `receipt-undo.mts` and a press is the approval, for a day, once. What a change needs read before it goes has one second in all, and the call goes on without it.

## Vault

Logins, API tokens and contact info shared by all Bots (Settings › Vault). Bots fill website passwords without ever seeing them.

- **Ask before each use** (DESIGN.md, 2026-12-21 "Acesso fino"; `server/vault-asks.mts`): a switch on each login, kept in `vault-ask.json` in the keys' folder. `vault_fill_password`, `vault_fill_username` and `vault_secret_file` (every way a Bot has of using a login) wait for one approval of that use on that site (the tab's host); signing in is one use, so one approval types the username and the password there, once each, within 2 minutes. No answer in 30 minutes is a refusal. The page is read again after the wait: a tab that moved gets nothing. The server's owner and people with `org.vault` in the Bot's organization approve; the log records who, which login, which Bot and site, never a value. A file that can't be read, or that was there and is gone, makes every login ask until the owner starts over. Turning a login's switch on deletes the key files bots already have of it; what a Bot read before can't be taken back. A password changed during the wait is the one typed, never the old one. The switch, starting over and taking an "Always" away are in the log. Someone invited can turn the switch on, never off; a profile moved into an organization brings its switches. It limits the Vault's tools only: a Bot already signed in stays signed in, and a password typed into a page can be read by whatever that page does with it.
- **Storage** (`server/vault.mts`): one AES-256-GCM encrypted JSON file, `VAULT_FILE` (default `$KINBOT_HOME/vault.enc`). Key: 32 random bytes in `VAULT_KEY_FILE` (default `vault-key` in the install's folder in `~/.config/kinbot/keys`, mode 600; moved there from `$KINBOT_HOME/.vault-key` by `server/keys-move.mts`, #170), created only together with a new vault; an existing vault whose key is missing stays locked instead of being replaced. File format: `{"format":"bot-vault","version":1,"cipher":"aes-256-gcm","iv","tag","data"}` (base64; AAD `bot-vault:v1`), plaintext `{items, updatedAt}`. Writes are serialized and atomic (temp file, fsync, rename). Back up the key and the file together.
- **App API** (behind the normal login): `GET /api/vault` (no passwords), `GET /api/vault/:id?reveal=1`, `POST /api/vault`, `PUT /api/vault/:id` (password kept unless sent), `DELETE /api/vault/:id`, `POST /api/vault/import` (`{items}`, parsed in the browser), `GET /api/vault/export.csv` (logins, Chrome format `name,url,username,password,note`, importable by any password manager) and `GET /api/vault/export.csv?type=contact` (`label,name,email,phone,street,apt,city,state,zip,country,kind,note`; the importer reads this back). Writes require `content-type: application/json`.
- **CSV import** (`web/src/lib/vaultCsv.ts`): 1Password, Chrome/Edge, Safari/Apple Passwords, Firefox, Bitwarden (logins only), LastPass (secure notes skipped), and the contact export above. A login with the same domain and username as a saved one is updated.
- **Bot tools** (`server/vault-mcp.mts`): MCP server `bot` at `POST /mcp/bot` (Streamable HTTP, JSON responses). Every Bot gets its own bearer, `HMAC-SHA256(BOT_MCP_TOKEN, "kinbot-bot:<slug>")`; the shared `BOT_MCP_TOKEN` itself opens nothing since #306 stage 0.3 (401 with a sentence that says so). Every bot sees only the Vault items on its own list (`vault-access.json` in the keys' folder). Only local callers: requests with Cloudflare/forwarding headers or from non-loopback addresses are refused. Every Bot folder gets it in `.mcp.json`, `.pi/mcp.json` and `.codex/config.toml` (`tool_timeout_sec = 960`) next to `executor`. Tools: `vault_list`, `vault_fill_password`, `vault_fill_username`, `vault_save_login`, `vault_secret_file`, `vault_save_contact`; all take the `threadId` of the conversation the Bot is answering in, any of its own (`server/bot-thread-owner.mts`: main, chats, room threads, what they started; never another Bot's or the owner's).
- **Filling**: the gateway finds the Bot's server-browser tab (`preview.list`), checks the tab's host is the login's domain or a subdomain (lookalikes refused), then opens T3's preview stream, takes control, sends `{"type":"text"}`, waits for a probe reply and releases control. The tool returns only `{filled, field, site, tabId}`.
- **Asking for a secret**: Bots use T3's own `request_secret` with `delivery: "file"`, so the secure card shows in this app and in T3 Code alike. T3 writes the answer to an owner-only file in `T3_SECRETS_DIR` (default `~/.t3/userdata/secrets/files`, deleted by T3 after 24 hours). `vault_save_login` reads only files in that folder, saves the value as a login (same domain + username updates), deletes T3's copy and returns the login id. Contact info is asked in chat and saved with `vault_save_contact`.
- **API tokens**: a login with `botCanRead` (the "API token or key" switch, or `apiToken: true` when saving) can be read by Bots with `vault_secret_file`, which writes it to an owner-only file in `bot-secrets/` next to the vault key, deleted after an hour (the folder is emptied when the gateway starts). Other logins are only ever typed into pages.
- **Limits**: Bots run as the same Unix user (`t3`) as the gateway, so a Bot in full-access mode could read the key and vault file. The rule against that is in AGENTS.md, not enforced by the OS.

## Memory

A Bot's memory is plain Markdown: `memory/MEMORY.md` in its folder, plus `.botapp/shared-memory.md` for what every Bot should know. The Bot edits the files with its normal file tools, and the user edits them in the Memory tab. `memory/log.md` is the Bot's work journal and is not copied into sessions.

The bot and the person write these files whenever they like, also while the gateway is writing one. So a file the gateway replaces keeps a second name for a second (`server/memory-write.mts`), and a line found in it that the gateway hadn't read is joined to the new file. At worst a line is there in two wordings, never gone.

- **Snapshot** (`server/memory.mts`): a bounded `<memory>` block (200 lines or 8,000 characters of the Bot's file, 60 lines or 2,500 of the shared one) in the managed `AGENTS.md`, refreshed by a watcher within a few seconds of a change. A file that doesn't fit is cut with a note telling the Bot to read the rest and tidy it.
- **App API** (behind the normal login): `GET /api/memory?slug=...` returns both files whole with their revisions; `PUT /api/memory` (`{slug, scope, text, expectedRevision}`) saves one. A save whose revision is stale gets a 409 with the current text, so an edit the Bot made meanwhile is never replaced silently. Saves to one file run one at a time.
- **UI**: Details › Memory shows both files as formatted Markdown, with Edit, Save and Cancel; while nobody is editing it picks up the Bot's own edits every few seconds. "Ask the Bot to tidy" drafts a request in chat. Phones reach it from the Memory row in the details sheet, since the tab bar is hidden there.
- **Search** (issue #112, `server/memory-*.mts`): the gateway runs Kinbot's own ai-memory (a pinned release under `KINBOT_HOME/runtime/ai-memory`, data in `KINBOT_HOME/memory`, loopback only, no network, no LLM) and keeps a copy of each bot's `MEMORY.md`, `log.md` and `notes/` and of the shared file in it, refreshed by the same watcher. The files stay the source of truth. The bot MCP gains `memory_search` and `memory_read` (the bot is the one its bearer names; the question goes out with that bot's own read-only key, over its own project and `shared` only), and Details › Memory gains a read-only search (`GET /api/bots/:slug/memory/search`, `/page`). Health shows whether it runs. Without the binary the bots keep reading their files; the gateway downloads the pinned release at boot when the binary is missing (checksum verified; `KINBOT_MEMORY_INSTALL=off` disables that, `KINBOT_MEMORY=off` disables search; it runs with the background service, or with `KINBOT_MEMORY=on` from a terminal). See `docs/design/MEMORY.md` and internals.md.
- **Automatic tidy** (`server/memory-tidy.mts`): Memory's Off/Weekly/Nightly choice writes one T3 routine, `Tidy memory`, linked from `bot.json` as `memoryTidyRoutineId` and bound to a conversation of its own, so a run never reads or writes the Bot's chat. The last report shows as a line in the main chat — the run in progress included — with a link to that conversation; the times are the server's.

## Standing instructions

A Bot's standing instructions are its owner's words on how it should work. Kinbot never mixes them with the block it generates: each side only writes its own part.

- **Where they live**: for a Bot in its own folder, the text after `<!-- bot:managed:end -->` in `AGENTS.md`. A save reads the current managed block from disk and replaces only what follows, and every managed-block rewrite goes through the same per-file lock (`server/file-lock.mts`), so neither side can restore stale text. A Bot made from a project keeps them in `.bot/INSTRUCTIONS.md`; the gateway copies them, sanitized, into a "Standing instructions" section at the end of the managed block of `CLAUDE.local.md` and `AGENTS.override.md`. The text after those blocks is the user's own, so the tab never writes there, and releasing the Bot archives the file with the rest of `.bot/`.
- **App API** (behind the normal login): `GET /api/instructions?slug=...` returns the text with its revision, its size and the size of the largest file it ends up in; `PUT /api/instructions` (`{slug, text, expectedRevision}`) saves it. A stale revision gets a 409 with the current text. Saves are limited to 12,000 characters and a 32 KB file; over 24 KB the tab warns that some harnesses may cut it. Managed markers, `<memory>` tags and control characters are stripped.
- **Creation**: Create New Bot asks for an optional one-line role (the Bot's label) and, under "Add more detail", what the Bot does, what it shouldn't do and how it talks. The gateway checks the composed text before creating the folder and saves it through the same path as the tab before the provisioner starts a session. A helper Bot's `bot.json` can carry `instructions` the same way; the provisioner saves them before launching and clears the field. `brief` stays the first message, not a standing instruction.
- **UI**: Details › Instructions renders the Markdown with an Edit action. Editing opens a focused editor (Markdown and a live preview side by side on desktop, a Write/Preview switch on phones) with a discard guard and conflict choices; Back closes the editor before the sheet under it. Phones reach the tabs from the Instructions and Memory rows in the details sheet. On narrow desktop panels the inactive tabs show only their icons, so all five stay visible. New sessions read the instructions; `/clear` applies a change in the current chat.

## Projects

One live board shared by the user and every Bot (the Projects page): projects, to-dos, machines, services (what runs where), repos, notes and links.

- **Beta, off by default** (`server/beta.mts`): Settings → Beta → Projects board saves `beta.projects` in `settings.json`. Off, the sidebar, compact rail and mobile list show no Projects entry, `/?page=projects` and item links lead home, every `/api/projects*` route answers 404 (open live streams are ended), the `projects_*` tools are neither listed nor callable on the `bot` MCP server (the Vault tools are unaffected), and the "Projects board" section is left out of every Bot's AGENTS.md. Switching takes effect at once: the gateway rewrites each Bot's AGENTS.md managed block, which the Bot's agent picks up the next time it loads its instructions; the routes and tools change on the next request either way. Switching off never deletes `projects.json`. When `beta.projects` has never been saved, the gateway decides it once at startup: on if a non-empty `projects.json` exists (installs that already use the board keep it), off otherwise.

- **Storage** (`server/projects.mts`): one JSON file, `projects.json` in the Bots folder's `.botapp`. Writes are serialized and atomic (temp file, rename). Each item has a short random id (`[a-z0-9]{8}`), a kind, a title, a status from its kind's list, an optional area (`work`, `personal`…), `parentId` (the project it belongs to), `machineId` (for services and repos), Markdown `body`, a closed set of `fields` (`url`, `path`, `host`, `port`, `branch`, `due`, `priority`, `owner`, `tags`), `links` (to T3 threads, Bots, other items, web pages or T3 projects), and who created and last changed it. A batch either saves whole or not at all. The last 300 changes are kept as activity.
- **App API** (behind the normal login): `GET /api/projects` (the board, its version and recent activity), `POST /api/projects/items` (`{items}`; no id creates, an id changes only what is sent, `null` clears), `POST /api/projects/delete` (`{ids}`; children move up a level), and `GET /api/projects/events`, a Server-Sent Events stream of every change from anyone (`hello` with the current version, then `change` with `{version, items, removed, activity}`). Writes require `content-type: application/json` and an `Origin` matching the app's host (or `X-Forwarded-Host` behind a proxy). The page reloads the board when a version is skipped.
- **Bot tools** (`server/projects-mcp.mts`), on the same `bot` MCP server as the Vault: `projects_overview`, `projects_find`, `projects_get`, `projects_save` (up to 100 items; `ref`/`"ref:<name>"` lets one call create a project with its to-dos) and `projects_delete`. Writes take the Bot's main `threadId` and are shown as made by that Bot. AGENTS.md tells every Bot to keep the board true and to link the threads it works in.
- **Links**: `/?item=<id>` opens an item; `/?page=projects` opens the board. `APP_URL` makes the links Bots share absolute. In chat, an item link renders as a chip with the item's live title.
- **Live T3 state**: "Running now" comes straight from the T3 shell the app already follows on the gateway's own machine. Other machines are in Settings → Machines (below); Bots also record them on the board using T3's `t3_environment_links` and `t3_thread_list`.

## Rooms

A Room is a named conversation between the user and several Bots (2–8). The user writes once and the addressed members answer, each in its own thread. It is a group chat, not a task board.

- **Storage** (`server/rooms.mts`): one JSON file, `rooms.json` in the Bots folder's `.botapp`, mode `0600`, serialized and atomic writes. A room holds its settings (validated at their boundaries), its current and former members, and a bounded index of the user's messages (the last 200 turns; oldest pruned). Bot replies are never copied here — they live in the member threads. A removed member moves to `formerMembers` with its thread, so its past messages stay readable and re-adding it reuses the same thread.
- **Member threads** (`server/rooms-threads.mts`): every member gets one ordinary T3 thread in its own project, titled `#<room>`, launched idle. A room thread takes the Bot's own runtime mode (a room never changes what a Bot may do without asking) and its model unless the room pins one, read from the Bot's main thread once, when the thread is created; a Bot with no main thread falls back to the app's defaults. Bots made from a project can't join a room, so a room thread never starts in the user's own folders (a room can be given one to work in: "Project folder" below), and a member whose Bot was deleted never answers. Changing a Bot's mode later does not change an existing room thread until the room is started over. **Start over**, in the composer's `+` menu, stops the turn in flight, forgets every message the room was showing (the user's included) and arms a fresh provider session for every member on its next answer; the threads themselves stay, so the ids remain valid, a thread T3 no longer has is relaunched, and the room's current model and each Bot's current mode are applied to the kept threads. A member whose fresh session T3 refuses (its last session still runs background work) keeps the flag for its next message and the failed turn says why. A T3 that does not report `freshContext` cannot start a fresh session in a thread, so there Start over deletes the current members' room threads and launches new ones instead. **Deleting a room stops its turn and deletes the member threads in T3**, including the threads of former members. A room only ever deletes threads it launched.
- **Turn engine** (`server/room-turn.mts`, pure pieces in `server/room-lines.mts`): one turn per room. A message sent while a turn runs is persisted as a `queued` turn, shown immediately in the room, and promoted to `running` when the active turn ends; Stop marks queued turns `stopped`. The addressee is `@Name` (the same rules as the composer), `@all`/`@everyone`, or `defaultResponder` when nobody is named. Every prompt carries the user's message in full, plus the room's history since that member's last turn (the user's earlier messages and the other members' completed replies, read from their threads), capped at 24 lines of up to 1,200 characters each. In `panel` mode the addressed members are dispatched in parallel, each framed with who it is in the room and told to answer `(pass)` when it has nothing to add. In `roundtable` mode the members speak one at a time in room order, rotating the first speaker per turn, each prompt carries what was already said in this turn, and a reply that `@mentions` a teammate opens the next wave (up to `maxWaves`, unless `allowCrossMentions` is off); a mentioned member speaks again even if it already did, within the round, reply and time limits (checked before every Bot). A reply is the last completed `assistant_message` of that run — and of the runs its delegated children wake, so a Bot that delegates is answered when its work is done, not when it says it started: T3 ends the run while the children still run and wakes the thread again for each completion, so the engine follows the completion runs until the member deadline and times out after a 15 s grace if a completed task never wakes its parent. That is why a member's line can arrive later than its run: the room is waiting on real work, and `Time per Bot` already covers it. Under that line the room keeps a small **Delegated N tasks** card with each task's title, status, harness and model, read from the same chain, so a Bot that delegated leaves a record of what it sent out even after the turn closed, and a report that arrives late still shows as the member's line. A `(pass)` is not a room line and does not count against `maxReplies`, which caps the spoken replies of the whole turn, and the view shows it as a faint `X passed` so a quiet room does not look broken. Each member gets its own `memberTimeoutMin`; a member past it is marked `late` on the turn and its reply, when it arrives, is tagged in the room but opens no wave. A member whose run fails leaves a visible room line. Stop dispatches `thread.stop` to the answering members, marks queued turns `stopped` and clears the queue; a turn that was running or queued at startup becomes `interrupted` and does not resume.
- **Discussions** (`server/room-discussions.mts`): a discussion is a room of its own under its channel. It is always a roundtable and starts with the channel's replies, times and notifications, its rounds and cross-mentions when the channel is a roundtable too (a panel's screen doesn't show them, so its topics get the defaults), and who answers when that is the lead or the router (with the router's lines); in any other channel its lead answers. A change to the channel later doesn't reach one that is open. Its lead is the Bot that opened it, else the channel's lead when that takes part, else the first member.
- **Cards in the room**: an approval, question or secret request a member is waiting on renders inline in the room with that member's identity; the answer goes to the member's thread. Only pending cards are shown; a resolved one is represented by the member's reply. The composer also shows a sticky "needs you" bar so a card above the fold is not missed.
- **Project folder** (beta, off by default: `beta.roomFolder`; `server/room-folder.mts`, `shared/room-folder.mts`): the server's owner gives a room one existing folder of this computer (`Room.folder`, never on a discussion, which uses its channel's), and its Bots work in it together: in the room's conversations and discussions, and in the helpers those start, Claude loads the project's CLAUDE.md and `.claude` (skills, agents, rules) and may read and write its files, while each Bot's own folder stays its working folder. Claude doesn't follow the `@imports` of an added folder's CLAUDE.md, nor read its AGENTS.md, so the prompt names those files, when the folder has them, for the Bot to read (`leftToRead`, one level). No other conversation of the Bots changes, and Kinbot writes nothing there.
  - *How.* Claude does it only when started with `--add-dir <folder>` and `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`, which T3 takes per account (provider instance: `config.launchArgs`, `environment`), not per conversation. So each Claude account a member runs on gets a copy with those two added, `<account>_room-<hash of the folder>`, and the message to the member names the copy (`modelSelection`). T3 resumes the same Claude session on it (both have the same Claude folder), makes no change to the account copied nor to its sessions, and a helper inherits the copy. Everything else in Kinbot reads a copy as its account (`accountOf` in `shared/model.mts`: `parseModelSelection`, the usage ledger, an organization's accounts, the providers' lists, and in the app all that T3 says of conversations, `onAccounts`); T3 Code's own model picker does show it, as "Claude · <folder>".
  - *When.* It is looked at before each message to a member. A changed, cleared or no longer usable folder starts the member's conversation over (`freshContext`), told again what was said in the room, since a resumed session still holds the old rules; the member's record says which folder its thread has loaded. A folder that couldn't be checked this time only takes the message to the Bot's own account; nothing starts over. An account T3 has off for the Bot's project gets no copy there, and a new copy is held away from the other organizations' Bots like its account (`holdToOrganizations`). `tidy` (on a change of the folder, the switch or isolation, and every five minutes) sends back to its account every routine on a copy, and every idle conversation on one that isn't a member's of a room with that folder, of a discussion of it, or of a helper of those. It then takes out the copies no room uses, once two looks in a row found nothing on them: a running or queued message counts (T3 lists a queued one's account only in `providerInstanceHistory`), and so does one on its way there, since T3 refuses a message to an account that is gone. An account's copies go before it when it is removed in Kinbot, and with the next look when it was removed in T3. Whatever fails, the Bot answers on its own account, or the message isn't sent when T3 doesn't say which that is.
  - *Refused*, with the reason, for what can't be made a Bot either (`adoptionProblem`: the home folder, the Bots' folder, a link), for the folder of a Bot made from a project (`bot`: its own instructions are in it, and every member would take them for theirs), for what isn't there or isn't a folder, in a room other people read, and while "Isolate bots" is on. Nobody can be let into a room that has one (`people-store.mts` `keepsOut`, 409 `room-folder`: an invite, a role; who opens an invite made before gets `invite-closed`, which says nothing of a folder). An access key isn't told of the folder, and what it sends, which may be other people's words, is refused there (409 `room-folder`; one already queued fails). `GET /api/rooms/:id` says how it stands: `folder: { path, usable, reason?, message?, members: [{ slug, loads, reason? }] }`; a member on another provider, on another computer, or on an account with secret values (which can't be copied) works without the project's rules. `PUT /api/rooms/:id/folder { path }` and `DELETE` are the server owner's alone; the answer to `PUT` has `keys` (names) and `message` when access keys were made for that room or a discussion of it. A room with no folder says `folderOff` instead when other people or isolation keep it from being given one.
  - *On the screen* (`web/src/components/kinbot/RoomFolder.tsx`): the room's settings choose it from this computer's projects (`GET /api/adoptable-projects?for=room`, which also has the projects that are Bots already) or a path; a room that exists takes it at once, after stopping what is at work in it (the same `POST …/stop`), a new one once it is made. On a phone such a room opens on its panel. The panel's groups (Needs you, Working, Not working) come from the list and T3's shell alone (`roomDiscussions.ts` `discussionRow`), and the line between two Bots from the runs marked `viaBot` and the reply whose @mention named who ran (`handoffs`).
  - *Its files* (`server/room-folder-files.mts`): a reply's file names are looked up with `GET /api/rooms/:id/folder/files?path=…`, and each that is there gets an address signed for it alone, for an hour (`…/folder/file?path=&until=&sign=`), read by ranges. The server's owner's alone, and only while the folder can be used. The real path must be in the folder, with no hidden part (`.git`, `.claude`, `.env`) nor a name keys go by, one name only, and the open file's own place is checked again. Text goes as `text/plain`, masked when shown; everything under `nosniff` and a CSP `sandbox`. T3's signed addresses open a conversation's own folder, which this one isn't.
- **API** (behind the normal login): `GET /api/rooms`, `POST /api/rooms`, `GET|PATCH|DELETE /api/rooms/:id`, `POST /api/rooms/:id/messages`, `POST /api/rooms/:id/stop`, `POST /api/rooms/:id/reset`. Writes require `content-type: application/json` and an `Origin` matching the app's host. `DELETE` returns `{ok, threads: {deleted, failed}}`. A room message is capped at 20,000 characters.
- **Notifications**: one push per turn through the existing push sender, with `/?room=<id>`; a turn that only produced `(pass)` sends nothing. A member that stops for an approval, a question or a secret sends one extra push (`X is waiting for you`), so the user knows to come back even when the turn is still open. Room threads have no owner in `server/push.mts`, so they never send the per-Bot push on top of this one.
- **Files in a message**: the room composer's `+` uploads through T3 exactly like a Bot's composer (`attachments.createUploadUrl` plus the signed upload), and the message carries only metadata: `type, id, name, mimeType, sizeBytes`. `server/rooms.mts` validates it and caps a message at 10 files and 25 MB, because every addressed member claims its own copy of the file in its own thread. The engine sends the pending upload in each speaker's dispatch; T3 copies it to that thread and rewrites the id, and the first copy the room learns about is patched into the turn, so the room's thumbnail and download survive the pending-upload sweep (24 h). A message that reached nobody keeps the pending id and the view says so; a member addressed later reads `[attached: name]` in the shared history but does not get the file, which is why the marker never carries an id or a path. A roundtable wave that brings a member back in reuses the copy that member already claimed instead of uploading it again. Every other setting is in the room dialog, including the model selector.

## Machines

Settings → Machines lists the machines the local T3 Code links, with status, last seen, T3 and Kinbot versions, and how the gateway reaches each one (`server/machines.mts`).

- **Discovery**: T3 keeps its links (Settings → Connections → Linked environments, T3 0.1.9+). The gateway reads them with `peerLinks.list` when the descriptor at `/.well-known/t3/environment` has `capabilities.peerLinks`, and also reads online Tailscale peers from `tailscale status --json` (`server/remote-access.mts`) to auto-discover tailnet T3 and Kinbot hosts. T3's `alwaysOn: false` (or `platform.machine: "laptop"`) marks unreachable machines as asleep.
- **Multi-environment pool & zero-code direct pairing** (`server/environment-pool.mts`, `server/machines.mts`): Every directly paired machine gets its own lazy reconnecting `T3Client` and `T3Adapter` on the server, and its own live `orchestration.subscribeShell` in the web store (`web/src/store/threadsSlice.ts`).
  - *Auto-pair*: When local T3 advertises `capabilities.linkClientPairing`, Kinbot calls T3's `peerLinks.pairClient` to mint a one-time 3-minute credential for full-access links and upgrades them to `direct` routes automatically (or in 1 click via `POST /api/machines/:env/auto-pair`), with zero manual pairing codes.
  - *Linked* (no direct session): When local T3 advertises `capabilities.linkThreadStream`, `GET /api/machines/:env/threads/:thread/stream` relays T3's native `peerLinks.subscribeThread` stream as SSE (`web/src/components/RemoteThread.tsx`), falling back to `t3_thread_read` polling on older T3s.
  - *Direct*: Direct machines carry full live chats, workspace files, Rooms, Vault browser fills, native handoffs, and writable MCP management (including T3's Labs MCP Gateway via `mcpGateway.*` and fleet MCP sync via `POST /api/mcp/sync`).
- **Portable Bots, native T3 Thread Handoff & unplanned failover** (`server/bot-git.mts`, `server/handoff.mts`, `server/bot-placement.mts`, `server/node-sync.mts`):
  - Non-adopted Bot folders are initialized as Git repositories (`ensureBotGitRepo`) so T3 Code's native `threadHandoff.options` / `threadHandoff.start` / `threadHandoff.adopt` can move a Bot's main thread (conversation + workspace edits) across linked machines (`/api/handoff/*`).
  - Kinbot nodes can join a peer-to-peer failover cluster over HTTPS (`/api/cluster/join-code`, `/api/cluster/join`, `/api/cluster/sync`), bootstrapping the vault key and `session-secret` once and replicating `.botapp/`, `vault.enc`, Bot folders, and periodic portable context snapshots (`.bot/last-context.md`) with `placementEpoch`-based conflict resolution. A Bot whose memory was put in two parts keeps its `AGENTS.md` and `memory/` to that node: they are neither sent nor taken, and the other nodes say so in its Memory tab (docs/design/MEMORY-ORIGIN.md).
  - If a Bot's active machine goes offline unexpectedly (e.g., NAS down), another online Kinbot node (e.g., Air M5) offers 1-click **Continue on [machine]** (`POST /api/bots/:slug/failover`), waking the Bot from its synced workspace + `.bot/last-context.md` with a bumped `placementEpoch`, and the PWA (`web/src/lib/nodeFailover.ts`) remembers peer Kinbot URLs to switch hosts when the current gateway stops answering.
- **Thread links** (`/api/thread-link`) open in the app for any linked or direct machine and hand off to T3 otherwise. A small machine badge marks remote threads in the chat header, task rows and message links.
- **Where coding work runs**: `settings.codingWork` (and a Bot's own `codingWork` in `bot.json`, which wins) holds a preferred machine and a fallback, by environment id (`"local"` is this machine). AGENTS.md then gets a "Where coding work runs" section telling the Bot to check `t3_environment_links` and start coding work there with `delegate_task`, and to drop any memory rule about it.
- **Offline alerts** (`server/machine-alerts.mts`): once a minute the gateway looks at the machines. A machine that has been quiet for two looks in a row, while a Bot's main thread has `delegate_task` work running there (`subagents[].remoteChild` in its projection), gets one message per Bot in that Bot's main thread, "From Kinbot: <machine> went offline/to sleep with these threads running…", and one more when it's back. Outages are kept in `.botapp/machines/outages.json`, so a restart doesn't repeat them. Work a Bot started with `t3_thread_launch` isn't tracked, since T3 records no owner for it.

## Routine results

A routine that runs outside the Bot's chat leaves one line in that chat: the last run's report, read
from the conversation it ran in (`web/src/lib/routineReports.ts`). The line shows the Bot's avatar
and the routine's name, a textual state (`Completed`, `Passed quietly`, `Failed`, `Needs attention`,
`Running…`, `Stopped`, `Result unavailable`), a short summary and an `Open` button that deep-links to
the exact thread. A routine in the Bot's chat is the chat: it leaves no second line.

A run outside the chat whose reply is a silent pass (`(pass)` alone, or at the end of its last line
after a sentence; `shared/routine-pass.mts`) leaves a `Passed quietly` line with nothing to report;
a pass in the chat leaves no second line, as usual. Its history row reads `passed`, and no push or
in-app notice is raised. A status line that merely contains the word, such as `- lint (pass)`, is a
report and keeps the normal path.

The summary is only text T3 attributes to that routine: the newest message carrying
`scheduledTaskId`, its `runId`, and the assistant item of that same run. If the chain is missing,
the line says `Result unavailable. Open the conversation for details.` instead of quoting another
run's reply. For a new-thread run the history row must have started at or after the task's
`lastRunAt` (small skew allowed), so a late backfill never links the previous conversation as the
new dispatch; a miss is retried while the chat is open instead of being cached as a permanent
null. A focused preview needs a stamp for T3's cache: `updatedAt` is used, else the run's own
completion/start timestamp, else a fresh stamp, so an older shell cannot silently mute the notice. `fresh_session` reuses its thread; `new_thread` has no stored thread id, so the
gateway finds the conversation from the last dispatch (`GET /api/routine-history`: a bounded read of
the newest threads around `lastRunAt`, then `messages.scheduledTaskId` joined to
`runs.userMessageId`). That read starts when the routine is opened or its chat report is built; it
is not a permanent watcher, and the history is flagged incomplete because T3 keeps no durable
guarantee that every run was observed. The routines list uses the persisted refs only
(`GET /api/routine-history/latest?tasks=…`) to show `Needs attention` only when the conversation's
latest run is the one recorded for that routine; a manual turn in the same thread has a different
run id and is never painted as routine attention or failure.

Ownership is not inferred from a project alone. A task bound to a Bot's own chat is that Bot's, as
is the memory tidy linked by `memoryTidyRoutineId`; an explicit link
(`PUT /api/routine-alerts/<task id>`) resolves a conversation of its own or a new thread in a
shared project. The project fallback only applies to a project Kinbot created for a single Bot.
An adopted project is the user's own work even when this install has one Bot in it, so a routine
on a user thread, a room, or a new thread there stays unowned until linked. An ambiguous routine is
shown in each candidate Bot's Details with `Bot association unavailable` and a link action, and is
never reported as anybody's result.

A routine that works in parts keeps one progress note in its Bot's folder,
`.bot/routines/<safe-id>.md` (`server/routine-progress.mts`). The id is a readable slug plus a hash
of T3's exact routine id, so it never reaches the filesystem as a path; the note is replaced whole,
trimmed, capped at 8 KB (about 2,000 tokens), and refused when it carries control characters or a
password, key or token. The `routine_progress_read`/`routine_progress_save` tools on the `bot` MCP
server are scoped by the Bot's own `threadId`, so another Bot's folder is never named. T3 remains
the scheduler and the source of each run; the note is only the memory a fresh run would otherwise
lack.

### A routine's check, and why a run was missed (#296, #299)

A routine can carry a check its bot wrote with `routine_check_set` (bot MCP server, `server/routine-gate-mcp.mts`): one
plain question the person reads and a short shell script. It is kept in `<appDir>/routine-checks.json` with the person's
on/off switch (`GET /api/routine-checks`, `PUT /api/routine-checks/<id>`). A minute and a half before a daily or interval
routine's next run, the gateway runs the script (`server/routine-check-run.mts`) inside the bot's isolation: on Linux a
bubblewrap sandbox with an empty root, `/usr`, what DNS and TLS need from `/etc`, a private `/tmp`, the network, and the bot's
folder (bound from a handle opened without following a link) as the only writable place; on macOS the helper profile with the
network on; with bots not isolated and no sandbox, a plain child in the bot's folder. Its last line of output is JSON,
`{"new": false}` or `{"new": true, "summary": "..."}`; anything else, a non-zero exit or 45 seconds is a failed check and the
run goes ahead. With nothing new the gateway holds that one run (`server/routine-gate.mts`): it writes the hold to disk, turns
the routine off in T3 (`scheduledTasks.setEnabled`) and on again 30 seconds after the run's time, so T3 counts from the next
time and writes no "missed". A gateway that stops while holding turns the routine on again when it starts. The history shows
the held run as "Nothing new · Without spending the plan" (a quiet dot), and the page shows a held routine as on.

`server/awake-journal.mts` keeps spans of time this computer couldn't run a routine: off (a minute heartbeat, and a boot time
after the last beat), asleep (the wall clock jumping past the monotonic one), Kinbot stopped, T3 not answering, and no network.
The history route adds a missed run's reason and a late run's (`meta.why`, `meta.late`). "Keep the computer awake near
routines" (`server/keep-awake.mts`, `PUT /api/keep-awake`, the Routines page) holds sleep off only from 10 minutes before an
enabled routine's run to 3 minutes after it: `systemd-inhibit --what=sleep --mode=block` on Linux, `caffeinate -i` on macOS;
a refusal is shown in the card and on Health. Health warns when this computer usually sleeps (three nights at one hour in two
weeks) and two or more runs were missed this week for it.

## Web Push

The gateway keeps one VAPID key pair and the browser push subscriptions in `~/.config/kinbot/keys/<install>/push.json`
(mode `0600`). The public key is served by `GET /api/push/key`; the signed-in browser subscribes
with `POST /api/push/subscribe` and can remove its endpoint with `POST /api/push/unsubscribe`.

A server-side `orchestration.subscribeShell` stream turns T3 thread transitions into pushes, by the
same rules the open app uses for its own notifications (`notifyIfNeeded` in `web/src/store.ts`): a
Bot's main conversation finishing or asking for the user, a side chat asking for the user, and a
routine whose per-routine alert is on. A routine is only ever attributed through T3's own evidence:
the task bound to the conversation, or the `scheduledTaskId` on the newest run's message, joined to
that run in the same projection. Subagents, snoozed threads and Bots with notifications off stay
quiet. The payload is small and encrypted (a title, a short preview, the Bot or the room it is
about, and a deep link). The stream reconnects to T3 on its own; this does not duplicate the
browser's WebSocket proxy and does not add a T3 schema change. With routine records configured, the
notifier also subscribes to `scheduledTasks.subscribe` (T3 stays the only scheduler); it does not
poll and it never reads a projection for a thread that no routine could own.

Routine alerts are opt-in where they used to be silent. A run in the Bot's chat keeps the Bot's
`Finished`/`Waiting` behaviour; a run in the routine's own conversation or a new thread starts with
all three choices off, so an upgrade does not turn yesterday's quiet routines into a burst. A
dispatch that never started a conversation is reported as `The run could not be dispatched.` only
when the routine's `Failed` choice is on and the owner is unambiguous; it links the task's thread
or the Bot's chat, never a thread the run did not create. A first task snapshot seeds state and
does not replay an old failure. The
memory tidy is one of those own-thread routines: it stays silent unless the user explicitly asks
for its alerts. `GET /api/routine-alerts` returns every record and
`PUT /api/routine-alerts/<task id>` merges `{bot, alerts}`; a record is never deleted from a
partial task snapshot. A store that cannot be parsed fails the request and is left untouched rather
than being replaced by an empty file. The Bot's own chat is proof of ownership; a shared project
with several Bots is ambiguous until the user links the routine from Details. An ambiguous routine
shows in each candidate Bot's Details with `Bot association unavailable` and a link action, and in
nobody's chat.

Browsers require every push to show a notification, and Safari drops a subscription after three
that showed nothing. So `web/src/sw.ts` always shows what it receives, and the gateway is the one
that holds a push back: while a device has a Bot's conversation, a room or another conversation
open and in focus, it says so with `POST /api/push/presence`
(`{endpoint, bot, room, thread}`, repeated every 12 s, forgotten after 30 s or when the page looks
away), and a push about that same thing is not sent to that device. Presence compares one key: a
room wins over a conversation, and a conversation over the Bot's chat. A routine notice carries
its thread, so it is held back only on the device reading that thread (a run in the Bot's chat is
held back by the Bot's view instead); a phone reading the Bot's chat still hears that a different
conversation finished. A report names a room, a conversation or
a Bot; any other value is refused with a 400, and an older page that sends only `bot` keeps
working. A Bot completion keeps the Bot's own tag, so three finished runs leave one notice; a
routine completion uses one tag per routine (`routine:<taskId>`), so one routine cannot replace
another's notice. That per-routine tag is a deliberate grouping: a burst of runs of the same routine
updates one notice instead of stacking, while another routine's notice is untouched. A waiting
request keeps its per-conversation tag so it is never replaced by a completion. A push that needs the user gets one tag per conversation
(`waiting:<slug>:<threadId>`) and deep-links to that thread, so a side chat's request is not
replaced by that Bot's completion or by another side chat. Every Bot push (a completion, a wait, a
room's) shows a Bot's face: its uploaded picture or its drawn avatar from
`/api/bots/<slug>/avatar.png?v=<look>`, and as Android's status-bar badge its white silhouette from
`/badge.png`, or Kinbot's own monochrome badge (`/api/push/badge.png`) for a Bot with a photo. A
room has no avatar of its own, so a room push shows the Bot that is waiting or spoke last. A routine
push is titled `<Bot> · <routine>`, so the lock screen says which owner and which routine. The `v`
changes with the look, so no cache keeps an old face. The worker hands the browser these images as
`data:` URLs (from its own `bot-icons-` cache, or fetched once with the session cookie), so Android
never fetches them at display time, when it may be offline or signed out of Access and would draw a
letter. A push also carries small copies of both (`iconData`, `badgeData`, about 2 KB, dropped
first if a message would pass the push services' 4 KB), for a device that has nothing cached and
cannot fetch. Each push also carries an RFC 8030 `Topic` derived from the tag, so a device that was
offline receives the latest notice per conversation instead of a burst. Safari ignores the icon,
badge and timestamp, and iOS still stacks notifications because it does not coalesce tags. The page
builds the same options for its own notifications, so the two replace each other. Delivery is best
effort: a reconnect may retry an event, and the tag coalesces the notice; neither the shell stream
nor the history is a durable queue, so this is not an exactly-once guarantee.

When a request is answered, here or on another device (or its thread is archived or removed), the
gateway sends a `resolved` push with the same tag, and so the same topic, after the `waiting` one:
a device that was offline gets the `resolved` push in place of the stale `waiting` one. The worker
handles one tag's pushes in arrival order and closes that notice. Browsers do not let a push leave
nothing behind: Chromium shows its own "updated in the background" notice when no notification and
no window remain, and Firefox spends a quota on such a push. So when nothing else is on screen in
Chromium, and always in Firefox, the answered notice is replaced, silently, by one that says
"Answered". Safari gets no `resolved` push: it revokes a subscription after a few pushes that show
nothing and does not coalesce tags, so a replacement would stack. The page clears what pushes cannot:
it closes a `waiting` notice when that request disappears or its thread is archived or removed, and
on every shell snapshot it closes the ones whose thread no longer waits (and, after the update, the
older per-Bot waiting notices of a Bot that no longer waits).

Settings › Notifications turns push on or off for one device. Off tells the gateway to forget the
endpoint first (so a failed request leaves the browser subscription in place to retry), then drops
the browser subscription, and remembers the choice on the device so a reload or a first message
does not subscribe it again while the browser's permission is still granted.

A tag only replaces notifications inside one client. A browser tab and an installed app, or two
browsers on the same machine, are separate notification surfaces: the web app cannot make one
replace the other, and the server cannot dedupe across browsers because each subscription is
independent. One client per device is a user choice; the notification rules above apply inside
that client.

Pushes are signed with `VAPID_SUBJECT` when set, else `APP_URL`, else the address the browser
subscribed from. Apple refuses a localhost contact, so one is never used when a real address is
known. The app asks for permission when the user sends a message or turns on **Settings ›
Notifications** (Details links to that pane); the pane shows permission, subscription, the device
count, a test notification and the exact failure reason, and the test reaches only the device that
asks. Each Bot keeps its own Notifications switch in Details.
