// a routine's health as dots (#58): its last runs, oldest to newest, one shape and colour per state so a dot
// is never only a colour, and each with its own accessible name ("Failed · Yesterday 3:15 AM"). The gateway says
// which of the five states each run was; routineHealth.ts keeps it. The same strip draws on the Routines list and in the editor.
import { clsx } from "clsx";
import { t } from "../../lib/i18n";
import { dotLabel, HEALTH_DOTS, STATE_LABEL, type HealthDot } from "../../lib/kinbot/routineHealth";
import { useRoutineHealth } from "../../lib/kinbot/routineHealthStore";

/** One dot, drawn by `.kin-health-dot[data-state]` (lists.css). */
function Dot({ dot, index, now, zone }: { dot: HealthDot; index: number; now: number; zone: string }) {
  const label = dotLabel(dot, now, zone);
  return (
    <li className="grid h-3 min-w-[9px] place-items-center">
      <span
        role="img"
        aria-label={label}
        title={label}
        data-state={dot.state}
        data-dot={dot.id}
        style={{ ["--i" as string]: index }}
        className="kin-health-dot"
      />
    </li>
  );
}

/** "Last 7 runs of Daily brief, oldest first: 5 ran, 1 failed, 1 missed": the strip's name, before its dots. */
export function healthSummary(title: string, dots: readonly HealthDot[]) {
  const counts = new Map<string, number>();
  for (const dot of dots) counts.set(dot.state, (counts.get(dot.state) ?? 0) + 1);
  const parts = [...counts].map(
    ([state, count]) => `${count} ${STATE_LABEL[state as HealthDot["state"]].split(" · ")[0].toLowerCase()}`,
  );
  const head = t("routines.health.summary", { count: dots.length, title });
  return parts.length ? `${head}: ${parts.join(", ")}` : head;
}

export function RoutineHealth({
  taskId,
  title,
  now,
  zone,
  className,
  places = false,
}: {
  taskId: string;
  title: string;
  now: number;
  zone: string;
  className?: string;
  /** Draw the seven places even for a routine with no runs yet (the list, where the strip is a column). */
  places?: boolean;
}) {
  const dots = useRoutineHealth((state) => state.tasks[taskId]?.dots);
  if (!dots?.length)
    return places ? (
      <span aria-hidden="true" className={clsx("kin-health flex items-center gap-[5px]", className)}>
        {Array.from({ length: HEALTH_DOTS }, (_, index) => (
          <span key={index} className="kin-health-empty" />
        ))}
      </span>
    ) : null;
  const toCome = Math.max(0, HEALTH_DOTS - dots.length);
  return (
    <ul
      aria-label={healthSummary(title, dots)}
      data-health={taskId}
      className={clsx("kin-health m-0 flex list-none items-center gap-[5px] p-0", className)}
    >
      {dots.map((dot, index) => (
        <Dot key={dot.id} dot={dot} index={index} now={now} zone={zone} />
      ))}
      {/* The runs still to come, so every row's strip has the same seven places. */}
      {Array.from({ length: toCome }, (_, index) => (
        <li key={`empty-${index}`} aria-hidden="true" className="grid h-3 min-w-[9px] place-items-center">
          <span className="kin-health-empty" />
        </li>
      ))}
    </ul>
  );
}
