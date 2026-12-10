// The question that rises from behind the composer (issue #227, board 38, motion/questions.html). A card a little narrower than
// the composer; its wrapper animates its height from nothing (opening about 460 ms, closing about 260 ms) with a clip, so the
// card comes up from behind the composer, which keeps its size and place. What it says and does is useQuestionDock.ts;
// this file draws it and keeps the card in view while it comes and goes. A bot's question is the bot's text: plain, never
// under the Kinbot seal. `data-kin-trusted` is not the seal: it keeps a theme's CSS off the card, so it can't hide an answer.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  ArrowDownIcon,
  CircleAlertIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  CornerDownLeftIcon,
  MonitorIcon,
  PencilIcon,
  SquareIcon,
  WifiOffIcon,
  XIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { reducedMotion } from "../../lib/kinbot/faceMotion";
import type { DockCard, QuestionDockApi } from "../../lib/kinbot/useQuestionDock";
import { botTextColor } from "../../lib/character";
import { useWorkCommand } from "../../lib/runtimeApi";
import { openDialog } from "../../store";
import { StatusFace } from "./StatusFace";
import { OptionRow } from "./OptionRow";
import { Strip } from "./Strip";
import { Pill } from "../ui";

/** Closing is faster than opening (board 38): the question goes back behind the composer in about 260 ms. */
const OUT_MS = 270;
/** The composer's height "Scroll to latest" already makes room for; a taller one pushes it up. */
const COMPOSER_PX = 84;

type Shown = { key: string; kind: "card" | "offer" };

function Face({ bot, size }: { bot: DockCard["bot"]; size: number }) {
  if (!bot) return <span className="kin-qd-face" style={{ width: size, height: size }} aria-hidden="true" />;
  return (
    <span className="kin-qd-face" aria-hidden="true">
      <StatusFace bot={bot} status="waiting" size={size} badge={false} />
    </span>
  );
}

function StopButton({ threadId, requestId }: { threadId: string; requestId: string }) {
  const stop = useWorkCommand(`${threadId}:${requestId}:stop`);
  return (
    <button
      type="button"
      className="kin-qd-stop"
      disabled={stop.disabled}
      onClick={() => void stop.send({ type: "thread.stop", threadId, stopDelegatedTasks: true })}
      aria-label={t("chat.stop")}
    >
      <SquareIcon size={10} aria-hidden="true" className="kin-icon-solid" />
      <span>{t("chat.stop")}</span>
    </button>
  );
}

const MAX_VISIBLE = 5; // board 38: five options in view at most, the rest one scroll away

/**
 * How many answers are below the fold of a card that scrolls (the card says so, and a tap takes you down), and how tall the
 * scroller may be so that no more than five show. The question scrolls with them, so a long one never pushes them out.
 */
function useHiddenOptions(scroller: { current: HTMLElement | null }, key: string) {
  const [hidden, setHidden] = useState(0);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => {
      if (!element.clientHeight) return setHidden(0); // not laid out: nothing is below any fold
      const rows = Array.from(element.querySelectorAll<HTMLElement>(".kin-qd-option"));
      const sixth = rows[MAX_VISIBLE];
      element.style.maxHeight = sixth ? `${sixth.offsetTop}px` : "";
      const fold = element.scrollTop + element.clientHeight;
      setHidden(rows.filter((row) => row.offsetTop > fold - 16).length);
    };
    const first = requestAnimationFrame(measure);
    element.addEventListener("scroll", measure, { passive: true });
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    watch?.observe(element);
    return () => {
      cancelAnimationFrame(first);
      element.removeEventListener("scroll", measure);
      watch?.disconnect();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- measured again when the card or its list changes
  }, [scroller, key]);
  return hidden;
}

