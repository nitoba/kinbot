// The Health page (issues #69 and #70). It says in plain words what is wrong with Kinbot's service, T3 Code, each AI
// provider, notifications, access, the disk and memory, and gives each problem one action. It is built from the app's own
// parts (the Settings card and its opening card, the Pill, the modal). Rows arrive as the gateway answers, and each is bounded to five seconds there, so a slow one never holds
// the rest. The rows are `HealthRows.tsx`; the numbers and limits are `shared/health.mts`.
import { ArrowLeftIcon, RefreshCwIcon, WifiOffIcon } from "../../icons";
import { useMemo, type CSSProperties } from "react";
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
import type { KinbotMood } from "../../lib/kinbot/kinbotMood";
import type { MarkState } from "../../lib/kinbot/markState";
import { ErrorNote, Note } from "./finish";
import { KinbotMark } from "./KinbotMark";
import { ShimmerText } from "./Shimmer";
import { SettingsCard } from "./SettingRows";
import { Hero } from "./SettingsKit";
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
  {
    id: "t3",
    group: "kinbot",
    get title() {
      return t("words.engine");
    },
  },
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

/** Kinbot's face and its bulb say how things are before the words do. */
const FACE: Record<HealthState | "checking", { mood: KinbotMood; lamp: MarkState; tint?: string }> = {
  ok: { mood: "happy", lamp: "ok", tint: "var(--success)" },
  optional: { mood: "happy", lamp: "ok", tint: "var(--success)" },
  warn: { mood: "oops", lamp: "reconnecting", tint: "var(--warn)" },
  problem: { mood: "sad", lamp: "reconnecting", tint: "var(--danger)" },
  checking: { mood: "thinking", lamp: "working" },
};

function Header({
  narrow,
  onBack,
  state,
  line,
  checks,
}: {
  narrow: boolean;
  onBack: () => void;
  state: HealthState | "checking";
  line: string;
  checks: readonly HealthCheck[] | undefined;
}) {
  const checking = useHealth((s) => s.checking);
  const restarting = useHealth((s) => s.restarting);
  const face = FACE[restarting ? "checking" : state];
  return (
    <header>
      <div className="kf-page-head items-center max-md:mb-4">
        {narrow && (
          <button type="button" className="kf-icon-btn -ml-2" aria-label={t("words.back")} onClick={onBack}>
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
        )}
        <h1 className="kf-page-title">{t("words.health")}</h1>
      </div>
      <Hero
        tint={face.tint}
        art={<KinbotMark size={72} mood={face.mood} state={face.lamp} follow />}
        title={
          <span key={line} className="kin-swap inline-block" aria-live="polite">
            {restarting ? t("healthPage.restarting") : line}
          </span>
        }
        action={
          <Pill
            variant="soft"
            loading={checking}
            onClick={() => void loadHealth({ fresh: true })}
            className="max-md:h-11"
            aria-label={checking ? t("words.checking") : t("words.checkAgain")}
          >
            <RefreshCwIcon size={14} aria-hidden="true" />
            {checking ? t("words.checkingMore") : t("words.checkAgain")}
          </Pill>
        }
        below={<Strip checks={checks} />}
      >
        <Footnote />
      </Hero>
    </header>
  );
}

/** One bar for each thing that was looked at, in its state's colour: how much is fine, at a glance. */
function Strip({ checks }: { checks: readonly HealthCheck[] | undefined }) {
  const bars = checks ?? PLACEHOLDERS.map((row) => ({ id: row.id, title: row.title, state: "checking" as const }));
  return (
    <div aria-hidden="true" className="kin-health-strip">
      {bars.map((check, index) => (
        <i key={check.id} title={check.title} data-tone={check.state} style={{ "--i": index } as CSSProperties} />
      ))}
    </div>
  );
}

/** What was last folded back, in one line, under the page: the schedule's own record (issue #70). */
function Footnote() {
  const report = useHealth((s) => s.report);
  const last = report?.checkpoints.at(-1);
  if (!report) return null;
  return (
    <>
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
    </>
  );
}

export function HealthPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  useWatchHealth();
  const report = useHealth((s) => s.report);
  const error = useHealth((s) => s.error);
  const connection = useApp((s) => s.connection);
  const checks = report?.checks;
  const state = checks ? worstState(checks) : "checking";
  // One main button on the page: the first thing that needs fixing. The others' are quieter.
  const first = checks?.find((check) => check.state === "problem" && check.action)?.id;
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
      <div className="kf-narrow scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="kf-enter mx-auto w-full max-w-[880px] px-10 pt-10 pb-14 max-md:px-4 max-md:pt-3 max-md:pb-10">
          <Header
            narrow={narrow}
            onBack={onBack}
            state={state}
            line={summaryLine(report, getLocale())}
            checks={checks}
          />
          {connection !== "open" && (
            <div className="kin-late">
              <div>
                <Note tone="warn" icon={<WifiOffIcon size={16} />} className="mb-5">
                  {t("healthPage.unreachable")}
                </Note>
              </div>
            </div>
          )}
          {error && !report && (
            <div className="mb-5">
              <ErrorNote>{t("healthPage.errorAgain", { error })}</ErrorNote>
            </div>
          )}
          {groups.map((group) => (
            <SettingsCard key={group.id} title={group.title}>
              {group.rows.map((check) => (
                <HealthRow key={check.id} check={check} main={check.id === first} />
              ))}
              {group.pending.map((row) => (
                <div key={row.id} data-check={row.id} data-state="checking" className="kf-row">
                  <div className="kf-row-main">
                    <StateMark state="checking" />
                    <div className="kf-row-copy">
                      <div className="kf-row-title">{row.title}</div>
                      <p className="kf-row-detail">
                        <ShimmerText>{t("words.checkingMore")}</ShimmerText>
                      </p>
                    </div>
                  </div>
                </div>
              ))}
            </SettingsCard>
          ))}
        </div>
      </div>
    </div>
  );
}
