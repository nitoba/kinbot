// fork: what `KINBOT_HOME/.env` may set while bots are isolated (with the switch off, every key, as upstream). The CLI copies it into its own environment, and `serve` runs the gateway
// with it, so a key there that a runtime or the dynamic loader reads (`NODE_OPTIONS`, `LD_PRELOAD`, `PATH`, `BUN_*`) or
// that names a program to run (`CLOUDFLARED_PATH`, `T3_CLI`) or a release to install would start code of whoever
// wrote the file. Only Kinbot's own settings are taken; the rest stays in the real environment (the service unit, the
// shell). docs/design/ISOLATION.md, "O `.env`".

/** Kinbot's settings, as `.env` may give them. */
export const ENV_FILE_KEYS = new Set([
  "T3_URL",
  "T3_TOKEN",
  "T3_TOKEN_FILE",
  "T3_ENVIRONMENTS_FILE",
  "T3_SECRETS_DIR",
  "T3_STATE_DIR",
  "HOST",
  "PORT",
  "APP_URL",
  "PORTLESS_URL",
  "ALLOWED_ORIGINS",
  "PUBLIC_LANDING_ONLY",
  "BOTS_ROOT",
  "VAULT_FILE",
  "VAULT_KEY_FILE",
  "BOT_PASSWORD",
  "BOT_MCP_TOKEN",
  "BOT_MCP_URL",
  "KINBOT_WEBHOOK_TOKEN",
  "KINBOT_ALLOW_GLOBAL_CONFIG",
  "KINBOT_MACHINE_POLL_MS",
  "KINBOT_TELEMETRY",
  "KINBOT_TELEMETRY_URL",
  "DO_NOT_TRACK",
  "CF_ACCESS_TEAM_DOMAIN",
  "CF_ACCESS_AUD",
  "CF_ACCESS_EMAILS",
  "TAILNET_PORT",
  "TAILNET_USERS",
  "VAPID_SUBJECT",
  "KINBOT_RUNTIME",
  "EXECUTOR_BACKEND",
  "EXECUTOR_URL",
  "EXECUTOR_ORG",
  "EXECUTOR_TOKEN",
  "EXECUTOR_PUBLIC_URL",
  "EXECUTOR_MCP_URL",
  "EXECUTOR_SKIPPED_APPS",
  "EXECUTOR_CLOUD_API_URL",
  "EXECUTOR_CLOUD_MCP_URL",
  "EXECUTOR_CLOUD_ORG",
  "EXECUTOR_CLOUD_PUBLIC_URL",
]);

/** A Kinbot setting, by its Threebot name (`THREEBOT_PORT` for `KINBOT_PORT`): old `.env` files carry those. */
const isKinbotSetting = (key: string) =>
  ENV_FILE_KEYS.has(key) ||
  (key.startsWith("THREEBOT_") && ENV_FILE_KEYS.has(`KINBOT_${key.slice("THREEBOT_".length)}`));

/** The entries of a read `.env` the CLI takes, and the names left out: all of them unless bots are isolated. */
export function envFileSettings(
  values: Record<string, string>,
  { isolated }: { isolated: boolean },
): {
  settings: Record<string, string>;
  ignored: string[];
} {
  const settings: Record<string, string> = {};
  const ignored: string[] = [];
  for (const [key, value] of Object.entries(values))
    if (!isolated || isKinbotSetting(key)) settings[key] = value;
    else ignored.push(key);
  return { settings, ignored };
}
