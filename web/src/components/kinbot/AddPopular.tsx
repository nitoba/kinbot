// Popular, in the add dialog (issue #82, part 2; `add-popular` in docs/design/connectors): a short gallery of servers people
// reach for, each asking only for what it needs: nothing, a folder, a key, or a sign-in the tool asks for itself. The presets are
// `shared/mcp-presets.mts`; the check, the save and the bots are the same as every other way of adding (`useAdder`).
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import { t } from "../../lib/i18n";
import { SearchIcon } from "../../icons";
import { useState, type CSSProperties } from "react";
import { PRESETS, presetInput, searchPresets, type Preset } from "../../../../shared/mcp-presets.mts";
import { freeName } from "../../../../shared/mcp-import.mts";
import type { BotsChoice } from "../../lib/kinbot/connectorsAdd";
import { AddFoot, RunView, type PanelProps } from "./AddParts";
import { OAuthConnect } from "./OAuthConnect";
import { useAdder } from "./useAdder";
import { Notice } from "./ConnectorParts";
import { PresetIcon } from "./PresetIcon";
import { PRESET_LOOK } from "../../lib/kinbot/connectApps";
import { Slot } from "./finish";
import { foldIncludes } from "../../../../shared/fold.mts";

/** What a preset is for, in the person's language. */
const blurb = (preset: Preset): string => t(`tools.preset.${preset.id}` as MessageKey);

/** Under a preset's title: what the person has to give it. */
function needLine(need: Preset["needs"]): string {
  if (need.kind === "sign-in") return t("tools.need.signIn", { name: need.with });
  return t(`tools.need.${need.kind}`);
}

