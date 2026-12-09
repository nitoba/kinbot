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
  ZapIcon,
} from "../../icons";
import {
  ACCESS_DESCRIPTION,
  ACCESS_LABEL,
  ACCESS_LEVELS,
  effectiveAccessLevel,
  globalRuntimeMode,
  levelsAbove,
  parseAccessLevel,
  type AccessLevel,
} from "../../../../shared/access-level.mts";
import { toast, useApp } from "../../store";
import { needsConfirmation, setAccessLevel } from "../../lib/kinbot/accessActions";
import { botOfProject, needsFullAccessConfirm } from "../../lib/kinbot/access";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { Modal, Pill } from "../ui";
import { AlwaysPopover, type AlwaysChoice } from "./AlwaysPopover";
import { useRuleActions } from "./ruleActions";
import { BotRulesSection } from "./ApprovalRulesList";
import { describeScope, rulesOf, useApprovalRules } from "../../lib/kinbot/approvalRules";
import { ModalFooter } from "./ModalFooter";

const ICON: Record<AccessLevel, typeof HandIcon> = {
  "ask-first": HandIcon,
  "auto-review": ShieldCheckIcon,
  "full-access": ZapIcon,
};

/** The bot's level, what it resolves to, and the one way to change it (Full access asks first). */
// i18n-todo:start (the access level pickers and the Full access question, not yet translated)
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
      toast(level ? `${bot.name}: ${ACCESS_LABEL[level]}` : `${bot.name} follows the default`);
      void onSaved?.();
      return true;
    } catch (error) {
      // This page didn't know the bot wasn't at Full access (another tab changed it): ask now.
      if (needsConfirmation(error)) setConfirming({ level });
      else toast(error instanceof Error ? error.message : "Couldn't change the access level");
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
    <div data-kin-trusted="" className="kin-access mb-5">
      <div className="mb-1.5 flex items-center gap-2 px-1 text-[12.5px] text-muted">
        Access
        {access.effective === "full-access" && <FullAccessBadge />}
      </div>
      <div
        role="radiogroup"
        aria-label={`${bot.name}'s access`}
        className="flex flex-col gap-0.5 rounded-2xl bg-card p-1"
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
              className={clsx(
                "flex min-h-11 items-start gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-hover disabled:opacity-60",
                selected && "bg-active",
              )}
            >
              <Icon size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] leading-5">{ACCESS_LABEL[level]}</span>
                <span className="block text-[12.5px] leading-[18px] text-muted">{ACCESS_DESCRIPTION[level]}</span>
              </span>
              {selected && <CheckIcon size={15} aria-hidden="true" className="mt-0.5 shrink-0" />}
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
            Use default ({ACCESS_LABEL[access.globalLevel]})
          </button>
        ) : (
          <span>Following the default ({ACCESS_LABEL[access.globalLevel]}).</span>
        )}
      </div>
      <BotRulesSection bot={bot} />
      {access.dialog}
    </div>
  );
}

/** What each level means, in three cards under the list (board "07 · Settings · Permissions"). */
export function LevelCards() {
  return (
    <div className="kin-access-levels mb-7 grid grid-cols-3 gap-2.5 max-md:grid-cols-1">
      {ACCESS_LEVELS.map((level) => {
        const Icon = ICON[level];
        return (
          <div key={level} data-level={level} className="rounded-xl bg-fill-1 px-3.5 py-3">
            <div className="flex items-center gap-2 text-[13px] font-medium">
              <Icon size={14} aria-hidden="true" className={level === "full-access" ? "text-warn-text" : undefined} />
              {ACCESS_LABEL[level]}
            </div>
            <p className="mt-1.5 text-[12.5px] leading-[18px] text-text-subtle">{ACCESS_DESCRIPTION[level]}</p>
          </div>
        );
      })}
    </div>
  );
}

