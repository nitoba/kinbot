// What a call may be for a person to be asked about it ("Acesso fino"), checked before anything else reads it. The gateway answers
// every bot and every page on one thread, so nothing there may take longer than these allow: past them the call isn't put up for
// approval, whatever its tool. They are far past what an ordinary call has; what a card can't show in full can't be approved.
export const CAPS = {
  /** Values, empty objects and lists included. */
  values: 2_000,
  /** Objects inside objects. */
  depth: 20,
  /** One name, and all of them. */
  name: 200,
  names: 100_000,
  /** All the text there is, an e-mail with its files included. */
  text: 9_000_000,
} as const;

/** Why a call isn't put up for approval, as the bot is told. */
export class CallRefused extends Error {}

export const tooBig = (what: string) =>
  new CallRefused(
    `This call is too big for a person to check: ${what}. Nothing ran. Make it smaller, or split it into several calls.`,
  );

/** Throws when a call is past the caps. One pass, that stops at the first thing too many. */
export function checkCaps(input: unknown): void {
  let values = 0;
  let names = 0;
  let text = 0;
  const left: { value: unknown; depth: number }[] = [{ value: input, depth: 0 }];
  while (left.length) {
    const { value, depth } = left.pop()!;
    if (typeof value === "string" && (text += value.length) > CAPS.text) throw tooBig("it has too much text");
    if (value === null || typeof value !== "object") {
      if (++values > CAPS.values) throw tooBig(`it has more than ${CAPS.values} values`);
      continue;
    }
    if (depth >= CAPS.depth) throw tooBig(`it has objects inside more than ${CAPS.depth} others`);
    const list = Array.isArray(value);
    const inside = list ? value : Object.keys(value);
    if (inside.length === 0) values++;
    if (values + left.length + inside.length > CAPS.values) throw tooBig(`it has more than ${CAPS.values} values`);
    for (const one of inside) {
      if (!list) {
        const name = one as string;
        if (name.length > CAPS.name || (names += name.length) > CAPS.names)
          throw tooBig("its field names are too long");
      }
      left.push({ value: list ? one : (value as Record<string, unknown>)[one as string], depth: depth + 1 });
    }
  }
}
