// fork: what the Health page knows about Kinbot's name (https://kinbot.localhost, issue #88): whether it works right now. The answer
// is kept for a few seconds: it asks portless (a child process) and the Health page polls. There is no route of its own: nothing in
// the app needs the address except the Health page and `kinbot doctor`.
import path from "node:path";
import { findBun } from "./fork-migrate.mts";
import {
  addressReport,
  bundledPortless,
  createPortless,
  fallbackUrl,
  type AddressReport,
  type Portless,
} from "./fork-portless.mts";
import { run } from "./release.mts";

export function createAddressSource({
  dataRoot,
  port,
  serverDir,
  env = process.env,
  portless,
  ttlMs = 15_000,
  now = () => Date.now(),
  userHome,
}: {
  /** This gateway's THREEBOT_HOME (the primary's own, or a profile's). */
  dataRoot: string;
  port: number;
  serverDir: string;
  env?: NodeJS.ProcessEnv;
  /** A test's portless; by default the one in this release, run by Bun. */
  portless?: () => Portless | null;
  ttlMs?: number;
  now?: () => number;
  /** Where the record's keys folder is; the person's home by default. Bun's `os.homedir()` never follows a changed HOME. */
  userHome?: string;
}) {
  const make =
    portless ??
    (() => {
      const bun = findBun()?.path;
      return bun
        ? createPortless({ bun, entry: path.join(bundledPortless(serverDir), "dist", "cli.js"), exec: run, env })
        : null;
    });
  let cached: { at: number; report: AddressReport } | null = null;
  let inflight: Promise<AddressReport> | null = null;

  /** The state of the name now (kept for `ttlMs`). Never rejects: a portless that fails to answer is "unknown", not an error page. */
  function report(): Promise<AddressReport> {
    if (cached && now() - cached.at < ttlMs) return Promise.resolve(cached.report);
    inflight ??= addressReport({ kinbotHome: dataRoot, port, portless: make(), env, userHome })
      .catch((): AddressReport => ({
        configured: true,
        url: null,
        fallback: fallbackUrl(port),
        proxy: "unknown",
        route: "unknown",
        trusted: null,
        ready: false,
        routes: [],
      }))
      .then((next) => {
        cached = { at: now(), report: next };
        return next;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  return { report, portless: make };
}
