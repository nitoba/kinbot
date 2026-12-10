// "Your accounts" in Settings → Models (board "34 · Settings · Models"): one card per AI account, with what is left of its plan
// when T3 reports it and the button that fixes it when it is signed out. Accounts that aren't set up on this computer (not
// installed, or off) wait behind "Add account". The states, the buttons and the sign-in flow are the ones of ProvidersList.
import { clsx } from "clsx";
import { useState } from "react";
import { PlusIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { loadProviderStates, useProviders, useWatchProviders } from "../../lib/kinbot/providers";
import { rowOf, type FlowKind, type ProviderInfo } from "../../lib/kinbot/providersModel";
import { QUOTA_WARN_PERCENT, type QuotaRow } from "../../lib/kinbot/quota";
import { useApp } from "../../store";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { Pill } from "../ui";
import { renewalText } from "./HomeUsage";
import { ProviderFlowDialog } from "./ProviderFlow";
import { useQuotaRows } from "./QuotaRings";
import { Skeleton } from "./Shimmer";

/** The colour an account's card wears in its corner, by what runs it. Others are neutral. */
const TINT: Record<string, string> = {
  claudeAgent: "#e07a4f",
  codex: "#2fc59a",
  antigravity: "#3b8cff",
  gemini: "#3b8cff",
  opencode: "#8f6bff",
  cursor: "#9aa0a6",
};

/** An account set up here: signed in, or one sign-in away, or being installed right now. The rest are "Add account". */
const isHere = (provider: ProviderInfo) => {
  const status = rowOf(provider).status;
  return status === "connected" || status === "ready" || status === "needs-sign-in" || !!provider.task;
};

export function ProviderCards() {
  useWatchProviders();
  const list = useProviders((state) => state.list);
  const error = useProviders((state) => state.error);
  const models = useApp((state) => state.providers);
  const quota = useQuotaRows().rows;
  const [adding, setAdding] = useState(false);
  const [flow, setFlow] = useState<{ id: string; kind: FlowKind } | null>(null);
  const here = list?.filter(isHere) ?? [];
  const others = list?.filter((provider) => !isHere(provider)) ?? [];
  // With nothing set up there is nothing to hide the others behind.
  const open = adding || here.length === 0;
  const card = (provider: ProviderInfo) => (
    <AccountCard
      key={provider.id}
      provider={provider}
      models={models.find((entry) => entry.instanceId === provider.id)?.models.length ?? 0}
      quota={quota?.find((row) => row.id === provider.id)}
      onOpen={(kind) => setFlow({ id: provider.id, kind })}
    />
  );
  return (
    <div className="mb-8">
      <div className="mb-3 flex min-h-10 items-center gap-3 pl-0.5">
        <h3 className="min-w-0 flex-1 text-[15.5px] leading-6 font-semibold">{t("models.accounts")}</h3>
        {here.length > 0 && others.length > 0 && (
          <button
            type="button"
            data-add-account
            aria-expanded={adding}
            onClick={() => setAdding((was) => !was)}
            className="kin-press inline-flex h-10 items-center gap-2 rounded-xl bg-fill-2 px-3.5 text-[13.5px] font-medium hover:bg-hover max-md:h-11"
          >
            <PlusIcon size={14} aria-hidden="true" className="kin-add-plus" data-open={adding || undefined} />
            {t("models.addAccount")}
          </button>
        )}
      </div>
      {!list ? (
        error ? (
          <p
            role="alert"
            className="settings-card flex flex-wrap items-center gap-2 px-4 py-3.5 text-[13.5px] text-danger-text"
          >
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
          <div
            className="shimmer-container grid grid-cols-2 gap-3 max-md:grid-cols-1"
            role="status"
            aria-busy="true"
            aria-label={t("provider.loading")}
          >
            <Skeleton width="100%" height={132} radius={20} />
            <Skeleton width="100%" height={132} radius={20} />
          </div>
        )
      ) : list.length === 0 ? (
        <p className="settings-card px-4 py-3.5 text-[13.5px] text-text-subtle">{t("provider.none")}</p>
      ) : (
        <>
          {here.length > 0 && <div className="grid grid-cols-2 gap-3 max-md:grid-cols-1">{here.map(card)}</div>}
          {open && others.length > 0 && (
            <div
              data-other-accounts
              className={clsx("kin-swap grid grid-cols-2 gap-3 max-md:grid-cols-1", here.length > 0 && "mt-3")}
            >
              {others.map(card)}
            </div>
          )}
        </>
      )}
      {flow && <ProviderFlowDialog providerId={flow.id} kind={flow.kind} onClose={() => setFlow(null)} />}
    </div>
  );
}

function AccountCard({
  provider,
  models,
  quota,
  onOpen,
}: {
  provider: ProviderInfo;
  models: number;
  quota: QuotaRow | undefined;
  onOpen: (kind: FlowKind) => void;
}) {
  const row = rowOf(provider);
  const signedOut = row.status === "needs-sign-in";
  const usable = row.status === "connected" || row.status === "ready";
  const failed = provider.task?.phase === "failed";
  // The tightest window is the one that stops the bots first.
  const ring = usable ? (quota?.rings ?? []).toSorted((a, b) => b.percent - a.percent)[0] : undefined;
  // Why something failed comes first, signed out or not. A connected account says its plan and whose it is, so two
  // accounts of one provider can be told apart.
  const lines = failed
    ? [row.detail ?? row.label]
    : row.status === "connected"
      ? [...new Set([provider.account?.label, provider.account?.email].filter((line): line is string => !!line))]
      : [row.label];
  if (lines.length === 0) lines.push(row.label);
  return (
    <div
      data-provider={provider.id}
      data-status={row.status}
      style={{ ["--tint" as string]: TINT[provider.driver] ?? "var(--text-subtle)" }}
      className={clsx(
        "kin-account flex min-w-0 flex-col justify-center gap-3.5 rounded-[20px] border p-4",
        signedOut || failed ? "border-warn" : "border-line",
      )}
    >
      <div className="flex flex-wrap items-center gap-3">
        <span className="kin-account-tile grid size-11 shrink-0 place-items-center rounded-[14px]">
          <ProviderInstanceIcon
            driver={provider.driver}
            displayName={provider.name}
            className="size-5"
            iconClassName="size-5"
          />
        </span>
        <div className="min-w-0 flex-1 basis-24">
          <div className="truncate text-[15px] leading-5 font-semibold">{provider.name}</div>
          <div
            key={lines.join(" ")}
            data-account-line
            className={clsx(
              "kin-swap text-[12.5px] leading-[18px] wrap-anywhere",
              failed ? "text-danger-text" : signedOut ? "text-warn-text" : "text-text-subtle",
            )}
          >
            {lines.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>
        </div>
        {row.action && (
          <Pill
            variant={signedOut ? undefined : "soft"}
            className="h-10 px-4 max-md:h-11"
            aria-label={`${row.action.label} ${provider.name}`}
            onClick={() => onOpen(row.action!.kind)}
          >
            {row.action.label}
          </Pill>
        )}
      </div>
      {ring ? (
        <PlanMeter name={provider.name} percent={ring.percent} resetsAt={ring.resetsAt} />
      ) : usable && models > 0 ? (
        <p className="text-[12.5px] text-text-subtle">{t("models.count", { count: models })}</p>
      ) : null}
    </div>
  );
}

function PlanMeter({ name, percent, resetsAt }: { name: string; percent: number; resetsAt: string | null }) {
  // When the card appeared: "renews today at…" doesn't need a ticking clock.
  const [now] = useState(() => Date.now());
  const used = Math.round(Math.min(100, Math.max(0, percent)));
  const left = 100 - used;
  const warn = used >= QUOTA_WARN_PERCENT;
  return (
    <div data-warn={warn || undefined}>
      <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
        <span className={clsx("font-semibold", warn && "text-warn-text")}>{t("models.left", { percent: left })}</span>
        {resetsAt && <span className="truncate text-text-subtle">{renewalText(resetsAt, now)}</span>}
      </div>
      <div
        role="meter"
        aria-label={t("models.planOf", { name })}
        aria-valuenow={left}
        aria-valuemin={0}
        aria-valuemax={100}
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-fill-2"
      >
        <span
          className={clsx("kin-account-fill block h-full rounded-full", warn ? "bg-warn" : "bg-bot")}
          style={{ width: `${left}%` }}
        />
      </div>
    </div>
  );
}
