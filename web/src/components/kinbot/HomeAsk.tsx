// The Home composer ("Ask anyone, or start a chat with one bot…"). A bot picker, @ to name a bot at the start of the
// message, attachments, and send: the message goes to a new chat with that bot, which opens with the message sent.
import { clsx } from "clsx";
import { ArrowUpIcon, AtSignIcon, ChevronDownIcon, PaperclipIcon, XIcon } from "../../icons";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { askBot } from "../../lib/kinbot/homeActions";
import { setHomeFiles, setHomeSending, setHomeText, useHomeBox } from "../../lib/kinbot/homeBox";
import { defaultAsker, mentionMatches, parseAsk } from "../../lib/kinbot/home";
import type { Bot } from "../../lib/types";
import { toast } from "../../store";
import { Spinner } from "../ui";
import { Face } from "./HomeParts";

export function HomeAsk({ bots, narrow }: { bots: readonly Bot[]; narrow: boolean }) {
  // The words and files live outside the box, so leaving Home while a chat is being made loses neither.
  const { text, files: chips, sending: busy } = useHomeBox();
  const [picked, setPicked] = useState<string | null>(null);
  const [menu, setMenu] = useState<"bots" | null>(null);
  const [mention, setMention] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);

  const asking = bots.filter((bot) => bot.projectId);
  const parsed = parseAsk(text, bots);
  const chosen = asking.find((bot) => bot.slug === picked) ?? defaultAsker(bots);
  // An @Name at the start wins over the picker: the picker follows what the words say.
  const bot = parsed.bot ?? chosen;
  const matches = mentionMatches(text, bots);
  const canSend = !!bot && !busy && (parsed.message.length > 0 || chips.length > 0);

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return;
      setMenu(null);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);

  const pick = (next: Bot) => {
    setPicked(next.slug);
    setMenu(null);
    // A mention being typed becomes the whole name; one already finished is swapped for the new bot's.
    setHomeText(mentionMatches(text, bots) ? `@${next.name} ` : parsed.bot ? `@${next.name} ${parsed.message}` : text);
    input.current?.focus();
  };

  const attach = (list: FileList | null) => {
    const picks = [...(list ?? [])];
    if (files.current) files.current.value = "";
    // The files stay files: the new chat's draft uploads them, so Home holds nothing to release.
    setHomeFiles([...chips, ...picks.map((file) => ({ key: `${file.name}:${file.size}:${Math.random()}`, file }))]);
  };

  const send = async () => {
    if (!canSend || !bot) return;
    setHomeSending(true);
    try {
      // Once the chat exists the message is its own, and askBot empties the box.
      await askBot(
        bot,
        parsed.message,
        chips.map((chip) => chip.file),
      );
    } catch (error) {
      // No chat was made: the words and files stay in the box for another try, even if the user has left Home.
      toast(error instanceof Error ? error.message : t("home.ask.failed", { bot: bot.name }));
    } finally {
      setHomeSending(false);
    }
  };

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (matches?.length && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      setMention((was) => (was + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
    } else if (matches?.length && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      pick(matches[Math.min(mention, matches.length - 1)]!);
    } else if (event.key === "Escape" && (menu || matches)) {
      event.preventDefault();
      setMenu(null);
    } else if (event.key === "Enter" && !event.shiftKey && !narrow) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <div ref={root} className="relative" style={botTokens(bot?.color)}>
      <form
        aria-label={t("home.ask.title")}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
        className="flex flex-col gap-2.5 rounded-[18px] border border-line bg-fill-1 px-4 pt-3.5 pb-3 focus-within:border-line-strong"
      >
        <textarea
          ref={input}
          rows={1}
          value={text}
          disabled={asking.length === 0}
          readOnly={busy}
          onChange={(event) => {
            setHomeText(event.target.value);
            setMention(0);
          }}
          onKeyDown={onKey}
          aria-label={t("home.ask.label")}
          placeholder={t("home.ask.placeholder")}
          className="field-sizing-content max-h-40 min-h-6 w-full resize-none bg-transparent text-[15px] outline-none placeholder:text-text-placeholder"
        />
        {chips.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label={t("home.ask.attachments")}>
            {chips.map((chip) => (
              <li
                key={chip.key}
                className="flex items-center gap-1.5 rounded-md bg-fill-2 py-0.5 pr-1 pl-2 text-[12px]"
              >
                <span className="max-w-40 truncate">{chip.file.name}</span>
                <button
                  type="button"
                  aria-label={t("home.ask.remove", { name: chip.file.name })}
                  onClick={() => setHomeFiles(chips.filter((other) => other.key !== chip.key))}
                  className="grid size-5 place-items-center rounded text-muted hover:bg-hover"
                >
                  <XIcon size={12} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={menu === "bots"}
            aria-label={bot ? t("home.ask.chatWith", { bot: bot.name }) : t("home.ask.noBotToAsk")}
            disabled={asking.length === 0}
            onClick={() => setMenu(menu ? null : "bots")}
            className="flex h-[30px] min-w-0 items-center gap-1.5 rounded-lg bg-fill-2 pr-2 pl-1 hover:bg-hover disabled:opacity-50 max-md:h-11"
          >
            {bot && <Face bot={bot} size={22} badge={false} />}
            <span className="min-w-0 truncate font-display text-[12.5px] font-semibold text-bot-text">
              {bot?.name ?? t("home.ask.noBot")}
            </span>
            <ChevronDownIcon size={12} aria-hidden="true" className="shrink-0 text-muted" />
          </button>
          <button
            type="button"
            aria-label={t("home.ask.mention")}
            title={t("home.ask.mention")}
            disabled={asking.length === 0}
            onClick={() => {
              setHomeText(text.trimStart().startsWith("@") ? text : `@${text}`);
              input.current?.focus();
            }}
            className="grid size-[30px] place-items-center rounded-lg text-muted hover:bg-hover disabled:opacity-50 max-md:size-11"
          >
            <AtSignIcon size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={t("home.ask.attach")}
            title={t("home.ask.attach")}
            disabled={asking.length === 0}
            onClick={() => files.current?.click()}
            className="grid size-[30px] place-items-center rounded-lg text-muted hover:bg-hover disabled:opacity-50 max-md:size-11"
          >
            <PaperclipIcon size={16} aria-hidden="true" />
          </button>
          <input ref={files} type="file" multiple hidden onChange={(event) => attach(event.target.files)} />
          <span className="flex-1" />
          <button
            type="submit"
            aria-label={t("home.ask.send")}
            title={t("home.ask.send")}
            disabled={!canSend}
            className={clsx(
              "grid size-8 place-items-center rounded-[10px] max-md:size-11",
              canSend ? "bg-pill text-pill-fg hover:opacity-90" : "bg-fill-2 text-muted",
            )}
          >
            {busy ? <Spinner size={14} /> : <ArrowUpIcon size={16} aria-hidden="true" />}
          </button>
        </div>
      </form>
      {(menu === "bots" || (matches && matches.length > 0)) && (
        <ul
          role="listbox"
          aria-label={t("home.ask.bots")}
          className="absolute right-0 left-0 z-20 mt-1.5 max-h-72 overflow-y-auto rounded-xl border border-line-strong bg-elevated p-1 shadow-[var(--shadow-pop)] md:right-auto md:w-72"
        >
          {(menu === "bots" ? asking : (matches ?? [])).map((option, index) => (
            <li
              key={option.slug}
              role="option"
              aria-selected={menu === "bots" ? option.slug === bot?.slug : index === mention}
            >
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(option)}
                className={clsx(
                  "flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2 text-left hover:bg-hover max-md:min-h-11",
                  menu !== "bots" && index === mention && "bg-hover",
                )}
                style={botTokens(option.color)}
              >
                <Face bot={option} size={24} badge={false} />
                <span className="font-display text-[13.5px] font-semibold text-bot-text">{option.name}</span>
                {option.label && <span className="min-w-0 flex-1 truncate text-[12px] text-muted">{option.label}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
