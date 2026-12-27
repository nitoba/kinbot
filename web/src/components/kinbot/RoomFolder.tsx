// (beta) A room's project folder on the screen: its part of the room's settings with every state it can be in, the page that chooses
// one, and the line of the room's panel (docs/design/DESIGN.md, section 55; server/room-folder.mts).
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BlocksIcon,
  CheckIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderLockIcon,
  FolderOpenIcon,
  LockIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  UsersIcon,
} from "../../icons";
import type { RoomFolderMemberReason, RoomFolderReason, RoomFolderView } from "../../../../shared/room-folder.mts";
import { api } from "../../lib/api";
import { fmt, t } from "../../lib/i18n";
import { folderName, folderPlace, isPath, matches } from "../../lib/kinbot/roomFolder";
import { fetchRoom, type RoomView } from "../../lib/rooms";
import type { AdoptableProject } from "../../lib/types";
import { changeRoomFolder, loadRoom, openDialog, openSettings, selectThread, toast, useApp } from "../../store";
import { Modal, Pill } from "../ui";
import { BoneRows, Card, Note, Tile, type CardTone } from "./finish";
import { ModalFooter } from "./ModalFooter";

/** What a change of the folder stops: the room and its topics at work, those answering now, and the commands left running in them. */
type Working = { count: number; answering: string[]; commands: number };
function useWorkingIn(roomId: string | undefined): Working {
  const room = useApp((s) => (roomId ? s.rooms[roomId] : undefined));
  const all = room ? [room, ...(room.discussions ?? [])] : [];
  return {
    count: all.filter((one) => one.running || one.work?.length).length,
    answering: all.filter((one) => one.running).map((one) => one.id),
    commands: all.reduce((sum, one) => sum + (one.work?.length ?? 0), 0),
  };
}

/** One thing to say about the folder, and what to do about it. */
function StateCard({
  icon,
  title,
  tone,
  tint,
  actions,
  children,
}: {
  icon: ReactNode;
  title: string;
  tone?: CardTone;
  tint?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card pad tone={tone} tint={tint} className="kin-folder-card" role={tone === "warn" ? "status" : undefined}>
      <div className="flex items-start gap-3">
        <Tile size={44} tint={tone === "warn" ? "warn" : tint}>
          {icon}
        </Tile>
        <div className="min-w-0 flex-1 self-center">
          <p className="kin-folder-title">{title}</p>
          <p className="kin-folder-text">{children}</p>
        </div>
      </div>
      {actions && <div className="kin-folder-actions">{actions}</div>}
    </Card>
  );
}

/** "Change the folder now?", with conversations at work in it. */
function StopFirst({
  taking,
  working,
  busy,
  onGo,
  onCancel,
}: {
  taking: boolean;
  working: Working;
  busy: boolean;
  onGo: () => void;
  onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <StateCard
      icon={<RefreshCwIcon size={20} />}
      tone="warn"
      title={taking ? t("roomFolder.takeNow") : t("roomFolder.changeNow")}
      actions={
        <>
          <Pill variant={taking ? "tonal" : "primary"} loading={busy} onClick={onGo}>
            {taking ? t("roomFolder.stopTake") : t("roomFolder.stopChange")}
          </Pill>
          <Pill ref={cancel} variant="soft" disabled={busy} onClick={onCancel}>
            {t("words.cancel")}
          </Pill>
        </>
      }
    >
      {t("roomFolder.working", { count: working.count, commands: working.commands })}
    </StateCard>
  );
}

const message = (cause: unknown) => (cause instanceof Error && cause.message ? cause.message : t("roomFolder.failed"));

/** Who works in the room without the project's rules, by why. */
function NotLoading({ folder }: { folder: RoomFolderView }) {
  const bots = useApp((s) => s.bots);
  const reasons = [...new Set(folder.members.flatMap(({ reason }) => (reason ? [reason] : [])))];
  return reasons.map((reason: RoomFolderMemberReason) => {
    const slugs = folder.members.filter((member) => member.reason === reason).map(({ slug }) => slug);
    const only = slugs.length === 1 ? bots[slugs[0]!] : undefined;
    return (
      <StateCard
        key={reason}
        icon={<BlocksIcon size={20} />}
        title={t("roomFolder.member", {
          count: slugs.length,
          names: fmt.list(slugs.map((slug) => bots[slug]?.name ?? slug)),
        })}
        actions={
          reason === "provider" &&
          only && (
            <Pill
              variant="tonal"
              // One update: closing the dialog first goes back to the room on a phone.
              onClick={() => only.mainThreadId && selectThread(only, only.mainThreadId, true)}
            >
              {t("roomFolder.changeModel")}
            </Pill>
          )
        }
      >
        {t(`roomFolder.member.${reason}`, { count: slugs.length })}
      </StateCard>
    );
  });
}

