// "Is this gateway really working?", asked of the gateway itself: GET /api/health/ready on this machine only. The
// plain /api/health says the process is up and which version it is; this one also looks at what an update can
// break: the link to T3 Code, and reading the Bots' threads through it. The updater asks it after a switch, and
// before one (a gateway that was already unwell is not blamed on the update).
import { botThreads, type BotRef, type BotThread } from "./auto-update.mts";

export type Readiness = {
  /** The three checks below all passed. */
  ok: boolean;
  version: string;
  t3: { connected: boolean; version: string | null };
  /** `listed` is how many threads the first Bot has in T3; null when it couldn't be read or there are no Bots. */
  bots: { total: number; checked: string | null; listed: number | null };
  /** One sentence for each check that failed, naming what is wrong. */
  problems: string[];
};

export type ReadinessDeps = {
  version: string;
  /** T3's server config, which names its version. Rejects when T3 doesn't answer. */
  t3Config: () => Promise<{ environment?: { serverVersion?: unknown } } | null | undefined>;
  threads: () => Promise<BotThread[]>;
  bots: () => Promise<(BotRef & { slug: string })[]>;
};

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function checkReadiness({ version, t3Config, threads, bots }: ReadinessDeps): Promise<Readiness> {
  const problems: string[] = [];
  const t3: Readiness["t3"] = { connected: false, version: null };
  try {
    const config = await t3Config();
    const served = config?.environment?.serverVersion;
    t3.connected = true;
    t3.version = typeof served === "string" ? served : null;
  } catch (error) {
    problems.push(`it can't reach T3 Code (${why(error)})`);
  }
  let roster: Awaited<ReturnType<ReadinessDeps["bots"]>> = [];
  const summary: Readiness["bots"] = { total: 0, checked: null, listed: null };
  try {
    roster = await bots();
    summary.total = roster.length;
  } catch (error) {
    problems.push(`it can't read the Bots (${why(error)})`);
  }
  // The thread list is T3's; asking it is the proof a Bot can see its conversations. With no Bots there is nothing to list.
  if (t3.connected) {
    try {
      const all = await threads();
      const first = roster[0];
      if (first) {
        summary.checked = first.slug;
        summary.listed = botThreads(all, [first]).length;
      }
    } catch (error) {
      problems.push(
        `${roster[0] ? `${roster[0].slug} can't list its threads` : "it can't list threads"} (${why(error)})`,
      );
    }
  }
  return { ok: problems.length === 0, version, t3, bots: summary, problems };
}
