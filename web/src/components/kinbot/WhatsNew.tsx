// "What's new" after an update (issue #200; boards "25 · What's new · …"): the dialog that opens by itself once after a version
// marked important, and from the badge in the sidebar's corner at any time. A hero with the crew and the version, the
// version's highlights as rows (an icon, a title, a line, an optional "Try it" and picture), "Full changelog on GitHub" and
// "Got it". After an update that skipped versions it lists them all, the newest open, and ends with a link to GitHub.
// The words come from the version's file (served by the gateway, in the app's language) or, with no file, from the GitHub
// release body as plain text (lib/releaseNotes). On a phone the dialog is a bottom sheet (the modal shell's).
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { HandIcon } from "../../icons";
import { botTokens } from "../../lib/kinbot/botTokens";
import { t, useLocale } from "../../lib/i18n";
import { goTo } from "../../lib/kinbot/whatsNewGo";
import { useAccount } from "../../lib/kinbot/account/accountStore";
import { isUnseen, RELEASES_URL, viewEntry, withoutAccount } from "../../lib/kinbot/whatsNew";
import { readSystem, useSystemInfo } from "../../lib/kinbot/systemInfo";
import { forgetOpened, loadWhatsNew, rememberOpened, useWhatsNew, wantRefocus } from "../../lib/kinbot/whatsNewStore";
import { openDialog, openNeeds, saveSettings, useApp } from "../../store";
import { Modal } from "../ui";
import { ModalFooter } from "./ModalFooter";
import { richButton } from "./richButton";
import { Strip } from "./Strip";
import { useAwaitsOwner } from "./useAwaitsOwner";
import { useClickGuard, CLICK_GUARD_MS } from "./useClickGuard";
import { EarlierLink, Hero, LoadFailed, NoNotes, Notes, Skeleton, VersionPanel } from "./WhatsNewParts";

/** The sidebar's badge and icon carry this, so the focus has somewhere to come back to when the one that opened the dialog is gone. */
export const WHATS_NEW_TRIGGER = "data-whats-new-trigger";

/**
 * A dialog that arrives by itself must not take an Enter or Space meant for something else: for the first moment they are
 * swallowed, and so is a press on the backdrop, which would close it unread (the click guard does the same inside the dialog).
 * Esc closes at once: it is only ever meant for what is on top. Nothing happens for a dialog the person opened.
 */
function useArrivalGuard(auto: boolean) {
  useEffect(() => {
    if (!auto) return;
    const since = performance.now();
    const hold = (event: KeyboardEvent) => {
      if (performance.now() - since >= CLICK_GUARD_MS) return;
      if (event.key === "Enter" || event.key === " ") drop(event);
    };
    const outside = (event: MouseEvent) => {
      if (performance.now() - since >= CLICK_GUARD_MS) return;
      if (event.target instanceof Element && event.target.closest("[data-bot-modal]")) return;
      drop(event);
    };
    window.addEventListener("keydown", hold, true);
    window.addEventListener("mousedown", outside, true);
    return () => {
      window.removeEventListener("keydown", hold, true);
      window.removeEventListener("mousedown", outside, true);
    };
  }, [auto]);
}

const drop = (event: Event) => {
  event.preventDefault();
  event.stopImmediatePropagation();
};
/** The dialog left on its own: a click on its way to it must not land on the request that took its place. */
function holdClicks() {
  window.addEventListener("click", drop, true);
  window.setTimeout(() => window.removeEventListener("click", drop, true), CLICK_GUARD_MS);
}

/** True while what is in the scroller goes on below its edge: the fade there says so. */
function useMoreBelow() {
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const el = scroller.current;
    if (el) setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 8);
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    return () => observer?.disconnect();
  }, [measure]);
  return { scroller, more, onScroll: measure };
}

