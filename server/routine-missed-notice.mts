// The push for a routine whose time passed and T3 never ran it (#58). The history finds the slot (routine-history.mts, from
// T3's own words) and calls this once; push.mts hands over what it owns: how to send, the bots, a routine's alert record and a
// bot's picture. A missed run is a failure that has no conversation, so it speaks like one: through the routine's "failed"
// alert, which is on unless the person turned it off, and with the routine's own tag, so a later notice about the same
// routine replaces it. A hidden or muted bot is the person's choice and stays quiet.
import { tr } from "./owner-language.mts";
import { effectiveAlerts, routineOwner, routinePlace, routineTag, type RoutineRecord } from "./routine-alerts.mts";

type Owner = {
  slug: string;
  name: string;
  hidden?: boolean;
  notifications?: boolean;
  mainThreadId: string | null;
  projectId?: string | null;
  adopted?: boolean;
  memoryTidyRoutineId?: string;
};
type MissedTask = {
  id: string;
  title: string;
  projectId?: string | null;
  threadId?: string | null;
  threadMode?: string | null;
};

export function createMissedNotice({
  send,
  bots,
  alerts,
  identity,
  log = () => {},
}: {
  send: (payload: Record<string, unknown>) => Promise<unknown>;
  bots: () => Promise<Owner[]>;
  /** Without it (no routine records) a routine has nobody to speak for it. */
  alerts?: (taskId: string) => Promise<RoutineRecord | null>;
  identity: (owner: Owner) => Promise<Record<string, unknown>>;
  log?: (line: string) => void;
}) {
  return async function notifyMissed(task: MissedTask, slot: string): Promise<void> {
    if (!alerts) return;
    const record = await alerts(task.id).catch(() => null);
    const owner = routineOwner(task, await bots(), record);
    if (!owner || owner === "ambiguous" || owner.hidden || owner.notifications === false) return;
    if (!effectiveAlerts(record, routinePlace(task, owner)).failed) return;
    await send({
      title: `${owner.name} · ${task.title}`,
      body: tr("push.missed"),
      tag: routineTag(task.id),
      url: `/?bot=${encodeURIComponent(owner.slug)}`,
      bot: owner.slug,
      ...(await identity(owner)),
      timestamp: Date.parse(slot) || Date.now(),
      kind: "failed",
      topic: "routine",
    });
    log(`push: missed ${owner.slug} ${task.id}`);
  };
}
