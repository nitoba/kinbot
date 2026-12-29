// The app run as someone invited (organizations stage 2, option A of section 45): the same shell, with only what a person has. A
// sidebar of their organizations, Início, Needs you and their rooms; the pages those open; Settings with their account and
// the look of the app (and People, for an admin); and "Not found" for every other address. Nothing of T3, the bots, the vault
// or the machine is here, and so nothing here asks the gateway for it.
import { clsx } from "clsx";
import { Component, Suspense, useEffect, useState, type ReactNode } from "react";
import { ArrowLeftIcon, ChevronLeftIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { LANGUAGE_NAMES, type Locale } from "../../../../../shared/i18n/index.mts";
import type { MessageKey } from "../../../../../shared/i18n/index.mts";
import { setLocale, useLocale } from "../../../lib/i18n";
import { SECTIONS, sectionOf, type SectionId } from "../../../lib/kinbot/settingsModel";
import { PERSON_THEMES, setPersonTheme, usePersonTheme, type PersonTheme } from "../../../lib/kinbot/people/look";
import {
  markWelcomed,
  permissionsOf,
  personRouteOf,
  personSettingsSections,
  isPersonPage,
  mayOpenPage,
} from "../../../lib/kinbot/people/model";
import { useMembership, usePerson } from "../../../lib/kinbot/people/personStore";
import { openHome, openRoutines, openSettings, selectRoom, useApp } from "../../../store";
import type { Settings } from "../../../lib/types";
import { ColumnDivider } from "../../ColumnDivider";
import { Pill, Spinner } from "../../ui";
import { Segmented } from "../Segmented";
import { OrgSwitching } from "../Organizations";
import { AccountSection } from "../account/SettingsAccount";
import { SideNav, SectionList } from "../SettingsNav";
import { TextSizeCard } from "../SettingsTextSize";
import { PageHead, Row, Rows, Section } from "../finish";
import { AccessNotices } from "./AccessNotices";
import { PeopleSection } from "./PeopleSettings";
import { OrgLogSection } from "./OrgLog";
import { TeamUsageSection } from "./TeamUsage";
import { RolesSection } from "./RolesSettings";
import { RoleChanged } from "./RoleChanged";
import { NotFoundPage, PersonHome, PersonNeeds } from "./PersonPages";
import { PersonRoom } from "./PersonRoom";
import { PrivateChat } from "./PrivateChat";
import { isPrivateId } from "../../../lib/kinbot/people/privateChats";
import { PersonSidebar } from "./PersonSidebar";
import { RoleOrganizationSection } from "./RoleOrganization";
import { RoleVaultSection } from "./RoleVault";
import { RoleConnectorsSection } from "./RoleConnectors";
import { RoleBotsSection } from "./RoleBots";
import { overComposer } from "../../../lib/kinbot/overComposer";
import { RightGone, RoleRoutinesPage } from "./RolePages";

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="grid flex-1 place-items-center bg-chat p-8 text-center">
        <div>
          <div className="text-[15px] font-medium">{t("words.somethingWrong")}</div>
          <Pill className="mt-4" onClick={() => this.setState({ error: null })}>
            {t("words.tryAgain")}
          </Pill>
        </div>
      </div>
    );
  }
}

/** Whether what `key` names was theirs a moment ago, on this screen: a right taken away is said, one never held is "Not found". */
function useHad(key: string, has: boolean): boolean {
  const [had, setHad] = useState<string | null>(null);
  if (has && had !== key) setHad(key);
  return !has && had === key;
}

