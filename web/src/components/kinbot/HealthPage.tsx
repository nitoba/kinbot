// The Health page (issues #69 and #70). It says in plain words what is wrong with Kinbot's service, T3 Code, each AI
// provider, notifications, access, the disk and memory, and gives each problem one action. It is built from the app's own
// parts (the Settings card, the Pill, the modal) and keeps to itself: Settings is being rebuilt, and this page must not
// depend on it. Rows arrive as the gateway answers, and each is bounded to five seconds there, so a slow one never holds
// the rest. The rows are `HealthRows.tsx`; the numbers and limits are `shared/health.mts`.
import { ArrowLeftIcon, HeartPulseIcon, RefreshCwIcon, WifiOffIcon } from "../../icons";
import { useMemo } from "react";
import {
  GROUPS,
  groupTitle,
  summaryLine,
  worstState,
  type HealthCheck,
  type HealthState,
} from "../../../../shared/health.mts";
import { formatBytes } from "../../../../shared/health.mts";
import { loadHealth, useHealth, useWatchHealth } from "../../lib/kinbot/health";
import { useApp } from "../../store";
import { Pill } from "../ui";
import { HealthRow, StateMark } from "./HealthRows";
import { ShimmerText } from "./Shimmer";
import { SettingsCard } from "./SettingRows";
import { t, fmt, getLocale } from "../../lib/i18n";

/** The rows the page draws as "checking" while the gateway hasn't answered yet, so the first paint is never empty. */
const PLACEHOLDERS: Pick<HealthCheck, "id" | "group" | "title">[] = [
  {
    id: "service",
    group: "kinbot",
    get title() {
      return t("healthPage.service");
    },
  },
  { id: "t3", group: "kinbot", title: "T3 Code" },
  {
    id: "providers",
    group: "providers",
    get title() {
      return t("healthPage.providers");
    },
  },
  {
    id: "address",
    group: "reach",
    get title() {
      return t("healthPage.address");
    },
  },
  {
    id: "push",
    group: "reach",
    get title() {
      return t("words.notifications");
    },
  },
  {
    id: "remote",
    group: "reach",
    get title() {
      return t("healthPage.remote");
    },
  },
  {
    id: "data-t3",
    group: "data",
    get title() {
      return t("healthPage.dataT3");
    },
  },
  {
    id: "data-kinbot",
    group: "data",
    get title() {
      return t("healthPage.dataKinbot");
    },
  },
  {
    id: "memory",
    group: "data",
    get title() {
      return t("healthPage.memory");
    },
  },
  {
    id: "memory-search",
    group: "data",
    get title() {
      return t("healthPage.memorySearch");
    },
  },
  {
    id: "disk",
    group: "data",
    get title() {
      return t("healthPage.disk");
    },
  },
];

const TILE: Record<HealthState | "checking", string> = {
  ok: "bg-success-bg text-success-text",
  optional: "bg-fill-2 text-text-subtle",
  warn: "bg-warn-bg text-warn-text",
  problem: "bg-danger-bg text-danger-text",
  checking: "bg-fill-2 text-text-subtle",
};

function Header({
  narrow,
  onBack,
  state,
  line,
}: {
  narrow: boolean;
  onBack: () => void;
  state: HealthState | "checking";
  line: string;
}) {
  const checking = useHealth((s) => s.checking);
  const restarting = useHealth((s) => s.restarting);
  return (
    <header className="shrink-0 px-4 pt-3 pb-3">
      <div className="mx-auto flex w-full max-w-[720px] items-center gap-3">
        {narrow && (
          <button
            type="button"
            className="-ml-2 grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
            aria-label={t("words.back")}
            onClick={onBack}
          >
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
        )}
        <span
          key={state}
          aria-hidden="true"
          className={`kin-count grid size-10 shrink-0 place-items-center rounded-xl ${TILE[state]}`}
        >
          <HeartPulseIcon size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[20px] leading-6 font-semibold">{t("words.health")}</h1>
          <p key={line} className="kin-swap text-[12.5px] text-muted" aria-live="polite">
            {restarting ? t("healthPage.restarting") : line}
          </p>
        </div>
        <Pill
          variant="soft"
          loading={checking}
          onClick={() => void loadHealth({ fresh: true })}
          className="max-md:size-11 max-md:px-0"
          aria-label={checking ? t("words.checking") : t("words.checkAgain")}
        >
          <RefreshCwIcon size={13} aria-hidden="true" />
          <span className="max-md:sr-only">
            {checking ? <ShimmerText>{t("words.checkingMore")}</ShimmerText> : t("words.checkAgain")}
          </span>
        </Pill>
      </div>
    </header>
  );
}

