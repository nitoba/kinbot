// Settings › Permissions › "Rules per bot" (issue #62): each bot's "Always allow" and "Never allow" rules, editable and removable.
// These are enforced: the gateway answers T3's approval requests with them (server/approval-enforcer.mts), and a bot with a
// Never rule runs where T3 asks about every action, so "Never" holds at every level, Full access included. The "Always ask" and
// "Allow without asking" lists below are different: they are instructions in a bot's prompt, and the page says so.
import { clsx } from "clsx";
import { BanIcon, PlusIcon, ShieldCheckIcon, XIcon } from "../../icons";
import { useEffect, useState } from "react";
import { effectiveAccessLevel, globalRuntimeMode } from "../../../../shared/access-level.mts";
import { APPROVAL_KINDS, hasNever, hasNeverOnCommands, type ApprovalKind } from "../../../../shared/approval-rules.mts";
import {
  addApprovalRule,
  describeScope,
  editApprovalRule,
  loadApprovalRules,
  removeApprovalRule,
  rulesOf,
  useApprovalRules,
  type ApprovalRule,
  type RuleEffect,
  type RuleScope,
} from "../../lib/kinbot/approvalRules";
import type { Bot } from "../../lib/types";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Select } from "./Select";
import { t } from "../../lib/i18n";

const kindName = (kind: ApprovalKind): string => t(`rules.kind.${kind}`);
const INPUT =
  "h-9 min-w-0 rounded-lg border border-line bg-fill-1 px-3 text-[13px] outline-none focus:border-line-strong max-sm:h-11";
const message = (error: unknown) => (error instanceof Error ? error.message : t("rules.saveFailed"));

