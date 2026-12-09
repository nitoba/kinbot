// fork: Settings → Permissions → "Isolate bots from Kinbot's secrets". The switch saves like the others; under it a line says
// what the gateway found (not available here, on, T3 not using it, or why it didn't apply), so a failure is never silent.
import { clsx } from "clsx";
import { useEffect, useState } from "react";
import { isolationNote, needsPassword, type IsolationStatus } from "../../lib/fork/isolation";
import { getIsolation, setIsolation } from "../../lib/fork/isolationApi";
import { IsolationCriteria } from "./IsolationCriteria"; // fork (#67)
import { IsolationRotation } from "./IsolationRotation"; // fork (#165)
import { SwitchSetting } from "./SettingRows";

const TONE = {
  ok: "text-success-text",
  warn: "text-text-subtle",
  error: "text-danger-text",
  info: "text-text-subtle",
} as const;

export function IsolationSetting() {
  const [status, setStatus] = useState<IsolationStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // fork (#165): turning it on offers the step to replace the keys a bot could have copied; it opens highlighted.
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
  const save = async (enabled: boolean) => {
    try {
      const next = await setIsolation(enabled);
      setStatus(next);
      setJustOn(enabled && next.enabled);
    } catch (error) {
      // The gateway kept the reason; show the state it saved, and let the field say it didn't save.
      await getIsolation().then(setStatus, () => {});
      throw error;
    }
  };
  const note = isolationNote(status, loadError);
  return (
    <>
      <SwitchSetting
        id="permissions.isolation"
        label="Isolate bots from Kinbot's secrets"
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
      {status?.enabled ? <IsolationRotation fresh={justOn} /> : null}
      <IsolationCriteria key={`${status?.enabled}:${status?.active}:${status?.error}`} />
    </>
  );
}