export function PersonShell({ narrow }: { narrow: boolean }) {
  const page = useApp((state) => state.page);
  const selectedRoom = useApp((state) => state.selectedRoom);
  const person = usePerson((state) => state.person);
  const membership = useMembership();
  // An address that isn't theirs stays "Not found" until they go somewhere: the page they were on then is `lostAt`.
  const [lostAt] = useState<{ page: string | null } | null>(() =>
    personRouteOf(location.search).known ? null : { page: useApp.getState().page },
  );
  const lost = lostAt !== null && lostAt.page === page;

  // What the address says, once: a room is theirs only if the gateway lets them read it (the room says so), and a page that
  // isn't one of theirs (a bot, a thread, the vault) is read as nothing.
  useEffect(() => {
    const route = personRouteOf(location.search);
    if (!route.known) return;
    if (route.room) selectRoom(route.room);
    else if (route.page === "settings") {
      const params = new URLSearchParams(location.search);
      openSettings(params.get("section"));
      if (params.get("section") === "bots") useApp.setState({ settingsBot: params.get("bot") });
    } else if (route.page === "needs") useApp.setState({ page: "needs" });
    else if (route.page === "routines") openRoutines();
  }, []);
  // Without a page the desktop opens Início (a phone shows the menu).
  useEffect(() => {
    // Read now: the address above may have just opened a room.
    if (!narrow && !useApp.getState().page && !lost) openHome();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- runs again when the page changes (it may have been closed)
  }, [narrow, page, lost]);
  // Opening a room is the end of the welcome.
  useEffect(() => {
    if (selectedRoom && person && membership) markWelcomed(person.id, membership.orgId);
  }, [selectedRoom, person, membership]);

  const mayOpen = !page || !isPersonPage(page) || mayOpenPage(page, membership && permissionsOf(membership));
  const hadPage = useHad(`${membership?.orgId}:${page}`, mayOpen);
  const back = narrow ? () => history.back() : undefined;
  const leave = narrow ? () => history.back() : () => useApp.setState({ page: null });
  const body = lost ? (
    <NotFoundPage narrow={narrow} {...(back ? { onBack: back } : {})} />
  ) : !mayOpen ? (
    hadPage ? (
      <RightGone />
    ) : (
      <NotFoundPage narrow={narrow} {...(back ? { onBack: back } : {})} />
    )
  ) : page === "routines" ? (
    <RoleRoutinesPage key={membership?.orgId} narrow={narrow} onBack={leave} />
  ) : page === "home" ? (
    <OrgSwitching>
      <PersonHome narrow={narrow} {...(back ? { onBack: back } : {})} />
    </OrgSwitching>
  ) : page === "needs" ? (
    <PersonNeeds narrow={narrow} onBack={leave} />
  ) : page === "room" && selectedRoom && isPrivateId(selectedRoom) ? (
    <PrivateChat key={selectedRoom} id={selectedRoom} narrow={narrow} {...(back ? { onBack: back } : {})} />
  ) : page === "room" && selectedRoom ? (
    <PersonRoom key={selectedRoom} roomId={selectedRoom} narrow={narrow} {...(back ? { onBack: back } : {})} />
  ) : page === "settings" ? (
    <PersonSettingsPage narrow={narrow} onBack={leave} />
  ) : page && !isPersonPage(page) ? (
    <NotFoundPage narrow={narrow} {...(back ? { onBack: back } : {})} />
  ) : null;
  const toastMsg = useApp((state) => state.toast);

  return (
    <div className={clsx("flex h-full", narrow ? "bg-app" : "bg-sidebar")} data-person-shell="">
      <div className={narrow && (page || lost) ? "hidden" : "contents"}>
        <PersonSidebar wide={narrow} />
      </div>
      {!narrow && <ColumnDivider column="sidebar" />}
      <main
        data-inset={narrow ? undefined : ""}
        className={
          narrow ? (page || lost ? "flex min-w-0 flex-1 overflow-hidden" : "hidden") : "kin-inset flex min-w-0 flex-1"
        }
      >
        <Suspense
          fallback={
            <div className="grid flex-1 place-items-center bg-chat text-muted">
              <Spinner size={18} />
            </div>
          }
        >
          <Boundary key={lost ? "lost" : `${page}:${selectedRoom}`}>{body}</Boundary>
        </Suspense>
      </main>
      {toastMsg && (
        <div key={toastMsg} className="pop-in kf-toast" role="status" data-over-composer={overComposer()}>
          {toastMsg}
        </div>
      )}
      <RoleChanged />
      <AccessNotices />
    </div>
  );
}

// ---------- Settings ----------

const choose = (settingsSection: SectionId) => useApp.setState({ settingsSection, settingsBot: null });
/** A section as a person has it: the same name, said for what their role does there. */
const PERSON_SUBTITLE: Partial<Record<SectionId, MessageKey>> = {
  bots: "roleBots.sub",
  connectors: "roleConnectors.sub",
  vault: "roleVault.sub",
  organization: "roleOrg.sub",
};

const PERSON_SECTIONS = (membership: ReturnType<typeof useMembership>) =>
  personSettingsSections(membership && permissionsOf(membership)).flatMap(
    (id) => SECTIONS.find((section) => section.id === id) ?? [],
  );

