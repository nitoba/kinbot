// fork (#165): the routes behind Settings › Isolation › "Replace the keys a bot could have copied".
//   GET  /api/isolation/rotation -> { available, reason?, running, pending, items, last, staleBots, passwordSet, passwordInEnv }
//   POST /api/isolation/rotation -> { outcome, reveal?, ...the same }   one run; the result is in `outcome.result`
//                                   (done | rolled-back | failed), always 200. 409 when it can't start: no isolation, or busy.
// The new webhook key is in `reveal`, once, in the answer of the run that made it. It is kept nowhere Kinbot can show it again.
import type { IncomingMessage, ServerResponse } from "node:http";
import { T3_NOTE, type Outcome, type Step } from "./fork-rotate-keys.mts";

export type RotationFacts = {
  /** What the vault holds, and how many bots there are: only counts. */
  vaultItems: number;
  bots: number;
  /** "set": Kinbot can replace it. "outside": it is set where Kinbot can't write it. "none": there isn't one. */
  botKey: "set" | "outside";
  webhook: "set" | "outside" | "none";
  t3TokenFile: string;
  /** The Kinbot password is set by `BOT_PASSWORD` in `.env`, not in the app. */
  passwordInEnv: boolean;
};

export type OfferItem = {
  id: "vault" | "bots" | "webhook" | "t3" | "password";
  label: string;
  note: string;
  replace: boolean;
};

/** What the step offers, in the words the page shows. */
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function offerItems(facts: RotationFacts): OfferItem[] {
  return [
    {
      id: "vault",
      label: "The vault key",
      note: facts.vaultItems
        ? `The ${plural(facts.vaultItems, "saved login or contact", "saved logins and contacts")} in your vault are locked again with a new key. What's in them doesn't change.`
        : "Your vault is locked again with a new key. It has nothing saved yet.",
      replace: true,
    },
    {
      id: "bots",
      label: "The keys bots use for Kinbot's tools",
      note:
        facts.botKey === "outside"
          ? "BOT_MCP_TOKEN is set outside Kinbot's settings file, so Kinbot can't replace it. Take it out of the service's settings and Kinbot makes its own."
          : `${plural(facts.bots, "bot gets", "bots get")} a new key. A bot that is running keeps the old one until its chat thread restarts, and Kinbot names it here until then.`,
      replace: facts.botKey === "set",
    },
    {
      id: "webhook",
      label: "The webhook key",
      note:
        facts.webhook === "set"
          ? "Gets a new value, shown once when it's done. Anything that starts your routines with the old one needs the new one."
          : facts.webhook === "outside"
            ? "KINBOT_WEBHOOK_TOKEN is set outside Kinbot's settings file, so Kinbot can't replace it. Change it where it's set."
            : "No webhook key is set up, so there is nothing to replace.",
      replace: facts.webhook === "set",
    },
    { id: "t3", label: "T3 Code's key", note: T3_NOTE(facts.t3TokenFile), replace: false },
    {
      id: "password",
      label: "Your Kinbot password",
      note: facts.passwordInEnv
        ? "Kinbot can't tell whether a bot copied it. Change BOT_PASSWORD in the .env file, then restart Kinbot."
        : "Kinbot can't tell whether a bot copied it, so change it yourself. Changing it signs out your other devices.",
      replace: false,
    },
  ];
}

/** The steps a run reports, with the reasons for what Kinbot couldn't replace. */
export function describeSteps(steps: Step[], facts: RotationFacts): Step[] {
  return steps.map((step) => {
    if (step.id === "t3") return { ...step, detail: T3_NOTE(facts.t3TokenFile) };
    if (step.id === "bots" && step.state === "skipped" && facts.botKey === "outside")
      return { ...step, detail: "BOT_MCP_TOKEN is set outside Kinbot's settings file, so Kinbot can't replace it." };
    if (step.id === "webhook" && step.state === "skipped" && facts.webhook === "outside")
      return {
        ...step,
        detail: "KINBOT_WEBHOOK_TOKEN is set outside Kinbot's settings file, so Kinbot can't replace it.",
      };
    return step;
  });
}

export function createRotationRoutes({
  enabled,
  facts,
  rotate,
  last,
  pending,
  staleBots,
  passwordSet,
  send,
  requireJson,
  checkOrigin,
}: {
  /** Bots are isolated: replaced keys only protect from a bot that can no longer read the new ones. */
  enabled: () => boolean;
  facts: () => Promise<RotationFacts>;
  /** One run, with the gateway's own keys switched to the new ones. `reveal` is the new webhook key, for once. */
  rotate: () => Promise<{ outcome: Outcome; reveal?: { webhookToken?: string } }>;
  last: () => Promise<Outcome | null>;
  pending: () => Promise<boolean>;
  staleBots: () => string[];
  passwordSet: () => Promise<boolean>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | string[]>) => void;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  let running = false;
  const state = async () => {
    const [known, saved, stuck, hasPassword] = await Promise.all([facts(), last(), pending(), passwordSet()]);
    const on = enabled();
    return {
      available: on,
      ...(on
        ? {}
        : {
            reason:
              'Turn on "Isolate bots from Kinbot\'s secrets" first. While it is off, a bot could copy the new keys too.',
          }),
      running,
      pending: stuck,
      items: offerItems(known),
      last: saved ? { ...saved, steps: describeSteps(saved.steps, known) } : null,
      staleBots: staleBots(),
      passwordSet: hasPassword,
      passwordInEnv: known.passwordInEnv,
    };
  };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname !== "/api/isolation/rotation") return false;
      if (req.method === "GET") return (send(res, 200, await state(), noStore), true);
      if (req.method !== "POST") return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      if (!enabled())
        return (
          send(
            res,
            409,
            {
              ...(await state()),
              error: 'Turn on "Isolate bots from Kinbot\'s secrets" first.',
              code: "needs-isolation",
            },
            noStore,
          ),
          true
        );
      if (running)
        return (
          send(res, 409, { ...(await state()), error: "The keys are already being replaced.", code: "busy" }, noStore),
          true
        );
      running = true;
      try {
        const { outcome, reveal } = await rotate();
        const known = await facts();
        const shown = { ...outcome, steps: describeSteps(outcome.steps, known) };
        running = false;
        return (send(res, 200, { ...(await state()), outcome: shown, ...(reveal ? { reveal } : {}) }, noStore), true);
      } finally {
        running = false;
      }
    },
  };
}
