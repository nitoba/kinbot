// The gateway's themes (issue #118). Your own themes live as files in `<keys folder>/themes/<id>.json`, in T3 Code's theme
// format with Kinbot's block, so a theme is the same file on disk, on the wire and on export. The folder is beside the keys
// (app-keys.mts), which the isolation wrapper hides whole: a bot can neither plant a theme nor read one. Every file is
// still read back through the shared validator (shared/theme.mts), and a file whose bytes did not change is not read twice.
//   GET    /api/themes        -> { themes: [{ id, updatedAt, file }] }        your themes, newest first
//   PUT    /api/themes/:id    <theme file> -> 200 { id, updatedAt, file }     adds or replaces; 400 not a theme, 422 can't be read
//   DELETE /api/themes/:id    -> 200 { removed }                              and a theme that was in use falls back to its preset
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { isPresetId, PRESET_IDS } from "../shared/theme-presets.mts";
import {
  exportText,
  exportTheme,
  isThemeId,
  MAX_FILE_BYTES,
  MAX_THEME_BYTES,
  MAX_THEMES,
  parseTheme,
  saveBlockers,
  themeBytes,
  type KinbotTheme,
} from "../shared/theme.mts";
import { ROLES } from "../shared/theme-roles.mts";
import { folderInside, removeInside, writeInside } from "./safe-write.mts";

export const CORNERS = ["sharp", "soft", "round"] as const;
export const FONTS = ["geist", "inter", "system"] as const;
export const UI_SCALES = [90, 100, 110, 125] as const;

export type StoredTheme = { id: string; updatedAt: number; file: Record<string, unknown> };

const FILE = /^([a-z0-9][a-z0-9-]{0,47})\.json$/;

export function createThemeStore({ dir, beforeWrite }: { dir: string; beforeWrite?: () => void }) {
  const root = path.dirname(dir);
  // What a file read as, by what it was (changed time, size, inode): `GET /api/themes` is asked often and parses nothing twice.
  const seen = new Map<string, { stamp: string; stored: StoredTheme | null }>();
  const read = async (id: string): Promise<StoredTheme | null> => {
    const file = path.join(dir, `${id}.json`);
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
      const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
      const known = seen.get(id);
      if (known?.stamp === stamp) return known.stored;
      const result = parseTheme(await fs.readFile(file, "utf8"));
      // A file that does not read, or that a person broke by hand, is left out; it is never half-used.
      const stored = result.ok
        ? { id, updatedAt: stat.mtimeMs, file: { id, ...exportTheme({ ...result.theme, id }) } }
        : null;
      seen.set(id, { stamp, stored });
      return stored;
    } catch {
      return null;
    }
  };
  const list = async (): Promise<StoredTheme[]> => {
    // A themes/ that is a link, or sits behind one, is refused by folderInside: it reads as no themes.
    if (!(await folderInside(root, dir).catch(() => false))) return [];
    const names = (await fs.readdir(dir).catch(() => []))
      .map((n) => FILE.exec(n)?.[1])
      .filter((id): id is string => !!id && isThemeId(id));
    for (const id of seen.keys()) if (!names.includes(id)) seen.delete(id);
    const themes = (await Promise.all(names.slice(0, MAX_THEMES * 2).map(read))).filter((t): t is StoredTheme => !!t);
    return themes.toSorted((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_THEMES);
  };
  return {
    list,
    async has(id: string) {
      return isThemeId(id) && (await read(id)) !== null;
    },
    async put(theme: KinbotTheme): Promise<StoredTheme> {
      if (!isThemeId(theme.id)) throw Object.assign(new Error("That isn't a theme id."), { status: 400 });
      if (themeBytes(theme) > MAX_THEME_BYTES)
        throw Object.assign(new Error("That theme is too big."), { status: 413 });
      beforeWrite?.();
      const existing = (await read(theme.id)) !== null;
      if (!existing && (await list()).length >= MAX_THEMES)
        throw Object.assign(new Error(`You can keep up to ${MAX_THEMES} themes.`), { status: 409 });
      await writeInside(root, path.join(dir, `${theme.id}.json`), exportText({ ...theme }));
      return (await read(theme.id)) as StoredTheme;
    },
    async remove(id: string): Promise<void> {
      if (!isThemeId(id) || !(await folderInside(root, dir))) return;
      beforeWrite?.();
      seen.delete(id);
      await removeInside(root, path.join(dir, `${id}.json`));
    },
  };
}
export type ThemeStore = ReturnType<typeof createThemeStore>;

