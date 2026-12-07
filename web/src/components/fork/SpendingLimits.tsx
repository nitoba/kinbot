// fork: Settings › Bots › Spending limits (issue #56): one row per bot with its monthly limit and where it stands, and
// the minutes after which a run that has made no progress is stopped.
import { useId, useState } from "react";
import { botCapKey } from "../../lib/fork/spend";
import { setStallMinutes, useSpend, useWatchSpend } from "../../lib/fork/spendStore";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { CapEditor, SpendWindows } from "./SpendParts";
import { SettingsCard } from "./SettingRows";

function StallSetting() {
  const minutes = useSpend((s) => s.view?.stallMinutes);
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  if (minutes === undefined) return null;
  const text = draft ?? String(minutes);
  const value = Number(text);
  const valid = Number.isInteger(value) && value >= 1 && value <= 1440;
  const dirty = valid && value !== minutes;
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-3">
      <label htmlFor={id} className="text-[13.5px]">
        Stop a run with no progress after
      </label>
      <span className="kin-cap-input">
        <input
          id={id}
          inputMode="numeric"
          value={text}
          aria-invalid={!valid || undefined}
          aria-label="Minutes without progress before a run is stopped"
          onChange={(event) => {
            setDraft(event.target.value);
            setError("");
          }}
        />
      </span>
      <span className="text-[12.5px] text-muted">minutes</span>
      {dirty && (
        <Pill
          variant="soft"
          className="kin-cap-save"
          onClick={async () => {
            try {
              await setStallMinutes(value);
              setDraft(null);
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Couldn't save.");
            }
          }}
        >
          Save
        </Pill>
      )}
      {error && (
        <p role="alert" className="w-full text-[12.5px] text-danger-text">
          {error}
        </p>
      )}
      <p className="w-full text-[12.5px] text-text-subtle">
        Bots with a limit are also stopped when a run reads a great deal and writes almost nothing.
      </p>
    </div>
  );
}

export function SpendingLimits({ bots }: { bots: readonly Bot[] }) {
  useWatchSpend();
  const loaded = useSpend((s) => s.view !== null);
  const error = useSpend((s) => s.error);
  return (
    <SettingsCard>
      {!loaded && (
        <p role="status" className="px-4 py-3.5 text-[13.5px] text-text-subtle">
          {error ?? "Loading…"}
        </p>
      )}
      {loaded &&
        bots.map((bot) => (
          <div
            key={bot.slug}
            data-spend-bot={bot.slug}
            className="flex flex-col gap-3 border-b border-line px-4 py-3.5 last:border-b-0"
          >
            <div className="flex items-center gap-2.5 text-[13.5px] font-medium">
              <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={28} />
              <span className="truncate">{bot.name}</span>
            </div>
            <SpendWindows slug={bot.slug} />
            <CapEditor capKey={botCapKey(bot.slug)} name={bot.name} unit="a month" />
          </div>
        ))}
      {loaded && <StallSetting />}
    </SettingsCard>
  );
}
