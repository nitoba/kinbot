// "The answer stopped here" (section 54), under an answer that was cut: why, and "Go on from here". With a call to an app nobody knows
// the end of, the person looks and says whether it went through before anything goes on.
import { useState } from "react";
import { appOf, sendsMail, type CutAnswer, type CutSaid } from "../../../../shared/cut-answer.mts";
import { A_GAP } from "../../../../shared/reserve.mts";
import { CircleHelpIcon, ListChecksIcon, MailIcon, SquareIcon } from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { goOnCut, leaveCut, useCut } from "../../lib/kinbot/cutAnswer";
import { when } from "../../lib/kinbot/reserveModel";
import { toast } from "../../store";
import { Pill } from "../ui";
import { Tile } from "./finish";
import { toolWords as words } from "./ReserveCard";

/** A tool's name, whose dot stays with the word before it. */
const toolWords = (tool: string) => words(tool).replaceAll(" · ", "\u00a0· ");
const WHY = {
  you: ["cut.you", "cut.youText"],
  restart: ["cut.here", "cut.restart"],
  connection: ["cut.here", "cut.connection"],
  "too-long": ["cut.long", "cut.longText"],
} as const;

export function CutAnswerCard({ threadId, name }: { threadId: string; name: string }) {
  const cut = useCut(threadId);
  return cut ? <Card key={cut.runId} cut={cut} threadId={threadId} name={name} /> : null;
}

function Card({ cut, threadId, name }: { cut: CutAnswer; threadId: string; name: string }) {
  const [busy, setBusy] = useState<CutSaid | "go" | "leave" | "sent">(null);
  const press = (what: NonNullable<typeof busy>, work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(what);
    work().then(
      () => setBusy(what === "leave" ? null : "sent"), // the answer that goes on takes this card's place
      (error: Error & { code?: string }) => {
        setBusy(null);
        toast(t(error.code === "moved" ? "cut.moved" : "cut.failed"));
      },
    );
  };
  const goOn = (said: CutSaid) => () => press(said ?? "go", () => goOnCut(threadId, cut.runId, said));
  const sent = busy === "sent";
  const [title, text] = WHY[cut.why];
  const tools = cut.unsure.filter((tool) => tool !== A_GAP);
  const asks = cut.unsure.length > 0;
  const { open } = cut;
  const app = open && appOf(open.tool);
  const mail = !!open && sendsMail(open.tool);
  const warn = asks || cut.why === "restart" || cut.why === "connection";
  const leave = (
    <Pill
      variant="soft"
      disabled={sent}
      loading={busy === "leave"}
      onClick={() => press("leave", () => leaveCut(threadId, cut.runId))}
    >
      {t("cut.leave")}
    </Pill>
  );
  return (
    <section
      className="kin-cut fade-up"
      data-tone={warn ? "warn" : undefined}
      data-cut={cut.why}
      role="status"
      aria-label={t(title)}
    >
      <Tile size={42} tint={warn ? "warn" : undefined}>
        {cut.why === "too-long" ? <ListChecksIcon size={19} /> : <SquareIcon size={19} />}
      </Tile>
      <div className="kin-cut-copy">
        <h3>{t(title)}</h3>
        <p>{t(text, { bot: name, when: cut.at ? when(Date.parse(cut.at)) : "" }).replace(/ +\./u, ".")}</p>
      </div>
      {asks && (
        <p className="kin-cut-open">
          {mail ? <MailIcon size={18} aria-hidden="true" /> : <CircleHelpIcon size={18} aria-hidden="true" />}
          <span>
            {open
              ? mail
                ? open.to
                  ? t("cut.mailTo", { bot: name, to: open.to.replace(/(?=[@.])/gu, "\u200b") }) // a long address breaks at its dots
                  : t("cut.mail", { bot: name })
                : t("cut.call", { bot: name, tool: toolWords(open.tool) })
              : tools.length
                ? t("cut.calls", { bot: name, tools: fmt.list(tools.map(toolWords)) })
                : t("cut.gap", { bot: name })}
          </span>
        </p>
      )}
      <div className="kin-cut-actions">
        {open ? (
          <>
            {app && (
              <a className="kf-btn kin-cut-look" data-pill="soft" href={app.url} target="_blank" rel="noreferrer">
                {t("cut.look", { app: app.name })}
              </a>
            )}
            <Pill variant="tonal" disabled={sent} loading={busy === "not"} onClick={goOn("not")}>
              {t(mail ? "cut.mailNot" : "cut.not")}
            </Pill>
            <Pill disabled={sent} loading={busy === "went"} onClick={goOn("went")}>
              {t(mail ? "cut.mailWent" : "cut.went")}
            </Pill>
          </>
        ) : (
          <>
            <Pill variant={warn ? "primary" : "tonal"} disabled={sent} loading={busy === "go"} onClick={goOn(null)}>
              {t(sent ? "cut.going" : asks ? "cut.goOnCareful" : "cut.goOn")}
            </Pill>
            {warn && leave}
          </>
        )}
      </div>
    </section>
  );
}
