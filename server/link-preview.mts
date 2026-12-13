// (#302) Link previews in replies: the title, a line of description, a picture and the site of a link a bot wrote. The gateway
// fetches the page, never the browser, so the sites a reply names learn nothing about the person, and a picture reaches the page
// only re-encoded here. Turning previews off in Settings › Appearance stops every fetch (the route refuses), not only the cards.
//
// What the fetch guards, every one of them tested in link-preview.test.mts:
// - Only http and https, on their own ports (80, 443), with no user name or password in the address, at most 2,048 characters.
// - Never a private, loopback, link-local, shared (CGNAT, Tailscale), multicast, reserved or metadata address: an IP written in the
//   link is judged as written (IPv4 inside an IPv6 spelling too, `shared/ip-address.mts`), and a name is judged by every address
//   its DNS answer holds, at the moment of connecting. The connection goes to the address that was judged (the socket's `lookup`
//   is the guard), so a name that answers differently a second time (DNS rebinding) can't slip a private address in.
// - Names that only mean something on the home network (localhost, *.local, *.internal, *.lan, *.home.arpa, one-word names) and the
//   metadata service's own names are refused before any lookup.
// - A link whose query or fragment is long or looks like it holds a token, a key or a signature is never fetched
//   (`shared/link-secret.mts`): previews are fetched without a click, so the gateway must not open a sign-in or a reset link.
// - Every redirect is judged again, as a new address, and there are at most 3 of them.
// - A page must say it is HTML, a picture that it is PNG, JPEG, WebP, GIF or AVIF (never SVG); anything else is no preview. What
//   a picture says it is counts for nothing on its own: its bytes must decode as one of those (an SVG or a TIFF sent as
//   image/png is no picture), and only then is it drawn.
// - At most 512 KB of a page is read (the head is enough) and 3 MB of a picture, after decompression, and each fetch has 6 s.
// - What the page says is text: entities decoded, control and direction characters taken out, cut to a sentence's length. The
//   picture is decoded and drawn again as WebP (at most 480 px), so nothing the site sent reaches the browser as it was.
// - An answer is kept for 6 hours and a failure for 30 minutes, at most 300 links and 24 MB of pictures; at most 4 fetches run at once.
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { lookup as dnsLookup } from "node:dns";
import type { LookupAddress } from "node:dns";
import net from "node:net";
import zlib from "node:zlib";
import sharp from "sharp";
import { isLinkLocalOrMetadata, isMetadataHost, isPublicAddress } from "../shared/ip-address.mts";
import { looksSecret } from "../shared/link-secret.mts";

export const LINK_PREVIEW_LIMITS = {
  url: 2048,
  page: 512 * 1024,
  image: 3 * 1024 * 1024,
  hops: 3,
  timeoutMs: 6000,
  imageSide: 480,
  title: 160,
  description: 280,
  entries: 300,
  imageBytes: 24 * 1024 * 1024,
  foundForMs: 6 * 3600_000,
  failedForMs: 30 * 60_000,
  parallel: 4,
} as const;

/** What a reply's card shows. `image` says a picture is ready at the image route. */
export type LinkPreview = {
  url: string;
  site: string;
  title: string;
  description: string;
  image: boolean;
};

export type Resolver = (hostname: string) => Promise<LookupAddress[]>;
export type Guard = { allowAddress: (address: string) => boolean; allowPort: (url: URL) => boolean };

const defaultResolve: Resolver = (hostname) =>
  new Promise((resolve, reject) =>
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses),
    ),
  );

/** Public, and never link-local or metadata (the second check is the same rule said twice, on purpose). */
export const strictAddress = (address: string) => isPublicAddress(address) && !isLinkLocalOrMetadata(address);
const defaultPort = (url: URL) => url.port === "" || url.port === (url.protocol === "https:" ? "443" : "80");

const LOCAL_SUFFIX =
  /(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|home\.arpa|localdomain|test|invalid|onion)\.?$/i;
const NAME = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})\.?$/i;
const bare = (hostname: string) => hostname.replace(/^\[|\]$/g, "");