/** What App opens for `{ kind: "whats-new" }`; `auto` is set when the app opened it by itself. */
export function WhatsNew({ auto = false }: { auto?: boolean }) {
  const locale = useLocale();
  const seen = useApp((state) => state.settings?.whatsNewSeen ?? null);
  const { status, answer } = useWhatsNew();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const titleId = useId();
  const guard = useClickGuard("whats-new", auto);
  useArrivalGuard(auto);
  const below = useMoreBelow();
  const awaits = useAwaitsOwner();
  // Something asked for the person: a dialog they didn't ask for makes way, and comes back when it is answered.
  useEffect(() => {
    if (!auto || !awaits) return;
    forgetOpened();
    holdClicks();
    openDialog(null);
  }, [auto, awaits]);
  const running = useSystemInfo((store) => store.info?.version ?? null);
  // Asked again as it opens: the gateway may have restarted on a newer version since the page loaded.
  useEffect(() => {
    void loadWhatsNew(useApp.getState().settings?.whatsNewSeen ?? null);
  }, []);

  const noAccount = useAccount((store) => store.state?.status === "none" || store.state?.status === "setup");
  const views = useMemo(() => {
    const all = answer ? answer.versions.map((version) => viewEntry(version, locale)) : [];
    return noAccount ? all.map(withoutAccount) : all;
  }, [answer, locale, noAccount]);
  const newest = views[0];
  const several = views.length > 1;
  const missing = !several && Boolean(newest?.unreached);
  const current = answer?.current ?? null;

  const leave = () => {
    if (current) rememberOpened(current);
    openDialog(null);
    // The badge may have turned into the icon while it was open: focus goes there when nothing else has it.
    window.setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body)
        document.querySelector<HTMLElement>(`[${WHATS_NEW_TRIGGER}]`)?.focus({ preventScroll: true });
    }, 0);
  };
  const done = () => {
    // Notes on screen count as read, even while they are being asked for again; a dialog that couldn't load them asks later.
    if (answer && !missing && isUnseen(seen, current)) {
      wantRefocus();
      void saveSettings({ whatsNewSeen: current }).catch(() => {});
    }
    leave();
  };

  let line: string | null = null;
  if (several && seen) line = t("whatsNew.since", { from: seen, count: views.length });
  else if (newest)
    line = t(newest.when ? "whatsNew.versionOn" : "whatsNew.version", {
      version: newest.version,
      date: newest.when ?? "",
    });
  else if (running) line = t("whatsNew.version", { version: running }); // Loading: the line is already there
  const fixesOnly = !several && newest && !newest.rows.length && newest.fixes.length > 0;
  const title = t(fixesOnly ? "whatsNew.fixesTitle" : "whatsNew.title");

  // GitHub didn't answer the gateway: it is asked again first.
  const retry = async () => {
    if (missing) await readSystem(true).catch(() => {});
    await loadWhatsNew(seen);
  };

  let body;
  if ((!answer && status === "error") || missing) {
    body = <LoadFailed onRetry={() => void retry()} />;
  } else if (!answer) {
    body = <Skeleton />;
  } else if (several) {
    body = (
      <>
        {views.map((view, index) => (
          <VersionPanel
            key={view.version}
            view={view}
            open={open[view.version] ?? index === 0}
            onToggle={() => setOpen((now) => ({ ...now, [view.version]: !(now[view.version] ?? index === 0) }))}
            onGo={goTo}
            locale={locale}
          />
        ))}
        <EarlierLink />
      </>
    );
  } else if (!newest || newest.empty) {
    body = <NoNotes url={newest?.url ?? null} />;
  } else {
    body = <Notes view={newest} onGo={goTo} label={t("whatsNew.notesFor", { version: newest.version })} />;
  }

  return (
    <Modal onClose={leave} label={title} className="kin-whats-new w-[560px] max-w-full" bare>
      <div className="rich-tokens wn" style={botTokens("green")} data-tone="bot" {...guard}>
        <Hero line={line} title={title} titleId={titleId} />
        {awaits && !auto && (
          <Strip
            tone="warn"
            role="status"
            className="wn-waiting"
            icon={<HandIcon size={15} />}
            action={
              <button type="button" className={richButton("soft", "wn-see")} onClick={() => openNeeds()}>
                {t("whatsNew.see")}
              </button>
            }
          >
            {t("whatsNew.waiting")}
          </Strip>
        )}
        <div
          ref={below.scroller}
          onScroll={below.onScroll}
          className="wn-body"
          data-several={several ? "" : undefined}
          data-more={below.more ? "" : undefined}
          aria-busy={!answer && status !== "error" ? true : undefined}
        >
          <div className="wn-list">{body}</div>
        </div>
        <ModalFooter
          className="wn-foot"
          note={
            <a href={newest?.url ?? RELEASES_URL} target="_blank" rel="noopener noreferrer" className="wn-link">
              {t("whatsNew.fullChangelog")}
            </a>
          }
        >
          <button type="button" className={richButton("go")} onClick={done}>
            {t("whatsNew.gotIt")}
          </button>
        </ModalFooter>
      </div>
    </Modal>
  );
}
