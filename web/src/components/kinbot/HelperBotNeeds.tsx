// one Needs you card for each helper bot a bot asked for ("Bots can make helper bots" is "Ask me first"). It shows who asked (the bot's
// name as it wrote it, and its slug, which it can't choose), the name it wants and what it wrote: its first task and its standing role. Those are
// the bot's words, drawn as plain text in a quote block with a caption, never as markup. Approve makes the bot; Decline says no. Either tells the bot.
import { BotIcon, CheckIcon, XIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import { HELPER_BOTS_COPY, type HelperBotsRequestSummary } from "../../../../shared/helper-bots.mts";
import { answerHelperRequest, loadHelperRequests, useHelperRequests } from "../../lib/kinbot/helperBots";
import { Pill } from "../ui";

const FOLD_MS = 240;
const copy = HELPER_BOTS_COPY.card;

/** The requests as they stand plus the ones that just left, kept `FOLD_MS` longer so a card can fold away before it goes. */
function useFolding(requests: HelperBotsRequestSummary[]) {
  const shown = useRef(requests);
  const [leaving, setLeaving] = useState<HelperBotsRequestSummary[]>([]);
  useEffect(() => {
    const now = new Set(requests.map((request) => request.id));
    const gone = shown.current.filter((request) => !now.has(request.id));
    shown.current = requests;
    if (!gone.length) return;
    setLeaving((current) => [
      ...current,
      ...gone.filter((request) => !current.some((entry) => entry.id === request.id)),
    ]);
    const timer = setTimeout(
      () => setLeaving((current) => current.filter((entry) => !gone.some((request) => request.id === entry.id))),
      FOLD_MS,
    );
    return () => clearTimeout(timer);
  }, [requests]);
  return [
    ...requests.map((request) => ({ request, leaving: false })),
    ...leaving.filter((entry) => !now(requests, entry.id)).map((request) => ({ request, leaving: true })),
  ];
}
const now = (requests: HelperBotsRequestSummary[], id: string) => requests.some((request) => request.id === id);

/** The cards, or nothing when no bot waits on an answer. */
export function HelperBotNeeds() {
  const requests = useHelperRequests((state) => state.requests);
  useEffect(() => void loadHelperRequests(), []);
  const rows = useFolding(requests);
  if (!rows.length) return null;
  return (
    <ul
      aria-label={HELPER_BOTS_COPY.needs.section}
      className="flex flex-col gap-2 px-1 pt-2 pb-1"
      data-helper-requests={requests.length}
    >
      {rows.map(({ request, leaving }) => (
        <HelperBotCard key={request.id} request={request} leaving={leaving} />
      ))}
    </ul>
  );
}

function Words({ label, text }: { label: string; text: string }) {
  return (
    <div className="kin-hb-field">
      <span className="kin-hb-label">{label}</span>
      {/* Text, not markdown: a React text node, in a block that says whose words they are. */}
      <blockquote className="kin-hb-quote" data-untrusted="">
        {text}
      </blockquote>
    </div>
  );
}

export function HelperBotCard({ request, leaving = false }: { request: HelperBotsRequestSummary; leaving?: boolean }) {
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = (which: "approve" | "decline") => {
    setBusy(which);
    setError(null);
    answerHelperRequest(request.id, which).catch((cause: unknown) => {
      setError(cause instanceof Error && cause.message ? cause.message : copy.failed);
      setBusy(null);
    });
  };
  return (
    <li className="kin-hb-card" data-leaving={leaving ? "" : undefined} data-helper-request={request.id}>
      <div className="kin-hb-head">
        <BotIcon size={16} aria-hidden="true" />
        <h3 className="min-w-0 flex-1 text-[14px] font-semibold [overflow-wrap:anywhere]">
          {copy.title(request.creator.name, request.creator.slug)}
        </h3>
      </div>
      <div className="kin-hb-body">
        <p className="kin-hb-from">{copy.from(request.creator.slug)}</p>
        <div className="kin-hb-field">
          <span className="kin-hb-label">{copy.nameLabel}</span>
          <span className="kin-hb-name">{request.name}</span>
        </div>
        {request.label && (
          <div className="kin-hb-field">
            <span className="kin-hb-label">{copy.jobLabel}</span>
            <span className="text-[13.5px] [overflow-wrap:anywhere]">{request.label}</span>
          </div>
        )}
        {request.brief && <Words label={copy.briefLabel} text={request.brief} />}
        {request.instructions && <Words label={copy.instructionsLabel} text={request.instructions} />}
        {(request.brief || request.instructions) && <p className="kin-hb-caption">{copy.untrusted}</p>}
        {error && (
          <p role="alert" className="text-[13px] text-danger-text">
            {error}
          </p>
        )}
        <div className="kin-hb-actions">
          <Pill loading={busy === "approve"} disabled={leaving || busy !== null} onClick={() => answer("approve")}>
            <CheckIcon size={14} aria-hidden="true" /> {busy === "approve" ? copy.approving : copy.approve}
          </Pill>
          <Pill
            variant="ghost"
            loading={busy === "decline"}
            disabled={leaving || busy !== null}
            onClick={() => answer("decline")}
          >
            <XIcon size={14} aria-hidden="true" /> {busy === "decline" ? copy.declining : copy.decline}
          </Pill>
        </div>
      </div>
    </li>
  );
}
