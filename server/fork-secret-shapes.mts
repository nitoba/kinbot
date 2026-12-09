// fork (#67): the shapes of a credential, in one place. The Memory tab refuses to save text that has one (`memoryTextError`) and the
// gateway masks text that has one on its way to a page, the audit and the logs (`fork-secret-mask.mts`): both read this list, so a
// shape added here is refused in memory and masked in the chat at once.

/** A PEM private key's header; the mask also takes everything up to its footer (`PRIVATE_KEY_BLOCK`). */
const PRIVATE_KEY = String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----`;

/**
 * A token starts where no token character comes before it: that is what keeps the scan linear (a run of token characters is read
 * once, from its start, never from every position inside it: `"eyJ-".repeat(32000)` took 10 s with `\b`), and keeps a token-looking
 * stretch inside a longer word or a base64 image from being taken (`AKIA…` in the middle of an image).
 */
const START = String.raw`(?<![A-Za-z0-9_+/-])`;
/** What a token is made of. Every quantifier below is bounded, so no input can make the matcher run for long. */
const TOKEN = String.raw`[A-Za-z0-9_-]`;

/**
 * Token shapes, all case-sensitive (the real ones are): GitHub, AWS, Slack, OpenAI-style keys (mixed case with a digit, so
 * `sk-learn-pipeline-transformer-mixin` is a name and not a key), a JWT, and a `Bearer` value that has a digit in it (so
 * `Bearer authentication_middleware_component` is a sentence).
 */
const TOKEN_SHAPES = [
  String.raw`gh[pousr]_${TOKEN}{20,2048}`,
  String.raw`github_pat_${TOKEN}{20,2048}`,
  String.raw`AKIA[0-9A-Z]{16}(?![A-Za-z0-9])`,
  String.raw`ASIA[0-9A-Z]{16}(?![A-Za-z0-9])`,
  String.raw`xox[baprs]-[A-Za-z0-9-]{10,2048}`,
  String.raw`sk-(?=${TOKEN}{0,200}\d)(?=${TOKEN}{0,200}[A-Z])${TOKEN}{20,2048}`,
  String.raw`eyJ${TOKEN}{8,4096}\.${TOKEN}{8,4096}\.${TOKEN}{8,4096}`,
  String.raw`Bearer[ \t]{1,16}(?=[A-Za-z0-9._~+/-]{0,200}\d)[A-Za-z0-9._~+/-]{20,2048}`,
];

/** The source every matcher below is built from. */
export const SECRET_SHAPE_SOURCE = `${PRIVATE_KEY}|${START}(?:${TOKEN_SHAPES.join("|")})`;

/** A private key block as text: header, body and footer (or the rest of the text when the footer was cut off). */
export const PRIVATE_KEY_BLOCK_SOURCE = String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)`;

/** Whether `value` holds something shaped like a credential. */
export const hasSecretShape = (value: string) => new RegExp(SECRET_SHAPE_SOURCE, "u").test(value);

/** A global matcher, one per use (a global regex keeps its position between calls). */
export const secretShapePattern = () => new RegExp(SECRET_SHAPE_SOURCE, "gu");
export const privateKeyBlockPattern = () => new RegExp(PRIVATE_KEY_BLOCK_SOURCE, "gu");
