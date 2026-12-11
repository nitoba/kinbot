# Kinbot troubleshooting

Each row names what the person or the installer reports, the cause in the code, and the fix. Run `kinbot status --json` and read the end of `~/.kinbot/logs/gateway.log` first.

| Symptom | Cause | Fix |
|---|---|---|
| `kinbot: command not found` | `~/.local/bin` is not on `PATH`. | Call `~/.local/bin/kinbot`. |
| Installer: `couldn't find Kinbot's version or download package.json` | The repo has no release yet, or GitHub's API is unreachable. | Wait for a release on the Kinbot releases page, or set `KINBOT_VERSION`. |
| Installer: `the Bun installer failed` | Bun's installer needs `unzip`. | Ask the person to install `unzip` (`sudo dnf install unzip` or `sudo apt install unzip`), then run the installer again. |
| Installer: `T3 Code is installed but not open` | The T3 Code desktop app is closed and Kinbot has no token yet. | Ask the person to open T3 Code, then run the installer again. |
| Installer: `T3 Code didn't answer at http://127.0.0.1:3773` | The `t3code` service didn't start within 90 seconds. | `systemctl --user status t3code`, then `systemctl --user restart t3code`. |
| Setup page: **T3 Code isn't answering** | T3 Code stopped or is still starting. | `systemctl --user restart t3code` when the installer made that unit. Otherwise ask the person to open the T3 Code desktop app. |
| `The service started but the app doesn't answer on port 3780` | Another program holds the port, or the gateway fails at start. | If `gateway.log` shows the port in use: `kinbot up --port 3790`, then `kinbot service restart`. Otherwise fix what the log says. |
| Mac: Claude shows "not signed in" though it is | T3 Code was started over SSH, outside the login session, so Claude can't read its keychain. | Sign in from Terminal on the Mac's screen; run T3 Code as the desktop app or with `t3 service install`, not `t3 serve` over SSH. |
| `kinbot update` prints `Not restarted` | No terminal to confirm the restart. | `kinbot update --yes`. |
| An update ends with `went back to <version>` | The new version didn't answer within 90 seconds. | Read `~/.kinbot/logs/update.log` and `gateway.log`. |
| The API answers 503 to every request | Bot isolation found a link on the way to `KINBOT_HOME` or the keys. | `kinbot isolation off`. See "Locked out by isolation" in `docs/self-hosting.md`. |
| Kinbot stops when the person logs out | Lingering is off. | `loginctl enable-linger "$USER"`. |
| Setup page: **Firefox can't install apps on Linux** | Firefox on Linux can't install web apps. | Use Kinbot in a tab, or install from Chromium, Chrome, Edge or Brave. |
| Setup page: **Notifications are blocked** | The browser denied the permission. | Allow notifications for the site in the browser, then turn them on again. |
| Brave: no push service | Brave's push setting is off. | Brave **Settings › Privacy**: turn on **Use Google services for push messaging**. |
| Installer: `Couldn't set up the named address` | The password was refused, no terminal could ask it, port 443 or `kinbot.localhost` is taken, there is no systemd, the certificate wasn't taken, or the proxy didn't start. `kinbot address setup` printed the reason above that line, and what it undid. | Kinbot works at `http://127.0.0.1:3780`. Fix the reason, then run `kinbot address setup` in a terminal that can ask the password. |
| Installer: `is set up, but it couldn't be checked` | The name is set up but there is no `curl` to check it (exit 4). | Open `https://kinbot.localhost`; if it doesn't open, `kinbot doctor`. |
| `kinbot doctor`: `The program the proxy runs was changed` | The copy of portless in `~/.local/share/kinbot` differs from the pinned release. | `kinbot address verify-copy` puts it back (the proxy's unit does it before each start). If it refuses, the portless in the Kinbot release is not the pinned one: reinstall Kinbot. |
| `https://kinbot.localhost` doesn't open, but `http://127.0.0.1:3780` does | The proxy stopped, the certificate isn't trusted, or the route is gone. | `kinbot doctor` says which. `systemctl --user status kinbot-portless` (Linux), then `kinbot address setup`. Never `portless clean` or `proxy stop`. |
| Browser warns about the certificate at `https://kinbot.localhost` | The system trusts the portless CA but Chrome's NSS database doesn't (`certutil` is missing), or the CA isn't trusted at all. | Install `nss-tools` (`libnss3-tools` on Debian/Ubuntu), then `kinbot address setup`. |
| `kinbot address setup`: `won't trust it`, `never makes a computer trust a certificate it didn't make`, `is a link` / `can be written by other users` | A certificate in `~/.portless` that Kinbot didn't make (or a reused proxy's certificate) isn't trusted yet by this computer, or `~/.portless` / `~/.local/share/kinbot` isn't a plain folder of the person's. Nothing was changed. | Move `~/.portless` away if nothing else uses it, or trust the proxy's certificate yourself, then run `kinbot address setup` again. |
| The proxy's service won't start (`sha256sum: ... FAILED`) | The copy of Bun in `~/.local/share/kinbot/bun` isn't the bytes Kinbot copied. | `kinbot doctor` says it; `kinbot address remove`, then `kinbot address setup`. |
