// "Delete bot" (delivery 8, frame "07 · Modal · Delete bot"). The face with a trash badge, what is deleted and what
// is kept, a name to type before the red button works, and "Archive instead" (hide the bot, keep everything) beside it.
// An adopted bot is never deleted: it goes back to being a plain project (ReleaseBotDialog, unchanged).
import { useState, type FormEvent } from "react";
import { CheckIcon, TrashIcon, XIcon } from "../../icons";
import { Avatar } from "../Avatar";
import { ReleaseBotDialog } from "../NewBotDialog";
import { Modal, Pill } from "../ui";
import { deleteBot, openDialog, toast, updateBot, useApp } from "../../store";
import { useServerOwnerOnly } from "../../lib/kinbot/people/serverOwnerOnly";
import { ModalFooter } from "./ModalFooter";
import { t } from "../../lib/i18n";

/** The name has to be typed as it is written; a stray space at either end is not held against the person. */
export function confirmsDelete(typed: string, name: string) {
  return typed.trim() === name;
}

function Group({ tone, title, items }: { tone: "danger" | "success"; title: string; items: string[] }) {
  return (
    <section data-tone={tone}>
      <h3>{title}</h3>
      {items.map((item) => (
        <div key={item}>
          {tone === "danger" ? <XIcon size={12} aria-hidden="true" /> : <CheckIcon size={12} aria-hidden="true" />}
          <span>{item}</span>
        </div>
      ))}
    </section>
  );
}

export function DeleteBotDialog({ slug }: { slug: string }) {
  const bot = useApp((s) => s.bots[slug]);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const close = () => {
    if (!busy) openDialog(null);
  };
  // Hiding it instead takes it from the server owner's list too: theirs to do.
  const mayArchive = !useServerOwnerOnly();
  if (!bot) return null;
  if (bot.adopted) return <ReleaseBotDialog slug={slug} />;
  const ready = confirmsDelete(typed, bot.name);

  const remove = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      await deleteBot(slug);
      openDialog(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : t("words.deleteBotFailed"));
      setBusy(false);
    }
  };
  const archive = async () => {
    // The main bot is hidden through its own question (who takes its place); every other bot is hidden here.
    if (bot.primary) return openDialog({ kind: "main-bot", intent: { kind: "hide", slug } });
    setBusy(true);
    try {
      await updateBot(slug, { hidden: true, pinned: false });
      toast(t("deleteBot.archived", { name: bot.name }));
      openDialog(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : t("deleteBot.archiveFailed"));
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void remove();
  };

  return (
    <Modal
      onClose={close}
      label={t("deleteBot.label", { name: bot.name })}
      className="kin-delete-bot w-[520px] max-w-full"
      bare
    >
      <form onSubmit={submit} className="flex min-h-0 flex-col">
        <div className="flex flex-col gap-2.5 px-[22px] pt-[22px] pb-3.5">
          <span className="relative size-14">
            <Avatar
              shape={bot.shape}
              color={bot.color}
              material={bot.material}
              picture={bot.avatarImage}
              size={56}
              still
            />
            <span
              aria-hidden="true"
              className="absolute -right-1 -bottom-1 grid size-6 place-items-center rounded-full border-[3px] border-[var(--surface-raised)] bg-danger text-white"
            >
              <TrashIcon size={12} />
            </span>
          </span>
          <h2 className="kin-modal-title">{t("words.deleteAsk", { name: bot.name })}</h2>
          <p className="text-[13.5px] leading-5 text-pretty text-muted">
            {t(mayArchive ? "newBotDialog.deleteText" : "roleBots.deleteOwners")}
          </p>
        </div>
        <div className="flex min-h-0 flex-col gap-2 overflow-y-auto px-[22px] pb-4">
          <div className="dlg-fate">
            <Group
              tone="danger"
              title={t("words.deletedHead")}
              items={[t("deleteBot.chats"), t("deleteBot.instructions")]}
            />
            <Group
              tone="success"
              title={t("deleteBot.kept")}
              items={[t("deleteBot.folder"), t("deleteBot.messages")]}
            />
          </div>
          <label className="mt-3 flex flex-col gap-1.5">
            <span className="text-[12.5px] font-medium text-muted">
              {t("deleteBot.typeConfirm", { name: bot.name })}
            </span>
            <input
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              disabled={busy}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className="kf-input max-md:h-12 max-md:text-[16px]"
            />
          </label>
        </div>
        <ModalFooter className="kin-delete-foot" note={mayArchive ? t("deleteBot.prefer") : undefined}>
          {mayArchive ? (
            <Pill variant="soft" disabled={busy} onClick={() => void archive()}>
              {t("deleteBot.archiveInstead")}
            </Pill>
          ) : (
            <Pill variant="soft" disabled={busy} onClick={close}>
              {t("botsPage.cancel")}
            </Pill>
          )}
          <Pill variant="danger" type="submit" loading={busy} disabled={!ready}>
            <TrashIcon size={14} aria-hidden="true" /> {t("words.delete")}
          </Pill>
        </ModalFooter>
      </form>
    </Modal>
  );
}
