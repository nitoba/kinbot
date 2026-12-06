# Threebot for Windows

Threebot for Windows is distributed in two ways:

1. **One-Click Installer (`Threebot-Setup-<version>.exe`)**: A self-contained Windows setup executable built with Inno Setup. It installs per-user into `%LOCALAPPDATA%\Programs\Threebot` without requiring UAC elevation, sets up Start Menu and Startup shortcuts, and registers with Windows Apps & Features for clean uninstallation.
2. **Portable Bundle (`Threebot-<version>-win64.zip`)**: One portable folder with `Threebot.exe` and the bundled Bun runtime. There is no installer and no admin prompt.

Both carry Bun (`runtime\bun.exe`). A build can carry Node instead (`runtime\node.exe`, `-Runtime node`, see "Choosing the runtime"); the release workflow builds that one too, as a check, and keeps it as a workflow artifact.

## Using the Installer

Download and run `Threebot-Setup-<version>.exe`.
- **Zero UAC Elevation**: Installs per-user without administrative rights.
- **Automated / Silent Install**: Run with `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART` for unattended setups (e.g., winget / chocolatey).
- **Shortcut & Branding**: Automatically registers Start Menu, Desktop (optional), and Startup shortcuts with `threebot.ico`; the Start Menu and Desktop ones carry `AppUserModelID = Threebot`.
- **Upgrades and uninstall**: The installer stops the running gateway first (through `gateway.pid`), so an upgrade replaces its files and a silent upgrade starts it again in the background. It shares its folder with the portable bundle, so either one upgrades the other.

## Using the Portable Bundle

```
Threebot-<version>-win64\
├── Threebot.exe        the launcher (Threebot icon, app window)
├── threebot.ico        icon for the shortcuts it creates
├── app\                the gateway and the built web app
├── runtime\bun.exe     Bun, against which the gateway runs (node.exe in a Node build)
└── README.txt          the same steps, for whoever gets the folder
```

Double-click `Threebot.exe`. The first run copies `app\` and `runtime\` into
`%LOCALAPPDATA%\Programs\Threebot`, adds Threebot to the Start Menu and to the
Startup folder, starts the gateway in the background, and opens the app window
only once `http://127.0.0.1:3780/api/health` answers. Later runs reuse that copy.

| What | Where |
| --- | --- |
| App | `%LOCALAPPDATA%\Programs\Threebot` |
| Settings, token, Bots | `%USERPROFILE%\.threebot` |
| Log | `%USERPROFILE%\.threebot\logs\gateway.log` |
| Start Menu | `Threebot` |
| Autostart | Start Menu → Startup → `Threebot` (`--background`) |

## Why not Task Scheduler

Creating a scheduled task needs an elevated token on locked-down machines, and a
portable app must not ask for elevation. The launcher uses the per-user Startup
folder instead, which needs no privileges and does the same job: the gateway
starts when that user signs in.

`threebot up` writes the same pieces when you run it from a checkout: a runner
script (`%USERPROFILE%\.threebot\threebot-serve.cmd`) plus the Startup shortcut.
The gateway records its PID in `%USERPROFILE%\.threebot\gateway.pid`, which is
how restart and upgrade stop the old process.

## Building the installer

Building `Threebot-Setup-<version>.exe` requires Inno Setup 6 (`ISCC.exe`):

```powershell
powershell -ExecutionPolicy Bypass -File windows\build-installer.ps1
```

This compiles the portable bundle and produces `dist\windows\Threebot-Setup-<version>.exe`.

## Building the bundle

```powershell
# web\dist must exist: bun run --cwd web build
powershell -ExecutionPolicy Bypass -File windows\build-bundle.ps1
```

