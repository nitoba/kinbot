// Settings › Bots (board "07 · Settings · Bots"): the actions that make a bot on top, then the bots in their
// sections. Drag a bot to another section, or use its "…"; a section's "…" moves or deletes it. Archived bots wait in a
// row at the end, each with Restore. The sections and moves are the Bot map's (`lib/kinbot/botMapActions.ts`).
import {
  ArchiveIcon,
  ChevronRightIcon,
  FolderGit2Icon,
  FolderPlusIcon,
  GripVerticalIcon,
  PlusIcon,
  SparklesIcon,
  UploadIcon,
} from "../../icons";
import { clsx } from "clsx";
import { useMemo, useRef, useState, type DragEvent } from "react";
import { botRole } from "../../lib/botRoles";
import { addSection, deleteSection, moveBot, moveSection } from "../../lib/kinbot/botMapActions";
import { botChats } from "../../lib/kinbot/chats";
import { availableSections } from "../../lib/sections";
import type { Bot } from "../../lib/types";
import { archivedInT3, openDialog, toast, unarchiveBotProject, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { BotImportPreview } from "../BotArchive";
import { SkillsDialog } from "../SkillsDialog";
import { Pill } from "../ui";
import { SettingBlock, useRowMatch } from "./SettingRows";
import { Group, ListRow, MoreMenu, Panel, type MenuItem } from "./SettingsKit";
import { SpendingLimits } from "./SpendingLimits";
import { t } from "../../lib/i18n";

const report = (operation: Promise<unknown>) =>
  operation.catch((error: unknown) => toast(error instanceof Error ? error.message : t("botsPage.updateFailed")));

/** Puts the focus on something that is on the page once the change that removed its old place has landed. */
const focusLater = (selector: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }));

const focusMenu = (slug: string) => focusLater(`[data-bot="${slug}"] [aria-haspopup="menu"]`);

/** One of the page's actions, marked so a search for its words lights it up. */
function Action({
  id,
  icon,
  children,
  onClick,
  primary,
  label,
}: {
  id: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  onClick: () => void;
  primary?: boolean;
  label?: string;
}) {
  const hit = useRowMatch(id);
  return (
    <Pill
      data-setting={id}
      data-match={hit || undefined}
      aria-label={label}
      variant={primary ? "primary" : "soft"}
      onClick={onClick}
      // i18n-ok: class names
      className={clsx(primary && "bg-bot! text-on-bot!", hit && "ring-2 ring-bot-ring")}
    >
      {icon}
      {children}
    </Pill>
  );
}

function BotRow({
  bot,
  chats,
  sections,
  dragging,
  onDrag,
}: {
  bot: Bot;
  chats: number;
  sections: readonly string[];
  dragging: boolean;
  onDrag: (slug: string | null) => void;
}) {
  const role = botRole(bot);
  const items: MenuItem[] = [
    ...sections.map((name) => ({
      label: t("botsPage.moveTo", { section: name }),
      checked: bot.section === name,
      onSelect: () => void report(moveBot(bot.slug, name)).then(() => focusMenu(bot.slug)),
    })),
    {
      label: t("botsPage.noSection"),
      checked: !bot.section,
      onSelect: () => void report(moveBot(bot.slug, null)).then(() => focusMenu(bot.slug)),
    },
    ...(bot.adopted
      ? [
          {
            label: t("botsPage.plainProject"),
            onSelect: () => openDialog({ kind: "delete-bot", slug: bot.slug }),
          },
        ]
      : []),
  ];
  return (
    <ListRow
      data-bot={bot.slug}
      data-dragging={dragging || undefined}
      draggable
      onDragStart={(event: DragEvent) => {
        event.dataTransfer?.setData("text/plain", bot.slug);
        onDrag(bot.slug);
      }}
      onDragEnd={() => onDrag(null)}
      lead={
        <span className="grid size-9 shrink-0 place-items-center overflow-hidden">
          <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={36} />
        </span>
      }
      title={
        <>
          <span className="truncate">{bot.name}</span>
          {bot.adopted && (
            <span className="text-[11.5px] font-normal text-text-subtle">{t("botsPage.fromProject")}</span>
          )}
        </>
      }
      sub={[bot.label, t("botsPage.chats", { count: chats })].filter(Boolean).join(" · ")}
      end={
        <>
          {role && (
            <span title={role} className="rounded-md bg-fill-2 px-2 py-0.5 text-[11.5px] text-text-subtle">
              {/* i18n-ok: the role's own id */}
              {role === "Main Bot" ? t("botsPage.lead") : t("sidebar.role.creator")}
            </span>
          )}
          <MoreMenu label={t("botsPage.optionsOf", { name: bot.name })} items={items} />
          <GripVerticalIcon size={16} aria-hidden="true" className="shrink-0 cursor-grab text-text-placeholder" />
        </>
      }
    />
  );
}

