// The routes behind the Health page (issues #69 and #70). The caller has already checked the user is signed in.
//   GET  /api/health/report[?fresh=1]   -> HealthReport: every check, each answered within its own deadline
//   GET  /api/health/checks/:id         -> HealthCheck, asked now (a provider's row, a size); 404 for an id nobody owns
//   POST /api/health/actions/:id        { param? } -> { ok, message, check? }: what a row's button does when the gateway has to do it
// Actions: checkpoint-kinbot, backup-kinbot, trim-kinbot, fix-path, restart-service, clear-left, accept-repo. Nothing touches T3's database (T3 owns it).
// Everything that changes the service or the data (all but restart-service and clear-left, which finishes a deletion asked from anywhere) is refused from another device: it is for the
// person at this computer. A change to the service is checked, restarted after the answer, and put back if any step fails.
import { mkdirSync, promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { formatBytes, isCheckId } from "../shared/health.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { ownerLocale, tr } from "./owner-language.mts";
import { mayRun } from "./binaries.mts";
import { candidateDirs, dropInSettingPath, locate, unitKind, withDirOnPath } from "./health-path.mts";
import { CLI_SPECS } from "./providers-cli.mts";
import { replaceFile } from "./safe-write.mts";
import type { DataWatch } from "./data-watch.mts";
import type { Health } from "./health.mts";

const ROUTE = /^\/api\/health\/(?:(report)|checks\/([^/]+)|actions\/([^/]+))$/;
const noStore = { "cache-control": "no-store" };

export const ACTIONS = [
  "checkpoint-kinbot",
  "backup-kinbot",
  "trim-kinbot",
  "fix-path",
  "restart-service",
  "clear-left",
  "accept-repo",
] as const;
export type ActionName = (typeof ACTIONS)[number];
/** Everything that changes the service or the data is for the person at this computer; a restart may come from the phone. */
const LOCAL_ONLY = new Set<string>(["checkpoint-kinbot", "backup-kinbot", "trim-kinbot", "fix-path"]);

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** Everything an action does to the machine, behind names a test can replace. */
export type ServiceControl = {
  /** `KINBOT_HOME`: where the kept copies of a service file go. */
  home: string;
  /** The person's own home: where their tools are (`candidateDirs`). Not `home`. */
  userHome: string;
  platform: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** The service's own file (the unit or the plist); null when there is no service on this system. */
  file: () => string | null;
  installed: () => boolean;
  /** Tells the service manager the file changed (`systemctl --user daemon-reload`; a Mac checks the plist). Throws when it didn't take. */
  reload: () => Promise<void>;
  /** Throws unless the service manager now gives the service `dir` on its PATH. */
  verify: (dir: string) => Promise<void>;
  /** Schedules the gateway's restart a moment after the answer, through the service manager. Throws when it couldn't. */
  restart: () => Promise<void>;
  /** This process was started by the service manager. */
  managed: () => boolean;
};

export type FolderEdit = { changed: boolean; file: string; target: string; previous: string };

/**
 * Puts the folder at the END of the service's PATH, after checking it is a folder this could be asked for. It writes the file
 * (through a link to the real file, never replacing the link) and keeps the old one; the caller reloads, checks and restarts,
 * and puts `previous` back with `restoreFolderEdit` when any step fails.
 */
export async function addFolderToService(dir: unknown, control: ServiceControl): Promise<FolderEdit> {
  if (control.platform === "win32") throw fail(409, tr("hd.winService"));
  if (typeof dir !== "string" || !path.isAbsolute(dir)) throw fail(400, tr("hd.fullPath"));
  const known = candidateDirs(control.userHome, { platform: control.platform, env: control.env });
  if (!known.includes(dir)) throw fail(400, tr("hd.notKnown"));
  // Only a folder that holds a provider's command can be added: this is a fix for a missing command, never a way to widen PATH.
  const holds = Object.values(CLI_SPECS)
    .map((spec) => locate(spec.bin, [dir], control.platform))
    .find(Boolean);
  if (!holds) throw fail(400, tr("hd.noCommand"));
  if (!mayRun(holds.file)) throw fail(409, tr("hd.botsCanChange", { dir, product: PRODUCT_NAME }));
  const file = control.file();
  const kind = unitKind(control.platform);
  if (!file || !kind || !control.installed()) throw fail(409, tr("hd.notInstalledService", { product: PRODUCT_NAME }));
  // A link (dotfiles managers make them) is followed: the real file is edited, and the link stays where it is.
  const target = await fs.realpath(file).catch(() => {
    throw fail(409, tr("hd.fileMissing"));
  });
  const dropIn = dropInSettingPath(file);
  if (dropIn) throw fail(409, tr("hd.dropIn", { dropIn, dir }));
  const before = await fs.readFile(target, "utf8").catch(() => {
    throw fail(409, tr("hd.fileUnreadable"));
  });
  const after = withDirOnPath(before, dir, kind);
  if (after === null) throw fail(409, tr("hd.fileForeign", { product: PRODUCT_NAME }));
  if (after === before) return { changed: false, file, target, previous: before };
  // The old file is kept where a bot can't write, so a bad edit can be put back by hand.
  const keep = path.join(control.home, "runtime", "backups", "service");
  mkdirSync(keep, { recursive: true });
  await replaceFile(
    path.join(keep, `${path.basename(target)}.${new Date().toISOString().replace(/[:.]/g, "-")}`),
    before,
  );
  await replaceFile(target, after);
  return { changed: true, file, target, previous: before };
}

/** The file as it was before `addFolderToService`, and the service manager told. Never throws: it is the way out of a failure. */
export async function restoreFolderEdit(edit: FolderEdit, control: Pick<ServiceControl, "reload">): Promise<void> {
  await replaceFile(edit.target, edit.previous).catch(() => {});
  await control.reload().catch(() => {});
}

export function createHealthRoutes({
  health,
  data,
  service,
  clearLeft = async () => "changed",
  acceptRepo = async () => false,
  send,
  readBody,
  requireJson,
  checkOrigin,
  isRemote,
}: {
  /** Stops and deletes what the button named (left-cleanup.mts). */
  clearLeft?: (shown: unknown) => Promise<"deleted" | "kept" | "failed" | "changed">;
  /** (#279) Accepts what a row about a repository showed; false when it changed since (repo-notices.mts). */
  acceptRepo?: (shown: unknown) => Promise<boolean>;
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
    if (name === "checkpoint-kinbot") {
      const entry = await data.checkpoint("person");
      if (!entry.ok) throw fail(409, entry.error ?? tr("hd.checkpointFailed"));
      return {
        message: tr("hd.logWent", {
          before: formatBytes(entry.before, ownerLocale()),
          after: formatBytes(entry.after, ownerLocale()),
        }),
      };
    }
    if (name === "backup-kinbot") {
      const backup = await data.backupKinbot();
      return { message: tr("hd.copied", { product: PRODUCT_NAME, size: formatBytes(backup.bytes, ownerLocale()) }) };
    }
    if (name === "trim-kinbot") {
      const result = await data.trimKinbot();
      return {
        message: tr("hd.removed", {
          count: result.removed.audit,
          product: PRODUCT_NAME,
          before: formatBytes(result.before, ownerLocale()),
          after: formatBytes(result.after, ownerLocale()),
        }),
      };
    }
    if (name === "clear-left") {
      const outcome = await clearLeft(param);
      if (outcome === "failed") throw fail(409, tr("hd.leftStill"));
      if (outcome === "changed") throw fail(409, tr("hd.leftChanged"));
      return { message: tr(outcome === "kept" ? "hd.leftKept" : "hd.leftCleared") };
    }
    if (name === "accept-repo") {
      if (!(await acceptRepo(param))) throw fail(409, tr("repos.changed"));
      return { message: tr("repos.accepted") };
    }
    if (name === "fix-path") {
      const edit = await addFolderToService(param, service);
      if (!edit.changed) return { message: tr("hd.alreadyInPath") };
      try {
        await service.reload();
        await service.verify(param as string);
        await service.restart();
      } catch (error) {
        await restoreFolderEdit(edit, service);
        throw fail(409, tr("hd.addFailed", { reason: (error as Error).message }));
      }
      // The restart happens a moment after this answer, and nothing says "added" until the new gateway sees the command.
      return { message: tr("hd.restartingSee", { product: PRODUCT_NAME }), restarting: true };
    }
    if (!service.installed() || !service.managed()) throw fail(409, tr("hd.notService", { product: PRODUCT_NAME }));
    try {
      await service.restart();
    } catch (error) {
      throw fail(409, tr("hd.scheduleFailed", { reason: (error as Error).message }));
    }
    return { message: tr("hd.restarting", { product: PRODUCT_NAME }), restarting: true };
  }

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ROUTE.exec(url.pathname);
      if (!match) return false;
      const [, report, checkId, actionId] = match;
      try {
        const allow = actionId ? "POST" : "GET";
        if (req.method !== allow) {
          send(res, 405, { error: tr("hd.useMethod", { method: allow }) }, { allow });
          return true;
        }
        if (report) {
          send(res, 200, await health.report({ fresh: url.searchParams.get("fresh") === "1" }), noStore);
          return true;
        }
        if (checkId) {
          const id = decodeURIComponent(checkId);
          const row = isCheckId(id) ? await health.check(id) : null;
          if (!row) send(res, 404, { error: tr("hd.noCheck") });
          else send(res, 200, row, noStore);
          return true;
        }
        const name = decodeURIComponent(actionId);
        if (!(ACTIONS as readonly string[]).includes(name)) {
          send(res, 404, { error: tr("hd.noAction") });
          return true;
        }
        if (!checkOrigin(req)) {
          send(res, 403, { error: "cross-origin request refused" });
          return true;
        }
        if (LOCAL_ONLY.has(name) && isRemote(req)) {
          send(res, 403, { error: tr("hd.onThatComputer") });
          return true;
        }
        requireJson(req);
        const body = (await readBody(req, 4096)) ?? {};
        const result = await act(name as ActionName, body.param);
        health.forget();
        send(res, 200, { ok: true, ...result }, noStore);
      } catch (error) {
        const status = (error as { status?: number }).status ?? 500;
        send(res, status, { error: status === 500 ? tr("hd.didntWork") : (error as Error).message });
      }
      return true;
    },
  };
}