It produces `dist\windows\Threebot-<version>-win64\` and a `.zip` beside it. The
launcher is Go, so nothing here needs Visual Studio:

```powershell
powershell -ExecutionPolicy Bypass -File windows\launcher\build.ps1
```

`launcher/build.ps1` regenerates `threebot.ico` from `web\public\icon-512.png`
and compiles the icon and the version from `package.json` into a single Windows
resource with `goversioninfo`, so the exe, the Start Menu entry, the taskbar and
Explorer's Details tab all show Threebot's own branding. One resource file is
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

Both builds keep the same output names (`Threebot-<version>-win64.zip`, `Threebot-Setup-<version>.exe`), so give a Node build its own `-OutDir`. A Bun bundle carries `bun.exe` and no `node.exe`, and its `README.txt` says so.

The launcher has no setting for the runtime: it runs what `runtime\` holds. `bun.exe` is started as `bun.exe --no-env-file app\server\cli.mjs serve` with `KINBOT_RUNTIME=bun` in its environment (any inherited value is replaced), so the service file, the updater and the Antigravity bridge the gateway writes stay on Bun. `node.exe` is started as it always was, with no extra flag or variable.

**What the move to Bun means here.** The bundle carries its runtime, so there is nothing for the gateway to migrate by itself: installing the newest bundle (the installer, or `Threebot.exe` from the new zip) replaces `runtime\node.exe` with `runtime\bun.exe`, as described next, and the launcher starts the gateway on Bun. A gateway still running from an old Node bundle never rewrites anything on its own: it sees it runs from `<app>\runtime\` beside `Threebot.exe` and says in `logs\update.log` that the runtime comes with the app. A Node bundle stays Node until a Bun one is installed over it, and installing a Node one (`-Runtime node`) puts it back. A `threebot-serve.cmd` runner from `threebot up` that does not belong to a bundle (the `install.ps1` route) is moved to Bun the way Linux and macOS services are: the gateway starts a helper that rewrites the runner, restarts, and writes Node back if Bun doesn't answer (`kinbot service migrate` does it by hand).

**Switching an existing install.** Running or installing a bundle whose `runtime\` holds other runtimes than the installed one counts as an upgrade even when the app version is the same: the launcher closes its open window, stops the gateway through `gateway.pid`, and replaces the whole `runtime\` folder (the installer does the same through `[InstallDelete]`), so the old `node.exe` or `bun.exe` is gone, not left next to the new one. If a folder does hold both (copied by hand), the launcher reads it as Bun. Going back is the same with a Node bundle. The settings and bots in `%USERPROFILE%\.threebot` are not touched.

A runner script written earlier by `threebot up` (`%USERPROFILE%\.threebot\threebot-serve.cmd`, and the `Threebot Gateway` shortcut that calls it) keeps the path of the runtime it was written with, which a switch removes. The gateway repairs it the next time it starts: when the runner names an executable that no longer exists, it rewrites the runner for the runtime it is running on, and leaves a runner whose executable still exists alone. The `Threebot` Startup shortcut never needed it: it starts `Threebot.exe --background`, which picks the runtime again. To choose the runner's runtime yourself, run the installed runtime's CLI with that choice, for example `runtime\bun.exe --no-env-file app\server\cli.mjs service install --runtime bun` (or `runtime\node.exe app\server\cli.mjs service install --runtime node`).

## Window

`Threebot.exe` hosts Microsoft Edge's embedded **WebView2** runtime directly in a
native Win32 window owned 100% by `Threebot.exe`. This binds the running window
strictly to Threebot's process identity and taskbar icon:
- **Taskbar Grouping & Identity**: The process calls `SetCurrentProcessExplicitAppUserModelID("Threebot")`
  and sets `PKEY_AppUserModel_ID = "Threebot"`, ensuring the window lights up the pinned Threebot icon,
  shows `threebot.ico`, and provides a jump list context menu titled `Threebot` instead of Microsoft Edge.
- **Single Instance Activation**: Clicking the pinned icon or shortcut when Threebot is already open
  automatically activates and brings the existing Threebot window to the foreground. A newer
  portable bundle closes the open window first, so it can replace the installed `Threebot.exe`.
- **Isolated Profile**: The browser profile is isolated in `%USERPROFILE%\.threebot\browser`.
- **Fallback**: On systems where the WebView2 runtime is absent, the launcher automatically falls
  back to Chromium / Edge in dedicated standalone app mode with suppression flags (`--disable-fre`)
  and isolated browser profile directory. Without Edge or Chrome the default browser opens the URL.
