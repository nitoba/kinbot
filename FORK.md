# Kinbot fork

Kinbot is a fork of [Threebot](https://github.com/swk-tools/threebot) (MIT). It keeps Threebot's engine on T3 Code and adds many chats per bot, a redesigned UI and per-bot access levels. The design lives in `docs/design/`.

## Remotes

- `origin`: `git@github.com:nitoba/kinbot.git`
- `upstream`: `https://github.com/swk-tools/threebot.git` (fetch only; push is disabled)

`git rerere` is on, so conflicts resolved once are replayed on the next sync.

## Tooling

Bun manages everything: installs, scripts, type checks, lint, format, CI, the installer and the updater. The server still runs on Node 22.18+ for now (see "Runtime" below).

```sh
bun run setup       # install web, server and tools dependencies, build the web app
bun run check       # the full gate: tests, type checks, lint, format
bun run dev         # web app on :5180, proxies to a gateway on :3780
bun run lint        # oxlint on Kinbot's own code
bun run fmt         # bun fmt on Kinbot's own code (fmt:check in CI)
```

Lockfiles are `web/bun.lock`, `server/bun.lock` and `tools/bun.lock`. Threebot's `package-lock.json` files are not kept.

## Type check, lint and format

- **Type check:** `bun check` on every tsconfig (web app, service worker, build config, tests, server, telemetry, tools). It replaced Threebot's `tsrs`.
- **Lint:** oxlint, configured in `.oxlintrc.json`, installed in `tools/`.
- **Format:** `bun fmt`, configured in `bunfig.toml` (120 columns).
- Lint and format run **only on Kinbot's own code**, the list in `tools/fork-quality.mts` (`FORK_PATHS`). Threebot's files keep their own style: reformatting them would make every sync conflict. New fork code goes under those paths, or gets added to the list.

## Runtime

The gateway runs on Node. Threebot's fixture tests run it under Node's permission model (`--permission`) to prove it can't read or write outside its folder; Bun has no equivalent yet. Moving the server to Bun is a separate delivery that replaces that check with an OS sandbox (bubblewrap on Linux, `sandbox-exec` on macOS).

## Versions

- Kinbot has its own semver, starting at 0.2.0. Threebot's 0.1.x numbers are not reused.
- `UPSTREAM` records the Threebot release merged in: `<repo> <tag> <sha>`.
- A tag `vX.Y.Z` publishes a release; a tag with `-` (for example `v0.2.0-rc.1`) is a prerelease and only reaches the preview channel.

## Syncing with Threebot (weekly)

```sh
bun run sync:upstream            # merges the newest upstream tag into a sync/upstream-<tag> branch
bun run setup && bun run check
gh pr create --base main
```

Merge a **tag**, never upstream `main`, and never rebase `main`. When a sync conflicts:

- `package.json` / `web/package.json` / `server/package.json` `version`: keep Kinbot's.
- `package-lock.json` (deleted here, changed there): delete it again; `bun install` refreshes `bun.lock`.
- Anything else: keep both behaviours; Kinbot code lives in its own files, so real conflicts should be rare.

## Access levels

A bot's access level (Ask first, Auto-review, Full access) is the gateway's own state, `<botsRoot>/.botapp/access-levels.json` (`{ [slug]: level }`, written atomically by `server/fork-access.mts`). It is never read from or written to a bot's `.bot/bot.json`: Threebot tells every bot to edit that file, so a level kept there could be raised by the bot itself. `listBots`/`getBot` merge the saved level into the Bot the API returns; deleting or releasing a bot removes its entry.

The gateway is the one place that enforces a level, and it enforces it **at the moment of use**, not after:

- `PUT /api/bots/:slug/access` (`{ level: "ask-first" | "auto-review" | "full-access" | null, confirmFullAccess?: true }`, `null` follows the global default) saves the level and sets T3's runtime mode on what Kinbot owns: the bot's main thread, its chats (tagged `kinbot:chat`, the rule in `shared/bot-chat.mts`) and its room threads. An adopted bot's project also holds the user's own T3 conversations; those are never touched. A change that ends at Full access for a bot that isn't there yet needs `confirmFullAccess: true`, else 409 with `code: "confirm-full-access"` (the page opens its confirmation for that code only, never for another 409).
- `withThreadAccess(slug, threadId, send)` (`server/fork-access.mts`) runs in the bot's queue: it reads the level and the global setting, sets the thread's mode, waits for T3's acknowledgement, reads the level again (a settings save lands outside the queue; if it moved, the new mode is written first) and then runs `send` in the same queue turn. The provisioner's brief, every message the room engine sends to a member thread (each speaker, each time), a room reset that keeps its threads and the machine alerts to a bot's main thread go through it; if the mode isn't acknowledged, nothing is sent and the usual error path reports it. `send` has no deadline of its own: a slow room dispatch must still be recorded with its run id. The queue waits for it as long as an access call may take (15 s); past that the bot's other work goes on, the send's own thread included, and the send keeps running. A mode write that lands before T3 takes that send can only be the bot's level at that moment (every write the gateway makes reads it, and the queue keeps the writes in order), so a late send runs at the bot's current level and there is nothing to hold the thread for. The room engine stores a member's mode inside the queue turn, before the send, so a late send can't overwrite a newer level in the rooms file. The machine alert bounds its own dispatch at the client. `send` must not call the reconciler for the same bot: it would wait for the turn it is in and nothing would cut it, so a test fails if a server send does.
- `POST /api/bots/:slug/chats` (`{ modelSelection?, threadId? }` → `201 { threadId }`) creates a chat at the mode saved now and tags it. The id is chosen before `thread.create` (the page sends its own, kept across retries) and reserved in memory first, after T3 said it has no such thread; after a failed create the gateway asks T3 whether it has the thread and finishes it, and a failure answers `{ error, threadId }` so a retry recovers the same thread. Only a reserved id is ever recovered: a thread that already exists under an id this gateway didn't reserve (an untagged conversation in an adopted bot's project, or a chat whose creation was lost before a gateway restart) gets `409` `chat-id-taken` and is left alone, and the page starts a new chat. `POST /api/bots/:slug/chats/:threadId/reopen` sets the mode, then unarchives (the main conversation included; the chat stays archived when the mode write fails). `POST /api/bots/:slug/chats/:threadId/ensure` sets the mode of the bot's main thread or chat and answers once T3 acknowledged it. The app calls these instead of writing to T3 itself. A live send asks (`ensure`) when the thread's shell mode differs from the bot's; a message replayed from the offline outbox always asks, since a cache from before a reconnect can be older than the saved level. A replayed message to a thread this device hasn't loaded asks by the thread's id alone, `POST /api/access/threads/:threadId/ensure`: the gateway finds the bot whose main thread or chat it is and ensures it (`{ ok, runtimeMode }`), or answers `runtimeMode: null` when it is no bot's. An outbox entry whose `ensure` fails stays queued under its id and holds back only its own thread; it is retried with a backoff (5 s doubling to 1 min) and whenever the bots refresh (the gateway emits `bots` when a level is applied).
- Every run is queued per bot and reads the saved level and the global setting again inside the queue, so the last change wins. Deleting or releasing a bot runs in the same queue, so a save that was waiting finds the bot gone (404). Every access call to T3 made there (mode writes, thread lookups) carries a 15 s deadline in `T3Client` itself (`call`/`dispatch` take `{ timeoutMs }`): a call T3 never answers fails and its pending entry is dropped, so neither the bot's queue nor the client's map grows.
- A thread Kinbot owns whose mode is changed in T3 Code itself is put back at once: the gateway follows T3's shell stream (the one the push notifier already holds, `onShell`), and when a main thread, tagged chat or room thread shows a mode other than the one it showed before and other than its bot's, the bot's mode is written again in the bot's queue. A connection's first snapshot is left to the reconcile below, and only a change of the shown mode is looked at, so the gateway's own write, reported back, never triggers another.
- At startup, after every reconnect to T3 and on every Settings save, every bot is reconciled again. The shell snapshot of a pass only finds which threads a bot owns; inside the bot's queue turn every owned live thread is written (idempotent), so a stale snapshot never skips a write. That pass never throws: a failure, a damaged `access-levels.json` included, is logged. A bot whose level didn't reach T3 is marked `accessPending` on the Bot view (Details and Settings say "Not applied yet, retrying") and retried with backoff until T3 acknowledges. Callers share one pending connection to T3, so a connection is one reconcile; opening it is bounded (10 s), and a failed or timed-out open backs off and lets the next caller start a fresh attempt.

