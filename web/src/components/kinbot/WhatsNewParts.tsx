// The pieces of the What's new dialog (boards "25 · What's new"): the hero, a version's rows, its fixes, the picture, the
// collapsible versions and the three states that aren't notes (loading, couldn't load, no notes). The dialog is WhatsNew.tsx.
// The shell is the rich card's (rich.css): tinted head, the tile, the footer; the styles of the rest are whats-new.css.
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  ImageOffIcon,
  LanguagesIcon,
  RefreshCwIcon,
  WifiOffIcon,
} from "../../icons";
import type { Locale } from "../../../../shared/i18n/index.mts";
import { t } from "../../lib/i18n";
import { RELEASES_URL, summaryLine, type EntryView, type NoteRow } from "../../lib/kinbot/whatsNew";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { IconTile } from "./RichCard";
import { richButton } from "./richButton";
import { WhatsNewIcon } from "./WhatsNewIcon";

const external = { target: "_blank", rel: "noopener noreferrer" } as const;

/** The faces in the hero: up to three bots, the middle one the largest. Still: the dialog is calm. */
function Crew() {
  const bots = useApp((state) => state.bots);
  const faces = Object.values(bots)
    .filter((bot) => !bot.hidden)
    .slice(0, 3);
  if (!faces.length) return null;
  // One face is the big one; two put it second, three put it in the middle.
  const big = faces.length === 1 ? 0 : 1;
  return (
    <div aria-hidden="true" className="wn-crew">
      {faces.map((bot, index) => (
        <Avatar
          key={bot.slug}
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={index === big ? 68 : 44}
          still
        />
      ))}
    </div>
  );
}

/** The tinted head: the crew, a line in the tint ("Version 0.2.2 · December 9") and the title. `line` null keeps its height, so nothing jumps when it arrives. */
export function Hero({ line, title, titleId }: { line: ReactNode | null; title: string; titleId: string }) {
  return (
    <header className="wn-hero">
      <Crew />
      <div className="wn-kicker">{line ?? " "}</div>
      <h2 id={titleId} className="kin-modal-title wn-title">
        {title}
      </h2>
    </header>
  );
}

/** A screenshot at a fixed 16:9, with the dialog's corners; it loads into the box, so the text above doesn't move. A failed one keeps the box and says so quietly. */
function NoteImage({ url, alt }: { url: string; alt: string }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  return (
    <div className="wn-image" data-state={state}>
      {state !== "failed" && (
        <img
          src={url}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setState("ready")}
          onError={() => setState("failed")}
        />
      )}
      {state === "failed" && (
        <span role="img" aria-label={t("whatsNew.imageFailed")} className="wn-image-failed">
          <ImageOffIcon size={22} aria-hidden="true" />
        </span>
      )}
    </div>
  );
}

function Row({ row, index, onGo }: { row: NoteRow; index: number; onGo: (target: string) => void }) {
  return (
    <li className="wn-row" style={{ "--i": index } as CSSProperties}>
      <IconTile tint="neutral" size={36} className="wn-tile">
        <WhatsNewIcon name={row.icon} />
      </IconTile>
      <div className="wn-row-text">
        <div className="wn-row-title">{row.title}</div>
        {row.text && <p className="wn-row-body">{row.text}</p>}
        {row.go && (
          <button type="button" className="wn-try" onClick={() => onGo(row.go!.target)}>
            {row.go.label}
            <ArrowRightIcon size={14} aria-hidden="true" />
          </button>
        )}
        {row.image && (
          <NoteImage url={row.image.url} alt={row.image.alt || t("whatsNew.imageAlt", { title: row.title })} />
        )}
      </div>
    </li>
  );
}

/** A version's notes: the "Only available in English" chip, the rows or the short list of fixes, and "And 12 more …". */
export function Notes({ view, onGo, label }: { view: EntryView; onGo: (target: string) => void; label: string }) {
  return (
    <div className="wn-notes">
      {view.english && (
        <span className="wn-chip">
          <LanguagesIcon size={14} aria-hidden="true" />
          {t("whatsNew.englishOnly")}
        </span>
      )}
      {view.rows.length > 0 && (
        <ul aria-label={label} className="wn-rows">
          {view.rows.map((row, index) => (
            <Row key={index} row={row} index={index} onGo={onGo} />
          ))}
        </ul>
      )}
      {view.fixes.length > 0 && (
        <ul aria-label={label} className="wn-fixes">
          {view.fixes.map((fix, index) => (
            <li key={index}>
              <CheckIcon size={15} aria-hidden="true" />
              <span>{fix}</span>
            </li>
          ))}
        </ul>
      )}
      {view.more && <p className="wn-more">{view.more}</p>}
    </div>
  );
}

