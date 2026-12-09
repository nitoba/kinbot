// `kinbot import-threebot`: the one-time command for an OLD KINBOT whose data still lives in `~/.threebot` (a Kinbot built before
// the rename: 0.2.0 and its 0.2.0-dev builds). It brings that install into `~/.kinbot`, onto the new Kinbot, on Bun, with the owner's
// units and T3 Code's projects pointing at the new place. Kinbot never does this on its own: nothing else in Kinbot reads `~/.threebot`.
//
// It refuses to touch a real upstream Threebot (no `--force`), and anything it can't tell. The order is: look (read only), say what it
// will do and ask, stop the old service, back everything up, then move. Each step (fork-import-steps.mts) is recorded in a marker
// file in the backup folder (`import-state.json`, 0700, outside the data folder bots can write), so a run that was cut finishes on the next run, a finished one says it is done,
// and a step that fails (the health check at the end included) puts everything back from the backups: the undo of each step, last first.
//
// Linux with systemd only: that is where the old Kinbot ran as a service for the people this is for.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CLI_NAME, PRODUCT_NAME } from "../shared/brand.mts";
import { appKeysDir } from "./fork-app-keys.mts";
import { parseEnv } from "./fork-env.mts";
import {
  isEmptyDir,
  isMountPoint,
  lstatOrNull,
  realOrSelf,
  replacePathInText,
  scanForOldPath,
} from "./fork-import-home.mts";
import {
  dependentsFromBackup,
  findDependents,
  linkedElsewhere,
  NEW_UNIT,
  OLD_UNIT,
  readOldUnit,
  userUnitDirs,
} from "./fork-import-service.mts";
import { countT3, manualSteps, type T3Port } from "./fork-import-t3.mts";
import { bunIsNewEnough } from "./fork-runtime.mts";
import { ownerEnvironment } from "./fork-unit-env.mts";
import {
  readJson,
  readFileSyncOr,
  linkedWarning,
  rollbackFailedHelp,
  toolsWarning,
  OLD_DB,
  NEW_DB,
  type ImportDeps,
  Interrupted,
  NeedsPerson,
  Refused,
  type Marker,
  backupProblem,
  findMarker,
  markerProblem,
  MARKER,
  writeMarker,
  backupDirFor,
  isActive,
  message,
  countBots,
  type ImportResult,
  type Plan,
} from "./fork-import-model.mts";
import { detectOldInstall } from "./fork-import-detect.mts";
export { detectOldInstall, type Detection } from "./fork-import-detect.mts";
export {
  type ImportDeps,
  type ImportResult,
  Interrupted,
  MARKER,
  NeedsPerson,
  type Ready,
  Refused,
  renameSettings,
} from "./fork-import-model.mts";
import { makeSteps, type Step } from "./fork-import-steps.mts";

const fail = (text: string): never => {
  throw new Refused(text);
};

