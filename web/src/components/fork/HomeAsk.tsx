// fork: the Home composer ("Ask anyone, or start a chat with one bot…"). A bot picker, @ to name a bot at the start of the
// message, attachments, and send: the message goes to a new chat with that bot, which opens with the message sent.
import { clsx } from "clsx";
import { ArrowUp, AtSign, ChevronDown, Paperclip, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { botTokens } from "../../lib/fork/botTokens";
import { askBot, useHeldAsk } from "../../lib/fork/homeActions";
import { defaultAsker, mentionMatches, parseAsk } from "../../lib/fork/home";
import type { Bot } from "../../lib/types";
import { toast, uploadAttachment, type Attachment } from "../../store";
import { Spinner } from "../ui";
import { Face } from "./HomeParts";

type Chip = { key: string; name: string; file?: Attachment };

export function HomeAsk({ bots, narrow }: { bots: readonly Bot[]; narrow: boolean }) {
  // A message that didn't go out, or is still going, outlives Home: coming back shows it.
  const held = useHeldAsk();
  const [text, setText] = useState(() => held?.text ?? "");
  const [picked, setPicked] = useState<string | null>(() => held?.slug ?? null);
  const [menu, setMenu] = useState<"bots" | null>(null);
  const [mention, setMention] = useState(0);
  const [chips, setChips] = useState<Chip[]>(
    () => held?.attachments.map((file) => ({ key: file.id, name: file.name, file })) ?? [],
  );
  const busy = !!held?.sending;
  const input = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);

  const asking = bots.filter((bot) => bot.projectId);
  const parsed = parseAsk(text, bots);
  const chosen = asking.find((bot) => bot.slug === picked) ?? defaultAsker(bots);
  // An @Name at the start wins over the picker: the picker follows what the words say.
  const bot = parsed.bot ?? chosen;
  const matches = mentionMatches(text, bots);
  const uploading = chips.some((chip) => !chip.file);
  const ready = chips.flatMap((chip) => (chip.file ? [chip.file] : []));
  const canSend = !!bot && !busy && !uploading && (parsed.message.length > 0 || ready.length > 0);

  // A send this Home came back to while it was going landed: what it sent is gone from the box.
  const sending = useRef(busy);
  useEffect(() => {
    if (sending.current && !held) {
      setText("");
      setChips([]);
    }
    sending.current = busy;
  }, [busy, held]);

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
    setText((was) =>
      mentionMatches(was, bots)
        ? `@${next.name} `
        : parseAsk(was, bots).bot
          ? `@${next.name} ${parseAsk(was, bots).message}`
          : was,
    );
    input.current?.focus();
  };

  const attach = async (list: FileList | null) => {
    const picks = [...(list ?? [])];
    if (files.current) files.current.value = "";
    for (const file of picks) {
      const key = `${file.name}:${file.size}:${Math.random()}`;
      setChips((was) => [...was, { key, name: file.name }]);
      try {
        const attachment = await uploadAttachment(file);
        setChips((was) => was.map((chip) => (chip.key === key ? { ...chip, file: attachment } : chip)));
      } catch (error) {
        setChips((was) => was.filter((chip) => chip.key !== key));
        toast(
          error instanceof Error ? `Couldn't attach ${file.name}: ${error.message}` : `Couldn't attach ${file.name}`,
        );
      }
    }
  };

  const send = async () => {
    if (!canSend || !bot) return;
    try {
      await askBot(bot, parsed.message, ready);
    } catch (error) {
      // Nothing was sent that the user can't see: the words and files stay held for another try.
      toast(error instanceof Error ? error.message : `Couldn't start a chat with ${bot.name}`);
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
        aria-label="Ask a bot"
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
          onChange={(event) => {
            setText(event.target.value);
            setMention(0);
          }}
          onKeyDown={onKey}
          aria-label="Ask anyone, or start a chat with one bot"
          placeholder="Ask anyone, or start a chat with one bot…"
          className="field-sizing-content max-h-40 min-h-6 w-full resize-none bg-transparent text-[15px] outline-none placeholder:text-text-placeholder"
        />
        {chips.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Attachments">
            {chips.map((chip) => (
              <li
                key={chip.key}
                className="flex items-center gap-1.5 rounded-md bg-fill-2 py-0.5 pr-1 pl-2 text-[12px]"
              >
                {!chip.file && <Spinner size={11} />}
                <span className="max-w-40 truncate">{chip.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${chip.name}`}
                  onClick={() => setChips((was) => was.filter((other) => other.key !== chip.key))}
                  className="grid size-5 place-items-center rounded text-muted hover:bg-hover"
                >
                  <X size={12} aria-hidden="true" />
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
            aria-label={bot ? `Chat with ${bot.name}` : "No bot to ask"}
            disabled={asking.length === 0}
            onClick={() => setMenu(menu ? null : "bots")}
            className="flex h-[30px] items-center gap-1.5 rounded-lg bg-fill-2 pr-2 pl-1 hover:bg-hover disabled:opacity-50 max-md:h-11"
          >
            {bot && <Face bot={bot} size={22} badge={false} />}
            <span className="font-display text-[12.5px] font-semibold text-bot-text">{bot?.name ?? "No bot"}</span>
            <ChevronDown size={12} aria-hidden="true" className="text-muted" />
          </button>
          <button
            type="button"
            aria-label="Mention a bot"
            title="Mention a bot"
            disabled={asking.length === 0}
            onClick={() => {
              setText((was) => (was.trimStart().startsWith("@") ? was : `@${was}`));
              input.current?.focus();
            }}
            className="grid size-[30px] place-items-center rounded-lg text-muted hover:bg-hover disabled:opacity-50 max-md:size-11"
          >
            <AtSign size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Attach files"
            title="Attach files"
            disabled={asking.length === 0}
            onClick={() => files.current?.click()}
            className="grid size-[30px] place-items-center rounded-lg text-muted hover:bg-hover disabled:opacity-50 max-md:size-11"
          >
            <Paperclip size={16} aria-hidden="true" />
          </button>
          <input ref={files} type="file" multiple hidden onChange={(event) => void attach(event.target.files)} />
          <span className="flex-1" />
          <button
            type="submit"
            aria-label="Send"
            title="Send"
            disabled={!canSend}
            className={clsx(
              "grid size-8 place-items-center rounded-[10px] max-md:size-11",
              canSend ? "bg-pill text-pill-fg hover:opacity-90" : "bg-fill-2 text-muted",
            )}
          >
            {busy ? <Spinner size={14} /> : <ArrowUp size={16} aria-hidden="true" />}
          </button>
        </div>
      </form>
      {(menu === "bots" || (matches && matches.length > 0)) && (
        <ul
          role="listbox"
          aria-label="Bots"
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
