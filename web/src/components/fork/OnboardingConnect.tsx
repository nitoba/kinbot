// fork: the onboarding's optional step "Connect your apps" (issue #82, part 2; `onboarding-connect-apps` in docs/design/connectors), after the
// first bot. It finds the MCP servers already set up in Claude Code, Codex, Claude Desktop and Cursor and offers them to import, none of
// them ticked: each one opens to show everything it runs (their keys stay where they are: Settings › Connectors copies one only when
// asked), and the button says how many are ticked. It also offers Executor for Gmail, Calendar, Slack and more. It is never in the way: "Skip this step" is always there, and nothing found is just a line saying so. The crew cheers what is added.
import { Check } from "lucide-react";
import { STEPS, stepIndex } from "../../../../shared/fork-onboarding.mts";
import { useEffect, useMemo, useState } from "react";
import { importApi, importable, keysLine, type FoundServer, type FoundSource } from "../../lib/fork/connectorsAdd";
import { RUNS_LINE, ServerDetails } from "./ServerDetails";
import { executorSetupApi, type ExecutorSettings } from "../../lib/fork/connectors";
import { notifyMcpChange } from "../../lib/mcp";
import { Pill } from "../ui";
import { Checkbox } from "./Checkbox";
import { Notice, Tile } from "./ConnectorParts";
import { ExecutorSetup } from "./ExecutorSetup";
import { Card, StepFrame, useStep } from "./OnboardingParts";
import { Skeleton } from "./Shimmer";

type Row = FoundServer & { from: string };

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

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
    return labels.join(", ").replace(/, ([^,]*)$/, " and $1");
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
        setFailure(
          results.find((result) => !result.ok && "error" in result)?.error ??
            "Couldn't add them. Try again, or skip this step.",
        );
        step.send({ type: "rest" });
        setBusy(false);
        return;
      }
      step.send({
        type: "connected",
        bubble: { title: `${plural(added, "tool")} added!`, sub: "Your bots can use them now." },
      });
      step.next("connect");
    } catch (error) {
      setFailure(
        error instanceof Error && error.message ? error.message : "Couldn't add them. Try again, or skip this step.",
      );
      step.send({ type: "rest" });
      setBusy(false);
    }
  };

  const loading = sources === null;
  const primary =
    count > 0
      ? { label: busy ? "Importing…" : `Import ${count} and continue`, onClick: () => void run(), disabled: busy }
      : { label: "Continue", onClick: () => step.skip("connect"), quiet: true };
  const connected = executor?.configured === true && executor.hasToken;
  return (
    <StepFrame
      step="connect"
      eyebrow={`OPTIONAL · STEP ${stepIndex("connect") + 1} OF ${STEPS.length}`}
      footer={{
        back: true,
        secondary: {
          label: "Skip this step",
          onClick: () => step.skip("connect", "You can connect tools anytime in Settings › Connectors."),
        },
        primary,
      }}
    >
      <div className="flex flex-col gap-3">
        {loading ? (
          <Card tone="busy" aria-label="Looking for your tools">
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
              <p className="mb-0.5 text-[13.5px] font-semibold">
                Found {plural(rows.length, "tool")} in {where}
              </p>
              <p data-runs-line className="mb-2 text-[12.5px] text-text-subtle">
                {RUNS_LINE} Open one to see what it runs, then tick the ones you want.
              </p>
              <ul className="flex flex-col">
                {rows.map((row) => (
                  <li key={row.key} data-found-server={row.key} className="border-t border-line first:border-t-0">
                    <label className="flex cursor-pointer items-center gap-3 py-2">
                      <Checkbox
                        checked={picked.has(row.key)}
                        onChange={() => toggle(row.key)}
                        aria-label={`Import ${row.name}`}
                      />
                      <span className="text-[13.5px] font-semibold">{row.name}</span>
                      <span className="truncate text-[12px] text-text-subtle">
                        {row.from}
                        {keysLine(row) ? ` · ${keysLine(row)} stays behind` : ""}
                      </span>
                    </label>
                    <details data-what-it-runs className="kin-disclosure pb-2 pl-[30px]">
                      <summary className="cursor-pointer text-[12px] text-text-subtle select-none">
                        What it runs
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
              <span className="min-w-0 flex-1">The search for your other tools failed.</span>
              <Pill variant="soft" onClick={onSearchAgain}>
                Try again
              </Pill>
            </div>
          </Card>
        ) : (
          <Card data-connect="none">
            <div className="card-main text-[13.5px] text-text-subtle">
              Nothing to import yet: none of your other AI apps has MCP servers Kinbot doesn't already have. Settings ›
              Connectors has a gallery and more.
            </div>
          </Card>
        )}
        {failure && (
          <Notice tone="bad" title="Couldn't add them">
            {failure}
          </Notice>
        )}
        <Card data-connect="executor" className="items-center">
          <Tile light>E</Tile>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">Gmail, Calendar, Slack and more</p>
            <p className="kin-ob-card-text">Through Executor. Takes a token you create once.</p>
          </div>
          {connected ? (
            <span className="kin-ob-chip" data-tone="good">
              <Check size={12} aria-hidden="true" /> Connected
            </span>
          ) : (
            <Pill variant="soft" aria-expanded={settingUp} onClick={() => setSettingUp(!settingUp)}>
              {settingUp ? "Close" : "Set up"}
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
                    bubble: { title: "Executor is in!", sub: "Connect your apps in Settings › Connectors." },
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