function SectionView({ id, narrow }: { id: SectionId; narrow: boolean }) {
  if (id === "account") return <AccountSection narrow={narrow} />;
  if (id === "people") return <PeopleSection />;
  if (id === "roles") return <RolesSection />;
  if (id === "bots") return <RoleBotsSection />;
  if (id === "organization") return <RoleOrganizationSection />;
  if (id === "vault") return <RoleVaultSection />;
  if (id === "connectors") return <RoleConnectorsSection />;
  if (id === "team-usage") return <TeamUsageSection />;
  if (id === "log") return <OrgLogSection />;
  return <PersonAppearance />;
}

/** Their look is this device's: light, dark or the system's, the text size, and the language. Nothing is saved on the install. */
function PersonAppearance() {
  const theme = usePersonTheme((state) => state.theme);
  const locale = useLocale();
  return (
    <div className="people-set">
      <Section title={t("people.appearance.theme")}>
        <Rows>
          <Row
            title={t("people.appearance.theme")}
            detail={t("people.appearance.themeHint")}
            end={
              <Segmented<PersonTheme>
                label={t("people.appearance.theme")}
                items={PERSON_THEMES.map((id) => ({
                  id,
                  label: t(`people.appearance.theme.${id}` as "people.appearance.theme.light"),
                }))}
                value={theme}
                onChange={setPersonTheme}
              />
            }
          />
        </Rows>
      </Section>
      <TextSizeCard settings={{} as Settings} />
      <Section title={t("language.label")}>
        <Rows>
          <Row
            title={t("language.label")}
            end={
              <Segmented<Locale>
                label={t("language.label")}
                items={(["pt-BR", "en"] as const).map((id) => ({ id, label: LANGUAGE_NAMES[id] }))}
                value={locale}
                onChange={setLocale}
              />
            }
          />
        </Rows>
      </Section>
    </div>
  );
}

export function PersonSettingsPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const membership = useMembership();
  const picked = useApp((state) => state.settingsSection);
  const sections = PERSON_SECTIONS(membership);
  // An address for a section that isn't theirs (the organization's, the vault, a bot's) is as good as none.
  const theirs = !picked || sections.some((section) => section.id === picked);
  const had = useHad(`${membership?.orgId}:${picked}`, theirs);
  if (!theirs) return had ? <RightGone /> : <NotFoundPage narrow={narrow} onBack={onBack} />;
  const open = sectionOf(picked);
  const shown = narrow ? open : (open ?? sections[0] ?? null);
  const body = shown ? <SectionView key={shown.id} id={shown.id} narrow={narrow} /> : null;
  if (narrow)
    return (
      <div data-page="settings" data-kin-trusted="" className="kin-settings flex min-w-0 flex-1 flex-col bg-chat">
        <header className="shrink-0 px-4 pt-2 pb-1">
          {shown ? (
            <>
              <button
                type="button"
                aria-label={t("settings.back")}
                onClick={() => useApp.setState({ settingsSection: null })}
                className="-ml-1.5 flex h-11 items-center gap-0.5 pr-3 pl-1 text-[15px] text-bot-text"
              >
                <ChevronLeftIcon size={20} aria-hidden="true" /> {t("settings.title")}
              </button>
              <h1 className="font-display text-[28px] leading-9 font-semibold">{shown.label}</h1>
            </>
          ) : (
            <div className="flex items-center gap-1.5 pt-1">
              <button
                type="button"
                aria-label={t("settings.back")}
                onClick={onBack}
                className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
              >
                <ArrowLeftIcon size={20} aria-hidden="true" />
              </button>
              <h1 className="font-display text-[min(28px,calc(var(--screen-w)*0.095))] leading-9 font-semibold">
                {t("settings.title")}
              </h1>
            </div>
          )}
        </header>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-10">
          {shown ? body : <SectionList sections={sections} onPick={choose} value={() => null} searching={false} />}
        </div>
      </div>
    );
  return (
    <div data-page="settings" data-kin-trusted="" className="kin-settings flex min-w-0 flex-1 bg-chat">
      <SideNav sections={sections} active={shown?.id ?? null} onPick={choose} search={null} searching={false} />
      <div
        key={shown?.id ?? "none"}
        className="kin-set-page kf-narrow scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-[880px] px-10 pt-10 pb-14">
          <div className="kf-enter">
            {shown && (
              <PageHead
                title={shown.label}
                subtitle={PERSON_SUBTITLE[shown.id] ? t(PERSON_SUBTITLE[shown.id]!) : shown.subtitle}
              />
            )}
            {body}
          </div>
        </div>
      </div>
    </div>
  );
}