/** Its part of the room's settings. `path`: the one chosen for a room that isn't made yet. */
export function RoomFolderSection({
  room,
  path,
  error: given,
  disabled,
  onChoose,
  onTaken,
  onRoom,
}: {
  room: Pick<RoomView, "id" | "folder" | "folderOff"> | null;
  path?: string | null;
  /** Why the folder chosen for a new room was refused. */
  error?: string;
  disabled?: boolean;
  onChoose: () => void;
  onTaken: () => void;
  onRoom: (room: RoomView) => void;
}) {
  const working = useWorkingIn(room?.id);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const folder: RoomFolderView | null = room?.folder ?? (path ? { path, usable: true, members: [] } : null);
  const name = folder ? folderName(folder.path) : "";

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    await work().catch((cause: unknown) => setError(message(cause)));
    setBusy(false);
  };
  const take = () => {
    if (!room) return onTaken();
    void run(async () => {
      onRoom(await changeRoomFolder(room.id, null, working.answering));
      setAsking(false);
      toast(t("roomFolder.taken"));
    });
  };
  const again = () =>
    room &&
    run(async () => {
      onRoom(await fetchRoom(room.id));
      void loadRoom(room.id, true);
    });
  const off = disabled || busy;
  const change = (words = t("roomFolder.change"), variant: "primary" | "tonal" | "soft" = "tonal") => (
    <Pill variant={variant} disabled={off} onClick={onChoose}>
      {words}
    </Pill>
  );
  const takeOff = (
    <Pill variant="soft" disabled={off} loading={busy} onClick={() => (working.count ? setAsking(true) : take())}>
      {t("roomFolder.take")}
    </Pill>
  );

  const why = (reason: RoomFolderReason) => {
    if (reason === "missing")
      return (
        <StateCard
          icon={<TriangleAlertIcon size={20} />}
          tone="warn"
          title={t("roomFolder.missing", { name })}
          actions={
            <>
              {change(t("roomFolder.chooseAgain"))}
              {takeOff}
            </>
          }
        >
          {t("roomFolder.missingText")}
        </StateCard>
      );
    if (reason === "unreadable")
      return (
        <StateCard
          icon={<LockIcon size={20} />}
          tone="warn"
          title={t("roomFolder.unreadable")}
          actions={
            <>
              <Pill variant="tonal" loading={busy} disabled={disabled} onClick={again}>
                {t("words.tryAgain")}
              </Pill>
              {change(undefined, "soft")}
            </>
          }
        >
          {t("roomFolder.unreadableText")}
        </StateCard>
      );
    if (reason === "isolated")
      return (
        <StateCard
          icon={<ShieldCheckIcon size={20} />}
          tint="var(--info)"
          title={t("roomFolder.isolated")}
          actions={
            <>
              <Pill variant="tonal" onClick={() => openSettings("permissions")}>
                {t("roomFolder.seeIsolation")}
              </Pill>
              {folder && takeOff}
            </>
          }
        >
          {t("roomFolder.isolatedText")}
        </StateCard>
      );
    if (reason === "people")
      return (
        <StateCard
          icon={<UsersIcon size={20} />}
          tint="var(--info)"
          title={t("roomFolder.people")}
          actions={folder && takeOff}
        >
          {t("roomFolder.peopleText")}
        </StateCard>
      );
    return (
      <StateCard
        icon={<TriangleAlertIcon size={20} />}
        tone="warn"
        title={t("roomFolder.cant", { name })}
        actions={
          <>
            {reason !== "off" && change(t("roomFolder.chooseAgain"))}
            {takeOff}
          </>
        }
      >
        {folder?.message}
      </StateCard>
    );
  };

  return (
    <section className="dlg-field" aria-label={t("roomFolder.title")} data-room-folder={folder?.reason ?? ""}>
      <div className="dlg-label">{t("roomFolder.title")}</div>
      <p className="dlg-hint">{t("roomFolder.hint")}</p>
      <div className="dlg-gap flex flex-col gap-3">
        {(given || error) && (
          <Note tone="danger" title={given ? t("roomFolder.createdWithout") : undefined}>
            {error || given}
          </Note>
        )}
        {asking ? (
          <StopFirst taking working={working} busy={busy} onGo={take} onCancel={() => setAsking(false)} />
        ) : folder?.reason ? (
          why(folder.reason)
        ) : folder ? (
          <>
            <Card pad tint="var(--success)" className="kin-folder-card">
              <div className="flex items-center gap-3">
                <Tile size={44} tint="success">
                  <FolderOpenIcon size={21} />
                </Tile>
                <div className="min-w-0 flex-1">
                  <p className="kin-folder-title">{name}</p>
                  <p className="kin-folder-text">{folderPlace(folder.path)}</p>
                </div>
              </div>
              <ul className="kf-inset kin-folder-can">
                {[t("roomFolder.follow"), t("roomFolder.edit"), t("roomFolder.keep")].map((line) => (
                  <li key={line}>
                    <CheckIcon size={15} aria-hidden="true" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
              <div className="kin-folder-actions">
                {change()}
                {takeOff}
              </div>
            </Card>
            <NotLoading folder={folder} />
          </>
        ) : room?.folderOff ? (
          why(room.folderOff)
        ) : (
          <StateCard
            icon={<FolderIcon size={20} />}
            title={t("roomFolder.none")}
            actions={change(t("roomFolder.choose"))}
          >
            {t("roomFolder.noneText")}
          </StateCard>
        )}
      </div>
    </section>
  );
}

/** A row of the list: a project to pick, or one that can't be and why. */
function FolderRow({
  name,
  place,
  picked,
  why,
  onPick,
}: {
  name: string;
  place: string;
  picked?: boolean;
  why?: string;
  onPick?: () => void;
}) {
  const words = (
    <span className="min-w-0 flex-1">
      <span className="kin-folder-name">{name}</span>
      <span className="kin-folder-text">{why ?? place}</span>
    </span>
  );
  if (!onPick)
    return (
      <li className="kf-card kin-folder-row" data-blocked="">
        <Tile>
          <FolderLockIcon size={18} />
        </Tile>
        {words}
      </li>
    );
  return (
    <button
      type="button"
      role="radio"
      aria-checked={!!picked}
      onClick={onPick}
      className="kf-card kin-folder-row"
      data-press=""
      data-selected={picked ? "" : undefined}
    >
      <Tile tint={picked ? "bot" : undefined}>
        <FolderOpenIcon size={18} />
      </Tile>
      {words}
      <span className="kin-access-mark" data-on={picked ? "" : undefined}>
        {picked && <CheckIcon size={12} aria-hidden="true" />}
      </span>
    </button>
  );
}

/** Chooses the folder: this computer's projects, or a path written by hand. `room`: one that exists takes it at once. */
export function FolderPicker({
  room,
  current,
  onBack,
  onClose,
  onPath,
  onRoom,
}: {
  room: Pick<RoomView, "id"> | null;
  current: string | null;
  onBack: () => void;
  onClose: () => void;
  /** Chosen for a room that isn't made yet. */
  onPath: (path: string) => void;
  onRoom: (room: RoomView) => void;
}) {
  const [projects, setProjects] = useState<AdoptableProject[] | null>(null);
  const [listed, setListed] = useState(true);
  const [words, setWords] = useState("");
  const [picked, setPicked] = useState<string | null>(current);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const working = useWorkingIn(room?.id);
  // Opening the keyboard over the list would hide what the page is for.
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    api.roomProjects().then(
      (list) => live && setProjects(list),
      () => {
        if (!live) return;
        setProjects([]);
        setListed(false);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const typed = isPath(words) ? words.trim() : null;
  const shown = (projects ?? []).filter(
    (project) => typed || !words.trim() || matches(words, project.title, folderPlace(project.workspaceRoot)),
  );
  const open = typed ? [] : shown.filter((project) => !project.blocked);
  const blocked = typed ? [] : shown.filter((project) => project.blocked);
  // Only what is in sight is chosen: a search leaves out the one picked before.
  const chosen = typed ?? (open.some((project) => project.workspaceRoot === picked) ? picked : null);

  const pick = (path: string) => {
    setPicked(path);
    setError("");
    setAsking(false);
  };
  const use = async (sure = false) => {
    if (!chosen || busy) return;
    if (!room) return onPath(chosen);
    if (chosen === current) return onBack();
    if (working.count && !sure) return setAsking(true);
    setBusy(true);
    setError("");
    try {
      onRoom(await changeRoomFolder(room.id, chosen, working.answering));
      toast(t("roomFolder.changed", { name: folderName(chosen) }));
    } catch (cause) {
      setError(message(cause));
      setAsking(false);
      setBusy(false);
    }
  };

  return (
    <Modal
      onClose={() => !busy && onClose()}
      onBack={() => !busy && onBack()}
      title={t("roomFolder.pick")}
      className="kin-folder-pick w-[620px] max-w-full"
      initialFocus={heading}
    >
      <div ref={heading} tabIndex={-1} className="dlg-fields scroll-thin min-h-0 flex-1 overflow-y-auto outline-none">
        <label className="kf-search kin-folder-search">
          <SearchIcon size={16} aria-hidden="true" />
          <input
            type="text"
            value={words}
            disabled={busy}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={t("roomFolder.search")}
            aria-label={t("roomFolder.search")}
            onChange={(event) => {
              setWords(event.target.value);
              setError("");
              setAsking(false);
            }}
            onKeyDown={(event) => event.key === "Enter" && typed && void use()}
          />
        </label>
        {typed ? (
          <section>
            <h3 className="dlg-label mb-2 !text-muted">{t("roomFolder.typed")}</h3>
            <div role="radiogroup" aria-label={t("roomFolder.typed")} className="kin-folder-list">
              <FolderRow name={folderName(typed)} place={typed} picked onPick={() => {}} />
            </div>
          </section>
        ) : !projects ? (
          <BoneRows rows={3} />
        ) : (
          <>
            {open.length > 0 && (
              <section>
                <h3 className="dlg-label mb-2 !text-muted">{t("roomFolder.projects")}</h3>
                <div role="radiogroup" aria-label={t("roomFolder.projects")} className="kin-folder-list">
                  {open.map((project) => (
                    <FolderRow
                      key={project.id}
                      name={folderName(project.workspaceRoot)}
                      place={folderPlace(project.workspaceRoot)}
                      picked={chosen === project.workspaceRoot}
                      onPick={() => pick(project.workspaceRoot)}
                    />
                  ))}
                </div>
              </section>
            )}
            {open.length === 0 && (
              <p role="status" className="dlg-hint">
                {!listed
                  ? t("roomFolder.listFailed")
                  : words.trim()
                    ? t("roomFolder.noMatch")
                    : t("roomFolder.noProjects")}
              </p>
            )}
            {blocked.length > 0 && (
              <section>
                <h3 className="dlg-label mb-2 !text-muted">{t("roomFolder.blocked")}</h3>
                <ul className="kin-folder-list">
                  {blocked.map((project) => (
                    <FolderRow
                      key={project.id}
                      name={project.title || folderName(project.workspaceRoot)}
                      place={folderPlace(project.workspaceRoot)}
                      why={project.blocked}
                    />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
        <Note tone="warn">{t("roomFolder.warning")}</Note>
      </div>
      {(error || asking) && (
        <div className="kin-folder-ask">
          {error && <Note tone="danger">{error}</Note>}
          {asking && (
            <StopFirst
              taking={false}
              working={working}
              busy={busy}
              onGo={() => void use(true)}
              onCancel={() => setAsking(false)}
            />
          )}
        </div>
      )}
      {!asking && (
        <ModalFooter className="kin-folder-foot">
          <Pill loading={busy} disabled={!chosen} onClick={() => void use()}>
            <FolderOpenIcon size={16} aria-hidden="true" /> {t("roomFolder.use")}
          </Pill>
        </ModalFooter>
      )}
    </Modal>
  );
}

/** Under the room's name: the folder its bots work in, and the way to its settings. */
export function RoomFolderBar({ room }: { room: Pick<RoomView, "id" | "folder"> }) {
  const { folder } = room;
  if (!folder) return null;
  const name = folderName(folder.path);
  return (
    <button
      type="button"
      className="kin-folder-bar"
      data-off={folder.usable ? undefined : ""}
      aria-label={t("roomFolder.barLabel", { name })}
      onClick={() => openDialog({ kind: "room", id: room.id })}
    >
      {folder.usable ? (
        <FolderOpenIcon size={16} aria-hidden="true" />
      ) : (
        <TriangleAlertIcon size={16} aria-hidden="true" />
      )}
      <span className="kin-folder-bar-words">
        <span className="kin-folder-bar-name">{name}</span>
        <span>{folder.usable ? t("roomFolder.bar") : t("roomFolder.barOff")}</span>
      </span>
      <ChevronRightIcon size={15} aria-hidden="true" />
    </button>
  );
}
