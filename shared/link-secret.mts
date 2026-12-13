// (#302) A link that carries a secret gets no preview card. Previews are fetched by the gateway as soon as a reply is drawn,
// without a click, so a reply (a prompt-injected bot's too) that names a link with a token in it would have the gateway open
// it: a sign-in, a password reset, a signed download, or a web hook that writes the token to a stranger's log. A long query
// or one whose names or values look like credentials is skipped; the plain link stays and works when the person opens it.
// The page skips these before asking, and the gateway refuses them anyway (`refusal` in server/link-preview.mts).

/** A query (or a fragment) longer than this is no ordinary link to show a card for. */
export const LINK_QUERY_MAX = 200;

const SECRET_NAMES = new Set([
  "token",
  "secret",
  "key",
  "apikey",
  "sig",
  "signature",
  "auth",
  "authorization",
  "password",
  "passwd",
  "pwd",
  "pass",
  "session",
  "sessionid",
  "sid",
  "jwt",
  "bearer",
  "credential",
  "credentials",
  "code",
  "otp",
  "ticket",
  "hmac",
]);
const SECRET_PREFIX =
  /^(?:gh[pousr]_|github_pat_|sk[-_]|pk_live_|rk_live_|xox[abprs]-|AKIA|ASIA|AIza|glpat-|ya29\.|eyJ[\w-]{6,}\.)/;
/** Long, unbroken and made of letters and digits both: what a token looks like, not a word or a page name. */
const OPAQUE = /^[A-Za-z0-9+/_=.-]{24,}$/;

function secretPair(name: string, value: string): boolean {
  const parts = name.toLowerCase().split(/[^a-z0-9]+/);
  if (parts.some((part) => SECRET_NAMES.has(part)) || /^x-amz-|^x-goog-/i.test(name)) return true;
  // `?<token>` alone is a name with no value: the token is the name then.
  const text = value || name;
  return SECRET_PREFIX.test(text) || (OPAQUE.test(text) && /\d/.test(text) && /[A-Za-z]/.test(text));
}

function pairs(text: string): [string, string][] {
  try {
    return [...new URLSearchParams(text)];
  } catch {
    return [];
  }
}

/** Whether a link's query or fragment is long or looks like it holds a token, a key, a signature or a password. */
export function looksSecret(link: URL | string): boolean {
  let url: URL;
  try {
    url = typeof link === "string" ? new URL(link) : link;
  } catch {
    return false;
  }
  const query = url.search.replace(/^\?/, "");
  const fragment = url.hash.replace(/^#/, "");
  if (query.length > LINK_QUERY_MAX || fragment.length > LINK_QUERY_MAX) return true;
  return [...pairs(query), ...(fragment.includes("=") ? pairs(fragment) : [])].some(([name, value]) =>
    secretPair(name, value),
  );
}
