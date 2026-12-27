// "New discussion": the user opens one themselves, with a title, who takes part, and optionally the first message.
import { useId, useState } from "react";
import { Modal, Pill } from "../ui";
import { Avatar } from "../Avatar";
import { ModalFooter } from "./ModalFooter";
import { botTokens } from "../../lib/kinbot/botTokens";
import { loadRooms } from "../../store";
import { openDiscussionPanel } from "../../lib/kinbot/discussionPanel";
import { openDiscussion } from "../../lib/kinbot/roomDiscussionsApi";
import type { RoomView } from "../../lib/rooms";
import { Checkbox } from "./Checkbox";
import { MentionMarks } from "./composer/MentionMarks";
import { t } from "../../lib/i18n";

const MAX_TITLE = 60;

export function NewDiscussion({
  room,
  onClose,
}: {
  room: Pick<RoomView, "id" | "name" | "members">;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState<string[]>(room.members.map((member) => member.slug));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ids = useId();
  const ready = title.trim() !== "" && chosen.length > 0 && !busy;
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError("");
    try {
      const opened = await openDiscussion(room.id, {
        title: title.trim(),
        members: chosen,
        ...(text.trim() ? { text: text.trim() } : {}),
      });
      await loadRooms().catch(() => {});
      openDiscussionPanel(room.id, opened.id);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("newDiscussion.failed"));
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} title={t("newDiscussion.title", { room: room.name })} className="w-[480px] max-w-full">
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="dlg-fields scroll-thin min-h-0 overflow-y-auto">
          <label className="dlg-field" htmlFor={`${ids}-title`}>
            <span className="dlg-label mb-1.5">{t("words.title")}</span>
            <input
              id={`${ids}-title`}
              autoFocus
              value={title}
              maxLength={MAX_TITLE}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t("newDiscussion.about")}
              className="kf-input"
            />
          </label>
          <fieldset>
            <legend className="dlg-label mb-2">{t("newDiscussion.who")}</legend>
            <div className="dlg-bots">
              {room.members.map((member) => (
                <label
                  key={member.slug}
                  className="dlg-bot"
                  data-picked={chosen.includes(member.slug) ? "" : undefined}
                  style={botTokens(member.color)}
                >
                  <Avatar
                    shape={member.shape}
                    color={member.color}
                    picture={member.avatarImage}
                    size={44}
                    state={chosen.includes(member.slug) ? "happy" : "idle"}
                  />
                  <span className="dlg-bot-name">{member.name}</span>
                  <span className="dlg-bot-mark">
                    <Checkbox
                      checked={chosen.includes(member.slug)}
                      onChange={(event) =>
                        setChosen((current) =>
                          event.target.checked
                            ? [...current, member.slug]
                            : current.filter((slug) => slug !== member.slug),
                        )
                      }
                    />
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="dlg-field" htmlFor={`${ids}-text`}>
            <span className="dlg-label mb-1.5">{t("newDiscussion.first")}</span>
            <span className="kin-marks-field">
              <textarea
                id={`${ids}-text`}
                value={text}
                rows={3}
                onChange={(event) => setText(event.target.value)}
                placeholder={t("newDiscussion.firstHint")}
                className="kf-input px-3 scroll-thin w-full resize-none py-2"
              />
              <MentionMarks text={text} who={room.members} />
            </span>
          </label>
          {error && (
            <p role="alert" className="text-[12.5px] text-danger">
              {error}
            </p>
          )}
        </div>
        <ModalFooter>
          <Pill variant="soft" onClick={onClose}>
            {t("words.cancel")}
          </Pill>
          <Pill type="submit" loading={busy} disabled={!ready && !busy}>
            {t("newDiscussion.open")}
          </Pill>
        </ModalFooter>
      </form>
    </Modal>
  );
}
