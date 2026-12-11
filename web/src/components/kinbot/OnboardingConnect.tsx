// The onboarding's optional step "Connect your apps" (issue #82, part 2; `onboarding-connect-apps` in docs/design/connectors), after the
// first bot. It finds the MCP servers already set up in Claude Code, Codex, Claude Desktop and Cursor and offers them to import, none of
// them ticked: each one opens to show everything it runs (their keys stay where they are: Settings › Connectors copies one only when
// asked), and the button says how many are ticked. It also offers Executor for Gmail, Calendar, Slack and more. It is never in the way: "Skip this step" is always there, and nothing found is just a line saying so. The crew cheers what is added.
import { CheckIcon, PlugIcon } from "../../icons";
import { AppIcon } from "../AppIcon";
import { STEPS, stepIndex } from "../../../../shared/onboarding.mts";
import { useEffect, useMemo, useState } from "react";
import { fmt, t } from "../../lib/i18n";
import { importApi, importable, keysLine, type FoundServer, type FoundSource } from "../../lib/kinbot/connectorsAdd";
import { runsLine, ServerDetails } from "./ServerDetails";
import { executorSetupApi, type ExecutorSettings } from "../../lib/kinbot/connectors";
import { notifyMcpChange } from "../../lib/mcp";
import { Pill } from "../ui";
import { Checkbox } from "./Checkbox";
import { Notice, Tile } from "./ConnectorParts";
import { ExecutorSetup } from "./ExecutorSetup";
import { Card, StepFrame, useStep } from "./OnboardingParts";
import { Skeleton } from "./Shimmer";

type Row = FoundServer & { from: string };

// i18n-ok (apps' own names, as they write them)
const PEEK = ["Gmail", "Google Calendar", "Slack"];

export function ConnectStep() {
  // "Try again" starts the step over (a new look at the other apps), so the body is remounted rather than patched.
  const [attempt, setAttempt] = useState(0);
  return <ConnectBody key={attempt} onSearchAgain={() => setAttempt(attempt + 1)} />;
}

