// Settings as a page (delivery 8; "07 · Settings" in docs/design), in place of Kinbot's modal. A side navigation
// of four groups and a search on a wide screen; on a phone the list of sections, then the one you picked with Back.
// Every control saves where it stands, so the page has no Save button. `lib/kinbot/settingsModel.ts` is the data shape.
import { clsx } from "clsx";
import { ArrowLeftIcon, ChevronLeftIcon, WifiOffIcon } from "../../icons";
import { useEffect, useMemo, useState } from "react";
import { globalRuntimeMode, effectiveAccessLevel } from "../../../../shared/access-level.mts";
import { api } from "../../lib/api";
import { fullscreenSupported } from "../../lib/fullscreen";
import {
  firstMatch,
  searchSettings,
  searchSummary,
  sectionOf,
  sectionValue,
  type Env,
  type SectionId,
} from "../../lib/kinbot/settingsModel";
import { botTokens } from "../../lib/kinbot/botTokens";
import { useRouterView } from "../../lib/kinbot/routerStore";
import { useApp } from "../../store";
import { useThemeUi } from "../../lib/kinbot/themeUi"; // The theme editor widens the column
import { onOtherProfile } from "../SettingsDialog";
import { SectionBody } from "./SettingsSections";
import { SearchBox, SectionList, SideNav } from "./SettingsNav";
import { ProfileLink } from "./SettingsProfile";
import { BoneRows, Empty, Loading, Note, PageHead } from "./finish";
import { SettingsHeadSlots, SettingsView } from "./SettingRows";
import { t } from "../../lib/i18n";
import { reserveUsed, useReserve } from "../../lib/kinbot/reserve"; // (#423)
import { useAccount } from "../../lib/kinbot/account/accountStore";
import { CloudState, useCloudTranscription } from "./SettingsYou";
import type { CloudTranscription } from "../../lib/cloudSpeech";

const choose = (settingsSection: SectionId) => useApp.setState({ settingsSection, settingsBot: null });

function useEnv(cloud: CloudTranscription | null): Env {
  const t3 = useApp((state) => state.runtimeFeatures.voiceTranscription);
  // The key and model rows show once the gateway names a provider, so a search offers them only then.
  const provider = !!cloud?.provider;
  const router = !!useRouterView().view?.provider; // the daily limit row exists once a decision model is set up
  const accountStatus = useAccount((store) => store.state?.status); // the account's rows exist once there is one
  const appPassword = useAccount((store) => store.state?.appPassword === true); // an install with a password has a session to leave too
  const reserve = useReserve((state) => !!state.view && reserveUsed(state.view.settings));
  return useMemo(
    () => ({
      fullscreen: fullscreenSupported(),
      "t3-transcription": !!t3,
      "main-profile": !onOtherProfile(),
      "cloud-provider": provider,
      "cloud-model": provider,
      router,
      reserve,
      account: accountStatus === "ready",
      "no-account": accountStatus === "none",
      "sign-out": accountStatus === "ready" || (accountStatus === "none" && appPassword),
    }),
    [t3, provider, router, reserve, accountStatus, appPassword],
  );
}

/** The way in that is on ("Tailscale"), for the phone's list. Asks the gateway only while that list is showing. */
function useRemoteWay(wanted: boolean) {
  const [way, setWay] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    api
      .access()
      .then((state) => {
        if (!live) return;
        setWay(
          state.tailscale.enabled || state.tailscale.fromEnv
            ? "Tailscale"
            : state.tunnel.enabled
              ? "Cloudflare"
              : state.cloudflareAccess
                ? t("settings.ownDomain")
                : null,
        );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wanted]);
  return way;
}

function NoMatch({ query }: { query: string }) {
  return (
    <div role="status" className="kin-swap kf-card">
      <Empty mood="curious" title={t("settings.noMatch", { query: query.trim() })}>
        {t("settings.noMatchHint")}
      </Empty>
    </div>
  );
}