/** Why an address is refused before anything is asked of the network, or null when it may be fetched. */
export function refusal(value: unknown, guard: Pick<Guard, "allowAddress" | "allowPort"> = STRICT): string | null {
  const text = typeof value === "string" ? value.trim() : value instanceof URL ? value.href : "";
  if (!text || text.length > LINK_PREVIEW_LIMITS.url) return "address";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "address";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "protocol";
  if (url.username || url.password) return "credentials";
  if (!guard.allowPort(url)) return "port";
  if (looksSecret(url)) return "secret";
  const host = bare(url.hostname).toLowerCase();
  if (net.isIP(host)) return guard.allowAddress(host) ? null : "private";
  if (isMetadataHost(host) || LOCAL_SUFFIX.test(host) || !NAME.test(host)) return "private";
  return null;
}

const STRICT: Guard = { allowAddress: strictAddress, allowPort: defaultPort };

export class Refused extends Error {}

/** The socket's own name lookup: every address of the answer must pass, and the socket connects only to those. */
export function guardedLookup(resolve: Resolver, allowAddress: (address: string) => boolean) {
  return (
    hostname: string,
    options: { all?: boolean; family?: number } | number,
    callback: (error: Error | null, address: string | LookupAddress[], family?: number) => void,
  ) => {
    const all = typeof options === "object" && options?.all === true;
    resolve(hostname).then(
      (addresses) => {
        if (!addresses.length) return callback(new Refused("no address"), "");
        if (!addresses.every(({ address }) => allowAddress(address)))
          return callback(new Refused(`${hostname} has a private address`), "");
        if (all) return callback(null, addresses);
        callback(null, addresses[0]!.address, addresses[0]!.family);
      },
      (error: Error) => callback(error, ""),
    );
  };
}

type Fetched = { url: URL; type: string; bytes: Buffer; truncated: boolean };

/** One GET through the guard, following up to three redirects, each judged again. Null when anything is refused or fails. */
export async function fetchPublic(
  start: string | URL,
  {
    accept,
    types,
    limit,
    resolve = defaultResolve,
    guard = STRICT,
    timeoutMs = LINK_PREVIEW_LIMITS.timeoutMs,
    partial = false,
  }: {
    accept: string;
    types: RegExp;
    limit: number;
    resolve?: Resolver;
    guard?: Guard;
    timeoutMs?: number;
    /** A page may be cut at the limit (its head is what counts); a picture can't. */
    partial?: boolean;
  },
): Promise<Fetched | null> {
  let url = new URL(start);
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; hop <= LINK_PREVIEW_LIMITS.hops; hop++) {
    if (refusal(url, guard)) return null;
    const response = await open(url, accept, resolve, guard, deadline).catch(() => null);
    if (!response) return null;
    const { statusCode: status = 0, headers } = response;
    if (status >= 300 && status < 400) {
      response.destroy();
      const next = typeof headers.location === "string" ? headers.location : "";
      if (!next) return null;
      try {
        url = new URL(next, url);
      } catch {
        return null;
      }
      continue;
    }
    const type = String(headers["content-type"] ?? "").toLowerCase();
    if (status < 200 || status >= 300 || !types.test(type)) {
      response.destroy();
      return null;
    }
    const declared = Number(headers["content-length"]);
    if (!partial && Number.isFinite(declared) && declared > limit) {
      response.destroy();
      return null;
    }
    const body = await readCapped(response, limit, deadline).catch(() => null);
    if (!body || (body.truncated && !partial)) return null;
    return { url, type, ...body };
  }
  return null;
}

function open(url: URL, accept: string, resolve: Resolver, guard: Guard, deadline: number) {
  return new Promise<IncomingMessage>((done, fail) => {
    const left = deadline - Date.now();
    if (left <= 0) return fail(new Error("timed out"));
    const request = (url.protocol === "https:" ? https : http).request(url, {
      method: "GET",
      agent: false, // A fresh socket each time: a kept-alive one would skip the lookup and its guard
      lookup: guardedLookup(resolve, guard.allowAddress) as never,
      headers: {
        accept,
        "accept-encoding": "gzip, deflate, br",
        "accept-language": "pt-BR,pt;q=0.9,en;q=0.8",
        "user-agent": "Mozilla/5.0 (compatible; Kinbot link preview)",
      },
    });
    const timer = setTimeout(() => request.destroy(new Error("timed out")), left);
    request.on("response", (response) => {
      clearTimeout(timer);
      done(response);
    });
    request.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    request.end();
  });
}