export function PopularPanel({ taken, targets, environmentId, onClose, onAdded }: PanelProps) {
  const [query, setQuery] = useState("");
  const [id, setId] = useState<string | null>(null);
  const [folder, setFolder] = useState("");
  const [key, setKey] = useState("");
  const [choice, setChoice] = useState<BotsChoice>({ mode: "all" });
  const [problem, setProblem] = useState("");
  // The server a Connect already added (and signed in): the main button then only closes.
  const [connected, setConnected] = useState<string | null>(null);
  const adder = useAdder({ environmentId, targets, onAdded });
  const found = new Set(searchPresets(query).map((entry) => entry.id));
  const typed = query.trim();
  const shown = PRESETS.filter((entry) => found.has(entry.id) || foldIncludes(blurb(entry), typed));
  const preset: Preset | undefined = PRESETS.find((entry) => entry.id === id);
  const isThere = (entry: Preset) => taken.has(entry.name);

  const add = () => {
    if (!preset) return;
    const built = presetInput(preset, { folder, key });
    if (!built.ok) {
      setProblem(preset.needs.kind === "key" ? t("tools.popular.keyMissing") : t("tools.popular.folderMissing"));
      return;
    }
    setProblem("");
    void adder.run([{ name: freeName(preset.name, taken), input: built.input }], choice);
  };

  if (adder.state.kind !== "idle")
    return (
      <RunView state={adder.state} choice={choice} onBack={adder.cancel} onDone={onClose} onForce={adder.forceAll} />
    );

  const need = preset?.needs;
  return (
    <div data-panel="popular" className="flex min-h-0 flex-col gap-3">
      <label className="kf-search">
        <SearchIcon size={15} aria-hidden="true" />
        <input
          type="search"
          aria-label={t("tools.popular.search")}
          placeholder={t("tools.popular.search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-text-placeholder [&::-webkit-search-cancel-button]:hidden"
        />
      </label>
      {shown.length === 0 ? (
        <p role="status" className="py-6 text-center text-[13px] text-text-subtle">
          {t("tools.popular.none", { query: query.trim() })}
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          {shown.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                data-preset={entry.id}
                aria-pressed={id === entry.id}
                disabled={isThere(entry)}
                onClick={() => {
                  setId(entry.id);
                  setProblem("");
                }}
                className="kin-cx-preset"
                data-glow={PRESET_LOOK[entry.id]?.tint ? "" : undefined}
                style={
                  PRESET_LOOK[entry.id]?.tint ? ({ "--tint": PRESET_LOOK[entry.id]?.tint } as CSSProperties) : undefined
                }
              >
                <span className="flex items-center gap-2.5">
                  <PresetIcon id={entry.id} name={entry.title} />
                  <span className="truncate text-[14px] font-semibold">{entry.title}</span>
                </span>
                <span className="text-[12px] leading-[17px] text-text-subtle">{blurb(entry)}</span>
                {/* Only what asks for something is said: a tool that needs nothing has nothing under it. */}
                {(isThere(entry) || entry.needs.kind !== "nothing") && (
                  <span className="kin-cx-preset-need" data-need={isThere(entry) ? "there" : entry.needs.kind}>
                    {isThere(entry) ? t("tools.alreadyAdded") : needLine(entry.needs)}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Slot open={Boolean(preset && need)}>
        {preset && need && (
          <div data-preset-form className="kf-inset flex flex-col gap-2.5 p-3.5">
            {need.kind === "folder" && (
              <label className="flex flex-col gap-1.5 text-[13px]">
                {t("tools.popular.folder")}
                <input
                  value={folder}
                  onChange={(event) => setFolder(event.target.value)}
                  placeholder={need.placeholder}
                  aria-label={t("tools.popular.folder")}
                  autoCapitalize="off"
                  spellCheck={false}
                  className="settings-input h-9 w-full font-mono text-[12.5px]"
                />
                <span className="text-[12px] text-text-subtle">{t("tools.popular.folderNote")}</span>
              </label>
            )}
            {need.kind === "key" && (
              <label className="flex flex-col gap-1.5 text-[13px]">
                {t("tools.popular.key", { name: preset.title })}
                <input
                  type="password"
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                  aria-label={t("tools.popular.key", { name: preset.title })}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className="settings-input h-9 w-full font-mono text-[12.5px]"
                />
                <span className="text-[12px] text-text-subtle">
                  {t(`tools.preset.${preset.id}.help` as MessageKey)}
                </span>
              </label>
            )}
            {need.kind === "sign-in" && (
              <p className="text-[12.5px] text-text-subtle">{t("tools.popular.signIn", { name: need.with })}</p>
            )}
            {need.kind === "nothing" && (
              <p role="status" className="text-[12.5px] text-text-subtle">
                {preset.requires ? t("tools.popular.requires", { name: preset.requires }) : t("tools.popular.nothing")}
              </p>
            )}
            {preset.server.transport === "http" && (
              <OAuthConnect
                key={preset.id}
                address={preset.server.url}
                name={freeName(preset.name, taken)}
                build={(client) => ({
                  enabled: true,
                  url: (preset.server as { url: string }).url,
                  headers: {},
                  ...(client
                    ? {
                        oauth: {
                          clientId: client.clientId,
                          ...(client.clientSecret ? { clientSecret: { secret: client.clientSecret } } : {}),
                        },
                      }
                    : {}),
                })}
                choice={choice}
                targets={targets}
                environmentId={environmentId}
                onAdded={onAdded}
                onDone={setConnected}
              />
            )}
            {problem && (
              <Notice tone="bad" title={t("tools.popular.missing")}>
                {problem}
              </Notice>
            )}
          </div>
        )}
      </Slot>
      <AddFoot
        targets={targets}
        choice={choice}
        onChoice={setChoice}
        onClose={onClose}
        primary={
          connected
            ? { label: t("tools.done"), onClick: onClose }
            : {
                label: preset ? t("skills.card.addNamed", { name: preset.title }) : t("connectors.tools.add"),
                onClick: add,
                disabled: !preset,
              }
        }
      />
    </div>
  );
}
