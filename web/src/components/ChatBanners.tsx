import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { findOnlinePeerNode, switchToNodeUrl, type KnownNode } from "../lib/nodeFailover";
import { refreshBots, toast, useApp, type ThreadData } from "../store";
import type { Bot } from "../lib/types";
import { Spinner } from "./ui";
import { t } from "../lib/i18n";

// `skipLoading`, the conversation screen draws its own loading and not-on-this-device states (ConversationStates)
export function ChatBanners({
  bot,
  threadId,
  data,
  isChild,
  offline,
  skipLoading = false,
}: {
  bot: Bot;
  threadId: string | null;
  data: ThreadData | undefined;
  isChild: boolean;
  offline: boolean;
  skipLoading?: boolean;
}) {
  const machines = useApp((s) => s.machines);
  const [failoverBusy, setFailoverBusy] = useState(false);
  const [peerNode, setPeerNode] = useState<KnownNode | null>(null);
  useEffect(() => {
    if (!offline) {
      setPeerNode(null);
      return;
    }
    let live = true;
    void findOnlinePeerNode().then((found) => {
      if (live) setPeerNode(found);
    });
    return () => {
      live = false;
    };
  }, [offline]);
  const activeEnvId = bot.activeEnvironmentId ?? bot.environmentId ?? "local";
  const activeMachine = machines?.find((m) => m.environmentId === activeEnvId || (activeEnvId === "local" && m.local));
  const failoverCandidate =
    !bot.adopted && activeMachine && activeMachine.status !== "online"
      ? machines?.find(
          (m) =>
            m.status === "online" &&
            (m.route === "local" || m.route === "direct") &&
            m.environmentId !== activeMachine.environmentId,
        )
      : undefined;
  const runFailover = async () => {
    if (!failoverCandidate || failoverBusy) return;
    setFailoverBusy(true);
    try {
      const res = await api.failoverBot(bot.slug, { targetEnvironmentId: failoverCandidate.environmentId });
      toast(t("banner.nowActive", { name: bot.name, machine: res.target.label }));
      await refreshBots();
    } catch (e) {
      toast(e instanceof Error ? e.message : t("banner.continueFailed"));
    } finally {
      setFailoverBusy(false);
    }
  };
  return (
    <>
      {offline && peerNode && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-card px-3.5 py-2.5 text-[13px]">
          <span className="text-muted">
            {t("banner.hostSilent")} <strong className="text-fg">{peerNode.label}</strong> {t("banner.isOnline")}
          </span>
          <a
            href={switchToNodeUrl(peerNode.url)}
            className="rounded-full bg-pill px-3 py-1 text-[12.5px] font-medium text-pill-fg"
          >
            {t("banner.switchTo", { machine: peerNode.label })}
          </a>
        </div>
      )}
      {!offline && !isChild && failoverCandidate && activeMachine && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-card px-3.5 py-2.5 text-[13px]">
          <span className="text-muted">
            <strong className="text-fg">{activeMachine.label}</strong>{" "}
            {t("banner.isAway", { state: activeMachine.status === "asleep" ? "asleep" : "offline", name: bot.name })}{" "}
            <strong className="text-fg">{failoverCandidate.label}</strong>?
          </span>
          <button
            type="button"
            disabled={failoverBusy}
            onClick={() => void runFailover()}
            className="rounded-full bg-pill px-3 py-1 text-[12.5px] font-medium text-pill-fg disabled:opacity-50"
          >
            {failoverBusy ? t("words.starting") : t("banner.continueOn", { machine: failoverCandidate.label })}
          </button>
        </div>
      )}
      {!skipLoading &&
        !data?.loaded &&
        threadId &&
        (data?.copyChecked && offline ? (
          // Nothing kept for this conversation, and no network to ask: say it instead of spinning.
          // Online, an empty spinner is honest: the snapshot is on its way.
          <div className="mx-auto flex w-full max-w-[320px] flex-col items-center py-16 text-center" role="status">
            <h2 className="text-[16px] font-medium">{t("words.notOnDevice")}</h2>
            <p className="mt-1 text-[13.5px] text-muted">{t("words.loadsWhenReachable")}</p>
          </div>
        ) : (
          <div className="flex justify-center py-10 text-muted">
            <Spinner size={18} />
          </div>
        ))}
    </>
  );
}
