// The steps of `kinbot import-threebot`, in order, each with its undo (fork-import-threebot.mts runs them, and runs the undos last first
// when one fails). A step looks at the disk and does only what is missing, so one that was cut is simply run again.
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { CLI_NAME, PRODUCT_NAME } from "../shared/brand.mts";
import {
  copyFile,
  lstatOrNull,
  moveClaudeTranscripts,
  moveKeys,
  movedPath,
  renameDatabase,
  renameFolder,
  rewriteInternalLinks,
  rewriteStoredPaths,
  STORED_PATH_FILES,
  isEmptyDir,
} from "./fork-import-home.mts";
import {
  copyDropIns,
  dropInDir,
  newUnitText,
  NEW_UNIT,
  OLD_UNIT,
  readOldUnit,
  removeOldUnit,
  restoreOldUnit,
  saveDependents,
  saveOldUnit,
  timersFor,
  writeDependents,
} from "./fork-import-service.mts";
import {
  copyDatabase,
  freeBytes,
  manualSteps,
  repointT3,
  t3StateFiles,
  undoRepointT3,
  type T3Port,
} from "./fork-import-t3.mts";
import { replaceFileSync } from "./fork-safe-write.mts";
import {
  readFileSyncOr,
  OLD_DB,
  NEW_DB,
  LAUNCHER_HEADER,
  type Ready,
  type ImportDeps,
  NeedsPerson,
  Refused,
  type Marker,
  systemctl,
  isActive,
  isEnabled,
  dirSize,
  countRooms,
  renameSettings,
  repairWorktrees,
  type Plan,
} from "./fork-import-model.mts";
export type Step = {
  name: string;
  run: () => Promise<void>;
  undo?: () => Promise<void>;
  /** What can only be undone once every `undo` has run (T3 takes a project's old folder back only where that folder is again). */
  lateUndo?: () => Promise<void>;
};

export type StepContext = {
  d: ImportDeps;
  plan: Plan;
  marker: Marker;
  say: (line: string) => void;
  save: () => void;
  files: string;
  bun: string;
  oldHome: string;
  newHome: string;
  oldReal: string;
  newReal: string;
  cli: string;
  homeNow: () => string;
  botsRoot: string;
  t3: T3Port;
  now: () => Date;
  toOld: (file: string | null) => string | null;
  toNew: (file: string | null) => string | null;
};

const verifyProblems = (ready: Ready | null, expect: { bots: number; rooms: number }, dbFile: string): string[] => {
  if (!ready) return [`nothing answers on its port yet`];
  const problems: string[] = [];
  if (ready.product !== "kinbot") problems.push("what answers on the port isn't this app");
  if (!ready.ok) problems.push(...(ready.problems?.length ? ready.problems : ["its health check says it isn't well"]));
  if (!ready.t3?.connected) problems.push("T3 Code isn't reachable from it");
  if ((ready.bots?.total ?? 0) !== expect.bots)
    problems.push(`it lists ${ready.bots?.total ?? 0} bot(s), ${expect.bots} were expected`);
  if (expect.bots > 0 && ready.bots?.listed == null) problems.push("it can't list the first bot's threads");
  const rooms = countRooms(dbFile);
  if (rooms < expect.rooms) problems.push(`its database has ${rooms} room(s), at least ${expect.rooms} were expected`);
  return problems;
};

