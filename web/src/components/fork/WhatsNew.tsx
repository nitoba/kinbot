// fork: "What's new" (delivery 8, frame "07 · Modal · What's new"): the release the app runs, as a dialog. A hero with the
// crew's faces and the version, the release's highlights as rows (label, then its sentence), "Full changelog" on GitHub
// and "Got it". The words come from lib/releaseNotes (plain text, never HTML); the toast after an automatic update opens it.
import { useEffect, useMemo, useState } from "react";
import { ExternalLink, Sparkles } from "lucide-react";
import { api, type ReleaseInfo } from "../../lib/api";
import { parseReleaseNotes } from "../../lib/releaseNotes";
import { openDialog, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Modal, Pill, Spinner } from "../ui";

/** The release to show: the one running, else the newest one the gateway knows. */
export async function loadRelease(): Promise<ReleaseInfo | null> {
  const info = await api.system();
  return info.current ?? info.latest ?? null;
}

/** The faces in the hero: up to three bots, the middle one the largest. */
function Crew() {
  const bots = useApp((state) => state.bots);
  const faces = Object.values(bots)
    .filter((bot) => !bot.hidden)
    .slice(0, 3);
  if (!faces.length) return null;
  // One face is the big one; two put it second, three put it in the middle.
  const big = faces.length === 1 ? 0 : 1;
  return (
    <div aria-hidden="true" className="flex items-end -space-x-2.5">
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

export function WhatsNewView({ release }: { release: ReleaseInfo }) {
  const notes = useMemo(() => parseReleaseNotes(release.notes), [release.notes]);
  return (
    <>
      <div className="flex flex-col items-center gap-2.5 bg-bot-bg px-6 pt-[26px] pb-[18px] text-center">
        <Crew />
        <div className="text-[12px] font-semibold text-bot-text">
          Version {release.version}
          {notes.stats && <span className="font-normal text-muted"> · {notes.stats}</span>}
        </div>
        <h2 id="kin-whats-new-title" className="kin-modal-title !text-[22px]">
          What's new
        </h2>
      </div>
      <ul
        aria-label={`Release notes for v${release.version}`}
        className="flex min-h-0 flex-col gap-3 overflow-y-auto px-6 py-4"
      >
        {notes.highlights.map((item, index) => (
          <li key={index} className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="grid size-[30px] shrink-0 place-items-center rounded-[9px] bg-fill-1 text-bot-text"
            >
              <Sparkles size={15} />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[13.5px] font-semibold">{item.label ?? item.text}</span>
              {item.label && <span className="text-[12.5px] text-muted">{item.text}</span>}
            </span>
          </li>
        ))}
        {notes.highlights.length === 0 && (
          <li className="text-[13px] text-muted">{notes.footer ?? "This release has no highlights to show."}</li>
        )}
        {notes.highlights.length > 0 && notes.footer && (
          <li className="text-[12.5px] text-text-subtle">{notes.footer}</li>
        )}
      </ul>
    </>
  );
}

const close = () => openDialog(null);

/** What App opens for `{ kind: "whats-new" }`. */
export function WhatsNew() {
  const [release, setRelease] = useState<ReleaseInfo | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    loadRelease()
      .then((next) => live && (next ? setRelease(next) : setFailed(true)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);
  return (
    <Modal
      onClose={close}
      label="What's new"
      className="kin-whats-new w-[560px] max-w-full [&_.bot-mobile-only-header]:hidden"
    >
      <div className="flex min-h-0 flex-col">
        {release ? (
          <WhatsNewView release={release} />
        ) : (
          <div
            role={failed ? "alert" : "status"}
            className="grid min-h-40 place-items-center px-6 text-[13px] text-muted"
          >
            {failed ? "Couldn't load the release notes. Try again later." : <Spinner size={18} />}
          </div>
        )}
        <div className="kin-modal-foot">
          {release ? (
            <a
              href={release.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 text-[12.5px] text-muted hover:text-fg hover:underline"
            >
              Full changelog <ExternalLink size={12} aria-hidden="true" />
            </a>
          ) : null}
          <span className="flex-1" />
          <Pill onClick={close}>Got it</Pill>
        </div>
      </div>
    </Modal>
  );
}
