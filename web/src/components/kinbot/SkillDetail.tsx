// (#120) One skill before anything is added (board "Skills store · Detail", redrawn as "33 · Skills" in #210): what it does, in the
// author's words, then in plain words what it can do on the computer, and which of your bots have it. Commit, licence, source, the
// audit and the files sit behind "Technical details". Everything on it comes from a copy of the skill at one commit; nothing ran to
// show it, and what it says it can do is only what Kinbot found by reading that copy: it never says a skill is safe. The author's text
// is untrusted: it is drawn as plain text, in the author's language. The card's mark flies to this header when a card opens (skills.css).
import {
  ChevronLeftIcon,
  BadgeCheckIcon,
  GlobeIcon,
  HandIcon,
  PlusIcon,
  SearchXIcon,
  Settings2Icon,
  ShieldAlertIcon,
  ShieldIcon,
  TerminalIcon,
  ZapIcon,
  TriangleAlertIcon,
} from "../../icons";
import { useEffect, useState, type ReactNode } from "react";
import { fmt, t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import {
  agoText,
  compactInstalls,
  getDetail,
  getWhere,
  iconKey,
  unreadOf,
  verdictWords,
  type Detail,
  type Hit,
  type Runs,
  type WhereBot,
} from "../../lib/kinbot/skillsStore";
import { useApp } from "../../store";
import { Pill } from "../ui";
import { Avatar } from "../Avatar";
import { Skeleton } from "./Shimmer";
import { Note } from "./SkillsParts";
import { SkillIcon } from "./SkillIcon";

const keyOf = (repo: string, skill: string, attempt: number) => `${repo}@${skill}#${attempt}`;
type Loaded = { key: string; detail: Detail; where: WhereBot[] };

export function SkillDetail({
  hit,
  botName,
  botColor,
  version,
  canAdd,
  onBack,
  onAdd,
}: {
  hit: Pick<Hit, "repo" | "skill" | "official" | "installs" | "description">;
  botName: string;
  /** The bot's colour: the page's main button wears it. */
  botColor: string;
  /** Bumped by the shell after an add, so "Also on" reads the bots' locks again. */
  version: number;
  canAdd: boolean;
  onBack: () => void;
  /** `forSlug` is another bot's, from "Who has it": the sheet starts with that one ticked. */
  onAdd: (detail: Detail, forSlug?: string) => void;
}) {
  const bots = useApp((s) => s.bots);
  const [answer, setAnswer] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string; permanent: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // What is shown is only ever for the skill on screen: an answer or a failure for another one is ignored.
  const loaded = answer?.key === keyOf(hit.repo, hit.skill, attempt) ? answer : null;
  const error = failure?.key === keyOf(hit.repo, hit.skill, attempt) ? failure : null;
  useEffect(() => {
    let live = true;
    getDetail(hit.repo, hit.skill)
      .then(async (detail) => {
        const where = await getWhere(hit.repo, hit.skill, detail.sha).catch(() => []);
        if (live) setAnswer({ key: keyOf(hit.repo, hit.skill, attempt), detail, where });
      })
      .catch((problem: { message?: string; code?: string }) => {
        if (live)
          setFailure({
            key: keyOf(hit.repo, hit.skill, attempt),
            message: problem.message ?? t("skills.detail.openFailed"),
            permanent: problem.code === "cant-add",
          });
      });
    return () => {
      live = false;
    };
  }, [hit.repo, hit.skill, attempt]);
  const sha = loaded?.detail.sha;
  useEffect(() => {
    if (version === 0 || !sha) return;
    let live = true;
    getWhere(hit.repo, hit.skill, sha).then(
      (where) =>
        live &&
        setAnswer((current) =>
          current?.key === keyOf(hit.repo, hit.skill, attempt) ? { ...current, where } : current,
        ),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [version, sha, hit.repo, hit.skill, attempt]);

  const detail = loaded?.detail ?? null;
  const installs = detail?.installs ?? hit.installs;
  const description = detail?.description || hit.description || "";
  const runs = detail?.runs;
  const verdict = detail?.audit?.verdict;
  const risk = verdict === "medium" || verdict === "high" ? verdict : null;
  const origin = [
    hit.official ? "" : t("skills.community"),
    installs ? t("skills.card.installs", { count: compactInstalls(installs) }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="kin-skill-detail" style={botTokens(botColor)}>
      <button type="button" className="kin-skill-back" onClick={onBack}>
        <ChevronLeftIcon size={15} aria-hidden="true" />
        {t("skills.shell.store")}
      </button>
      <header className="kin-skill-detail-head" data-subject={iconKey(hit.skill)}>
        <SkillIcon name={hit.skill} size={28} className="kin-skill-mark is-big" />
        <div className="kin-skill-detail-title">
          <h3>
            {hit.skill}
            {hit.official && (
              <span className="kin-skill-official">
                <BadgeCheckIcon size={13} aria-hidden="true" />
                {t("skills.official")}
              </span>
            )}
          </h3>
          {origin && <p>{origin}</p>}
        </div>
        <Pill
          className="kin-skill-detail-add"
          disabled={!detail || !canAdd || (error?.permanent ?? false)}
          onClick={() => detail && onAdd(detail)}
        >
          <PlusIcon size={14} aria-hidden="true" />
          <span className="block min-w-0 truncate">{t("skills.detail.addTo", { name: botName })}</span>
        </Pill>
      </header>

      {error && (
        <Note tone="danger" icon={<ShieldAlertIcon size={14} />}>
          {error.message}{" "}
          {!error.permanent && (
            <button
              type="button"
              className="kin-skill-inline"
              onClick={() => (setFailure(null), setAttempt((n) => n + 1))}
            >
              {t("skills.tryAgain")}
            </button>
          )}
        </Note>
      )}

      <div className="kin-skill-detail-body">
        <section className="kin-skill-detail-main">
          {risk && (
            <div className="kin-skill-risk" data-risk={risk} role="alert">
              <span className="kin-skill-can-icon" aria-hidden="true">
                <TriangleAlertIcon size={20} />
              </span>
              <span className="kin-skill-can-copy">
                <strong>{t("skills.detail.risk")}</strong>
                <small>{risk === "high" ? t("skills.detail.risk.high") : t("skills.detail.risk.medium")}</small>
              </span>
            </div>
          )}
          <h4 className="kin-skill-eyebrow">{t("skills.detail.does")}</h4>
          {detail ? (
            <>
              <p className="kin-skill-detail-text" dir="auto">
                {description}
              </p>
              <details className="kin-disclosure kin-skill-readme">
                <summary>{t("skills.detail.readme")}</summary>
                <pre>{detail.readme}</pre>
              </details>
            </>
          ) : (
            !error && <Lines />
          )}
          <h4 className="kin-skill-eyebrow">{t("skills.detail.can", { name: botName })}</h4>
          {runs ? (
            <>
              <ul className="kin-skill-can">
                {abilities(runs, botName).map((ability) => (
                  <li key={ability.id} data-ability={ability.id} data-tone={ability.tone}>
                    <span className="kin-skill-can-icon" aria-hidden="true">
                      {ability.icon}
                    </span>
                    <span className="kin-skill-can-copy">
                      <strong>{ability.title}</strong>
                      <small>{ability.text}</small>
                      {ability.more && <small className="kin-skill-mono">{ability.more}</small>}
                    </span>
                  </li>
                ))}
              </ul>
              {runs.scripts.count > 0 && (
                <Note tone="warn" icon={<ShieldAlertIcon size={14} />}>
                  {runs.hooks
                    ? t("skills.detail.scriptsNoteHooks", { name: botName })
                    : runs.inline?.length
                      ? t("skills.detail.scriptsNoteInline", { name: botName })
                      : runs.partial
                        ? t("skills.detail.scriptsNotePartial", { name: botName })
                        : t("skills.detail.scriptsNote", { name: botName })}
                </Note>
              )}
            </>
          ) : (
            !error && <Lines />
          )}
        </section>

        <aside className="kin-skill-detail-side">
          {loaded && loaded.where.length > 0 && (
            <>
              <h4 className="kin-skill-eyebrow">{t("skills.detail.who")}</h4>
              <ul className="kin-skill-also">
                {loaded.where.map((entry) => {
                  const other = bots[entry.slug];
                  if (!other) return null;
                  const addable = !entry.has && !entry.remote && canAdd;
                  return (
                    <li key={entry.slug} data-bot={entry.slug} style={botTokens(other.color)}>
                      <Avatar
                        shape={other.shape}
                        color={other.color}
                        material={other.material}
                        picture={other.avatarImage}
                        size={30}
                      />
                      <span className="kin-skill-also-copy">
                        <span className="kin-skill-also-name">{other.name}</span>
                        <small className={entry.has ? (entry.upToDate ? "is-ok" : "is-warn") : undefined}>
                          {entry.remote
                            ? t("skills.detail.remote")
                            : entry.has
                              ? entry.upToDate
                                ? t("skills.detail.upToDate")
                                : t("skills.detail.older")
                              : t("skills.detail.notAdded")}
                        </small>
                      </span>
                      {addable && detail && (
                        <Pill
                          variant="soft"
                          aria-label={t("skills.detail.addTo", { name: other.name })}
                          onClick={() => onAdd(detail, entry.slug)}
                        >
                          {t("skills.card.add")}
                        </Pill>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <details className="kin-disclosure kin-skill-tech">
            <summary>
              <span className="kin-skill-tech-icon" aria-hidden="true">
                <Settings2Icon size={20} />
              </span>
              <span className="kin-skill-tech-copy">
                <strong>{t("skills.detail.tech")}</strong>
                <small>{t("skills.detail.techLine")}</small>
              </span>
            </summary>
            <dl className="kin-skill-facts">
              <div>
                <dt>{t("skills.detail.source")}</dt>
                <dd>
                  <a
                    className="kin-skill-mono"
                    href={`https://github.com/${hit.repo}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {hit.repo}
                  </a>
                </dd>
              </div>
              <div>
                <dt>{t("skills.detail.commit")}</dt>
                <dd>
                  {detail ? (
                    <>
                      <code>{detail.shortSha}</code>
                      {agoText(detail.committedAt) ? ` · ${agoText(detail.committedAt)}` : ""}
                    </>
                  ) : (
                    <Skeleton width={90} height={12} />
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("skills.detail.license")}</dt>
                <dd>
                  {detail ? (detail.license ?? t("skills.detail.notStated")) : <Skeleton width={70} height={12} />}
                </dd>
              </div>
              <div>
                <dt>{t("skills.detail.installs")}</dt>
                <dd>{installs ? fmt.number(installs) : t("skills.detail.notKnown")}</dd>
              </div>
              <div>
                <dt>{t("skills.detail.audit")}</dt>
                <dd className={detail?.audit ? `kin-skill-verdict is-${detail.audit.verdict}` : undefined}>
                  {detail ? (
                    detail.audit ? (
                      `${verdictWords(detail.audit.verdict)}${agoText(detail.audit.analyzedAt) ? ` · ${agoText(detail.audit.analyzedAt)}` : ""}`
                    ) : (
                      t("skills.detail.notChecked")
                    )
                  ) : (
                    <Skeleton width={110} height={12} />
                  )}
                </dd>
              </div>
            </dl>
            {detail && (
              <details className="kin-disclosure kin-skill-files">
                <summary>
                  {t("skills.detail.files", { count: detail.files.length })}
                  {detail.filesTruncated ? "+" : ""}
                </summary>
                <ul>
                  {detail.files.map((file) => (
                    <li key={file.path}>
                      <code>{file.path}</code>
                      <small>{file.size < 1024 ? `${file.size} B` : `${Math.round(file.size / 1024)} KB`}</small>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </details>
        </aside>
      </div>
    </div>
  );
}

type Ability = { id: string; tone: "warn" | "calm"; icon: ReactNode; title: string; text: string; more?: string };

/**
 * What a skill can do on the computer, in plain words, from what Kinbot found by reading its files (never more): programs it
 * brings, hooks, tools it pre-approves, and whether its programs reach for the network. What was found is amber; what wasn't is
 * neutral, never green, because not finding something promises nothing. When Kinbot couldn't read all of it, it says so first.
 */
function abilities(runs: Runs, botName: string): Ability[] {
  const programs = runs.scripts.count;
  const unread = unreadOf(runs);
  const partial = unread !== null;
  const network = (): Pick<Ability, "tone" | "title" | "text"> => {
    if (runs.network) return { tone: "warn", title: t("skills.can.network"), text: t("skills.can.networkText") };
    if (partial) return { tone: "warn", title: t("skills.can.maybeNetwork"), text: t("skills.can.maybeNetworkText") };
    if (programs === 0)
      return { tone: "calm", title: t("skills.can.noNetworkPlain"), text: t("skills.can.noNetworkPlainText") };
    return { tone: "calm", title: t("skills.can.noNetwork"), text: t("skills.can.noNetworkText") };
  };
  const list: Ability[] = [
    {
      id: "scripts",
      tone: programs ? "warn" : "calm",
      icon: <TerminalIcon size={20} />,
      title: programs ? t("skills.can.scripts", { count: programs }) : t("skills.can.noScripts"),
      text: programs
        ? runs.hooks
          ? t("skills.can.scriptsTextHooks", { name: botName })
          : runs.inline?.length || partial
            ? t("skills.can.scriptsTextInline", { name: botName })
            : t("skills.can.scriptsText", { name: botName })
        : t("skills.can.noScriptsText"),
      more: programs
        ? `${runs.scripts.language ? `${runs.scripts.language}: ` : ""}${runs.scripts.examples.join(", ")}${runs.scripts.count > runs.scripts.examples.length ? t("skills.can.andMore", { count: runs.scripts.count - runs.scripts.examples.length }) : ""}`
        : undefined,
    },
    {
      id: "hooks",
      tone: runs.hooks ? "warn" : "calm",
      icon: <HandIcon size={20} />,
      title: runs.hooks ? t("skills.can.hooks") : t("skills.can.noHooks"),
      text: runs.hooks ? t("skills.can.hooksText") : t("skills.can.noHooksText", { name: botName }),
    },
    {
      id: "tools",
      tone: runs.allowedTools ? "warn" : "calm",
      icon: <ShieldIcon size={20} />,
      title: runs.allowedTools ? t("skills.can.tools") : t("skills.can.noTools"),
      text: runs.allowedTools ? t("skills.can.toolsText", { tools: runs.allowedTools }) : t("skills.can.noToolsText"),
    },
    { id: "network", icon: <GlobeIcon size={20} />, ...network() },
  ];
  if (runs.inline?.length)
    list.unshift({
      id: "inline",
      tone: "warn",
      icon: <ZapIcon size={20} />,
      title: t("skills.can.inline"),
      text: t("skills.can.inlineText"),
      more: `${runs.inline.slice(0, 3).join(", ")}${runs.inline.length > 3 ? t("skills.can.andMore", { count: runs.inline.length - 3 }) : ""}`,
    });
  if (partial)
    list.unshift({
      id: "partial",
      tone: "warn",
      icon: <SearchXIcon size={20} />,
      title: t("skills.can.partial"),
      text: t("skills.can.partialText"),
      more: unread,
    });
  return list;
}

const Lines = () => (
  <div className="shimmer-container kin-skill-lines" aria-hidden="true">
    <Skeleton width="100%" height={12} />
    <Skeleton width="92%" height={12} />
    <Skeleton width="60%" height={12} />
  </div>
);
