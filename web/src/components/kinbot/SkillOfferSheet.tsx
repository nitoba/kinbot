// (section 51) "See first": the whole skill a bot offers to learn, before it exists. When it would be used and each step in plain
// words, all of it to edit, what it can and can't do (it is only text: the gateway refuses anything else), and which bots learn it.
// What is on the screen is what is saved: the page sends the very file it drew, and the gateway saves nothing else. For a skill the
// bot already has, it shows what would change in it. A window on a computer, a whole page on a phone.
import { clsx } from "clsx";
import { useEffect, useState, type ReactNode } from "react";
import {
  cleanSkillText,
  OFFER_LIMITS,
  skillFile,
  skillNameOf,
  skillTextProblem,
  type OfferPreview,
  type SkillOffer,
  type SkillText,
} from "../../../../shared/skill-offers.mts";
import {
  CheckIcon,
  FileTextIcon,
  GlobeIcon,
  PencilIcon,
  PlusIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UsersIcon,
  XIcon,
} from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { declineOffer, offerError, outsideList, previewOffer, teachOffer } from "../../lib/kinbot/skillOffers";
import { useNarrow } from "../../lib/kinbot/useNarrow";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { IconButton, Modal, Pill } from "../ui";
import { Note } from "./finish";
import { IconTile } from "./RichCard";
import { Skeleton } from "./Shimmer";

/** A field that grows with its words. */
function Words({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: string;
  max: number;
  onChange: (value: string) => void;
}) {
  return (
    <textarea
      aria-label={label}
      value={value}
      maxLength={max}
      rows={1}
      className="kin-learn-words"
      onChange={(event) => onChange(event.target.value.replace(/\n/g, " "))}
    />
  );
}

/** The lines that go and the lines that come, for a skill of the bot's own it would improve. */
function changesOf(before: string, after: string) {
  const [old, next] = [before, after].map((text) => text.split("\n").filter((line) => line.trim()));
  return [
    ...old!.filter((line) => !next!.includes(line)).map((text) => ({ op: "remove", text })),
    ...next!.filter((line) => !old!.includes(line)).map((text) => ({ op: "add", text })),
  ];
}

