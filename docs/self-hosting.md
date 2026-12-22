# Self-hosting

Kinbot is one Bun process next to a T3 Code server (Node 22.18+ also runs it). It keeps everything in `KINBOT_HOME` (default `~/.kinbot`).

Kinbot started from [Threebot](https://github.com/swk-tools/threebot) and is independent of it: its own folder (`~/.kinbot`), settings (`KINBOT_*`), service (`kinbot.service`), command (`kinbot`) and database. It never reads, moves or touches a Threebot on the same machine, and a Threebot never needs to be installed. The one thing they share is the default port, 3780: see [Running beside Threebot](#running-beside-threebot). If you have an older Kinbot (0.2.0 or a 0.2.0 preview) whose data is still in `~/.threebot`, see [Coming from an old Kinbot in ~/.threebot](#coming-from-an-old-kinbot-in-threebot).

## Install, run and update

For the plain-language walkthrough, from the command to the guided setup in the browser, read [Install Kinbot on Linux](install.md). This section has the details.

One command installs everything that is missing, and opens Kinbot (on Linux, and on macOS, where Kinbot is still experimental: bots aren't isolated there):

```sh
curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh | sh
```

Each step prints one short line, and a step that is already right is skipped, so running it again is safe (and updates Kinbot to the newest release):

1. **Bun 1.4.4 or newer.** One that is missing or older is replaced by Bun's official installer, into `~/.bun` with no sudo (it needs `unzip`). The `kinbot` launcher runs Bun by its full path.
2. **T3 Code.** If something answers at `http://127.0.0.1:3773/.well-known/t3/environment` (the desktop app, or a service from an earlier install), it is used as it is: no service is installed and T3 Code isn't restarted. If nothing answers but the T3 Code desktop app is installed, the installer asks you to open it and waits 30 seconds (`KINBOT_T3_WAIT`); with no token saved yet it stops and asks you to open T3 Code and run the command again. If nothing answers and T3 Code isn't there, the `t3` command comes from `https://t3.codes/install.sh` (stable channel) when it is missing, and `t3 service install` runs T3 Code in the background. The `t3` command is also installed when T3 Code runs but Kinbot has no token yet, to ask for one.
3. **Kinbot**: the release is downloaded, checked against `SHA256SUMS` and unpacked in `~/.kinbot/runtime/versions/<version>`; a version that is already there isn't downloaded again.
4. **`kinbot up`**: the T3 token, the background service (systemd user unit on Linux) and the address. When an older Kinbot is already running, it is restarted onto the new version, the same as `kinbot update`. `loginctl enable-linger` runs where the system allows, so Kinbot and T3 Code keep running after you log out.
5. **The browser** opens on a first install at a one-use link that makes you the owner (on a machine without a screen, the link is printed). See [Your account](#your-account).

Afterwards the `kinbot` command (`kinbot` still works) is there:

```sh
kinbot status          # version, service, remote access
kinbot update          # newest release; goes back by itself, database included, if it doesn't start or can't reach T3 Code
kinbot rollback        # the version before the last update (--restore-database also puts the database back)
kinbot service stop    # stops the background service until `kinbot service start` or your next login; it stays installed
kinbot service start   # starts it again (`kinbot service restart` and `kinbot service status` as well)
kinbot uninstall       # removes the service, the command and the installed versions; keeps ~/.kinbot
kinbot uninstall --purge   # also deletes ~/.kinbot, after asking
```

On Windows, `install.ps1` still installs only Kinbot: have T3 Code installed, then run `kinbot up`. There is no `.exe` installer in the releases yet, and no isolation for bots there (#171): a bot can reach what your Windows user can.

- **Rolling back past the keys' move.** Kinbot keeps its session and device-cookie keys, the password set in the app, Tailscale and tunnel routes and push subscriptions in `~/.config/kinbot/keys/<install>/` (always under the home folder, whatever `XDG_CONFIG_HOME` says, so the CLI and the service agree), outside every folder a bot can write (`<install>` is a hash of KINBOT_HOME's real path). The first start of this version takes in the app-set password, the routes and push subscriptions (`access.json`, `push.json`) loose in `.botapp/`, only while "Isolate bots from Kinbot's secrets" is off, and deletes the old copies. The session and device-cookie keys are never taken in: everyone signs in again once. With isolation on, whatever is in `.botapp` is deleted unread (a bot could have put it there), so set the password again. A version from before reads them from `.botapp`, so after `rollback` to it the app-set password, those routes and push subscriptions are gone and everyone signs in again. Updating again keeps what is in `~/.config/kinbot/keys/`; anything the older version wrote in `.botapp` (a password changed meanwhile) is deleted, not moved in.
- **Rolling back past the bots' limits.** What each bot may do in each app (Bot › Apps and tools) is enforced by the running version. 0.11.1 and older know nothing of it: after `kinbot rollback` to one of them every bot uses every tool of its connected apps again, and every login it has, those set to ask before each use included, with no approval; `rollback` says so before it switches. The levels and the logins' switches stay in `tool-access.json` and `vault-ask.json` in the keys' folder and hold again after the next update; a bot made or an app connected in between starts at the defaults then. "No limits" is in the same file: a version that has the levels but not this switch ignores it, so the levels hold there, and drops it the first time it saves a level; turn it on again after updating if you still want it.
- **Moving the data folder.** The keys' folder is named after KINBOT_HOME's real path, so a data folder moved to a new path starts with empty keys (the app-set password is gone). The bots' levels and the logins that ask are in the keys' folder too: once one is set, Kinbot notes it in the data folder (`.botapp/tool-access-made`, `.botapp/vault-ask-made`), so when they are gone no bot uses an app's tool, and every login asks, until you bring the keys' folder or start over on screen (a bot's Apps and tools page; Settings › Vault). Stop Kinbot and rename the old folder in `~/.config/kinbot/keys/` to the new name to keep them.
- **Links, with isolation on.** A bot can swap a link in a folder it writes for one of its own, so while "Isolate bots from Kinbot's secrets" is on, `~/.config`, `~/.config/kinbot`, its `keys` and every folder on the way to KINBOT_HOME must be real folders: turning isolation on fails with the link it found, the wrapper stops every bot session (exit 126), and a gateway that finds one when it starts logs why and answers every request with 503 until it is fixed and restarted. Keep data on another disk by pointing KINBOT_HOME at its real path, not through a `~/.kinbot` link; a dotfiles tool must not make `~/.config` a link. A link made by a dotfiles tool at KINBOT_HOME's `.env` or `t3-token` is written through while isolation is off; with it on, the CLI replaces it with a plain file and says so. `~/.codex/config.toml` is always written through its link.
- **Locked out by isolation.** If the API answers 503 to everything (a link appeared on the way to KINBOT_HOME or the keys, or KINBOT_HOME's `.env` became a link), run `kinbot isolation off` on the machine: it points T3 Code's Claude back at the binary it had, saves the switch as off and restarts Kinbot. `kinbot isolation status` says whether it is on. Editing `bin/isolation-state.json` by hand is not enough: T3 would keep running the wrapper.
- **What `.env` may set.** Only Kinbot's settings are read from `KINBOT_HOME/.env` (`T3_URL`, `PORT`, `BOT_PASSWORD`, `EXECUTOR_*` and the rest in `.env.example`). Variables a runtime or the loader reads (`NODE_OPTIONS`, `LD_PRELOAD`, `PATH`), program paths (`CLOUDFLARED_PATH`, `TAILSCALE_PATH`, `T3_CLI`), the release source and `KINBOT_HOME` are ignored with a warning: set them in the service's environment. With isolation on, a `.env` (or `.vault-key`, `t3-token`) that is a link is refused like the folders above: replace the link with the file.
- **Programs, with isolation on.** Kinbot downloads cloudflared to `~/.kinbot/bin/tools/` and checks its checksum before every start. `git`, `tar`, `tailscale`, `t3`, `systemctl` and the rest are run only from a system folder or one a bot can't write; install them with the system's package manager.
- **`kinbot password` with sudo.** A keys' folder owned by root stops Kinbot from starting, with the command that fixes it: `sudo chown -R "$USER" ~/.config/kinbot`.
- **Releases** are GitHub release assets: `kinbot-<version>.tar.gz` and `SHA256SUMS`. Pushing a `v<version>` tag that matches `package.json` builds and publishes them (`.github/workflows/release.yml`). Tags with a `-` are previews, which `kinbot update --preview` installs.
- **Release notes** follow T3 Code's format, and the app shows them in Settings → Updates, in the update button's popover and after an automatic update: a header (`**v0.1.7** · 23 changes from 4 contributors`, bots not counted), up to seven highlights, `### Plus N more changes.`, and GitHub's "What's Changed" list under a "Full changelog" fold. The release workflow publishes GitHub's generated notes; to replace them, write the highlights and run the script once the tag is pushed:

  ```sh
  # highlights.md: one "- **Label.** One sentence." per line, at most 7. End a line with (#12, #14)
  # to name the PRs it covers, so they're left out of "Plus N more"; add "(beta)" where it applies.
  node scripts/release-notes.mts v0.1.6 v0.1.7 --highlights highlights.md --out notes.md
  gh release edit v0.1.7 --notes-file notes.md
  ```

  It asks GitHub (through `gh`) for the generated notes between the two tags and for each PR's author. `--target <ref>` names the commit when the new tag isn't pushed yet; `--repo owner/name` points it at another repository. Without `--highlights` the notes are the header and the full list.
- **What's new in the app** (issue #200). The dialog that opens after an update, and the "Novidades" badge in the sidebar's corner, read one file per version: `shared/whats-new/<version>.json` (the format is in `shared/whats-new/README.md`). The gateway serves the files on demand, so they stay out of the web bundle, and keeps the last 10 versions; a version with no file falls back to parsing its GitHub release body. Write the file with the release: `important: true` opens the dialog once on the first start after the update, `false` only lights the badge's dot. The release workflow then replaces the generated notes with ones made from the same file (`node scripts/release-notes.mts <previous tag> <tag> --whats-new shared/whats-new/<version>.json`), so the dialog and GitHub never disagree. The version already seen is `whatsNewSeen` in settings.json, shared by every device; a fresh install starts with the running version as seen and shows nothing, and one that was there before What's new (0.2.1 or older) starts from 0.2.1, so its first update shows what changed. `KINBOT_WHATS_NEW_DIR` points the gateway at another folder of files (the fixture's `whats-new` scenario does).
- **Updates that undo themselves.** An update, whoever starts it (`kinbot update`, Settings → Updates, the automatic update), is one run of a state machine saved in `~/.kinbot/runtime/update-run.json`: `checking → downloading → backingUp → switching → verifying → done`, or `deferred (reason)` before the switch and `rollingBack → rolledBack (reason)` after it. The updater is the old version's code, on purpose: the version that works watches the new one.
  - **Where its files are.** The run file, the lock and the backups all live in `~/.kinbot/runtime/`, the folder the bots' sandbox makes read-only (the updater acts on them outside the sandbox, so a bot must not be able to write them). They are read back as untrusted anyway: the versions must look like versions, the way back must be `runtime/versions/<the version the update started from>`, and the backup must be a backup that version took, directly in `runtime/backups/update`, with no link on the way. A run file that fails any check is ignored and said once in `logs/update.log`, never acted on.
  - **One updater at a time.** `runtime/update.lock` (created with `O_EXCL`, naming the process and the boot) is held while an update, a resume or `kinbot rollback --restore-database` runs. A holder that is gone, or from before the last reboot, no longer holds it. A new update also waits while an earlier one is still going or was left unfinished (Kinbot finishes that one by itself within a minute, or run `kinbot update --resume`). The automatic update doesn't count a release whose updater was turned away this way as failed: it is looked at again at the next check. The way back is always the version the updater came from, so a second updater can never return to the broken version.
  - **Checking.** The gateway that runs now must answer and reach T3 Code, or the update waits (a failed check later could not be blamed on it). The downloaded release names the T3 Code versions it was built for in its `package.json` (`kinbot.t3`: `min`, and `before`, the first version it isn't built for). T3 Code outside that range defers the update with "Update T3 Code first" or "Kinbot waits for a release that supports it"; the release stays downloaded and is looked at again when T3 Code's version changes. A release with no range, or a T3 Code whose version can't be read, is not held back.
  - **Backup.** Before the switch the database (`.botapp/kinbot.db`) is copied with SQLite's `VACUUM INTO` to `~/.kinbot/runtime/backups/update/kinbot-<from>-<time>.db` (the last three are kept, the newest by time: a name is always later than the ones there, so a clock that went backwards never makes the copy just taken the one that is removed). The copy is written to `<name>.partial`, checked, and renamed only when it is whole, so a full disk leaves no backup that looks like one. The database is in a folder the bots write, so a database that is a link is never copied (and the connection that copies checks it opened the real file): the update ends with "the database couldn't be backed up". The backups folder reads as empty inside the sandbox. No copy, no switch; and with a service to restart but no `versions/<the version the update started from>` kept, no way back means no switch either.
  - **Verifying.** After the switch and the restart the new gateway has 90 seconds to pass `GET /api/health/ready` (this device only, given up to 40 seconds to answer): it is the version that was asked for, it reaches T3 Code, and a Bot's threads list through it. Only a version too old to have that route (a 404) is checked for `/api/health` alone; a check that errors or doesn't answer in time fails.
  - **Rolling back.** If it doesn't pass, `current` goes back to the earlier version, the service stops, the database is put back from the backup (what the failed version wrote is kept beside it as `kinbot.db.rolled-back-<time>`, with its `-wal` and `-shm` as `…-wal` and `…-shm`; the last three such copies are kept and older ones are removed). Then the service starts and the old version has 60 seconds to answer. The restore never writes through a link at the database or at its temporary name: a link there is moved aside by name, like a file. `kinbot rollback --restore-database` uses the newest copy taken by the version it goes back to, and refuses when there is none. `logs/update.log` has each step. `kinbot rollback` by hand leaves the data alone unless you pass `--restore-database`.
  - **A crash in the middle.** Each phase is written before its work starts and every step can run again. A run whose updater stopped writing and is gone (killed, rebooted) is finished by the gateway, which starts `kinbot update --resume` once a minute if needed, from the earlier version when it is still there: before the switch the run ends as deferred, after it the new version is verified for the time it had left (at least 30 seconds) or rolled back. An updater that fails after the switch lets go of its run, so the next one finishes it at once, and a restart that fails is judged by whether the new version answers. A run counts as abandoned when its updater let go of it, ran before the last reboot (a reboot can give its pid to another process), or stopped writing with no process behind it. The same check runs in `kinbot serve` before the gateway starts, so a version that crash-loops after a reboot is still resumed. After a reboot the new version gets 5 minutes to pass the check (T3 Code starts at the same time); otherwise at least 30 seconds.
  - **What the app says.** The toast reads "Update undone: <reason>. You're on v…" (or "Update waiting: …"), and Settings → Updates keeps a card with the reason, the version in use and whether the data was put back. A held-back update is not tried again until T3 Code changes (or answers); an undone one is not tried again until a newer release comes or T3 Code changes; one that stopped for good (download, backup, interrupted) is not tried again by itself, and the card says so and where to update by hand.
  - **Limits.** The first update to a version with this guard is started by the updater of the older version, which has none. If the updater is killed *and* the new version's CLI can't start at all (not just its gateway), nothing runs the resume until the service is repaired by hand (`kinbot rollback --restore-database`, which refuses to replace the database under a gateway that was started by hand, and starts the service again if the restore fails). `KINBOT_UPDATE_VERIFY_SECONDS` (1 to 600) changes the 90 seconds, for tests.
- **Layout:** `~/.kinbot/runtime/versions/<version>` holds each installed version, `runtime/current` links to the one running, and `runtime/previous` to the one before. `~/.local/bin/kinbot` runs `current` (`~/.local/bin/kinbot` is the same command, kept for older scripts).
- **Service:** launchd agent `tools.kinbot.gateway` on macOS, systemd user unit `kinbot.service` on Linux. Both run `kinbot serve`, which reads `~/.kinbot/.env`. Logs are in `~/.kinbot/logs/`. On a headless Linux server, run `loginctl enable-linger $USER` so it keeps running after you log out. On Linux, `t3 service protect` (T3 Code 0.1.6 or newer) also keeps the T3 server alive when a Bot's commands fill the machine's memory.
- **Claude on a Mac, over SSH.** Claude Code keeps its sign-in in the login keychain, which only the Mac's own login session can read. A shell over SSH is outside it (`security` answers exit 36, "User interaction is not allowed"), so `claude auth status` there says `loggedIn: false` even when Claude is signed in, and so does a T3 Code started from that shell (`t3 serve` over SSH): Kinbot then shows Claude as "not signed in". Sign in to Claude Code once from Terminal on the Mac's screen, and run T3 Code in the login session: the desktop app, or `t3 service install` (a launchd agent, `com.t3tools.t3code.service`). Kinbot's own `tools.kinbot.gateway` runs there already. This is T3's and macOS's, not something Kinbot can change.
- **Installer settings:** `KINBOT_VERSION`, `KINBOT_HOME`, `KINBOT_INSTALL_BIN_DIR` and `KINBOT_RELEASE_BASE_URL` (a mirror holding `v<version>/` folders). `KINBOT_T3_URL` is where the installer looks for a running T3 Code; `KINBOT_BUN_INSTALL_URL` and `KINBOT_T3_INSTALL_URL` replace the two helper installers (a mirror, or a test). `BUN_INSTALL`, `T3CODE_HOME` and `T3CODE_INSTALL_BIN_DIR` go to those installers.
- **Runtime:** Kinbot runs on Bun 1.4.4 or newer, and Node is not needed. The installer, `kinbot up`, the update and the background service all use Bun unless you choose Node: `--runtime node` (`curl -fsSL <install.sh url> | sh -s -- --runtime node`), `KINBOT_RUNTIME=node` (on Windows `$env:KINBOT_RUNTIME = "node"` before `irm … | iex`) or `kinbot service install --runtime node`. A runtime chosen that way is written to `~/.kinbot/runtime-choice`, and running the installer again without a choice keeps it.
- **From Node to Bun, once.** An install that ran on Node moves to Bun by itself, with no command to run. The first time the new version starts under the service on Node, with Bun installed (1.4.4 or newer) and the service file still naming Node, it starts a helper that rewrites the unit, plist or `.cmd` for Bun and restarts the service once. If Bun doesn't answer within 90 seconds the helper writes Node back, and says so in Settings → Updates and in `~/.kinbot/logs/update.log`. It tries once per version (`~/.kinbot/runtime-migration.json`). Without Bun it stays on Node and says so; install Bun from https://bun.sh and restart Kinbot, or run `kinbot service migrate`, to move. If you chose Node (`KINBOT_RUNTIME=node`, the `runtime-choice` file, `--runtime node`) it is never moved. A copy of the service file Node had is kept next to it as `<file>.node-backup`. On Windows the bundle carries its runtime, so a bundle moves to Bun when you install the newest one (see `windows/README.md`).

## Keep a Bot running from a checkout

Bots only run while T3 Code and the gateway do, so run both as services on a machine that stays on. `node server/cli.mjs up` installs the same service for a checkout. Or write your own; a systemd user unit for the gateway:

```ini
[Unit]
Description=Kinbot

[Service]
WorkingDirectory=%h/kinbot
ExecStart=/usr/bin/npm start
Restart=on-failure

[Install]
WantedBy=default.target
```

## Your account

A new install belongs to whoever opens its **setup link**: the installer opens it, it works once and for a day, and `kinbot setup-link` makes another (`--url https://bot.example.com` for the address you will open it at). Until it is used, nothing else answers, on the same computer too.

An install from before accounts keeps working as it did until you create yours. From then on nobody gets in without signing in, not even on the computer Kinbot runs on: bots run there. Opening Kinbot to other devices (Tailscale, the Cloudflare link) asks for an account first; one that was already open stays open.

- **Forgot the password:** `kinbot password` on the computer prints a link to choose another, good for 30 minutes. It signs out every device, and shows the e-mail the account has. With the phone and the backup codes lost too: `kinbot password --reset-2fa`.
- **Where it is:** `account.db` in `~/.config/kinbot/keys/<install>/`, outside KINBOT_HOME. Back it up too, or keep the recovery in mind: data without its keys, or keys without their data, ask for a setup link again, whether there was an account or not.
- **More people.** Sign-up stays closed: the first account is yours, the server's owner, and the others come by an invite link an owner or admin of an organization makes (a role, the rooms, up to 30 days, up to 50 uses; shown once, and only its hash is kept). They sign in with an e-mail and a password; the e-mail is only a name to sign in with, nothing is sent or verified. Remove someone, or they leave, and their access ends at once; their messages in the rooms stay. A person who forgot their password gets a link from an admin of theirs (one use, a day), or from you at the terminal: `kinbot password --person ana@example.com`. Making a link needs your own account, and HTTPS or this computer. Bots on Codex, Windows, macOS, or without the isolation can't be shared with people yet, and the invite says so. An older Kinbot still knows only the first account.
- **Going back to an older Kinbot:** it doesn't know accounts, so it asks for a password that nobody knows. Run that version's `kinbot password` to set one. Your account is there when you update again.
- **Plain http across a network** sends the password in the open. Use Tailscale, the Cloudflare link or your own https.
- **From a checkout or a container:** `KINBOT_ACCOUNT_SETUP=off` in the environment starts a new install with no account, as before. `BOT_PASSWORD` does too.

## Your own programs

A script of yours on this computer (a chat bridge, a cron job) calls Kinbot with an **access key** instead of a sign-in. It works with or without an account, so make it before you create yours and nothing stops that day. Keys are yours to make: in Settings › Your account › Access keys, or

```sh
mkdir -p -m 700 ~/.config/kinbot/keys/scripts
kinbot key add discord --room casa --quiet > ~/.config/kinbot/keys/scripts/discord
```

That folder is one isolated bots can't read. Anywhere else in your home, assume a bot can. The key is shown once and Kinbot keeps only its hash; `kinbot key list` says what each is for and when it was last used, and `kinbot key remove discord` stops it at once, open streams included.

Every request carries it in one header, `Authorization: Bearer kk_…`. From a shell, without the key showing in the list of processes:

```sh
key() { sed 's/^/Authorization: Bearer /' ~/.config/kinbot/keys/scripts/discord; }
key | curl -sS -H @- http://127.0.0.1:3780/api/rooms/<id>                                   # read the room
key | curl -sS -H @- --json '{"text":"Hi, all"}' http://127.0.0.1:3780/api/rooms/<id>/messages   # write in it
key | curl -sS -H @- --json '{"text":"The report","mentions":["all"],"attachments":[{"type":"file","id":"pending-<uuid>-pdf","name":"report.pdf","mimeType":"application/pdf","sizeBytes":48213}]}' http://127.0.0.1:3780/api/rooms/<id>/messages   # with a file
key | curl -sSN -H @- http://127.0.0.1:3780/api/events                                      # hear when it changes
```

- **What it can do:** with `--room`, those three things in that room. With `--all-rooms`, the same in every room, and `GET /api/rooms` to list them. Nothing else: no Vault, settings, account, approvals, bots, files or T3, and no other keys. Anything else answers 403.
- **Messages** are text, shown in the room as *Your key "discord"*, and the bots are told a program sent them. They can't answer a bot's card or bring in a bot that isn't in the room. The bots there do act on what they read, so think about who can write what your script passes on.
- **Files:** up to 10 (25 MB in all). Upload each one to T3 first, with T3's own token and not through Kinbot's `/t3`: `attachments.createUploadUrl` gives the `attachmentId` and where to POST the bytes. Only such a new upload (`pending-…`, good for a day) is accepted; any other file of T3's answers 403. That T3 token reaches far more than the key, so keep it as carefully.
- **How much:** 10 messages a minute, and 5 waiting for the bots to get to them. Past that it answers 429 with `Retry-After`, in seconds.
- **The stream** says `rooms` when a room the key sees changed (read it then), and nothing about the rest.
- **Only on this computer**, and never from a web page: through Tailscale, a tunnel or another site it answers 403. A wrong or removed key answers 401, and 429 after five in a row; it doesn't lock your sign-in.
- A new password leaves the keys as they are: remove the ones you don't know.

## Reaching it from your phone

**Settings → Remote access** sets these up in one click, and so do `kinbot tailscale on` and `kinbot tunnel on`:

- **Tailscale.** Kinbot opens its Tailscale listener on `PORT + 1` and runs `tailscale serve --bg --https=<port>` on the first free port of 443, 8443, 8444, 8445 and 9443, leaving routes it didn't make alone. Only the Tailscale user this machine is signed in as gets in. Your tailnet needs [HTTPS certificates](https://login.tailscale.com/admin/dns) turned on. Turning it off removes only Kinbot's route.
- **Shared failover URL (Tailscale Service).** With Tailscale on, the same pane can also host a [Tailscale Service](https://tailscale.com/kb/1552/tailscale-services), `svc:kinbot`, at `https://kinbot.<tailnet>.ts.net`. Turn it on on every machine that runs Kinbot and that one address opens whichever is up. Kinbot runs `tailscale serve --service=svc:kinbot --https=443` to the same listener, so the same users get in, and `tailscale serve clear svc:kinbot` when you turn it off; it never touches a Service route it didn't make. Tailscale's own rules apply: it needs Tailscale 1.86 or later, the machine has to be [tagged](https://tailscale.com/kb/1068/tags) (a machine signed in as a person can't host a Service), the Service has to exist in the [admin console](https://login.tailscale.com/admin/services) with `tcp:443`, and an admin (or `autoApprovers.services`) has to approve each host. A tagged machine has no Tailscale user of its own, so set `TAILNET_PORT` and `TAILNET_USERS` in `.env` there (below). Tailscale moves traffic when a host goes offline or stops hosting; it does not check that Kinbot itself is answering.
- **Cloudflare quick tunnel.** `cloudflared tunnel --protocol http2 --url http://127.0.0.1:<PORT>` gives a public `https://*.trycloudflare.com` link, with no account. It only starts once you have an account, and the link changes each time Kinbot restarts. If `cloudflared` isn't installed, Kinbot downloads the same pinned version T3 Code uses, checked against its SHA-256, into `~/.kinbot/bin/tools/`. For a fixed address on your own domain, use a named tunnel with Cloudflare Access instead (below).

With no account yet, the password set in the app is stored as an scrypt hash in `~/.config/kinbot/keys/<install>/access.json`; `BOT_PASSWORD` in `.env` takes its place if set. Changing it signs every other device out.

Five wrong passwords lock that client out of signing in for 15 minutes. The client is the address that connected, or, when the connection comes from this machine (`cloudflared`, `tailscale serve`, or another proxy on the same host), the last address in its `X-Forwarded-For` header. A proxy on another machine is not trusted, so everyone behind it shares one lockout; run the proxy on the same host, or have it add `X-Forwarded-For` and connect from loopback. A browser that has signed in before keeps a `bot_device` cookie, and its attempts are counted on its own, so someone sharing its address cannot lock it out.

The default is `HOST=127.0.0.1` with no sign-in, which is only safe on your own machine. Anyone who reaches an unprotected gateway can drive your agents. Pick one before exposing it:

- **A private network.** Serve it over Tailscale or similar, so only your devices can reach it.
- **Cloudflare Access, for example with Google sign-in.** Put a Cloudflare Tunnel in front, and set `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` and `CF_ACCESS_EMAILS`. The gateway checks the Access token on every request. [Sign in with Google through Cloudflare](cloudflare-access.md) walks through it.
- **A password.** Set `BOT_PASSWORD`, and use HTTPS in front of it.

Installing the app and receiving notifications on a phone need HTTPS.

## Connected apps

Set [Executor](https://executor.sh) up in **Settings → Connectors**, self-hosted or cloud, or with the `EXECUTOR_*` values in `.env`. An installed Kinbot moves the token out of `.env` into `~/.config/kinbot/keys` once it can't be rolled back to a version that reads it there; a token in the service's own environment stays where it is. To change it later, set the new token or address in `.env` and restart Kinbot: that line wins over the one that moved. A setup saved in **Settings → Connectors** wins over `.env`. Bots then reach your apps through it, and it holds the credentials. Without it, Bots use the browser and tokens from the Vault.

## Back up

**A backup needs both folders:** `KINBOT_HOME` and `~/.config/kinbot/keys`. KINBOT_HOME (`~/.kinbot`) holds your Bots, memory and the encrypted Vault; the other holds your account, the Vault's key and Kinbot's passwords. Before 0.2.2 the first one had the Vault's key too: Kinbot keeps that copy for at least a week after the last version that reads it can't come back, and the app says when it goes (**Health**, and **Needs you**). `vault.enc` is useless without its key, `vault-key` in your install's folder in `~/.config/kinbot/keys` (`KINBOT_HOME/.vault-key` before that, and in a container), so keep the key somewhere separate and safe. To restore on another machine, put the key in `KINBOT_HOME/.vault-key` beside `vault.enc` and start Kinbot: it takes it in. If Kinbot then says it is closed because `secrets.env` is missing, `kinbot doctor` says which lines to put in `.env`.

## Updating

Installed copies update from **Settings → Updates** or with `kinbot update`. A checkout updates with:

```sh
git pull
bun run setup
```

Then restart the gateway. Kinbot needs T3 Code 0.1.6 or later and is tested on stable releases, so update both together.

## Running beside Threebot

Kinbot and a Threebot can be installed on one machine: the folders (`~/.kinbot`, `~/.threebot`), services (`kinbot.service`, `threebot.service`), commands (`kinbot`, `threebot`) and databases differ, and Kinbot never reads `THREEBOT_*` settings or looks inside Threebot's folder. They can't run at the same time on **port 3780**, which both use by default. If Threebot holds it, Kinbot's gateway says so and exits:

```text
Kinbot can't listen on port 3780: another program is using it.
Pick another port: run `kinbot up --port 3790`, or put PORT=3790 in ~/.kinbot/.env and restart Kinbot.
```

`kinbot up` says the same, and installs and enables nothing, when another program holds the port: one that answers `/api/health` without `product: kinbot`, an HTTP server that answers anything else, or any program that only takes the connection. An earlier Kinbot answers with no `product`; it counts as Kinbot only while Kinbot's own service is installed and running, so an upgrade goes on. The installers check the same before `kinbot up` (`install.ps1` warns). Set `PORT` once, and open Kinbot at <https://kinbot.localhost> (run `kinbot address setup` again after changing the port so the name follows it).

## Coming from an old Kinbot in ~/.threebot

Kinbot 0.2.0 and its previews kept their data in `~/.threebot` and ran as `threebot.service`. Nothing in Kinbot moves that on its own, and `kinbot import-threebot` is the one command that does it, once. It is only for **an old Kinbot**: it refuses a real Threebot (it checks for what only Kinbot makes: its `*` files in the installed release, its keys folder, `access-levels.json`; the version must be 0.2.0 or a 0.2.0 preview, and a version number alone never decides) and anything it can't tell, says "this is Threebot, not Kinbot", and changes nothing. There is no `--force`.

Linux with systemd only (on a Mac, see [On macOS, by hand](#on-macos-by-hand)). Before you start: T3 Code is running (it holds the projects this repoints), `~/.kinbot` doesn't exist or is empty (if the installer already made one, `mv ~/.kinbot ~/.kinbot.fresh` first), and Bun is installed. Run it from the new release, not from `~/.threebot`:

```sh
mkdir ~/kinbot-new && tar -xzf kinbot-<version>.tar.gz -C ~/kinbot-new --strip-components=1
bun ~/kinbot-new/server/cli.mjs import-threebot
```

It shows what it will do, then asks: to go on, to stop `threebot.service` if it is running, and to change your own units that name it. `--yes` answers all of them. Then, in this order:

1. **Backups** in `~/kinbot-import-backup-<date>/`: a tar of `~/.threebot` (without `runtime/versions` and `node_modules`), the database (SQLite's own consistent copy), T3 Code's state database (`statev2.sqlite`, copied the same way from a read-only connection: T3 has no export command, and this is safe while T3 runs; it needs the free space and says so if it doesn't), `.env`, `profiles.json`, the launchers, `threebot.service` with its drop-ins, and your units as they were.
2. **Move.** `~/.threebot` is renamed to `~/.kinbot` (one rename, never a copy; on another filesystem it refuses and says why), `.botapp/threebot.db` (+ `-wal`, `-shm`) becomes `kinbot.db`, the keys' folder (`~/.config/kinbot/keys/<hash>`) takes the new path's hash (the password, sessions and push subscriptions stay), Claude Code's transcript folders under the old path's name are renamed, and the paths in `.env`, `profiles.json`, the isolation state and the `runtime` links are rewritten (`THREEBOT_*` settings in `.env` and your unit become `KINBOT_*`). `git worktree repair` runs in each bot so worktrees find their repository.
3. **T3 Code.** Each project, worktree thread and Claude instance (the isolation wrapper's path) that names `~/.threebot` is updated through T3's API and read back. If T3 doesn't take a path, the command stops there, before anything starts, with a list of what to change by hand in T3 Code; run it again to finish, or `kinbot import-threebot --rollback`. No link is left at `~/.threebot`.
4. **Service on Bun.** `kinbot.service` is written the way `kinbot service install` does, on Bun (`~/.bun/bin/bun`), with your own `Environment=` lines and drop-ins (`kinbot.service.d`); `threebot.service` is disabled and removed. The `kinbot` command is rewritten for Bun on the new folder and the `threebot` launcher the old installer wrote is removed. The installed release is the one you ran the command from.
5. **Your units.** Every unit in `~/.config/systemd/user` (and its drop-ins) is looked at. Those that name `threebot.service` in `After=`, `Requires=`, `Wants=`, `BindsTo=`, `PartOf=` (and `Before=`, `Requisite=`, `Upholds=`, `Conflicts=`) are pointed at `kinbot.service`, and those that use the folder itself (`%h/.threebot`, `~/.threebot`, `$HOME/.threebot`, `${HOME}/.threebot` or the absolute path, in `ConditionPathExists=`, `WorkingDirectory=`, `ExecStart=`…) are pointed at `.kinbot`: systemd would silently skip a unit whose path moved. They are all listed before the question, the originals go to the backup, only those references change, their own names stay, and the ones that were running (and the timers that start them) are stopped for the backup and the rename and started again after. Units in `~/.local/share/systemd/user` count too, a link to a file inside your home is edited where it really is, a link into `~/.threebot` itself is pointed at the file's new place (and back with a rollback), and one that links outside your home is only listed, as a manual step. systemd's prefixes before a path (`-`, `@`, `+`, `!`, `!!`, `:`) are understood, `OnFailure=`/`Unit=` naming `threebot.service` are rewritten, and the old unit's own `EnvironmentFile=` lines come along. **Files under `tools/` that name `.threebot`** (a script that joins it onto the home folder, say) are yours and are never edited: they are listed before the question and again at the end as a manual step.
6. **Check.** `kinbot.service` starts and must answer `/api/health/ready`, reach T3 Code, list every bot and keep every room. If a check fails, everything is put back from the backups (the folder, the database as it was backed up, keys, transcripts, launchers, `threebot.service` running again, your units, and last, once the old folder is back, T3's paths: T3 only takes a project's folder where it exists) and the command says exactly what went wrong. If that undo can't finish, the run is `rollback-failed`: `ROLLBACK-FAILED.txt` in the backup says what, and `kinbot import-threebot --rollback` tries again, doing only what is still undone.

A record (`import-state.json` in the backup folder, which is `0700` and outside the data folder, because bots can write the data folder) records each step; it is checked before it is believed (its paths must be where the command puts them, a unit is written from the backup copy, never from the record, and a resumed run checks again that `~/.threebot` is still an old Kinbot and that the backup is whole). A run that was cut (Ctrl-C, a reboot) finishes when you run the command again; once it is done the command says so and changes nothing. Claude Code keeps per-folder trust in `~/.claude.json` by path (not touched): it may ask once more to trust each bot's folder. Delete the backup folder when you are happy. By hand, the way back is in `README.txt` inside it.

### On macOS, by hand

`kinbot import-threebot` refuses on macOS ("works on Linux with systemd only") and changes nothing, and a 0.2.0 can't move itself. A Mac 0.2.0 ran as the launchd job `tools.threebot.gateway` and holds port 3780, so a fresh install beside it fails. Move it by hand, in a Terminal, in this order. Nothing here deletes data: the backup in step 1 is the way back.

1. **Back up and stop.** Stop the old job, then copy the folder, its keys and the job:

   ```sh
   launchctl bootout "gui/$(id -u)/tools.threebot.gateway"
   B=~/kinbot-move-backup-$(date +%Y%m%d); mkdir -p "$B"
   cp -Rp ~/.threebot "$B/threebot" && cp -Rp ~/.config/kinbot/keys "$B/keys"
   cp -p ~/Library/LaunchAgents/tools.threebot.gateway.plist "$B/"
   ```

   `curl -s http://127.0.0.1:3780/api/health` must fail now (nothing answers).
2. **Move the folder and the database.** `~/.kinbot` must not exist yet (if an installer made one, `mv ~/.kinbot ~/.kinbot.fresh`):

   ```sh
   mv ~/.threebot ~/.kinbot
   cd ~/.kinbot/.botapp && for f in threebot.db threebot.db-wal threebot.db-shm; do [ -e "$f" ] && mv "$f" "kinbot.${f#threebot.}"; done; cd ~
   ```

3. **Keys.** The keys' folder is named after the data folder's path (see "Moving the data folder"), so rename the old one to the new name:

   ```sh
   name() { printf %s "$1" | shasum -a 256 | cut -c1-16; }
   mv ~/.config/kinbot/keys/"$(name "$HOME/.threebot")" ~/.config/kinbot/keys/"$(name "$HOME/.kinbot")"
   ```

4. **Paths and settings.** Point the files that name the old folder at the new one, and rename the old settings:

   ```sh
   cd ~/.kinbot && for f in .env profiles.json bin/isolation-state.json; do [ -f "$f" ] && sed -i '' -e 's|/\.threebot|/.kinbot|g' -e 's|THREEBOT_|KINBOT_|g' "$f"; done; cd ~
   ```

5. **The old job and launcher.** `rm ~/Library/LaunchAgents/tools.threebot.gateway.plist ~/.local/bin/threebot`.
6. **Install.** Run the installer (`curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh | sh`). It finds the data in `~/.kinbot`, installs the current release on Bun and writes `tools.kinbot.gateway`. `kinbot doctor` should say "Everything looks fine".
7. **T3 Code's projects.** The bots' projects in T3 Code still name `~/.threebot/...`. In T3 Code, open each bot's project and change its folder to the same path under `~/.kinbot`. In each bot's folder, `git worktree repair` makes its worktrees find the repository again. Claude Code may ask once more to trust each bot's folder.

**Going back:** `launchctl bootout "gui/$(id -u)/tools.kinbot.gateway"`, `rm -rf ~/.kinbot` (only after checking the backup is whole), then copy `$B/threebot` back to `~/.threebot`, `$B/keys` back to `~/.config/kinbot/keys`, and the plist to `~/Library/LaunchAgents/`, and `launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/tools.threebot.gateway.plist`.

A Mac 0.2.0 was a test install for most people. If you don't need its bots, rooms or history, removing it (the job, its plist and `~/.threebot`) and installing fresh is simpler.

## Cutting a release

`node scripts/pack-release.mts --out release` writes `kinbot-<version>.tar.gz` and a `SHA256SUMS` with its line. The release workflow attaches every `*.tar.gz` in `release/`, so what `pack-release` writes is what is published.

## Keep the app off the public internet

Kinbot can drive agents on your machines, so don't leave it open to the internet if you can avoid it. Tailscale gives you a private address with HTTPS, so the app works as a PWA:

```sh
# in .env
TAILNET_PORT=3781
TAILNET_USERS=you@example.com
```

```sh
tailscale serve --bg --https=8443 http://127.0.0.1:3781
```

Only `tailscale serve` should reach that port, so the gateway always binds it to `127.0.0.1`, whatever `HOST` says. It sets the signed-in user on each request, and the gateway accepts no other login there. Then open `https://<machine>.<tailnet>.ts.net:8443`.

If a public host also points at the gateway, `PUBLIC_LANDING_ONLY=true` reduces that port to the landing page. Bots keep their local tool server.

If you serve the app from another address, list it in `ALLOWED_ORIGINS`. The gateway refuses WebSockets and changes that come from any other site.

## User profiles

User profiles are a beta feature. Turn them on in **Settings → Beta → User profiles** on the
computer running Kinbot. Until then nothing changes: there is no profile switcher, no other
gateway runs, and Kinbot doesn't read or write `profiles.json`. Turning it off again stops the
other profiles and keeps their data.

Each profile has its own Bots, rooms, settings, Vault, sign-in and browser storage, its own Kinbot
gateway and its own T3 Code environment. It never gets the default profile's T3 Code token, Vault
or sessions, and it only opens on this computer: remote access links always open the default
profile. To add one, open the profile menu, choose **Add profile**, and enter a name and the T3 Code
environment's URL and access token. You can also give its secrets directory for Bot login secret
cards. A new profile has an account of its own: open it from the default profile the first time, which
takes you to create it. Opened any other way it says it isn't set up.

**Manage profiles** lets you edit the appearance, open profiles side by side, archive them, and
restore their data later. **Show on startup** displays the picker in new tabs. The manager also
shows whether each T3 Code environment and Kinbot gateway is available. If a profile's token
expires, use **Renew T3 Code token**. Kinbot checks the environment's identity before accepting
the token or forwarding requests.

### Moving a profile into an organization

Organizations do what profiles did without a second environment. **Manage profiles → Move to an
organization** makes a new organization with the profile's name and brings its bots (instructions,
memory, files, skills), rooms, Vault items, shared memory and routines into this Kinbot, under it.
It shows what will move, and what won't, before it starts. The profile is only read, never changed:
its gateway is stopped (archived, so **Restore** or **Undo the move** starts it again). Its T3 Code
is your own process and keeps running until you stop it, so stop it to keep the old routines from
running twice.

What stays behind: conversations (bots' and rooms') live in the profile's T3 Code, a bot's model,
access level and approval rules start as a new bot's, and a bot made from a project of your own
stays with the profile. Routines arrive paused, and wait for the new organization's AI account. If
the move is cut off, **Continue** finishes it; **Undo the move** removes the copies (bots go to the
trash) while the profile exists.

### Profile CLI commands

Use `kinbot profile` (or `node server/cli.mjs profile` from a source checkout) to manage profiles
from a terminal:

```sh
kinbot profile list                          # list profiles, URLs, and archive state
kinbot profile status                        # show gateway and T3 connection status
kinbot profile add <id> --name <Name> ...    # register a new profile
kinbot profile archive <id>                  # stop a profile and mark it archived
kinbot profile restore <id>                  # unarchive a profile and start it
kinbot profile remove <id>                   # permanently delete an archived profile (Kinbot stopped)
kinbot profile renew-token <id> --t3-token-file <path>
```

On Linux and macOS, the other mutating profile commands (`add`, `archive`, `restore`, and
`renew-token`) automatically send `SIGHUP` to a running primary gateway (via `gateway.pid`) so
profile changes take effect without restarting the main gateway. On Windows, restart Kinbot after
these commands. Changing a profile's T3 Code URL also needs a token from that environment. `remove` runs only
while Kinbot is stopped (otherwise use **Manage profiles → Delete**, which stops the profile's
gateway first), and it deletes only the profile's own folder under `profiles/`, not a custom T3
secrets directory.

### Setting up a T3 Code environment for a profile

First run a second T3 Code environment. Give it a different data directory and port, and keep the
process running while using the additional profile:

```sh
t3 serve --base-dir "$HOME/.t3-research" --host 127.0.0.1 --port 4773 --no-browser
```

In another terminal, issue a token for the Add profile form. To register the profile from the
command line instead, use the following example. The token file can be removed after registration
because Kinbot saves its own copy inside the new profile:

```sh
token_file=$(mktemp)
t3 auth session issue --base-dir "$HOME/.t3-research" --label "Kinbot Research" --ttl 365d --token-only > "$token_file"
kinbot profile add research --name Research --port 4780 --t3-url http://127.0.0.1:4773 \
  --t3-token-file "$token_file" --t3-secrets-dir "$HOME/.t3-research/userdata/secrets/files"
rm "$token_file"
kinbot service restart
```

For a source checkout or a gateway running in a terminal, run the `profile add` command via
`node server/cli.mjs` and restart that gateway instead. Use the same `KINBOT_HOME`, `PORT`, and
`T3_URL` for profile setup and the gateway. The profile starts once **User profiles** is on in Settings → Beta. `kinbot profile list` shows each profile's address.
Once the new profile is running, switch back using the same menu. Set up model providers for its
environment in T3 Code. A profile separates app data for one computer user. For separate users
with independent filesystem permissions, use separate operating-system accounts.
