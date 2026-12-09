#!/usr/bin/env bun
// fork: lint (oxlint) and format (bun fmt) only Kinbot's own code. Kinbot's files keep their
// style, so weekly syncs don't conflict on reformatted lines. Add new fork code under these paths.
//   bun tools/fork-quality.mts lint | fmt | fmt:check
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
export const FORK_PATHS = [
  "shared/access-level.mts",
  "shared/bot-chat.mts",
  "shared/brand.mts",
  "shared/spend.mts",
  "shared/spend-cap.mts",
  "shared/fork-*.mts",
  "shared/waiting-words.mts",
  "shared/i18n/*.mts",
  "shared/i18n/en/*.mts",
  "shared/i18n/pt-BR/*.mts",
  "server/owner-language.mts",
  "server/owner-language.test.mts",
  "web/src/lib/i18n.ts",
  "web/src/components/LocaleBoundary.tsx",
  "web/src/components/LanguagePicker.tsx",
  "web/tests/i18n.test.mts",
  "web/tests/i18n-scan.mts",
  "web/tests/i18n-migrated.mts",
  "tools/fork-quality.mts",
  "tools/fork-quality.test.mts",
  "web/plugins/fork-*.ts",
  "web/src/components/fork",
  "web/src/lib/fork",
  "web/src/fork.css",
  "web/src/fork-motion.css",
  "web/src/fork-conversation.css",
  "web/src/fork-tools.css",
  "web/src/fork-what-i-did.css",
  "web/src/fork-sidebar.css",
  "web/src/fork-logo.css",
  "web/src/fork-inset.css",
  "web/src/fork-onboarding.css",
  "web/src/fork-lists.css",
  "web/src/fork-screens.css",
  "web/src/fork-settings.css",
  "web/src/fork-browser.css",
  "web/src/fork-spend.css",
  "web/src/fork-memory.css",
  "web/src/fork-context.css",
  "web/src/fork-access.css",
  "web/src/fork-signin.css",
  "web/src/fork-router.css",
  "web/src/fork-controls.css",
  "web/src/fork-skills.css",
  "web/src/fork-voice.css",
  "web/src/fork-themes.css",
  "web/src/fork-theme.css",
  "web/tests/fork-*.test.mts",
  "web/tests/fork-harness.mts",
  "server/fork-*.mts",
  // New files take plain names (no `fork-` prefix): listed here until the cleanup that generalises this.
  "server/rotate-keys.mts",
  "server/rotate-keys-routes.mts",
  "server/retired-tokens.mts",
  "server/unsandboxed-sessions.mts",
  "server/mask-key.mts",
  "server/reveal-once.mts",
  "server/rotate-keys.test.mts",
  "server/rotate-keys-routes.test.mts",
  "server/unsandboxed-sessions.test.mts",
  "server/mask-key.test.mts",
  "scripts/fork-*.mts",
];

// Globs are expanded here, and missing paths are skipped, so an empty folder never fails a run.
const expand = (entry: string) =>
  entry.includes("*") ? [...new Bun.Glob(entry).scanSync(root)] : existsSync(path.join(root, entry)) ? [entry] : [];

export function targets() {
  return FORK_PATHS.flatMap(expand);
}

function run(command: string, args: string[]) {
  const { status } = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  return status ?? 1;
}

const mode = process.argv[2];
if (import.meta.main) {
  const files = targets();
  const bun = process.execPath;
  // The package's own entry file, run by Bun: the same on every platform (the .bin shims differ on Windows).
  const oxlint = path.join(root, "tools", "node_modules", "oxlint", "bin", "oxlint");
  if (mode === "lint") process.exit(run(bun, [oxlint, "--deny-warnings", "-c", ".oxlintrc.json", ...files]));
  else if (mode === "fmt") process.exit(run(bun, ["fmt", "--no-script", ...files]));
  else if (mode === "fmt:check") process.exit(run(bun, ["fmt", "--no-script", "--check", ...files]));
  else {
    console.error("Usage: bun tools/fork-quality.mts lint | fmt | fmt:check");
    process.exit(2);
  }
}
