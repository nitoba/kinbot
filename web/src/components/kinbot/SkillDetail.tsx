// (#120) One skill before anything is added (board "Skills store · Detail"): where it is from and at which commit, what
// it does, what it can run, what the audits said, and which of your bots have it. Everything on it comes from a copy of the skill at
// one commit; nothing ran to show it. The card's mark flies to this header when a card opens (skills.css).
import {
  ArrowLeftIcon,
  BadgeCheckIcon,
  GlobeIcon,
  PlusIcon,
  ShieldAlertIcon,
  TerminalIcon,
  WebhookIcon,
} from "../../icons";
import { useEffect, useState } from "react";
import {
  agoText,
  getDetail,
  getWhere,
  VERDICT_WORDS,
  type Detail,
  type Hit,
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
  version,
  canAdd,
  onBack,
  onAdd,
}: {
  hit: Pick<Hit, "repo" | "skill" | "official" | "installs" | "description">;
  botName: string;
  /** Bumped by the shell after an add, so "Also on" reads the bots' locks again. */
  version: number;
  canAdd: boolean;
  onBack: () => void;
  onAdd: (detail: Detail) => void;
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
            message: problem.message ?? "Couldn't open this skill.",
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
  return (
    <div className="kin-skill-detail">
      <button type="button" className="kin-skill-back" onClick={onBack}>
        <ArrowLeftIcon size={14} aria-hidden="true" />
        Store
      </button>
      <header className="kin-skill-detail-head">
        <SkillIcon name={hit.skill} size={26} className="kin-skill-mark is-big" />
        <div className="kin-skill-detail-title">
          <h3>
            {hit.skill}
            {hit.official && (
              <span className="kin-skill-official">
                <BadgeCheckIcon size={12} aria-hidden="true" />
                Official
              </span>
            )}
          </h3>
          <p>{description}</p>
        </div>
        <Pill
          className="kin-skill-detail-add"
          disabled={!detail || !canAdd || (error?.permanent ?? false)}
          onClick={() => detail && onAdd(detail)}
        >
          <PlusIcon size={14} aria-hidden="true" />
          Add to {botName}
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
              Try again
            </button>
          )}
        </Note>
      )}

      <div className="kin-skill-detail-body">
        <section className="kin-skill-detail-main">
          <h4 className="kin-skill-eyebrow">What it does</h4>
          {detail ? (
            <>
              <p className="kin-skill-detail-text">{description}</p>
              <details className="kin-disclosure kin-skill-readme">
                <summary>Read the whole SKILL.md</summary>
                <pre>{detail.readme}</pre>
              </details>
            </>
          ) : (
            !error && <Lines />
          )}
          <h4 className="kin-skill-eyebrow">What it can run</h4>
          {runs ? (
            <>
              <ul className="kin-skill-runs-list">
                <li className={runs.scripts.count ? "is-warn" : ""}>
                  <TerminalIcon size={15} aria-hidden="true" />
                  <span>
                    <strong>
                      {runs.scripts.count
                        ? `${runs.scripts.count} script${runs.scripts.count === 1 ? "" : "s"}`
                        : "No scripts"}
                    </strong>
                    <small>
                      {runs.scripts.count
                        ? `${runs.scripts.language ? `${runs.scripts.language}: ` : ""}${runs.scripts.examples.join(", ")}${runs.scripts.count > runs.scripts.examples.length ? ` and ${runs.scripts.count - runs.scripts.examples.length} more` : ""}`
                        : "It is only instructions."}
                    </small>
                  </span>
                </li>
                <li className={runs.hooks ? "is-warn" : ""}>
                  <WebhookIcon size={15} aria-hidden="true" />
                  <span>
                    <strong>{runs.hooks ? "Has hooks" : "No hooks"}</strong>
                    <small>
                      {runs.hooks
                        ? "It can run things when the bot uses certain tools."
                        : "It can't run anything on its own."}
                    </small>
                  </span>
                </li>
                <li className={runs.allowedTools ? "is-warn" : ""}>
                  <ShieldAlertIcon size={15} aria-hidden="true" />
                  <span>
                    <strong>{runs.allowedTools ? "Pre-approves tools" : "Pre-approves nothing"}</strong>
                    <small>
                      {runs.allowedTools
                        ? `${runs.allowedTools}: it can use them without the bot asking first.`
                        : "Every tool it uses is asked about as usual."}
                    </small>
                  </span>
                </li>
                <li className={runs.network ? "is-warn" : ""}>
                  <GlobeIcon size={15} aria-hidden="true" />
                  <span>
                    <strong>
                      {runs.network ? "Its scripts reach for the network" : "No network access in its scripts"}
                    </strong>
                    <small>
                      {runs.network ? "Found by looking through them." : "Kinbot looked through them and found none."}
                    </small>
                  </span>
                </li>
              </ul>
              <Note tone="warn" icon={<ShieldAlertIcon size={14} />}>
                Scripts run only when {botName} uses the skill, inside {botName}'s sandbox and with its permissions.
              </Note>
            </>
          ) : (
            !error && <Lines />
          )}
          {detail && (
            <details className="kin-disclosure kin-skill-files">
              <summary>
                Files · {detail.files.length}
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
        </section>

        <aside className="kin-skill-detail-side">
          <dl className="kin-skill-facts">
            <div>
              <dt>Source</dt>
              <dd>
                <a className="kin-skill-mono" href={`https://github.com/${hit.repo}`} target="_blank" rel="noreferrer">
                  {hit.repo}
                </a>
              </dd>
            </div>
            <div>
              <dt>Commit</dt>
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
              <dt>License</dt>
              <dd>{detail ? (detail.license ?? "Not stated") : <Skeleton width={70} height={12} />}</dd>
            </div>
            <div>
              <dt>Installs</dt>
              <dd>{installs ? installs.toLocaleString() : "Not known"}</dd>
            </div>
            <div>
              <dt>Last audit</dt>
              <dd className={detail?.audit ? `kin-skill-verdict is-${detail.audit.verdict}` : undefined}>
                {detail ? (
                  detail.audit ? (
                    `${VERDICT_WORDS[detail.audit.verdict]}${agoText(detail.audit.analyzedAt) ? ` · ${agoText(detail.audit.analyzedAt)}` : ""}`
                  ) : (
                    "Not checked"
                  )
                ) : (
                  <Skeleton width={110} height={12} />
                )}
              </dd>
            </div>
          </dl>
          {loaded && loaded.where.length > 0 && (
            <>
              <h4 className="kin-skill-eyebrow">Also on</h4>
              <ul className="kin-skill-also">
                {loaded.where.map((entry) => {
                  const other = bots[entry.slug];
                  if (!other) return null;
                  return (
                    <li key={entry.slug}>
                      <Avatar
                        shape={other.shape}
                        color={other.color}
                        material={other.material}
                        picture={other.avatarImage}
                        size={20}
                      />
                      <span>{other.name}</span>
                      <small className={entry.has ? (entry.upToDate ? "is-ok" : "is-warn") : undefined}>
                        {entry.remote
                          ? "On another machine"
                          : entry.has
                            ? entry.upToDate
                              ? "Has it · up to date"
                              : "Has an older commit"
                            : "Not added"}
                      </small>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

const Lines = () => (
  <div className="shimmer-container kin-skill-lines" aria-hidden="true">
    <Skeleton width="100%" height={12} />
    <Skeleton width="92%" height={12} />
    <Skeleton width="60%" height={12} />
  </div>
);
