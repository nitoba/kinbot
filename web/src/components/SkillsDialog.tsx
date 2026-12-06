import { useEffect, useRef, useState } from "react";
import { watchProviderData } from "../lib/providerData";
import { parseSkills, refreshWorkspaceSkills, type ProviderSkill } from "../lib/skillsApi";
import { useApp } from "../store";
import { SkillsView } from "./fork/Skills"; // fork: the Skills dialog's look (delivery 8)

export function SkillsDialog({ onClose, initialQuery = "" }: { onClose: () => void; initialQuery?: string }) {
  const bot = useApp((s) => s.selected ? s.bots[s.selected] : null);
  const [skills, setSkills] = useState<ProviderSkill[] | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const refreshRevision = useRef(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { setRefreshing(false); const stop = watchProviderData((value) => { try { setSkills(parseSkills(value, bot?.workspaceRoot ?? null)); setError(""); } catch { setError("Couldn't read skills."); } }, () => setError("Couldn't load provider skills."), bot?.mainThreadId ?? null); return () => { refreshRevision.current++; stop(); }; }, [bot?.workspaceRoot, bot?.mainThreadId, attempt]);
  const refresh = async () => {
    const model = bot?.model;
    if (!bot || !model || refreshing) return;
    const revision = refreshRevision.current;
    setRefreshing(true);
    try { const result = await refreshWorkspaceSkills(model.instanceId, bot.workspaceRoot, bot.mainThreadId); if (revision === refreshRevision.current) { setSkills(parseSkills(result, bot.workspaceRoot)); setError(""); } }
    catch { if (revision === refreshRevision.current) setError("Couldn't refresh this workspace. Provider discovery needs providers:manage access."); }
    finally { if (revision === refreshRevision.current) setRefreshing(false); }
  };
  const shown = skills?.filter((skill) => [skill.title, skill.description, skill.provider].some((text) => text.toLowerCase().includes(query.toLowerCase())));
  // fork: Kinbot's dialog draws the list; loading, search, refresh and its race guard above are Threebot's
  return <SkillsView skills={shown ?? null} query={query} onQuery={setQuery} error={error} onRetry={() => setAttempt((n) => n + 1)} botName={bot?.name ?? null} onRefresh={bot?.model ? () => void refresh() : null} refreshing={refreshing} onClose={onClose} />;
}
