// The person's badge as a strip: the disc with their initial, the name as it is typed and what they will be. The guide's first
// step has it on a phone (a desktop hangs the whole badge from its lanyard), and the dialog that makes the access has it too.
import { CrownIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import type { BadgeColor } from "../../../lib/kinbot/account/accountModel";
import { ColorDots } from "./AccountFields";

/** The first letter of the name, or null: what goes on the badge's disc. */
export const initialOf = (name: string) => Array.from(name.trim())[0]?.toLocaleUpperCase() ?? null;

/** Letters that arrive on the badge one by one: a letter keeps its place by its key, so only the ones added pop in. */
export function Typed({ text, empty }: { text: string; empty: string }) {
  if (!text) return <>{empty}</>;
  return (
    <>
      {Array.from(text).map((letter, index) => (
        <span key={`${index}-${letter}`}>{letter}</span>
      ))}
    </>
  );
}

export function BadgeStrip({
  name,
  color,
  onColor,
}: {
  name: string;
  color: BadgeColor;
  onColor: (color: BadgeColor) => void;
}) {
  const letter = initialOf(name);
  return (
    <div className="acc-strip">
      <div className="acc-av" data-empty={letter ? undefined : ""}>
        <span key={letter ?? "?"} aria-hidden="true">
          {letter ?? "?"}
        </span>
        <i className="acc-crown" aria-hidden="true">
          <CrownIcon size={13} />
        </i>
      </div>
      <div className="acc-strip-text">
        <b>
          <Typed text={name.trim()} empty={t("account.setup.badge.name")} />
        </b>
        <span>{t("account.setup.card")}</span>
      </div>
      <ColorDots value={color} onChange={onColor} />
    </div>
  );
}
