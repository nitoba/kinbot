# Kinbot fork

Kinbot is a fork of [Threebot](https://github.com/swk-tools/threebot) (MIT). It keeps Threebot's engine on T3 Code and adds many chats per bot, a redesigned UI and per-bot access levels. The design lives in `docs/design/`.

## Remotes

- `origin`: `git@github.com:nitoba/kinbot.git`
- `upstream`: `https://github.com/swk-tools/threebot.git` (fetch only; push is disabled)

`git rerere` is on, so conflicts resolved once are replayed on the next sync.

## Tooling

Bun manages everything: installs, scripts, CI, the installer and the updater. The server still runs on Node 22.18+ for now (see "Runtime" below).

```sh
bun run setup     # install web and server dependencies, build the web app
bun run check     # the full gate
bun run dev       # web app on :5180, proxies to a gateway on :3780
```

Lockfiles are `web/bun.lock` and `server/bun.lock`. Threebot's `package-lock.json` files are not kept.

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

## Rules that keep syncs cheap

- New UI goes in new files: `web/src/components/fork/`, `web/src/lib/fork/`, `web/src/fork.css`.
- New server code goes in `server/fork-*.mts`.
- Changes to Threebot's files stay small (an import, a route, one call) and carry a `// fork:` comment.
- Internal names stay Threebot's (`THREEBOT_HOME`, package names, file names). Only what people see says Kinbot.
- Commits follow Conventional Commits and stay atomic.
