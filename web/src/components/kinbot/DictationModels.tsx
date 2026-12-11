// "Dictation models" (board "40 · Dictation", 2): the three picks for the dictation language (Kinbot's own choice, by
// grade and time on this machine), the other models sorted by grade, speed or size, a search, and what is free on the
// disk. A download goes on when it closes: the store (lib/kinbot/useVoiceModels.ts) owns it.
import { useMemo, useState } from "react";
import { HardDriveIcon, MicIcon, SearchIcon, ShieldCheckIcon, XIcon } from "../../icons";
import { getLocale, t } from "../../lib/i18n";
import { refresh, useVoiceModels } from "../../lib/kinbot/useVoiceModels";
import {
  formatBytes,
  matchesModel,
  recommend,
  sortModels,
  tierOf,
  type PickKind,
  type SortBy,
  type VoiceModel,
} from "../../lib/kinbot/voiceModels";
import { Select } from "../SettingsParts";
import { Modal, Pill } from "../ui";
import { Bone, Card, Loading, Tile } from "./finish";
import { ModalFooter } from "./ModalFooter";
import { DeleteModel, languageWord, ModelCard, ModelRow } from "./DictationModelParts";
import { Scene, useSceneBots, type SceneMood } from "./Scene";
import { Segmented } from "./SettingsKit";

/** How many of the other models show before "See all". */
const FIRST_ROWS = 4;

/** Words over a small hill with the person's bot: nothing to show, and the one way on. */
export function DictationScene({
  title,
  text,
  mood = "idle",
  action,
  className,
}: {
  title: string;
  text?: string;
  mood?: SceneMood;
  action?: React.ReactNode;
  className?: string;
}) {
  const bots = useSceneBots();
  return (
    <Card className={`kin-dm-scene ${className ?? ""}`}>
      <div role="status" className="kin-dm-scene-words">
        <p className="kin-dm-scene-title">{title}</p>
        {text && <p className="kin-dm-scene-text">{text}</p>}
        {action && <div className="kin-dm-scene-action">{action}</div>}
      </div>
      <Scene bots={bots.slice(0, 1)} mood={mood} size="card" />
    </Card>
  );
}

/** The languages the models were measured in, the dictation's first. */
function languagesOf(models: readonly VoiceModel[], first: string) {
  const all = new Set<string>([first]);
  for (const model of models) for (const code of Object.keys(model.benchmark?.accuracy ?? {})) all.add(code);
  const named = [...all].filter((code) => code !== "auto").map((code) => [code, languageWord(code)] as const);
  const cap = (word: string) => word.charAt(0).toLocaleUpperCase(getLocale()) + word.slice(1);
  return named
    .toSorted(([a, x], [b, y]) => Number(b === first) - Number(a === first) || x.localeCompare(y))
    .map(([code, word]) => [code, cap(word)] as const);
}

