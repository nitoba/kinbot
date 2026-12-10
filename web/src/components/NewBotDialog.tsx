import { KinbotNameNote } from "./kinbot/KinbotNameNote";
import { useMemo, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, FolderGit2Icon, LaptopIcon, PencilIcon, ServerIcon } from "../icons";
import { Avatar } from "./Avatar";
import { AvatarEditorDialog, AvatarPicker, type AvatarDraft } from "./AvatarEditor";
import { Modal, Pill, Spinner } from "./ui";
import {
  createBot,
  defaultModel,
  deleteBot,
  ensureBotSection,
  openDialog,
  releaseBot,
  toast,
  updateBot,
  useApp,
} from "../store";
import { DEFAULT_AVATAR } from "../lib/character";
import { sharedObjects } from "../lib/objectAvatars";
import type { Bot, Machine } from "../lib/types";
import { useAvatarDrawing } from "./useAvatarDrawing";
import { composeBotInstructions, BOT_INSTRUCTIONS_MAX } from "../lib/botInstructions";
import { BOT_TEMPLATES, parseBotBundle, type BotTemplate } from "../lib/botTemplates";
import { BotImportPreview } from "./BotArchive";
import { availableSections } from "../lib/sections";
import { Select as ListSelect } from "./kinbot/Select"; // The app's list, not the browser's <select>
import { FileButton } from "./kinbot/FileButton";
import { t } from "../lib/i18n"; // The app's file button, not the browser's file field

export { AvatarPicker } from "./AvatarEditor";

const SECTION_PREFIX = "section:";

/** Other machines that can host a Bot: online and paired directly (a session there, not only T3's link). */
export function botHostMachines(machines: Machine[] | null | undefined): Machine[] {
  return (machines ?? []).filter(
    (machine) => !machine.local && machine.route === "direct" && machine.status === "online",
  );
}