export async function importThreebot(d: ImportDeps): Promise<ImportResult> {
  const { say } = d;
  const now = d.now ?? (() => new Date());
  const oldHome = path.join(d.osHome, ".threebot");
  const newHome = path.join(d.osHome, ".kinbot");
  const run = async (): Promise<ImportResult> => {
    if (d.platform !== "linux")
      fail(`${CLI_NAME} import-threebot works on Linux with systemd only. Nothing was changed.`);

    // ----- resume, or say it is done -----
    const unitDirs = userUnitDirs(d.osHome, d.env);
    const unitDir = unitDirs.config;
    const homes = [...new Set([d.osHome, realOrSelf(d.osHome)])];
    const earlier = findMarker(d.osHome);
    const untrusted = earlier ? markerProblem(earlier, { osHome: d.osHome, unitDirs }) : null;
    if (untrusted)
      fail(
        `The import's record (${path.join(earlier!.backupDir, MARKER)}) can't be believed (${untrusted}), so nothing was changed. Delete that file if you wrote it, and look at what changed it if you didn't.`,
      );
    if (earlier?.status === "done") {
      say(`Already done: ${oldHome} was imported into ${newHome} (${earlier.finishedAt ?? ""}). Nothing to do.`);
      say(`The backups are in ${earlier.backupDir}.`);
      for (const line of manualSteps(earlier.manual, oldHome, newHome)) say(line);
      for (const line of toolsWarning(earlier.tools, newHome)) say(line);
      for (const line of linkedWarning(earlier.linked)) say(line);
      return { code: 0, manual: earlier.manual };
    }
    if ((earlier?.status === "rollback-failed" || earlier?.status === "rolling-back") && !d.rollbackOnly)
      fail(rollbackFailedHelp(earlier));
    const resuming =
      earlier !== null &&
      (earlier.status === "running" || earlier.status === "rolling-back" || earlier.status === "rollback-failed");
    if (d.rollbackOnly && !resuming) {
      say(
        earlier?.status === "rolled-back"
          ? "Already rolled back: nothing to put back."
          : "No import is in progress: nothing to put back.",
      );
      return { code: 0, manual: [] };
    }
    if (resuming) {
      // The run is not the one that began: what it relies on has to be what the marker says.
      const homeDone = earlier!.steps.includes("home");
      if (!d.rollbackOnly && !homeDone && lstatOrNull(oldHome)) {
        const found = detectOldInstall({ home: oldHome, osHome: d.osHome, binDir: d.binDir });
        if (found.kind !== "kinbot")
          fail(`${oldHome} isn't an old ${PRODUCT_NAME} any more, so the import isn't going on. Nothing was changed.`);
      }
      if (!d.rollbackOnly && homeDone && lstatOrNull(oldHome))
        fail(
          `${oldHome} is there again, though the import had already moved it to ${newHome}. Look at it first. Nothing was changed.`,
        );
      const missing = backupProblem(earlier!, unitDirs);
      if (missing)
        fail(
          `The backup in ${earlier!.backupDir} isn't whole (${missing}), so the import can't go on or go back safely. Nothing was changed.`,
        );
    }

    const bun = d.bun();
    if (!bun) fail("Bun wasn't found. Install it from https://bun.sh, then run this again. Nothing was changed.");
    if (!bunIsNewEnough(bun!.version))
      fail(`Bun ${bun!.version} is older than ${CLI_NAME} needs. Run \`bun upgrade\`. Nothing was changed.`);

    const home = resuming && lstatOrNull(newHome) && !lstatOrNull(oldHome) ? newHome : oldHome;

    // ----- look (read only) -----
    if (!resuming) {
      const found = detectOldInstall({ home: oldHome, osHome: d.osHome, binDir: d.binDir });
      if (found.kind === "none") fail(`There is no ${oldHome}: nothing to import. Nothing was changed.`);
      if (found.kind === "threebot")
        fail(
          `This is Threebot, not Kinbot: ${found.reason}\n${PRODUCT_NAME} doesn't import Threebot's data, and it leaves it alone. Nothing was changed.`,
        );
      if (found.kind === "unsure")
        fail(`Can't tell that ${oldHome} is an old ${PRODUCT_NAME}: ${found.reason}\nNothing was changed.`);
      say(`${oldHome} is an old ${PRODUCT_NAME} (${(found as any).version}): ${(found as any).evidence.join("; ")}.`);
      if (lstatOrNull(newHome) && !(lstatOrNull(newHome)?.isDirectory() && isEmptyDir(newHome)))
        fail(
          `${newHome} already has data, and ${PRODUCT_NAME} won't merge it with ${oldHome}.\nIf it is only what the installer made, move it aside (mv ${newHome} ${newHome}.fresh), run this again, and remove it later. Nothing was changed.`,
        );
      if (isMountPoint(oldHome))
        fail(
          `${oldHome} is a mount point, so it can't be renamed to ${newHome} (that would be a copy). Nothing was changed.`,
        );
      if (lstatOrNull(path.join(unitDir, NEW_UNIT)))
        fail(
          `${NEW_UNIT} already exists (${path.join(unitDir, NEW_UNIT)}). Remove it first (\`${CLI_NAME} service uninstall\`). Nothing was changed.`,
        );
      const keysNew = appKeysDir(d.osHome, newHome);
      if (lstatOrNull(keysNew))
        fail(
          `The keys folder for ${newHome} already exists (${keysNew}), and ${PRODUCT_NAME} won't merge it. Nothing was changed.`,
        );
    }

    const env = parseEnv(readFileSyncOr(path.join(home, ".env")));
    const unitText = readOldUnit(unitDir) ?? "";
    const isolated = readJson(path.join(home, "bin", "isolation-state.json"))?.enabled === true;
    const botsRoot = env.BOTS_ROOT || path.join(home, "bots");
    const appDirOld = path.join(botsRoot, ".botapp");
    const oldDbFile = path.join(appDirOld, OLD_DB);
    if (!resuming && lstatOrNull(path.join(appDirOld, NEW_DB)))
      fail(
        `${path.join(appDirOld, NEW_DB)} exists beside ${OLD_DB}: one of them is stale and ${PRODUCT_NAME} can't tell which. Nothing was changed.`,
      );
    if (!resuming) {
      const root = d.release.root;
      if (
        !existsSync(path.join(root, "server", "cli.mjs")) ||
        !existsSync(path.join(root, "web", "dist", "index.html"))
      )
        fail(
          `${CLI_NAME} import-threebot has to run from a release (an unpacked kinbot-<version>.tar.gz, or an installed one): ${root} has no built app. Nothing was changed.`,
        );
    }

    let t3: T3Port;
    try {
      t3 = await d.t3();
    } catch (error) {
      return fail(
        `T3 Code didn't answer (${message(error)}), and it has to: it holds the paths of your bots' projects, which this rewrites. Start T3 Code and run this again. Nothing was changed.`,
      );
    }
    // Files under tools/ that are units this command edits (a link from a unit folder into the old folder) are not "by hand".
    const dependents = findDependents(unitDirs, homes, [oldHome, path.join(realOrSelf(d.osHome), ".threebot")]);
    const edited = new Set(dependents.map((item) => item.target).filter((target): target is string => Boolean(target)));
    const toolsHits = scanForOldPath(path.join(home, "tools")).filter(
      (hit) => !edited.has(realOrSelf(path.join(home, "tools", hit.file))),
    );
    try {
      const plan: Plan = {
        oldHome,
        newHome,
        botsRoot,
        oldDb: oldDbFile,
        bots: countBots(botsRoot),
        t3: await countT3(t3, oldHome, newHome, { claudeRequired: isolated }),
        oldUnit: readOldUnit(unitDir),
        dependents,
        linked: linkedElsewhere(unitDirs, homes).map(({ file, target }) => ({ file, target })),
        tools: toolsHits,
        oldRunning: await isActive(d.exec, OLD_UNIT),
        unitDir,
        unitDirs,
        port: Number(env.PORT || ownerEnvironment(unitText, new Set()).find(([key]) => key === "PORT")?.[1] || 3780),
        bun: bun!,
        isolated,
      };
      return await go(plan, resuming ? earlier! : null, t3);
    } finally {
      t3.close();
    }
  };

  async function go(plan: Plan, earlier: Marker | null, t3: T3Port): Promise<ImportResult> {
    const { botsRoot } = plan;
    const resuming = earlier !== null;
    const marker: Marker =
      earlier ??
      ({
        schema: 1,
        status: "running",
        startedAt: now().toISOString(),
        oldHome,
        newHome,
        backupDir: backupDirFor(d.osHome, now()),
        steps: [],
        undo: {},
        expect: { bots: plan.bots, rooms: 0 },
        dependents: plan.dependents.map(({ unit, file, lines, target, linkTo }) => ({
          unit,
          file,
          lines,
          target,
          linkTo,
        })),
        tools: plan.tools,
        linked: plan.linked,
        manual: [],
        notes: [],
      } satisfies Marker);

    if (resuming) {
      // Worked out again from the copies in the backup (never from the marker's text); before the backup the files are as they were.
      plan.tools = marker.tools ?? [];
      plan.dependents = marker.steps.includes("backup")
        ? dependentsFromBackup(plan.unitDirs, path.join(marker.backupDir, "systemd", "dependents"), marker.dependents, [
            ...new Set([d.osHome, realOrSelf(d.osHome)]),
          ])
        : plan.dependents;
    }
    if (!resuming) {
      say("");
      say(`This will import the old ${PRODUCT_NAME} in ${oldHome} into ${newHome}:`);
      say(
        `  - stop ${OLD_UNIT}${plan.oldUnit === null ? " (there is none)" : plan.oldRunning ? " (it is running now)" : " (it is stopped)"}`,
      );
      say(`  - back up to ${marker.backupDir}: a tar of ${oldHome}, the database, T3 Code's state, your units`);
      say(
        `  - rename ${oldHome} to ${newHome} (one rename, nothing copied), with ${OLD_DB} as ${NEW_DB}, the keys folder and Claude's transcript folders under the new name`,
      );
      say(
        `  - install ${PRODUCT_NAME} ${d.release.version} as the program, on Bun ${plan.bun.version} (${plan.bun.path})`,
      );
      say(
        `  - point T3 Code at the new place: ${plan.t3.projects} project(s), ${plan.t3.threads} worktree thread(s), ${plan.t3.claude} Claude instance(s)`,
      );
      say(
        `  - make ${NEW_UNIT} from ${OLD_UNIT} (your Environment= lines and drop-ins come along), and remove ${OLD_UNIT}`,
      );
      say(
        `  - start ${NEW_UNIT} and check it: health, T3 Code, ${plan.bots} bot(s), the rooms. If a check fails everything is put back.`,
      );
      if (plan.dependents.length) {
        say(`Your units that name ${OLD_UNIT} or the folder ${oldHome} (they are changed, the originals saved):`);
        for (const item of plan.dependents) {
          for (const line of item.lines) say(`  ${item.file}: ${line.trim()}`);
          if (item.linkTo) say(`  ${item.file} is a link into ${oldHome}: it is pointed at the file's new place`);
        }
      }
      for (const line of toolsWarning(plan.tools, oldHome)) say(line);
      for (const line of linkedWarning(plan.linked)) say(line);
      if (!(await d.confirm(`Import ${oldHome} into ${newHome}?`)))
        fail("Stopped: nothing was changed. (With no terminal to answer on, pass --yes.)");
      if (plan.oldRunning && !(await d.confirm(`${OLD_UNIT} is running. Stop it now?`)))
        fail("Stopped: nothing was changed. (With no terminal to answer on, pass --yes.)");
      if (
        plan.dependents.length &&
        !(await d.confirm(
          `Change ${plan.dependents.length} of your units to name ${NEW_UNIT} and ${newHome} (the originals are copied to the backup)?`,
        ))
      )
        fail("Stopped: nothing was changed. (With no terminal to answer on, pass --yes.)");
      writeMarker(marker);
    } else {
      say(`Resuming an import that was cut (${marker.steps.length} step(s) done).`);
    }

    const bun = plan.bun.path;
    const real = realOrSelf(d.osHome);
    const oldReal = path.join(real, ".threebot");
    const newReal = path.join(real, ".kinbot");
    const cli = path.join(newHome, "runtime", "current", "server", "cli.mjs");
    const files = path.join(marker.backupDir, "files");
    const save = () => writeMarker(marker);
    const homeNow = () => (lstatOrNull(newHome) && !lstatOrNull(oldHome) ? newHome : oldHome);

    const toOld = (file: string | null) => (file === null ? null : (replacePathInText(file, newHome, oldHome) ?? file));
    const toNew = (file: string | null) => (file === null ? null : (replacePathInText(file, oldHome, newHome) ?? file));
    const steps = makeSteps({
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
    });

    const done = (name: string) => marker.steps.includes(name);
    const ran: Step[] = [];
    if (d.rollbackOnly) {
      for (const step of steps) if (done(step.name)) ran.push(step);
      return await rollback(new Error("rolled back on request"), marker, ran, steps, save);
    }
    try {
      for (const step of steps) {
        if (done(step.name)) {
          ran.push(step);
          continue;
        }
        await d.before?.(step.name);
        await step.run();
        marker.steps.push(step.name);
        ran.push(step);
        save();
      }
    } catch (error) {
      if (error instanceof Interrupted) throw error;
      if (error instanceof NeedsPerson) {
        say(error.message);
        return { code: 2, manual: marker.manual };
      }
      return await rollback(error, marker, ran, steps, save);
    }
    marker.status = "done";
    marker.finishedAt = now().toISOString();
    save();
    say("");
    say(`Done. ${oldHome} is now ${newHome}, and ${NEW_UNIT} runs ${PRODUCT_NAME} ${d.release.version} on Bun.`);
    say(`${OLD_UNIT} was removed. The backups are in ${marker.backupDir}; delete them when you are happy.`);
    for (const line of marker.notes) say(`Note: ${line}`);
    for (const line of toolsWarning(marker.tools, newHome)) say(line);
    for (const line of linkedWarning(marker.linked)) say(line);
    say(
      `Claude Code keeps per-folder trust settings in ~/.claude.json by path: it may ask once more to trust each bot's folder.`,
    );
    return { code: 0, manual: marker.manual };
  }

  async function rollback(
    error: unknown,
    marker: Marker,
    ran: Step[],
    steps: Step[],
    save: () => void,
  ): Promise<ImportResult> {
    const why = error instanceof Refused ? error.message : message(error);
    say("");
    say(`Something failed: ${why}`);
    say(`Putting everything back from the backups (${marker.backupDir}).`);
    marker.status = "rolling-back";
    save();
    const problems: string[] = [];
    // Every step that started is undone, the one that failed included (it may have done part of its work). What finished is written
    // down, so a rollback that failed goes on from there.
    const failedStep = steps.find((step) => !marker.steps.includes(step.name) && !ran.includes(step));
    const undo = [...(failedStep ? [failedStep] : []), ...ran.toReversed()];
    marker.undone ??= [];
    const attempt = async (key: string, label: string, action: (() => Promise<void>) | undefined) => {
      if (!action || marker.undone!.includes(key)) return true;
      try {
        await action();
        marker.undone!.push(key);
        save();
        return true;
      } catch (e) {
        if (e instanceof Interrupted) throw e; // the process was cut (a test says so here): nothing more is done
        problems.push(`${label}: ${message(e)}`);
        return false;
      }
    };
    for (const step of undo) await attempt(step.name, step.name, step.undo);
    // Then what had to wait for the folder to be back (T3's paths), unless the folder isn't.
    if (!problems.some((problem) => problem.startsWith("home:")))
      for (const step of undo) {
        // The old service starts only once T3 is back on the old paths.
        if (step.name === "stop" && problems.some((problem) => problem.startsWith("t3:"))) {
          problems.push("stop: the old service was not started, because T3 Code still has the new paths");
          continue;
        }
        await attempt(`late:${step.name}`, step.name, step.lateUndo);
      }
    if (problems.length) {
      marker.status = "rollback-failed";
      writeFileSync(path.join(marker.backupDir, "ROLLBACK-FAILED.txt"), `${problems.join("\n")}\n`);
      try {
        save();
      } catch {
        /* the folder may be in either place */
      }
      say(`ERROR: couldn't put everything back. ${problems.join(" | ")}`);
      for (const line of rollbackFailedHelp(marker).split("\n")) say(line);
      return { code: 1, manual: marker.manual };
    }
    marker.status = "rolled-back";
    marker.finishedAt = now().toISOString();
    try {
      save();
    } catch {
      /* best effort */
    }
    say(
      `Everything is back as it was: ${marker.oldHome} and ${OLD_UNIT}${marker.undo.oldWasRunning ? " (running again)" : ""}. The failed run is recorded in ${marker.backupDir}.`,
    );
    return { code: 1, manual: marker.manual };
  }

  try {
    return await run();
  } catch (error) {
    if (error instanceof Refused) {
      say(error.message);
      return { code: 1, manual: [] };
    }
    throw error;
  }
}