function ConnectBody({ onSearchAgain }: { onSearchAgain: () => void }) {
  const step = useStep();
  const [sources, setSources] = useState<FoundSource[] | null>(null);
  // The search failed (not "found nothing"): said as such, with a way to try again.
  const [searchFailed, setSearchFailed] = useState(false);
  const [unavailable, setUnavailable] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [executor, setExecutor] = useState<ExecutorSettings | null>(null);
  const [settingUp, setSettingUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  useEffect(() => {
    const request = new AbortController();
    importApi.sources(request.signal).then(
      ({ sources: found, unavailable: why }) => {
        setSources(found);
        setUnavailable(why ?? "");
        // Nothing is ticked: what runs on this computer is the person's to choose, after seeing it.
        setPicked(new Set());
      },
      () => {
        if (request.signal.aborted) return;
        setSources([]);
        setSearchFailed(true);
      },
    );
    return () => request.abort();
  }, []);
  useEffect(() => {
    const request = new AbortController();
    executorSetupApi.get(request.signal).then(setExecutor, () => {});
    return () => request.abort();
  }, []);

  const rows: Row[] = useMemo(
    () =>
      unavailable
        ? []
        : (sources ?? []).flatMap((source) => importable(source).map((server) => ({ ...server, from: source.label }))),
    [sources, unavailable],
  );
  const count = rows.filter((row) => picked.has(row.key)).length;
  const where = useMemo(() => {
    const labels = [...new Set(rows.map((row) => row.from))];
    return fmt.list(labels);
  }, [rows]);
  const toggle = (key: string) => {
    const next = new Set(picked);
    if (!next.delete(key)) next.add(key);
    setPicked(next);
  };

  const run = async () => {
    setBusy(true);
    setFailure("");
    step.send({ type: "working" });
    try {
      const results = await importApi.run(
        rows.filter((row) => picked.has(row.key)).map((row) => ({ key: row.key, fingerprint: row.fingerprint })),
      );
      const added = results.filter((result) => result.ok).length;
      if (added) notifyMcpChange();
      if (added === 0) {
        setFailure(results.find((result) => !result.ok && "error" in result)?.error ?? t("connect.fail"));
        step.send({ type: "rest" });
        setBusy(false);
        return;
      }
      step.send({
        type: "connected",
        bubble: { title: t("connect.added", { count: added }), sub: t("connect.addedSub") },
      });
      step.next("connect");
    } catch (error) {
      setFailure(error instanceof Error && error.message ? error.message : t("connect.fail"));
      step.send({ type: "rest" });
      setBusy(false);
    }
  };

  const loading = sources === null;
  const primary =
    count > 0
      ? {
          label: busy ? t("connect.importing") : t("connect.import", { count }),
          onClick: () => void run(),
          disabled: busy,
        }
      : { label: t("onboarding.continue"), onClick: () => step.skip("connect"), quiet: true };
  const connected = executor?.configured === true && executor.hasToken;
  return (
    <StepFrame
      step="connect"
      eyebrow={t("connect.eyebrow", { at: stepIndex("connect") + 1, total: STEPS.length })}
      footer={{
        back: true,
        secondary: {
          label: t("onboarding.providers.skip"),
          onClick: () => step.skip("connect", t("connect.skipNote")),
        },
        primary,
      }}
    >
      <div className="flex flex-col gap-3">
        {loading ? (
          <Card tone="busy" aria-label={t("connect.looking")}>
            <div role="status" className="shimmer-container flex w-full flex-col gap-3">
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex items-center gap-3">
                  <Skeleton width={18} height={18} radius={5} />
                  <Skeleton width={row ? 150 : 110} height={11} radius={6} />
                </div>
              ))}
            </div>
          </Card>
        ) : rows.length > 0 ? (
          <Card data-connect="found">
            <div className="w-full">
              <p className="mb-0.5 text-[13.5px] font-semibold">{t("connect.found", { count: rows.length, where })}</p>
              <p data-runs-line className="mb-2 text-[12.5px] text-text-subtle">
                {runsLine()} {t("connect.runs")}
              </p>
              <ul className="flex flex-col">
                {rows.map((row) => (
                  <li key={row.key} data-found-server={row.key} className="border-t border-line first:border-t-0">
                    <label className="flex cursor-pointer items-center gap-3 py-2">
                      <Checkbox
                        checked={picked.has(row.key)}
                        onChange={() => toggle(row.key)}
                        aria-label={t("connect.importOne", { name: row.name })}
                      />
                      <span className="text-[13.5px] font-semibold">{row.name}</span>
                      <span className="truncate text-[12px] text-text-subtle">
                        {row.from}
                        {keysLine(row) ? ` · ${t("connect.keysStay", { keys: keysLine(row)! })}` : ""}
                      </span>
                    </label>
                    <details data-what-it-runs className="kin-disclosure pb-2 pl-[30px]">
                      <summary className="cursor-pointer text-[12px] text-text-subtle select-none">
                        {t("connect.whatRuns")}
                      </summary>
                      <ServerDetails server={row} className="mt-1.5 text-text-subtle" />
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          </Card>
        ) : unavailable ? (
          <Card data-connect="unavailable">
            <div className="card-main text-[13.5px] text-text-subtle">{unavailable}</div>
          </Card>
        ) : searchFailed ? (
          <Card data-connect="failed">
            <div className="card-main flex flex-wrap items-center gap-3 text-[13.5px] text-text-subtle">
              <span className="min-w-0 flex-1">{t("connect.searchFailed")}</span>
              <Pill variant="soft" onClick={onSearchAgain}>
                {t("connect.tryAgain")}
              </Pill>
            </div>
          </Card>
        ) : (
          <Card data-connect="none" className="items-center">
            <Tile>
              <PlugIcon size={18} />
            </Tile>
            <div className="card-main text-[13.5px] text-text-subtle">{t("connect.none")}</div>
          </Card>
        )}
        {failure && (
          <Notice tone="bad" title={t("connect.noticeTitle")}>
            {failure}
          </Notice>
        )}
        <Card data-connect="executor" className="items-center">
          {/* The apps it brings peek out, as on Settings › Connectors' "Connect an app". */}
          <span className="kin-cx-connect-peek kin-ob-peek" aria-hidden="true">
            {PEEK.map((name) => (
              <AppIcon key={name} name={name} size={34} />
            ))}
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">{t("connect.executor")}</p>
            <p className="kin-ob-card-text">{t("connect.executorText")}</p>
          </div>
          {connected ? (
            <span className="kin-ob-chip" data-tone="good">
              <CheckIcon size={12} aria-hidden="true" /> {t("connect.connected")}
            </span>
          ) : (
            <Pill variant="soft" aria-expanded={settingUp} onClick={() => setSettingUp(!settingUp)}>
              {settingUp ? t("connect.close") : t("connect.setUp")}
            </Pill>
          )}
        </Card>
        {settingUp && !connected && (
          <Card data-connect="executor-form">
            <div className="-mx-[18px] -my-4 w-full">
              <ExecutorSetup
                current={executor}
                onSaved={(next) => {
                  setExecutor(next);
                  setSettingUp(false);
                  step.send({
                    type: "connected",
                    bubble: { title: t("connect.executorIn"), sub: t("connect.executorInSub") },
                  });
                }}
                onCancel={() => setSettingUp(false)}
              />
            </div>
          </Card>
        )}
      </div>
    </StepFrame>
  );
}
