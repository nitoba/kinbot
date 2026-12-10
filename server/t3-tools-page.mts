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
/** More than this is no page a bot shows: each one is a file to open. */
const MAX_IMAGES = 500;
/** How far T3 looks for the end of a path, and how much of that this reads again past a quote that may be in a comment. */
const REACH = 4200;
const MAX_AGAIN = 4 << 20;
const ABSOLUTE = String.raw`(?:/(?!/)|[a-z]:[\\/])`;
/** What is in quotes or in a `url(…)`, when it is an image's path. */
const IMAGE = new RegExp(String.raw`^(${ABSOLUTE}[\s\S]*?\.(${EXTENSIONS}))(?:#[\s\S]*)?$`, "i");
const OPENS = new RegExp(String.raw`(["'\x60])(?=${ABSOLUTE})|url\(\s*(?=${ABSOLUTE})`, "gi");
const IN_URL = /([^\s"'`()]{1,8400})\s*\)/y;

type Found = { start: number; end: number; path: string; type: string };

const typeOf = (extension: string) => IMAGE_TYPES[extension.toLowerCase()]!;

/**
 * Every place T3 could take for an image on this machine: an absolute path in quotes or in `url(…)`. It takes fewer (it passes over
 * comments), and more here is only a refusal too many: each quote is tried as one that opens, whatever came before it.
 * `null`: more of it is in a comment's way than is read in good time, which no page a bot makes is.
 */
export function localImages(html: string): Found[] | null {
  const found: Found[] = [];
  let again = 0;
  const add = (start: number, inside: string) => {
    const [, path, extension] = IMAGE.exec(inside) ?? [];
    if (path !== undefined) found.push({ start, end: start + path.length, path, type: typeOf(extension!) });
    return path !== undefined;
  };
  for (const { 0: opening, 1: quote, index } of html.matchAll(OPENS)) {
    const from = index + opening.length;
    if (!quote) {
      IN_URL.lastIndex = from;
      const inside = IN_URL.exec(html)?.[1];
      if (inside) add(from, inside);
      continue;
    }
    let line = "";
    for (let end = html.indexOf(quote, from); end !== -1 && end - from < REACH; end = html.indexOf(quote, end + 1)) {
      const inside = html.slice(from, end);
      if (/[\r\n]/.test(inside) || add(from, inside)) break;
      // T3 doesn't see a quote in a comment, so the path may end at a later one.
      if (!(line || inside).includes("<!--")) break;
      line = "<!--";
      again += inside.length;
      if (again > MAX_AGAIN) return null;
    }
  }
  return found;
}

const decoded = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** The spellings T3 tries: as written, with the HTML entities read, and with the `%xx` read. */
function spellings(path: string): string[] {
  const entities = path
    .replace(/&(?:amp|#38|#x26);/gi, "&")
    .replace(/&(?:quot|#34|#x22);/gi, '"')
    .replace(/&(?:apos|#39|#x27);/gi, "'");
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

const CONFUSING = "That page names images on this machine in a way Kinbot can't read.";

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
  const images = localImages(html);
  if (!images || images.length > MAX_IMAGES) return { refused: CONFUSING };
  for (const image of images) {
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
  if (localImages(whole)?.length !== 0) return { refused: CONFUSING };
  return { html: whole };
}