export function SkillOfferSheet({
  offer: asked,
  mode,
  onClose,
}: {
  offer: SkillOffer;
  /** `improve`: the change to the skill it already has. */
  mode: "new" | "improve";
  onClose: () => void;
}) {
  const bots = useApp((state) => state.bots);
  const narrow = useNarrow();
  const [preview, setPreview] = useState<OfferPreview | null>(null);
  const [text, setText] = useState<SkillText>(asked.text);
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState<string[]>([asked.bot.slug]);
  const [busy, setBusy] = useState<"teach" | "no" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    previewOffer(asked.id).then(
      (found) => {
        if (!live) return;
        setPreview(found);
        setText(found.offer.text);
      },
      (cause: unknown) => live && setError(offerError(cause)),
    );
    return () => {
      live = false;
    };
  }, [asked.id]);

  const offer = preview?.offer ?? asked;
  const improving = mode === "improve" && preview?.current != null;
  const said = cleanSkillText(text);
  // The folder follows a new title; the bot's own free name is kept for the title it came with.
  const name = improving
    ? preview.current!.name
    : said.title === offer.text.title
      ? (preview?.name ?? "")
      : skillNameOf(said.title);
  const problem = skillTextProblem(said);
  const file = skillFile(name, said);
  const color = bots[offer.bot.slug]?.color;
  const bot = offer.bot.name;
  const others = (preview?.bots ?? []).filter((one) => !improving || one.slug === offer.bot.slug);
  const count = offer.sources.length;

  // A skill is in every conversation of the bot: said for each one that is chosen, as the choice changes.
  const heard = (preview?.bots ?? []).filter((one) => one.heard && chosen.includes(one.slug));

  const run = (which: "teach" | "no", work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(which);
    setError(null);
    work().then(onClose, (cause: unknown) => {
      setError(offerError(cause));
      setBusy(null);
      // Somebody may hear it since this was opened: who, is read again and said, with the words as they were left.
      if ((cause as { code?: unknown } | null)?.code === "heard")
        void previewOffer(asked.id).then(setPreview, () => {});
    });
  };
  const teach = () =>
    run("teach", () =>
      teachOffer(offer, {
        name,
        text: said,
        bots: chosen,
        heard: heard.map((one) => one.slug),
        mode: improving ? "improve" : "new",
      }),
    );
  const setStep = (at: number, value: string) =>
    setText((now) => ({ ...now, steps: now.steps.map((step, index) => (index === at ? value : step)) }));

  const edit = (
    <Pill variant={narrow ? "soft" : "ghost"} disabled={!preview || busy !== null} onClick={() => setEditing(!editing)}>
      {editing ? <CheckIcon size={15} aria-hidden="true" /> : <PencilIcon size={15} aria-hidden="true" />}
      {t(editing ? "offer.sheet.editDone" : "offer.sheet.edit")}
    </Pill>
  );
  const face = bots[offer.bot.slug];
  return (
    <Modal
      onClose={onClose}
      bare
      label={t("offer.label", { bot, title: offer.text.title })}
      className="kin-learn-sheet w-full sm:w-[720px]"
    >
      <div className="kin-learn-page" style={color ? botTokens(color) : undefined} data-kin-trusted="">
        <header className="kin-learn-head">
          {narrow && face ? (
            <Avatar
              shape={face.shape}
              color={face.color}
              material={face.material}
              picture={face.avatarImage}
              size={40}
            />
          ) : (
            <IconTile size={48} className="kin-learn-tile">
              <SparklesIcon size={24} />
            </IconTile>
          )}
          <div>
            <h2>{said.title || t("offer.sheet.name")}</h2>
            <p>{t(narrow ? "offer.sheet.byShort" : "offer.sheet.by", { bot, count })}</p>
          </div>
          <IconButton onClick={onClose} aria-label={t("offer.sheet.close")} className="kin-learn-x">
            <XIcon size={18} />
          </IconButton>
        </header>

        <div className="kin-learn-scroll scroll-thin">
          {offer.outside.length > 0 && (
            <Note tone="warn" icon={<GlobeIcon size={16} />}>
              {outsideList(offer)}
            </Note>
          )}
          {editing && (
            <Part title={t("offer.sheet.name")}>
              <div className="kin-learn-box">
                <Words
                  label={t("offer.sheet.name")}
                  value={text.title}
                  max={OFFER_LIMITS.title}
                  onChange={(title) => setText((now) => ({ ...now, title }))}
                />
              </div>
            </Part>
          )}
          <Part title={t("offer.sheet.when")}>
            <div className="kin-learn-box kin-learn-when">
              {editing ? (
                <Words
                  label={t("offer.sheet.when")}
                  value={text.when}
                  max={OFFER_LIMITS.when}
                  onChange={(when) => setText((now) => ({ ...now, when }))}
                />
              ) : (
                <>
                  <p>{said.when}</p>
                  <IconButton onClick={() => setEditing(true)} aria-label={t("offer.sheet.edit")}>
                    <PencilIcon size={15} />
                  </IconButton>
                </>
              )}
            </div>
          </Part>
          <Part title={t("offer.sheet.steps")}>
            <ol className="kin-learn-box kin-learn-steps" data-editing={editing ? "" : undefined}>
              {(editing ? text.steps : said.steps).map((step, index) => (
                <li key={index}>
                  <span aria-hidden="true">{index + 1}</span>
                  {editing ? (
                    <>
                      <Words
                        label={t("offer.sheet.step", { n: index + 1 })}
                        value={step}
                        max={OFFER_LIMITS.step}
                        onChange={(value) => setStep(index, value)}
                      />
                      <IconButton
                        onClick={() => setText((now) => ({ ...now, steps: now.steps.filter((_, at) => at !== index) }))}
                        aria-label={t("offer.sheet.removeStep", { n: index + 1 })}
                      >
                        <XIcon size={15} />
                      </IconButton>
                    </>
                  ) : (
                    <p>{step}</p>
                  )}
                </li>
              ))}
              {editing && text.steps.length < OFFER_LIMITS.steps && (
                <li className="kin-learn-add">
                  <Pill variant="ghost" onClick={() => setText((now) => ({ ...now, steps: [...now.steps, ""] }))}>
                    <PlusIcon size={14} aria-hidden="true" />
                    {t("offer.sheet.addStep")}
                  </Pill>
                </li>
              )}
            </ol>
          </Part>
          {improving && (
            <Part title={t("offer.sheet.changes", { name: offer.similar?.title ?? name })}>
              <Changes before={preview.current!.text} after={file} />
            </Part>
          )}
          <Part title={t("offer.sheet.can")}>
            <ul className="kin-learn-can">
              {narrow ? (
                <Can
                  icon={<ShieldCheckIcon size={20} />}
                  title={t("offer.sheet.nothing")}
                  text={t("offer.sheet.noProgramsText")}
                />
              ) : (
                <>
                  <Can
                    icon={<FileTextIcon size={20} />}
                    title={t("offer.sheet.noPrograms")}
                    text={t("offer.sheet.noProgramsText")}
                  />
                  <Can
                    icon={<ShieldCheckIcon size={20} />}
                    title={t("offer.sheet.noPermissions")}
                    text={t("offer.sheet.noPermissionsText", { bot })}
                  />
                </>
              )}
            </ul>
            {preview && (
              <details className="kin-disclosure kin-learn-file">
                <summary>{t("offer.sheet.file")}</summary>
                <pre>{file}</pre>
              </details>
            )}
          </Part>
          {!improving && (
            <Part title={t("offer.sheet.who")}>
              {preview ? (
                <div className="kin-learn-bots" role="group" aria-label={t("offer.sheet.who")}>
                  {others.map((one) => {
                    const known = bots[one.slug];
                    const on = chosen.includes(one.slug);
                    return (
                      <button
                        key={one.slug}
                        type="button"
                        aria-pressed={on}
                        disabled={one.remote || busy !== null}
                        style={known ? botTokens(known.color) : undefined}
                        className="kin-learn-bot"
                        onClick={() =>
                          setChosen((now) => (on ? now.filter((slug) => slug !== one.slug) : [...now, one.slug]))
                        }
                      >
                        {known && (
                          <Avatar
                            shape={known.shape}
                            color={known.color}
                            material={known.material}
                            picture={known.avatarImage}
                            size={28}
                          />
                        )}
                        <span>{one.name}</span>
                        {one.remote && <small>{t("offer.sheet.elsewhere")}</small>}
                        {on && <CheckIcon size={15} aria-hidden="true" className="kin-learn-tick" />}
                      </button>
                    );
                  })}
                </div>
              ) : (
                !error && <Skeleton width={260} height={44} radius={22} />
              )}
            </Part>
          )}
          {(error || (editing && problem)) && (
            <Note tone={error ? "danger" : "warn"}>{error ?? offerError({ code: problem })}</Note>
          )}
        </div>

        {/* Over the buttons and not in what scrolls: it is on the screen whenever the yes is. */}
        {heard.length > 0 && (
          <div className="kin-learn-heard">
            <Note tone="warn" icon={<UsersIcon size={16} />} data-heard="">
              {t("offer.heard", { bots: fmt.list(heard.map((one) => one.name)) })}
            </Note>
          </div>
        )}
        <footer className="kin-learn-foot">
          {edit}
          <Pill
            variant="soft"
            loading={busy === "no"}
            disabled={busy !== null}
            onClick={() => run("no", () => declineOffer(offer))}
          >
            {t("offer.notNow")}
          </Pill>
          <Pill
            className="kin-learn-teach"
            loading={busy === "teach"}
            disabled={!preview || problem !== null || chosen.length === 0 || busy !== null}
            onClick={teach}
          >
            <SparklesIcon size={15} aria-hidden="true" />
            {improving
              ? t("offer.sheet.improve")
              : t("offer.sheet.teach", {
                  count: Math.max(1, chosen.length),
                  bot: preview?.bots.find((one) => one.slug === chosen[0])?.name ?? bot,
                })}
          </Pill>
        </footer>
      </div>
    </Modal>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="kin-learn-part">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function Can({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <li>
      <span aria-hidden="true">{icon}</span>
      <span>
        <strong>{title}</strong>
        <small>{text}</small>
      </span>
    </li>
  );
}

function Changes({ before, after }: { before: string; after: string }) {
  const lines = changesOf(before, after);
  if (!lines.length) return <p className="kin-skill-quiet">{t("offer.sheet.noChanges")}</p>;
  return (
    <ol className="kin-learn-box kin-learn-diff">
      {lines.map((line, index) => (
        <li key={index} className={clsx(line.op === "add" ? "is-add" : "is-remove")}>
          <span aria-hidden="true">{line.op === "add" ? "+" : "−"}</span>
          {line.op === "add" ? <ins>{line.text}</ins> : <del>{line.text}</del>}
        </li>
      ))}
    </ol>
  );
}