`shared/access-level.mts` holds the level → runtime mode table that server and web share.

## Rooms with discussions (web)

A discussion is a child room (`Room.parentId`); the gateway nests each channel's `discussions` and undoable `joins` in `GET /api/rooms`, so one list feeds everything the app shows. `web/src/lib/fork/roomDiscussions.ts` is the data shape (grouping, follow levels, card and row text, the activity strip, the @ picker's "Not in #room" section), `roomDiscussionsApi.ts` the calls, `useDiscussion.ts` the hook that loads one discussion room and watches its threads with the channel's own line and card functions. The room is three columns (`components/fork/RoomWorkspace.tsx`: room panel, Threebot's `RoomView`, discussion panel). Rules worth keeping:

- **Needs you is derived**, never stored: a discussion needs you when a participant's thread has a pending request (muted or resolved included). `addRoomRoots` also walks `room.discussions[].members`, so an approval inside a discussion reaches the Needs you page.
- `?room=<discussion id>` (what a push links to) selects that room, sees `parentId`, and opens the channel with the discussion's panel (`lib/fork/discussionPanel.ts` outlives the remount).
- An @ of a bot outside the room sends its slug in `mentions`; the gateway adds it and records the join, the channel shows "You added X · Undo" while `canUndo`.
- Fixture: `node scripts/fixture.mts --scenario room-discussions` seeds #infra (a discussion Alpha opened with its tool, a muted one, one waiting for an approval, a resolved one, a join to undo) and an empty #garden; a message that says "approval" in a discussion leaves the fake run waiting for the user.