/** The body, decompressed, read until the limit and no further: a small gzip that unpacks to gigabytes stops at the limit too. */
function readCapped(response: IncomingMessage, limit: number, deadline: number) {
  return new Promise<{ bytes: Buffer; truncated: boolean }>((done, fail) => {
    const encoding = String(response.headers["content-encoding"] ?? "identity")
      .toLowerCase()
      .trim();
    const decoder =
      encoding === "gzip" || encoding === "x-gzip"
        ? zlib.createGunzip()
        : encoding === "deflate"
          ? zlib.createInflate()
          : encoding === "br"
            ? zlib.createBrotliDecompress()
            : encoding === "identity" || encoding === ""
              ? null
              : undefined;
    if (decoder === undefined) {
      response.destroy();
      return fail(new Error("unknown encoding"));
    }
    const stream = decoder ? response.pipe(decoder) : response;
    const chunks: Buffer[] = [];
    let size = 0;
    let ended = false;
    const finish = (truncated: boolean) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      response.destroy();
      decoder?.destroy();
      done({ bytes: Buffer.concat(chunks).subarray(0, limit), truncated });
    };
    const timer = setTimeout(
      () => {
        if (ended) return;
        ended = true;
        response.destroy();
        decoder?.destroy();
        fail(new Error("timed out"));
      },
      Math.max(0, deadline - Date.now()),
    );
    stream.on("data", (chunk: Buffer) => {
      if (ended) return;
      chunks.push(chunk);
      size += chunk.length;
      if (size > limit) finish(true);
    });
    stream.on("end", () => finish(false));
    stream.on("error", (error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      response.destroy();
      fail(error);
    });
    if (decoder) response.on("error", (error) => decoder.destroy(error));
  });
}

const PAGE_TYPES = /^(text\/html|application\/xhtml\+xml)\b/;
const IMAGE_TYPES = /^image\/(png|jpeg|jpg|webp|gif|avif)\b/;
/** The formats sharp may decode a picture as (AVIF reads as "heif"). */
const RASTER_FORMATS: ReadonlySet<string> = new Set(["png", "jpeg", "webp", "gif", "heif", "avif"]);

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  middot: "·",
  copy: "©",
  reg: "®",
};
const decodeEntities = (text: string) =>
  text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });

/** Plain words: no tags, no control or direction characters (a title can't flip the text around it), one line, cut. */
export function cleanText(value: string | undefined, max: number): string {
  const text = decodeEntities((value ?? "").replace(/<[^>]*>/g, " "))
    // oxlint-disable-next-line no-control-regex -- the point is to remove them
    .replace(/[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁩﻿]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const attr = (tag: string, name: string) =>
  new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i")
    .exec(tag)
    ?.slice(1)
    .find((v) => v !== undefined);

/** The page's own words about itself: Open Graph first, then Twitter's tags, then <title> and the description. */
export function readMeta(html: string, base: URL) {
  const head = html.slice(0, LINK_PREVIEW_LIMITS.page);
  const meta = new Map<string, string>();
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(tag, "property") ?? attr(tag, "name") ?? "").toLowerCase().trim();
    const content = attr(tag, "content");
    if (key && content !== undefined && !meta.has(key)) meta.set(key, content);
  }
  const title = /<title\b[^>]*>([\s\S]{0,2000}?)<\/title>/i.exec(head)?.[1];
  const pick = (...keys: string[]) => keys.map((key) => meta.get(key)).find((value) => value && value.trim());
  const imageText = pick("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src");
  let image: URL | null = null;
  if (imageText) {
    try {
      const resolved = new URL(decodeEntities(imageText.trim()), base);
      image = resolved.protocol === "https:" || resolved.protocol === "http:" ? resolved : null;
    } catch {
      image = null;
    }
  }
  return {
    title: cleanText(pick("og:title", "twitter:title") ?? title, LINK_PREVIEW_LIMITS.title),
    description: cleanText(
      pick("og:description", "twitter:description", "description"),
      LINK_PREVIEW_LIMITS.description,
    ),
    image,
  };
}

