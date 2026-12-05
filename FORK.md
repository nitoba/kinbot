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
- `ensureThreadAccess(slug, threadId)` (`server/fork-access.mts`) sets one thread's mode inside the bot's queue and resolves only when T3 acknowledged it. The provisioner's brief, every message the room engine sends to a member thread (each speaker, each time) and a room reset that keeps its threads await it first; if it rejects, nothing is sent and the usual error path reports it.
- `POST /api/bots/:slug/chats` (`{ modelSelection? }` → `201 { threadId }`) creates a chat at the mode saved now and tags it; `POST /api/bots/:slug/chats/:threadId/reopen` sets the mode, then unarchives, and the chat stays archived when the mode write fails. The app calls these instead of writing to T3 itself.
- Every run is queued per bot and reads the saved level and the global setting again inside the queue, so the last change wins. Deleting or releasing a bot runs in the same queue, so a save that was waiting finds the bot gone (404). Every call to T3 made there gives up after 15 s, so a call T3 never answers can't hold a bot's queue.
- At startup, after every reconnect to T3 and on every Settings save, every bot is reconciled again (one shell snapshot for the pass; a room's stored mode is rewritten only when it differs). That pass never throws: a failure, a damaged `access-levels.json` included, is logged and retried by the next one. Callers share one pending connection to T3, so a connection is one reconcile.

`shared/access-level.mts` holds the level → runtime mode table that server and web share.

## Rules that keep syncs cheap

- New UI goes in new files: `web/src/components/fork/`, `web/src/lib/fork/`, `web/src/fork.css`.
- New server code goes in `server/fork-*.mts`.
- Changes to Threebot's files stay small (an import, a route, one call) and carry a `// fork:` comment.
- Internal names stay Threebot's (`THREEBOT_HOME`, package names, file names). Only what people see says Kinbot.
- Commits follow Conventional Commits and stay atomic.