export function BotsSection() {
  const bots = useApp((state) => state.bots);
  const rooms = useApp((state) => state.rooms);
  const projects = useApp((state) => state.projects);
  const threads = useApp((state) => state.threads);
  const saved = useApp((state) => state.settings?.sections);
  const [skills, setSkills] = useState(false);
  const [importing, setImporting] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const nameField = useRef<HTMLInputElement>(null);

  const all = useMemo(() => Object.values(bots).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)), [bots]);
  const archived = all.filter((bot) => archivedInT3(bot, projects));
  const list = all.filter((bot) => !archivedInT3(bot, projects));
  const sections = availableSections(saved, bots, rooms);
  const chatsOf = (bot: Bot) => {
    const { main, open } = botChats(bot, threads);
    return (main ? 1 : 0) + open.length;
  };
  const lead = list.filter((bot) => botRole(bot) && !(bot.section && sections.includes(bot.section)));
  const unsectioned = list.filter((bot) => !botRole(bot) && !(bot.section && sections.includes(bot.section)));
  const groups: { key: string; name: string | null; title: string; members: Bot[] }[] = [
    ...(lead.length ? [{ key: "lead", name: null, title: t("botsPage.lead"), members: lead }] : []),
    ...sections.map((name) => ({
      key: `s:${name}`,
      name,
      title: name,
      members: list.filter((bot) => bot.section === name),
    })),
    ...(unsectioned.length
      ? [
          {
            key: "none",
            name: null,
            title: sections.length || lead.length ? t("botsPage.noSection") : t("botsPage.yourBots"),
            members: unsectioned,
          },
        ]
      : []),
  ];

  const drop = (name: string | null, key: string) => ({
    "data-section-drop": key,
    "data-over": over === key || undefined,
    onDragOver: (event: DragEvent) => {
      if (!dragging) return;
      event.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver((current) => (current === key ? null : current)),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      const slug = dragging ?? event.dataTransfer?.getData("text/plain");
      setDragging(null);
      setOver(null);
      if (slug && bots[slug] && (bots[slug].section ?? null) !== name) void report(moveBot(slug, name));
    },
  });
  const createSection = () => {
    const name = naming?.trim();
    setNaming(null);
    if (name) void report(addSection(name));
  };

  return (
    <>
      <div className="mb-7 flex flex-wrap items-center gap-2">
        <Action
          id="bots.new"
          primary
          icon={<PlusIcon size={15} aria-hidden="true" />}
          onClick={() => openDialog("new-bot")}
        >
          {t("botsPage.newBot")}
        </Action>
        <Action
          id="bots.adopt"
          icon={<FolderGit2Icon size={15} aria-hidden="true" />}
          onClick={() => openDialog("adopt-project")}
        >
          {t("botsPage.fromProject")}
        </Action>
        <Action id="bots.section" icon={<FolderPlusIcon size={15} aria-hidden="true" />} onClick={() => setNaming("")}>
          {t("botsPage.newSection")}
        </Action>
        <Action
          id="bots.import"
          icon={<UploadIcon size={15} aria-hidden="true" />}
          label={t("botsPage.importZip")}
          onClick={() => setImporting(true)}
        >
          {t("botsPage.import")}
        </Action>
        <Action id="bots.skills" icon={<SparklesIcon size={15} aria-hidden="true" />} onClick={() => setSkills(true)}>
          {t("botsPage.skills")}
        </Action>
        {naming !== null && (
          <form
            className="flex w-full items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              createSection();
            }}
          >
            <input
              ref={nameField}
              autoFocus
              aria-label={t("botsPage.sectionName")}
              value={naming}
              maxLength={60}
              placeholder={t("botsPage.sectionExample")}
              onChange={(event) => setNaming(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setNaming(null);
                }
              }}
              className="settings-input w-64 max-w-full"
            />
            <Pill type="submit" disabled={!naming.trim()}>
              {t("botsPage.addSection")}
            </Pill>
            <Pill type="button" variant="ghost" onClick={() => setNaming(null)}>
              {t("botsPage.cancel")}
            </Pill>
          </form>
        )}
      </div>
      <SettingBlock id="bots.list" bare>
        {list.length === 0 && (
          <Group title={t("botsPage.yourBots")}>
            <Panel>
              <p className="px-4 py-3.5 text-[13.5px] text-text-subtle">{t("botsPage.noBots")}</p>
            </Panel>
          </Group>
        )}
        {groups.map((group) => (
          <Group
            key={group.key}
            title={group.title}
            action={
              group.name &&
              (deleting === group.name ? (
                <span
                  role="group"
                  aria-label={t("botsPage.deleteAsk", { name: group.name ?? "" })}
                  className="flex items-center gap-2 text-[12.5px]"
                >
                  <span className="text-text-subtle">{t("botsPage.movesOut")}</span>
                  <Pill
                    variant="ghost"
                    autoFocus
                    onClick={() => {
                      setDeleting(null);
                      focusLater(`[aria-label="${t("botsPage.sectionOptions", { name: group.name ?? "" })}"]`);
                    }}
                  >
                    {t("botsPage.cancel")}
                  </Pill>
                  <Pill
                    variant="danger"
                    onClick={() => {
                      const name = group.name!;
                      setDeleting(null);
                      focusLater('[data-setting="bots.new"]');
                      void report(
                        deleteSection(
                          name,
                          Object.values(bots).filter((bot) => bot.section === name),
                        ),
                      );
                    }}
                  >
                    {t("botsPage.deleteSection")}
                  </Pill>
                </span>
              ) : (
                <MoreMenu
                  label={t("botsPage.sectionOptions", { name: group.name ?? "" })}
                  items={[
                    {
                      label: t("botsPage.moveUp"),
                      onSelect: () =>
                        void report(moveSection(sections, group.name!, -1)).then(() =>
                          focusLater(`[aria-label="${t("botsPage.sectionOptions", { name: group.name ?? "" })}"]`),
                        ),
                    },
                    {
                      label: t("botsPage.moveDown"),
                      onSelect: () =>
                        void report(moveSection(sections, group.name!, 1)).then(() =>
                          focusLater(`[aria-label="${t("botsPage.sectionOptions", { name: group.name ?? "" })}"]`),
                        ),
                    },
                    { label: t("botsPage.deleteSection"), danger: true, onSelect: () => setDeleting(group.name) },
                  ]}
                />
              ))
            }
          >
            <div {...drop(group.key === "lead" ? null : group.name, group.key)}>
              <Panel>
                {group.members.map((bot) => (
                  <BotRow
                    key={bot.slug}
                    bot={bot}
                    chats={chatsOf(bot)}
                    sections={sections}
                    dragging={dragging === bot.slug}
                    onDrag={setDragging}
                  />
                ))}
                {group.members.length === 0 && (
                  <p className="px-4 py-4 text-[13px] text-text-subtle">{t("botsPage.dragHere")}</p>
                )}
              </Panel>
            </div>
          </Group>
        ))}
        {archived.length > 0 && (
          <div className="mb-6">
            <button
              type="button"
              aria-expanded={archivedOpen}
              onClick={() => setArchivedOpen((value) => !value)}
              className="flex h-11 w-full items-center gap-2.5 rounded-[14px] border border-dashed border-line-strong px-3.5 text-left text-[13px] text-text-subtle hover:bg-hover"
            >
              <ArchiveIcon size={15} aria-hidden="true" />
              <span className="flex-1">{t("botsPage.archived", { count: archived.length })}</span>
              <ChevronRightIcon
                size={15}
                aria-hidden="true"
                className={clsx("transition-transform", archivedOpen && "rotate-90")}
              />
            </button>
            {archivedOpen && (
              <div className="mt-2">
                <Panel>
                  {archived.map((bot) => (
                    <ListRow
                      key={bot.slug}
                      data-bot={bot.slug}
                      lead={
                        <span className="grid size-9 shrink-0 place-items-center overflow-hidden opacity-70">
                          <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={36} />
                        </span>
                      }
                      title={bot.name}
                      sub={
                        <>
                          {bot.label && `${bot.label} · `}
                          <span className="font-mono text-[11.5px]">{bot.workspaceRoot}</span>
                        </>
                      }
                      end={
                        <Pill
                          variant="soft"
                          onClick={() =>
                            void report(
                              unarchiveBotProject(bot).then(() => toast(t("botsPage.isBack", { name: bot.name }))),
                            )
                          }
                        >
                          {t("botsPage.restore")}
                        </Pill>
                      }
                    />
                  ))}
                </Panel>
              </div>
            )}
          </div>
        )}
      </SettingBlock>
      {all.length > 0 && (
        <SettingBlock id="bots.spending">
          <SpendingLimits bots={all} />
        </SettingBlock>
      )}
      {skills && <SkillsDialog onClose={() => setSkills(false)} />}
      {importing && <BotImportPreview onClose={() => setImporting(false)} onComplete={() => setImporting(false)} />}
    </>
  );
}
