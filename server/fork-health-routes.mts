// fork: the routes behind the Health page (issues #69 and #70). The caller has already checked the user is signed in.
//   GET  /api/health/report[?fresh=1]   -> HealthReport: every check, each answered within its own deadline
//   GET  /api/health/checks/:id         -> HealthCheck, asked now (a provider's row, a size); 404 for an id nobody owns
//   POST /api/health/actions/:id        { param? } -> { ok, message, check? }: what a row's button does when the gateway has to do it
// Actions: checkpoint-kinbot, checkpoint-t3, backup-kinbot, trim-kinbot, fix-path, restart-service. The ones that change the
// service or delete (fix-path, trim-kinbot) are refused from another device: they are for the person at this computer.
import { mkdirSync, promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { formatBytes, isCheckId } from "../shared/fork-health.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { mayRun } from "./fork-binaries.mts";
import { candidateDirs, locate, unitKind, withDirOnPath } from "./fork-health-path.mts";
import { CLI_SPECS } from "./fork-providers-cli.mts";
import { replaceFile } from "./fork-safe-write.mts";
import type { DataWatch } from "./fork-data-watch.mts";
import type { Health } from "./fork-health.mts";

const ROUTE = /^\/api\/health\/(?:(report)|checks\/([^/]+)|actions\/([^/]+))$/;
const noStore = { "cache-control": "no-store" };

export const ACTIONS = [
  "checkpoint-kinbot",
  "checkpoint-t3",
  "backup-kinbot",
  "trim-kinbot",
  "fix-path",
  "restart-service",
] as const;
export type ActionName = (typeof ACTIONS)[number];
const LOCAL_ONLY = new Set<string>(["fix-path", "trim-kinbot"]);

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** Everything an action does to the machine, behind names a test can replace. */
export type ServiceControl = {
  home: string;
  platform: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** The service's own file (the unit or the plist); null when there is no service on this system. */
  file: () => string | null;
  installed: () => boolean;
  /** Tells the service manager the file changed (`systemctl --user daemon-reload`). */
  reload: () => Promise<void>;
  /** Restarts the gateway through its service manager. */
  restart: () => Promise<void>;
  /** This process was started by the service manager. */
  managed: () => boolean;
};

/** Puts the folder first on the service's PATH, after checking it is a folder this could be asked for. */
export async function addFolderToService(
  dir: unknown,
  control: ServiceControl,
): Promise<{ changed: boolean; file: string }> {
  if (typeof dir !== "string" || !path.isAbsolute(dir)) throw fail(400, "Which folder? It has to be a full path.");
  const known = candidateDirs(control.home, { platform: control.platform, env: control.env });
  if (!known.includes(dir)) throw fail(400, "That folder isn't one Kinbot looks in for programs.");
  // Only a folder that holds a provider's command can be added: this is a fix for a missing command, never a way to widen PATH.
  const holds = Object.values(CLI_SPECS)
    .map((spec) => locate(spec.bin, [dir], control.platform))
    .find(Boolean);
  if (!holds) throw fail(400, "None of the AI providers' commands is in that folder.");
  if (!mayRun(holds.file))
    throw fail(
      409,
      `Bots can change ${dir}, so ${PRODUCT_NAME} won't run programs from it while bots are isolated. Install the command in a system folder instead.`,
    );
  const file = control.file();
  const kind = unitKind(control.platform);
  if (!file || !kind || !control.installed())
    throw fail(
      409,
      `${PRODUCT_NAME} isn't installed as a background service on this computer, so there is no service PATH to fix.`,
    );
  const before = await fs.readFile(file, "utf8").catch(() => {
    throw fail(409, "The service's file couldn't be read.");
  });
  const after = withDirOnPath(before, dir, kind);
  if (after === null)
    throw fail(
      409,
      `The service's file isn't in the form ${PRODUCT_NAME} wrote, so it was left alone. Run \`kinbot service install\` to write it again.`,
    );
  if (after === before) return { changed: false, file };
  // The old file is kept where a bot can't write, so a bad edit can be put back by hand.
  const keep = path.join(control.home, "runtime", "backups", "service");
  mkdirSync(keep, { recursive: true });
  await replaceFile(
    path.join(keep, `${path.basename(file)}.${new Date().toISOString().replace(/[:.]/g, "-")}`),
    before,
  );
  await replaceFile(file, after);
  await control.reload();
  return { changed: true, file };
}

export function createHealthRoutes({
  health,
  data,
  service,
  send,
  readBody,
  requireJson,
  checkOrigin,
  isRemote,
}: {
  health: Health;
  data: DataWatch;
  service: ServiceControl;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** The request came from another device (Tailscale, a tunnel, a proxy). */
  isRemote: (req: IncomingMessage) => boolean;
}) {
  async function act(name: ActionName, param: unknown): Promise<{ message: string; restarting?: boolean }> {
    if (name === "checkpoint-kinbot" || name === "checkpoint-t3") {
      const entry = await data.checkpoint(name === "checkpoint-kinbot" ? "kinbot" : "t3", "person");
      if (!entry.ok) throw fail(409, entry.error ?? "The log couldn't be emptied.");
      return { message: `The log went from ${formatBytes(entry.before)} to ${formatBytes(entry.after)}.` };
    }
    if (name === "backup-kinbot") {
      const backup = await data.backupKinbot();
      return { message: `Copied ${PRODUCT_NAME}'s database (${formatBytes(backup.bytes)}).` };
    }
    if (name === "trim-kinbot") {
      const result = await data.trimKinbot();
      return {
        message: `Removed ${result.removed.audit + result.removed.routines} old entries. ${PRODUCT_NAME}'s data went from ${formatBytes(result.before)} to ${formatBytes(result.after)}. A copy was made first.`,
      };
    }
    if (name === "fix-path") {
      const { changed } = await addFolderToService(param, service);
      if (!changed) return { message: "That folder is already in the service's PATH." };
      setTimeout(() => void service.restart().catch(() => {}), 600);
      return { message: `Added. ${PRODUCT_NAME} restarts for a few seconds to use it.`, restarting: true };
    }
    if (!service.installed() || !service.managed())
      throw fail(
        409,
        `${PRODUCT_NAME} isn't running as a background service, so it can't restart itself. Close it and open it again.`,
      );
    setTimeout(() => void service.restart().catch(() => {}), 600);
    return { message: `${PRODUCT_NAME} is restarting.`, restarting: true };
  }

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ROUTE.exec(url.pathname);
      if (!match) return false;
      const [, report, checkId, actionId] = match;
      try {
        const allow = actionId ? "POST" : "GET";
        if (req.method !== allow) {
          send(res, 405, { error: `Use ${allow}` }, { allow });
          return true;
        }
        if (report) {
          send(res, 200, await health.report({ fresh: url.searchParams.get("fresh") === "1" }), noStore);
          return true;
        }
        if (checkId) {
          const id = decodeURIComponent(checkId);
          const row = isCheckId(id) ? await health.check(id) : null;
          if (!row) send(res, 404, { error: "No such check." });
          else send(res, 200, row, noStore);
          return true;
        }
        const name = decodeURIComponent(actionId);
        if (!(ACTIONS as readonly string[]).includes(name)) {
          send(res, 404, { error: "No such action." });
          return true;
        }
        if (!checkOrigin(req)) {
          send(res, 403, { error: "cross-origin request refused" });
          return true;
        }
        if (LOCAL_ONLY.has(name) && isRemote(req)) {
          send(res, 403, { error: "Do this on the computer Kinbot runs on." });
          return true;
        }
        requireJson(req);
        const body = (await readBody(req, 4096)) ?? {};
        const result = await act(name as ActionName, body.param);
        health.forget();
        send(res, 200, { ok: true, ...result }, noStore);
      } catch (error) {
        const status = (error as { status?: number }).status ?? 500;
        send(res, status, { error: status === 500 ? "That didn't work." : (error as Error).message });
      }
      return true;
    },
  };
}