export function NewBotDialog() {
  const bots = useApp((s) => s.bots);
  const rooms = useApp((s) => s.rooms);
  const savedSections = useApp((s) => s.settings?.sections);
  const sections = useMemo(() => availableSections(savedSections, bots, rooms), [savedSections, bots, rooms]);
  const machines = useApp((s) => s.machines);
  // This machine is always a host, so one other online direct machine makes two to choose from.
  const hosts = useMemo(() => botHostMachines(machines), [machines]);
  const [hostChoice, setHostChoice] = useState("");
  // A machine that went offline or was unpaired since it was picked falls back to this one.
  const host = hosts.find((machine) => machine.environmentId === hostChoice) ?? null;
  const moreSummary = host
    ? t("newBotDialog.summaryOn", { host: host.label })
    : hosts.length
      ? t("newBotDialog.summaryMachine")
      : t("newBotDialog.summary");
  const first = Object.keys(bots).length === 0;
  const [name, setName] = useState(first ? "Kinbot" : "");
  const [sectionChoice, setSectionChoice] = useState("");
  const [sectionName, setSectionName] = useState("");
  const [label, setLabel] = useState("");
  const [does, setDoes] = useState("");
  const [doesNot, setDoesNot] = useState("");
  const [style, setStyle] = useState("");
  const [avatar, setAvatar] = useState<AvatarDraft>({ ...DEFAULT_AVATAR });
  const [picker, setPicker] = useState(false);
  const [importing, setImporting] = useState(false);
  // "More options" starts collapsed and only the person opens or closes it.
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = () => openDialog(null);
  const instructions = composeBotInstructions({ does, doesNot, style });
  const tooLong = instructions.length > BOT_INSTRUCTIONS_MAX;
  const newSection = sectionChoice === "new";
  const canCreate = name.trim() && (!newSection || sectionName.trim()) && !busy && !tooLong;

  const applyTemplate = (tpl: BotTemplate) => {
    setName(tpl.name);
    setLabel(tpl.label);
    setDoes(tpl.does);
    setDoesNot(tpl.doesNot);
    setStyle(tpl.style);
    setAvatar({ shape: tpl.shape, color: tpl.color, avatarImage: null, avatarDefinition: null });
  };

  const importBundle = async (file: File | undefined) => {
    if (!file) return;
    try {
      const bundle = parseBotBundle(await file.text());
      setName(bundle.name);
      setLabel(bundle.label);
      setDoes(bundle.does ?? bundle.instructions ?? "");
      setDoesNot(bundle.doesNot ?? "");
      setStyle(bundle.style ?? "");
      setAvatar({ shape: bundle.shape, color: bundle.color, avatarImage: null, avatarDefinition: null });
      toast(t("newBotDialog.imported", { name: bundle.name }));
    } catch (error) {
      toast(error instanceof Error ? error.message : t("newBotDialog.importFailed"));
    }
  };

  const create = async () => {
    if (!canCreate) return;
    setBusy(true);
    try {
      const section = newSection
        ? await ensureBotSection(sectionName)
        : sectionChoice.slice(SECTION_PREFIX.length) || null;
      await createBot({
        name: name.trim(),
        label: label.trim(),
        section,
        instructions,
        ...avatar,
        model: defaultModel(),
        primary: first,
        ...(host ? { environmentId: host.environmentId } : {}),
      });
      if (first) await updateBot(Object.values(useApp.getState().bots)[0].slug, { pinned: true });
      close();
    } catch (e) {
      toast(e instanceof Error ? e.message : t("words.createBotFailed"));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={close} title={t("newBotDialog.title")} className="new-bot-sheet w-[440px]">
      <div className="dialog-body">
        <div className="px-5 pt-3">
          <button
            type="button"
            className="min-h-11 rounded-xl border border-line px-4 text-[13px]"
            onClick={() => setImporting(true)}
          >
            {t("words.importBot")}
          </button>
          <span className="ml-2 text-[12px] text-muted">{t("newBotDialog.fromZip")}</span>
        </div>
        <div className="new-bot-preview flex flex-col items-center px-5 pt-5">
          <button type="button" aria-label={t("words.editAvatar")} onClick={() => setPicker(true)}>
            <Avatar
              {...avatar}
              picture={avatar.avatarImage}
              definition={avatar.avatarDefinition}
              size={184}
              state="idle"
            />
          </button>
          <input
            aria-label={t("words.nameBot")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && create()}
            placeholder={t("words.nameBot")}
            className="new-bot-name mt-4 h-10 w-full rounded-xl border border-line bg-transparent text-center text-[14px] outline-none placeholder:text-faint focus:border-line-strong"
          />
          <input
            aria-label={t("newBotDialog.whatFor")}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && create()}
            placeholder={t("newBotDialog.whatForOptional")}
            className="new-bot-role mt-1 h-8 w-full border-0 bg-transparent text-center text-[13px] text-muted outline-none placeholder:text-faint focus:text-fg"
          />
        </div>
        <div className="new-bot-more mx-5 mt-2">
          <button
            type="button"
            aria-expanded={more}
            aria-controls="new-bot-more-panel"
            onClick={() => setMore(!more)}
            className="new-bot-more-toggle flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-left text-[13.5px] text-muted hover:bg-hover hover:text-fg"
          >
            <ChevronRightIcon
              size={14}
              aria-hidden="true"
              className={more ? "shrink-0 rotate-90 transition-transform" : "shrink-0 transition-transform"}
            />{" "}
            <span className="shrink-0 whitespace-nowrap">{t("words.moreOptions")}</span>
            <span className="ml-auto min-w-0 truncate text-[12px] font-normal text-faint">{moreSummary}</span>
          </button>
          {more && (
            <div id="new-bot-more-panel" className="new-bot-more-panel space-y-3 px-1 pt-2 pb-1">
              {hosts.length > 0 && (
                <span className="relative block w-full">
                  {/* The app's list, not the browser's <select> */}
                  <ListSelect
                    aria-label={t("newBotDialog.hostMachine")}
                    value={host?.environmentId ?? ""}
                    disabled={busy}
                    onChange={setHostChoice}
                    className="new-bot-host h-9 w-full rounded-xl border border-line px-9 text-[14px]"
                    options={[
                      { value: "", label: t("words.thisMachine") },
                      ...hosts.map((machine) => ({ value: machine.environmentId, label: machine.label })),
                    ]}
                  />
                  {host?.laptop ? (
                    <LaptopIcon
                      size={15}
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
                    />
                  ) : (
                    <ServerIcon
                      size={15}
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
                    />
                  )}
                  <ChevronDownIcon
                    size={16}
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted"
                  />
                </span>
              )}
              <span className="relative block w-full">
                {/* The app's list, not the browser's <select> */}
                <ListSelect
                  aria-label={t("newBotDialog.section")}
                  centered
                  value={sectionChoice}
                  disabled={busy}
                  onChange={setSectionChoice}
                  className="new-bot-section h-9 w-full rounded-xl border border-line px-9 text-[14px]"
                  options={[
                    { value: "", label: t("words.unassigned") },
                    ...(sections ?? []).map((section) => ({ value: SECTION_PREFIX + section, label: section })),
                    { value: "new", label: t("words.newSection") },
                  ]}
                />
              </span>
              {newSection && (
                <input
                  aria-label={t("words.sectionName")}
                  placeholder={t("words.sectionName")}
                  value={sectionName}
                  disabled={busy}
                  onChange={(e) => setSectionName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && create()}
                  className="h-9 w-full rounded-xl border border-line bg-transparent px-3 text-[13px] outline-none placeholder:text-faint focus:border-line-strong"
                />
              )}
              <div
                className="new-bot-templates flex w-full flex-wrap items-center gap-1.5"
                aria-label={t("newBotDialog.startRole")}
                role="group"
              >
                {BOT_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    disabled={busy}
                    className="rounded-full border border-line px-2.5 py-1 text-[11.5px] text-muted hover:bg-hover hover:text-fg"
                  >
                    {tpl.name}
                  </button>
                ))}
                {/* a button that opens the picker, reachable with the keyboard */}
                <FileButton
                  inputLabel={t("newBotDialog.importJson")}
                  accept=".json,.kinbot.json"
                  onFiles={([file]) => void importBundle(file)}
                  className="cursor-pointer rounded-full border border-line px-2.5 py-1 text-[11.5px] text-muted hover:bg-hover hover:text-fg"
                >
                  {t("words.importMore")}
                </FileButton>
              </div>
              <label className="block text-[12.5px] text-muted">
                {t("newBotDialog.shouldDo")}
                <textarea
                  value={does}
                  maxLength={BOT_INSTRUCTIONS_MAX}
                  onChange={(e) => setDoes(e.target.value)}
                  rows={2}
                  placeholder={t("newBotDialog.shouldDoExample")}
                  className="mt-1 w-full rounded-xl border border-line bg-transparent px-3 py-2 text-[13px] outline-none placeholder:text-faint focus:border-line-strong"
                />
              </label>
              <label className="block text-[12.5px] text-muted">
                {t("newBotDialog.shouldNot")}
                <textarea
                  value={doesNot}
                  maxLength={BOT_INSTRUCTIONS_MAX}
                  onChange={(e) => setDoesNot(e.target.value)}
                  rows={2}
                  placeholder={t("newBotDialog.shouldNotExample")}
                  className="mt-1 w-full rounded-xl border border-line bg-transparent px-3 py-2 text-[13px] outline-none placeholder:text-faint focus:border-line-strong"
                />
              </label>
              <label className="block text-[12.5px] text-muted">
                {t("newBotDialog.howTalk")}
                <input
                  value={style}
                  maxLength={BOT_INSTRUCTIONS_MAX}
                  onChange={(e) => setStyle(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && create()}
                  placeholder={t("newBotDialog.howTalkExample")}
                  className="mt-1 h-9 w-full rounded-xl border border-line bg-transparent px-3 text-[13px] outline-none placeholder:text-faint focus:border-line-strong"
                />
              </label>
              {instructions.length > BOT_INSTRUCTIONS_MAX * 0.9 && (
                <p className={tooLong ? "text-right text-[11.5px] text-danger" : "text-right text-[11.5px] text-muted"}>
                  {instructions.length.toLocaleString()} / {BOT_INSTRUCTIONS_MAX.toLocaleString()}
                </p>
              )}
              <AvatarPicker
                shape={avatar.shape}
                color={avatar.color}
                disabled={busy}
                onChange={(shape, color) =>
                  setAvatar({
                    ...avatar,
                    shape,
                    color,
                    avatarImage: null,
                    avatarDefinition: shape === avatar.shape ? avatar.avatarDefinition : null,
                  })
                }
              />
            </div>
          )}
          {tooLong && (
            <p role="alert" className="mt-2 text-[12px] text-danger">
              {t("newBotDialog.tooLong", { max: BOT_INSTRUCTIONS_MAX.toLocaleString() })}
            </p>
          )}
          {!more && newSection && !sectionName.trim() && (
            <p role="alert" className="mt-2 text-[12px] text-danger">
              {t("newBotDialog.nameSection")}
            </p>
          )}
        </div>
      </div>
      <div className="dialog-footer flex items-center gap-2 border-t border-line px-3 py-3">
        <Pill onClick={create} disabled={!canCreate}>
          {busy && <Spinner />} {t("words.create")}
        </Pill>
        <button
          type="button"
          disabled={busy}
          onClick={() => openDialog("adopt-project")}
          className="new-bot-from-project ml-auto flex h-9 items-center gap-1.5 rounded-full px-3 text-[12.5px] text-muted hover:bg-hover hover:text-fg"
        >
          <FolderGit2Icon size={14} aria-hidden="true" /> {t("newBotDialog.fromProject")}
        </button>
      </div>
      {importing && <BotImportPreview onClose={() => setImporting(false)} onComplete={close} />}
      {picker && (
        <AvatarEditorDialog
          initial={avatar}
          onSave={async (draft) => {
            setAvatar(draft);
          }}
          onClose={() => setPicker(false)}
        />
      )}
    </Modal>
  );
}

