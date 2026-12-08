# Kinbot CLI and installer reference

Every command below is in `server/cli.mts` (`kinbot help` prints the same list). `threebot` is an alias of `kinbot`.

## Commands

| Command | What it does |
|---|---|
| `kinbot up` | Writes `~/.threebot/.env`, gets a T3 token if none is saved, installs and starts the background service, and waits for the app to answer. |
| `kinbot up --port <n>` | Same, and saves `PORT=<n>`. The default is 3780. |
| `kinbot up --t3-url <url>` | Same, and saves `T3_URL`. The default is `http://127.0.0.1:3773`. |
| `kinbot up --no-service` | Writes the settings only. Start the gateway with `kinbot serve`. |
| `kinbot up --tailscale` | Also turns on the Tailscale link. |
| `kinbot up --runtime <bun\|node>` | Runs the service on Bun (default) or Node 22.18+. |
| `kinbot serve` | Runs the gateway in this terminal. |
| `kinbot address setup` | Gives Kinbot the name `https://kinbot.localhost` (asks the administrator password once; reuses a running portless proxy). Exit 0: the name works. Exit 3: not set up, Kinbot stays at `http://127.0.0.1:<port>`. `--no-address` or `KINBOT_ADDRESS=off` skips it. |
| `kinbot address status [--json]` | Whether the name is set up and works: proxy, certificate, route. |
| `kinbot address remove` | Removes only the routes Kinbot added, and `PORTLESS_URL` from `.env`. The proxy keeps running. |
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
| `kinbot isolation <status\|off>` | Shows or turns off "Isolate bots from Kinbot's secrets". `off` is the fix when the API answers 503 to everything. |
| `kinbot bridge <install\|uninstall\|status>` | Configures Antigravity's global MCP bridge. |
| `kinbot profile …` | Manages extra user profiles. See `docs/self-hosting.md`. |
| `kinbot uninstall [--purge] [--yes]` | Removes Kinbot. `--purge` also deletes the data, after asking. |
| `kinbot version` | Prints the version. |

## Installer settings

Set these as environment variables before `sh`, for example `curl -fsSL <install.sh url> | THREEBOT_VERSION=0.2.0 sh`.

| Variable | Default | Meaning |
|---|---|---|
| `THREEBOT_VERSION` | newest release | Exact version to install. |
| `THREEBOT_HOME` | `~/.threebot` | Data and installs. |
| `THREEBOT_INSTALL_BIN_DIR` | `~/.local/bin` | Where the `kinbot` command goes. |
| `THREEBOT_RELEASE_BASE_URL` | GitHub releases | Download mirror. Files are read from `<base>/v<version>/`. |
| `KINBOT_RUNTIME` | `bun` | `bun` or `node`. Also `sh -s -- --runtime node`. |
| `KINBOT_T3_URL` | `T3_URL` in `.env`, else `http://127.0.0.1:3773` | Where T3 Code answers. |
| `KINBOT_T3_WAIT` | `30` | Seconds to wait for a closed T3 Code desktop app. |
| `KINBOT_BUN_INSTALL_URL` | `https://bun.sh/install` | Bun's installer. |
| `KINBOT_T3_INSTALL_URL` | `https://t3.codes/install.sh` | T3 Code's installer. |
