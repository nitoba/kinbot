// a bot's access level (delivery 4; "07 · Settings · Permissions" and "04 · Needs you · Always menu" in
// docs/design). The picker for the Details panel, the segmented control for Settings, and the "Always for <bot>"
// menu on an approval card. Every one of them goes through setAccessLevel, so the saved level and the
// threads' runtime modes never disagree.
import { t } from "../../lib/i18n";
import { useRef, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import {
  BanIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  HandIcon,
  ListChecksIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  WandSparklesIcon,
  ZapIcon,
} from "../../icons";
import {
  ACCESS_LEVELS,
  botsOnDefault,
  effectiveAccessLevel,
  globalRuntimeMode,
  levelsAbove,
  parseAccessLevel,
  type AccessLevel,
} from "../../../../shared/access-level.mts";
import { openDialog, toast, useApp } from "../../store";
import { needsConfirmation, setAccessLevel, setDefaultAccess } from "../../lib/kinbot/accessActions";
import { botOfProject, needsFullAccessConfirm } from "../../lib/kinbot/access";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { Tile } from "./finish";
import { Modal, Pill } from "../ui";
import { AlwaysPopover, type AlwaysChoice } from "./AlwaysPopover";
import { useRuleActions } from "./ruleActions";
import { BotRulesSection } from "./ApprovalRulesList";
import { describeScope, rulesOf, useApprovalRules } from "../../lib/kinbot/approvalRules";
import { ModalFooter } from "./ModalFooter";
import { accessDescription, accessLabel, accessShort } from "../../lib/kinbot/accessWords";
import { botTokens } from "../../lib/kinbot/botTokens";

const ICON: Record<AccessLevel, typeof HandIcon> = {
  "ask-first": HandIcon,
  "auto-review": WandSparklesIcon,
  "full-access": ZapIcon,
};

/** The bot's level, what it resolves to, and the one way to change it (Full access asks first). */
export function useBotAccess(bot: Bot, onSaved?: () => unknown) {
  const settings = useApp((state) => state.settings);
  const globalMode = globalRuntimeMode(settings);
  const own = parseAccessLevel(bot.accessLevel) ?? null;
  const effective = effectiveAccessLevel(own, globalMode);
  const globalLevel = effectiveAccessLevel(null, globalMode);
  const [busy, setBusy] = useState(false);
  // The choice waiting for confirmation: a level, or null for "Use default" when that is Full access.
  const [confirming, setConfirming] = useState<{ level: AccessLevel | null } | null>(null);

  /** Saves the level. Resolves false when it didn't save. `confirmed`: the user answered the Full access question. */
  const apply = async (level: AccessLevel | null, confirmed = false) => {
    setBusy(true);
    try {
      await setAccessLevel(bot, level, confirmed);
      toast(
        level
          ? t("access.changed", { bot: bot.name, level: accessLabel(level) })
          : t("access.followsDefault", { bot: bot.name }),
      );
      void onSaved?.();
      return true;
    } catch (error) {
      // This page didn't know the bot wasn't at Full access (another tab changed it): ask now.
      if (needsConfirmation(error)) setConfirming({ level });
      else toast(error instanceof Error ? error.message : t("access.changeFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const choose = (level: AccessLevel | null) => {
    if (busy) return;
    if (needsFullAccessConfirm(effective, level, globalLevel)) setConfirming({ level });
    else void apply(level);
  };
  const dialog = confirming ? (
    <FullAccessConfirm
      bot={bot}
      onClose={() => setConfirming(null)}
      onConfirm={() => {
        const { level } = confirming;
        setConfirming(null);
        void apply(level, true);
      }}
    />
  ) : null;
  return { own, effective, globalLevel, busy, choose, apply, dialog };
}

/** Details panel: the three levels with what each means, and "Use default". */
export function AccessSection({ bot }: { bot: Bot }) {
  const access = useBotAccess(bot);
  return (
    <div data-kin-trusted="" className="kin-access details-section">
      <div className="details-section-head gap-2">
        {t("access.heading")}
        {access.effective === "full-access" && <FullAccessBadge />}
      </div>
      <div
        role="radiogroup"
        aria-label={t("access.of", { bot: bot.name })}
        className="kin-access-options"
      >
        {ACCESS_LEVELS.map((level) => {
          const Icon = ICON[level];
          const selected = access.effective === level;
          return (
            <button
              key={level}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={access.busy}
              onClick={() => access.choose(level)}
              data-selected={selected ? "" : undefined}
              data-tone={LEVEL_TONE[level]}
              className="kin-access-option kf-card"
              data-press=""
            >
              <Tile tint={LEVEL_TONE[level]}>
                <Icon size={18} />
              </Tile>
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] leading-5 font-medium">{accessLabel(level)}</span>
                <span className="block text-[12.5px] leading-[18px] text-pretty text-muted">
                  {accessDescription(level)}
                </span>
              </span>
              <span className="kin-access-mark">{selected && <CheckIcon size={12} aria-hidden="true" />}</span>
            </button>
          );
        })}
      </div>
      <NotApplied bot={bot} />
      <div className="mt-1.5 flex min-h-8 items-center px-1 text-[12.5px] text-muted">
        {access.own ? (
          <button
            type="button"
            disabled={access.busy}
            onClick={() => access.choose(null)}
            className="underline underline-offset-2 hover:text-fg disabled:opacity-60"
          >
            {t("access.useDefault", { level: accessLabel(access.globalLevel) })}
          </button>
        ) : (
          <span>{t("access.followingDefault", { level: accessLabel(access.globalLevel) })}</span>
        )}
      </div>
      <BotRulesSection bot={bot} />
      {access.dialog}
    </div>
  );
}

/** The tile colour each level wears on the cards ("34 · Settings · Permissions"): amber asks, the bot's colour reviews, red doesn't ask. */
const LEVEL_TONE: Record<AccessLevel, string> = {
  "ask-first": "warn",
  "auto-review": "bot",
  "full-access": "danger",
};

/**
 * What each level means, in three cards (board "34 · Settings · Permissions"). The card of the level a bot gets when it has none of
 * its own says "Default". They explain; the level of each bot is set below, and the default beside it.
 */
export function LevelCards({ current }: { current: AccessLevel }) {
  return (
    <ul className="kin-access-levels mb-8 grid grid-cols-[repeat(auto-fit,minmax(min(100%,190px),1fr))] gap-3">
      {ACCESS_LEVELS.map((level) => {
        const Icon = ICON[level];
        return (
          <li
            key={level}
            data-level={level}
            data-current={level === current || undefined}
            data-tone={LEVEL_TONE[level]}
            className="kin-level-card rounded-[20px] border border-line bg-surface-raised p-4"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="kin-level-tile grid size-11 place-items-center rounded-[14px]">
                <Icon size={22} aria-hidden="true" />
              </span>
              {level === current && (
                <span className="kin-level-tag rounded-full px-2.5 py-0.5 text-[12px] font-medium">
                  {t("access.default.tag")}
                </span>
              )}
            </div>
            <div className="mt-3 text-[16px] leading-5 font-semibold">{accessLabel(level)}</div>
            <p className="mt-1 text-[13px] leading-[19px] text-text-subtle">{accessDescription(level)}</p>
          </li>
        );
      })}
    </ul>
  );
}

/** Settings → Permissions: one row per bot with a three-way control. `action` is what sits on the heading's right. */
export function AccessPerBot({ action }: { action?: ReactNode }) {
  const bots = useApp((state) => state.bots);
  const shown = Object.values(bots).filter((bot) => !bot.hidden);
  if (!shown.length) return null;
  return (
    <section aria-labelledby="kin-access-title" className="kin-access-per-bot mb-8">
      <div className="mb-2.5 flex min-h-8 flex-wrap items-end gap-x-3 gap-y-2 pl-0.5">
        <div className="min-w-0 flex-[1_1_160px]">
          <h3 id="kin-access-title" className="text-[15.5px] leading-6 font-semibold">
            {t("access.perBot")}
          </h3>
          <p className="text-[12.5px] text-text-subtle">{t("access.perBot.hint")}</p>
        </div>
        {action}
      </div>
      <ul className="flex flex-col overflow-hidden rounded-[20px] border border-line bg-surface-raised">
        {shown.map((bot) => (
          <li key={bot.slug} className="border-b border-line last:border-b-0">
            <AccessRow bot={bot} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function AccessRow({ bot }: { bot: Bot }) {
  const access = useBotAccess(bot);
  return (
    <div
      style={botTokens(bot.color)}
      className="flex min-h-[72px] flex-wrap items-center gap-x-3.5 gap-y-1.5 px-4 py-3"
    >
      <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={40} state="idle" />
      <span className="min-w-0 flex-1 basis-32">
        <span className="flex items-center gap-2 text-[14.5px] font-medium text-bot-text">
          <span className="truncate">{bot.name}</span>
          {access.effective === "full-access" && <FullAccessBadge />}
        </span>
        <span className="block truncate text-[12.5px] text-muted">
          {access.own
            ? accessDescription(access.own)
            : t("access.defaultFor", { level: accessLabel(access.globalLevel) })}
        </span>
        <NotApplied bot={bot} />
      </span>
      {/* One track with the bot's level filled. A bot on the default has no level of its own, but it does have one in
          effect, so that one is selected and says it is the default (board "34 · Settings · Permissions"). */}
      <div
        role="radiogroup"
        aria-label={t("access.of", { bot: bot.name })}
        className="kin-level-track flex shrink-0 gap-0.5 rounded-xl bg-fill-1 p-[3px]"
      >
        {ACCESS_LEVELS.map((level) => {
          const selected = access.effective === level;
          const byDefault = selected && !access.own;
          return (
            <button
              key={level}
              type="button"
              role="radio"
              aria-checked={selected}
              // The segment shows a short word; its name is the level's, and says when it is only the default.
              aria-label={byDefault ? t("access.isDefault", { level: accessLabel(level) }) : accessLabel(level)}
              disabled={access.busy}
              onClick={() => access.choose(level)}
              title={byDefault ? t("access.isDefault", { level: accessLabel(level) }) : accessLabel(level)}
              className={clsx(
                "flex min-h-9 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] transition-colors disabled:opacity-60 max-md:min-h-11",
                selected
                  ? level === "full-access"
                    ? "bg-warn-bg text-warn-text"
                    : "bg-surface-raised text-fg shadow-sm"
                  : "text-muted hover:bg-hover hover:text-fg",
              )}
            >
              {accessShort(level)}
              {byDefault && <span className="text-[10.5px] font-normal opacity-70">{t("access.default")}</span>}
            </button>
          );
        })}
      </div>
      {access.dialog}
    </div>
  );
}

/** The saved level hasn't reached all of the bot's threads; the gateway keeps retrying. */
function NotApplied({ bot }: { bot: Bot }) {
  if (!bot.accessPending) return null;
  return (
    <p role="status" className="kin-access-pending mt-1.5 px-1 text-[12.5px] text-warn-text">
      {t("access.notApplied")}
    </p>
  );
}

export function FullAccessBadge() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warn-bg px-2 py-0.5 text-[11px] font-medium text-warn-text">
      <ZapIcon size={10} aria-hidden="true" /> {accessLabel("full-access")}
    </span>
  );
}

const stopsAsking = () => [t("access.stops.commands"), t("access.stops.files"), t("access.stops.mail")];

/** "Give Atlas full access?": what stops asking, and what the bot is only told to ask about (the Always Ask rules). */
export function FullAccessConfirm({
  bot,
  onClose,
  onConfirm,
}: {
  bot: Pick<Bot, "name"> & Partial<Pick<Bot, "shape" | "color" | "avatarImage" | "slug">>;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const never = useApprovalRules((state) => rulesOf(state, bot.slug)).filter((rule) => rule.effect === "never");
  return (
    <FullAccessQuestion
      title={t("access.confirm.title", { bot: bot.name })}
      face={
        bot.shape &&
        bot.color && (
          <div className="kin-state-in flex justify-center" aria-hidden="true">
            <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={56} state="idle" />
          </div>
        )
      }
      lede={t("access.confirm.lede", { bot: bot.name })}
      never={never.map((rule) => describeScope(rule.scope))}
      note={t("access.confirm.note", { bot: bot.name })}
      footer={t("access.confirm.footer", { bot: bot.name })}
      give={t("access.confirm.give")}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}

/** The same question for the default: it names the bots it reaches now, the ones with no level of their own. */
export function DefaultFullAccessConfirm({
  onClose,
  onConfirm,
}: {
  onClose: () => void;
  /** With the slugs of the bots the question named. */
  onConfirm: (bots: string[]) => void;
}) {
  const bots = useApp((state) => state.bots);
  const reached = botsOnDefault(Object.values(bots));
  const rules = useApprovalRules((state) => state.rules);
  const never = reached.flatMap((bot) =>
    rulesOf({ rules }, bot.slug)
      .filter((rule) => rule.effect === "never")
      .map((rule) => `${bot.name}: ${describeScope(rule.scope)}`),
  );
  return (
    <FullAccessQuestion
      title={t("access.confirm.default.title")}
      lede={t("access.confirm.default.lede")}
      reaches={
        <Block
          title={t("access.confirm.default.reaches")}
          // The bot writes its own name; its face and its folder's name tell two alike apart.
          items={reached.map((bot) => (
            <span key={bot.slug} className="flex min-w-0 items-center gap-2 py-0.5" data-bot={bot.slug}>
              {bot.shape && bot.color && (
                <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={20} />
              )}
              <span className="min-w-0 truncate">{bot.name}</span>
              <span className="min-w-0 truncate text-[12px] text-text-subtle">{bot.slug}</span>
            </span>
          ))}
          none={t("access.confirm.default.reachesNone")}
          icon={<ZapIcon size={14} aria-hidden="true" />}
          warn
        />
      }
      never={never}
      note={t("access.confirm.default.note")}
      footer={t("access.confirm.default.footer")}
      give={t("access.confirm.default.give")}
      onClose={onClose}
      onConfirm={() => onConfirm(reached.map((bot) => bot.slug))}
    />
  );
}

/** The default's question as a dialog of its own: what "Toggle Auto-review" in the search palette opens. */
const closeDialog = () => openDialog(null);
export function DefaultFullAccessDialog() {
  return (
    <DefaultFullAccessConfirm
      onClose={closeDialog}
      onConfirm={(bots) => {
        closeDialog();
        void setDefaultAccess("full-access", bots).then(
          () => toast(t("access.isDefault", { level: accessLabel("full-access") })),
          (error) => {
            // It reaches a bot the question didn't name: ask again.
            if (needsConfirmation(error)) openDialog({ kind: "default-full-access" });
            else toast(error instanceof Error ? error.message : t("access.changeFailed"));
          },
        );
      }}
    />
  );
}

function FullAccessQuestion({
  title,
  face,
  lede,
  reaches,
  never,
  note,
  footer,
  give,
  onClose,
  onConfirm,
}: {
  title: string;
  face?: ReactNode;
  lede: string;
  reaches?: ReactNode;
  never: string[];
  note: string;
  footer: string;
  give: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const rules = useApp((state) => state.settings?.rules?.alwaysAsk) ?? [];
  return (
    <Modal onClose={onClose} title={title} className="w-[480px] max-w-full">
      <div className="flex flex-col gap-4 p-4 text-[13.5px]">
        {face}
        <p className="leading-5 text-muted">{lede}</p>
        {reaches}
        <Block
          title={t("access.confirm.stops")}
          items={stopsAsking()}
          icon={<CircleCheckIcon size={14} aria-hidden="true" />}
        />
        <Block
          title={t("access.confirm.never")}
          items={never.length ? never : [t("access.confirm.neverNone")]}
          icon={<BanIcon size={14} aria-hidden="true" />}
          warn
        />
        <Block
          title={t("access.confirm.ask")}
          items={rules.length ? rules : [t("access.confirm.askNone")]}
          icon={<HandIcon size={14} aria-hidden="true" />}
          warn
        />
        <p className="text-[12.5px] text-muted">{note}</p>
      </div>
      <ModalFooter className="kin-delete-foot" note={footer}>
        <Pill variant="soft" onClick={onClose}>
          {t("access.confirm.cancel")}
        </Pill>
        <Pill onClick={onConfirm} className="kin-state-btn bg-warn whitespace-nowrap text-on-warn">
          <ShieldOffIcon size={14} aria-hidden="true" /> {give}
        </Pill>
      </ModalFooter>
    </Modal>
  );
}

function Block({
  title,
  items,
  none,
  warn,
  icon,
}: {
  title: string;
  items: ReactNode[];
  /** Said in Kinbot's words, not as an item, when there is none. */
  none?: string;
  warn?: boolean;
  icon?: ReactNode;
}) {
  return (
    <div className={clsx("rounded-xl px-3 py-2.5", warn ? "border border-warn/30 bg-warn-bg" : "bg-card")}>
      <div
        className={clsx(
          "mb-1 flex items-center gap-1.5 text-[12.5px] font-medium",
          warn ? "text-warn-text" : "text-success-text",
        )}
      >
        {icon}
        {title}
      </div>
      {none && !items.length ? (
        <p className="text-[13px] leading-5">{none}</p>
      ) : (
        <ul className="flex flex-col gap-0.5 text-[13px] leading-5">
          {items.map((item, index) => (
            <li key={index} className="break-words">
              {item}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The "Always for <bot>" control on an approval card: remember this answer for the bot ("Always allow" or "Never allow", with
 * the scope it would cover said in words), or raise the bot's access so it stops asking for this kind of request.
 * "Never allow" is offered at every level, Full access included: it is the one rule T3 can't be talked out of.
 */
export function AlwaysForBot({
  threadId,
  item,
  answer,
  disabled,
}: {
  threadId: string;
  item: unknown;
  /** Answers this request. Resolves false when the answer didn't go out. */
  answer: (decision: "accept" | "decline") => Promise<boolean>;
  disabled?: boolean;
}) {
  const bot = useApp((state) => botOfProject(state.bots, state.threads[threadId]?.projectId));
  if (!bot) return null;
  return <AlwaysMenu bot={bot} item={item} answer={answer} disabled={disabled} />;
}

function AlwaysMenu({
  bot,
  item,
  answer,
  disabled,
}: {
  bot: Bot;
  item: unknown;
  answer: (decision: "accept" | "decline") => Promise<boolean>;
  disabled?: boolean;
}) {
  // A raised level answers the request that prompted it, once the level has saved.
  const access = useBotAccess(bot, () => answer("accept"));
  const rules = useRuleActions(bot, item, answer);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const above = levelsAbove(access.effective);
  const offer = rules.offer;
  const choices: AlwaysChoice[] = [
    {
      label: t("approval.always.once"),
      detail: t("approval.always.onceDetail"),
      icon: <CheckIcon size={15} />,
      onSelect: () => void answer("accept"),
    },
    ...(offer && !offer.blockedBy && offer.canAllow
      ? [
          {
            label: t("approval.always.allow", { bot: bot.name }),
            detail: t("approval.always.allowDetail", { scope: describeScope(offer.scope) }),
            icon: <ShieldCheckIcon size={15} />,
            onSelect: () => void rules.remember("allow"),
          } satisfies AlwaysChoice,
        ]
      : []),
    ...(offer && !offer.blockedBy
      ? [
          {
            label: t("approval.always.never", { bot: bot.name }),
            detail: t("approval.always.neverDetail", { scope: describeScope(offer.scope) }),
            icon: <BanIcon size={15} />,
            warn: true,
            onSelect: () => void rules.remember("never"),
          } satisfies AlwaysChoice,
        ]
      : []),
    ...above.map<AlwaysChoice>((level) =>
      level === "full-access"
        ? {
            label: t("approval.always.full", { bot: bot.name }),
            detail: t("approval.always.fullDetail", { bot: bot.name }),
            icon: <ShieldOffIcon size={15} />,
            warn: true,
            onSelect: () => access.choose("full-access"),
          }
        : {
            label: t("approval.always.level", {
              level: t(`approval.level.${level === "ask-first" ? "ask-first" : "auto-review"}`),
              bot: bot.name,
            }),
            detail: t("approval.always.levelDetail"),
            icon: <ListChecksIcon size={15} />,
            onSelect: () => void access.apply(level),
          },
    ),
  ];
  if (choices.length < 2) return null;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        disabled={disabled || access.busy || rules.busy}
        aria-label={t("approval.always.trigger", { bot: bot.name })}
        onClick={() => setAnchor(trigger.current?.getBoundingClientRect() ?? null)}
        className="kin-state-btn rich-soft inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3.5 text-[13px] font-medium hover:bg-hover disabled:opacity-50 max-sm:h-12 max-sm:w-full max-sm:justify-center max-sm:text-[15px]"
      >
        {t("approval.always")} <ChevronDownIcon size={13} aria-hidden="true" className="text-muted" />
      </button>
      {anchor && <AlwaysPopover choices={choices} anchor={anchor} onClose={() => setAnchor(null)} />}
      {access.dialog}
    </>
  );
}