export function RenameBotDialog({ slug }: { slug: string }) {
  const bot = useApp((s) => s.bots[slug]);
  const [name, setName] = useState(bot?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [avatar, setAvatar] = useState<AvatarDraft>({
    shape: bot?.shape ?? DEFAULT_AVATAR.shape,
    color: bot?.color ?? DEFAULT_AVATAR.color,
    material: bot?.material,
    avatarImage: bot?.avatarImage,
    avatarDefinition: bot?.avatarDefinition,
  });
  const [picker, setPicker] = useState(false);
  const close = () => openDialog(null);
  if (!bot) return null;
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await updateBot(slug, { name: name.trim(), ...avatar });
      close();
    } catch (error) {
      toast(error instanceof Error ? error.message : t("newBotDialog.renameFailed"));
      setBusy(false);
    }
  };
  return (
    <Modal
      onClose={close}
      onBack={close}
      title={t("newBotDialog.editBot")}
      className="edit-bot-sheet w-[380px]"
      headerActions={
        <Pill onClick={save} disabled={busy || !name.trim()}>
          {t("words.done")}
        </Pill>
      }
    >
      <div className="edit-bot-body dialog-body p-4">
        <button
          type="button"
          className="edit-bot-avatar relative mx-auto mb-5 block"
          aria-label={t("words.editAvatar")}
          onClick={() => setPicker(true)}
        >
          <Avatar {...avatar} picture={avatar.avatarImage} definition={avatar.avatarDefinition} size={88} />
          <span className="absolute -right-2 -bottom-2 grid size-10 place-items-center rounded-full border border-line bg-elevated">
            <PencilIcon size={20} />
          </span>
        </button>
        <label className="edit-bot-label block text-muted" htmlFor="edit-bot-name">
          {t("words.name")}
        </label>
        <input
          id="edit-bot-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && save()}
          autoComplete="off"
          className="edit-bot-name h-10 w-full rounded-xl border border-line bg-transparent px-3 text-[14px] outline-none focus:border-line-strong"
        />
        <KinbotNameNote name={name} />
        <p className="edit-bot-label text-muted">{t("words.appearance")}</p>
        <button
          type="button"
          className="edit-bot-appearance flex w-full items-center justify-between rounded-2xl bg-card p-4 text-left"
          onClick={() => setPicker(true)}
        >
          {t("words.avatar")}
          <ChevronRightIcon size={20} className="text-muted" />
        </button>
      </div>
      {picker && (
        <BotAvatarEditor
          bot={bot}
          initial={avatar}
          onSave={async (draft) => {
            setAvatar(draft);
          }}
          onClose={() => setPicker(false)}
        />
      )}
      <div className="edit-bot-footer flex justify-end gap-2 p-3">
        <Pill variant="soft" onClick={close}>
          {t("words.cancel")}
        </Pill>
      </div>
    </Modal>
  );
}

