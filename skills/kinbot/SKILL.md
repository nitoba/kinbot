---
name: kinbot
description: Install, update, check, roll back or uninstall Kinbot (self-hosted AI bots on T3 Code) on Linux; run its `kinbot` CLI; troubleshoot its background service, port 3780, or its connection to T3 Code. Use when a person asks to set up Kinbot, says Kinbot doesn't open or answer, or wants it updated or removed.
---

# Kinbot

Kinbot is a web app and a small gateway that runs your bots through T3 Code. It installs per user, with no sudo.

## Prerequisites

- Linux with systemd (user services). macOS works with launchd. This skill covers Linux.
- `curl` or `wget`, and `tar`. Bun's installer needs `unzip`.
- The person has an AI subscription that T3 Code can use. They sign in from Kinbot's guided setup in the browser, not from a terminal.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh | sh
```

The installer downloads from the [Kinbot releases](https://github.com/nitoba/kinbot/releases). It installs Bun 1.4.4+ into `~/.bun` and T3 Code (`t3`, stable channel) only when they are missing, reuses a T3 Code that answers on `127.0.0.1:3773`, runs `kinbot up`, then `kinbot address setup` (the name `https://kinbot.localhost`, see "The address" below), and opens the browser on a first install. It is idempotent: running it again changes nothing that is right, and updates Kinbot when a newer release exists. It prints its progress in Portuguese and exits non-zero with a `kinbot install:` line on failure.

When the T3 Code desktop app is installed but closed, the installer waits 30 seconds (`KINBOT_T3_WAIT`) for it, then stops if Kinbot has no T3 token yet. Ask the person to open T3 Code, then run the installer again.

Installer settings and every flag are in [references/cli.md](references/cli.md).

## Where things live

| What | Where |
|---|---|
| Data, settings, installed versions | `THREEBOT_HOME`, default `~/.threebot` |
| Settings file | `~/.threebot/.env` (`PORT`, `T3_URL`, `T3_TOKEN_FILE`, `HOST`) |
| Installed versions | `~/.threebot/runtime/versions/<version>`, with `runtime/current` and `runtime/previous` links |
| Logs | `~/.threebot/logs/gateway.log`, `~/.threebot/logs/update.log` |
| Command | `~/.local/bin/kinbot` (`threebot` is an alias) |
| Kinbot service | systemd user unit `threebot.service` |
| T3 Code service, when the installer made it | systemd user unit `t3code` |
| App address | `http://127.0.0.1:3780` (`PORT` in `.env`), always; and `https://kinbot.localhost` when the name was set up (`kinbot address status`) |
| T3 Code address | `http://127.0.0.1:3773` (`T3_URL` in `.env`) |

If `kinbot` is not on `PATH`, call `~/.local/bin/kinbot`.

## Check health

```sh
kinbot status --json
kinbot doctor
curl -fsS http://127.0.0.1:3780/api/health
systemctl --user is-active threebot.service
curl -fsS http://127.0.0.1:3773/.well-known/t3/environment
```

`/api/health` answers `{"ok":true,"version":"…","runtime":"bun"}` when the gateway runs. `kinbot status --json` reports the version, whether the service is installed, whether the gateway runs, the T3 Code URL, and remote access.

## The address

`kinbot address setup` gives Kinbot the name `https://kinbot.localhost` through a portless proxy (pinned 0.19.0, run by Bun, no Node needed). It asks the administrator password **once**, so a person has to be at the terminal: don't run it where nobody can type, and don't loop it. It reuses a portless proxy that already runs (adds one route, never starts a second proxy, never stops, restarts, cleans or trusts over one), takes port 443 on Linux with `/etc/sysctl.d/99-kinbot-portless.conf`, and starts the proxy as a user service (`kinbot-portless.service`; a launchd agent on a Mac). Any failure (password refused, port 443 or the name taken, no systemd) ends with exit code 3 and Kinbot at `http://127.0.0.1:3780`, which never stops working. `--no-address` on the installer or `KINBOT_ADDRESS=off` skips it.

```sh
kinbot address status [--json]   # configured, ready, proxy, certificate, route
kinbot address remove            # removes only the routes Kinbot added (`~/.threebot/address.json`)
kinbot doctor [--json]           # what is wrong, in plain words; exit 1 when something is
```

Never run `portless clean`, `portless proxy stop` or `portless service install` for Kinbot: other programs share the proxy. A PWA install and its push subscriptions belong to the origin they were made on, so after the name is set up the person must open the new address and install and subscribe again (the app shows "Kinbot has a new address").

## Update and roll back

```sh
kinbot update --check
kinbot update --yes
kinbot rollback
```

- Without `--yes`, `kinbot update` asks before it restarts, and with no terminal it stops with `Not restarted`. Pass `--yes` when the person asked for the update.
- An update that doesn't answer within 90 seconds rolls back by itself.
- `kinbot rollback` returns to `runtime/previous` and restarts the service. It fails with `There is no earlier version to go back to.` when there is none.
- To install one older version: `kinbot update <version> --allow-downgrade --yes`.

## Uninstall

> [!WARNING]
> Ask the person before you run either command. Both stop Kinbot. `--purge` also deletes their bots, chats and saved logins, and can't be undone.

```sh
kinbot uninstall
kinbot uninstall --purge --yes
```

`kinbot uninstall` removes the service, the `kinbot` and `threebot` launchers the installer wrote, and `~/.threebot/runtime`. It keeps the data in `~/.threebot`. `--purge` deletes `~/.threebot` after a confirmation. Without a terminal and without `--yes`, it deletes nothing. Pass `--yes` only after the person said yes to deleting their data. T3 Code and Bun stay installed.

## Common failures

See [references/troubleshooting.md](references/troubleshooting.md) for each symptom and its fix. The frequent ones:

- **T3 Code doesn't answer.** If the installer made the `t3code` unit, run `systemctl --user restart t3code`. If the person uses the T3 Code desktop app, ask them to open it.
- **Port 3780 is taken.** Run `kinbot up --port 3790`, then `kinbot service restart`, and use `http://127.0.0.1:3790`.
- **The service runs but nothing answers.** Read the end of `~/.threebot/logs/gateway.log`.
