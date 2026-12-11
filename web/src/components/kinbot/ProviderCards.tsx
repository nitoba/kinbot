// "Your accounts" in Settings → Models (board "34 · Settings · Models"): one card per AI account, with what is left of its plan
// when T3 reports it and the button that fixes it when it is signed out. A card opens the account (AccountDetails); "Add account" opens the
// dialog that connects one (AddAccount). The cards keep their order, and one that was shown stays while the page is open.
import { clsx } from "clsx";
import { useEffect, useRef, useState } from "react";
import { PlusIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { loadProviderStates, useProviders, useWatchProviders } from "../../lib/kinbot/providers";
import { inOrder, isSetUp, rowOf, type FlowKind, type ProviderInfo } from "../../lib/kinbot/providersModel";
import type { QuotaRow } from "../../lib/kinbot/quota";
import { useApp } from "../../store";
import { Pill } from "../ui";
import { AccountDetails } from "./AccountDetails";
import { AccountTile, accountTint } from "./AccountParts";
import { AddAccount } from "./AddAccount";
import { Bone, BoneCards, Card, Empty, ErrorNote, Loading, SectionHead, useListMotion, useRemembered } from "./finish";
import { PlanMeter } from "./PlanMeter";
import { ProviderFlowDialog } from "./ProviderFlow";
import { useQuotaRows } from "./QuotaRings";

/** How long a card that was just connected glows. */
const NEW_MS = 6_000;

/** The accounts with a card: what is set up here, in one order, and what was until now (T3 starting again, an install that failed). */
function useCards(list: ProviderInfo[] | null): ProviderInfo[] {
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const come = (list ?? []).filter((provider) => isSetUp(provider) && !shown.has(provider.id));
  if (come.length > 0) setShown(new Set([...shown, ...come.map((provider) => provider.id)]));
  return inOrder(list ?? []).filter((provider) => shown.has(provider.id) || isSetUp(provider));
}

type Open =
  | { what: "add"; from?: ProviderInfo }
  | { what: "account"; id: string }
  | { what: "flow"; id: string; kind: FlowKind; again: boolean };

export function ProviderCards() {
  useWatchProviders();
  const list = useProviders((state) => state.list);
  const error = useProviders((state) => state.error);
  const models = useApp((state) => state.providers);
  const { rows: quota, failed: quotaFailed } = useQuotaRows();
  const [open, setOpen] = useState<Open | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => setFresh(null), NEW_MS);
    return () => clearTimeout(timer);
  }, [fresh]);
  const here = useCards(list);
  const grow = useListMotion<HTMLDivElement>();
  // One main button on the page: the first account that waits for a sign-in. The others' are quieter.
  const firstOut = here.find((provider) => rowOf(provider).status === "needs-sign-in")?.id;
  const opened = open?.what === "account" ? list?.find((provider) => provider.id === open.id) : undefined;
  // With nothing connected, connecting is the page's one action.
  const add = (variant: "tonal" | "primary") => (
    <Pill
      variant={variant}
      data-add-account
      aria-haspopup="dialog"
      onClick={() => setOpen({ what: "add" })}
      className="max-md:h-11"
    >
      <PlusIcon size={14} aria-hidden="true" />
      {t("models.addAccount")}
    </Pill>
  );
  const count = useRemembered("models.accounts", list ? here.length : undefined, 2);
  const grid = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-3";
  return (
    <div>
      <SectionHead
        title={t("models.accounts")}
        action={(!list || here.length > 0) && !(error && !list) && add("tonal")}
      />
      <Loading
        loading={!list && !error}
        label={t("provider.loading")}
        skeleton={<BoneCards count={Math.max(1, count)} className={grid} />}
      >
        {!list ? (
          <ErrorNote retry={t("provider.tryAgain")} onRetry={() => void loadProviderStates()}>
            {t("provider.readError", { error: error ?? "" })}
          </ErrorNote>
        ) : list.length === 0 ? (
          <p className="settings-card px-4 py-3.5 text-[13.5px] text-muted">{t("provider.none")}</p>
        ) : here.length === 0 ? (
          <div className="kf-card" data-no-accounts>
            <Empty title={t("accounts.none")} action={add("primary")} />
          </div>
        ) : (
          <div ref={grow} className={clsx("relative", grid)}>
            {here.map((provider) => (
              <AccountCard
                key={provider.id}
                provider={provider}
                models={models.find((entry) => entry.instanceId === provider.id)?.models.length ?? 0}
                quota={quota?.find((row) => row.id === provider.id)}
                checking={!quota && !quotaFailed}
                main={provider.id === firstOut}
                fresh={fresh === provider.id}
                onFlow={(kind) => setOpen({ what: "flow", id: provider.id, kind, again: false })}
                onOpen={() => setOpen({ what: "account", id: provider.id })}
              />
            ))}
          </div>
        )}
      </Loading>
      <p role="status" className="sr-only">
        {fresh && t("accounts.done")}
      </p>
      {open?.what === "add" && <AddAccount initial={open.from} onClose={() => setOpen(null)} onConnected={setFresh} />}
      {opened && (
        <AccountDetails
          provider={opened}
          quota={quota?.find((row) => row.id === opened.id)}
          onClose={() => setOpen(null)}
          onFlow={(kind, again) => setOpen({ what: "flow", id: opened.id, kind, again })}
          onAnother={() => setOpen({ what: "add", from: opened })}
        />
      )}
      {open?.what === "flow" && (
        <ProviderFlowDialog
          providerId={open.id}
          kind={open.kind}
          again={open.again}
          onDone={() => setFresh(open.id)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

function AccountCard({
  provider,
  models,
  quota,
  checking,
  main,
  fresh,
  onFlow,
  onOpen,
}: {
  provider: ProviderInfo;
  models: number;
  quota: QuotaRow | undefined;
  /** What is left of the plan isn't known yet: its place is held. */
  checking: boolean;
  /** Its button is the page's main one. */
  main: boolean;
  /** It was connected just now: it glows, and is brought into view. */
  fresh: boolean;
  /** The button that fixes it. */
  onFlow: (kind: FlowKind) => void;
  /** The card itself. */
  onOpen: () => void;
}) {
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (fresh) card.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [fresh]);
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
    <Card
      ref={card}
      press
      tint={accountTint(provider.driver)}
      tone={signedOut || failed ? "warn" : undefined}
      data-key={provider.id}
      data-provider={provider.id}
      data-status={row.status}
      data-new={fresh || undefined}
      className="kin-account kin-account-card min-w-0"
    >
      {/* The whole card opens the account; the button that fixes it is above. */}
      <button
        type="button"
        data-open-account
        aria-haspopup="dialog"
        aria-label={t("accounts.open", { name: provider.name })}
        className="absolute inset-0 rounded-[21px]"
        onClick={onOpen}
      />
      <div className="pointer-events-none my-auto flex flex-wrap items-center gap-3.5">
        <AccountTile provider={provider} />
        <div className="min-w-0 flex-1 basis-24">
          <div className="truncate text-[15px] leading-5 font-semibold">{provider.name}</div>
          <div
            key={lines.join(" ")}
            data-account-line
            className={clsx(
              "kin-swap text-[12.5px] leading-[18px] wrap-anywhere",
              failed ? "text-danger-text" : signedOut ? "text-warn-text" : "text-muted",
            )}
          >
            {lines.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>
        </div>
        {row.action && (
          <Pill
            variant={main ? "primary" : "soft"}
            className="pointer-events-auto relative max-md:h-11"
            aria-label={`${row.action.label} ${provider.name}`}
            onClick={() => onFlow(row.action!.kind)}
          >
            {row.action.label}
          </Pill>
        )}
      </div>
      {ring ? (
        <PlanMeter name={provider.name} percent={ring.percent} resetsAt={ring.resetsAt} />
      ) : usable && checking ? (
        <div className="shimmer-container flex h-8 items-center">
          <Bone width={96} height={10} radius={5} />
        </div>
      ) : usable && models > 0 ? (
        <p className="kin-swap flex h-8 items-center text-[12.5px] text-muted">
          {t("models.count", { count: models })}
        </p>
      ) : null}
    </Card>
  );
}
