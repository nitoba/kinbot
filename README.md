<p align="center"><img src="docs/assets/kinbot-banner.png" alt="Kinbot: a crew of friendly bot characters around the Kinbot mascot" width="100%"/></p>

**Kinbot** gives you a crew of AI bots that work for you, on your own computer, with the AI subscriptions you already pay for. Each bot has a face, remembers what it learns, runs routines on a schedule and asks you before anything that's yours to decide.

<p align="center"><img src="docs/assets/screens/home.png" alt="Kinbot's Home: the bot crew at the top, today's numbers, the routines that ran and are next, and a Continue where you left off list" width="100%"/></p>

## Install

On Linux, one command installs Kinbot and opens it in your browser:

```sh
curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh | sh
```

New to this? [Install Kinbot on Linux](docs/install.md) walks through it step by step, with screenshots, for people who don't use a terminal. For AI agents: the [Kinbot agent skill](skills/kinbot/SKILL.md) has the commands to install, check, update and remove it.

A guided setup in the browser does the rest:

| Connect your AI account | Meet your first bot |
|---|---|
| <img src="docs/assets/install/providers.png" alt="The setup step that connects an AI account" /> | <img src="docs/assets/install/first-bot.png" alt="The setup step that creates the first bot" /> |
| **Turn on notifications** | **You're ready** |
| <img src="docs/assets/install/notifications.png" alt="The setup step that turns on notifications" /> | <img src="docs/assets/install/ready.png" alt="The last setup step, with the new bot in the crew" /> |

## What Kinbot does for you