/** Settings → Permissions: one row per bot with a three-way control. `action` is what sits on the heading's right. */
export function AccessPerBot({ action }: { action?: ReactNode }) {
  const bots = useApp((state) => state.bots);
  const shown = Object.values(bots).filter((bot) => !bot.hidden);
  if (!shown.length) return null;
  return (
    <section aria-labelledby="kin-access-title" className="kin-access-per-bot mb-4">
      <div className="mb-2.5 flex min-h-8 items-end gap-3 pl-0.5">
        <h3 id="kin-access-title" className="flex-1 text-[14px] leading-5 font-medium">
          Access per bot
        </h3>
        {action}
      </div>
      <ul className="flex flex-col overflow-hidden rounded-[16px] border border-line bg-card">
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
    <div className="flex min-h-[66px] flex-wrap items-center gap-x-3.5 gap-y-1.5 px-4 py-3">
      <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={36} state="idle" />
      <span className="min-w-0 flex-1 basis-32">
        <span className="flex items-center gap-2 text-[13.5px]">
          <span className="truncate">{bot.name}</span>
          {access.effective === "full-access" && <FullAccessBadge />}
        </span>
        <span className="block truncate text-[12.5px] text-muted">
          {access.own ? ACCESS_DESCRIPTION[access.own] : `Default · ${ACCESS_LABEL[access.globalLevel]}`}
        </span>
        <NotApplied bot={bot} />
      </span>
      {/* One track with the bot's level filled. A bot on the default has no level of its own, but it does have one in
          effect, so that one is selected and says it is the default (board "07 · Settings · Permissions"). */}
      <div
        role="radiogroup"
        aria-label={`${bot.name}'s access`}
        className="flex shrink-0 gap-0.5 rounded-lg bg-fill-1 p-[3px]"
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
              disabled={access.busy}
              onClick={() => access.choose(level)}
              title={byDefault ? `${ACCESS_LABEL[level]} is the default` : undefined}
              className={clsx(
                "flex min-h-8 items-center gap-1.5 rounded-md px-3 text-[12.5px] transition-colors disabled:opacity-60 max-sm:min-h-11",
                selected
                  ? level === "full-access"
                    ? "bg-warn-bg text-warn-text"
                    : "bg-active text-fg"
                  : "text-muted hover:bg-hover hover:text-fg",
              )}
            >
              {ACCESS_LABEL[level]}
              {byDefault && <span className="text-[10.5px] font-normal opacity-70">default</span>}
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
      Not applied yet, retrying.
    </p>
  );
}

export function FullAccessBadge() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warn-bg px-2 py-0.5 text-[11px] font-medium text-warn-text">
      <ZapIcon size={10} aria-hidden="true" /> Full access
    </span>
  );
}

const STOPS_ASKING = [
  "Shell commands and deploys",
  "Editing and deleting files in its folder and your projects",
  "Sending email and calendar invites",
];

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
  const rules = useApp((state) => state.settings?.rules?.alwaysAsk) ?? [];
  const never = useApprovalRules((state) => rulesOf(state, bot.slug)).filter((rule) => rule.effect === "never");
  return (
    <Modal onClose={onClose} title={`Give ${bot.name} full access?`} className="w-[480px] max-w-full">
      <div className="flex flex-col gap-4 p-4 text-[13.5px]">
        {bot.shape && bot.color && (
          <div className="kin-state-in flex justify-center" aria-hidden="true">
            <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={56} state="idle" />
          </div>
        )}
        <p className="leading-5 text-muted">
          {bot.name} will run commands, edit files and use connected apps without asking you first, in every chat and
          room.
        </p>
        <Block title="Stops asking" items={STOPS_ASKING} icon={<CircleCheckIcon size={14} aria-hidden="true" />} />
        <Block
          title="Still blocked — your Never rules (Kinbot enforces these)"
          items={
            never.length
              ? never.map((rule) => describeScope(rule.scope))
              : ["No Never rules yet. Add some in Settings → Permissions."]
          }
          icon={<BanIcon size={14} aria-hidden="true" />}
          warn
        />
        <Block
          title="Told to ask anyway — your Always Ask rules"
          items={rules.length ? rules : ["No rules yet. Add some in Settings → Permissions."]}
          icon={<HandIcon size={14} aria-hidden="true" />}
          warn
        />
        <p className="text-[12.5px] text-muted">
          Never rules are enforced by Kinbot. The Always Ask list is only an instruction {bot.name} follows; nothing
          stops it if it doesn't, so only give full access to a bot you trust.
        </p>
      </div>
      <ModalFooter note={`Change anytime in ${bot.name} › Permissions`}>
        <Pill variant="soft" onClick={onClose}>
          Cancel
        </Pill>
        <Pill onClick={onConfirm} className="kin-state-btn bg-warn text-on-warn">
          <ShieldOffIcon size={14} aria-hidden="true" /> Give full access
        </Pill>
      </ModalFooter>
    </Modal>
  );
}

function Block({ title, items, warn, icon }: { title: string; items: string[]; warn?: boolean; icon?: ReactNode }) {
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
      <ul className="flex flex-col gap-0.5 text-[13px] leading-5">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

// i18n-todo:end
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
