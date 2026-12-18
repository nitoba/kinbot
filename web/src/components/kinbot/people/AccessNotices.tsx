// What a person is told when their access was taken away while the app was open (board "45 · Entrar · estados": "Acesso retirado" and
// "Removida durante o uso", and "45 · Membro · estados": "Sala tirada com ela olhando"). Said in words, once, in the place of
// what they were doing; a half-written message is not kept, and the screen says so. `store/personSlice.ts` decides when.
import { createPortal } from "react-dom";
import { ArrowRightIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { usePerson } from "../../../lib/kinbot/people/personStore";
import { acceptAccessNotice } from "../../../store/personSlice";
import { signOutOrSay } from "../../../lib/kinbot/account/sessionActions";
import { KinbotMark } from "../KinbotMark";
import { DoorFrame } from "../account/DoorScreens";
import { GoButton, TextButton } from "../account/AccountFields";
import { useAlone } from "../account/useAlone";
import { Empty } from "../finish";
import { Pill } from "../../ui";
import { useState } from "react";

/** Over the whole app: an organization was taken away, or the session is over. A room taken away is `RoomRemoved`, in the page. */
export function AccessNotices() {
  const access = usePerson((state) => state.access);
  if (!access || access.kind === "room") return null;
  return <Over key={access.kind} />;
}

function Over() {
  useAlone();
  const access = usePerson((state) => state.access)!;
  const [leaving, setLeaving] = useState(false);
  if (access.kind === "room") return null;
  const who = access.kind === "org" ? access.ownerName : null;
  const stays = access.kind === "org" ? access.stays : null;
  return createPortal(
    <div
      className="acc-over"
      data-alone=""
      data-kin-trusted=""
      role="alertdialog"
      aria-modal="true"
      aria-label={t("people.access.label")}
    >
      <DoorFrame mood="surprised" label={t("people.access.label")} language={false}>
        <div className="acc-me">
          <KinbotMark size={52} mood="surprised" />
          <div>
            {access.kind === "none" ? (
              <>
                <h1 className="acc-card-title">{t("people.access.none.title")}</h1>
                <p className="acc-card-sub">{t("people.access.none.text")}</p>
              </>
            ) : access.kind === "ended" ? (
              <>
                <h1 className="acc-card-title">{t("people.access.ended.title")}</h1>
                <p className="acc-card-sub">
                  {access.orgName
                    ? t("people.access.ended.text", { org: access.orgName })
                    : t("people.access.ended.textUnknown")}
                </p>
              </>
            ) : (
              <>
                <h1 className="acc-card-title">
                  {who
                    ? t("people.access.org.title", { owner: who, org: access.orgName })
                    : t("people.access.org.titleNoOwner", { org: access.orgName })}
                </h1>
                <p className="acc-card-sub">
                  {access.stays
                    ? t("people.access.org.stays", { org: access.stays.name })
                    : t("people.access.org.none")}
                </p>
              </>
            )}
          </div>
        </div>
        {access.kind === "ended" ? (
          <GoButton
            type="button"
            onClick={() => location.reload()}
            arrow={<ArrowRightIcon size={16} aria-hidden="true" />}
          >
            {t("people.access.ended.ok")}
          </GoButton>
        ) : (
          <div className="acc-stack">
            {stays && (
              <GoButton
                type="button"
                onClick={() => acceptAccessNotice(stays.orgId)}
                arrow={<ArrowRightIcon size={16} aria-hidden="true" />}
              >
                {t("people.access.org.open", { org: stays.name })}
              </GoButton>
            )}
            <div className="acc-links">
              <TextButton
                disabled={leaving}
                onClick={() => {
                  setLeaving(true);
                  void signOutOrSay().then((out) => out || setLeaving(false));
                }}
              >
                {leaving ? t("settings.general.signingOut") : t("settings.general.signOut")}
              </TextButton>
            </div>
          </div>
        )}
      </DoorFrame>
    </div>,
    document.body,
  );
}

/** One room was taken away from the person looking at it: the others are open still. */
export function RoomRemoved() {
  const access = usePerson((state) => state.access);
  if (access?.kind !== "room") return null;
  return (
    <section className="grid min-w-0 flex-1 place-items-center bg-chat px-6" role="alert" data-testid="room-removed">
      <Empty
        mood="surprised"
        title={
          access.ownerName
            ? t("people.access.room.title", { owner: access.ownerName, room: access.roomName })
            : t("people.access.room.titleNoOwner", { room: access.roomName })
        }
        action={
          <Pill onClick={() => acceptAccessNotice()}>
            {access.next ? t("people.access.room.next", { room: access.next.name }) : t("people.notFound.home")}
          </Pill>
        }
      >
        {access.next ? t("people.access.room.text") : t("people.access.room.textNone")}
      </Empty>
    </section>
  );
}
