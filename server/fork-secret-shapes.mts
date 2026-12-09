// fork (#67): the shapes of a credential, in one place. The Memory tab refuses to save text that has one (`memoryTextError`) and the
// gateway masks text that has one on its way to a page, the audit and the logs (`fork-secret-mask.mts`): both read this list, so a
// shape added here is refused in memory and masked in the chat at once.

/** A PEM private key's header; the mask also takes everything up to its footer (`PRIVATE_KEY_BLOCK`). */
const PRIVATE_KEY = String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----`;

/**
 * A token starts where no word character comes before it, so a token after `/`, `@`, `=`, `+`, `-` or a quote is found
 * (`https://ghp_…@github.com`, `/callback/eyJ…`) and one in the middle of a word or of a base64 run is not. It is also what keeps the
 * scan linear: a run of token characters is not tried from every position inside it (`"eyJeyJeyJ…"`, `"sk-sk-sk-…"`).
 */
const START = String.raw`(?<![A-Za-z0-9_])`;
/** What a token is made of. Every quantifier below is bounded, so no input can make the matcher run for long. */
const TOKEN = String.raw`[A-Za-z0-9_-]`;

/**
 * Token shapes, all case-sensitive (the real ones are): GitHub, AWS, Slack, OpenAI-style keys (mixed case with a digit, so
 * `sk-learn-pipeline-transformer-mixin` is a name and not a key), a JWT (its header is letters and digits, which is what stops it from
 * being tried inside `eyJ-eyJ-…`), and a `Bearer` value that has a digit in it (so `Bearer authentication_middleware_component` is a
 * sentence). Not covered, and written in docs/design/ISOLATION.md: lowercase-hex `sk-` keys, bare AWS secret keys, a JWT whose header
 * has `-` or `_`.
 */
const TOKEN_SHAPES = [
  String.raw`gh[pousr]_${TOKEN}{20,2048}`,
  String.raw`github_pat_${TOKEN}{20,2048}`,
  String.raw`AKIA[0-9A-Z]{16}(?![A-Za-z0-9])`,
  String.raw`ASIA[0-9A-Z]{16}(?![A-Za-z0-9])`,
  String.raw`xox[baprs]-[A-Za-z0-9-]{10,2048}`,
  String.raw`xapp-[0-9]-[A-Za-z0-9-]{10,2048}`,
  String.raw`sk-(?=${TOKEN}{0,64}\d)(?=${TOKEN}{0,64}[A-Z])${TOKEN}{20,2048}`,
  String.raw`eyJ[A-Za-z0-9]{8,4096}\.${TOKEN}{8,4096}\.${TOKEN}{8,4096}`,
  String.raw`Bearer[ \t]{1,16}(?=[A-Za-z0-9._~+/-]{0,200}\d)[A-Za-z0-9._~+/-]{20,2048}`,
];

/**
 * What a frame or a page must hold before it is read for secrets: the beginnings of the shapes above, as plain text. A cheap test and
 * nothing more: JSON writes a newline as `\n`, which hides the start of a token that follows it, so the real check runs on the
 * decoded strings (`createMasker`), never on the raw text.
 */
export const SHAPE_PREFILTER = /gh[pousr]_|github_pat_|AKIA|ASIA|xox[baprs]-|xapp-|sk-|eyJ|Bearer|-----BEGIN/u;

/** The source every matcher below is built from. */
export const SECRET_SHAPE_SOURCE = `${PRIVATE_KEY}|${START}(?:${TOKEN_SHAPES.join("|")})`;

/** A private key block as text: header, body and footer (or the rest of the text when the footer was cut off). */
export const PRIVATE_KEY_BLOCK_SOURCE = String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)`;

/** Whether `value` holds something shaped like a credential. */
export const hasSecretShape = (value: string) => new RegExp(SECRET_SHAPE_SOURCE, "u").test(value);

/** A global matcher, one per use (a global regex keeps its position between calls). */
export const secretShapePattern = () => new RegExp(SECRET_SHAPE_SOURCE, "gu");
export const privateKeyBlockPattern = () => new RegExp(PRIVATE_KEY_BLOCK_SOURCE, "gu");