## Chat search (All chats page and ⌘K)

Both read the same search source, `web/src/lib/fork/chatSearch.ts`. It is T3's own search, called from the browser the way ⌘K already did; the gateway has nothing to add (it holds no copy of T3's messages, and a bot's memory, Library and Vault are plain files T3 already searches by path). No gateway endpoint, so there is no second index to keep right.

| What | Source | Cost bound |
|---|---|---|
| Chat titles | the threads the app already holds (live shell + one `getArchivedShellSnapshot` sweep), matched locally, accent and case blind | none (in memory) |
| Message text | `orchestration.searchThreads { query, limit: 50 }`, one call for every bot, answers `{ matches: { threadId, projectId, messageId?, snippet }[] }` | query ≤ 200 chars, 250 ms debounce, 8 s deadline, stale answers dropped |
| File names | `projects.searchEntries { cwd, query, kind: "file", limit: 20 }` per bot | 3 bots at a time, 8 s deadline each |
| File contents | `projects.searchContents { cwd, query, limit: 5 }` per bot | same pool as file names |

A source that fails or times out is reported (`failures: { source, bot?, message }[]`) and never hides the others: the page shows "Couldn't load Dev's files · Retry", ⌘K a one-line alert. Message hits are folded per chat (`ChatHit { threadId, matches, snippets, count }`) and kept only when the chat is one the page lists (main or tagged chat, never a routine, side chat, drawing or subagent). The result is a list of chats, each with its title match, its match count and up to two highlighted excerpts (`excerpt()` + `highlight()`, accent and case blind, a phrase first and then each word). Limit: T3 caps message hits at 50, so a count at the cap is shown as "50+".

## Home (web)