function CardView({ dock, card, folded }: { dock: QuestionDockApi; card: DockCard; folded: boolean }) {
  const { question } = card;
  const scroller = useRef<HTMLDivElement>(null);
  const hiddenOptions = useHiddenOptions(scroller, `${card.key}:${question.options.length}:${folded}`);
  const sending = card.response === "submitting" || card.response === "submitted";
  const locked = sending || card.offline;
  const dim = card.hasText;
  const sentValue = !card.multi && sending ? card.chosen[0] : undefined;
  const bot = card.bot;
  const title = card.caption ? (
    <span className="kin-qd-caption" style={bot ? { color: botTextColor(bot.color) } : undefined}>
      {card.caption}
    </span>
  ) : null;
  const subtitle = folded
    ? question.options.length
      ? t("qd.collapsedSubOptions", { name: bot?.name ?? "", count: question.options.length })
      : t("qd.collapsedSub", { name: bot?.name ?? "" })
    : question.multiSelect
      ? t("card.q.multi")
      : (question.header ?? null);
  const progress =
    card.total > 1 ? (
      <span
        className="kin-qd-progress"
        role="status"
        aria-label={t("card.q.progressLabel", { at: card.step + 1, total: card.total })}
      >
        <span className="kin-qd-step">{t("qd.progress", { at: card.step + 1, total: card.total })}</span>
        <span aria-hidden="true" className="kin-qd-bars">
          {Array.from({ length: card.total }, (_, index) => (
            <i key={index} data-on={index <= card.step ? "" : undefined} />
          ))}
        </span>
      </span>
    ) : null;
  return (
    <div
      data-kin-trusted="" // not the seal: a theme's CSS never reaches what the person answers with
      className="kin-qd-card rich-tokens"
      data-folded={folded ? "" : undefined}
      data-sending={sending ? "" : undefined}
      role="group"
      aria-label={t("qd.label", { name: bot?.name ?? "" })}
      style={bot ? botTokens(bot.color) : undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) dock.escape(event);
      }}
    >
      <div ref={scroller} className="kin-qd-scroll scroll-thin">
        <header className="kin-qd-head">
          <Face bot={bot} size={folded ? 28 : 36} />
          <div className="kin-qd-headtext">
            {title}
            <strong className="kin-qd-title">{question.question}</strong>
            {subtitle && <small className="kin-qd-sub">{subtitle}</small>}
          </div>
          {card.more > 0 && !folded && <span className="kin-qd-more">{t("qd.more", { count: card.more })}</span>}
          {progress}
          {!folded && <StopButton threadId={card.threadId} requestId={card.requestId} />}
          {card.dismissable && !folded && (
            <button
              type="button"
              className="kin-qd-icon"
              aria-label={t("qd.dismiss")}
              title={t("qd.dismiss")}
              disabled={locked}
              onClick={() => dock.actions.dismiss(card.key)}
            >
              <XIcon size={16} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="kin-qd-icon kin-qd-chev"
            aria-expanded={!folded}
            aria-label={folded ? t("qd.expand") : t("qd.collapse")}
            title={folded ? t("qd.expand") : t("qd.collapse")}
            onClick={() => (folded ? dock.actions.expand : dock.actions.collapse)(card.key)}
          >
            {folded ? <ChevronUpIcon size={16} aria-hidden="true" /> : <ChevronDownIcon size={16} aria-hidden="true" />}
          </button>
        </header>
        {!folded && (
          <div className="kin-qd-body">
            {card.takeOver && bot && (
              <Strip
                tone="info"
                icon={<MonitorIcon size={15} />}
                action={
                  <Pill onClick={() => openDialog({ kind: "computer", slug: bot.slug })} className="rich-primary">
                    {t("card.q.takeOver")}
                  </Pill>
                }
              >
                {t("question.takeOver", { bot: bot.name })}
              </Strip>
            )}
            {question.options.length > 0 && (
              <div
                className="kin-qd-options"
                role="group"
                aria-label={question.question}
                data-dim={dim ? "" : undefined}
                data-checklist={card.multi ? "" : undefined}
                tabIndex={-1}
              >
                {question.options.map((option, index) => {
                  const value = option.value ?? option.label;
                  const mine = card.chosen.includes(value);
                  return (
                    <OptionRow
                      key={value}
                      style={{ "--i": index } as CSSProperties}
                      className="kin-qd-option"
                      lead={index < 9 ? index + 1 : undefined}
                      checkbox={card.multi}
                      title={option.label}
                      description={option.description}
                      selected={mine || sentValue === value}
                      busy={sentValue === value && card.response === "submitting"}
                      disabled={locked || dim}
                      trailing={
                        !card.multi && !sending ? <CornerDownLeftIcon size={15} aria-hidden="true" /> : undefined
                      }
                      {...(card.multi ? { role: "checkbox", "aria-checked": mine } : null)}
                      onClick={() => dock.actions.choose(card.key, value)}
                    />
                  );
                })}
              </div>
            )}
            {card.response === "error" && (
              <Strip
                tone="danger"
                role="alert"
                icon={<CircleAlertIcon size={15} />}
                action={
                  <Pill
                    className="rich-outline"
                    disabled={!card.retryable || locked}
                    onClick={() => dock.actions.retry(card.key)}
                  >
                    {t("needs.retry")}
                  </Pill>
                }
              >
                {t("qd.failed", { name: bot?.name ?? "" })}
              </Strip>
            )}
            {card.offline && (
              <Strip tone="warn" role="status" icon={<WifiOffIcon size={15} aria-hidden="true" />}>
                {t("qd.offline")}
              </Strip>
            )}
          </div>
        )}
      </div>
      {!folded && hiddenOptions > 0 && (
        <button
          type="button"
          className="kin-qd-scrollmore"
          onClick={() =>
            scroller.current?.scrollTo({
              top: scroller.current.scrollHeight,
              behavior: reducedMotion() ? "auto" : "smooth",
            })
          }
        >
          <ArrowDownIcon size={12} aria-hidden="true" /> {t("qd.moreOptions", { count: hiddenOptions })}
        </button>
      )}
    </div>
  );
}

