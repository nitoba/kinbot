// (#296) "Only call the AI when there's something new" in the routine editor: the switch, the check its bot wrote (in its own
// words, never the script), and what it saved in the last week. The bot writes the check when it makes or changes the routine
// (server/routine-gate-mcp.mts); here the person only turns it on or off, and the editor's Save saves it with the rest.
import { ZapIcon } from "../../icons";
import { t } from "../../lib/i18n";
import type { RoutineCheck as Check } from "../../lib/kinbot/routineChecks";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { BotSwitch } from "./BotSwitch";

export function RoutineCheckBlock({
  check,
  on,
  onChange,
  bot,
  disabled,
}: {
  /** What the bot wrote, or null until it writes one. */
  check: Check | null;
  /** The switch as shown: the saved choice, or the one about to be saved. */
  on: boolean;
  onChange: (on: boolean) => void;
  bot: Pick<Bot, "name" | "shape" | "color" | "material" | "avatarImage">;
  disabled: boolean;
}) {
  const title = t("gate.check.title");
  return (
    <section className="routine-block routine-check" data-on={check && on ? "" : undefined}>
      <div className="flex min-h-[40px] items-center gap-3">
        <h3 className="routine-block-title min-w-0 flex-1">
          <ZapIcon size={17} aria-hidden="true" />
          {title}
        </h3>
        <BotSwitch checked={!!check && on} onChange={onChange} label={title} disabled={disabled || !check} />
      </div>
      {check ? (
        <>
          <div className="routine-check-card kin-swap">
            <p className="routine-check-by">
              <Avatar
                shape={bot.shape}
                color={bot.color}
                material={bot.material}
                picture={bot.avatarImage}
                size={18}
              />
              {t("gate.check.by", { bot: bot.name })}
            </p>
            <p className="routine-check-says">{check.says}</p>
          </div>
          {check.week.checked > 0 && (
            <p className="routine-check-week">
              {t("gate.check.week", { quiet: check.week.quiet, checked: check.week.checked })}
            </p>
          )}
        </>
      ) : (
        <p className="text-[12.5px] leading-[18px] text-muted">{t("gate.check.none", { bot: bot.name })}</p>
      )}
    </section>
  );
}
