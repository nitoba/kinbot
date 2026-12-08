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

The installer downloads from the [Kinbot releases](https://github.com/nitoba/kinbot/releases). It installs Bun 1.4.4+ into `~/.bun` and T3 Code (`t3`, stable channel) only when they are missing, reuses a T3 Code that answers on `127.0.0.1:3773`, runs `kinbot up`, then offers `kinbot address setup` (the name `https://kinbot.localhost`, see "The address" below), and opens the browser on a first install. It is idempotent: running it again changes nothing that is right, and updates Kinbot when a newer release exists. It prints its progress in Portuguese and exits non-zero with a `kinbot install:` line on failure.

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

`kinbot address setup` gives Kinbot the name `https://kinbot.localhost` through a portless proxy (pinned 0.19.0, run by Bun, no Node needed). The installer asks "[S/n]" first (Enter = yes) and, with no terminal, skips it unless `KINBOT_ADDRESS=on`; `--no-address` or `KINBOT_ADDRESS=off` skip it for sure. The setup asks the administrator password **once**, so a person has to be at the terminal: don't run it where nobody can type, and don't loop it.

- It reuses a portless proxy that already runs (adds one route; never starts a second proxy, never stops, restarts or cleans one, never remakes its certificate).
- Without one, on Linux: one `sudo -v`, then fixed root commands only (`tee` of the system trust folder and of `/etc/sysctl.d/99-kinbot-portless.conf`, `sysctl -w net.ipv4.ip_unprivileged_port_start=443` when needed, `update-ca-trust` / `update-ca-certificates`), then a systemd **user** unit `kinbot-portless.service` that runs the proxy as the person. Root never runs a file in the person's home, and `portless trust` / `service install` are never used. On a Mac: the certificate goes in the user's keychain, and a launchd agent runs the proxy.
- A failure at any step is undone in reverse (setting, unit, certificate, route) and ends with exit code 3 and Kinbot at `http://127.0.0.1:3780`. Exit 4 means the name was set up but could not be checked (no curl): not a success.
- What it changed is in `~/.config/kinbot/keys/<install>/address.json` (hidden from bots). `kinbot address remove` and `kinbot uninstall` take away only routes named `kinbot` or `<profile>.kinbot` that still go to this install's gateway ports and, when Kinbot started the proxy and no other name uses it, the proxy, the certificate and the port setting (one password again).
- The proxy runs Kinbot's own copies of Bun and portless in `~/.local/share/kinbot` (read-only for bots), from `/` and with `--config=/dev/null`; before each start the system's `sha256sum` checks the Bun copy and `kinbot address verify-copy` checks the portless copy against a pinned digest and rebuilds it if it differs.
- Kinbot hands only the certificate it made itself (by fingerprint) to the system's trust store. A reused proxy whose certificate the computer doesn't trust yet makes setup stop (the person trusts it themselves, or stops that proxy), and so does a certificate already in `~/.portless` that Kinbot didn't make. A `~/.portless` that is a link, another user's or world-writable stops it too.
- Ctrl-C (and SIGTERM/SIGHUP) stops the run, then undoes it (exit 130). What is about to change is written in the record before each change, so `kinbot address remove` can finish an interrupted run.

```sh
kinbot address status [--json]   # configured, ready, proxy, certificate, route
kinbot address remove            # Kinbot's own names, and what its setup changed
kinbot doctor [--json]           # what is wrong, in plain words; exit 1 when something is
```

Never run `portless clean`, `portless proxy stop`, `portless trust` or `portless service install` for Kinbot: other programs share the proxy, and the last two run portless's script as root.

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