function OfferView({ dock }: { dock: NonNullable<QuestionDockApi["offer"]> & { see: () => void } }) {
  return (
    <div
      data-kin-trusted=""
      className="kin-qd-card kin-qd-offer rich-tokens"
      role="group"
      aria-label={t("qd.label", { name: dock.name })}
      style={dock.bot ? botTokens(dock.bot.color) : undefined}
    >
      <header className="kin-qd-head">
        <Face bot={dock.bot} size={28} />
        <div className="kin-qd-headtext">
          <strong className="kin-qd-title">{t("qd.offerTitle", { name: dock.name })}</strong>
          <small className="kin-qd-sub">{t("qd.offerSub")}</small>
        </div>
        <Pill className="rich-primary kin-qd-see" onClick={dock.see}>
          {t("qd.see")}
        </Pill>
      </header>
    </div>
  );
}

type Target = { shown: Shown; face: string } & ({ card: DockCard } | { offer: NonNullable<QuestionDockApi["offer"]> });

/** What a card looked like, so the copy that leaves is the last one drawn (the row chosen, not the first drawing). */
const cardFace = (card: DockCard) =>
  JSON.stringify([card.chosen, card.response, card.hasText, card.offline, card.more, card.question]);

export function QuestionDock({ dock }: { dock: QuestionDockApi }) {
  const target: Target | null =
    dock.mode === "open" && dock.card
      ? { shown: { key: dock.card.key, kind: "card" }, face: cardFace(dock.card), card: dock.card }
      : dock.offer
        ? { shown: { key: dock.offer.key, kind: "offer" }, face: "", offer: dock.offer }
        : null;
  // `held` is what is drawn: it stays while it leaves, and the next one rises only after it is gone.
  const [held, setHeld] = useState<Target | null>(target);
  // It keeps up with the card while it is the one on screen, so what leaves is the card as it was last seen.
  if (target && (!held || (held.shown.key === target.shown.key && held.face !== target.face))) setHeld(target);
  const leaving = !!held && (!target || held.shown.key !== target.shown.key);
  const latest = useRef(target);
  useEffect(() => {
    latest.current = target;
  });
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setHeld(latest.current), reducedMotion() ? 0 : OUT_MS);
    return () => window.clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- a timer per change of what is held or shown
  }, [leaving, held?.shown.key, target?.shown.key]);
  const drawn = held && target && held.shown.key === target.shown.key ? target : held;

  const wrap = useRef<HTMLDivElement>(null);
  const onScreen = drawn && !leaving ? drawn.shown.key : "";
  useLayoutEffect(() => {
    if (onScreen) dock.shown(onScreen);
  });
  // Said once it is there: a live region born with its words in it is often not read.
  const arrival =
    !drawn || leaving
      ? ""
      : "card" in drawn
        ? t("qd.arrived", { name: drawn.card.bot?.name ?? "", question: drawn.card.question.question })
        : t("qd.offerTitle", { name: drawn.offer.name });
  const [said, setSaid] = useState("");
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- a live region must exist before its words do
    setSaid(arrival);
  }, [arrival]);
  const folded = !!drawn && "card" in drawn && !dock.expanded && drawn.card.key === dock.card?.key;
  // The wrapper is as tall as the card (or its first line, folded) and follows it when it grows (a failed send, a tall
  // list); the chat view learns the height too, so what floats above the composer (Scroll to latest) rides over the card.
  useLayoutEffect(() => {
    const element = wrap.current;
    const card = element?.firstElementChild as HTMLElement | null;
    const view = element?.closest<HTMLElement>(".chat-view");
    const shell = element?.parentElement?.querySelector<HTMLElement>(".composer-shell");
    if (!element || !card) return;
    const apply = () => {
      const px = leaving ? 0 : card.offsetHeight;
      element.style.height = `${px}px`;
      // The composer may be taller than usual too (the draft's note, its status line)
      const over = leaving || !shell ? 0 : Math.max(0, shell.offsetHeight - COMPOSER_PX);
      view?.style.setProperty("--kin-qd-h", `${px + over}px`);
    };
    apply();
    if (leaving || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(apply);
    watch.observe(card);
    if (shell) watch.observe(shell);
    return () => watch.disconnect();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- follows the card that is drawn, folded or leaving
  }, [drawn?.shown.key, folded, leaving]);
  useLayoutEffect(
    () => () => {
      wrap.current?.closest<HTMLElement>(".chat-view")?.style.removeProperty("--kin-qd-h");
    },
    [],
  );
  return (
    <>
      <span className="sr-only" role="status">
        {said}
      </span>
      {drawn && (
        <div
          ref={wrap}
          data-question-dock=""
          data-leaving={leaving ? "" : undefined}
          data-folded={folded ? "" : undefined}
          inert={leaving}
          className="kin-qd"
        >
          {"card" in drawn ? (
            <CardView key={drawn.shown.key} dock={dock} card={drawn.card} folded={folded} />
          ) : (
            <OfferView key={drawn.shown.key} dock={{ ...drawn.offer, see: () => dock.actions.see(drawn.offer.key) }} />
          )}
        </div>
      )}
    </>
  );
}

