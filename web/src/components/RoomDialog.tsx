import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { CheckIcon, ChevronDownIcon, TrashIcon } from "../icons";
import { botTokens } from "../lib/kinbot/botTokens";
import { ModalFooter } from "./kinbot/ModalFooter";
import { Row, Rows } from "./kinbot/finish";
import { Avatar } from "./Avatar";
import { Modal, Pill, Spinner, Switch } from "./ui";
import {
  changeRoomFolder,
  createRoom,
  openDialog,
  removeRoom,
  saveRoom,
  saveSettings,
  showRoom,
  toast,
  useApp,
} from "../store";
import { DEFAULT_ROOM_SETTINGS, fetchRoom, type RoomSettings, type RoomView } from "../lib/rooms";
import { ModelPicker } from "./ModelPicker";
import { availableSections } from "../lib/sections";
import { Checkbox } from "./kinbot/Checkbox"; // The app's checkbox, not the browser's
import { Select as ListSelect } from "./kinbot/Select"; // The app's list, not the browser's <select>
import { RoomGoodAt } from "./kinbot/RoomGoodAt";
import { startLines } from "../lib/kinbot/router";
import { useRouterView } from "../lib/kinbot/routerStore";
import { fmt, t } from "../lib/i18n";
import { ROOM_LIMITS } from "../../../shared/room-limits.mts";
import { OrgWhere, OtherOrgBots } from "./kinbot/Organizations";
import { FolderPicker, RoomFolderSection } from "./kinbot/RoomFolder"; // (beta) the project folder
import { limitWords } from "../lib/kinbot/roomWork";
import { usePerson } from "../lib/kinbot/people/personStore";
import { RoomRoutinesNote } from "./kinbot/RoomRoutinesNote"; // what a deleted room does to its routines

/** Create or edit a room. Errors from the API stay in the dialog until the next attempt. */
export function RoomDialog({ roomId }: { roomId?: string }) {
  const close = () => openDialog(null);
  const [room, setRoom] = useState<RoomView | null>(null);
  const [folderError, setFolderError] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!roomId) return;
    let alive = true;
    fetchRoom(roomId)
      .then((loaded) => {
        if (alive) setRoom(loaded);
      })
      .catch((cause) => {
        if (alive) setError(cause instanceof Error ? cause.message : t("roomDialog.loadFailed"));
      });
    return () => {
      alive = false;
    };
  }, [roomId]);

  if (roomId && !room) {
    return (
      <Modal onClose={close} title={t("words.room")} className="w-[520px] max-w-full">
        <div className="grid min-h-32 place-items-center p-5">
          {error ? (
            <p role="alert" className="text-[13px] text-danger">
              {error}
            </p>
          ) : (
            <Spinner size={18} />
          )}
        </div>
      </Modal>
    );
  }

  return (
    <RoomForm
      key={room?.id ?? "new"}
      initial={room}
      folderError={folderError}
      // The room is there, and its folder isn't: it goes on here as the room's settings, which say why.
      onMade={(made, why) => {
        setRoom(made);
        setFolderError(why);
      }}
      onClose={() => (room && !roomId ? showRoom(room.id) : close())}
    />
  );
}

