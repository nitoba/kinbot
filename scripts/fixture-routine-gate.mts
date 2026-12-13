// (#296, #299) What the routines scenario's gateway remembers of routine checks and of this computer's nights, kept the way
// the gateway keeps them (<appDir>/routine-checks.json, awake-journal.json). The Daily brief has a check Atlas wrote: one run
// it let go with news, one where it failed and the run went anyway, two it held ("Nothing new"); its run six days ago started
// 12 minutes late because the internet was down. The computer sleeps from about 2:05 to 7:10 most nights, so the digest's
// missed run, 3 hours ago, says it was asleep then; the sweep missed one afternoon while the computer was off, which makes Health's notice.
import { writeFile } from "node:fs/promises";
import path from "node:path";

/** A day on this machine's clock (T3's zone in the fixture), `days` from today, at a time. */
const atLocal = (days: number, timeOfDay: string) => {
  const [hour, minute] = timeOfDay.split(":").map(Number);
  const at = new Date();
  at.setDate(at.getDate() + days);
  at.setHours(hour!, minute!, 0, 0);
  return at;
};
const iso = (days: number, time: string) => atLocal(days, time).toISOString();

export async function seedRoutineGate(appDir: string, locale: "en" | "pt" = "en"): Promise<void> {
  const pt = locale === "pt";
  const brief = "routine-brief";
  const entry = (back: number, outcome: string, extra: Record<string, string> = {}) => ({
    taskId: brief,
    slot: iso(-back, "07:30"),
    at: new Date(atLocal(-back, "07:30").getTime() - 90_000).toISOString(),
    outcome,
    ...extra,
  });
  await writeFile(
    path.join(appDir, "routine-checks.json"),
    JSON.stringify({
      version: 1,
      checks: {
        [brief]: {
          bot: "alpha",
          says: pt
            ? "Tem e-mail novo na caixa de entrada ou evento novo na agenda desde a última vez?"
            : "Is there new email in the inbox or a new calendar event since last time?",
          script: "echo '{\"new\": true}'",
          on: true,
          at: iso(-9, "18:00"),
        },
      },
      holds: {},
      log: [
        entry(5, "nothing-new"),
        entry(4, "nothing-new", { summary: pt ? "Nenhum e-mail novo" : "No new email" }),
        entry(2, "failed", { error: "no answer" }),
        entry(1, "new", { summary: pt ? "3 e-mails novos, 1 evento" : "3 new emails, 1 event" }),
      ],
    }) + "\n",
  );
  const spans: Array<{ kind: string; from: string; to: string }> = [];
  // Asleep most nights; the night before today too, past the digest's 6:30.
  for (const back of [0, 1, 2, 3, 4, 5, 6])
    spans.push({ kind: "asleep", from: iso(-back, "02:05"), to: iso(-back, "07:10") });
  // The digest's time passed 3 hours ago (fixture-scenarios.mts) while the computer slept.
  const digest = Date.now() - 3 * 3_600_000;
  spans.push({
    kind: "asleep",
    from: new Date(digest - 40 * 60_000).toISOString(),
    to: new Date(digest + 25 * 60_000).toISOString(),
  });
  spans.push({ kind: "offline", from: iso(-6, "07:24"), to: iso(-6, "07:41") }); // the brief waited for the internet
  spans.push({ kind: "off", from: iso(-2, "15:20"), to: iso(-2, "17:05") }); // the sweep's missed afternoon
  await writeFile(
    path.join(appDir, "awake-journal.json"),
    JSON.stringify({ version: 1, beat: new Date().toISOString(), spans }) + "\n",
  );
  // The sweep's missed afternoon, as the history found it then (the gateway moves the file into its database at start).
  await writeFile(
    path.join(appDir, "routine-history.json"),
    JSON.stringify({
      version: 1,
      observingSince: iso(-30, "00:00"),
      rows: [
        {
          id: "seed-missed-sweep",
          taskId: "routine-sweep",
          at: iso(-2, "16:00"),
          status: "missed",
          trigger: "scheduled",
          threadId: null,
          runId: null,
          source: "reconcile",
        },
      ],
    }) + "\n",
  );
}
