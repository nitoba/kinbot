<p align="center"><img src="docs/assets/kinbot-banner.png" alt="Kinbot: a crew of friendly bot characters around the Kinbot mascot" width="100%"/></p>

**Kinbot** runs your own AI bots on your computer, on the AI subscriptions you already pay for. Install it on Linux with one command:

```sh
curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh | sh
```

[Install Kinbot on Linux](docs/install.md) walks through it step by step, with screenshots. For AI agents: the [Kinbot agent skill](skills/kinbot/SKILL.md) has the commands to install, check, update and remove it.

## What it does

- **Bots with a face.** Each bot is a character that shows what it is doing: working, waiting for you, done, or stuck.
- **They remember and act.** Markdown memory you own, routines on a schedule, a vault for logins, and connected apps.
- **You stay in charge.** Approvals sit inside the chat, each bot has its own access level, and Needs you lists only what is blocking a bot.
- **On your machine, on your plans.** Kinbot runs on your computer through [T3 Code](https://t3.codes) and the Claude, ChatGPT or Gemini plan you already pay for. It sells no AI, and usage stats stay off unless you turn them on.
- **Set up in the browser.** One command installs it, then a guided setup connects T3 Code and your AI account and creates your first bot. Kinbot installs as an app and notifies you when a bot needs you.

| Connect your AI account | Meet your first bot |
|---|---|
| <img src="docs/assets/install/providers.png" alt="The setup step that connects an AI account" /> | <img src="docs/assets/install/first-bot.png" alt="The setup step that creates the first bot" /> |
| **Turn on notifications** | **You're ready** |
| <img src="docs/assets/install/notifications.png" alt="The setup step that turns on notifications" /> | <img src="docs/assets/install/ready.png" alt="The last setup step, with the new bot in the crew" /> |

The screens are real runs on sample data.

## Built on Threebot

Kinbot is a fork of [Threebot](https://github.com/swk-tools/threebot) by [RokaSwK](https://github.com/RokaSwK) and its contributors (MIT). It keeps Threebot's engine on T3 Code and adds many chats per bot, a redesigned interface with bot characters, access levels per bot, and the guided setup. The design notes are in [docs/design](docs/design), and how the fork stays in sync with Threebot is in [FORK.md](FORK.md). Threebot's own site: [website](https://bot.swk.tools/) · [docs](https://bot.swk.tools/docs/).

The install command downloads the newest release from [Kinbot's GitHub Releases](https://github.com/nitoba/kinbot/releases). Development uses [Bun](https://bun.sh): `bun run setup`, `bun run check`.

## Run it

On Linux and macOS one command installs everything that is missing and opens Kinbot in your browser. New to this? Follow [Install Kinbot on Linux](docs/install.md), written for people who don't use a terminal.

```sh
curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh | sh
```

It installs [Bun](https://bun.sh) (into `~/.bun`, no sudo) and [T3 Code](https://t3.codes) (the stable channel) only if they are missing, and runs T3 Code as a background service. A T3 Code that is already running on `127.0.0.1:3773`, like the desktop app, is used as it is and never touched. Then it downloads the latest [release](https://github.com/nitoba/kinbot/releases), checks it against the release's SHA-256 sums, installs it in `~/.threebot`, runs `kinbot up` (a T3 token, Kinbot as a background service: systemd on Linux, launchd on macOS), keeps it running after you log out where the system allows (`loginctl enable-linger`) and opens <http://127.0.0.1:3780/?welcome=1>. Running it again changes nothing that is already right, and updates Kinbot when there is a newer release. Kinbot runs on Bun; Node 22.18 or newer still works as the way back (`--runtime node`).

To take Kinbot off the machine, run `kinbot uninstall`: it stops and removes the service, the `kinbot` command and the installed versions, and keeps your data in `~/.threebot`. `kinbot uninstall --purge` also deletes the data, after asking. T3 Code and Bun stay installed.

On Windows, download `Threebot-Setup-<version>.exe` from [releases](https://github.com/nitoba/kinbot/releases) for a one-click install with no admin prompt, or the portable bundle (`Threebot-<version>-win64.zip`): unzip it and double-click `Threebot.exe`. Both install into `%LOCALAPPDATA%\Programs\Threebot`, add Start Menu and Startup shortcuts, start the gateway and open the app; Bun and the icon come with them. Or use PowerShell, with [T3 Code](https://t3.codes) already installed:

```powershell
irm https://raw.githubusercontent.com/nitoba/kinbot/main/install.ps1 | iex
kinbot up
```

`kinbot up` asks T3 Code for a token, starts Kinbot as a background service (the Startup folder on Windows) and prints its address, <http://127.0.0.1:3780>. Open it and create your first Bot.

To use it on your phone, open **Settings → Remote access**:

- **Tailscale**, one click: a private `https://…ts.net` link only you can open, from your own devices.
- **Cloudflare**, one click after setting a password: a public `trycloudflare.com` link that works anywhere, with no Cloudflare account.
- **Your own domain with Google sign-in**, through Cloudflare Access: [the guide](docs/cloudflare-access.md).

**Settings → Updates** shows new releases and installs them, like T3 Code: it downloads and checks the new version, restarts the service, and goes back to the old one if the new one doesn't start. From a terminal, run `threebot update`. `threebot help` lists the other commands.

**Settings → Usage stats** can share anonymous usage stats (versions, Bot and routine counts in ranges, and token counts per model). They are off unless you turn them on, and Settings shows the exact data before it's sent. [PRIVACY.md](PRIVACY.md) lists every field.

Threebot listens on `127.0.0.1` by default, with no sign-in. [The self-hosting guide](docs/self-hosting.md) covers remote access and [separate user profiles](docs/self-hosting.md#user-profiles).

### From source

```sh
git clone https://github.com/nitoba/kinbot.git
cd kinbot
bun run setup

cp .env.example .env
t3 auth session issue --ttl 30d --label threebot --token-only   # paste into T3_TOKEN
bun run start
```

If T3 Code isn't on port 3773, set `T3_URL` in `.env`. A checkout updates with `git pull && bun run setup`.

A Bot is a T3 thread, so it runs on whatever T3 Code runs: Claude, Codex, Cursor, Grok Build, OpenCode, Antigravity, Muse Code, Pi, fx, ACP agents such as Hermes, and local models. Threebot is tested on Claude and Codex. Pi and Antigravity need one extra step to load the Bot's MCP tools; see [docs/harnesses.md](docs/harnesses.md).

## What's in it

**On top of T3 Code**

| In Threebot | In T3 Code |
|---|---|
| A Bot | A long-lived thread in its own project |
| Subagents | T3 subagents and delegated threads |
| Routines | Scheduled tasks |
| A Bot's computer | The T3 browser, with Take control |
| The model in Bot details | Your T3 providers |

Everything stays a normal T3 thread, so you can open any of it in T3 Code at any time.

**Added by Threebot**

- **A messaging app.** An installable PWA built for phones, with notifications, search, themes and `@` mentions of your Bots.
- **Memory.** Each Bot keeps a Markdown memory file it updates as it learns, plus one shared by all your Bots. You can read and edit both in the Memory tab.
- **Instructions.** Tell each Bot how to work in your own words, in Details › Instructions. Threebot keeps them apart from what it writes itself, and the Bot reads them at the start of every session. You can give a Bot its role when you create it, and a Bot can pass one to a helper it creates.
- **Projects (beta, off by default).** One live board for everything you are working on: projects, to-dos, your machines and what runs on each, repos, notes and links, split into areas like work and personal. Bots read and edit it with their own tools, every change appears on your screen as it happens, and every item has a link you can hand to a Bot. Switch it on in Settings → Beta.
- **A tidy T3 sidebar (beta, off by default).** If you talk to your Bots in Threebot, their threads don't need to sit in T3 Code's active list. Switch on **Settle Bot threads in T3 Code** in Settings → Beta and Threebot settles each Bot thread, its subagents and its routines once they go quiet. A new message wakes a thread as usual, and it is settled again once it's quiet. Threads that are working, waiting on you, pinned, snoozed or watching a PR are left alone.
- **Vault.** Encrypted logins Bots can type into a site without reading the password, powered by secure requests from T3 Code.
- **Connected apps.** Gmail, GitHub, Slack and the rest, powered by [Executor](https://executor.sh), if you run it.
- **Independent Bots.** A Bot decides and acts on its own, then tells you what it did. It stops to ask only for what's yours to decide, like your money or your identity, and for anything on your Always Ask list. See [SECURITY.md](SECURITY.md).
- **A face.** The ball's weather tells you what it's doing: storms, aurora, a moon when it's asleep. Prefer an object? Pick one of 22 from [Open Bot Avatar](https://github.com/DominikScholz/open-bot-avatar) by Dominik Scholz, or ask your Bot to draw itself.

## How it works

The browser app talks only to a small gateway (it runs on Bun), and the gateway talks to T3 Code. There is no database: a Bot is a folder with its config, memory and library, plus a T3 project and thread. The Projects board is one JSON file next to them, streamed to open pages as Server-Sent Events. See [docs/architecture.md](docs/architecture.md).

```sh
bun run check   # web tests, build, type checks, lint, server tests, fixture and asset checks
```

## Status

Early, and built around one person's daily use. It needs T3 Code 0.1.6 or later. T3's API still moves, so expect things to break after a T3 update. Issues and pull requests are welcome.

## Credits

Threebot stands on [T3 Code](https://t3.codes) ([GitHub](https://github.com/pingdotgg/t3code)), made by T3 Tools Inc. and [its contributors](https://github.com/pingdotgg/t3code/graphs/contributors). The threads, subagents, scheduled tasks, browser, secure requests and MCP tools are all theirs. Thank you.

Connected apps run through [Executor](https://executor.sh). The type is [Rubik](https://fonts.google.com/specimen/Rubik). The film's music is "House Vibes" by Alejandro Magaña from [Mixkit](https://mixkit.co), with sound effects from Pixabay, made with [HyperFrames](https://hyperframes.heygen.com). The full list, including every open source library, is in [NOTICE](NOTICE).

Threebot is an independent project, not affiliated with or endorsed by T3 Tools Inc. MIT licensed; see [LICENSE](LICENSE).
