// Settings → Permissions → "Isolate bots from Kinbot's secrets". The switch saves like the others; under it a line says
// what the gateway found (not available here, on, T3 not using it, or why it didn't apply), so a failure is never silent.
import { clsx } from "clsx";
import { useEffect, useState } from "react";
import type { FoundKey } from "../../../../shared/access-keys.mts";
import { t } from "../../lib/i18n";
import { accountApi } from "../../lib/kinbot/account/accountApi";
import { isolationNote, needsPassword, type IsolationStatus } from "../../lib/kinbot/isolation";
import { getIsolation, setIsolation } from "../../lib/kinbot/isolationApi";
import { useRunningSessions } from "../../lib/kinbot/runningSessions";
import { t } from "../../lib/i18n";
import { CommandBox } from "./account/AccountFields";
import { IsolationCriteria } from "./IsolationCriteria";
import { IsolationRotation } from "./IsolationRotation";
import { RunningSessions } from "./RunningSessions";
import { entryOf, SwitchSetting } from "./SettingRows";
import { useApp } from "../../store";
import { KeepKeys } from "./account/KeepKeys";

const TONE = {
  ok: "text-success-text",
  warn: "text-text-subtle",
  error: "text-danger-text",
  info: "text-text-subtle",
} as const;

export function IsolationSetting() {
  const [status, setStatus] = useState<IsolationStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // turning it on offers the step to replace the keys a bot could have copied; it opens highlighted.
  const [justOn, setJustOn] = useState(false);
  useEffect(() => {
    let live = true;
    getIsolation().then(
      (next) => live && (setStatus(next), setLoadError(null)),
      (error: Error) => live && setLoadError(error.message),
    );
    return () => {
      live = false;
    };
  }, []);
  // The access keys the gateway asks about first, and what to do with the answer.
  const [asking, setAsking] = useState<{ keys: FoundKey[]; answer: (keep: boolean) => void } | null>(null);
  useEffect(() => () => asking?.answer(false), [asking]);
  const switchTo = async (enabled: boolean): Promise<IsolationStatus> => {
    try {
      return await setIsolation(enabled);
    } catch (error) {
      if ((error as { code?: string }).code !== "keys-found") throw error;
      const { keys } = await accountApi.keys();
      const { rooms } = useApp.getState();
      const found = keys.map((key) => ({
        ...key,
        roomName: key.scope && "room" in key.scope ? (rooms[key.scope.room]?.name ?? null) : null,
      }));
      const keep = await new Promise<boolean>((answer) => setAsking({ keys: found, answer }));
      setAsking(null);
      if (!keep) throw new Error(t("isolation.keysFirst"), { cause: error });
      return setIsolation(
        enabled,
        keys.map((key) => key.id),
      );
    }
  };
  const save = async (enabled: boolean) => {
    try {
      const next = await switchTo(enabled);
      setStatus(next);
      setJustOn(enabled && next.enabled);
    } catch (error) {
      // The gateway kept the reason; show the state it saved, and let the field say it didn't save.
      await getIsolation().then(setStatus, () => {});
      throw error;
    }
  };
  const sessions = useRunningSessions(`${status?.enabled}:${status?.active}`);
  const note = isolationNote(status, loadError);
  return (
    <>
      <SwitchSetting
        id="permissions.isolation"
        label={entryOf("permissions.isolation").label}
        checked={status?.enabled === true}
        disabled={!status?.supported || needsPassword(status)}
        save={save}
      />
      <p
        role={note.tone === "error" ? "alert" : "status"}
        data-isolation={note.tone}
        className={clsx("border-t border-line px-4 py-2.5 text-[12.5px] leading-[18px]", TONE[note.tone])}
      >
        {note.text}
      </p>
      {/* (#161) A link a bot could swap: the one change that makes it work, to copy. */}
      {status?.error && status.fix ? (
        <div className="px-4 pb-3 text-[12.5px] leading-[18px] text-text-subtle">
          <p className="mb-1.5">{t("isolation.fix")}</p>
          <CommandBox command={status.fix} />
        </div>
      ) : null}
      {asking && (
        <KeepKeys keys={asking.keys} onKeep={() => asking.answer(true)} onClose={() => asking.answer(false)} />
      )}
      {/* (#160) With the switch off, only the ones still in the sandbox; nothing to say where it can't run. */}
      {status?.supported && (status.enabled || sessions.answer?.checked) ? (
        <RunningSessions
          answer={sessions.answer}
          onAnswer={sessions.setAnswer}
          launching={!status.enabled || status.active !== false}
        />
      ) : null}
      {status?.enabled ? <IsolationRotation fresh={justOn} /> : null}
      <IsolationCriteria key={`${status?.enabled}:${status?.active}:${status?.error}`} />
    </>
  );
}
