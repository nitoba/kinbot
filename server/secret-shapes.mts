// (#67) The shapes of a credential, in one place. The Memory tab refuses to save text that has one (`memoryTextError`) and the
// gateway masks text that has one on its way to a page, the audit and the logs (`secret-mask.mts`): both read this list, so a
// shape added here is refused in memory and masked in the chat at once.

/** A PEM private key's header; the mask also takes everything up to its footer (`PRIVATE_KEY_BLOCK`). */
const PRIVATE_KEY = String.raw`-----BEGIN (?:[A-Z0-9]{1,20} ){0,5}PRIVATE KEY-----`;

/** What a token is made of. Every quantifier below is bounded, so no input can make the matcher run for long. */
const TOKEN = String.raw`[A-Za-z0-9_-]`;

/**
 * Token shapes, all case-sensitive (the real ones are). **Nothing is asked of what comes before a token**: every round of review found
 * another character that hid one (the `n` of a literal `\n` inside a decoded string, the `m` of an ANSI colour, the `F` of `%2F`, a
 * word such as `MY_`). A shape is told from prose by its prefix, its length and its structure instead:
 * - GitHub (`ghp_`…), `github_pat_`, Slack (`xoxb-`…, `xapp-`), AWS (`AKIA`/`ASIA` and exactly 16 capitals or digits, then no letter or
 *   digit), Google (`AIza` and 35), GitLab (`glpat-`), npm (`npm_` and 36), Hugging Face (`hf_` and 34), Groq (`gsk_`), Stripe
 *   (`sk_live_`, `rk_live_`), and the OpenAI, Anthropic and OpenRouter families with their prefix (`sk-proj-`, `sk-svcacct-`,
 *   `sk-admin-`, `sk-ant-`, `sk-or-v1-`, `sk-None-`); a fixed length ends where a letter or digit would go on (a 40-character SHA, a UUID
 *   or an integrity hash is not one);
 * - Kinbot's own access keys (`kk_`, 12 hex, `_` and 43);
 * - `sk-` and exactly 48 letters and digits (OpenAI, legacy), or 32 lowercase hex (DeepSeek), then none (so
 *   `sk-learn-pipeline-transformer-mixin` is a name);
 * - a JWT: `eyJ…` `.` `eyJ…` `.` signature. Its header may not hold another `eyJ`, which is what lets every start fail in one step
 *   (`"eyJ".repeat(n)` stays linear), and the payload is JSON, which is base64 for `{"`, so it starts `eyJ` too;
 * - a `Bearer` value that has a digit in it (so `Bearer authentication_middleware_component` is a sentence);
 * - a PEM private key's header, its label bounded (`BEGIN`, up to five words of 20, `PRIVATE KEY`), so no text can make it slow.
 * Not covered, and written in docs/design/ISOLATION.md: bare AWS secret keys, Stripe `_test_` keys, a JWT whose payload doesn't start
 * `eyJ`, an `sk-` key of any other length, and a prefix written with `\u` escapes that nothing can produce today.
 */
const TOKEN_SHAPES = [
  String.raw`gh[pousr]_[A-Za-z0-9]{36,255}`,
  String.raw`github_pat_${TOKEN}{20,2048}`,
  String.raw`AKIA[0-9A-Z]{16}(?![A-Za-z0-9])`,
  String.raw`ASIA[0-9A-Z]{16}(?![A-Za-z0-9])`,
  String.raw`xox[abposr]-[A-Za-z0-9-]{10,2048}`,
  String.raw`xapp-[0-9]-[A-Za-z0-9-]{10,2048}`,
  String.raw`sk-(?:proj|svcacct|admin|ant)-${TOKEN}{20,2048}`,
  String.raw`sk-(?:or-v1|None)-${TOKEN}{20,2048}`,
  String.raw`sk-[A-Za-z0-9]{48}(?![A-Za-z0-9_-])`,
  String.raw`sk-[0-9a-f]{32}(?![A-Za-z0-9])`,
  String.raw`gsk_[A-Za-z0-9]{20,255}`,
  String.raw`AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])`,
  String.raw`hf_[A-Za-z0-9]{34}(?![A-Za-z0-9])`,
  String.raw`glpat-${TOKEN}{20,255}`,
  String.raw`npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])`,
  String.raw`kk_[0-9a-f]{12}_${TOKEN}{43}`,
  String.raw`[sr]k_live_[A-Za-z0-9]{24,255}`,
  String.raw`eyJ(?:(?!eyJ)${TOKEN}){8,512}\.eyJ${TOKEN}{8,4096}\.${TOKEN}{8,4096}`,
  String.raw`Bearer[ \t]{1,16}(?=[A-Za-z0-9._~+/-]{0,200}\d)[A-Za-z0-9._~+/-]{20,2048}`,
];

