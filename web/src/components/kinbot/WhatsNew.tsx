// "What's new" after an update (issue #200; boards "25 · What's new · …"): the dialog that opens by itself once after a version
// marked important, and from the badge in the sidebar's corner at any time. A hero with the crew and the version, the
// version's highlights as rows (an icon, a title, a line, an optional "Try it" and picture), "Full changelog on GitHub" and
// "Got it". After an update that skipped versions it lists them all, the newest open, and ends with a link to GitHub.
// The words come from the version's file (served by the gateway, in the app's language) or, with no file, from the GitHub
// release body as plain text (lib/releaseNotes). On a phone the dialog is a bottom sheet (the modal shell's).
import { useEffect, useId, useMemo, useState } from "react";
import { botTokens } from "../../lib/kinbot/botTokens";
import { t, useLocale } from "../../lib/i18n";
import { goTo } from "../../lib/kinbot/whatsNewGo";
import { isUnseen, RELEASES_URL, viewEntry } from "../../lib/kinbot/whatsNew";
import { loadWhatsNew, rememberOpened, useWhatsNew, wantRefocus } from "../../lib/kinbot/whatsNewStore";
import { openDialog, saveSettings, useApp } from "../../store";
import { Modal } from "../ui";
import { ModalFooter } from "./ModalFooter";
import { richButton } from "./richButton";
import { useClickGuard, CLICK_GUARD_MS } from "./useClickGuard";
import { EarlierLink, Hero, LoadFailed, NoNotes, Notes, Skeleton, VersionPanel } from "./WhatsNewParts";

/** The sidebar's badge and icon carry this, so the focus has somewhere to come back to when the one that opened the dialog is gone. */
export const WHATS_NEW_TRIGGER = "data-whats-new-trigger";

/**
 * A dialog that arrives by itself must not take an Enter or Space meant for something else: for the first moment they are
 * swallowed (the click guard does the same for the pointer). Nothing happens for a dialog the person opened.
 */
function useArrivalKeys(auto: boolean) {
  useEffect(() => {
    if (!auto) return;
    const since = performance.now();
    const hold = (event: KeyboardEvent) => {
      if (performance.now() - since >= CLICK_GUARD_MS) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", hold, true);
    return () => window.removeEventListener("keydown", hold, true);
  }, [auto]);
}

/** What App opens for `{ kind: "whats-new" }`; `auto` is set when the app opened it by itself. */
export function WhatsNew({ auto = false }: { auto?: boolean }) {
  const locale = useLocale();
  const seen = useApp((state) => state.settings?.whatsNewSeen ?? null);
  const { status, answer } = useWhatsNew();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const titleId = useId();
  const guard = useClickGuard("whats-new", auto);
  useArrivalKeys(auto);
  // Asked again as it opens: the gateway may have restarted on a newer version since the page loaded.
  useEffect(() => {
    void loadWhatsNew(useApp.getState().settings?.whatsNewSeen ?? null);
  }, []);

  const views = useMemo(
    () => (answer ? answer.versions.map((version) => viewEntry(version, locale)) : []),
    [answer, locale],
  );
  const newest = views[0];
  const several = views.length > 1;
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
    // Only a dialog that showed the notes counts as read; one that failed to load asks again later.
    if (status === "ready" && isUnseen(seen, current)) {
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
  const fixesOnly = !several && newest && !newest.rows.length && newest.fixes.length > 0;
  const title = t(fixesOnly ? "whatsNew.fixesTitle" : "whatsNew.title");

  let body;
  if (!answer) {
    body = status === "error" ? <LoadFailed busy={false} onRetry={() => void loadWhatsNew(seen)} /> : <Skeleton />;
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
    <Modal onClose={leave} label={t("whatsNew.title")} className="kin-whats-new w-[560px] max-w-full" bare>
      <div className="rich-tokens wn" style={botTokens("green")} data-tone="bot" {...guard}>
        <Hero line={line} title={title} titleId={titleId} />
        <div
          className="wn-body"
          data-several={several ? "" : undefined}
          aria-busy={!answer && status !== "error" ? true : undefined}
        >
          {body}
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
