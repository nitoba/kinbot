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

/** A browser: one cookie jar, its own pages' origin on every request. */
export function browser(base: string, defaults: Record<string, string> = {}) {
  const jar = new Map<string, string>();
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
        ...(method === "GET" ? {} : { origin: new URL(base).origin }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...defaults,
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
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
    get: (path: string, headers?: Record<string, string>) => go("GET", path, undefined, headers),
    post: (path: string, body?: unknown, headers?: Record<string, string>) => go("POST", path, body ?? {}, headers),
    put: (path: string, body: unknown) => go("PUT", path, body),
    patch: (path: string, body: unknown) => go("PATCH", path, body),
    delete: (path: string, body?: unknown) => go("DELETE", path, body),
  };
}

export const ANA = { name: "Ana", email: "ana@example.com", password: "correct horse", color: "teal" };