function RoomForm({
  initial,
  folderError,
  onMade,
  onClose,
}: {
  initial: RoomView | null;
  /** Why the folder chosen for this room, just made, was refused. */
  folderError: string;
  onMade: (room: RoomView, folderError: string) => void;
  onClose: () => void;
}) {
  const bots = useApp((s) => s.bots);
  const providers = useApp((s) => s.providers);
  const editing = !!initial;
  // Opening a soft keyboard over a full-screen sheet hides the form the user just opened.
  const touch = useMemo(() => window.matchMedia("(pointer: coarse)").matches, []);

  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [guidance, setGuidance] = useState(initial?.guidance ?? "");
  const [pinned, setPinned] = useState(initial?.pinned ?? false);
  const [sectionChoice, setSectionChoice] = useState(initial?.section ?? "");
  const [newSection, setNewSection] = useState("");
  const appSettings = useApp((s) => s.settings);
  const rooms = useApp((s) => s.rooms);
  // A member whose Bot was deleted (or can't join) leaves the room when it is saved.
  const [members, setMembers] = useState<string[]>(
    initial?.members.map((member) => member.slug).filter((slug) => bots[slug] && !bots[slug].adopted) ?? [],
  );
  const [settings, setSettings] = useState<RoomSettings>({
    ...DEFAULT_ROOM_SETTINGS,
    ...(initial?.settings ?? {}),
    lead: initial?.settings?.lead ?? initial?.members[0]?.slug ?? "",
  });
  const router = useRouterView().view; // (#125) "The router picks" is offered once a decision model is set up
  // (#125) What each member is good at, from the room's own lines, else the bot's role the first time
  const [routing, setRouting] = useState<Record<string, string>>(() =>
    startLines(
      initial?.members ?? [],
      initial?.routing,
      Object.fromEntries(Object.values(bots).map((bot) => [bot.slug, bot.label])),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState("");

  // (beta) The project folder: the server owner's alone. A room that exists takes it at once; a new one, once it is made.
  const owner = usePerson((s) => s.person === null);
  const [folderRoom, setFolderRoom] = useState(initial);
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [refused, setRefused] = useState(folderError);
  const [choosing, setChoosing] = useState(false);
  const folderPart = useRef<HTMLDivElement>(null);
  const backToFolder = useRef(!!folderError);
  useEffect(() => {
    if (choosing || !backToFolder.current) return;
    backToFolder.current = false;
    folderPart.current?.scrollIntoView({ block: "center" });
    folderPart.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [choosing]);

  const update = (patch: Partial<RoomSettings>) => setSettings((current) => ({ ...current, ...patch }));
  const candidates = useMemo(
    () =>
      Object.values(bots)
        .filter((bot) => !bot.adopted)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [bots],
  );

  const toggleMember = (slug: string) => {
    if (members.includes(slug)) {
      const next = members.filter((member) => member !== slug);
      setMembers(next);
      if (settings.lead === slug) update({ lead: next[0] ?? "" });
      return;
    }
    if (members.length >= 8) return;
    setMembers([...members, slug]);
    if (!settings.lead) update({ lead: slug });
  };

  const save = async () => {
    if (busy) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("roomDialog.needName"));
      return;
    }
    if (members.length < 2 || members.length > 8) {
      setError(t("roomDialog.size"));
      return;
    }
    if (guidance.length > 2000) {
      setError(t("roomDialog.guidanceLimit"));
      return;
    }
    const clean: RoomSettings = {
      ...settings,
      lead: members.includes(settings.lead) ? settings.lead : members[0]!,
      maxWaves: clamp(settings.maxWaves, ...ROOM_LIMITS.maxWaves),
      maxReplies: clamp(settings.maxReplies, ...ROOM_LIMITS.maxReplies),
      memberTimeoutMin: clamp(settings.memberTimeoutMin, ...ROOM_LIMITS.memberTimeoutMin),
      turnDeadlineMin: clamp(settings.turnDeadlineMin, ...ROOM_LIMITS.turnDeadlineMin),
    };
    const section = (sectionChoice === "__new" ? newSection.trim() : sectionChoice).trim();
    setBusy(true);
    setError("");
    try {
      const body = {
        name: trimmed,
        description: description.trim(),
        guidance: guidance.trim(),
        members,
        settings: clean,
        pinned,
        section: section || null,
        ...(clean.defaultResponder === "router" ? { routing } : {}),
      };
      if (!initial) {
        const created = await createRoom(body);
        // A section typed here is new for the whole app: register it before the dialog goes away.
        if (section && !sectionOptions.includes(section))
          await saveSettings({ sections: [...sectionOptions, section] }).catch(() =>
            toast(t("roomDialog.createdNoSection")),
          );
        if (folderPath) {
          const why = await changeRoomFolder(created.id, folderPath).then(
            () => null,
            (cause: unknown) => (cause instanceof Error && cause.message) || t("roomFolder.failed"),
          );
          if (why) return onMade(created, why);
        }
        toast(t("roomDialog.created"));
        // One update: close the dialog and open the room. Two updates popped back into the dialog.
        showRoom(created.id);
      } else {
        await saveRoom(initial.id, body);
        if (section && !sectionOptions.includes(section))
          await saveSettings({ sections: [...sectionOptions, section] }).catch(() =>
            toast(t("roomDialog.savedNoSection")),
          );
        toast(t("roomDialog.saved"));
        onClose();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("roomDialog.saveFailed"));
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!initial || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await removeRoom(initial.id);
      const failed = result.threads.failed.length;
      toast(
        result.threads.unlinked
          ? t("rooms.deletedUnlinked", { count: result.threads.unlinked })
          : failed > 0
            ? t("rooms.deletedThreadsLeft", { count: failed })
            : result.threads.deleted > 0
              ? t("rooms.deletedWithThreads", { count: result.threads.deleted })
              : t("words.roomDeleted"),
      );
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("words.deleteRoomFailed"));
      setBusy(false);
    }
  };

  // The name the "when you mention nobody" summary uses; it follows the members you tick.
  const leadName = candidates.find((candidate) => candidate.slug === settings.lead)?.name ?? t("words.theLead");
  // Sections come from the app settings plus any section already used by Bots or Rooms.
  const sectionOptions = useMemo(() => {
    const names = availableSections(appSettings?.sections, bots, rooms);
    if (initial?.section && !names.includes(initial.section)) names.push(initial.section);
    return names;
  }, [appSettings?.sections, bots, rooms, initial?.section]);
  // Pinning a model needs a starting point: the first provider T3 reports, or inherit when none is ready.
  const firstModel = (): RoomSettings["model"] => {
    const provider = providers[0];
    const model = provider?.models[0];
    return provider && model ? { instanceId: provider.instanceId, model: model.slug } : "inherit";
  };

  const leavePicker = () => {
    backToFolder.current = true;
    setChoosing(false);
  };
  if (choosing)
    return (
      <FolderPicker
        room={folderRoom}
        current={folderRoom ? (folderRoom.folder?.path ?? null) : folderPath}
        onBack={leavePicker}
        onClose={leavePicker}
        onPath={(path) => {
          setFolderPath(path);
          leavePicker();
        }}
        onRoom={(room) => {
          setFolderRoom(room);
          setRefused("");
          leavePicker();
        }}
      />
    );

  return (
    <Modal
      onClose={() => {
        if (!busy) onClose();
      }}
      title={editing ? t("words.roomNamed", { name: initial.name }) : t("words.newRoomTitle")}
      className="w-[620px] max-w-full"
    >
      <div className="dlg-fields scroll-thin min-h-0 flex-1 overflow-y-auto">
        <Field label={t("words.name")} hint={t("roomDialog.shownSidebar")}>
          <input
            autoFocus={!editing && !touch}
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
            aria-label={t("roomDialog.roomName")}
            className="kf-input w-full"
          />
        </Field>

        <Field label={t("words.bots")} hint={t("roomDialog.membersHint")}>
          <div role="group" aria-label={t("roomDialog.roomBots")} className="dlg-bots">
            {candidates.map((bot) => {
              const checked = members.includes(bot.slug);
              return (
                <label
                  key={bot.slug}
                  className="dlg-bot"
                  data-picked={checked ? "" : undefined}
                  style={botTokens(bot.color)}
                >
                  <Avatar
                    shape={bot.shape}
                    color={bot.color}
                    picture={bot.avatarImage}
                    size={48}
                    state={checked ? "happy" : "idle"}
                  />
                  <span className="dlg-bot-name">{bot.name}</span>
                  {bot.label && <span className="dlg-bot-note">{bot.label}</span>}
                  <span className="dlg-bot-mark">
                    <Checkbox
                      checked={checked}
                      disabled={busy || (!checked && members.length >= 8)}
                      onChange={() => toggleMember(bot.slug)}
                    />
                  </span>
                </label>
              );
            })}
            <OtherOrgBots />
            {/* (#306) the other organizations' bots, greyed, with why */}
            {candidates.length === 0 && (
              <p className="px-2 py-2 text-[13px] text-muted">{t("roomDialog.createFirst")}</p>
            )}
          </div>
          <span
            // Nobody picked yet is where it starts, not a mistake.
            className={clsx("dlg-count", (members.length === 1 || members.length > 8) && "!text-warn-text")}
          >
            {t("roomDialog.count", { count: members.length })}
          </span>
          <p className="dlg-hint mt-1">{t("memory.shown.any")}</p>
        </Field>

        {owner && (appSettings?.beta?.roomFolder === true || folderRoom?.folder) && (
          <div ref={folderPart}>
            <RoomFolderSection
              room={folderRoom}
              path={folderPath}
              error={refused}
              disabled={busy}
              onChoose={() => setChoosing(true)}
              onTaken={() => setFolderPath(null)}
              onRoom={(room) => {
                setFolderRoom(room);
                setRefused("");
              }}
            />
          </div>
        )}

        <div>
          <span className="dlg-label">{t("roomDialog.nobodyMentioned")}</span>
          <div className="dlg-gap flex flex-wrap gap-2">
            {(
              [
                ["lead", t("roomDialog.onlyLead")],
                ...(router?.provider || settings.defaultResponder === "router"
                  ? [["router", t("roomDialog.routerPicks")]]
                  : []),
                ["everyone", t("words.everyone")],
                ["mentions", t("words.nobody")],
              ] as [RoomSettings["defaultResponder"], string][]
            ).map(([value, title]) => (
              <Choice
                key={value}
                selected={settings.defaultResponder === value}
                disabled={busy}
                onSelect={() => update({ defaultResponder: value })}
              >
                {title}
              </Choice>
            ))}
          </div>
          <p className="dlg-hint mt-2">
            {settings.defaultResponder === "lead"
              ? t("roomDialog.leadAnswers", { name: leadName })
              : settings.defaultResponder === "router"
                ? t("roomDialog.routerText", { name: leadName })
                : settings.defaultResponder === "everyone"
                  ? t("roomDialog.everyAnswers")
                  : t("roomDialog.nobodyAnswers")}{" "}
            {t("roomDialog.mentionHelp")}
          </p>
        </div>

        {settings.defaultResponder === "router" && (
          <RoomGoodAt
            roomName={name.trim()}
            members={members.flatMap((slug) => (bots[slug] ? [bots[slug]!] : []))}
            lines={routing}
            onChange={(slug, line) => setRouting((current) => ({ ...current, [slug]: line }))}
            disabled={busy}
          />
        )}

        {(settings.defaultResponder === "lead" || settings.defaultResponder === "router") && (
          <Field label={t("roomDialog.lead")} hint={t("roomDialog.leadHint")}>
            <Select
              label={t("roomDialog.lead")}
              value={settings.lead}
              disabled={busy || members.length === 0}
              onChange={(value) => update({ lead: value })}
              options={members.map(
                (slug) =>
                  [slug, candidates.find((candidate) => candidate.slug === slug)?.name ?? slug] as [string, string],
              )}
              placeholder={t("roomDialog.chooseLead")}
            />
          </Field>
        )}

        <Field label={t("roomDialog.limits")} hint={t("roomDialog.limitsHint")}>
          <Rows className="dlg-limits">
            {(
              [
                ["memberTimeoutMin", "timePerBot", ROOM_LIMITS.memberTimeoutMin[1]],
                ["turnDeadlineMin", "turnLimit", ROOM_LIMITS.turnDeadlineMin[1]],
                ["maxReplies", "replyLimit", ROOM_LIMITS.maxReplies[1]],
              ] as const
            ).map(([key, words, max]) => (
              <Row
                key={key}
                title={t(`roomDialog.${words}`)}
                detail={t("roomDialog.upToLimit", { limit: key === "maxReplies" ? fmt.number(max) : limitWords(max) })}
                end={
                  <span className="dlg-limit">
                    <NumberInput
                      label={t(`roomDialog.${words}`)}
                      value={settings[key]}
                      min={1}
                      max={max}
                      disabled={busy}
                      onChange={(value) => update({ [key]: value })}
                    />
                    <span aria-hidden="true">{key === "maxReplies" ? "" : t("roomDialog.minutes")}</span>
                  </span>
                }
              />
            ))}
          </Rows>
        </Field>

        <div>
          <span className="dlg-label">{t("roomDialog.mode")}</span>
          <div role="radiogroup" aria-label={t("roomDialog.roomMode")} className="dlg-gap grid gap-2.5 sm:grid-cols-2">
            <ModeCard
              selected={settings.mode === "panel"}
              disabled={busy}
              title={t("words.panel")}
              tagline={t("roomDialog.independent")}
              body={t("roomDialog.panelText")}
              onSelect={() => update({ mode: "panel" })}
            />
            <ModeCard
              selected={settings.mode === "roundtable"}
              disabled={busy}
              title={t("words.roundtable")}
              tagline={t("roomDialog.hear")}
              body={t("roomDialog.roundtableText")}
              onSelect={() => update({ mode: "roundtable" })}
            />
          </div>
          <p className="dlg-hint mt-2">
            {settings.mode === "panel"
              ? t("roomDialog.allAtOnce")
              : t("roomDialog.upTo", { rounds: settings.maxWaves, replies: settings.maxReplies })}
          </p>
          {settings.mode === "roundtable" && settings.defaultResponder === "lead" && (
            <p className="dlg-hint mt-1">{t("roomDialog.tip", { lead: leadName })}</p>
          )}
        </div>

        <Field label={t("roomDialog.houseRules")} hint={t("roomDialog.houseRulesHint")}>
          <textarea
            value={guidance}
            disabled={busy}
            maxLength={2000}
            rows={3}
            onChange={(e) => setGuidance(e.target.value)}
            aria-label={t("roomDialog.guidance")}
            className="kf-input !h-auto px-3 scroll-thin w-full resize-y py-2"
          />
          <span className="dlg-count">{guidance.length}/2000</span>
        </Field>

        <button
          type="button"
          onClick={() => setAdvanced((value) => !value)}
          aria-expanded={advanced}
          className="kf-card flex w-full items-center justify-between px-4 py-3 text-[13.5px] font-medium"
          data-press=""
        >
          <span>{t("words.advanced")}</span>
          <ChevronDownIcon size={16} className={clsx("transition-transform", advanced && "rotate-180")} />
        </button>

        {advanced && (
          <div className="kf-card space-y-5 p-4">
            <Field label={t("words.description")} hint={t("roomDialog.descriptionHint")}>
              <input
                value={description}
                disabled={busy}
                onChange={(e) => setDescription(e.target.value)}
                aria-label={t("roomDialog.roomDescription")}
                className="kf-input w-full"
              />
            </Field>

            <Field label={t("words.model")} hint={t("roomDialog.modelHint")}>
              <div className="kf-inset flex items-center justify-between gap-2">
                <span className="text-[12.5px] text-muted">{t("roomDialog.ownModel")}</span>
                <Switch
                  checked={settings.model === "inherit"}
                  disabled={busy}
                  onChange={(on) => update({ model: on ? "inherit" : firstModel() })}
                  label={t("roomDialog.ownModel")}
                />
              </div>
              {settings.model !== "inherit" && (
                <div className="details-model-card kf-card mt-2 !rounded-2xl">
                  <ModelPicker value={settings.model} onChange={(selection) => update({ model: selection })} />
                </div>
              )}
            </Field>

            {settings.mode === "roundtable" && (
              <Toggle
                label={t("roomDialog.canMention")}
                hint={t("roomDialog.mentionOpens")}
                checked={settings.allowCrossMentions}
                disabled={busy}
                onChange={(value) => update({ allowCrossMentions: value })}
              />
            )}

            {settings.mode === "roundtable" && (
              <Field label={t("roomDialog.rounds")} hint={t("roomDialog.roundsHint", { max: ROOM_LIMITS.maxWaves[1] })}>
                <NumberInput
                  label={t("roomDialog.rounds")}
                  value={settings.maxWaves}
                  min={1}
                  max={ROOM_LIMITS.maxWaves[1]}
                  disabled={busy}
                  onChange={(value) => update({ maxWaves: value })}
                />
              </Field>
            )}

            <Toggle
              label={t("words.notifications")}
              hint={t("roomDialog.onePush")}
              checked={settings.notifications}
              disabled={busy}
              onChange={(value) => update({ notifications: value })}
            />

            <div className="grid grid-cols-2 gap-3">
              <Field label={t("words.section")} hint={t("roomDialog.sectionHint")}>
                <div className="space-y-1.5">
                  <Select
                    label={t("words.section")}
                    value={sectionChoice}
                    disabled={busy}
                    onChange={(value) => {
                      setSectionChoice(value);
                      if (value !== "__new") setNewSection("");
                    }}
                    options={[
                      ["", t("words.noSection")],
                      ...sectionOptions.map((name) => [name, name] as [string, string]),
                      ["__new", t("words.newSection")],
                    ]}
                  />
                  {sectionChoice === "__new" && (
                    <input
                      value={newSection}
                      disabled={busy}
                      onChange={(event) => setNewSection(event.target.value)}
                      aria-label={t("roomDialog.newSectionName")}
                      placeholder={t("words.sectionName")}
                      className="kf-input w-full"
                    />
                  )}
                </div>
              </Field>
              <Toggle
                label={t("words.pinnedOne")}
                hint={t("roomDialog.pinnedHint")}
                checked={pinned}
                disabled={busy}
                onChange={setPinned}
              />
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}

        {editing && (
          <div className="space-y-2 border-t border-line pt-3">
            <div className="flex flex-wrap gap-2">
              <Pill variant="ghost" className="text-danger" disabled={busy} onClick={() => setConfirmDelete(true)}>
                <TrashIcon size={13} /> {t("words.deleteRoom")}
              </Pill>
            </div>
            <p className="text-[12px] text-muted">
              <span className="text-fg">{t("words.startOver")}</span>
              {t("roomDialog.startOverText")}
            </p>
            <p className="text-[12px] text-muted">
              <span className="text-fg">{t("words.deleteRoom")}</span> {t("roomDialog.deleteText")}
            </p>
            {confirmDelete && initial && (
              <RoomRoutinesNote
                roomId={initial.id}
                className="flex flex-col gap-1.5 rounded-xl bg-warn-bg px-3 py-2.5 text-[12.5px] text-warn-text"
              />
            )}
            {confirmDelete && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-card p-2">
                <span className="mr-auto text-[12.5px]">{t("roomDialog.deleteAsk")}</span>
                <Pill variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>
                  {t("words.cancel")}
                </Pill>
                <Pill variant="danger" disabled={busy} onClick={() => void remove()}>
                  {busy && <Spinner />} {t("words.delete")}
                </Pill>
              </div>
            )}
          </div>
        )}
        {!editing && <OrgWhere />}
        {/* (#306) a new room is made in the organization in view, for good */}
      </div>

      <ModalFooter>
        <Pill variant="soft" disabled={busy} onClick={onClose}>
          {t("words.cancel")}
        </Pill>
        <Pill loading={busy} disabled={!name.trim()} onClick={() => void save()}>
          {editing ? t("words.save") : t("roomDialog.createRoom")}
        </Pill>
      </ModalFooter>
    </Modal>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="dlg-field">
      <div className="dlg-label">{label}</div>
      {hint && <p className="dlg-hint">{hint}</p>}
      {children}
    </div>
  );
}

