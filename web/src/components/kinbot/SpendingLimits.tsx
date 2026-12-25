// Settings › Bots › Spending limits (issue #56): one row per bot with its monthly limit and where it stands, and
// the minutes after which a run that has made no progress is stopped.
import { useId, useState } from "react";
import { botCapKey } from "../../lib/kinbot/spend";
import { setStallMinutes, useSpend, useWatchSpend } from "../../lib/kinbot/spendStore";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { botTokens } from "../../lib/kinbot/botTokens";
import { TimerOffIcon } from "../../icons";
import { Bone, BoneFace, ErrorNote, Loading, Rows, Tile } from "./finish";
import { CapEditor, SpendWindows } from "./SpendParts";
import { t } from "../../lib/i18n";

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
    <div className="kf-row">
      <div className="kf-row-main">
        <Tile>
          <TimerOffIcon size={19} />
        </Tile>
        <div className="kf-row-copy">
          <label htmlFor={id} className="kf-row-title">
            {t("limits.stopAfter")}
          </label>
          <p className="kf-row-detail">{t("limits.alsoStopped")}</p>
          {error && (
            <p role="alert" className="kf-row-detail" data-tone="danger">
              {error}
            </p>
          )}
        </div>
      </div>
      <div className="kf-row-end">
        {dirty && (
          <Pill
            variant="soft"
            className="kin-cap-save"
            onClick={async () => {
              try {
                await setStallMinutes(value);
                setDraft(null);
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : t("limits.saveFailed"));
              }
            }}
          >
            {t("words.save")}
          </Pill>
        )}
        <span className="kin-cap-input kin-cap-minutes">
          <input
            id={id}
            inputMode="numeric"
            value={text}
            aria-invalid={!valid || undefined}
            aria-label={t("limits.minutesLabel")}
            onChange={(event) => {
              setDraft(event.target.value);
              setError("");
            }}
          />
          <span>{t("limits.minutes")}</span>
        </span>
      </div>
    </div>
  );
}

export function SpendingLimits({ bots }: { bots: readonly Bot[] }) {
  useWatchSpend();
  const loaded = useSpend((s) => s.view !== null);
  const error = useSpend((s) => s.error);
  const priced = useSpend((s) => s.view?.pricedModels);
  const uncapped = useSpend((s) => bots.some((bot) => !s.view?.caps[botCapKey(bot.slug)]));
  if (!loaded && error) return <ErrorNote>{error}</ErrorNote>;
  return (
    <Loading
      loading={!loaded}
      label={t("words.loading")}
      skeleton={
        <div className="kf-rows settings-card">
          {bots.map((bot) => (
            <div key={bot.slug} className="kin-spend-row">
              <div className="flex items-center gap-3.5">
                <BoneFace size={40} />
                <div className="flex flex-col gap-2">
                  <Bone width={96} height={11} radius={6} />
                  <Bone width={168} height={30} radius={10} />
                </div>
              </div>
              <div className="flex gap-6">
                {[0, 1, 2].map((index) => (
                  <Bone key={index} width={64} height={34} radius={8} />
                ))}
              </div>
            </div>
          ))}
        </div>
      }
    >
      <Rows>
        {bots.map((bot) => (
          <div key={bot.slug} data-spend-bot={bot.slug} className="kf-row kin-spend-row" style={botTokens(bot.color)}>
            <div className="flex min-w-0 items-start gap-3.5">
              <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={40} />
              <div className="min-w-0 flex-1">
                <div className="kf-two mb-2 truncate text-[14.5px] leading-5 font-semibold text-bot-text">
                  {bot.name}
                </div>
                <CapEditor capKey={botCapKey(bot.slug)} name={bot.name} unit="a month" quiet />
              </div>
            </div>
            <SpendWindows slug={bot.slug} />
          </div>
        ))}
        <StallSetting />
      </Rows>
      {priced === 0 && uncapped && <p className="kf-section-note">{t("spend.noPrices")}</p>}
    </Loading>
  );
}
