// The Home composer ("Ask anyone, or start a chat with one bot…"). A bot picker, @ to name a bot at the start of the
// message, attachments, and send: the message goes to a new chat with that bot, which opens with the message sent. It is
// the conversation's composer (ComposerShell, composer.css): the same edge in the picked bot's colour, its light and its
// aura, the bot rising behind it while someone writes, the tray and Send. Its @ list opens downward, into the page.
import { clsx } from "clsx";
import { AtSignIcon, ChevronDownIcon, PaperclipIcon } from "../../icons";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { askBot } from "../../lib/kinbot/homeActions";
import { setHomeFiles, setHomeSending, setHomeText, useHomeBox } from "../../lib/kinbot/homeBox";
import { defaultAsker, mentionMatches, parseAsk } from "../../lib/kinbot/home";
import { useComposerLife } from "../../lib/kinbot/useComposerLife";
import type { Bot } from "../../lib/types";
import { toast } from "../../store";
import { PendingAttachments } from "../ChatAttachments";
import { MentionMarks } from "./composer/MentionMarks";
import { ComposerIdeas, ComposerShell, FIELD_MAX, fadeField, fitField, ideasFor } from "./composer/ComposerShell";
import { ComposerSend } from "./composer/ComposerSend";
import { Face } from "./HomeParts";

const NOBODY: readonly Bot[] = [];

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
  const called = parsed.bot ? [parsed.bot] : NOBODY;
  const matches = mentionMatches(text, bots);
  const written = parsed.message.length > 0 || chips.length > 0;
  const canSend = !!bot && !busy && written;

  const attach = (list: FileList | readonly File[] | null) => {
    const picks = [...(list ?? [])];
    if (files.current) files.current.value = "";
    // The files stay files: the new chat's draft uploads them, so Home holds nothing to release.
    setHomeFiles([...chips, ...picks.map((file) => ({ key: `${file.name}:${file.size}:${Math.random()}`, file }))]);
  };

  const life = useComposerLife({
    field: input,
    written: !!text.trim() || chips.length > 0,
    dictating: false,
    working: false,
    question: false,
    onFiles: attach,
  });

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return;
      setMenu(null);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);

  useLayoutEffect(() => {
    fitField(input.current, FIELD_MAX);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the field grows with what is written
  }, [text]);

  const pick = (next: Bot) => {
    setPicked(next.slug);
    setMenu(null);
    // A mention being typed becomes the whole name; one already finished is swapped for the new bot's.
    setHomeText(mentionMatches(text, bots) ? `@${next.name} ` : parsed.bot ? `@${next.name} ${parsed.message}` : text);
    input.current?.focus();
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
      life.sent();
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

  const listed = menu === "bots" || (matches && matches.length > 0);
  const ideas = !!bot && !text && chips.length === 0;

  return (
    <div ref={root} className="home-ask" style={botTokens(bot?.color)}>
      <ComposerShell
        life={life}
        faces={bot ? [bot] : []}
        dictating={false}
        working={false}
        compact={narrow}
        menu={
          listed && (
            <ul
              role="listbox"
              aria-label={t("home.ask.bots")}
              className="absolute top-full right-0 left-0 z-20 mt-2 max-h-72 overflow-y-auto border border-line-strong bg-elevated p-1 shadow-[var(--shadow-pop)] md:right-auto md:w-72"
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
                      "flex min-h-9 w-full items-center gap-2.5 rounded-[12px] px-2 text-left hover:bg-hover max-md:min-h-11",
                      menu !== "bots" && index === mention && "bg-hover",
                    )}
                    style={botTokens(option.color)}
                  >
                    <Face bot={option} size={24} badge={false} />
                    <span className="flex min-w-0 flex-1 items-center gap-2.5 max-md:flex-col max-md:items-start max-md:gap-0 max-md:py-1.5">
                      <span className="font-display text-[13.5px] font-semibold text-bot-text">{option.name}</span>
                      {option.label && (
                        <span className="min-w-0 max-w-full flex-1 truncate text-[12px] text-muted max-md:flex-none">
                          {option.label}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      >
        <PendingAttachments
          label={t("home.ask.attachments")}
          items={chips.map((chip) => ({
            // Not uploaded yet: a tile with the file's type, no picture to sign.
            attachment: {
              type: "file",
              id: chip.key,
              name: chip.file.name,
              mimeType: chip.file.type,
              sizeBytes: chip.file.size,
            },
            state: "ready",
          }))}
          onRemove={(key) => setHomeFiles(chips.filter((other) => other.key !== key))}
        />
        <form
          aria-label={t("home.ask.title")}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
          className="composer-controls"
        >
          <div className="kin-cmp-field" data-words={text ? "" : undefined} data-ideas={ideas ? "" : undefined}>
            <textarea
              ref={input}
              rows={1}
              value={text}
              disabled={asking.length === 0}
              readOnly={busy}
              onPointerDown={life.engage}
              onChange={(event) => {
                life.engage();
                setHomeText(event.target.value);
                setMention(0);
              }}
              onPaste={(event) => {
                const pasted = [...event.clipboardData.files];
                if (!pasted.length) return;
                event.preventDefault();
                attach(pasted);
              }}
              onKeyDown={onKey}
              onScroll={(event) => fadeField(event.currentTarget)}
              aria-label={t("home.ask.label")}
              placeholder={t("home.ask.placeholder")}
              className="scroll-thin"
            />
            <MentionMarks text={text} who={called} />
            {ideas && <ComposerIdeas first={t("home.ask.placeholder")} ideas={ideasFor(bot.name)} />}
          </div>
          <div className="kin-cmp-tray">
            <div className="kin-cmp-tools">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={menu === "bots"}
                aria-label={bot ? t("home.ask.chatWith", { bot: bot.name }) : t("home.ask.noBotToAsk")}
                disabled={asking.length === 0}
                onClick={() => setMenu(menu ? null : "bots")}
                className="home-ask-bot"
              >
                {bot && <Face bot={bot} size={22} badge={false} />}
                <span className="min-w-0 truncate font-display text-[12.5px] font-semibold text-bot-text">
                  {bot?.name ?? t("home.ask.noBot")}
                </span>
                <ChevronDownIcon size={12} aria-hidden="true" className="shrink-0 text-muted" />
              </button>
              <span className="kin-cmp-sep" aria-hidden="true" />
              <button
                type="button"
                aria-label={t("home.ask.mention")}
                title={t("home.ask.mention")}
                disabled={asking.length === 0}
                onClick={() => {
                  setHomeText(text.trimStart().startsWith("@") ? text : `@${text}`);
                  input.current?.focus();
                }}
                className="kin-cmp-tool"
              >
                <AtSignIcon size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={t("home.ask.attach")}
                title={t("home.ask.attach")}
                disabled={asking.length === 0}
                onClick={() => files.current?.click()}
                className="kin-cmp-tool"
              >
                <PaperclipIcon size={18} aria-hidden="true" />
              </button>
              <input ref={files} type="file" multiple hidden onChange={(event) => attach(event.target.files)} />
            </div>
            <ComposerSend
              stop={false}
              ready={written}
              busy={busy}
              disabled={!canSend}
              sends={life.hops}
              label={t("home.ask.send")}
              onSend={() => void send()}
            />
          </div>
        </form>
      </ComposerShell>
    </div>
  );
}
