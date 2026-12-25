// "The answer stopped here" (section 54), under an answer that was cut: why, and "Go on from here". With a call to an app nobody knows
// the end of, the person looks and says whether it went through before anything goes on.
import { useState } from "react";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import { appOf, type CutAnswer, type CutCall, type CutSaid } from "../../../../shared/cut-answer.mts";
import { CircleHelpIcon, ListChecksIcon, MailIcon, SquareIcon } from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { goOnCut, leaveCut, useCut } from "../../lib/kinbot/cutAnswer";
import { oneAtATime, usePressing } from "../../lib/kinbot/oneAtATime";
import { when } from "../../lib/kinbot/reserveModel";
import { toast } from "../../store";
import { Pill } from "../ui";
import { Tile } from "./finish";

/** “gmail · send email”; the dot stays with the word before it. */
const named = ({ app, action }: CutCall) =>
  `“${[app, action].flatMap((part) => part?.replaceAll(/[_.]+/gu, " ").trim() || []).join("\u00a0· ")}”`;
/** A long address breaks at its dots. */
const whom = ({ to = [], more = 0 }: CutCall) => {
  const shown = to.map((one) => one.replace(/(?=[@.])/gu, "\u200b"));
  return more ? t("cut.andMore", { names: shown.join(", "), count: more }) : fmt.list(shown);
};
/** One thing of the list: "an e-mail to ana@…", “crm · update customer”, the command. */
function callWords(call: CutCall): string {
  const what =
    call.kind === "command"
      ? t("cut.aCommand", { command: call.action.replaceAll(/[“”„]/gu, '"') }) // only the card closes its own quotes
      : call.kind === "program"
        ? t("cut.aProgram", { tool: named(call) })
        : call.kind === "mail" && call.to?.length
          ? t("cut.aMail", { to: whom(call) })
          : named(call);
  return call.helper ? t("cut.byHelper", { what }) : what;
}
const SHOWN = 5;
const FAILED: Record<string, MessageKey> = {
  moved: "cut.moved",
  answered: "cut.answered",
  overtaken: "cut.overtaken",
};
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
    oneAtATime(threadId, () => (setBusy(what), work())).then(
      (done) => done && setBusy(what === "leave" ? null : "sent"), // the answer that goes on takes this card's place
      (error: Error & { code?: string }) => {
        setBusy(null);
        toast(t(FAILED[error.code ?? ""] ?? "cut.failed"));
      },
    );
  };
  const goOn = (said: CutSaid) => () => press(said ?? "go", () => goOnCut(threadId, cut.runId, said));
  const other = usePressing(threadId) && !busy; // "Send now" on what waits in line, just below
  const sent = busy === "sent" || other;
  const [title, text] = WHY[cut.why];
  const { open } = cut;
  const asks = !!open || cut.calls.length > 0 || !!cut.gap;
  const app = appOf(open?.app);
  const mail = open?.kind === "mail";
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
        <div className="kin-cut-open">
          {mail ? <MailIcon size={18} aria-hidden="true" /> : <CircleHelpIcon size={18} aria-hidden="true" />}
          {open ? (
            <span>
              {mail
                ? t(cut.again ? "cut.mailAgain" : "cut.mailTo", { bot: name, to: whom(open) })
                : t(cut.again ? "cut.callAgain" : "cut.call", { bot: name, tool: named(open) })}
            </span>
          ) : (
            <div>
              {cut.calls.length > 0 && (
                <>
                  <p>{t("cut.calls", { bot: name })}</p>
                  <ul>
                    {cut.calls.slice(0, SHOWN).map((call, at) => (
                      <li key={at}>{callWords(call)}</li>
                    ))}
                    {cut.calls.length > SHOWN && <li>{t("cut.more", { count: cut.calls.length - SHOWN })}</li>}
                  </ul>
                </>
              )}
              <p>
                {cut.gap && `${t("cut.gap", { bot: name })} `}
                {t("cut.noRepeat")}
              </p>
            </div>
          )}
        </div>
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
              {t(busy === "sent" ? "cut.going" : asks ? "cut.goOnCareful" : "cut.goOn")}
            </Pill>
            {warn && leave}
          </>
        )}
      </div>
    </section>
  );
}