/** The page's text in the charset it names (header first, then <meta charset>), UTF-8 when it names none or one unknown. */
function decodePage(bytes: Buffer, type: string) {
  const named =
    /charset=["']?([\w-]+)/i.exec(type)?.[1] ??
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(bytes.subarray(0, 4096).toString("latin1"))?.[1];
  try {
    return new TextDecoder(named || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** The host a person recognises: no "www.". */
export const siteOf = (url: URL) => url.hostname.replace(/^www\./i, "").toLowerCase();

type Entry = { at: number; preview: LinkPreview | null; image: Buffer | null };

export function createLinkPreviews({
  resolve = defaultResolve,
  guard = STRICT,
  timeoutMs = LINK_PREVIEW_LIMITS.timeoutMs,
  now = Date.now,
}: { resolve?: Resolver; guard?: Guard; timeoutMs?: number; now?: () => number } = {}) {
  const cache = new Map<string, Entry>(); // In insertion order: the oldest is the first to go
  const running = new Map<string, Promise<Entry>>();
  let imageBytes = 0;
  let active = 0;
  const waiting: (() => void)[] = [];

  const slot = async () => {
    if (active >= LINK_PREVIEW_LIMITS.parallel) await new Promise<void>((go) => waiting.push(go));
    active++;
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };

  const forget = (key: string) => {
    const entry = cache.get(key);
    if (!entry) return;
    imageBytes -= entry.image?.length ?? 0;
    cache.delete(key);
  };
  const keep = (key: string, entry: Entry) => {
    forget(key);
    cache.set(key, entry);
    imageBytes += entry.image?.length ?? 0;
    for (const oldest of cache.keys()) {
      if (cache.size <= LINK_PREVIEW_LIMITS.entries && imageBytes <= LINK_PREVIEW_LIMITS.imageBytes) break;
      forget(oldest);
    }
  };
  const fresh = (entry: Entry) =>
    now() - entry.at < (entry.preview ? LINK_PREVIEW_LIMITS.foundForMs : LINK_PREVIEW_LIMITS.failedForMs);

  async function picture(url: URL): Promise<Buffer | null> {
    const fetched = await fetchPublic(url, {
      accept: "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.8",
      types: IMAGE_TYPES,
      limit: LINK_PREVIEW_LIMITS.image,
      resolve,
      guard,
      timeoutMs,
    });
    if (!fetched?.bytes.length) return null;
    const input = sharp(fetched.bytes, { limitInputPixels: 24e6, animated: false, failOn: "error" });
    // What the bytes are, not what the header said: sharp would draw an SVG (and fetch what it links to) or a TIFF too.
    const { format } = await input.metadata().catch(() => ({ format: undefined }));
    if (!format || !RASTER_FORMATS.has(format)) return null;
    // Drawn again here: only pixels leave, as WebP, whatever the file held (metadata, scripts, a second format inside).
    return input
      .rotate()
      .resize(LINK_PREVIEW_LIMITS.imageSide, LINK_PREVIEW_LIMITS.imageSide, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer()
      .catch(() => null);
  }

  async function load(key: string): Promise<Entry> {
    await slot();
    try {
      const page = await fetchPublic(key, {
        accept: "text/html,application/xhtml+xml;q=0.9",
        types: PAGE_TYPES,
        limit: LINK_PREVIEW_LIMITS.page,
        resolve,
        guard,
        timeoutMs,
        partial: true,
      });
      if (!page) return { at: now(), preview: null, image: null };
      const meta = readMeta(decodePage(page.bytes, page.type), page.url);
      const image = meta.image ? await picture(meta.image).catch(() => null) : null;
      // A page with nothing to say about itself is no preview: the plain link is better than an empty card.
      if (!meta.title && !meta.description && !image) return { at: now(), preview: null, image: null };
      const asked = new URL(key);
      return {
        at: now(),
        image,
        preview: {
          url: asked.href,
          site: siteOf(asked), // Where the link goes, never what the page calls itself
          title: meta.title || siteOf(page.url),
          description: meta.description,
          image: !!image,
        },
      };
    } catch {
      return { at: now(), preview: null, image: null };
    } finally {
      release();
    }
  }

  async function lookup(value: unknown): Promise<Entry | null> {
    if (refusal(value, guard)) return null;
    const key = new URL(String(value).trim()).href;
    const cached = cache.get(key);
    if (cached && fresh(cached)) return cached;
    let job = running.get(key);
    if (!job) {
      job = load(key)
        .then((loaded) => {
          keep(key, loaded);
          return loaded;
        })
        .finally(() => running.delete(key));
      running.set(key, job);
    }
    return job;
  }

  return {
    /** The card for a link, or null: refused, unreachable, not a page, or a page that says nothing about itself. */
    async preview(value: unknown): Promise<LinkPreview | null> {
      return (await lookup(value))?.preview ?? null;
    },
    /** The re-encoded picture of a link whose preview has one (fetched again if the cache let it go). */
    async image(value: unknown): Promise<Buffer | null> {
      return (await lookup(value))?.image ?? null;
    },
    /** How many links are kept, for the tests. */
    get size() {
      return cache.size;
    },
  };
}
