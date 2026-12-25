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
  asksMore,
  botsOnDefault,
  effectiveAccessLevel,
  globalRuntimeMode,
  levelsAbove,
  parseAccessLevel,
  type AccessLevel,
} from "../../../../shared/access-level.mts";
import { openDialog, toast, useApp } from "../../store";
import { isServerOwnerOnly, serverOwnerOnlyWords, useServerOwnerOnly } from "../../lib/kinbot/people/serverOwnerOnly";
import { useRoleBots } from "../../lib/kinbot/people/roleBots";
import { needsConfirmation, setAccessLevel, setDefaultAccess } from "../../lib/kinbot/accessActions";
import { botOfProject, needsFullAccessConfirm } from "../../lib/kinbot/access";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { Modal, Pill } from "../ui";
import { AlwaysPopover, type AlwaysChoice } from "./AlwaysPopover";
import { useRuleActions } from "./ruleActions";
import { BotRulesSection } from "./ApprovalRulesList";
import { describeScope, rulesOf, useApprovalRules } from "../../lib/kinbot/approvalRules";
import { Card, Chip, Row, Rows, Section, Tile } from "./finish";
import { useThumb } from "./finish/useThumb";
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
  // Full access is the server owner's to give (organizations stage 2): off for anyone invited, said so.
  const ownerOnly = useServerOwnerOnly();
  const globalMode = globalRuntimeMode(settings);
  const own = parseAccessLevel(bot.accessLevel) ?? null;
  // Somebody whose role manages the bot is told the default with the list: the settings are the owner's.
  const told = useRoleBots((state) => state.view?.defaultLevel);
  const globalLevel = ownerOnly && told ? told : effectiveAccessLevel(null, globalMode);
  const effective = own ?? globalLevel;
  // "Use the default" is Full access too when that is the default.
  // Nobody else has it ask less than the server's owner does.
  const owners = useRoleBots((state) => state.view?.bots.find((one) => one.slug === bot.slug)?.ownersLevel);
  const locked = (level: AccessLevel | null) =>
    ownerOnly && ((level ?? globalLevel) === "full-access" || (!!owners && asksMore(owners, level ?? globalLevel)));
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
      else if (isServerOwnerOnly(error)) toast(serverOwnerOnlyWords());
      else toast(error instanceof Error ? error.message : t("access.changeFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const choose = (level: AccessLevel | null) => {
    if (busy || locked(level)) return;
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
  return { own, effective, globalLevel, busy, choose, apply, dialog, locked };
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
      <div role="radiogroup" aria-label={t("access.of", { bot: bot.name })} className="kin-access-options">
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
              data-tone={LEVEL_TINT[level]}
              className="kin-access-option kf-card"
              data-press=""
            >
              <Tile tint={LEVEL_TINT[level]}>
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
            disabled={access.busy || access.locked(null)}
            title={access.locked(null) ? serverOwnerOnlyWords() : undefined}
            onClick={() => access.choose(null)}
            className="kf-hit underline underline-offset-2 hover:text-fg disabled:opacity-60"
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
const LEVEL_TINT: Record<AccessLevel, "warn" | "bot" | "danger"> = {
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
    <ul className="kin-access-levels kin-choices mb-8">
      {ACCESS_LEVELS.map((level) => {
        const Icon = ICON[level];
        return (
          <Card
            as="li"
            key={level}
            data-level={level}
            data-current={level === current || undefined}
            selected={level === current}
            className="kin-level-card"
          >
            <div className="flex items-start justify-between gap-2">
              <Tile size={44} tint={LEVEL_TINT[level]}>
                <Icon size={22} />
              </Tile>
              {level === current && <Chip tone="bot">{t("access.default.tag")}</Chip>}
            </div>
            <div className="mt-3.5 text-[16px] leading-5 font-semibold">{accessLabel(level)}</div>
            <p className="mt-1 text-[13px] leading-[19px] text-pretty text-muted">{accessDescription(level)}</p>
          </Card>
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
    <Section className="kin-access-per-bot" title={t("access.perBot")} hint={t("access.perBot.hint")} action={action}>
      <Rows role="list">
        {shown.map((bot) => (
          <AccessRow key={bot.slug} bot={bot} />
        ))}
      </Rows>
    </Section>
  );
}

export function AccessRow({
  bot,
  plain = false,
}: {
  bot: Bot;
  /** On the bot's own page its face and name are already above. */ plain?: boolean;
}) {
  const access = useBotAccess(bot);
  // What only the server's owner gives isn't offered to anyone else; a bot that has it shows it, to be lowered.
  const levels = ACCESS_LEVELS.filter((level) => !access.locked(level) || access.effective === level);
  const track = useRef<HTMLDivElement>(null);
  const thumb = useThumb(track, access.effective, levels.length);
  return (
    <Row
      role="listitem"
      style={botTokens(bot.color)}
      className="kin-bot-row"
      lead={
        plain ? undefined : (
          <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={40} state="idle" />
        )
      }
      title={
        plain ? (
          accessLabel(access.effective)
        ) : (
          <>
            <span className="min-w-0 truncate text-bot-text">{bot.name}</span>
            {access.effective === "full-access" && <FullAccessBadge />}
          </>
        )
      }
      detail={
        access.own ? accessDescription(access.own) : t("access.defaultFor", { level: accessLabel(access.globalLevel) })
      }
      end={
        /* One track with the bot's level filled. A bot on the default has no level of its own, but it does have one in
           effect, so that one is selected and says it is the default (board "34 · Settings · Permissions"). */
        <div
          ref={track}
          role="radiogroup"
          aria-label={t("access.of", { bot: bot.name })}
          data-full={access.effective === "full-access" ? "" : undefined}
          className="kin-level-track kf-seg"
        >
          {thumb && <span aria-hidden="true" className="kf-seg-thumb" style={thumb} />}
          {levels.map((level) => {
            const selected = access.effective === level;
            const byDefault = selected && !access.own;
            return (
              <button
                key={level}
                type="button"
                role="radio"
                data-id={level}
                aria-checked={selected}
                // The segment shows a short word; its name is the level's, and says when it is only the default.
                aria-label={byDefault ? t("access.isDefault", { level: accessLabel(level) }) : accessLabel(level)}
                disabled={access.busy || access.locked(level)}
                onClick={() => access.choose(level)}
                title={
                  access.locked(level)
                    ? serverOwnerOnlyWords()
                    : byDefault
                      ? t("access.isDefault", { level: accessLabel(level) })
                      : accessLabel(level)
                }
                className="kf-seg-item"
              >
                {accessShort(level)}
              </button>
            );
          })}
        </div>
      }
    >
      <NotApplied bot={bot} />
      {access.dialog}
    </Row>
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

/** One of the lists of a question that gives a bot more freedom: what changes, what still holds. */
export function Block({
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
  const ownerOnly = useServerOwnerOnly();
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
            // "Always allow" gives the bot more freedom: the server owner's alone.
            ...(ownerOnly ? { disabled: true, detail: serverOwnerOnlyWords() } : {}),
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
            ...(access.locked("full-access") ? { disabled: true, detail: serverOwnerOnlyWords() } : {}),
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
