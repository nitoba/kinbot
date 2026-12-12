// (#67) Details › Access (boards "24 · Access · Details panel", "State sheet" and the 24 row of the motion storyboard). What the bot
// can reach, read from the gateway (which reads `isolationPlan`): isolation on or off, the folders it reads and writes, what is hidden,
// the network, apps and secrets, and the level with its Always and Never rules. A bot on another computer shows only where to look.
import {
  BanIcon,
  BlocksIcon,
  CheckIcon,
  EyeIcon,
  FolderIcon,
  FolderOpenIcon,
  GaugeIcon,
  GlobeIcon,
  KeyRoundIcon,
  MailIcon,
  MessagesSquareIcon,
  ServerIcon,
} from "../../icons";
import { useEffect, useRef, useState } from "react";
import { effectiveAccessLevel, globalRuntimeMode, parseAccessLevel } from "../../../../shared/access-level.mts";
import {
  ACCESS_POLL_MS,
  levelShort,
  NEW_FOLDER_MS,
  NEW_TAG_MS,
  enabledMcpServers,
  folderTag,
  newFolders,
  remoteMachine,
  shortScope,
  type AccessAnswer,
  type AccessFolder,
  type AccessView,
} from "../../lib/kinbot/accessView";
import { getAccessView } from "../../lib/kinbot/accessApi";
import { accessLabel } from "../../lib/kinbot/accessWords";
import { exposed, useRunningSessions } from "../../lib/kinbot/runningSessions";
import { loadApprovalRules, rulesOf, useApprovalRules } from "../../lib/kinbot/approvalRules";
import { t } from "../../lib/i18n";
import type { Bot } from "../../lib/types";
import { openSettings, useApp } from "../../store";
import { useMcpList } from "../McpServers";
import { ContainerRow } from "./ContainerAccess";
import { Skeleton } from "./Shimmer";
import { RunningSessions } from "./RunningSessions";
import { AccessRow, AccessSection, AccessShimmer, HiddenRows, LockedRows, RemoteCard, StateCard } from "./AccessRows";

/** The gateway's answer for `slug`, asked again while the tab is open, with the folders that arrived since the last answer. */
export function useAccessView(slug: string, skip: boolean) {
  const [answer, setAnswer] = useState<AccessAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Record<string, number>>({});
  const last = useRef<{ slug: string; folders: AccessFolder[] } | null>(null);
  useEffect(() => {
    if (skip) return;
    let live = true;
    const load = () =>
      getAccessView(slug).then(
        (next) => {
          if (!live) return;
          setError(null);
          if (!next.remote) {
            const added = newFolders(last.current?.slug === slug ? last.current.folders : null, next.folders);
            last.current = { slug, folders: next.folders };
            if (added.length) {
              const until = Date.now() + NEW_TAG_MS;
              setFresh((now) => ({ ...now, ...Object.fromEntries(added.map((path) => [path, until])) }));
              window.setTimeout(
                () =>
                  live &&
                  setFresh((now) => Object.fromEntries(Object.entries(now).filter(([, time]) => time > Date.now()))),
                NEW_TAG_MS + 50,
              );
            }
          }
          setAnswer(next);
        },
        (cause: unknown) => live && setError(cause instanceof Error ? cause.message : t("acc.readFailed")),
      );
    void load();
    const poll = window.setInterval(() => document.visibilityState !== "hidden" && void load(), ACCESS_POLL_MS);
    const focus = () => void load();
    window.addEventListener("focus", focus);
    return () => {
      live = false;
      window.clearInterval(poll);
      window.removeEventListener("focus", focus);
    };
  }, [slug, skip]);
  /** What the person just changed here, shown at once; the next read says the rest. */
  const changed = (patch: Partial<AccessView>) => setAnswer((now) => (now && !now.remote ? { ...now, ...patch } : now));
  return { answer, error, fresh, changed };
}

/** One bot's tab. Another bot gets a new one (`key`), so nothing it read is shown under the next bot's name. */
export function AccessTab({ bot }: { bot: Bot }) {
  return <AccessBody key={bot.slug} bot={bot} />;
}

