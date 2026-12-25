// The new bot's first screen ("41 · First wave · New bot", issue #287): start from a template. "Everyday" shows Home, Money,
// Health, Travel, Studies and My day; "For coders" the technical ones; "From scratch" goes to the usual face-and-name step.
// A card is picked as a whole (the radio is the card); Create makes the bot from it with its two routines, paused.
import type { KeyboardEvent } from "react";
import {
  BookOpenIcon,
  CalendarClockIcon,
  CheckIcon,
  CodeIcon,
  HeartPulseIcon,
  HomeIcon,
  PlaneIcon,
  ServerIcon,
  SparklesIcon,
  SunIcon,
  WalletIcon,
  XIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import { botColor } from "../../lib/character";
import { templatesIn, type BotTemplate, type TemplateGroup } from "../../lib/kinbot/everydayBots";
import { Card, Tile } from "./finish";
import { Segmented } from "./Segmented";

const ICONS: Record<string, typeof HomeIcon> = {
  home: HomeIcon,
  money: WalletIcon,
  health: HeartPulseIcon,
  travel: PlaneIcon,
  studies: BookOpenIcon,
  myday: SunIcon,
  reviewer: CodeIcon,
  server: ServerIcon,
};

export type TemplateTab = TemplateGroup | "scratch";

export function TemplatesHead({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex items-start gap-3 px-5 pt-4 pb-3.5">
      <Tile size={40} tint="var(--action)">
        <SparklesIcon size={18} aria-hidden="true" />
      </Tile>
      <div className="min-w-0 flex-1">
        <h2 className="kin-modal-title">{t("newBotUi.templates.title")}</h2>
        <p className="text-[13px] text-muted">{t("newBotUi.templates.lede")}</p>
      </div>
      <button
        type="button"
        data-action
        aria-label={t("words.close")}
        onClick={onClose}
        className="grid size-[30px] shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-fg max-md:size-11"
      >
        <XIcon size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

export function TemplatesBody({
  tab,
  onTab,
  picked,
  onPick,
  disabled,
}: {
  tab: TemplateGroup;
  onTab: (tab: TemplateTab) => void;
  picked: BotTemplate;
  onPick: (entry: BotTemplate) => void;
  disabled: boolean;
}) {
  const list = templatesIn(tab);
  // Arrows move the pick along the cards, as a radio group does.
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = list[(list.indexOf(picked) + step + list.length) % list.length]!;
    onPick(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-template="${next.id}"]`)?.focus();
  };
  return (
    <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-1 pb-5">
      <Segmented<TemplateTab>
        label={t("newBotUi.templates.tabs")}
        value={tab}
        onChange={onTab}
        className="max-w-full self-start"
        items={[
          { id: "everyday", label: t("newBotUi.templates.everyday") },
          { id: "coders", label: t("newBotUi.templates.coders") },
          { id: "scratch", label: t("newBotUi.templates.scratch") },
        ]}
      />
      <div
        key={tab}
        role="radiogroup"
        aria-label={t("newBotUi.templates.tabs")}
        className="kin-templates kf-enter"
        onKeyDown={move}
      >
        {list.map((entry) => {
          const Icon = ICONS[entry.id] ?? SparklesIcon;
          const tint = botColor(entry.color);
          const chosen = entry === picked;
          return (
            <Card
              key={entry.id}
              as="button"
              type="button"
              role="radio"
              aria-checked={chosen}
              tabIndex={chosen ? 0 : -1}
              data-template={entry.id}
              // The pick wears the app's colour, as the board draws it; each card's corner keeps its own.
              tint={chosen ? "var(--action)" : tint}
              selected={chosen}
              press
              disabled={disabled}
              onClick={() => onPick(entry)}
              className="kin-template"
            >
              <span className="kin-template-head">
                <Tile size={36} tint={tint}>
                  <Icon size={17} aria-hidden="true" />
                </Tile>
                <b>{entry.name}</b>
                {chosen && (
                  <span className="kin-template-check" aria-hidden="true">
                    <CheckIcon size={13} />
                  </span>
                )}
              </span>
              <span className="kin-template-sub">{entry.sub}</span>
              <span className="kin-template-routines">
                <CalendarClockIcon size={13} aria-hidden="true" />
                <span className="truncate">{entry.routines.map((item) => item.title).join(" · ")}</span>
              </span>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

/** The foot's note: the template that is picked, by its own face and name (its card may be scrolled away), and what comes with it. */
export function TemplatesNote({ entry }: { entry: BotTemplate }) {
  const Icon = ICONS[entry.id] ?? SparklesIcon;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5 text-[12.5px] text-muted max-md:basis-full">
      <Tile size={32} tint={botColor(entry.color)}>
        <Icon size={15} aria-hidden="true" />
      </Tile>
      <span className="min-w-0">
        <b className="block font-semibold text-fg">{entry.name}</b>
        {t("newBotUi.templates.routines", { count: entry.routines.length })}
      </span>
    </span>
  );
}
