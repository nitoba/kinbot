# Kinbot for Windows

Kinbot for Windows is distributed in two ways:

1. **One-Click Installer (`Kinbot-Setup-<version>.exe`)**: A self-contained Windows setup executable built with Inno Setup. It installs per-user into `%LOCALAPPDATA%\Programs\Kinbot` without requiring UAC elevation, sets up Start Menu and Startup shortcuts, and registers with Windows Apps & Features for clean uninstallation.
2. **Portable Bundle (`Kinbot-<version>-win64.zip`)**: One portable folder with `Kinbot.exe` and the bundled Bun runtime. There is no installer and no admin prompt.

Both carry Bun (`runtime\bun.exe`). A build can carry Node instead (`runtime\node.exe`, `-Runtime node`, see "Choosing the runtime"); the release workflow builds that one too, as a check, and keeps it as a workflow artifact.

## Using the Installer

Download and run `Kinbot-Setup-<version>.exe`.
- **Zero UAC Elevation**: Installs per-user without administrative rights.
- **Automated / Silent Install**: Run with `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART` for unattended setups (e.g., winget / chocolatey).
- **Shortcut & Branding**: Automatically registers Start Menu, Desktop (optional), and Startup shortcuts with `kinbot.ico`; the Start Menu and Desktop ones carry `AppUserModelID = Kinbot`.
- **Upgrades and uninstall**: The installer stops the running gateway first (through `gateway.pid`), so an upgrade replaces its files and a silent upgrade starts it again in the background. It shares its folder with the portable bundle, so either one upgrades the other.

## Using the Portable Bundle

```
Kinbot-<version>-win64\
├── Kinbot.exe        the launcher (Kinbot icon, app window)
├── kinbot.ico        icon for the shortcuts it creates
├── app\                the gateway and the built web app
├── runtime\bun.exe     Bun, against which the gateway runs (node.exe in a Node build)
└── README.txt          the same steps, for whoever gets the folder
```

Double-click `Kinbot.exe`. The first run copies `app\` and `runtime\` into
`%LOCALAPPDATA%\Programs\Kinbot`, adds Kinbot to the Start Menu and to the
Startup folder, starts the gateway in the background, and opens the app window
only once `http://127.0.0.1:3780/api/health` answers. Later runs reuse that copy.

| What | Where |
| --- | --- |
| App | `%LOCALAPPDATA%\Programs\Kinbot` |
| Settings, token, Bots | `%USERPROFILE%\.kinbot` |
| Log | `%USERPROFILE%\.kinbot\logs\gateway.log` |
| Start Menu | `Kinbot` |
| Autostart | Start Menu → Startup → `Kinbot` (`--background`) |

## Why not Task Scheduler

Creating a scheduled task needs an elevated token on locked-down machines, and a
portable app must not ask for elevation. The launcher uses the per-user Startup
folder instead, which needs no privileges and does the same job: the gateway
starts when that user signs in.

`kinbot up` writes the same pieces when you run it from a checkout: a runner
script (`%USERPROFILE%\.kinbot\kinbot-serve.cmd`) plus the Startup shortcut.
The gateway records its PID in `%USERPROFILE%\.kinbot\gateway.pid`, which is
how restart and upgrade stop the old process.

## Building the installer

Building `Kinbot-Setup-<version>.exe` requires Inno Setup 6 (`ISCC.exe`):

```powershell
powershell -ExecutionPolicy Bypass -File windows\build-installer.ps1
```

This compiles the portable bundle and produces `dist\windows\Kinbot-Setup-<version>.exe`.

## Building the bundle

```powershell
# web\dist must exist: bun run --cwd web build
powershell -ExecutionPolicy Bypass -File windows\build-bundle.ps1
```

