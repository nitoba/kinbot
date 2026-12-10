// the routes behind Settings › Isolation › "Replace the keys a bot could have copied".
//   GET  /api/isolation/rotation -> { available, reason?, blocked, recovered, running, pending, items, last, staleBots, passwordSet, passwordInEnv }
//   POST /api/isolation/rotation -> { outcome, reveal?, ...the same }   one run; the result is in `outcome.result`
//                                   (done | rolled-back | failed), always 200. 409 when it can't start: no isolation, busy, other
//                                   computers that sync this one (`has-peers`), or a bot session running outside the sandbox
//                                   (`running-sessions`); `blocked` in the answer says which, with the words for the page.
// The new webhook key is in `reveal`, once, in the answer of the run that made it. It is kept nowhere Kinbot can show it again.
import type { IncomingMessage, ServerResponse } from "node:http";
import { T3_NOTE, type Outcome, type Step } from "./rotate-keys.mts";

export type RotationFacts = {
  /** What the vault holds, and how many bots there are: only counts. */
  vaultItems: number;
  bots: number;
  /** "set": Kinbot can replace it. "outside": it is set where Kinbot can't write it. "none": there isn't one. */
  botKey: "set" | "outside";
  webhook: "set" | "outside" | "none";
  t3TokenFile: string;
  /** The Kinbot password is set by `BOT_PASSWORD` (`.env`, or `secrets.env` in the keys' folder), not in the app. */
  passwordInEnv: boolean;
  /** How many other computers this one syncs its vault with (a cluster). */
  peers: number;
  /** The bots with an agent session (Claude Code, Codex, ...) running outside the sandbox, one row per bot and kind. */
  sessions: BlockedSession[];
};

/** `own`: the owner started it (no T3 Code above it), so closing it is theirs; else it is a bot's chat thread. */
export type BlockedSession = { slug: string; name: string; program: string; cwd: string; own: boolean };

/** Why the step can't run now, and what to do. */
export type Block =
  { kind: "peers"; peers: number; message: string } | { kind: "sessions"; bots: BlockedSession[]; message: string };

const PROGRAM_NAMES: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  kiro: "Kiro",
  "cursor-agent": "Cursor",
  antigravity: "Antigravity",
};
const programName = (program: string) => PROGRAM_NAMES[program] ?? program;

const list = (names: string[]) =>
  names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What stops the step, or null. Cheap: the gateway asks it for the page and again inside the lock, right before it runs. */
export function blockOf(facts: Pick<RotationFacts, "peers" | "sessions">): Block | null {
  if (facts.peers > 0)
    return {
      kind: "peers",
      peers: facts.peers,
      message: `Replace the keys on a single computer: this one syncs with ${facts.peers} ${facts.peers === 1 ? "other" : "others"}. The new vault key doesn't travel to them, so the vault that syncs back would stop opening. Remove the other computers from this cluster first, then try again.`,
    };
  if (facts.sessions.length) {
    const managed = facts.sessions.filter((session) => !session.own);
    const own = facts.sessions.filter((session) => session.own);
    const parts: string[] = [];
    if (managed.length) {
      const many = new Set(managed.map((session) => session.slug)).size > 1;
      const names = [...new Set(managed.map((session) => session.name))];
      const programs = [...new Set(managed.map((session) => programName(session.program)))];
      parts.push(
        `${list(names)} ${many ? "have" : "has"} an agent session (${list(programs)}) that started before isolation and still runs without the sandbox, so it could read the new keys. Restart ${many ? "their chat threads" : "its chat thread"} in T3 Code, then try again. A thread that is working right now finishes its turn first: Kinbot never stops one.`,
      );
    }
    for (const session of own)
      parts.push(
        `A session you started yourself (${programName(session.program)}) in ${session.cwd}, in ${session.name}'s folder, is running without the sandbox: close it, then try again.`,
      );
    return { kind: "sessions", bots: facts.sessions, message: parts.join(" ") };
  }
  return null;
}

/** The refusal `rotate` throws for a block, so the route answers 409 with the words. */
export const refusal = (block: Block) =>
  Object.assign(new Error(block.message), {
    status: 409,
    code: block.kind === "peers" ? "has-peers" : "running-sessions",
  });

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
        ? "Kinbot can't tell whether a bot copied it. Set BOT_PASSWORD to a new one in the .env file (add the line if it isn't there), then restart Kinbot."
        : "Kinbot can't tell whether a bot copied it, so change it yourself. Changing it signs out your other devices.",
      replace: false,
    },
  ];
}

/** The steps a run reports, with the reasons for what Kinbot couldn't replace. */
export function describeSteps(steps: Step[], facts: RotationFacts): Step[] {
  return steps.map((step) => {
    if (step.id === "t3") return { ...step, detail: T3_NOTE(facts.t3TokenFile) };
    if (step.id === "bots" && step.state === "skipped")
      return {
        ...step,
        detail:
          facts.botKey === "outside"
            ? "BOT_MCP_TOKEN is set outside Kinbot's settings file, so Kinbot can't replace it."
            : "Kinbot couldn't find where the bots' key is kept, so nothing was replaced.",
      };
    if (step.id === "webhook" && step.state === "skipped")
      return {
        ...step,
        detail:
          facts.webhook === "none"
            ? "No webhook key is set up, so there is nothing to replace."
            : facts.webhook === "outside"
              ? "KINBOT_WEBHOOK_TOKEN is set outside Kinbot's settings file, so Kinbot can't replace it."
              : "A webhook key is set up, but Kinbot couldn't find it in the .env file, so it wasn't replaced.",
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
  takeRecovered,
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
  /**
   * A replacement that a restart finished, which nobody saw end: when it was, and its new webhook key. Taken once: asking again
   * answers null, so the key is shown one time, here, with `no-store`.
   */
  takeRecovered: () => Promise<{ at: string; webhookToken?: string } | null>;
  passwordSet: () => Promise<boolean>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | string[]>) => void;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  let running = false;
  const state = async () => {
    const [known, saved, stuck, hasPassword] = await Promise.all([facts(), last(), pending(), passwordSet()]);
    const recovered = await takeRecovered();
    const on = enabled();
    return {
      available: on,
      ...(on
        ? {}
        : {
            reason:
              'Turn on "Isolate bots from Kinbot\'s secrets" first. While it is off, a bot could copy the new keys too.',
          }),
      blocked: on ? blockOf(known) : null,
      running,
      pending: stuck,
      items: offerItems(known),
      last: saved ? { ...saved, steps: describeSteps(saved.steps, known) } : null,
      staleBots: staleBots(),
      recovered,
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
        let ran;
        try {
          ran = await rotate();
        } catch (error) {
          // A refusal the gateway found inside the lock (isolation turned off meanwhile, a peer, a running session).
          const { status, code } = error as { status?: number; code?: string };
          if (status !== 409 || !code) throw error;
          running = false;
          return (send(res, 409, { ...(await state()), error: (error as Error).message, code }, noStore), true);
        }
        const { outcome, reveal } = ran;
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