export function SettingsPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const settings = useApp((state) => state.settings);
  const picked = useApp((state) => state.settingsSection);
  const settingsBot = useApp((state) => state.settingsBot);
  const connection = useApp((state) => state.connection);
  const editingTheme = useThemeUi((state) => state.editing) && picked === "appearance";
  const bots = useApp((state) => state.bots);
  const cloud = useCloudTranscription();
  const env = useEnv(cloud.state);
  const [query, setQuery] = useState("");
  const result = useMemo(() => searchSettings(query, env), [query, env]);
  const open = sectionOf(picked);
  // On a wide screen a section is always open: the one picked, else the first the search leaves.
  const shown = narrow
    ? open
    : result.sections.some((section) => section.id === open?.id)
      ? open
      : (result.sections[0] ?? null);
  const hits = shown ? result.rows.get(shown.id) : undefined;
  const target = shown && query.trim() ? firstMatch(result, shown.id, env) : null;
  useEffect(() => {
    if (target) document.querySelector(`[data-setting="${target}"]`)?.scrollIntoView?.({ block: "center" });
  }, [target]);

  // The page wears the lead bot's colour for its primary buttons and selections (the boards' green), unless Accent is Neutral.
  const lead = useMemo(() => Object.values(bots).find((bot) => bot.primary), [bots]);
  const tint = settings?.accent === "black" || !lead ? undefined : botTokens(lead.color);

  const full = useMemo(() => {
    const own = globalRuntimeMode(settings);
    return Object.values(bots).filter(
      (bot) => !bot.hidden && effectiveAccessLevel(bot.accessLevel, own) === "full-access",
    ).length;
  }, [bots, settings]);
  const remoteWay = useRemoteWay(narrow && !picked);
  const botCount = Object.values(bots).filter((bot) => !bot.hidden).length;
  const valueOf = (id: SectionId) =>
    sectionValue(id, { fullAccessBots: full, remoteWay, theme: settings?.theme, bots: botCount });

  // Connectors writes what needs the person under its name, and puts its "+" beside it.
  const ownHead = shown?.id === "connectors";
  // ("Acesso fino") A bot's Apps and tools page has its own head, under Bots.
  const botPage = shown?.id === "bots" ? settingsBot : null;
  const [note, setNote] = useState<HTMLElement | null>(null);
  const [aside, setAside] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => (narrow ? { note, aside } : null), [narrow, note, aside]);

  const search = <SearchBox query={query} onChange={setQuery} wide={!narrow} summary={searchSummary(query, result)} />;
  const offline = connection !== "open";
  const body = !settings ? (
    <Loading loading skeleton={<BoneRows rows={4} />}>
      {null}
    </Loading>
  ) : shown ? (
    <SettingsView.Provider value={{ query: query.trim(), hits }}>
      <CloudState.Provider value={cloud}>
        <SettingsHeadSlots.Provider value={slots}>
          <fieldset disabled={offline} className="m-0 min-w-0 border-0 p-0">
            <SectionBody id={shown.id} settings={settings} narrow={narrow} bot={botPage} />
          </fieldset>
        </SettingsHeadSlots.Provider>
      </CloudState.Provider>
    </SettingsView.Provider>
  ) : (
    <NoMatch query={query} />
  );
  const banner = offline && (
    <div className="kin-late">
      <div>
        <Note tone="warn" icon={<WifiOffIcon size={16} />} className="mb-5">
          {t("settings.offline")}
        </Note>
      </div>
    </div>
  );

  if (narrow) {
    return (
      <div
        data-page="settings"
        data-kin-trusted=""
        style={tint}
        className="kin-settings flex min-w-0 flex-1 flex-col bg-chat"
      >
        {shown && editingTheme ? null : botPage ? null : shown ? (
          <header className="shrink-0 px-4 pt-2 pb-1">
            <button
              type="button"
              aria-label={t("settings.back")}
              onClick={onBack}
              className="-ml-1.5 flex h-11 items-center gap-0.5 pr-3 pl-1 text-[15px] text-bot-text"
            >
              <ChevronLeftIcon size={20} aria-hidden="true" /> {t("settings.title")}
            </button>
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <h1 className="font-display text-[28px] leading-9 font-semibold">{shown.label}</h1>
                {ownHead && <p ref={setNote} className="pb-3 text-[13.5px] text-text-subtle" />}
              </div>
              {ownHead && <div ref={setAside} className="shrink-0" />}
            </div>
          </header>
        ) : (
          <header className="flex shrink-0 items-center gap-1.5 px-3 pt-3 pb-2">
            <button
              type="button"
              aria-label={t("settings.back")}
              onClick={onBack}
              className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
            >
              <ArrowLeftIcon size={20} aria-hidden="true" />
            </button>
            <h1 className="min-w-0 flex-1 truncate font-display text-[min(28px,calc(var(--screen-w)*0.095))] leading-9 font-semibold">
              {t("settings.title")}
            </h1>
          </header>
        )}
        <div className={clsx("scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-10", botPage && "pt-4")}>
          {banner}
          {shown ? (
            <>
              {!editingTheme && !ownHead && !botPage && (
                <p className="mb-5 text-[13.5px] text-muted">{shown.subtitle}</p>
              )}
              {body}
            </>
          ) : (
            <>
              <div className="mb-4">{search}</div>
              {result.sections.length === 0 ? (
                <NoMatch query={query} />
              ) : (
                <SectionList
                  sections={result.sections}
                  onPick={choose}
                  value={valueOf}
                  searching={query.trim() !== ""}
                  hits={result.rows}
                  query={query.trim()}
                  profile={
                    query.trim() ? null : (
                      <ProfileLink name={settings?.userName ?? ""} onOpen={() => choose("account")} />
                    )
                  }
                />
              )}
            </>
          )}
        </div>
      </div>
    );
  }
  return (
    <div data-page="settings" data-kin-trusted="" style={tint} className="kin-settings flex min-w-0 flex-1 bg-chat">
      <SideNav
        sections={result.sections}
        active={shown?.id ?? null}
        onPick={choose}
        search={search}
        searching={query.trim() !== ""}
        hits={result.rows}
      />
      {/* Keyed by section, so each one opens at its top. */}
      <div
        key={shown?.id ?? "none"}
        className="kin-set-page kf-narrow scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto"
      >
        {/* The block is 800 wide and centred in what is left of the nav, as the frame draws it, on any width. */}
        <div className={clsx("mx-auto w-full px-10 pt-10 pb-14", editingTheme ? "max-w-[1180px]" : "max-w-[880px]")}>
          {banner}
          {/* A section's blocks arrive one after the other each time another is picked. */}
          <div key={shown?.id ?? "none"} className="kf-enter">
            {shown && !editingTheme && !botPage && <PageHead title={shown.label} subtitle={shown.subtitle} />}
            {body}
          </div>
        </div>
      </div>
    </div>
  );
}
