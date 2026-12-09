// Whether a folder is an old Kinbot, a real Threebot, or something nobody can tell (`kinbot import-threebot` only ever touches the first).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { appKeysDir } from "./fork-app-keys.mts";
import { lstatOrNull } from "./fork-import-home.mts";
import { LAUNCHER_HEADER, readJson } from "./fork-import-model.mts";

export type Detection =
  | { kind: "none" }
  | { kind: "kinbot"; version: string; evidence: string[] }
  | { kind: "threebot"; version: string | null; reason: string }
  | { kind: "unsure"; reason: string };

/** The versions an old Kinbot reported: 0.2.0 and its previews. Threebot's own versions are 0.1.x (and could be 0.2.0 one day), so a version alone never decides. */
const OLD_KINBOT_VERSION = /^0\.2\.0(-[0-9A-Za-z.-]+)?$/;

/**
 * Whether `home` holds an old Kinbot, Threebot, or something it can't tell. The proof of a Kinbot is something only Kinbot ever made: its
 * `fork-*` files in the installed release, the folder of keys `~/.config/kinbot/keys/<hash>`, the access levels file, the `kinbot`
 * launcher the Kinbot installer wrote (which only supports the rest). A folder with none of those is Threebot's, or unknown, and is left alone.
 */
export function detectOldInstall({
  home,
  osHome,
  binDir,
}: {
  home: string;
  osHome: string;
  binDir: string;
}): Detection {
  const stats = lstatOrNull(home);
  if (!stats) return { kind: "none" };
  if (!stats.isDirectory())
    return { kind: "unsure", reason: `${home} isn't a real folder (it is a link, or a file), so it isn't touched.` };
  const current = path.join(home, "runtime", "current");
  const pkg = readJson(path.join(current, "package.json"));
  const version = typeof pkg?.version === "string" ? pkg.version : null;
  const evidence: string[] = [];
  try {
    if (readdirSync(path.join(current, "server")).some((name) => /^fork-.+\.mts$/.test(name)))
      evidence.push("the installed release has Kinbot's fork-* files");
  } catch {
    /* no installed release */
  }
  const keys = appKeysDir(osHome, home);
  if (lstatOrNull(keys)?.isDirectory()) evidence.push(`the keys folder ${keys} exists`);
  if (
    lstatOrNull(path.join(keys, "access-levels.json")) ||
    lstatOrNull(path.join(home, "bots", ".botapp", "access-levels.json"))
  )
    evidence.push("access-levels.json exists");
  // The launcher says only that Kinbot's installer ran on this machine (the new one writes the same line, beside a real Threebot
  // too), so it supports the others and never counts alone.
  const proven = evidence.length;
  try {
    if (readFileSync(path.join(binDir, "kinbot"), "utf8").includes(LAUNCHER_HEADER))
      evidence.push("the kinbot launcher was written by the Kinbot installer");
  } catch {
    /* no launcher */
  }
  if (!proven) {
    if (version)
      return {
        kind: "threebot",
        version,
        reason: `${home} (version ${version}) has none of the files only Kinbot makes, so it is Threebot's, not Kinbot's.`,
      };
    return {
      kind: "unsure",
      reason: `${home} has no installed release and none of the files only Kinbot makes, so it can't be told what it is.`,
    };
  }
  if (!version || !OLD_KINBOT_VERSION.test(version))
    return {
      kind: "unsure",
      reason: `${home} has Kinbot files (${evidence.join("; ")}), but its installed version is ${version ?? "unknown"}, not 0.2.0 or a 0.2.0 preview, so it isn't treated as an old Kinbot.`,
    };
  return { kind: "kinbot", version, evidence };
}

// ---------- the run ----------