/** Each step, with what undoes it: the order they run in, and the reverse for a failed run. */
export function makeSteps(c: StepContext): Step[] {
  const {
    d,
    plan,
    marker,
    say,
    save,
    files,
    bun,
    oldHome,
    newHome,
    oldReal,
    newReal,
    cli,
    homeNow,
    botsRoot,
    t3,
    now,
    toOld,
    toNew,
  } = c;
  // Where a path of the old folder (as written, or as the system names it) is once the folder has been renamed.
  const relocate = (file: string) => movedPath(movedPath(file, oldReal, newReal), oldHome, newHome);
  return [
    {
      name: "stop",
      run: async () => {
        marker.undo.oldWasRunning = (marker.undo.oldWasRunning ?? false) || plan.oldRunning;
        marker.undo.oldWasEnabled = marker.undo.oldWasEnabled ?? (await isEnabled(d.exec, OLD_UNIT));
        marker.undo.dependentsRunning = marker.undo.dependentsRunning ?? [];
        for (const item of plan.dependents) {
          if (
            item.unit.endsWith(".service") &&
            (await isActive(d.exec, item.unit)) &&
            !marker.undo.dependentsRunning.includes(item.unit)
          )
            marker.undo.dependentsRunning.push(item.unit);
        }
        // The timers that start those units (a oneshot that makes a folder under the old name would bring it back after the rename).
        marker.undo.timersRunning = marker.undo.timersRunning ?? [];
        const timers = timersFor(
          plan.unitDirs,
          [OLD_UNIT, ...plan.dependents.map((item) => item.unit).filter((unit) => unit.endsWith(".service"))],
          plan.dependents.map((item) => item.unit),
        );
        for (const timer of timers)
          if ((await isActive(d.exec, timer)) && !marker.undo.timersRunning.includes(timer))
            marker.undo.timersRunning.push(timer);
        // Written down before anything is stopped: a run cut right after the stop still knows what to start again.
        save();
        for (const timer of marker.undo.timersRunning) {
          say(`Stopping ${timer}.`);
          await systemctl(d.exec, ["stop", timer]).catch(() => {});
        }
        // The units that follow or use the old one (After= alone doesn't stop them) are stopped too, for the tar and the rename:
        // they may be writing in the folder.
        for (const unit of marker.undo.dependentsRunning) {
          say(`Stopping ${unit}.`);
          await systemctl(d.exec, ["stop", unit]).catch(() => {});
        }
        if (await isActive(d.exec, OLD_UNIT)) {
          say(`Stopping ${OLD_UNIT}.`);
          await systemctl(d.exec, ["stop", OLD_UNIT]);
        }
        // Whatever still answers on the port is not stopped by this: it would keep writing to the old database.
        const still = await d.ready(plan.port);
        if (still)
          throw new Refused(
            `Something still answers on port ${plan.port} (an old ${PRODUCT_NAME} started by hand?). Stop it and run this again.`,
          );
      },
      // Starting the old service again waits until every other undo has run, T3's included: a gateway that starts while T3 still names
      // the new paths would make a project for every bot.
      lateUndo: async () => {
        if (marker.undo.oldWasEnabled && lstatOrNull(path.join(plan.unitDir, OLD_UNIT)))
          await systemctl(d.exec, ["enable", OLD_UNIT]).catch(() => {});
        if (
          marker.undo.oldWasRunning &&
          lstatOrNull(path.join(plan.unitDir, OLD_UNIT)) &&
          !(await isActive(d.exec, OLD_UNIT))
        ) {
          await systemctl(d.exec, ["daemon-reload"]).catch(() => {});
          await systemctl(d.exec, ["start", OLD_UNIT]);
        }
        for (const unit of marker.undo.dependentsRunning ?? [])
          await systemctl(d.exec, ["start", unit]).catch(() => {});
        for (const timer of marker.undo.timersRunning ?? []) await systemctl(d.exec, ["start", timer]).catch(() => {});
      },
    },
    {
      name: "backup",
      run: async () => {
        const dir = marker.backupDir;
        const home = homeNow();
        const need =
          (await dirSize(home, d.exec)) +
          t3StateFiles(d.t3Dir).reduce((sum, file) => sum + (lstatOrNull(file)?.size ?? 0), 0);
        const free = freeBytes(path.dirname(dir));
        if (free !== null && free < need * 1.1 + 50_000_000)
          throw new Refused(
            `Not enough free space for the backups in ${path.dirname(dir)}: about ${Math.ceil((need * 1.1) / 1e6)} MB are needed and ${Math.floor(free / 1e6)} MB are free. Free some space and run this again.`,
          );
        mkdirSync(files, { recursive: true });
        say(`Backing up to ${dir}.`);
        const tar = path.join(dir, "threebot-home.tar");
        if (!lstatOrNull(tar) || !marker.steps.includes("backup:tar")) {
          rmSync(tar, { force: true });
          await new Promise<void>((resolve, reject) => {
            const child = spawn(
              "tar",
              [
                "-cf",
                tar,
                "--exclude=.threebot/runtime/versions",
                "--exclude=node_modules",
                "-C",
                path.dirname(home),
                path.basename(home),
              ],
              { stdio: ["ignore", "ignore", "pipe"] },
            );
            let err = "";
            child.stderr.on("data", (chunk) => (err += chunk));
            child.on("error", reject);
            child.on("close", (code) =>
              code === 0 ? resolve() : reject(new Error(`tar failed (${code}): ${err.trim().slice(-300)}`)),
            );
          });
          // The listing must read back: a tar a full disk cut short would have said so only here.
          const listing = await new Promise<number>((resolve, reject) => {
            const child = spawn("tar", ["-tf", tar], { stdio: ["ignore", "pipe", "ignore"] });
            let lines = 0;
            child.stdout.on("data", (chunk) => (lines += String(chunk).split("\n").length - 1));
            child.on("error", reject);
            child.on("close", (code) =>
              code === 0 ? resolve(lines) : reject(new Error(`the tar doesn't read back (tar -tf exited ${code})`)),
            );
          });
          if (listing < 1) throw new Error("the tar of the data folder is empty");
          marker.steps.push("backup:tar");
          save();
        }
        if (lstatOrNull(oldDbFile(plan, home))) {
          const target = path.join(dir, OLD_DB);
          rmSync(target, { force: true });
          copyDatabase(oldDbFile(plan, home), target);
          marker.expect.rooms = countRooms(target); // the old service is stopped: this is what the new one must show
          save();
        }
        for (const file of t3StateFiles(d.t3Dir)) {
          const target = path.join(dir, "t3", path.basename(file));
          rmSync(target, { force: true });
          copyDatabase(file, target);
        }
        for (const name of STORED_PATH_FILES) {
          const source = path.join(home, name);
          if (lstatOrNull(source)?.isFile()) {
            mkdirSync(path.dirname(path.join(files, "home", name)), { recursive: true });
            copyFile(source, path.join(files, "home", name));
          }
        }
        for (const name of ["kinbot", "threebot"]) {
          const source = path.join(d.binDir, name);
          if (lstatOrNull(source)?.isFile()) {
            mkdirSync(path.join(files, "bin"), { recursive: true });
            copyFile(source, path.join(files, "bin", name));
          }
        }
        saveOldUnit(plan.unitDir, path.join(dir, "systemd"));
        saveDependents(plan.unitDirs, path.join(dir, "systemd", "dependents"), plan.dependents);
        marker.backup = {
          tar: true,
          db: Boolean(lstatOrNull(path.join(dir, OLD_DB))),
          t3: t3StateFiles(d.t3Dir).map((file) => path.basename(file)),
          unit: Boolean(lstatOrNull(path.join(dir, "systemd", OLD_UNIT))),
        };
        save();
        writeFileSync(
          path.join(dir, "README.txt"),
          [
            `${PRODUCT_NAME} import-threebot, ${marker.startedAt}`,
            `threebot-home.tar   ${oldHome} as it was (without runtime/versions and node_modules)`,
            `threebot.db         the old Kinbot database (SQLite's own consistent copy)`,
            `t3/                 T3 Code's state database(s), copied read-only (T3 has no export command)`,
            `files/              .env, profiles.json, the launchers, as they were`,
            `systemd/            ${OLD_UNIT}, its drop-ins, and your units that were changed (systemd/dependents/)`,
            `import-state.json  what the import has done (it reads this when it is run again)`,
            `To undo by hand: stop ${NEW_UNIT}, put ${newHome} back as ${oldHome}, restore systemd/ into ~/.config/systemd/user.`,
            "",
          ].join("\n"),
        );
      },
    },
    {
      name: "home",
      run: async () => {
        const moved = renameFolder(oldHome, newHome);
        if (moved.result === "refused") throw new Refused(moved.reason ?? "The folder can't be renamed.");
        marker.undo.home = true;
        await repairWorktrees(movedPath(botsRoot, oldHome, newHome), say);
      },
      undo: async () => {
        if (lstatOrNull(oldHome)) {
          // Back already (or never moved: an empty ~/.kinbot of the person's own is theirs and stays). Two folders with data is not ours to settle.
          if (lstatOrNull(newHome) && !isEmptyDir(newHome))
            throw new Error(`Both ${oldHome} and ${newHome} hold data, so ${newHome} wasn't moved back.`);
        } else {
          const moved = renameFolder(newHome, oldHome);
          if (moved.result === "refused") throw new Error(moved.reason);
        }
        await repairWorktrees(botsRoot, say);
      },
    },
    {
      name: "db",
      run: async () => {
        const appDir = path.join(movedPath(botsRoot, oldHome, newHome), ".botapp");
        if (renameDatabase(appDir, OLD_DB, NEW_DB) === "both")
          throw new Error(`${NEW_DB} and ${OLD_DB} are both in ${appDir}.`);
        marker.undo.db = true;
      },
      undo: async () => {
        const appDir = path.join(movedPath(botsRoot, oldHome, newHome), ".botapp");
        if (marker.undo.started) {
          // The new gateway ran on it: what it may have changed is set aside, and the database as the backup holds it goes back.
          const aside = path.join(marker.backupDir, "after-failed-import");
          mkdirSync(aside, { recursive: true });
          for (const part of ["", "-wal", "-shm"])
            if (lstatOrNull(path.join(appDir, NEW_DB + part)))
              copyFile(path.join(appDir, NEW_DB + part), path.join(aside, NEW_DB + part));
          for (const part of ["", "-wal", "-shm"]) rmSync(path.join(appDir, NEW_DB + part), { force: true });
          if (lstatOrNull(path.join(marker.backupDir, OLD_DB)))
            copyFile(path.join(marker.backupDir, OLD_DB), path.join(appDir, OLD_DB));
        } else renameDatabase(appDir, NEW_DB, OLD_DB);
      },
    },
    {
      name: "keys",
      run: async () => {
        const result = moveKeys({ osHome: d.osHome, oldReal, newReal });
        marker.undo.keys = result === "moved";
        if (result === "both")
          marker.notes.push(
            `The keys folder for ${newHome} already existed, so the one for ${oldHome} was left where it is.`,
          );
      },
      undo: async () => {
        if (marker.undo.keys) moveKeys({ osHome: d.osHome, oldReal: newReal, newReal: oldReal });
      },
    },
    {
      name: "paths",
      run: async () => {
        rewriteStoredPaths(newHome, STORED_PATH_FILES, oldHome, newHome);
        const envFile = path.join(newHome, ".env");
        const text = readFileSyncOr(envFile);
        if (text && renameSettings(text) !== text)
          replaceFileSync(envFile, renameSettings(text), lstatOrNull(envFile)!.mode & 0o777);
        rewriteInternalLinks(newHome, oldHome, newHome);
        marker.undo.paths = true;
      },
      undo: async () => {
        for (const name of STORED_PATH_FILES) {
          const saved = path.join(files, "home", name);
          if (existsSync(saved)) copyFile(saved, path.join(newHome, name));
        }
        rewriteInternalLinks(newHome, newHome, oldHome);
      },
    },
    {
      name: "claude",
      run: async () => {
        const result = moveClaudeTranscripts({
          claudeDir: d.claudeDir,
          oldReal,
          newReal,
          children: readdirSync(newHome),
          siblings: readdirSync(path.dirname(newHome)),
        });
        if (result.moved.length)
          say(`Renamed ${result.moved.length} Claude transcript folder(s) to the new path's name.`);
        if (result.ambiguous.length)
          marker.notes.push(
            `${result.ambiguous.length} Claude transcript folder(s) could belong to another folder beside ${newHome}, so they were not renamed.`,
          );
        marker.undo.transcripts = result.moved.length > 0;
      },
      undo: async () => {
        if (!marker.undo.transcripts) return;
        moveClaudeTranscripts({
          claudeDir: d.claudeDir,
          oldReal: newReal,
          newReal: oldReal,
          children: readdirSync(newHome),
          siblings: readdirSync(path.dirname(newHome)),
        });
      },
    },
    {
      name: "runtime",
      run: async () => {
        const runtime = path.join(newHome, "runtime");
        const readLinkOrNull = (name: string) => {
          try {
            return path.resolve(runtime, readlinkSync(path.join(runtime, name)));
          } catch {
            return null;
          }
        };
        if (!marker.undo.runtime) {
          marker.undo.runtime = {
            current: toOld(readLinkOrNull("current")),
            previous: toOld(readLinkOrNull("previous")),
            choice: readFileSyncOr(path.join(newHome, "runtime-choice")).trim() || null,
            createdVersion: null,
          };
          save();
        }
        const target = path.join(runtime, "versions", d.release.version);
        if (!existsSync(path.join(target, ".install-complete"))) {
          say(`Installing ${PRODUCT_NAME} ${d.release.version}.`);
          const staging = `${target}.import-${process.pid}`;
          rmSync(staging, { recursive: true, force: true });
          mkdirSync(path.dirname(target), { recursive: true });
          cpSync(d.release.root, staging, {
            recursive: true,
            verbatimSymlinks: true, // node_modules/.bin links stay as they are (Node would make them absolute, pointing back into the release it copies from)
            filter: (src) => !/[\\/](\.git|\.stage)([\\/]|$)/.test(src) && !/[\\/]web[\\/]node_modules/.test(src),
          });
          if (!existsSync(path.join(staging, "server", "node_modules"))) {
            if (!d.installDeps) throw new Error("The release has no server dependencies installed.");
            await d.installDeps(path.join(staging, "server"), bun);
          }
          writeFileSync(path.join(staging, ".install-complete"), `${now().toISOString()}\n`);
          rmSync(target, { recursive: true, force: true });
          renameSync(staging, target);
          marker.undo.runtime.createdVersion = target;
        }
        const swap = (name: string, to: string | null) => {
          const link = path.join(runtime, name);
          const temp = `${link}.${process.pid}.tmp`;
          rmSync(temp, { force: true });
          if (to === null) return void rmSync(link, { force: true });
          symlinkSync(to, temp);
          renameSync(temp, link);
        };
        swap("current", target);
        swap("previous", null); // the old release can't run on this layout: `kinbot rollback` must not go back to it
        writeFileSync(path.join(newHome, "runtime-choice"), "bun\n");
      },
      undo: async () => {
        const before = marker.undo.runtime;
        if (!before) return;
        const runtime = path.join(newHome, "runtime");
        const put = (name: string, to: string | null) => {
          const link = path.join(runtime, name);
          rmSync(link, { force: true });
          if (to) symlinkSync(toNew(to)!, link);
        };
        put("current", before.current);
        put("previous", before.previous);
        if (before.choice) writeFileSync(path.join(newHome, "runtime-choice"), `${before.choice}\n`);
        else rmSync(path.join(newHome, "runtime-choice"), { force: true });
        if (before.createdVersion) rmSync(before.createdVersion, { recursive: true, force: true });
      },
    },
    {
      name: "launchers",
      run: async () => {
        const file = path.join(d.binDir, "kinbot");
        marker.undo.launchers = [];
        if (readFileSyncOr(file).includes(LAUNCHER_HEADER)) {
          replaceFileSync(
            file,
            `#!/bin/sh\n# ${LAUNCHER_HEADER}: runs the installed version.\nKINBOT_HOME="\${KINBOT_HOME:-${newHome}}" exec "${bun}" --no-env-file "${newHome}/runtime/current/server/cli.mjs" "$@"\n`,
            0o755,
          );
          marker.undo.launchers.push("kinbot");
        } else if (lstatOrNull(file))
          marker.notes.push(
            `${file} wasn't written by the ${PRODUCT_NAME} installer, so it was left as it is: point it at ${newHome} yourself.`,
          );
        const alias = path.join(d.binDir, "threebot");
        if (readFileSyncOr(alias).includes(LAUNCHER_HEADER)) {
          rmSync(alias, { force: true });
          marker.undo.launchers.push("threebot");
        }
      },
      undo: async () => {
        for (const name of marker.undo.launchers ?? []) {
          const saved = path.join(files, "bin", name);
          if (existsSync(saved)) copyFile(saved, path.join(d.binDir, name));
        }
      },
    },
    {
      name: "t3",
      run: async () => {
        // T3 takes a project's folder only where it exists: this runs after the rename, never before.
        if (!lstatOrNull(newHome)) throw new Error(`${newHome} isn't there, so T3 Code can't be pointed at it.`);
        const result = await repointT3(t3, oldHome, newHome, { claudeRequired: plan.isolated });
        marker.undo.t3 = [...(marker.undo.t3 ?? []), ...result.changes];
        marker.manual = result.manual;
        save();
        if (result.manual.length) {
          const lines = manualSteps(result.manual, oldHome, newHome);
          throw new NeedsPerson(
            [
              ...lines,
              "",
              `Nothing else was started. When T3 Code has the new paths, run \`${CLI_NAME} import-threebot\` again to finish, or \`${CLI_NAME} import-threebot --rollback\` to put everything back.`,
            ].join("\n"),
          );
        }
      },
      lateUndo: async () => {
        // After every undo, the folder's included: T3 takes a project's old folder back only where that folder is again.
        if (!lstatOrNull(oldHome)) throw new Error(`${oldHome} isn't back yet, so T3 Code can't be pointed at it.`);
        const failed = await undoRepointT3(t3, marker.undo.t3 ?? []);
        if (failed.length)
          throw new Error(
            `T3 Code wouldn't take ${failed.length} path(s) back (${failed.map((change) => `${change.kind} ${change.id}`).join(", ")}). Set them by hand to their old paths in T3 Code.`,
          );
        marker.undo.t3 = [];
      },
    },
    {
      name: "unit",
      run: async () => {
        const unit = path.join(plan.unitDir, NEW_UNIT);
        mkdirSync(plan.unitDir, { recursive: true });
        const oldText = readOldUnit(plan.unitDir) ?? readFileSyncOr(path.join(marker.backupDir, "systemd", OLD_UNIT));
        writeFileSync(unit, newUnitText({ oldText, oldHome, newHome, bun, cli }));
        copyDropIns(plan.unitDir, oldHome, newHome);
        marker.undo.unitWritten = true;
        await systemctl(d.exec, ["disable", OLD_UNIT]).catch(() => {});
        removeOldUnit(plan.unitDir);
        await systemctl(d.exec, ["daemon-reload"]);
        await systemctl(d.exec, ["reset-failed", OLD_UNIT]).catch(() => {});
        await systemctl(d.exec, ["enable", NEW_UNIT]);
      },
      undo: async () => {
        await systemctl(d.exec, ["disable", "--now", NEW_UNIT]).catch(() => {});
        rmSync(path.join(plan.unitDir, NEW_UNIT), { force: true });
        rmSync(dropInDir(plan.unitDir, NEW_UNIT), { recursive: true, force: true });
        restoreOldUnit(plan.unitDir, path.join(marker.backupDir, "systemd"));
        await systemctl(d.exec, ["daemon-reload"]);
      },
    },
    {
      name: "dependents",
      run: async () => {
        writeDependents(plan.dependents, "forward", relocate);
        await systemctl(d.exec, ["daemon-reload"]);
      },
      undo: async () => {
        writeDependents(plan.dependents, "back", relocate);
        await systemctl(d.exec, ["daemon-reload"]).catch(() => {});
      },
    },
    {
      name: "start",
      run: async () => {
        marker.undo.started = true;
        save();
        say(`Starting ${NEW_UNIT}.`);
        await systemctl(d.exec, ["start", NEW_UNIT]);
        // The ones that ran before run again, on their new definition.
        for (const unit of marker.undo.dependentsRunning ?? [])
          await systemctl(d.exec, ["restart", unit]).catch(() => {});
        for (const timer of marker.undo.timersRunning ?? [])
          await systemctl(d.exec, ["restart", timer]).catch(() => {});
      },
      undo: async () => {
        await systemctl(d.exec, ["stop", NEW_UNIT]).catch(() => {});
      },
    },
    {
      name: "verify",
      run: async () => {
        const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
        const end = Date.now() + (d.verifyMs ?? 90_000);
        let last: Ready | null = null;
        let problems: string[] = [];
        while (Date.now() < end) {
          last = await d.ready(plan.port);
          problems = verifyProblems(
            last,
            marker.expect,
            path.join(movedPath(botsRoot, oldHome, newHome), ".botapp", NEW_DB),
          );
          if (!problems.length) break;
          await sleep(1500);
        }
        if (problems.length) {
          const log = readFileSyncOr(path.join(newHome, "logs", "gateway.log"))
            .trim()
            .split("\n")
            .slice(-12)
            .join("\n");
          throw new Error(
            `${PRODUCT_NAME} didn't pass its checks: ${problems.join("; ")}.${log ? `\nThe end of its log:\n${log}` : ""}`,
          );
        }
      },
    },
  ];
}

/** The `.botapp` database file the old install keeps, in `home` (the folder as it is now). */
function oldDbFile(plan: { botsRoot: string; oldHome: string }, home: string) {
  return path.join(movedPath(plan.botsRoot, plan.oldHome, home), ".botapp", OLD_DB);
}