/** An existing Bot's avatar editor, as in its details: with the objects other Bots drew and "Draw a new object". */
function BotAvatarEditor({
  bot,
  initial,
  onSave,
  onClose,
}: {
  bot: Bot;
  initial: AvatarDraft;
  onSave: (draft: AvatarDraft) => Promise<void>;
  onClose: () => void;
}) {
  const bots = useApp((s) => s.bots);
  const shared = useMemo(() => sharedObjects(Object.values(bots)), [bots]);
  const draw = useAvatarDrawing(bot);
  return <AvatarEditorDialog initial={initial} onSave={onSave} onClose={onClose} shared={shared} draw={draw} />;
}

export function DeleteBotDialog({ slug }: { slug: string }) {
  const bot = useApp((s) => s.bots[slug]);
  const [busy, setBusy] = useState(false);
  const close = () => openDialog(null);
  if (!bot) return null;
  if (bot.adopted) return <ReleaseBotDialog slug={slug} />;
  return (
    <Modal onClose={close} className="w-[400px]">
      <div className="p-5">
        <div className="text-[15px] font-semibold">{t("words.deleteAsk", { name: bot.name })}</div>
        <p className="mt-2 text-[13.5px] text-muted">{t("newBotDialog.deleteText")}</p>
      </div>
      <div className="flex justify-end gap-2 border-t border-line p-3">
        <Pill variant="soft" onClick={close}>
          {t("words.cancel")}
        </Pill>
        <Pill
          variant="danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await deleteBot(slug);
              close();
            } catch (error) {
              toast(error instanceof Error ? error.message : t("words.deleteBotFailed"));
              setBusy(false);
            }
          }}
        >
          {busy && <Spinner />} {t("words.delete")}
        </Pill>
      </div>
    </Modal>
  );
}