export function ApprovalRulesPerBot() {
  const bots = useApp((state) => state.bots);
  const shown = Object.values(bots).filter((bot) => !bot.hidden);
  useEffect(() => void loadApprovalRules(), []);
  if (!shown.length) return null;
  return (
    <section
      aria-labelledby="kin-rules-title"
      data-kin-trusted=""
      data-setting="permissions.bot-rules"
      className="kin-rules-per-bot mb-4"
    >
      <div className="mb-2.5 pl-0.5">
        <h3 id="kin-rules-title" className="text-[14px] leading-5 font-medium">
          {t("rules.perBot")}
        </h3>
        <p className="mt-0.5 text-[12.5px] leading-[18px] text-muted">{t("rules.perBot.hint")}</p>
      </div>
      <ul className="flex flex-col overflow-hidden rounded-[16px] border border-line bg-card">
        {shown.map((bot) => (
          <li key={bot.slug} className="border-b border-line last:border-b-0">
            <BotRules bot={bot} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The bot's Details panel: the same list, under its access level, without the bot's own header. */
export function BotRulesSection({ bot }: { bot: Bot }) {
  useEffect(() => void loadApprovalRules(), []);
  return (
    <div className="kin-bot-rules mt-3 rounded-2xl bg-card" data-kin-trusted="" data-setting="bot-rules">
      <div className="px-3 pt-2.5 text-[12.5px] text-muted">{t("rules.title")}</div>
      <BotRules bot={bot} compact />
    </div>
  );
}

function BotRules({ bot, compact = false }: { bot: Bot; compact?: boolean }) {
  const rules = useApprovalRules((state) => rulesOf(state, bot.slug));
  const settings = useApp((state) => state.settings);
  const level = effectiveAccessLevel(bot.accessLevel ?? null, globalRuntimeMode(settings));
  return (
    <div className="px-4 py-3" data-bot={bot.slug}>
      {!compact && (
        <div className="flex min-h-9 items-center gap-3">
          <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={28} state="idle" />
          <span className="min-w-0 flex-1 truncate text-[13.5px]">{bot.name}</span>
          <span className="shrink-0 text-[12.5px] text-muted">{t("rules.count", { count: rules.length })}</span>
        </div>
      )}
      {hasNever(rules) && (
        <p className="mt-1.5 text-[12.5px] leading-[18px] text-muted" data-rule-mode="">
          {t("rules.mode", { bot: bot.name })}{" "}
          {level === "full-access"
            ? t("rules.mode.full")
            : level === "ask-first"
              ? t("rules.mode.ask")
              : t("rules.mode.auto")}
        </p>
      )}
      {hasNeverOnCommands(rules) && (
        <p className="mt-1 text-[12.5px] leading-[18px] text-muted" data-rule-files="">
          {t("rules.files")}
        </p>
      )}
      {hasNever(rules) && bot.accessPending && (
        <p role="status" data-rule-pending="" className="mt-1.5 text-[12.5px] leading-[18px] text-warn-text">
          {t("rules.pending", { bot: bot.name })}
        </p>
      )}
      {rules.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1.5">
          {rules.map((rule) => (
            <RuleRow key={rule.id} bot={bot} rule={rule} />
          ))}
        </ul>
      )}
      <AddRule bot={bot} />
    </div>
  );
}

function RuleRow({ bot, rule }: { bot: Bot; rule: ApprovalRule }) {
  const [error, setError] = useState<string | null>(null);
  const run = (job: Promise<unknown>) =>
    job.then(
      () => setError(null),
      (failure) => setError(message(failure)),
    );
  const text =
    rule.scope.type === "command"
      ? rule.scope.prefix
      : rule.scope.type === "kind"
        ? kindName(rule.scope.kind)
        : rule.scope.name;
  const other: RuleEffect = rule.effect === "never" ? "allow" : "never";
  return (
    <li data-rule={rule.effect} className="kin-state-in flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => void run(editApprovalRule(bot.slug, rule.id, { effect: other }))}
        aria-label={t("rules.flip", {
          from: rule.effect === "never" ? t("rules.never.long") : t("rules.allow.long"),
          to: other === "never" ? t("rules.never.long") : t("rules.allow.long"),
        })}
        title={t("rules.change")}
        className={clsx(
          "kin-state-btn inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium max-sm:min-h-11",
          rule.effect === "never" ? "bg-danger-bg text-danger-text" : "bg-success-bg text-success-text",
        )}
      >
        {rule.effect === "never" ? (
          <BanIcon size={13} aria-hidden="true" />
        ) : (
          <ShieldCheckIcon size={13} aria-hidden="true" />
        )}
        {rule.effect === "never" ? t("rules.never.short") : t("rules.allow.long")}
      </button>
      {rule.scope.type === "kind" ? (
        <span className="min-w-0 flex-1 text-[13px]">{text}</span>
      ) : (
        <label className="flex min-w-0 flex-1 basis-40 items-center gap-2 text-[12.5px] text-muted">
          <span className="shrink-0">
            {rule.scope.type === "command"
              ? t("rules.scope.command")
              : rule.scope.type === "tool"
                ? t("rules.scope.tool")
                : t("rules.scope.app")}
          </span>
          <input
            defaultValue={text}
            aria-label={`${describeScope(rule.scope)}`}
            onBlur={(event) => {
              const value = event.currentTarget.value.trim();
              if (!value || value === text) return void (event.currentTarget.value = text);
              void run(editApprovalRule(bot.slug, rule.id, { scope: withText(rule.scope, value) }));
            }}
            className={clsx(INPUT, "min-w-0 flex-1 font-mono text-fg")}
          />
        </label>
      )}
      <button
        type="button"
        aria-label={t("rules.remove", { scope: describeScope(rule.scope) })}
        onClick={() => void run(removeApprovalRule(bot.slug, rule.id))}
        className="kin-state-btn grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-fg max-sm:size-11"
      >
        <XIcon size={14} aria-hidden="true" />
      </button>
      {error && (
        <p role="alert" className="basis-full text-[12.5px] text-danger-text">
          {error}
        </p>
      )}
    </li>
  );
}

function withText(scope: RuleScope, value: string): RuleScope {
  return scope.type === "command"
    ? { type: "command", prefix: value }
    : scope.type === "tool"
      ? { type: "tool", name: value }
      : scope.type === "app"
        ? { type: "app", name: value }
        : scope;
}

type Pick = "command" | "tool" | "app" | ApprovalKind;
function AddRule({ bot }: { bot: Bot }) {
  const [open, setOpen] = useState(false);
  const [effect, setEffect] = useState<RuleEffect>("never");
  const [pick, setPick] = useState<Pick>("command");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const typed = pick === "command" || pick === "tool" || pick === "app";
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="kin-state-btn mt-2 inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-muted hover:bg-hover hover:text-fg max-sm:min-h-11"
      >
        <PlusIcon size={13} aria-hidden="true" />{" "}
        <span className="block min-w-0 truncate">{t("rules.addFor", { bot: bot.name })}</span>
      </button>
    );
  const submit = async () => {
    const scope: RuleScope =
      pick === "command"
        ? { type: "command", prefix: text }
        : pick === "tool"
          ? { type: "tool", name: text }
          : pick === "app"
            ? { type: "app", name: text }
            : { type: "kind", kind: pick };
    setBusy(true);
    try {
      await addApprovalRule(bot.slug, effect, scope);
      setText("");
      setError(null);
      setOpen(false);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="kin-state-in mt-2 flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!typed || text.trim()) void submit();
      }}
    >
      <Select<RuleEffect>
        aria-label={t("rules.type")}
        value={effect}
        onChange={setEffect}
        className={INPUT}
        options={[
          { value: "never", label: t("rules.never.long") },
          { value: "allow", label: t("rules.allow.long") },
        ]}
      />
      <Select<Pick>
        aria-label={t("rules.covers")}
        value={pick}
        onChange={setPick}
        className={INPUT}
        options={[
          { value: "command", label: t("rules.scope.command") },
          { value: "tool", label: t("rules.pick.tool") },
          { value: "app", label: t("rules.pick.app") },
          ...APPROVAL_KINDS.map((kind) => ({ value: kind, label: kindName(kind) })),
        ]}
      />
      {typed && (
        <input
          aria-label={t("rules.nameOrCommand")}
          value={text}
          onChange={(event) => setText(event.target.value)}
          // i18n-ok: example commands and app names
          placeholder={pick === "command" ? "git push" : pick === "tool" ? "Run mcp_t3-code_launch" : "Gmail"}
          className={clsx(INPUT, "flex-1 basis-40 font-mono")}
        />
      )}
      {(pick === "file-change" || pick === "file-read") && (
        <p className="basis-full text-[12.5px] leading-[18px] text-muted" data-rule-hint="">
          {pick === "file-change" ? t("rules.hint.change") : t("rules.hint.read")}
        </p>
      )}
      <button
        type="submit"
        disabled={busy || (typed && !text.trim())}
        className="kin-state-btn inline-flex min-h-8 items-center rounded-lg bg-primary px-3 text-[12.5px] font-medium text-on-primary disabled:opacity-50 max-sm:min-h-11"
      >
        {t("rules.addRule")}
      </button>
      <button
        type="button"
        onClick={() => setOpen(false)}
        className="kin-state-btn inline-flex min-h-8 items-center rounded-lg px-2 text-[12.5px] text-muted hover:bg-hover max-sm:min-h-11"
      >
        {t("rules.cancel")}
      </button>
      {error && (
        <p role="alert" className="basis-full text-[12.5px] text-danger-text">
          {error}
        </p>
      )}
    </form>
  );
}