function Select({
  value,
  options,
  onChange,
  disabled,
  placeholder,
  label,
}: {
  value: string;
  options: [string, string][];
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  label?: string;
}) {
  return (
    // The app's list, not the browser's <select>
    <ListSelect
      value={value}
      disabled={disabled}
      aria-label={label}
      placeholder={placeholder}
      onChange={onChange}
      options={options.map(([id, label]) => ({ value: id, label }))}
      className="settings-select w-full"
    />
  );
}

/** One of the two modes. A card, because a `<select>` hid what the difference actually is. */
function ModeCard({
  selected,
  disabled,
  title,
  tagline,
  body,
  onSelect,
}: {
  selected: boolean;
  disabled?: boolean;
  title: string;
  tagline: string;
  body: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={clsx("kf-card p-3.5 text-left", disabled && "opacity-50")}
      data-press=""
      data-selected={selected ? "" : undefined}
    >
      <span className="flex items-start gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] leading-5 font-medium">{title}</span>
          <span className="block text-[12.5px] leading-[18px] text-muted">{tagline}</span>
        </span>
        <span className="kin-access-mark" data-on={selected ? "" : undefined}>
          {selected && <CheckIcon size={12} aria-hidden="true" />}
        </span>
      </span>
      <span className="mt-2 block text-[12.5px] leading-[18px] text-pretty text-muted">{body}</span>
    </button>
  );
}

