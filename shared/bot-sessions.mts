// (#160) What the gateway and the page say of a bot session that runs with another isolation setup than the one now.

/**
 *  - `open`: outside the sandbox, while isolation is on.
 *  - `never`: outside it too, and it would be again: what it runs on isn't something Kinbot isolates.
 *  - `older`: in the sandbox, with an earlier version of what it hides.
 *  - `unrecognized`: in the sandbox, which didn't take it for this bot's, so it hides less.
 *  - `writable`: people read or write the conversation, and it can still change what the bot obeys later; `read-only`: it can't, and the
 *    conversation is the owner's alone.
 *  - `containers`: it reaches Podman and Docker, which this bot may not use; `no-containers`: the other way around.
 *  - `still-isolated`: in the sandbox, while isolation is off.
 */
export type SessionReason =
  | "open"
  | "never"
  | "older"
  | "unrecognized"
  | "writable"
  | "read-only"
  | "containers"
  | "no-containers"
  | "still-isolated";

export type RunningSession = {
  /** Null when Kinbot can't tell which conversation it answers: there is then nothing to restart. */
  threadId: string | null;
  slug: string;
  /** The bot's name. */
  name: string;
  /** The conversation's title in T3. */
  title: string;
  kind: "chat" | "room" | "helper";
  reason: SessionReason;
  /** "claude", "codex", ... */
  program: string;
  /** What it is doing, which a restart cuts short: an answer, something it waits for the owner on, commands or agents of its own. */
  work: { turn: boolean; asking: boolean; background: boolean } | null;
};

/** `checked` is false when T3 or the computer's process table didn't answer, or shows no T3: the list then says nothing, good or bad. */
export type SessionsAnswer = { checked: boolean; sessions: RunningSession[] };

/**
 * `ended`: the next message starts it again. `ending`: T3 took it, and the process isn't gone yet. `busy`: it is working and wasn't
 * confirmed. `gone`: it had already ended or restarted. `failed`: nothing was ended.
 */
export type RestartOutcome = "ended" | "ending" | "busy" | "gone" | "failed";
