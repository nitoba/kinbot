# Kinbot CLI and installer reference

Every command below is in `server/cli.mts` (`kinbot help` prints the same list). `kinbot` is an alias of `kinbot`.

## Commands

| Command | What it does |
|---|---|
| `kinbot up` | Writes `~/.kinbot/.env`, gets a T3 token if none is saved, installs and starts the background service, and waits for the app to answer. |
| `kinbot up --port <n>` | Same, and saves `PORT=<n>`. The default is 3780. |
| `kinbot up --t3-url <url>` | Same, and saves `T3_URL`. The default is `http://127.0.0.1:3773`. |
| `kinbot up --no-service` | Writes the settings only. Start the gateway with `kinbot serve`. |
| `kinbot up --tailscale` | Also turns on the Tailscale link. |
| `kinbot up --runtime <bun\|node>` | Runs the service on Bun (default) or Node 22.18+. |
| `kinbot serve` | Runs the gateway in this terminal. |
| `kinbot address setup` | Gives Kinbot the name `https://kinbot.localhost` (asks the administrator password once; reuses a running portless proxy; undoes every step if one fails). Exit 0: works. Exit 3: not set up, Kinbot stays at `http://127.0.0.1:<port>`. Exit 4: set up but not verified (no curl). `--no-address` or `KINBOT_ADDRESS=off` skips it. |
| `kinbot address status [--json]` | Whether the name is set up and works: proxy, certificate, route. |
| `kinbot address remove` | Removes only Kinbot's own routes and `PORTLESS_URL` from `.env`; when Kinbot started the proxy and nothing else uses it, also the proxy, the certificate and the port setting (one password). |
| `kinbot address verify-copy` | Checks the copy of portless the proxy's service runs against the pinned digest and rebuilds it if it differs. The proxy's unit runs it before every start. |
| `kinbot doctor [--json]` | Checks Kinbot end to end, address included; says what to do; exits 1 when something is wrong. |
| `kinbot status [--json]` | Version, data folder, service, gateway, T3 Code URL, password, Tailscale and Cloudflare state. |
| `kinbot update [version]` | Installs the newest release, or `<version>`, and restarts the service. |
| `kinbot update --check` | Only says whether a newer release exists. |
| `kinbot update --preview` | Includes preview releases. |
| `kinbot update --yes` | Doesn't ask before the restart. |
| `kinbot update <version> --allow-downgrade` | Installs an older version. |
| `kinbot rollback` | Goes back to the version before the last update. |
| `kinbot service install [--runtime <bun\|node>]` | Writes and starts the service. |
| `kinbot service uninstall` | Removes the service. Keeps the data. |
| `kinbot service restart` | Restarts the service. |
| `kinbot service status` | Says whether the service is installed. |
| `kinbot service migrate` | Moves a service on Node to Bun, and back to Node if Bun never answers. |
| `kinbot tailscale <on\|off\|status>` | Private link for the person's tailnet, through Tailscale Serve. |
| `kinbot tunnel <on\|off\|status>` | Public Cloudflare quick-tunnel link. Needs a password first. |
| `kinbot password` | Sets the password the app asks for. Reads it from the terminal or stdin. Signs out every other device. |
| `kinbot key add <name> --room <id or name>` | An access key for one of the owner's own programs on this computer, for that room only (or `--all-rooms`). Printed once; `--quiet` prints just the key. For the owner, never for a bot. |
| `kinbot key list [--json]` | The access keys, what each is for and when it was last used. |
| `kinbot key remove <name>` | Takes a key away. It stops working at once. |
| `kinbot isolation <status\|off>` | Shows or turns off "Isolate bots from Kinbot's secrets". `off` is the fix when the API answers 503 to everything. |
| `kinbot bridge <install\|uninstall\|status>` | Configures Antigravity's global MCP bridge. |
| `kinbot profile …` | Manages extra user profiles. See `docs/self-hosting.md`. |
| `kinbot uninstall [--purge] [--yes]` | Removes Kinbot. `--purge` also deletes the data, after asking. |
| `kinbot version` | Prints the version. |

## Installer settings

Set these as environment variables before `sh`, for example `curl -fsSL <install.sh url> | KINBOT_VERSION=0.2.0 sh`.

| Variable | Default | Meaning |
|---|---|---|
| `KINBOT_VERSION` | newest release | Exact version to install. |
| `KINBOT_HOME` | `~/.kinbot` | Data and installs. |
| `KINBOT_INSTALL_BIN_DIR` | `~/.local/bin` | Where the `kinbot` command goes. |
| `KINBOT_RELEASE_BASE_URL` | GitHub releases | Download mirror. Files are read from `<base>/v<version>/`. |
| `KINBOT_RUNTIME` | `bun` | `bun` or `node`. Also `sh -s -- --runtime node`. |
| `KINBOT_T3_URL` | `T3_URL` in `.env`, else `http://127.0.0.1:3773` | Where T3 Code answers. |
| `KINBOT_T3_WAIT` | `30` | Seconds to wait for a closed T3 Code desktop app. |
| `KINBOT_BUN_INSTALL_URL` | `https://bun.sh/install` | Bun's installer. |
| `KINBOT_T3_INSTALL_URL` | `https://t3.codes/install.sh` | T3 Code's installer. |
