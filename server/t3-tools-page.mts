// (#178) The page a bot shows with `html_render` or checks with `html_preview`. T3 reads the page's file, and every image on this
// machine the page names, as the owner, from outside the sandbox. So the gateway makes the page whole first: it reads the file and the
// images itself, only where the bot could, and T3 gets a page that names no file.
import { closeSync, fstatSync, openSync, readFileSync, readlinkSync, realpathSync } from "node:fs";

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
};
/** T3's own limits are near these. */
const MAX_IMAGE = 10 << 20;
const MAX_PAGE = 20 << 20;
const EXTENSIONS = Object.keys(IMAGE_TYPES).join("|");
const ABSOLUTE = String.raw`(?:/(?!/)|[a-z]:[\\/])`;
/** What is in quotes, when it is an image's path; and what follows a `url(`, up to its end. */
const QUOTED = new RegExp(String.raw`^(${ABSOLUTE}[\s\S]*?\.(${EXTENSIONS}))(?:#[\s\S]*)?$`, "i");
const IN_URL = new RegExp(
  String.raw`(\s*)(${ABSOLUTE}[^\s"'\x60()]{0,4200}?\.(${EXTENSIONS}))(?:#[^\s"'\x60()]{0,4200})?\s*\)`,
  "iy",
);
const STARTS = new RegExp(ABSOLUTE, "iy");

type Found = { start: number; end: number; path: string; type: string };

/**
 * Every place T3 could take for an image on this machine: an absolute path in quotes or in `url(…)`. It takes fewer (it passes over
 * comments), and more here is only a refusal too many: each quote is tried as one that opens, whatever came before it.
 */
export function localImages(html: string): Found[] {
  const found: Found[] = [];
  const typeOf = (extension: string) => IMAGE_TYPES[extension.toLowerCase()]!;
  for (const { 0: open, index } of html.matchAll(/["'`]|url\(/gi)) {
    const from = index + open.length;
    if (open.length > 1) {
      IN_URL.lastIndex = from;
      const [, space, path, extension] = IN_URL.exec(html) ?? [];
      if (path === undefined) continue;
      const start = from + space!.length;
      found.push({ start, end: start + path.length, path, type: typeOf(extension!) });
      continue;
    }
    STARTS.lastIndex = from;
    if (!STARTS.test(html)) continue;
    const line = html.slice(from, from + 4200).split(/[\r\n]/, 1)[0]!;
    for (let at = line.indexOf(open); at !== -1; at = line.indexOf(open, at + 1)) {
      const inside = line.slice(0, at);
      const [, path, extension] = QUOTED.exec(inside) ?? [];
      if (path !== undefined) {
        found.push({ start: from, end: from + path.length, path, type: typeOf(extension!) });
        break;
      }
      // T3 doesn't see a quote in a comment, so the path may end at a later one.
      if (!inside.includes("<!--")) break;
    }
  }
  return found;
}

/** The spellings T3 tries: as written, with the HTML entities read, and with the `%xx` read. */
function spellings(path: string): string[] {
  const entities = path
    .replace(/&(?:amp|#38|#x26);/gi, "&")
    .replace(/&(?:quot|#34|#x22);/gi, '"')
    .replace(/&(?:apos|#39|#x27);/gi, "'");
  const decoded = (value: string) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  return [...new Set([path, entities, decoded(entities)])];
}

/** The file, if it is one `mayOpen` allows: checked on the file that was opened, so a link changed meanwhile reads nothing else. */
function readAllowed(file: string, mayOpen: (file: string) => boolean, limit: number): Buffer | null {
  let fd: number | undefined;
  try {
    if (!mayOpen(file)) return null;
    fd = openSync(file, "r");
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) return null;
    const opened = process.platform === "linux" ? readlinkSync(`/proc/self/fd/${fd}`) : realpathSync(file);
    return mayOpen(opened) ? readFileSync(fd) : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export type Page = { html: string } | { refused: string };

/** The page a call is for, with its images in it, or why not. */
export function wholePage(args: { html?: unknown; path?: unknown }, mayOpen: (file: string) => boolean): Page {
  let html: string;
  if (typeof args.html === "string" && args.path === undefined) html = args.html;
  else if (typeof args.path === "string" && args.html === undefined) {
    const bytes = readAllowed(args.path, mayOpen, MAX_PAGE);
    if (!bytes) return { refused: "While Kinbot isolates bots, this opens only files in your own folder." };
    html = bytes.toString("utf8");
  } else return { refused: "Pass exactly one of html or path." };
  const parts: string[] = [];
  const missing = new Set<string>();
  let from = 0;
  let size = html.length;
  for (const image of localImages(html)) {
    if (image.start < from) continue; // in one that is already replaced
    const bytes = spellings(image.path)
      .map((file) => readAllowed(file, mayOpen, MAX_IMAGE))
      .find(Boolean);
    if (!bytes) {
      missing.add(image.path);
      continue;
    }
    const data = `data:${image.type};base64,${bytes.toString("base64")}`;
    size += data.length;
    if (size > MAX_PAGE) return { refused: "With its images in it, the page is too big. Use smaller images." };
    parts.push(html.slice(from, image.start), data);
    from = image.end;
  }
  if (missing.size)
    return {
      refused: `While Kinbot isolates bots, a page shows only images in your own folder. These aren't there: ${[...missing].slice(0, 5).join(", ")}. Copy them into your folder, or leave them out.`,
    };
  const whole = parts.join("") + html.slice(from);
  // What was put in named no file; one that is still there was inside another.
  if (localImages(whole).length)
    return { refused: "That page names images on this machine in a way Kinbot can't read." };
  return { html: whole };
}
