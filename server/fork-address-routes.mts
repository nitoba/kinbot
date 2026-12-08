// fork: what the app and the Health page know about Kinbot's name (https://kinbot.localhost, issue #88).
//   GET /api/address -> { url: string | null, fallback: string }
// `url` is set only when the name works right now (the proxy runs, the system trusts its certificate and the route goes to this
// gateway), so the app never invites anyone to an address that is down. The answer is kept for a few seconds: it asks portless
// (a child process), and the app asks on every start.
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { findBun } from "./fork-migrate.mts";
import { addressReport, bundledPortless, createPortless, type AddressReport, type Portless } from "./fork-portless.mts";
import { run } from "./release.mts";

export function createAddressRoutes({
  dataRoot,
  port,
  serverDir,
  send,
  env = process.env,
  portless,
  ttlMs = 15_000,
  now = () => Date.now(),
}: {
  /** This gateway's THREEBOT_HOME (the primary's own, or a profile's). */
  dataRoot: string;
  port: number;
  serverDir: string;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  env?: NodeJS.ProcessEnv;
  /** A test's portless; by default the one in this release, run by Bun. */
  portless?: () => Portless | null;
  ttlMs?: number;
  now?: () => number;
}) {
  const make =
    portless ??
    (() => {
      const bun = findBun()?.path;
      return bun
        ? createPortless({ bun, entry: path.join(bundledPortless(serverDir), "dist", "cli.js"), exec: run, env })
        : null;
    });
  /** The same portless, for the profiles' routes (fork-profile-names.mts). */
  let cached: { at: number; report: AddressReport } | null = null;
  let inflight: Promise<AddressReport> | null = null;

  /** The state of the name now (kept for `ttlMs`). Never rejects: a portless that fails to answer is "unknown", not an error page. */
  function report(): Promise<AddressReport> {
    if (cached && now() - cached.at < ttlMs) return Promise.resolve(cached.report);
    inflight ??= addressReport({ kinbotHome: dataRoot, port, portless: make(), env })
      .catch((): AddressReport => ({
        configured: true,
        url: null,
        fallback: `http://127.0.0.1:${port}`,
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

  return {
    report,
    portless: make,
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname !== "/api/address" || req.method !== "GET") return false;
      const state = await report();
      send(
        res,
        200,
        { url: state.ready ? state.url : null, fallback: state.fallback },
        { "cache-control": "no-store" },
      );
      return true;
    },
  };
}
