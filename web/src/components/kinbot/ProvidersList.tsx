// Settings › Models › Providers (docs/design/ROUND-APP.md, R3). Every provider T3 knows, signed in or not, with its
// state ("Connected · email", "Needs sign-in", "Not installed", "Off") and the button that fixes it. A button opens the
// provider flow in a dialog; when it ends the row turns into "Connected" by itself, because the gateway's events change
// the list (lib/kinbot/providers.ts). Rows are memoized and read the store once: opening Models draws them in one pass.
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import { memo, useEffect, useState } from "react";
import { loadProviderStates, useProviders, useWatchProviders } from "../../lib/kinbot/providers";
import {
  isActive,
  percentOf,
  rowOf,
  withHint,
  type FlowKind,
  type ProviderInfo,
  type Tone,
} from "../../lib/kinbot/providersModel";
import { useApp } from "../../store";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { Pill } from "../ui";
import { ProviderFlowDialog } from "./ProviderFlow";
import { Skeleton } from "./Shimmer";

const TONE: Record<Tone, string> = {
  good: "bg-success-bg text-success-text",
  warn: "bg-warn-bg text-warn-text",
  bad: "bg-danger-bg text-danger-text",
  quiet: "bg-fill-2 text-text-subtle",
  busy: "bg-fill-2 text-fg",
};

const modelsText = (count: number | null) => (count === null ? "" : t("models.count", { count }));

/** The line under a provider's name: how an install is going, why it failed, how many models, or (in the guide) what it uses. */
export function providerText(provider: ProviderInfo, models: number | null, guide: boolean): string {
  const row = rowOf(provider);
  const installing = guide && provider.task?.kind === "install" && isActive(provider.task);
  const percent = installing ? percentOf(provider.task?.progress ?? null) : null;
  const sub =
    (installing && percent !== null ? t("provider.installingPct", { percent }) : null) ??
    row.detail ??
    (models ? modelsText(models) : provider.version ? t("provider.version", { version: provider.version }) : "");
  const detail = sub || (guide && row.status === "not-installed" ? t("provider.notOnComputer") : "");
  return guide ? withHint(provider, row, detail) : detail;
}

/** An install or sign-in this long is "slow": the onboarding says it is still working, not that it is stuck. */
export const SLOW_AFTER_MS = 45_000;

const ProviderRow = memo(function ProviderRow({
  provider,
  models,
  onOpen,
  guide,
  slow,
}: {
  provider: ProviderInfo;
  /** How many models T3 lists for it now, or null when it lists none (it isn't running). */
  models: number | null;
  onOpen: (kind: FlowKind) => void;
  /** The onboarding's list: a progress bar on an install, "Not installed on this computer", and the slow words. */
  guide?: boolean;
  slow?: boolean;
}) {
  const row = rowOf(provider);
  const installing = guide && provider.task?.kind === "install" && isActive(provider.task);
  const percent = installing ? percentOf(provider.task?.progress ?? null) : null;
  const text = providerText(provider, models, !!guide);
  return (
    <div
      data-provider={provider.id}
      data-status={row.status}
      data-failed={provider.task?.phase === "failed" || undefined}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3 last:border-b-0"
    >
      <span className="kin-model-chip">
        <ProviderInstanceIcon
          driver={provider.driver}
          displayName={provider.name}
          className="size-4"
          iconClassName="size-4"
        />
      </span>
      <div className="min-w-0 flex-1 basis-40">
        <div className="text-[13.5px] font-medium">{provider.name}</div>
        {text && (
          <div
            className={clsx(
              "mt-0.5 truncate text-[12.5px]",
              row.tone === "bad" || provider.task?.phase === "failed" ? "text-danger-text" : "text-text-subtle",
            )}
          >
            {text}
          </div>
        )}
        {installing && percent !== null && (
          <div
            className="kin-ob-bar"
            role="progressbar"
            aria-label={t("onboarding.account.installing", { name: provider.name })}
            aria-valuenow={percent}
          >
            <span style={{ transform: `scaleX(${percent / 100})` }} />
          </div>
        )}
        {installing && slow && <div className="mt-1 text-[12px] text-text-subtle">{t("provider.slow")}</div>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <span
          key={row.label}
          className={clsx(
            "kin-swap max-w-[16rem] truncate rounded-md px-2 py-0.5 text-[11.5px] font-medium",
            TONE[row.tone],
          )}
          title={row.label}
        >
          {row.label}
        </span>
        {row.action && (
          <Pill
            variant="soft"
            className="max-md:h-11 max-md:px-4"
            aria-label={`${row.action.label} ${provider.name}`}
            onClick={() => onOpen(row.action!.kind)}
          >
            {row.action.label}
          </Pill>
        )}
      </div>
    </div>
  );
});

export function ProvidersList({ guide = false, only }: { guide?: boolean; only?: (id: string) => boolean } = {}) {
  useWatchProviders();
  const slowAt = useSlowClock(guide);
  const list = useProviders((state) => state.list);
  const error = useProviders((state) => state.error);
  // T3's own list: how many models each running provider has.
  const models = useApp((state) => state.providers);
  const [flow, setFlow] = useState<{ id: string; kind: FlowKind } | null>(null);
  if (!list) {
    return error ? (
      <p role="alert" className="flex flex-wrap items-center gap-2 px-4 py-3.5 text-[13.5px] text-danger-text">
        {t("provider.readError", { error })}
        <button
          type="button"
          className="font-medium underline underline-offset-2"
          onClick={() => void loadProviderStates()}
        >
          {t("provider.tryAgain")}
        </button>
      </p>
    ) : (
      <div className="shimmer-container" role="status" aria-busy="true" aria-label={t("provider.loading")}>
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            className="flex min-h-[66px] items-center gap-3.5 border-b border-line px-4 py-3 last:border-b-0"
          >
            <Skeleton width={32} height={32} radius={9} />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton width={row === 1 ? 110 : 160} height={11} radius={5} />
              <Skeleton width={row === 1 ? 90 : 70} height={9} radius={4} />
            </div>
            <Skeleton width={64} height={24} radius={7} />
          </div>
        ))}
      </div>
    );
  }
  if (list.length === 0) return <p className="px-4 py-3.5 text-[13.5px] text-text-subtle">{t("provider.none")}</p>;
  return (
    <>
      {list
        .filter((provider) => !only || only(provider.id))
        .map((provider) => (
          <ProviderRow
            key={provider.id}
            provider={provider}
            models={models.find((entry) => entry.instanceId === provider.id)?.models.length || null}
            onOpen={(kind) => setFlow({ id: provider.id, kind })}
            guide={guide}
            slow={guide && isSlow(provider, slowAt)}
          />
        ))}
      {flow && <ProviderFlowDialog providerId={flow.id} kind={flow.kind} onClose={() => setFlow(null)} />}
    </>
  );
}

/** Whether a provider's install or sign-in has run for long enough to say it is still working. */
export const isSlow = (provider: ProviderInfo, now: number) =>
  isActive(provider.task) && now - Date.parse(provider.task?.startedAt ?? "") > SLOW_AFTER_MS;

/** The time, redrawn every 5 s while the onboarding lists providers: "slow" is a matter of how long a task has run. */
export function useSlowClock(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const tick = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(tick);
  }, [on]);
  return now;
}
