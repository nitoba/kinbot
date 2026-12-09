// Imported first by every entry point (cli.mts, gateway.mts, the MCP bridge): the settings that still carry the Threebot
// name are copied to their Kinbot name before anything reads the environment. See fork-legacy.mts.
import { adoptLegacyEnv } from "./fork-legacy.mts";

/** The legacy names this process used; `startHome` says so in the log, once. */
export const adoptedLegacyEnv: string[] = adoptLegacyEnv(process.env);

/** Settings read from `.env` after the first look arrive late: take those in too. */
export function adoptMoreLegacyEnv(): string[] {
  const more = adoptLegacyEnv(process.env);
  adoptedLegacyEnv.push(...more);
  return more;
}
