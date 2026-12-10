// What a helper's own conversation holds in the `helpers` fixture, so every state of its panel can be seen (board "37 · Helpers · Panel"):
// the request, the steps (a search, a page, a command, files), and the text it is writing. All invented; the numbers are the fixture's.
import type { FixtureItem } from "./fixture-scenarios.mts";

/** What a helper did, by name, in order; the panel says each in plain words. */
export type Move =
  | { kind: "web"; query: string; ago?: number; took?: number }
  | { kind: "page"; url: string; ago?: number; took?: number; failed?: string }
  | { kind: "command"; command: string; output?: string; ago?: number; took?: number; failed?: string }
  | { kind: "edit"; path: string; added: number; removed: number; created?: boolean; ago?: number };

export type Work = {
  prompt?: string;
  moves?: Move[];
  /** The text it is writing right now. */
  writing?: string;
  /** The answer, when it ended. */
  answer?: string;
};

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

/** A price-comparison helper does these few things, each on the provider it was called for. */
export const pricesOf = (id: string): Move[] => [
  { kind: "web", query: `${id} dedicado preço`, ago: 30, took: 2 },
  { kind: "page", url: `https://${id}.com/pricing`, ago: 27, took: 4 },
  {
    kind: "command",
    command: `curl -s api.${id}.com/v4/types`,
    output: "g6-dedicated-4  4 CPU  8 GB  $36\ng6-dedicated-8  8 CPU  16 GB  $72",
    ago: 22,
    took: 3,
  },
];

/** What each helper was asked: its own job, by its name, so a helper never shows another's request. */
export const askedOf = (title: string): string =>
  ["Hetzner", "DigitalOcean", "Vultr", "Linode"].includes(title)
    ? `Compare o plano dedicado de ${title} com o nosso plano atual: 4 processadores, 8 GB e 160 GB de disco. Diga os extras pagos.`
    : `Revise "${title}" e diga em uma frase o que encontrou.`;

/** The items of a helper's conversation, in order. `at` is how many seconds ago it started. */
export function workItems(childId: string, runId: string, at: number, work: Work, ended: boolean): FixtureItem[] {
  const out: FixtureItem[] = [];
  let ordinal = 0;
  const base = (type: string, ago_: number, extra: Record<string, unknown>) => {
    ordinal += 1;
    out.push({
      id: `${childId}-w${ordinal}`,
      threadId: childId,
      ordinal,
      type,
      runId,
      status: "completed",
      title: null,
      startedAt: ago(ago_),
      completedAt: ago(Math.max(0, ago_ - 1)),
      updatedAt: ago(Math.max(0, ago_ - 1)),
      parentItemId: null,
      ...extra,
    } as unknown as FixtureItem);
  };
  if (work.prompt)
    base("user_message", at, {
      messageId: `${childId}-wm`,
      createdBy: "user",
      creationSource: "web",
      attachments: [],
      text: work.prompt,
    });
  for (const move of work.moves ?? []) {
    const when = Math.min(at, move.ago ?? at - 2);
    if (move.kind === "web")
      base("web_search", when, {
        query: move.query,
        results: [],
        completedAt: ago(Math.max(0, when - (move.took ?? 2))),
      });
    else if (move.kind === "page")
      base("web_search", when, {
        patterns: [move.url],
        results: [],
        status: move.failed ? "failed" : "completed",
        failure: move.failed ? { message: move.failed } : undefined,
        completedAt: ago(Math.max(0, when - (move.took ?? 4))),
      });
    else if (move.kind === "command")
      base("command_execution", when, {
        input: move.command,
        output: move.output ?? "",
        exitCode: move.failed ? 7 : 0,
        status: move.failed ? "failed" : "completed",
        failure: move.failed ? { message: move.failed } : undefined,
        completedAt: ago(Math.max(0, when - (move.took ?? 3))),
      });
    else
      base("file_change", when, {
        fileName: move.path,
        additions: move.added,
        deletions: move.removed,
        changes: move.created ? [{ operation: "add" }] : undefined,
        newStr: move.created ? "Linode dedicado: US$ 36 por mês\n" : undefined,
        diffStr: move.created ? "" : "@@ -1 +1 @@\n-US$ 30\n+US$ 36",
      });
  }
  if (work.writing && !ended)
    base("assistant_message", 3, {
      messageId: `${childId}-wa`,
      text: work.writing,
      streaming: true,
      status: "running",
      completedAt: null,
    });
  else if (work.answer)
    base("assistant_message", 2, { messageId: `${childId}-wa`, text: work.answer, streaming: false });
  return out;
}