/**
 * One version in a list of several: its number and date, a chevron, and either its notes (open) or one line of them. It opens
 * and closes with a height that eases (180 ms; none with reduced motion); the closed notes are inert, so Tab skips them.
 */
export function VersionPanel({
  view,
  open,
  onToggle,
  onGo,
  locale,
}: {
  view: EntryView;
  open: boolean;
  onToggle: () => void;
  onGo: (target: string) => void;
  locale: Locale;
}) {
  const panel = useId();
  const name = `${view.version}${view.when ? `, ${view.when}` : ""}`;
  return (
    <section className="wn-version" data-open={open ? "" : undefined}>
      <button
        type="button"
        className="wn-version-head"
        aria-expanded={open}
        aria-controls={panel}
        aria-label={t(open ? "whatsNew.hide" : "whatsNew.show", { version: name })}
        onClick={onToggle}
      >
        <span className="wn-version-name">{view.version}</span>
        {view.when && <span className="wn-version-when">{view.when}</span>}
        <ChevronDownIcon size={16} className="wn-chevron" aria-hidden="true" />
        {!open && (
          <span className="wn-version-line">{view.empty ? t("whatsNew.noNotes") : summaryLine(view, locale)}</span>
        )}
      </button>
      <div id={panel} className="wn-fold" inert={!open}>
        <div className="wn-fold-inner">
          {view.empty ? (
            <p className="wn-empty">{t("whatsNew.noNotes")}</p>
          ) : (
            <Notes view={view} onGo={onGo} label={t("whatsNew.notesFor", { version: view.version })} />
          )}
        </div>
      </div>
    </section>
  );
}

/** The skeleton has the final shape (a tile and two lines, three times), so nothing jumps when the notes arrive. */
export function Skeleton() {
  return (
    <div role="status" aria-label={t("whatsNew.loading")} className="wn-skeleton">
      {[0, 1, 2].map((index) => (
        <div key={index} className="wn-skeleton-row" aria-hidden="true">
          <span className="wn-bone wn-bone-tile" />
          <span className="wn-skeleton-lines">
            <span className="wn-bone" style={{ width: "34%" }} />
            <span className="wn-bone" style={{ width: "78%" }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** "Couldn't load the news right now": what failed and a way to try again; GitHub stays as the way out. */
export function LoadFailed({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  return (
    <div role="alert" className="wn-state">
      <WifiOffIcon size={20} aria-hidden="true" />
      <p className="wn-state-title">{t("whatsNew.failed")}</p>
      <div className="wn-state-actions">
        <button
          type="button"
          className={richButton("soft")}
          onClick={onRetry}
          disabled={busy}
          aria-busy={busy || undefined}
        >
          <RefreshCwIcon size={15} aria-hidden="true" data-spinning={busy || undefined} className="wn-retry-icon" />
          {t("whatsNew.retry")}
        </button>
        <a href={RELEASES_URL} {...external} className="wn-link">
          {t("whatsNew.viewOnGithub")}
        </a>
      </div>
    </div>
  );
}

/** A version with no file and no release text: said plainly, with GitHub as the way out. */
export function NoNotes({ url }: { url: string | null }) {
  return (
    <div className="wn-state wn-state-plain">
      <p className="wn-state-title">{t("whatsNew.noNotes")}</p>
      <a href={url ?? RELEASES_URL} {...external} className="wn-link wn-link-tint">
        {t("whatsNew.viewRelease")}
      </a>
    </div>
  );
}

/** The link that ends the list of several versions. */
export function EarlierLink() {
  return (
    <a href={RELEASES_URL} {...external} className="wn-earlier">
      {t("whatsNew.earlier")}
      <ExternalLinkIcon size={13} aria-hidden="true" />
    </a>
  );
}