`page === "home"` is the first item of the sidebar and what the desktop app opens on when no bot, chat or page is selected (a remembered bot still opens as before; a phone keeps the sidebar list and reaches Home from its navigation). `web/src/lib/fork/home.ts` is the data shape: `homeModel()` turns the bots, their chats (`allChatRows`), what waits on the user (`needsItems`) and the routines (`ScheduledTask`) into the greeting, the stat cards, "Continue where you left off", today's routines, the bot cards and the first-time and all-calm modes. A number the app has no source for is not shown: the design's "last approval 2 h ago", a bot's sleeping hours and its live activity line don't exist in the data, and the "next routine" card is left out when no routine is due. The composer (`lib/fork/homeActions.ts`) makes a chat with `makeChat` (delivery 2), puts the message and files in that chat's draft (`chatDraft(bot, chat)`: `setText`, `addFiles`, `submit`, the chat composer's own path) and opens the chat if the user is still on Home, else a toast offers it. From there the message is the chat's: its id, retries, offline queue, uploads and a failed send's Retry live in the chat's composer, and Home keeps nothing. Only a chat that can't be made leaves the words and files in Home's box. A leading `@Bot` picks the bot (`parseAsk`) and is not part of the message.
- Fixture: `node scripts/fixture.mts --scenario home` (Default frame: four things wait, one chat works, routines ran, are next and come later). All calm: answer the three requests on Needs you, archive "Weekly health summary" on All chats, stop "Reading 12 papers" in Beta's chats. First time: `--scenario home-first-time` (no bots).

## Work board (web)

The Work page is a board of what the bots opened: Needs you, Working and Done. `web/src/lib/fork/workBoard.ts` is the whole data shape; `components/fork/WorkBoard.tsx` (page) and `WorkBoardCards.tsx` (cards) only draw it. `App.tsx` routes `page === "work"` to the board; Threebot's `components/Work.tsx` is left untouched and unused, so syncs never conflict on it.

