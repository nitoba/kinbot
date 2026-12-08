// fork: what every way of adding an MCP server ends with (issue #82, part 2): check each server the way the editor's Verify does (a real
// handshake, in plain words when it fails), save the ones that work, and make them on for the bots chosen. A server that fails the check
// stops the run with the reason and "Add anyway", because a server that is offline or needs a sign-in is still the person's to add.
// Import is the one that saves first (the gateway holds the secrets it copies, so the browser has none to test with) and checks after.
import { useCallback, useEffect, useRef, useState } from "react";
import { applyBots, type BotsChoice, type Target } from "../../lib/fork/connectorsAdd";
import { asInput, mcpApi, notifyMcpChange, type McpServerInput } from "../../lib/mcp";

export type Pending = { name: string; input: McpServerInput };
/** How a server came out: it answered (`works`, with its tools), it needs a sign-in, the check failed, or it was only saved. */
export type Outcome = {
  name: string;
  status: "works" | "sign-in" | "failed" | "saved" | "not-saved";
  detail: string;
};
export type AdderState =
  | { kind: "idle" }
  | { kind: "working"; step: "verifying" | "saving"; name: string; index: number; total: number }
  | { kind: "review"; outcomes: Outcome[]; pending: Pending[] }
  | { kind: "done"; outcomes: Outcome[] };

const words = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;
const toolsLine = (count: number) => (count === 1 ? "1 tool" : `${count} tools`);

/** One server's check, as an outcome. A server that is off isn't started. */
export async function check(entry: Pending, environmentId?: string): Promise<Outcome> {
  if (entry.input.enabled === false)
    return { name: entry.name, status: "saved", detail: "Added off, so it wasn't started." };
  try {
    const result = await mcpApi.verify(entry.name, entry.input, undefined, environmentId);
    if (result.status === "auth-required")
      return {
        name: entry.name,
        status: "sign-in",
        detail: result.message ?? "It is reachable, but a bot can't use it until someone signs in.",
      };
    if (result.status === "skipped")
      return { name: entry.name, status: "saved", detail: result.message ?? "It wasn't checked." };
    return { name: entry.name, status: "works", detail: `Works · ${toolsLine(result.toolCount)}` };
  } catch (error) {
    return { name: entry.name, status: "failed", detail: words(error, "Couldn't start it.") };
  }
}

export function useAdder({
  environmentId,
  targets,
  onAdded,
}: {
  environmentId?: string;
  targets: readonly Target[];
  onAdded: (names: string[]) => void;
}) {
  const [state, setState] = useState<AdderState>({ kind: "idle" });
  const alive = useRef(true);
  const latest = useRef(0);
  // A dialog that closes mid-run leaves nothing to update.
  const leave = useCallback(() => {
    alive.current = false;
    latest.current++;
  }, []);
  useEffect(() => {
    alive.current = true;
    return leave;
  }, [leave]);
  const cancel = useCallback(() => {
    latest.current++;
    setState({ kind: "idle" });
  }, []);
  const set = (next: AdderState, run: number) => {
    if (alive.current && latest.current === run) setState(next);
  };

  /** Saves each entry, then applies the bots. Entries that don't save are reported, never lost. */
  const save = async (entries: Pending[], choice: BotsChoice, checked: Outcome[], run: number) => {
    const outcomes: Outcome[] = [...checked];
    const added: string[] = [];
    for (const [index, entry] of entries.entries()) {
      set({ kind: "working", step: "saving", name: entry.name, index, total: entries.length }, run);
      const at = outcomes.findIndex((outcome) => outcome.name === entry.name);
      try {
        await mcpApi.save(entry.name, entry.input, environmentId);
        if (choice.mode !== "all") await applyBots(entry.name, choice, targets, environmentId);
        added.push(entry.name);
      } catch (error) {
        const failed: Outcome = { name: entry.name, status: "not-saved", detail: words(error, "Couldn't save it.") };
        if (at >= 0) outcomes[at] = failed;
        else outcomes.push(failed);
      }
    }
    if (added.length) {
      notifyMcpChange();
      onAdded(added);
    }
    set({ kind: "done", outcomes }, run);
  };

  /** Checks, and saves when every server answers (or `force`). */
  const run = async (entries: Pending[], choice: BotsChoice, { force = false, known = [] as Outcome[] } = {}) => {
    const mine = ++latest.current;
    const outcomes: Outcome[] = [];
    for (const [index, entry] of entries.entries()) {
      set({ kind: "working", step: "verifying", name: entry.name, index, total: entries.length }, mine);
      outcomes.push(known.find((outcome) => outcome.name === entry.name) ?? (await check(entry, environmentId)));
    }
    if (latest.current !== mine) return;
    if (!force && outcomes.some((outcome) => outcome.status === "failed")) {
      set({ kind: "review", outcomes, pending: entries }, mine);
      return;
    }
    await save(entries, choice, outcomes, mine);
  };

  /** Import saved the servers already: check them now, with the secrets T3 holds. */
  const verifySaved = async (names: string[], leftOut: Record<string, string[]> = {}, extra: Outcome[] = []) => {
    const mine = ++latest.current;
    const list = await mcpApi.list(environmentId);
    const outcomes: Outcome[] = [];
    for (const [index, name] of names.entries()) {
      set({ kind: "working", step: "verifying", name, index, total: names.length }, mine);
      const server = list.servers[name];
      if (!server) {
        outcomes.push({ name, status: "not-saved", detail: "It isn't in the list after saving." });
        continue;
      }
      const result = await check({ name, input: asInput(server) }, environmentId);
      const missing = leftOut[name]?.length
        ? ` Add ${leftOut[name]!.join(", ")} in its settings: the key wasn't copied.`
        : "";
      // A key that wasn't copied makes a failed start expected: say what is missing before what the server said.
      outcomes.push(
        result.status === "failed" && missing
          ? { ...result, detail: `${missing.trim()} (${result.detail})` }
          : { ...result, detail: result.detail + (result.status === "works" ? missing : "") },
      );
    }
    set({ kind: "done", outcomes: [...extra, ...outcomes] }, mine);
  };

  return {
    state,
    run,
    verifySaved,
    cancel,
    /** From the review: add everything anyway (the failed ones are saved too). */
    forceAll: (choice: BotsChoice) => {
      if (state.kind === "review") void run(state.pending, choice, { force: true, known: state.outcomes });
    },
  };
}
