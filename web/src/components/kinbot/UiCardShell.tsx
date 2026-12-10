// (#204) The card's own parts, drawn around what the bot composed (boards "26 · Generative UI"): a header (a tile in the
// bot's colour, the title, a line under it, a figure at the right), the body, and a footer with the bot's hint on the left
// and its buttons on the right, at most one of them the main one. It reads like every request card of Kinbot's, and carries
// none of what makes those requests Kinbot's: no seal, no amber, no lock.
import { clsx } from "clsx";
import { CircleAlertIcon, InfoIcon, RotateCcwIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { footerKeys } from "../../../../shared/ui-spec.mts";
import { richButton } from "./richButton";
import { IconTile, RichBody, RichFooter, RichHeader } from "./RichCard";
import { useUiCard } from "./uiContext";
import { uiIcon } from "./uiIcons";

function UiButton({ id }: { id: string }) {
  const card = useUiCard();
  const node = card.spec.elements[id];
  if (!node) return null;
  const variant = card.variants[id] ?? "quiet";
  const emphasised = variant === "primary" || variant === "danger";
  const busy = card.sending === id;
  // A long label for the main button, next to another button, gets a row of its own on a phone.
  const wide =
    emphasised &&
    footerKeys(card.spec).length > 1 &&
    String(node.props.label ?? "").length + (node.props.icon ? 3 : 0) > 14;
  return (
    <button
      type="button"
      className={richButton(
        emphasised ? "primary" : variant === "soft" ? "soft" : "outline",
        clsx("uic-button", variant === "danger" && "uic-danger"),
      )}
      data-primary={emphasised ? "" : undefined}
      data-wide={wide ? "" : undefined}
      data-variant={variant}
      aria-busy={busy || undefined}
      aria-describedby={card.sends[id] && card.sends[id] !== node.props.label ? sendsId(id) : undefined}
      disabled={card.locked}
      onClick={() => card.press(id)}
    >
      <span className={clsx("uic-button-label", busy && "uic-button-hidden")}>
        {uiIcon(node.props.icon, 15)}
        {String(node.props.label ?? "")}
      </span>
      {busy && <span role="presentation" className="uic-button-busy" />}
    </button>
  );
}

const sendsId = (key: string) => `uic-sends-${key}`;

/** The message each button sends, when it isn't the button's own label: what the person sees is what goes out. */
function UiSends({ keys }: { keys: string[] }) {
  const card = useUiCard();
  const label = (key: string) => String(card.spec.elements[key]?.props.label ?? "");
  const differing = keys.filter((key) => card.sends[key] && card.sends[key] !== label(key));
  if (!differing.length) return null;
  return (
    <div className="uic-sends">
      {differing.map((key) => (
        <p key={key} id={sendsId(key)}>
          {keys.length > 1 && <b>{label(key)} · </b>}
          {t("ui.sends", { text: card.sends[key]! })}
        </p>
      ))}
    </div>
  );
}

/** How far a process is, in the header: a segment for each step, the one running filled as far as it got. */
function UiSegments() {
  const { spec } = useUiCard();
  const steps = Object.values(spec.elements).filter((node) => node.type === "Steps");
  const items = steps.length === 1 ? (steps[0]!.props.items as { state?: string; progress?: number }[]) : [];
  if (items.length < 2 || items.length > 8) return null;
  return (
    <span className="uic-segments" aria-hidden="true">
      {items.map((item, index) => (
        <i key={index}>
          <span
            style={{ width: `${item.state === "done" ? 100 : item.state === "now" ? (item.progress ?? 50) : 0}%` }}
          />
        </i>
      ))}
    </span>
  );
}

export function UiCardShell({ props, children }: { props: Record<string, any>; children?: React.ReactNode }) {
  const card = useUiCard();
  if (card.frozen) return <RichBody className="uic-body">{children}</RichBody>;
  const keys = footerKeys(card.spec);
  const first = keys.find((key) => card.variants[key] === "primary" || card.variants[key] === "danger");
  // The footer draws its row backwards (the main answer is first for the keyboard, last for the eye): the others go in reverse.
  const ordered = [...(first ? [first] : []), ...keys.filter((key) => key !== first).toReversed()];
  const hint = typeof props.hint === "string" ? props.hint : undefined;
  return (
    <>
      <RichHeader
        tile={<IconTile>{uiIcon(props.icon ?? "sparkles", 20)}</IconTile>}
        title={String(props.title ?? "")}
        subtitle={typeof props.subtitle === "string" ? props.subtitle : undefined}
        aside={typeof props.value === "string" ? <span className="uic-value">{props.value}</span> : <UiSegments />}
      />
      <RichBody className="uic-body">{children}</RichBody>
      {Object.values(card.spec.elements).some((node) => node.type === "TextField") && (
        <p className="uic-no-secrets">
          <InfoIcon size={13} aria-hidden="true" />
          {t("ui.noSecrets")}
        </p>
      )}
      {card.footer !== "moved" && card.footer !== "archived" && <UiSends keys={keys} />}
      {card.footer === "offline" || card.footer === "access" || card.footer === "unconfirmed" ? (
        <div className="uic-foot-error" role="alert">
          <span>
            <CircleAlertIcon size={14} aria-hidden="true" />
            {t(`ui.sendError.${card.footer}`)}
          </span>
          <button type="button" className={richButton("outline")} onClick={card.retry}>
            <RotateCcwIcon size={14} aria-hidden="true" />
            {t("ui.retry")}
          </button>
        </div>
      ) : card.footer === "moved" || card.footer === "archived" ? (
        <div className="uic-foot-note">
          <InfoIcon size={14} aria-hidden="true" />
          {card.footer === "moved" ? t("ui.moved") : t("ui.readOnly")}
        </div>
      ) : (
        (keys.length > 0 || hint) && (
          <RichFooter
            hint={
              card.footer === "sending" ? (
                <span role="status">{t("ui.sending")}</span>
              ) : card.attempted ? (
                <span role="status" className="uic-fix">
                  {t("ui.fixFirst")}
                </span>
              ) : (
                hint
              )
            }
          >
            {ordered.map((key) => (
              <UiButton key={key} id={key} />
            ))}
          </RichFooter>
        )
      )}
    </>
  );
}