/** A small one-of-N pill, used for "when you mention nobody". */
function Choice({
  selected,
  disabled,
  onSelect,
  children,
}: {
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-pill="soft"
      disabled={disabled}
      onClick={onSelect}
      className={clsx("kf-btn", selected && "!border-bot !bg-bot-bg", disabled && "opacity-50")}
    >
      {children}
    </button>
  );
}

/**
 * A small integer field that survives being emptied. `type="number"` on a phone refuses to clear the
 * last digit, so the field keeps a draft string while focused, selects the value on focus (one tap to
 * replace it) and clamps on blur; typing only commits a value already inside the range.
 */
function NumberInput({
  value,
  min,
  max,
  onChange,
  disabled,
  label,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  disabled?: boolean;
  label?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(String(value));
  }, [value, editing]);
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      aria-label={label}
      disabled={disabled}
      value={editing ? draft : String(value)}
      onFocus={(event) => {
        setEditing(true);
        setDraft(String(value));
        const element = event.currentTarget;
        // One tap should replace the number, not put the caret after it.
        requestAnimationFrame(() => element.select());
      }}
      onChange={(event) => {
        const digits = event.currentTarget.value.replace(/[^0-9]/g, "").slice(0, 3);
        setDraft(digits);
        const next = Number(digits);
        if (digits !== "" && next >= min && next <= max) onChange(next);
      }}
      onBlur={() => {
        setEditing(false);
        const next = draft.trim() === "" ? min : clamp(Number(draft), min, max);
        setDraft(String(next));
        onChange(next);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
      className="kf-input w-full disabled:opacity-50"
    />
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className={clsx("flex items-start gap-3 rounded-xl px-1 py-1.5", disabled && "opacity-50")}>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{label}</div>
        <p className="text-[12px] text-muted">{hint}</p>
      </div>
      <Switch checked={checked} disabled={disabled} onChange={onChange} label={label} />
    </div>
  );
}

function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}
