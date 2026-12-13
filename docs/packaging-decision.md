# Packaging decision: standalone companion app

> This record comes from [Threebot](https://github.com/swk-tools/threebot), the project Kinbot is built on, and is kept as Threebot wrote it. Where it applies, it still describes how Kinbot works.

Kinbot stays a **standalone companion application**, not a T3 Code plugin or
extension.

## Why not a plugin/extension

- T3 Code exposes no plugin or extension host: there is no `t3 plugin install`
  command, no extension manifest, and no in-process extension API in the CLI or
  desktop app. The supported integration surface is T3 Code's HTTP API and MCP,
  which Kinbot already uses.
- Kinbot is a long-running Node gateway with its own web UI (PWA), background
  service, updater, remote access (Tailscale/Cloudflare), encrypted vault and
  notification pipeline. Forcing that into T3 Code's Electron process would
  couple release cadences and make Windows/macOS/Linux packaging depend on T3
  Code's internals.
- Running standalone keeps Kinbot's release and update loop independent while
  still using only normal T3 threads/projects, so any Bot stays openable in
  T3 Code at any time.

## Windows packaging

Kinbot packages for Windows as a first-class target, and Windows asks for no
elevation at any point.

**State today (issue #295):** this is the design, not what is published. No
release has carried the installer or the portable zip yet (the `release-windows`
job runs after the release job and has never published them), and Windows has no
bot isolation (#171). The README, the landing page and the release notes say so.

- The portable bundle (`windows/build-bundle.ps1`) is the download: `Kinbot.exe`,
  `app\` and a bundled Node. The first run copies the app to
  `%LOCALAPPDATA%\Programs\Kinbot`, adds Start Menu and Startup shortcuts with
  Kinbot's icon, starts the gateway and only then opens the app window.
- `Kinbot.exe` is a Go launcher (`windows/launcher`), so building it needs no
  Visual Studio; `rsrc` compiles `kinbot.ico` into the exe.
- `server/service.mts` starts the gateway from the per-user Startup folder.
  Task Scheduler was the first design and is gone: creating a task needs an
  elevated token on locked-down machines. The gateway writes `gateway.pid`, which
  is how a restart or an upgrade stops the old process.
- `install.ps1` still works for a release installed under
  `%KINBOT_HOME%\runtime\versions`; `kinbot up` writes the same runner script
  and Startup shortcut. Junctions stand in for symlinks, and PATH/node/`t3`
  lookups understand drive letters, `node.exe` and `.cmd` launchers.
- `run()` starts `.cmd`/`.bat` through `cmd.exe /d /s /c`: Node refuses to spawn
  them directly with `EINVAL`, which is what made `kinbot up` die while asking
  T3 Code for a token.

Install on Windows:

```powershell
# portable bundle: unzip, then double-click Kinbot.exe
# or from a checkout:
irm https://raw.githubusercontent.com/nitoba/kinbot/main/install.ps1 | iex
kinbot up
```