- **Bots with a face.** Each bot is a character that shows what it's doing: working, waiting for you, done or stuck.
- **They remember and act.** Each bot keeps a memory you can read and edit, runs routines on a schedule, logs in to sites from an encrypted vault and works with your connected apps.
- **You stay in charge.** Approvals sit inside the chat, each bot has its own access level, and **Needs you** lists only what is blocking a bot.
- **Bots work together.** Put several bots in a room on one task, and see who works with whom on the Bot map.
- **On your machine, on your plans.** Kinbot runs on your computer through [T3 Code](https://t3.codes) and the Claude, ChatGPT or Gemini plan you already pay for. It sells no AI, and usage stats stay off unless you turn them on.
- **On your phone too.** Kinbot installs as an app and notifies you when a bot needs you, at home or away.

## A look inside

<table>
  <tr>
    <td width="50%"><img src="docs/assets/screens/conversation.png" alt="A chat with a bot that asks for approval before it runs a command" /></td>
    <td width="50%"><img src="docs/assets/screens/room.png" alt="A room where several bots work together on one task" /></td>
  </tr>
  <tr>
    <td><b>Chat with a bot.</b> Approve or refuse what it wants to do, right in the conversation.</td>
    <td><b>Rooms.</b> Bring several bots together and let them split one task.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/screens/needs-you.png" alt="The Needs you page, with every approval and question waiting on you" /></td>
    <td width="50%"><img src="docs/assets/screens/work.png" alt="The Work board, with what the bots opened in Needs you, Working and Done columns" /></td>
  </tr>
  <tr>
    <td><b>Needs you.</b> Every approval and question waiting on you, in one place.</td>
    <td><b>Work.</b> Follow what your bots opened: helpers, delegated work and worktrees.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/screens/bot-map.png" alt="The Bot map: leads on top, teams in sections, and a line between bots that worked together" /></td>
    <td width="50%"><img src="docs/assets/screens/home-light.png" alt="Kinbot's Home in the light theme" /></td>
  </tr>
  <tr>
    <td><b>Bot map.</b> See your crew as a team, and who works with whom.</td>
    <td><b>Light or dark.</b> Home in the light theme.</td>
  </tr>
</table>

The screens show sample data.

## Everything in it

- **A messaging app.** An installable app built for phones, with notifications, search, themes and `@` mentions of your bots.
- **Many chats per bot.** Start a new chat with any bot for each topic, and come back to it from Home.
- **Memory.** Each bot keeps a Markdown memory file it updates as it learns, plus one shared by all your bots. You can read and edit both in the Memory tab, and search them there: the bots search too, before they ask you something you already told them. The search runs on your computer (a pinned [ai-memory](https://github.com/akitaonrails/ai-memory) release Kinbot installs and runs by itself, with no network and no AI provider), and the Markdown files stay the source. Kinbot downloads that release itself the first time it starts without it (checksum verified; `KINBOT_MEMORY_INSTALL=off` stops that, `KINBOT_MEMORY=off` turns search off). It runs with the background service Kinbot installs.
- **Instructions.** Tell each bot how to work in your own words, in Details › Instructions. Kinbot keeps them apart from what it writes itself, and the bot reads them at the start of every session. You can give a bot its role when you create it, and a bot can pass one to a helper it creates.
- **Access levels.** Pick how much each bot may do on its own: Ask first, Auto-review or Full access.
- **Routines.** Bots do recurring work on a schedule and tell you how it went.
- **Rooms and the Bot map.** Rooms put several bots on one task; the Bot map shows your crew as teams and who has worked with whom.
- **Needs you and Work.** One page for what's waiting on you, and one board for everything your bots opened.
- **Vault.** Encrypted logins bots can type into a site without reading the password, powered by secure requests from T3 Code.
- **Connected apps.** Gmail, GitHub, Slack and the rest, powered by [Executor](https://executor.sh), if you run it.
- **Independent bots.** A bot decides and acts on its own, then tells you what it did. It stops to ask only for what's yours to decide, like your money or your identity, and for anything on your Always Ask list. See [SECURITY.md](SECURITY.md).
- **Projects (beta, off by default).** One live board for everything you're working on: projects, to-dos, your machines and what runs on each, repos, notes and links. Bots read and edit it with their own tools. Switch it on in Settings → Beta.
- **A tidy T3 sidebar (beta, off by default).** Switch on **Settle Bot threads in T3 Code** in Settings → Beta, and Kinbot settles each bot's threads in T3 Code once they go quiet. A new message wakes a thread as usual.
- **A face of its own.** Each bot is a character whose look follows what it's doing. Prefer an object? Pick one of 22 from [Open Bot Avatar](https://github.com/DominikScholz/open-bot-avatar) by Dominik Scholz, or ask your bot to draw itself.

## Kinbot and T3 Code

Kinbot runs on top of [T3 Code](https://t3.codes). Everything stays a normal T3 thread, so you can open any of it in T3 Code at any time.

| In Kinbot | In T3 Code |
|---|---|
| A bot | A long-lived thread in its own project |
| A bot's chats | More threads in the bot's project |
| Helpers and delegated work | T3 subagents and delegated threads |
| Routines | Scheduled tasks |
| A bot's computer | The T3 browser, with Take control |
| The model in bot details | Your T3 providers |

A bot runs on whatever T3 Code runs: Claude, Codex, Cursor, Grok Build, OpenCode, Antigravity, Muse Code, Pi, fx, ACP agents such as Hermes, and local models. Kinbot is tested on Claude and Codex. Pi and Antigravity need one extra step to load the bot's tools; see [docs/harnesses.md](docs/harnesses.md).

## Install details

The one command installs [Bun](https://bun.sh) (into `~/.bun`, no sudo) and [T3 Code](https://t3.codes) (the stable channel) only if they are missing, and runs T3 Code as a background service. A T3 Code that is already running on `127.0.0.1:3773`, like the desktop app, is used as it is and never touched. Then it downloads the latest [release](https://github.com/nitoba/kinbot/releases), checks it against the release's SHA-256 sums, installs it in `~/.kinbot`, runs `kinbot up` (a T3 token, Kinbot as a background service: systemd on Linux, launchd on macOS), keeps it running after you log out where the system allows (`loginctl enable-linger`), offers Kinbot the name <https://kinbot.localhost> through [portless](https://portless.sh) (it asks first; on a yes it asks your computer's password once, reuses a portless proxy that already runs, undoes everything if a step fails, and falls back to <http://127.0.0.1:3780>, which always works) and opens Kinbot in the browser. See [the address](docs/install.md#the-address). Running it again changes nothing that is already right, and updates Kinbot when there is a newer release. The same command works on macOS. Kinbot runs on Bun; Node 22.18 or newer still works as the way back (`--runtime node`).

Kinbot is independent of Threebot and can sit beside one (its own `~/.kinbot`, `kinbot.service` and `kinbot` command; only the default port, 3780, is shared: set `PORT` if Threebot holds it). If you have an old Kinbot (0.2.0 or a preview) whose data is in `~/.threebot`, `kinbot import-threebot` brings it over, once: see [Coming from an old Kinbot in ~/.threebot](docs/self-hosting.md#coming-from-an-old-kinbot-in-threebot).

To take Kinbot off the machine, run `kinbot uninstall`: it stops and removes the service, the `kinbot` command and the installed versions, and keeps your data in `~/.kinbot`. `kinbot uninstall --purge` also deletes the data, after asking. T3 Code and Bun stay installed.

**Windows.** Windows is the least finished of the three systems. Two things are true today:

- **There is no installer yet.** Kinbot's releases carry no `.exe` and no portable zip, only the PowerShell script below. (The workflow that would build them exists, but no release has ever published them.)
- **Bots are not isolated.** Linux and macOS can keep each bot to its own folder; Windows has no such layer yet ([#171](https://github.com/nitoba/kinbot/issues/171)). On Windows a bot can reach whatever your user can, so use it for your own things and choose the access level of each bot with care.

What you can do today: have [T3 Code](https://t3.codes) installed, then open PowerShell:

```powershell
irm https://raw.githubusercontent.com/nitoba/kinbot/main/install.ps1 | iex
kinbot up
```

`kinbot up` asks T3 Code for a token, starts Kinbot as a background service (the Startup folder on Windows) and prints its address, <http://127.0.0.1:3780>. Open it and create your first bot. `kinbot address setup` gives it the name <https://kinbot.localhost> too, and `kinbot doctor` says what is wrong, if anything.

**On your phone.** Open **Settings → Remote access**:

- **Tailscale**, one click: a private `https://…ts.net` link only you can open, from your own devices.
- **Cloudflare**, one click after setting a password: a public `trycloudflare.com` link that works anywhere, with no Cloudflare account.
- **Your own domain with Google sign-in**, through Cloudflare Access: [the guide](docs/cloudflare-access.md).

**Updates.** **Settings → Updates** shows new releases and installs them, like T3 Code: it downloads and checks the new version, restarts the service, and goes back to the old one if the new one doesn't start. From a terminal, run `kinbot update`. `kinbot help` lists the other commands.

**Usage stats.** **Settings → Usage stats** can share anonymous usage stats (versions, bot and routine counts in ranges, and token counts per model). They are off unless you turn them on, and Settings shows the exact data before it's sent. [PRIVACY.md](PRIVACY.md) lists every field.

Kinbot listens on `127.0.0.1` by default, with no sign-in. [The self-hosting guide](docs/self-hosting.md) covers remote access and [separate user profiles](docs/self-hosting.md#user-profiles).

### From source

```sh
git clone https://github.com/nitoba/kinbot.git
cd kinbot
bun run setup

cp .env.example .env
t3 auth session issue --ttl 30d --label kinbot --token-only   # paste into T3_TOKEN
bun run start
```

If T3 Code isn't on port 3773, set `T3_URL` in `.env`. A checkout updates with `git pull && bun run setup`.

## How it works

The browser app talks only to a small gateway (it runs on Bun), and the gateway talks to T3 Code. There is no database server to set up: a bot is a folder with its config, memory and library, plus a T3 project and thread. The Projects board is one JSON file next to them, streamed to open pages as Server-Sent Events. See [docs/architecture.md](docs/architecture.md).

```sh
bun run check   # web tests, build, type checks, lint, server tests, fixture and asset checks
```

## Status

Early, and built around one person's daily use. It needs T3 Code 0.1.6 or later. T3's API still moves, so expect things to break after a T3 update. Issues and pull requests are welcome.

## Built on Threebot

Kinbot is a fork of [Threebot](https://github.com/swk-tools/threebot) by [RokaSwK](https://github.com/RokaSwK) and its contributors (MIT). It keeps Threebot's engine on T3 Code: bots as T3 threads, memory, the vault, connected apps, routines and Projects come from Threebot. Kinbot adds many chats per bot, a redesigned interface with bot characters (Home, Needs you, discussions in rooms, and new Work and Bot map pages), access levels per bot, updates that undo themselves, and the guided setup. The design notes are in [docs/design](docs/design), and how to build, test and contribute is in [CONTRIBUTING.md](CONTRIBUTING.md). Threebot's own site: [website](https://bot.swk.tools/) · [docs](https://bot.swk.tools/docs/).

## Credits

Kinbot and Threebot stand on [T3 Code](https://t3.codes) ([GitHub](https://github.com/pingdotgg/t3code)), made by T3 Tools Inc. and [its contributors](https://github.com/pingdotgg/t3code/graphs/contributors). The threads, subagents, scheduled tasks, browser, secure requests and MCP tools are all theirs. Thank you.

Connected apps run through [Executor](https://executor.sh). The type is [Rubik](https://fonts.google.com/specimen/Rubik). The film's music is "House Vibes" by Alejandro Magaña from [Mixkit](https://mixkit.co), with sound effects from Pixabay, made with [HyperFrames](https://hyperframes.heygen.com). The full list, including every open source library, is in [NOTICE](NOTICE).

Kinbot is an independent project, not affiliated with or endorsed by T3 Tools Inc. MIT licensed; see [LICENSE](LICENSE).