function AccessBody({ bot }: { bot: Bot }) {
  const machines = useApp((state) => state.machines);
  const settings = useApp((state) => state.settings);
  const executorUrl = useApp((state) => state.executorUrl);
  const remote = remoteMachine(bot, machines);
  const { answer, error, fresh, changed } = useAccessView(bot.slug, remote !== null);
  const rules = useApprovalRules((state) => rulesOf(state, bot.slug));
  const { list } = useMcpList();
  const seen = answer && !answer.remote ? answer : null;
  // (#160) Read again when what a session should have changes here.
  const sessions = useRunningSessions(
    `${seen?.isolation.state}:${seen?.isolation.active}:${seen?.containers}`,
    remote !== null,
  );
  useEffect(() => void loadApprovalRules(), []);
  if (remote)
    return (
      <div className="kin-acc" data-kin-trusted="">
        <RemoteCard machine={remote.label} name={bot.name} />
      </div>
    );
  if (error && !answer)
    return (
      <p role="alert" className="kin-acc-error">
        {error}
      </p>
    );
  if (!answer)
    return (
      <div className="kin-acc">
        <AccessShimmer />
      </div>
    );
  if (answer.remote)
    return (
      <div className="kin-acc">
        <RemoteCard machine={t("acc.anotherComputer")} name={bot.name} />
      </div>
    );
  const view = answer;
  const pending = view.isolation.state === "on" && view.isolation.active === false;
  const running = !sessions.answer?.checked
    ? "unknown"
    : sessions.answer.sessions.some((session) => session.slug === bot.slug && exposed(session))
      ? "old"
      : "current";
  const level = effectiveAccessLevel(parseAccessLevel(bot.accessLevel) ?? null, globalRuntimeMode(settings));
  const servers = enabledMcpServers(list, bot.projectId);
  const never = rules.filter((rule) => rule.effect === "never");
  const allow = rules.filter((rule) => rule.effect === "allow");
  return (
    <div className="kin-acc" data-kin-trusted="">
      <div className="kin-acc-sec" style={{ ["--i" as string]: 0 }}>
        {view.isolation.state === "on" && !sessions.answer ? (
          <div className="shimmer-container" role="status" aria-label={t("access.sessions.loading")}>
            <Skeleton width="100%" height={72} radius={12} />
          </div>
        ) : (
          <StateCard view={view} name={bot.name} running={running} onTurnOn={() => openSettings("permissions")} />
        )}
        {view.isolation.state !== "unavailable" && sessions.answer?.checked && (
          <RunningSessions
            answer={sessions.answer}
            onAnswer={sessions.setAnswer}
            slug={bot.slug}
            launching={view.isolation.state === "off" || view.isolation.active !== false}
          />
        )}
      </div>
      <AccessSection title={t("acc.sec.folders")} index={1}>
        {view.folders.map((folder) => (
          <AccessRow
            key={folder.path}
            icon={
              folder.kind === "bot" || folder.kind === "project" ? (
                <FolderOpenIcon size={15} />
              ) : (
                <FolderIcon size={15} />
              )
            }
            mono
            fresh={fresh[folder.path] !== undefined}
            title={folder.path}
            tag={`${fresh[folder.path] !== undefined ? t("acc.newTag") : ""}${folderTag(folder)}`}
          >
            {folder.path}
          </AccessRow>
        ))}
        {view.reach === "as-you" && (
          <AccessRow icon={<FolderIcon size={15} />} tag={t("acc.tag.write")}>
            {t("acc.everything")}
          </AccessRow>
        )}
        {view.reach === "own-folders" && (
          <AccessRow icon={<EyeIcon size={15} />} tag={t("acc.tag.read")}>
            {t(pending ? "access.reads.later" : "access.reads")}
          </AccessRow>
        )}
        {/* (#167) Only the wrapper holds a bot whose settings Kinbot couldn't harden: said where the folders are. */}
        {view.hardening === "missing" && (
          <AccessRow icon={<BanIcon size={15} />} tone="never">
            {t("access.unhardened")}
          </AccessRow>
        )}
        {/* The owner's choice (#166): the sandbox leaves ~/.ssh to the bots. On a Mac (#78) it hides the keys; ssh uses the agent. */}
        <AccessRow icon={<KeyRoundIcon size={15} />}>
          {t(view.platform === "darwin" && view.reach === "own-folders" ? "access.sshKeysMac" : "access.sshKeys")}
        </AccessRow>
        <LockedRows view={view} pending={pending} />
        <HiddenRows view={view} pending={pending} />
        {/* (#164) What the sandbox can't find to hide. */}
        {view.reach === "own-folders" && (
          <AccessRow icon={<EyeIcon size={15} />}>{t("access.profilesElsewhere")}</AccessRow>
        )}
        {view.containers && (
          <ContainerRow
            slug={bot.slug}
            name={bot.name}
            allowed={view.containers === "allowed"}
            project={view.folders.some((folder) => folder.kind === "project")}
            onChanged={(allowed) => changed({ containers: allowed ? "allowed" : "hidden" })}
          />
        )}
        {/* (#166) The wrapper can't tell the owner's sessions in a project from its bot's. */}
        {view.isolation.state === "on" && !pending && view.folders.some((folder) => folder.kind === "project") && (
          <AccessRow icon={<BanIcon size={15} />}>{t("access.project.yours")}</AccessRow>
        )}
      </AccessSection>
      <AccessSection title={t("acc.sec.network")} index={2}>
        <AccessRow icon={<GlobeIcon size={15} />} tag={t("acc.tag.on")}>
          {t("acc.anyWebsite")}
        </AccessRow>
      </AccessSection>
      <AccessSection title={t("acc.sec.apps")} index={3}>
        <AccessRow
          icon={<MessagesSquareIcon size={15} />}
          tag={t(view.conversations === "own" ? "acc.tag.own" : "acc.tag.all")}
        >
          {t(view.conversations === "own" ? "access.conversations.own" : "access.conversations.all")}
        </AccessRow>
        {view.executor && executorUrl && (
          <AccessRow icon={<BlocksIcon size={15} />} tag={t("acc.tag.app")}>
            {t("acc.executor")}
          </AccessRow>
        )}
        {servers.map((name) => (
          <AccessRow
            key={name}
            icon={name.toLowerCase().includes("mail") ? <MailIcon size={15} /> : <ServerIcon size={15} />}
            tag={t("acc.tag.app")}
            title={t("acc.mcpTitle", { name })}
          >
            {t("acc.mcpRow", { name })}
          </AccessRow>
        ))}
        <AccessRow icon={<KeyRoundIcon size={15} />} tag={t("acc.tag.vault")}>
          {view.vault.logins ? t("acc.vaultLogins", { count: view.vault.logins }) : t("acc.vaultNone")}
          {view.vault.tokens ? t("acc.vaultTokens", { count: view.vault.tokens }) : ""}
        </AccessRow>
      </AccessSection>
      <AccessSection title={t("acc.sec.alone")} index={4}>
        <AccessRow
          icon={<GaugeIcon size={15} />}
          tag={t("acc.tag.level")}
          onClick={() => useApp.setState({ detailsTab: "details" })}
          title={t("acc.levelHint")}
        >
          {accessLabel(level)}: {levelShort(level)}
        </AccessRow>
        {never.map((rule) => (
          <AccessRow key={rule.id} icon={<BanIcon size={15} />} tone="never">
            {t("acc.never", { scope: shortScope(rule.scope) })}
          </AccessRow>
        ))}
        {allow.map((rule) => (
          <AccessRow key={rule.id} icon={<CheckIcon size={15} />} tone="always">
            {t("acc.always", { scope: shortScope(rule.scope) })}
          </AccessRow>
        ))}
      </AccessSection>
    </div>
  );
}

export { NEW_FOLDER_MS };
