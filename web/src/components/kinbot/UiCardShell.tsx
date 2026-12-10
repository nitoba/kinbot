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
  const wide = emphasised && footerKeys(card.spec).length > 1 && String(node.props.label ?? "").length > 16;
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
        aside={typeof props.value === "string" ? <span className="uic-value">{props.value}</span> : undefined}
      />
      <RichBody className="uic-body">{children}</RichBody>
      {card.footer === "error" ? (
        <div className="uic-foot-error" role="alert">
          <span>
            <CircleAlertIcon size={14} aria-hidden="true" />
            {t("ui.sendError")}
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
