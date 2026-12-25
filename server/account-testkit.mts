// What the account's tests share: an authenticator app, a browser that keeps its cookies, and a machine's environment.
import { createHmac } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** What an authenticator app shows for a key, `at` a time (RFC 6238, the six digits and 30 s everyone uses). */
export function totp(secret: string, at = Date.now()): string {
  let bits = "";
  for (const letter of secret.replace(/=+$/, "")) bits += BASE32.indexOf(letter).toString(2).padStart(5, "0");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const start = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(start) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export type Answer = { status: number; body: any; headers: Headers; set: string[] };

/** A browser: one cookie jar, its own pages' origin on every request, and the key its page keeps (#245). */
export function browser(base: string, defaults: Record<string, string> = {}) {
  const jar = new Map<string, string>();
  let key: string | null = null;
  async function go(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Answer> {
    const res = await fetch(base + path, {
      method,
      redirect: "manual",
      headers: {
        ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        ...(key ? { "x-kinbot-key": key } : {}),
        ...(method === "GET" ? {} : { origin: new URL(base).origin }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...defaults,
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    key = res.headers.get("x-kinbot-key") ?? key;
    const set = res.headers.getSetCookie();
    for (const line of set) {
      const [pair] = line.split(";");
      const at = pair.indexOf("=");
      if (/;\s*Max-Age=0/i.test(line)) jar.delete(pair.slice(0, at));
      else jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* a page */
    }
    return { status: res.status, body: parsed, headers: res.headers, set };
  }
  return {
    jar,
    cookie: () => [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
    /** The key the page keeps in its localStorage; null before a sign-in gave it one. */
    key: () => key,
    /** Another tab of the same page (it shares the storage), or null: a page whose storage was cleared. */
    setKey: (value: string | null) => void (key = value),
    get: (path: string, headers?: Record<string, string>) => go("GET", path, undefined, headers),
    post: (path: string, body?: unknown, headers?: Record<string, string>) => go("POST", path, body ?? {}, headers),
    put: (path: string, body: unknown) => go("PUT", path, body),
    patch: (path: string, body: unknown) => go("PATCH", path, body),
    delete: (path: string, body?: unknown) => go("DELETE", path, body),
  };
}

export const ANA = { name: "Ana", email: "ana@example.com", password: "correct horse", color: "teal" };

/** The organizations a page has, once there is one: they open a moment after the account is made. */
export async function organizationsOf(page: ReturnType<typeof browser>): Promise<{ id: string; name: string }[]> {
  for (let tries = 0; ; tries += 1) {
    const { status, body } = await page.get("/api/organizations");
    if (body?.organizations?.length) return body.organizations;
    if (tries === 300) throw new Error(`no organization after 30 s: ${status} ${JSON.stringify(body)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
