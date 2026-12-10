# Bot Isolation & Sandboxing Guide

By default, Kinbot runs `t3 serve` and Bot workspaces under the same OS user as the gateway. A Bot with `full-access` permissions can therefore read files owned by that user (including the vault key in `~/.config/kinbot/keys` and `~/.kinbot/vault.enc`).

## 1. In-Process Credential Brokering (Enabled by Default)

- Global provider files (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.codex/config.toml`) are **no longer mutated** by default. Instructions and MCP configurations are scoped to each Bot's own workspace directory.
  - Set `KINBOT_ALLOW_GLOBAL_CONFIG=1` only if you explicitly want the legacy global-file behavior.
- The gateway issues **short-lived, revocable MCP tokens** (`tb_mcp_...`) per Bot via `server/mcp-token-broker.mts`, instead of writing static master secrets.

## 2. Optional OS-Level / Container Sandboxing

To isolate `full-access` Bots from `~/.config/kinbot/keys`, `vault.enc`, and your personal home directory:

### Option A: Dedicated Unprivileged OS User (Linux / macOS)

1. Create a dedicated user (e.g. `kinbot-agent`) that owns only the Bot workspaces directory.
2. Keep `~/.config/kinbot/keys`, `~/.kinbot/vault.enc`, and `~/.kinbot/bots/.botapp/kinbot.db` readable **only** by the gateway user (`chmod 0600`).
3. Run `t3 serve` as `kinbot-agent` (or configure `KINBOT_SANDBOX_MODE=user` and `KINBOT_SANDBOX_USER=kinbot-agent`). The settings keep Kinbot's `KINBOT_` prefix: Kinbot keeps Kinbot's names so it can keep taking in Kinbot's updates.

### Option B: Docker Container Runner

Configure:
```sh
KINBOT_SANDBOX_MODE=docker
KINBOT_SANDBOX_IMAGE=node:22-slim
```
`server/sandbox.mts` builds container invocations with `--cap-drop=ALL`, `--security-opt=no-new-privileges`, and mounts only the Bot's workspace directory (`-v <workspace>:/workspace`), passing only scoped MCP environment variables.