/**
 * What a frame or a page must hold before it is read for secrets: the beginnings of the shapes above, as plain text, and a `\u00`
 * escape of a printable character (JSON writes none today; a decoded string would show it). A cheap test and nothing more: JSON writes
 * a newline as `\n`, so the real check runs on the decoded strings (`createMasker`), never on the raw text.
 */
export const SHAPE_PREFILTER =
  /gh[pousr]_|github_pat_|AKIA|ASIA|xox[abposr]-|xapp-|sk-|gsk_|AIza|hf_|glpat-|npm_|kk_|[sr]k_live_|eyJ|Bearer|-----BEGIN|\\u00[2-7]/u;

/** The source every matcher below is built from. */
export const SECRET_SHAPE_SOURCE = `${PRIVATE_KEY}|(?:${TOKEN_SHAPES.join("|")})`;

/** A private key block as text: header, body and footer (or the rest of the text when the footer was cut off). */
export const PRIVATE_KEY_BLOCK_SOURCE = String.raw`-----BEGIN (?:[A-Z0-9]{1,20} ){0,5}PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]{1,20} ){0,5}PRIVATE KEY-----|$)`;

/** Whether `value` holds something shaped like a credential. */
export const hasSecretShape = (value: string) => new RegExp(SECRET_SHAPE_SOURCE, "u").test(value);

/** A global matcher, one per use (a global regex keeps its position between calls). */
export const secretShapePattern = () => new RegExp(SECRET_SHAPE_SOURCE, "gu");
export const privateKeyBlockPattern = () => new RegExp(PRIVATE_KEY_BLOCK_SOURCE, "gu");

/**
 * (#179) How each shape above starts, and what may follow its start while the token is still arriving: `rest` matches every beginning
 * of what may come after `opener` (anchored at both ends). A streamed reply's tail that is a beginning of one of these, or of an
 * opener itself, is held back until it can no longer be a secret (`createMasker().pendingStart`). A test checks every shape's
 * samples against it at every cut, so a shape added above without a line here fails there.
 */
const ALNUM = "[A-Za-z0-9]";
const TOKENS = "[A-Za-z0-9_-]";
/** `rest` for a fixed or bounded body: up to `max` characters of `body`. */
const body = (chars: string, max: number) => new RegExp(`^${chars}{0,${max}}$`, "u");
/** Every beginning of `literal` followed by `then` (a beginning of what comes after it). */
const partial = (literal: string, then: string) =>
  [...literal].reduceRight((inner, char) => `${char.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?:${inner})?`, then);
export const STREAM_OPENERS: readonly { openers: readonly string[]; rest: RegExp; max: number }[] = [
  { openers: ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"], rest: body(ALNUM, 255), max: 255 },
  { openers: ["github_pat_"], rest: body(TOKENS, 2048), max: 2048 },
  { openers: ["AKIA", "ASIA"], rest: body("[0-9A-Z]", 16), max: 16 },
  { openers: ["xoxa-", "xoxb-", "xoxp-", "xoxo-", "xoxs-", "xoxr-"], rest: body("[A-Za-z0-9-]", 2048), max: 2048 },
  { openers: ["xapp-"], rest: /^(?:[0-9](?:-[A-Za-z0-9-]{0,2048})?)?$/u, max: 2050 },
  {
    openers: ["sk-"],
    rest: new RegExp(
      `^(?:${ALNUM}{0,48}|(?:proj|svcacct|admin|ant|None)-${TOKENS}{0,2048}|${partial("or-v1-", `${TOKENS}{0,2048}`)})$`,
      "u",
    ),
    max: 2060,
  },
  { openers: ["gsk_"], rest: body(ALNUM, 255), max: 255 },
  { openers: ["AIza"], rest: body("[0-9A-Za-z_-]", 35), max: 35 },
  { openers: ["hf_"], rest: body(ALNUM, 34), max: 34 },
  { openers: ["glpat-"], rest: body(TOKENS, 255), max: 255 },
  { openers: ["npm_"], rest: body(ALNUM, 36), max: 36 },
  { openers: ["sk_live_", "rk_live_"], rest: body(ALNUM, 255), max: 255 },
  {
    openers: ["eyJ"],
    rest: new RegExp(`^${TOKENS}{0,512}(?:${partial(".eyJ", `${TOKENS}{0,4096}(?:\\.${TOKENS}{0,4096})?`)})?$`, "u"),
    max: 8720,
  },
  { openers: ["Bearer"], rest: /^[ \t]{0,16}$|^[ \t]{1,16}[A-Za-z0-9._~+/-]{1,2048}$/u, max: 2064 },
  // A key's header; once the header is whole, the block runs to its footer (`PRIVATE_KEY_BLOCK_SOURCE`, which the mask holds while
  // it reaches the end of the text).
  { openers: ["-----BEGIN"], rest: /^(?: [A-Z0-9 ]{0,140}-{0,5})?$/u, max: 150 },
];
