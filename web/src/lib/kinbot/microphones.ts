// (#298) The microphones of this device, and the one Settings › Voice chose. The browser lists them with names only after
// the page may use the microphone; the choice is kept on this device (voicePrefs) with its name, so when it is unplugged
// the page can say which one is gone and record with the system's default until it comes back.
import { useCallback, useEffect, useState } from "react";
import { readVoicePrefs, useVoicePrefs, type ChosenMic } from "./voicePrefs";

export type Microphone = { id: string; label: string };
export type MicList = {
  /** Null until the browser answered. */
  devices: Microphone[] | null;
  /** The browser hides the names until the microphone is allowed. */
  named: boolean;
  /** The chosen microphone is not plugged in now: recording uses the system's default. */
  missing: ChosenMic | null;
  /** Ask for the microphone, so the names show. */
  allow: () => Promise<void>;
};

/** "default" and "communications" are the system's own entries (Chrome), not microphones of their own. */
const SYSTEM_IDS = new Set(["default", "communications", ""]);

export async function listMicrophones(): Promise<{ devices: Microphone[]; named: boolean }> {
  const all = (await navigator.mediaDevices?.enumerateDevices?.().catch(() => [])) ?? [];
  const inputs = all.filter((device) => device.kind === "audioinput");
  return {
    devices: inputs
      .filter((device) => !SYSTEM_IDS.has(device.deviceId))
      .map((device) => ({ id: device.deviceId, label: device.label })),
    named: inputs.some((device) => !!device.label),
  };
}

/** The chosen one when it is plugged in; `missing` when it was chosen and isn't. */
export function pickMicrophone(chosen: ChosenMic | null, devices: readonly Microphone[] | null) {
  if (!chosen) return { id: null, missing: null };
  if (!devices) return { id: chosen.id, missing: null };
  return devices.some((device) => device.id === chosen.id)
    ? { id: chosen.id, missing: null }
    : { id: null, missing: chosen };
}

/** The microphone's stream for a recording: the chosen one, or the system's default when it is gone (`fellBack`). */
export async function openMicrophone(): Promise<{ stream: MediaStream; fellBack: ChosenMic | null }> {
  const base = { channelCount: 1, echoCancellation: true, noiseSuppression: true };
  const chosen = readVoicePrefs().mic;
  // Before the microphone is allowed the list has no ids: then the chosen one is tried as it is.
  const listed = chosen ? await listMicrophones() : null;
  const { id, missing } = pickMicrophone(chosen, listed?.named ? listed.devices : null);
  if (id) {
    try {
      return {
        stream: await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: id } } }),
        fellBack: null,
      };
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name !== "OverconstrainedError" && name !== "NotFoundError" && name !== "NotReadableError") throw error;
    }
  }
  return {
    stream: await navigator.mediaDevices.getUserMedia({ audio: base }),
    fellBack: missing ?? (id && chosen ? chosen : null),
  };
}

/** The list, kept current when a microphone is plugged in or out. */
export function useMicrophones(): MicList {
  const { mic } = useVoicePrefs();
  const [list, setList] = useState<{ devices: Microphone[]; named: boolean } | null>(null);
  const read = useCallback(() => {
    void listMicrophones().then(setList);
  }, []);
  useEffect(() => {
    read();
    const devices = navigator.mediaDevices;
    devices?.addEventListener?.("devicechange", read);
    return () => devices?.removeEventListener?.("devicechange", read);
  }, [read]);
  const allow = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
    } finally {
      read();
    }
  }, [read]);
  return {
    devices: list?.devices ?? null,
    named: list?.named ?? false,
    missing: list?.named ? pickMicrophone(mic, list.devices).missing : null,
    allow,
  };
}