export function DictationModels({ language: initial, onClose }: { language: string; onClose: () => void }) {
  const now = useVoiceModels();
  const [language, setLanguage] = useState(initial === "auto" ? "en" : initial);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortBy>("grade");
  const [all, setAll] = useState(false);
  const [deleting, setDeleting] = useState<VoiceModel | null>(null);
  const models = useMemo(() => now.models ?? [], [now.models]);
  const tier = tierOf(now.status);
  const picks = useMemo(() => recommend(models, language, tier), [models, language, tier]);
  const picked = (["best", "lightest", "precise"] as const)
    .map((kind) => [kind, picks[kind]] as const)
    .filter((entry): entry is readonly [PickKind, VoiceModel] => !!entry[1]);
  const pickedIds = new Set(picked.map(([, model]) => model.id));
  const searching = !!query.trim();
  const others = sortModels(
    models.filter((model) => (searching ? matchesModel(model, query) : !pickedIds.has(model.id))),
    sort,
    language,
    tier,
  );
  const shown = all || searching ? others : others.slice(0, FIRST_ROWS);
  const nothingYet = !models.some((model) => model.state === "installed");
  const languages = languagesOf(models, language);
  const free = now.free;

  return (
    <Modal bare label={t("dm.title")} onClose={onClose} className="kin-dm-dialog">
      <header className="kin-dm-head">
        <Tile tint="bot" size={44}>
          <MicIcon size={20} />
        </Tile>
        <div className="min-w-0 flex-1">
          <h2 className="kin-dm-title">{t("dm.title")}</h2>
          <p className="kin-dm-sub">{t("dm.subtitle")}</p>
        </div>
        <button type="button" className="kf-icon-btn" aria-label={t("modal.close")} onClick={onClose}>
          <XIcon size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="kin-dm-tools">
        <label className="kf-search kin-dm-search">
          <SearchIcon size={15} aria-hidden="true" />
          <input
            type="search"
            aria-label={t("dm.search")}
            placeholder={t("dm.search")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Select label={t("dm.language")} value={language} options={languages} onChange={setLanguage} />
      </div>
      <div className="kin-dm-body">
        {now.problem === "down" && !now.models ? (
          <DictationScene
            mood="sleeping"
            title={t("dm.loadFailed")}
            text={t("dm.loadFailedText")}
            action={
              <Pill onClick={() => void refresh()}>
                {t("dm.retry")}
              </Pill>
            }
          />
        ) : (
          <Loading
            loading={now.loading}
            label={t("dm.loading")}
            skeleton={
              <div className="kin-dm-picks">
                {[0, 1, 2].map((index) => (
                  <Card key={index} className="kin-dm-card">
                    <div className="kin-dm-card-head">
                      <Bone width={52} height={52} radius={52} />
                      <div className="flex flex-1 flex-col gap-2">
                        <Bone width="60%" height={10} radius={5} />
                        <Bone width="80%" height={12} radius={6} />
                      </div>
                    </div>
                    <Bone width="100%" height={62} radius={12} />
                    <Bone width="100%" height={30} radius={8} />
                    <Bone width="100%" height={36} radius={10} />
                  </Card>
                ))}
              </div>
            }
          >
            {!searching && picked.length > 0 && (
              <section aria-labelledby="dm-best">
                <h3 id="dm-best" className="kin-dm-h3">
                  {t("dm.bestFor", { language: languageWord(language) })}
                </h3>
                <div className="kin-dm-picks">
                  {picked.map(([kind, model]) => (
                    <ModelCard
                      key={model.id}
                      model={model}
                      pick={kind}
                      now={now}
                      language={language}
                      tier={tier}
                      main={nothingYet && kind === "best"}
                      onDelete={setDeleting}
                    />
                  ))}
                </div>
              </section>
            )}
            {searching && !others.length ? (
              <DictationScene
                title={t("dm.noMatch", { query: query.trim() })}
                text={t("dm.noMatchText")}
                action={
                  <Pill variant="soft" onClick={() => setQuery("")}>
                    {t("dm.clearSearch")}
                  </Pill>
                }
              />
            ) : (
              others.length > 0 && (
                <section aria-labelledby="dm-others">
                  <div className="kin-dm-others-head">
                    <h3 id="dm-others" className="kin-dm-h3">
                      {t("dm.others")}
                    </h3>
                    <Segmented
                      label={t("dm.sortBy")}
                      value={sort}
                      onChange={setSort}
                      options={[
                        ["grade", t("dm.sort.grade")],
                        ["speed", t("dm.sort.speed")],
                        ["size", t("dm.sort.size")],
                      ]}
                    />
                  </div>
                  <Card className="kin-dm-list">
                    {shown.map((model) => (
                      <ModelRow
                        key={model.id}
                        model={model}
                        now={now}
                        language={language}
                        tier={tier}
                        onDelete={setDeleting}
                      />
                    ))}
                  </Card>
                  {!searching && others.length > FIRST_ROWS && (
                    <button type="button" className="kin-dm-all" onClick={() => setAll((open) => !open)}>
                      {all ? t("dm.seeFewer") : t("dm.seeAll", { count: models.length })}
                    </button>
                  )}
                </section>
              )
            )}
          </Loading>
        )}
      </div>
      <ModalFooter
        note={
          <span className="kin-dm-foot-note">
            <ShieldCheckIcon size={15} aria-hidden="true" className="text-success-text" />
            {t("dm.private")}
          </span>
        }
      >
        {free !== null && (
          <span className="kin-dm-free">
            <HardDriveIcon size={14} aria-hidden="true" />
            {t("dm.free", { size: formatBytes(free, getLocale()) })}
          </span>
        )}
        <Pill variant="soft" onClick={onClose}>
          {t("dm.done")}
        </Pill>
      </ModalFooter>
      {deleting && <DeleteModel model={deleting} onClose={() => setDeleting(null)} />}
    </Modal>
  );
}
