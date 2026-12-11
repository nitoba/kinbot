// "New discussion": the user opens one themselves, with a title, who takes part, and optionally the first message.
import { useId, useState } from "react";
import { Modal, Pill, Spinner } from "../ui";
import { loadRooms } from "../../store";
import { openDiscussionPanel } from "../../lib/kinbot/discussionPanel";
import { openDiscussion } from "../../lib/kinbot/roomDiscussionsApi";
import type { RoomView } from "../../lib/rooms";
import { Checkbox } from "./Checkbox";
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
    <Modal onClose={onClose} title={t("newDiscussion.title", { room: room.name })} className="w-[440px] max-w-full">
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="flex flex-col gap-1 text-[12.5px] text-muted" htmlFor={`${ids}-title`}>
          {t("words.title")}
          <input
            id={`${ids}-title`}
            autoFocus
            value={title}
            maxLength={MAX_TITLE}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t("newDiscussion.about")}
            className="h-9 rounded-lg border border-line bg-card px-3 text-[14px] text-fg outline-none focus:border-line-strong"
          />
        </label>
        <fieldset className="flex flex-col gap-1.5 text-[12.5px] text-muted">
          <legend className="mb-1">{t("newDiscussion.who")}</legend>
          {room.members.map((member) => (
            <label key={member.slug} className="flex items-center gap-2 text-[13px] text-fg">
              <Checkbox
                checked={chosen.includes(member.slug)}
                onChange={(event) =>
                  setChosen((current) =>
                    event.target.checked ? [...current, member.slug] : current.filter((slug) => slug !== member.slug),
                  )
                }
              />
              {member.name}
            </label>
          ))}
        </fieldset>
        <label className="flex flex-col gap-1 text-[12.5px] text-muted" htmlFor={`${ids}-text`}>
          {t("newDiscussion.first")}
          <textarea
            id={`${ids}-text`}
            value={text}
            rows={3}
            onChange={(event) => setText(event.target.value)}
            placeholder={t("newDiscussion.firstHint")}
            className="scroll-thin resize-none rounded-lg border border-line bg-card px-3 py-2 text-[14px] leading-[20px] text-fg outline-none focus:border-line-strong"
          />
        </label>
        {error && (
          <p role="alert" className="text-[12.5px] text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Pill variant="ghost" onClick={onClose}>
            {t("words.cancel")}
          </Pill>
          <Pill type="submit" disabled={!ready}>
            {busy && <Spinner />} {t("newDiscussion.open")}
          </Pill>
        </div>
      </form>
    </Modal>
  );
}
