import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { watchProviderData } from "../lib/providerData";
import { parseSkills, refreshWorkspaceSkills, type ProviderSkill } from "../lib/skillsApi";
import { useApp } from "../store";
import { SkillsNoBot, SkillsShell } from "./kinbot/SkillsShell"; // The Skills dialog, with the store (#120)
import { isRemoteBot } from "../lib/kinbot/remoteBot";

export function SkillsDialog({
  onClose,
  initialQuery = "",
  slug,
}: {
  onClose: () => void;
  initialQuery?: string;
  /** The bot whose skills these are, when it isn't the one open now. */
  slug?: string;
}) {
  // (#120) The bot open now, else the lead, else the first: the store needs a bot to add to, and Settings opens this with none selected.
  const bot = useApp(
    (s) =>
      (slug ? s.bots[slug] : null) ??
      (s.selected ? s.bots[s.selected] : null) ??
      Object.values(s.bots).find((candidate) => candidate.primary) ??
      Object.values(s.bots)[0] ??
      null,
  );
  const [skills, setSkills] = useState<ProviderSkill[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const refreshRevision = useRef(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setRefreshing(false);
    const stop = watchProviderData(
      (value) => {
        try {
          setSkills(parseSkills(value, bot?.workspaceRoot ?? null));
          setError("");
        } catch {
          setError(t("skills.dialog.readFailed"));
        }
      },
      () => setError(t("skills.dialog.loadFailed")),
      bot?.mainThreadId ?? null,
    );
    return () => {
      refreshRevision.current++;
      stop();
    };
  }, [bot?.workspaceRoot, bot?.mainThreadId, attempt]);
  const refresh = async () => {
    const model = bot?.model;
    if (!bot || !model || refreshing) return;
    const revision = refreshRevision.current;
    setRefreshing(true);
    try {
      const result = await refreshWorkspaceSkills(model.instanceId, bot.workspaceRoot, bot.mainThreadId);
      if (revision === refreshRevision.current) {
        setSkills(parseSkills(result, bot.workspaceRoot));
        setError("");
      }
    } catch {
      if (revision === refreshRevision.current) setError(t("skills.dialog.refreshFailed"));
    } finally {
      if (revision === refreshRevision.current) setRefreshing(false);
    }
  };
  // (#120) With no bot yet there is nothing to list or add to; say so, with a way out (Settings keeps the dialog open until onClose).
  if (!bot) return <SkillsNoBot onClose={onClose} />;
  // (#120) Kinbot's loading, refresh and its race guard above stay; the dialog around them is the store's.
  return (
    <SkillsShell
      bot={bot}
      remote={isRemoteBot(bot)}
      provider={skills}
      providerError={error}
      onRetry={() => setAttempt((n) => n + 1)}
      onRefresh={bot.model ? () => void refresh() : null}
      refreshing={refreshing}
      initialQuery={initialQuery}
      onClose={onClose}
    />
  );
}
