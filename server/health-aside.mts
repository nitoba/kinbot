// The files of Kinbot's that were damaged and had to start again (set-aside.mts), one row each on the Health page: what was in it, and
// what the owner has to do again. The row goes when the kept copy does.
import path from "node:path";
import type { HealthCheck } from "../shared/health.mts";
import { formatDate, type MessageKey } from "../shared/i18n/index.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { ACTION_LOG_DB } from "./action-log.mts";
import { ownerLocale, tr } from "./owner-language.mts";
import { lastSetAside } from "./set-aside.mts";

export const ASIDE_CHECK = "set-aside:";
/** What each file was, and what is left to do. */
const FILES: Record<string, [what: MessageKey, todo: MessageKey]> = {
  "access.json": ["health.aside.access", "health.aside.accessDo"],
  "push.json": ["health.aside.push", "health.aside.pushDo"],
  "oauth-signins.json": ["health.aside.oauth", "health.aside.oauthDo"],
  "private-chat-memory.json": ["health.aside.memory", "health.aside.memoryDo"],
  "telemetry.json": ["health.aside.stats", "health.aside.statsDo"],
  "routine-triggers.json": ["health.aside.triggers", "health.aside.triggersDo"],
  "left-threads.json": ["health.aside.left", "health.aside.leftDo"],
  "person-marks.json": ["health.aside.marks", "health.aside.marksDo"],
  [ACTION_LOG_DB]: ["health.aside.log", "health.aside.logDo"],
};
/** While these copies are there Kinbot is stricter (left-threads.mts): the owner isn't told to delete them. */
const KEEP = new Set(["left-threads.json"]);

export type SetAsideFile = { file: string; at: number };
export const setAsideFiles = (dirs: readonly string[]): SetAsideFile[] =>
  dirs.flatMap((dir) =>
    Object.keys(FILES).flatMap((name) => {
      const file = path.join(dir, name);
      const at = lastSetAside(file);
      return at === null ? [] : [{ file, at }];
    }),
  );

export const setAsideChecks = (files: readonly SetAsideFile[]): HealthCheck[] =>
  files.map(({ file, at }) => {
    const name = path.basename(file);
    const [what, todo] = FILES[name]!;
    const copy = `${file}.broken-${at}`;
    return {
      id: `${ASIDE_CHECK}${name}`,
      group: "data",
      title: tr("health.aside.title"),
      state: "warn",
      message: tr("health.aside.message", {
        what: tr(what),
        date: formatDate(ownerLocale(), at),
        product: PRODUCT_NAME,
      }),
      detail: copy,
      action: { id: "guide", label: tr("health.aside.show") },
      guide: [
        tr(todo),
        KEEP.has(name) ? tr("health.aside.keep", { product: PRODUCT_NAME }) : tr("health.keys.done", { file: copy }),
      ],
      needsYou: !KEEP.has(name), // there is nothing to do about it
    };
  });
