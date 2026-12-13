// (#298) Settings › Voice › "Record your voice" (board 42, "Configurações · Voz"): how a voice message is recorded (hold to
// talk, or hands-free), the microphone with its live level, and what a voice message sends. All of it is this device's.
import { useEffect, useRef } from "react";
import { HandIcon, MicIcon, MicOffIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { useMicrophones } from "../../lib/kinbot/microphones";
import { loudness } from "../../lib/kinbot/micLevel";
import { reducedMotion } from "../../lib/kinbot/faceMotion";
import { saveVoicePrefs, useVoicePrefs, type RecordMode, type SendAs } from "../../lib/kinbot/voicePrefs";
import { Select } from "../SettingsParts";
import { Pill } from "../ui";
import { Note, Section } from "./finish";
import { Setting, Target } from "./SettingRows";
import { Choice, Segmented } from "./SettingsKit";

const METER_BARS = 12;

/** How loud the chosen microphone is now: a dozen bars that light from the left. It listens only while it is shown. */
function LevelMeter({ deviceId }: { deviceId: string | null }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const bars = Array.from(box.current?.children ?? []) as HTMLElement[];
    const Context =
      globalThis.AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!bars.length || !Context || !navigator.mediaDevices?.getUserMedia) return;
    let stop = false;
    let frame = 0;
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    void navigator.mediaDevices
      .getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true })
      .then((opened) => {
        if (stop) return opened.getTracks().forEach((track) => track.stop());
        stream = opened;
        context = new Context();
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        context.createMediaStreamSource(opened).connect(analyser);
        const samples = new Uint8Array(analyser.fftSize);
        let shown = 0;
        const draw = () => {
          frame = requestAnimationFrame(draw);
          analyser.getByteTimeDomainData(samples);
          let sum = 0;
          for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
          const level = loudness(Math.sqrt(sum / samples.length));
          shown = reducedMotion() ? level : shown + (level - shown) * (level > shown ? 0.5 : 0.12);
          const lit = Math.round(shown * METER_BARS);
          bars.forEach((bar, index) => bar.toggleAttribute("data-on", index < lit));
        };
        draw();
      })
      .catch(() => {});
    return () => {
      stop = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close().catch(() => {});
    };
  }, [deviceId]);
  return (
    <span ref={box} className="kin-mic-meter" role="img" aria-label={t("vn.meter")}>
      {Array.from({ length: METER_BARS }, (_, bar) => (
        <i key={bar} />
      ))}
    </span>
  );
}

function MicrophoneRow() {
  const { mic } = useVoicePrefs();
  const { devices, named, missing, allow } = useMicrophones();
  const chosen = mic && !missing ? mic.id : "";
  const inUse = (mic && !missing && devices?.find((device) => device.id === mic.id)?.label) || t("vn.systemDefault");
  const options: (readonly [string, string])[] = [
    ["", t("vn.systemDefault")],
    ...(named ? (devices ?? []) : []).map((device) => [device.id, device.label] as const),
    ...(missing ? [[missing.id, t("vn.unplugged", { name: missing.label || t("vn.chosenMic") })] as const] : []),
  ];
  return (
    <>
      <Setting id="voice.mic" detail={t("vn.micDetail", { name: inUse })}>
        {named && <LevelMeter deviceId={chosen || null} />}
        <Select
          label={t("settings.row.voice.mic")}
          value={missing ? missing.id : chosen}
          options={options}
          onChange={(id) => {
            const device = devices?.find((entry) => entry.id === id);
            saveVoicePrefs({ mic: id && device ? { id, label: device.label } : null });
          }}
        />
      </Setting>
      {devices && !named && (
        <div className="kin-mic-choice-note">
          <Note
            tone="warn"
            icon={<MicIcon size={16} />}
            title={t("vn.allowTitle")}
            action={
              <Pill variant="soft" onClick={() => void allow().catch(() => {})}>
                {t("vn.allow")}
              </Pill>
            }
          >
            {t("vn.allowText")}
          </Note>
        </div>
      )}
      {missing && (
        <div className="kin-mic-choice-note">
          <Note
            tone="warn"
            icon={<MicOffIcon size={16} />}
            title={t("vn.micGoneTitle", { name: missing.label || t("vn.chosenMic") })}
          >
            {t("vn.micGoneText")}
          </Note>
        </div>
      )}
    </>
  );
}

export function RecordSection() {
  const { record, sendAs } = useVoicePrefs();
  const ways: { id: RecordMode; icon: React.ReactNode; title: string; text: string }[] = [
    {
      id: "hold",
      icon: <HandIcon size={19} />,
      title: t("settings.row.voice.hold"),
      text: t("settings.row.voice.hold.help"),
    },
    {
      id: "hands-free",
      icon: <MicIcon size={19} />,
      title: t("settings.row.voice.hands-free"),
      text: t("settings.row.voice.hands-free.help"),
    },
  ];
  return (
    <Section title={t("vn.recordTitle")} data-voice-record>
      <div role="radiogroup" aria-label={t("vn.recordTitle")} className="kin-choices" data-count={2}>
        {ways.map((way) => (
          <Target key={way.id} id={`voice.${way.id}`}>
            <Choice
              icon={way.icon}
              title={way.title}
              checked={record === way.id}
              onSelect={() => saveVoicePrefs({ record: way.id })}
              className="h-full w-full"
            >
              {way.text}
            </Choice>
          </Target>
        ))}
      </div>
      <div className="kf-rows settings-card mt-3">
        <MicrophoneRow />
        <Setting id="voice.send-as">
          <Segmented<SendAs>
            label={t("settings.row.voice.send-as")}
            value={sendAs}
            options={[
              ["audio", t("vn.audioAndText")],
              ["text", t("vn.textOnly")],
            ]}
            onChange={(next) => saveVoicePrefs({ sendAs: next })}
          />
        </Setting>
      </div>
    </Section>
  );
}