- **Rows say what they are.** `useWorkOverview` attaches `WorkRow.facts` (`RowFacts`, built by `rowFacts()` from the row's own shell and the subagent record its parent holds): its kind (`routine` > `delegated` > `worktree` > `subagent` > `room` > `chat`), the model's display name, the worktree's branch, the item's own progress text (`Subagent.progress`), the machine and the room. Absent means unknown, and nothing downstream guesses.
- **Columns are one function.** `columnOf(row, now)` is the state machine: a request is Needs you; running work is Working; ended work is Done. A bot's own conversation (`chat`: main thread, chats) is the user's, not work it opened, so it is on no column. Needs you is the Needs you page's own set, `needsKindOf`/`needsItems` in `lib/fork/needsYou.ts`: every approval and question, and a failure of any kind that is recent (`FAILED_WINDOW`) and not archived. The board's column, the Needs you page, and both sidebar badges (Needs you and Work) read that one function, so they always agree. A failure older than that window, or archived, is a red card in Done; a card is never on both.
- **Progress is never invented.** A card shows a progress line only from the item's own text, and a bar only when that text holds a count (`parseProgress`: "6 of ~10", "64/112"). An item with no text shows the live phrase its chat shows (`workingPhrases`) in a shimmer, with no bar. Seconds on the clock come from the shell's own run start.
- **The range bounds Done.** Today (this machine's day), 7 days and 30 days filter by when an item finished. Needs you and Working are live, so a request that has waited since yesterday never hides. "Show N more from today" pages inside the range (`DONE_PAGE`); a new range starts at its first page. A native subagent's outcome lives only in its parent's projection, and the overview follows the parents of the last day's work; for 7 and 30 days the board tells it the range (`components/fork/workHistory.ts`) and it also loads the parents of subagent threads touched in that range, newest first, `OLDER_PAGE` (20) at a time (`olderParents`). When the range holds more, Done says "Showing subagents from the last N threads" with "Load N more"; nothing older is loaded on Today or while the board is closed.
- **Offline machines keep their card.** A delegate on a machine that is not online shows "<machine> offline" and "Last seen 12 min ago on <machine>"; its clock stops at the last time it was seen and the shimmer stops.
- A card is a link: it opens where the work lives today (`selectThread`, or T3 Code for work that only exists on another machine). Answering a request in place stays on the Needs you page.
- Fixture: `node scripts/fixture.mts --scenario work` seeds Needs you (an approval, a question, a failed conversation, and the routine that failed with "disk full"), Working (a subagent reporting "6 of ~10 routes", a worktree reporting nothing, a routine run, a delegate on mac-studio, one on an asleep mac-mini) and Done (enough to page, plus one from this week and one from this month, a quiet routine). The scenario links its two machines itself. It doesn't seed a room, so no card shows "#infra".

## Routines page (web)

Every scheduled routine of every bot in one place ("06 · Routines" in docs/design): the list on the left, grouped by how often it runs, and the editor of the selected one beside it. `App.tsx` routes `page === "routines"` (`?page=routines`) to `components/fork/Routines.tsx`; the per-bot places that show routines (Details, Memory's tidy, the chat's report line) are untouched and keep working. Three files hold the shape, and the components only draw it:

- `lib/fork/routines.ts`: `RoutineView` (one per routine a bot owns) built by `routineViews()`. `groupOf()` is the group (a fixed time on five or more days, or an interval of a day or less, is Daily; fewer days or longer is Weekly and monthly; a webhook is On events; a single run is One time). `statusOf()` is the state machine, in this order: **blocked** (`blockedByPolicy`), **needs-you**, **running**, **failed**, **paused**, **on-schedule**.
- `lib/fork/routineDraft.ts`: the editor's typed form (`RoutineDraft`), built from a task (`draftOf`) or from an idea (`ROUTINE_IDEAS`), checked by `draftErrors()` and turned back into T3's schedule by `scheduleOf()`. A trigger nobody changed is returned as T3 stored it, so a save never rewrites what the form can't show (a webhook's signature and filters, a run time's seconds).
- `lib/fork/routineActions.ts`: one Save, in order: `scheduledTasks.upsert` (a new routine runs from the start and answers in the bot's chat), then the model (`setRoutineModel`, only where the routine has a conversation of its own), then the "when it finishes" alert (`PUT /api/routine-alerts/<id>`).

Rules worth keeping:

- **Status is the same one the rest of the fork reads.** Waiting and failed come from `needsItems()` over the Work rows that belong to the routine, so this page, the Work board's column, the Needs you page and the sidebar counts never disagree. A row belongs to a routine when T3 labelled its run with the task (`RowFacts.taskId`, set by `useWorkOverview` from the routine origin) or when it is the conversation of the run we can prove is the routine's (`runThreadOf`: the gateway's observed run, while it is still that conversation's latest, else the routine's own conversation). A routine that shares the bot's chat has no conversation of its own, so a chat approval is never taken for its. Only the routine's newest run counts for a failure, and a run T3 could not start (`lastRunStatus: "failed"`) is a failure for as long as `FAILED_WINDOW`.
- **Only what a routine has.** The editor draws the routine's name, prompt, trigger (Once, Daily, Weekly, Every n minutes, hours or days, Webhook), where it answers (read-only: moving it is in the bot's Details), model, and the "when it finishes" alert. Not drawn, because routines have no field for them: Monthly, a time zone of its own (a fixed time runs on the T3 server's clock), a per-routine access level (the bot's level governs, see Access levels), "skip runs with nothing to act on", and a cron field. No server field was added.
- **One clock: the T3 server's.** A fixed time runs in the zone T3 sends with `scheduledTasks.subscribe` (`timeZone`, kept as `tasksTimeZone`), so the page writes every time there: the schedule, the next and last runs, the editor's time fields (`RoutineDraft.zone`) and its "Next: …" preview. When that zone's clock reads differently from the person's display zone, the list and the editor name it ("Times are in America/Fortaleza (GMT-3)"). A T3 that sends no zone leaves the display zone.
- **Other pages lead here.** `openRoutines(taskId?)` opens the page, on that routine when one is named (`routineFocus`): Home's next-routine card does, and its Today's routines card has See all.
- **A routine no bot owns is counted, not drawn** (a shared project that no link resolves): the page says how many, and linking stays in the bot's Details.
- Bot surfaces carry `botTokens(bot.color)` and use `text-bot-text` and `bg-bot`; a switch is `BotSwitch`, in the bot's colour.
- Fixture: `node scripts/fixture.mts --scenario routines` seeds Atlas, Dev, Finanças, Pesquisa and Saúde with six routines, one in each state and group, on this machine's clock. Save, Run now, the switch, a new routine and delete change the tasks like T3 does, and `/fixture/interactions` lists the calls.

## Bot map (web)

The Bot map is an org chart: leads on top, each team in a dashed section box, bots with no section in a strip, a line per pair that talked (weight by amount, a "⇆ n" count) and a side panel for the selected bot. It replaces Threebot's `components/BotMap.tsx` (left untouched and unused; `App.tsx` imports `BotMapPage` from `components/fork/`). Three pure modules hold the rules: `web/src/lib/fork/botMap.ts` (structure: leads by `botRole`, teams by `settings.sections` and `bot.section`), `botTalk.ts` (exchanges to per-pair edges over 24 h / 7 days / 30 days) and `botMapLayout.ts` (which lines to draw, so 3 and 20 bots both read).

- **Who works with whom is only what a source recorded.** `botTalk.ts` lists what counts (a Bot's agent messaging another Bot's main conversation, a discussion a Bot opened, two members replying to the same message in a roundtable room) and what does not (panel rooms, a discussion the user opened, a bot's own subagents, messages into a side chat). A pair with no exchange has no line and no number; "no data" is an empty list, never a zero.
- **Messages carry a time now.** `server/bot-map.mts` saves when each Bot-to-Bot message arrived (`times`; a thread saved before times existed is re-read in full until a pass saves its times, across restarts; a time older than 31 days is dropped on the next refresh, while the message stays in the all-time counts) and `GET /api/bot-talk` (`server/fork-bot-talk.mts`) lists the last 31 days: who sent, who got, when, which thread sent it. The page names an exchange after that thread's title, or "Direct message" when it has none; the panel never writes a summary no source gave. A message counts only from a thread Kinbot knows is the sending Bot's (its main thread, a thread started under it, a room thread it owns, a tagged chat): T3 marks every thread-to-thread message as agent-sent, so the thread is the only signal, and a person's own T3 conversation in a Bot's project is not that Bot's work.
- **Edit sections and dragging use the sidebar's routes** (`PATCH /api/bots/:slug { section }`, `PUT /api/settings { sections }`, `lib/fork/botMapActions.ts`). Deleting a section sends its bots to no section.
- **A failing source is said, never hidden.** The structure never waits on the exchanges; "Couldn't load exchanges · Retry" shows when the gateway or the rooms list fails, and a source that fails once keeps its last answer.
- Fixture: `node scripts/fixture.mts --scenario bot-map` (after `bun run --cwd web build`) seeds Atlas as lead, "Home & life" and "Work", Test bot with no section, and 33 timed messages (last 24 h: Atlas–Dev 14, Atlas–Pesquisa 6, Atlas–Casa 5, Dev–Pesquisa 3, Atlas–Finanças 2; 7 days adds Saúde; 30 days an older Finanças–Saúde).

## Settings page (web)

Settings is a page ("07 · Settings" in docs/design), in place of Threebot's modal: a side navigation of four groups (You: General, Appearance, Notifications · Bots: Bots, Permissions, Models · Access: Vault, Machines, Remote access, Computer · System: Updates with a "New" badge when a newer version waits, Usage stats, Beta), a search on top (`⌘,`), and every control saved where it stands. `App.tsx` routes `page === "settings"` (`?page=settings&section=<id>`) to `components/fork/SettingsPage.tsx`. `components/SettingsDialog.tsx` is left in place and unused (a few of its parts are exported with a `// fork:` note, which the page reuses), so syncs never conflict on it.

- **One data shape.** `lib/fork/settingsModel.ts` lists the sections and, for each, its rows (`id`, label, helper). The components draw a row with the model's words (`entryOf(id)`), so search reads exactly what the page says, and `fork-settings-page.test.mts` fails when a model row isn't on the page or a page row isn't in the model. Search takes every word, ignores case and accents, reads label and helper (no synonyms: "dark mode" finds nothing, "theme" finds Appearance), keeps the nav sections with a match (or a name that matches) and lights up the rows that match.
- **Every way in is the same call.** `openSettings(section?)` (store, `uiSlice`). `openDialog("settings")` is that call: it reads `settingsPane`, the modal's pane id every old call site still sets (`usage` → Models, `access` → Remote access, `mcp` → Computer, `overview` → no section: General on a wide screen, the list of sections on a phone), so Details, the account menu, the model picker, the mobile dialog and the update notice needed no edit. `?page=settings&section=…` (an old pane id works too), history entries (`Navigation { view: "settings", section }`; an entry saved while Settings was a modal opens the page) and `⌘,` lead there. On the page `⌘,` moves to the search box.
- **Saving is the store's.** `saveSettings` and `changeSettings` (`store/botsSlice.ts`) queue every write, so two quick changes land in order. Anything that changes part of an object (`beta`, `rules`, `desktop`) uses `changeSettings`, which works the patch out from the settings once the earlier saves landed. A control shows its own state beside it (`lib/fork/fieldSave.ts`, `components/fork/useFieldSave.ts`): Saving…, ✓ Saved, or "Couldn't save · why" with Try again, which repeats the newest write. Text fields save on blur or Enter, never on a keystroke, except the cloud transcription API key: it saves only on its Save button or Enter, the typed key is dropped once saved, and the field says Stored, never the key; Escape puts the saved text back; a value that fails its check (the remote desktop address: http or https, as the gateway requires) isn't sent. A select or switch shows the choice at once and keeps it when the write fails. Voice language, sidebar, square corners and full screen live on this device, and their helpers say so.
- **Threebot's panes sit inside it** where they stand alone: the Vault, the machines list and where coding work runs, the ways into remote access, the MCP servers, Updates, Usage stats, the access level per bot, the rules, the notifications pane, the plan usage and the model picker. Their wording is theirs; the page frames them (`SettingBlock`) and styles them under `.kin-settings` in `fork.css`.
- **Where the modal's controls went.** General: your name, time zone (one row: the automatic switch and the zone), voice language, Transcribe on T3 Code, cloud transcription (moved from Beta, as the design has it), sign out. Models: default, backup and avatar drawing models, the providers T3 reports, plan usage (the modal's "Usage"). Computer: the connection, folder and runtime, the remote desktop, the MCP servers and Connect apps. Bots: make a Bot from a project, Skills and the bots with their section (a bot's section is the sidebar's "Move to").
- **Not drawn, because nothing backs it:** Appearance › Reduce motion; Notifications › "Tell me when" and the list of devices with their names (the gateway only counts devices); Bots › dragging, "New section" and Archived bots; Permissions › the per-bot and per-rule usage counts; Models › the plan names under each provider; Machines › Local models, "If it's offline" and removing a machine; Computer › "Wake now" and the Watch / In the background choice, and a `vnc://` address (the gateway only takes http or https); Updates › Install automatically, Channel and History; Beta › Voice chat and Bots on the web; the Remote access value in the phone's list.
- Fixture: any scenario. `?page=settings` opens on General (the list of sections on a phone width), `&section=<general|appearance|notifications|bots|permissions|models|vault|machines|remote-access|computer|updates|usage-stats|beta>` on that one.

## Rules that keep syncs cheap

- New UI goes in new files: `web/src/components/fork/`, `web/src/lib/fork/`, `web/src/fork.css`.
- New server code goes in `server/fork-*.mts`.
- Changes to Threebot's files stay small (an import, a route, one call) and carry a `// fork:` comment.
- Internal names stay Threebot's (`THREEBOT_HOME`, package names, file names). Only what people see says Kinbot.
- Commits follow Conventional Commits and stay atomic.