/** What was last folded back, in one line, under the page: the schedule's own record (issue #70). */
function Footnote() {
  const report = useHealth((s) => s.report);
  const last = report?.checkpoints.at(-1);
  if (!report) return null;
  return (
    <p className="mt-1 pl-1 text-[12px] leading-5 text-text-subtle">
      {t("healthPage.checked", { time: fmt.date(new Date(report.at), "time") })}
      {last && (
        <>
          {" "}
          {last.ok
            ? t("healthPage.folded", {
                time: fmt.date(new Date(last.at), "dateTime"),
                before: formatBytes(last.before, getLocale()),
                after: formatBytes(last.after, getLocale()),
              })
            : t("healthPage.foldedFailed", { time: fmt.date(new Date(last.at), "dateTime") })}
        </>
      )}
    </p>
  );
}

export function HealthPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  useWatchHealth();
  const report = useHealth((s) => s.report);
  const error = useHealth((s) => s.error);
  const connection = useApp((s) => s.connection);
  const checks = report?.checks;
  const state = checks ? worstState(checks) : "checking";
  const groups = useMemo(
    () =>
      GROUPS.map((group) => ({
        ...group,
        title: groupTitle(group.id, getLocale()),
        rows: checks?.filter((check) => check.group === group.id) ?? [],
        pending: checks ? [] : PLACEHOLDERS.filter((row) => row.group === group.id),
      })).filter((group) => group.rows.length || group.pending.length),
    [checks],
  );
  return (
    <div data-page="health" className="kin-health flex min-w-0 flex-1 flex-col bg-chat">
      <Header narrow={narrow} onBack={onBack} state={state} line={summaryLine(report, getLocale())} />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-10">
        <div className="mx-auto w-full max-w-[720px]">
          {connection !== "open" && (
            <div
              role="status"
              className="kin-swap mb-5 flex items-center gap-2 rounded-lg bg-warn-bg px-3.5 py-2.5 text-[13px] text-warn-text"
            >
              <WifiOffIcon size={14} aria-hidden="true" className="shrink-0" />
              {t("healthPage.unreachable")}
            </div>
          )}
          {error && !report && (
            <div role="alert" className="mb-5 rounded-lg bg-danger-bg px-3.5 py-2.5 text-[13px] text-danger-text">
              {t("healthPage.errorAgain", { error })}
            </div>
          )}
          {groups.map((group) => (
            <SettingsCard key={group.id} title={group.title}>
              {group.rows.map((check) => (
                <HealthRow key={check.id} check={check} />
              ))}
              {group.pending.map((row) => (
                <div
                  key={row.id}
                  data-check={row.id}
                  data-state="checking"
                  className="kin-health-row flex items-center gap-3.5 border-b border-line px-4 py-3.5 last:border-b-0"
                >
                  <StateMark state="checking" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-medium">{row.title}</div>
                    <p className="mt-0.5 text-[12.5px] leading-[18px] text-text-subtle">
                      <ShimmerText>{t("words.checkingMore")}</ShimmerText>
                    </p>
                  </div>
                </div>
              ))}
            </SettingsCard>
          ))}
          <Footnote />
        </div>
      </div>
    </div>
  );
}
