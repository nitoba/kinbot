const SAFE_PROTOCOL = /^(https?|ircs?|mailto|tel|xmpp)$/i; // tel: (#302) a phone number a reply names

/**
 * Keeps a link or image address only when it is relative or uses a protocol that is safe to open
 * (`javascript:`, `data:` and the rest become ""). The renderer calls it for every URL in a message.
 * Streamdown's own `defaultUrlTransform` returns the address untouched (its safety lives in
 * rehype-harden, which Kinbot's Markdown-only pipeline does not run), so the rule is ours.
 */
export function defaultUrlTransform(url: string): string {
  const colon = url.indexOf(":");
  const question = url.indexOf("?");
  const hash = url.indexOf("#");
  const slash = url.indexOf("/");
  if (
    colon === -1 ||
    (slash !== -1 && colon > slash) ||
    (question !== -1 && colon > question) ||
    (hash !== -1 && colon > hash) ||
    SAFE_PROTOCOL.test(url.slice(0, colon))
  )
    return url;
  return "";
}