const ROUTE = /^\/api\/themes(?:\/([^/]+))?$/;
const noStore = { "cache-control": "no-store" };

export function createThemeRoutes({
  store,
  send,
  readBody,
  requireJson,
  checkOrigin,
  afterRemove,
}: {
  store: ThemeStore;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** The settings let go of a theme that was just removed. */
  afterRemove: (id: string) => Promise<void>;
}) {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ROUTE.exec(url.pathname);
      if (!match) return false;
      const id = match[1] ? decodeURIComponent(match[1]) : undefined;
      const method = req.method ?? "GET";
      if (method === "GET" && !id) return (send(res, 200, { themes: await store.list() }, noStore), true);
      if (!id || (method !== "PUT" && method !== "DELETE")) {
        send(res, 405, { error: id ? "Use PUT or DELETE" : "Use GET" }, { allow: id ? "PUT, DELETE" : "GET" });
        return true;
      }
      if (!checkOrigin(req)) return (send(res, 403, { error: "cross-origin request refused" }), true);
      if (!isThemeId(id)) return (send(res, 400, { error: "That isn't a theme id." }), true);
      if (method === "DELETE") {
        await store.remove(id);
        await afterRemove(id);
        return (send(res, 200, { removed: id }, noStore), true);
      }
      requireJson(req);
      const parsed = parseTheme(await readBody(req, MAX_FILE_BYTES));
      if (!parsed.ok)
        return (
          send(res, 400, { error: parsed.error.title, detail: parsed.error.detail, code: parsed.error.code }, noStore),
          true
        );
      const theme = { ...parsed.theme, id };
      // The editor stops these before Save, and an import repairs them; a file sent to the gateway directly is held to the same rule.
      const blocked = saveBlockers(theme);
      if (blocked.length) {
        const names = blocked.map(
          (b) => `${ROLES.find((r) => r.id === b.role)?.label ?? b.role} (${b.mode}, ${b.ratio.toFixed(1)}:1)`,
        );
        return (
          send(
            res,
            422,
            {
              error: "Some text in this theme can't be read.",
              detail: names.join(", "),
              code: "unreadable",
              blockers: blocked,
            },
            noStore,
          ),
          true
        );
      }
      return (send(res, 200, await store.put(theme), noStore), true);
    },
  };
}

/** The reason a settings patch is refused for its look fields, or null. Only the fields present are checked. */
export async function lookProblem(
  patch: Record<string, unknown>,
  store: Pick<ThemeStore, "has">,
): Promise<string | null> {
  if ("palette" in patch && !isPresetId(patch.palette)) return `palette must be one of ${PRESET_IDS.join(", ")}`;
  if ("theme" in patch && !["system", "light", "dark"].includes(patch.theme as string))
    return "theme must be system, light or dark";
  if ("accent" in patch && !["bot", "black"].includes(patch.accent as string)) return "accent must be bot or black";
  if ("corners" in patch && !(CORNERS as readonly unknown[]).includes(patch.corners))
    return `corners must be one of ${CORNERS.join(", ")}`;
  if ("messageSides" in patch && !["split", "left", "right"].includes(patch.messageSides as string))
    return "messageSides must be split, left or right";
  if ("font" in patch && !(FONTS as readonly unknown[]).includes(patch.font))
    return `font must be one of ${FONTS.join(", ")}`;
  if ("uiScale" in patch && !(UI_SCALES as readonly unknown[]).includes(patch.uiScale))
    return `uiScale must be one of ${UI_SCALES.join(", ")}`;
  if ("themeId" in patch) {
    const id = patch.themeId;
    if (id !== "" && (typeof id !== "string" || !isThemeId(id) || !(await store.has(id))))
      return "themeId must be empty or one of your themes";
  }
  return null;
}