It produces `dist\windows\Kinbot-<version>-win64\` and a `.zip` beside it. The
launcher is Go, so nothing here needs Visual Studio:

```powershell
powershell -ExecutionPolicy Bypass -File windows\launcher\build.ps1
```

`launcher/build.ps1` regenerates `kinbot.ico` from `web\public\icon-512.png`
and compiles the icon and the version from `package.json` into a single Windows
resource with `goversioninfo`, so the exe, the Start Menu entry, the taskbar and
Explorer's Details tab all show Kinbot's own branding. One resource file is
required: two `.syso` files with `.rsrc` sections cannot be linked into one exe.

## Choosing the runtime

The bundle carries Bun unless `-Runtime node` says otherwise (docs/design/BUN.md, slices 6 and 7). `-Runtime` is an option of both scripts: `bun` (the default) puts `runtime\bun.exe` in the bundle, `node` puts `runtime\node.exe` where it always was.

```powershell
# the default: bun.exe from PATH, or -BunExe <path>
powershell -ExecutionPolicy Bypass -File windows\build-bundle.ps1
powershell -ExecutionPolicy Bypass -File windows\build-installer.ps1
# the way back: node.exe from PATH, or -NodeExe <path> (build-bundle.ps1)
powershell -ExecutionPolicy Bypass -File windows\build-bundle.ps1 -Runtime node -OutDir dist\windows-node
powershell -ExecutionPolicy Bypass -File windows\build-installer.ps1 -Runtime node -OutDir dist\windows-node
```

Both builds keep the same output names (`Kinbot-<version>-win64.zip`, `Kinbot-Setup-<version>.exe`), so give a Node build its own `-OutDir`. A Bun bundle carries `bun.exe` and no `node.exe`, and its `README.txt` says so.

The launcher has no setting for the runtime: it runs what `runtime\` holds. `bun.exe` is started as `bun.exe --no-env-file app\server\cli.mjs serve` with `KINBOT_RUNTIME=bun` in its environment (any inherited value is replaced), so the service file, the updater and the Antigravity bridge the gateway writes stay on Bun. `node.exe` is started as it always was, with no extra flag or variable.

**What the move to Bun means here.** The bundle carries its runtime, so there is nothing for the gateway to migrate by itself: installing the newest bundle (the installer, or `Kinbot.exe` from the new zip) replaces `runtime\node.exe` with `runtime\bun.exe`, as described next, and the launcher starts the gateway on Bun. A gateway still running from an old Node bundle never rewrites anything on its own: it sees it runs from `<app>\runtime\` beside `Kinbot.exe` and says in `logs\update.log` that the runtime comes with the app. A Node bundle stays Node until a Bun one is installed over it, and installing a Node one (`-Runtime node`) puts it back. A `kinbot-serve.cmd` runner from `kinbot up` that does not belong to a bundle (the `install.ps1` route) is moved to Bun the way Linux and macOS services are: the gateway starts a helper that rewrites the runner, restarts, and writes Node back if Bun doesn't answer (`kinbot service migrate` does it by hand).

**Switching an existing install.** Running or installing a bundle whose `runtime\` holds other runtimes than the installed one counts as an upgrade even when the app version is the same: the launcher closes its open window, stops the gateway through `gateway.pid`, and replaces the whole `runtime\` folder (the installer does the same through `[InstallDelete]`), so the old `node.exe` or `bun.exe` is gone, not left next to the new one. If a folder does hold both (copied by hand), the launcher reads it as Bun. Going back is the same with a Node bundle. The settings and bots in `%USERPROFILE%\.kinbot` are not touched.

A runner script written earlier by `kinbot up` (`%USERPROFILE%\.kinbot\kinbot-serve.cmd`, and the `Kinbot Gateway` shortcut that calls it) keeps the path of the runtime it was written with, which a switch removes. The gateway repairs it the next time it starts: when the runner names an executable that no longer exists, it rewrites the runner for the runtime it is running on, and leaves a runner whose executable still exists alone. The `Kinbot` Startup shortcut never needed it: it starts `Kinbot.exe --background`, which picks the runtime again. To choose the runner's runtime yourself, run the installed runtime's CLI with that choice, for example `runtime\bun.exe --no-env-file app\server\cli.mjs service install --runtime bun` (or `runtime\node.exe app\server\cli.mjs service install --runtime node`).

## Window

`Kinbot.exe` hosts Microsoft Edge's embedded **WebView2** runtime directly in a
native Win32 window owned 100% by `Kinbot.exe`. This binds the running window
strictly to Kinbot's process identity and taskbar icon:
- **Taskbar Grouping & Identity**: The process calls `SetCurrentProcessExplicitAppUserModelID("Kinbot")`
  and sets `PKEY_AppUserModel_ID = "Kinbot"`, ensuring the window lights up the pinned Kinbot icon,
  shows `kinbot.ico`, and provides a jump list context menu titled `Kinbot` instead of Microsoft Edge.
- **Single Instance Activation**: Clicking the pinned icon or shortcut when Kinbot is already open
  automatically activates and brings the existing Kinbot window to the foreground. A newer
  portable bundle closes the open window first, so it can replace the installed `Kinbot.exe`.
- **Isolated Profile**: The browser profile is isolated in `%USERPROFILE%\.kinbot\browser`.
- **Fallback**: On systems where the WebView2 runtime is absent, the launcher automatically falls
  back to Chromium / Edge in dedicated standalone app mode with suppression flags (`--disable-fre`)
  and isolated browser profile directory. Without Edge or Chrome the default browser opens the URL.
