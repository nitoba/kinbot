// fork (#67): the shapes of a credential, in one place. The Memory tab refuses to save text that has one (`memoryTextError`) and the
// gateway masks text that has one on its way to a page, the audit and the logs (`fork-secret-mask.mts`): both read this list, so a
// shape added here is refused in memory and masked in the chat at once.

/** A PEM private key's header; the mask also takes everything up to its footer (`PRIVATE_KEY_BLOCK`). */
const PRIVATE_KEY = String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----`;

/** Token shapes: GitHub, AWS, Slack, OpenAI-style keys, a JWT, and a bearer value. */
const TOKEN_SHAPES = [
  String.raw`gh[pousr]_[A-Za-z0-9_]{20,}`,
  String.raw`github_pat_[A-Za-z0-9_]{20,}`,
  String.raw`AKIA[0-9A-Z]{16}`,
  String.raw`ASIA[0-9A-Z]{16}`,
  String.raw`xox[baprs]-[A-Za-z0-9-]{10,}`,
  String.raw`sk-(?:proj-)?[A-Za-z0-9_-]{20,}`,
  String.raw`eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`,
  String.raw`Bearer\s+[A-Za-z0-9._~+\/-]{20,}`,
];

/** The source every matcher below is built from. */
export const SECRET_SHAPE_SOURCE = `${PRIVATE_KEY}|\\b(?:${TOKEN_SHAPES.join("|")})`;

/** A private key block as text: header, body and footer (or the rest of the text when the footer was cut off). */
export const PRIVATE_KEY_BLOCK_SOURCE = String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)`;

/** Whether `value` holds something shaped like a credential. */
export const hasSecretShape = (value: string) => new RegExp(SECRET_SHAPE_SOURCE, "iu").test(value);

/** A global matcher, one per use (a global regex keeps its position between calls). */
export const secretShapePattern = () => new RegExp(SECRET_SHAPE_SOURCE, "giu");
export const privateKeyBlockPattern = () => new RegExp(PRIVATE_KEY_BLOCK_SOURCE, "giu");