/** What the composer shows in its own row while a question is up: the draft set aside, and the files that wait. */
export function ComposerQuestionNotes({ dock }: { dock: QuestionDockApi }) {
  if (!dock.notes.draft && !dock.notes.files) return null;
  return (
    <div className="kin-qd-notes">
      {dock.notes.draft && (
        <p className="kin-qd-draft">
          <PencilIcon size={13} aria-hidden="true" />
          <span>{dock.notes.draft}</span>
        </p>
      )}
      {dock.notes.files && <p role="status">{dock.notes.files}</p>}
    </div>
  );
}

/** The hint and the buttons the composer's toolbar carries while a question is up (board 38: "1 a 3 para escolher", Responder). */
export function ComposerQuestionBar({ dock }: { dock: QuestionDockApi }) {
  if (dock.mode !== "open") return null;
  // One wrapper, so the composer's own rules for the buttons of its row (round, 34 px) don't reach these pills.
  return (
    <span className="kin-qd-bar" style={dock.tint}>
      {dock.hint && (
        <span className="kin-qd-hint" aria-live="polite" key={dock.hint}>
          {dock.hint}
        </span>
      )}
      {dock.backButton && (
        <button
          type="button"
          className="kin-qd-pill"
          disabled={dock.backButton.disabled}
          onClick={dock.backButton.onClick}
        >
          {dock.backButton.label}
        </button>
      )}
      {dock.primary && (
        <button
          type="button"
          className="kin-qd-pill kin-qd-pill-main"
          disabled={dock.primary.disabled}
          onClick={dock.primary.onClick}
        >
          {dock.primary.label}
        </button>
      )}
    </span>
  );
}