/** A Bot made from a project goes back to being that project: nothing of the project is deleted. */
export function ReleaseBotDialog({ slug }: { slug: string }) {
  const bot = useApp((s) => s.bots[slug]);
  const [busy, setBusy] = useState(false);
  const close = () => openDialog(null);
  if (!bot) return null;
  return (
    <Modal onClose={close} className="release-bot-sheet w-[420px]">
      <div className="p-5">
        <div className="text-[15px] font-semibold">{t("newBotDialog.plainAsk", { name: bot.name })}</div>
        <p className="mt-2 text-[13.5px] text-muted">{t("newBotDialog.plainText")}</p>
        <p className="mt-2 truncate font-mono text-[12px] text-muted" title={bot.workspaceRoot}>
          {bot.workspaceRoot}
        </p>
      </div>
      <div className="flex justify-end gap-2 border-t border-line p-3">
        <Pill variant="soft" onClick={close}>
          {t("words.cancel")}
        </Pill>
        <Pill
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await releaseBot(slug);
              toast(t("newBotDialog.plainDone", { name: bot.name }));
              close();
            } catch (error) {
              toast(error instanceof Error ? error.message : t("newBotDialog.plainFailed"));
              setBusy(false);
            }
          }}
        >
          {busy && <Spinner />} {t("newBotDialog.turnBack")}
        </Pill>
      </div>
    </Modal>
  );
}
