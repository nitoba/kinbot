// The avatar editor's Draw view (delivery 8, frame "07 · Modal · Avatar editor · Draw"). "Draw a face for <bot>":
// a description and the button that draws it, the options a model made as cards (drawing, ready, or couldn't), the
// model that draws and how many are ready, and Back / Use this face. The drawing itself (side chats, the model, Use,
// Discard) is Kinbot's, behind the `DrawControls` the editor already gets; this only draws it.
import { clsx } from "clsx";
import { TriangleAlertIcon } from "../../icons";
import { useState } from "react";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import type { DrawControls } from "../AvatarEditor";
import { DRAWING_OPTIONS, type DrawingOption } from "../../lib/avatarDrawing";
import { optionCards, pickedOption, readyCount, type DrawCard } from "../../lib/kinbot/avatarDraw";
import { botTokens } from "../../lib/kinbot/botTokens";
import { objectShape } from "../../lib/objectAvatars";
import { ShimmerText, Skeleton } from "./Shimmer";
import { ModalFooter } from "./ModalFooter";
import { t } from "../../lib/i18n";

const isWorking = (option: DrawingOption) =>
  option.status === "drawing" || option.status === "checking" || option.status === "fixing";

function Card({
  card,
  index,
  count,
  chosen,
  color,
  disabled,
  onChoose,
}: {
  card: DrawCard;
  index: number;
  count: number;
  chosen: boolean;
  color: string;
  disabled: boolean;
  onChoose: () => void;
}) {
  const label = count > 1 ? t("words.optionOf", { index: index + 1, count }) : t("words.drawing");
  if (card.kind === "ready") {
    return (
      <button
        type="button"
        className="kin-draw-card"
        data-ready
        aria-pressed={chosen}
        disabled={disabled}
        aria-label={`${label}: ${card.definition.name}`}
        title={card.definition.name}
        onClick={onChoose}
      >
        <Avatar shape={objectShape(card.definition.id)} color={color} definition={card.definition} size={72} still />
      </button>
    );
  }
  if (card.kind === "failed") {
    return (
      <span
        className="kin-draw-card"
        data-failed
        role="img"
        aria-label={t("words.couldntDraw", { label })}
        title={card.error}
      >
        <TriangleAlertIcon size={22} aria-hidden="true" />
        <span className="kin-draw-note">{t("avatarDraw.failed")}</span>
      </span>
    );
  }
  return (
    <span
      className="kin-draw-card"
      data-pending
      role="img"
      aria-label={`${label}: ${card.fixing ? "fixing" : "drawing"}`}
    >
      <Skeleton width={72} height={72} radius={24} />
      <ShimmerText className="kin-draw-note">
        {card.fixing ? t("avatarDraw.fixing") : t("avatarDraw.drawing")}
      </ShimmerText>
    </span>
  );
}

/** The body of the editor's Draw view; the dialog around it (its title, Back and Close) is the editor's own. */
export function DrawView({
  draw,
  color,
  material,
  saving,
  onBack,
  onUsed,
}: {
  draw: DrawControls;
  color: string;
  material?: Parameters<DrawControls["use"]>[1];
  saving: boolean;
  onBack: () => void;
  onUsed: () => void;
}) {
  const { drawing } = draw;
  const [chosen, setChosen] = useState(0);
  const [text, setText] = useState(drawing?.description ?? "");
  const [using, setUsing] = useState(false);
  const [error, setError] = useState("");
  const options: DrawingOption[] = drawing?.options ?? [];
  const busy = !!drawing && !drawing.error && (!options.length || options.some(isWorking));
  const done = readyCount(options);
  const cards = optionCards(options, drawing ? DRAWING_OPTIONS : 0);
  const picked = pickedOption(options, chosen);
  const failure =
    drawing?.error ??
    (options.length > 0 && options.every((option) => option.status === "failed")
      ? (options[0] as Extract<DrawingOption, { status: "failed" }>).error
      : "");
  const name = draw.botName;
  const disabled = saving || using;
  const submit = () => {
    const description = text.trim();
    if (!description || busy || disabled) return;
    setError("");
    setChosen(0);
    draw.start(description);
  };
  const use = async () => {
    if (!picked || disabled) return;
    setUsing(true);
    setError("");
    try {
      await draw.use(picked.definition, material);
      onUsed();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("words.useFailed"));
      setUsing(false);
    }
  };
  return (
    <>
      <p className="kin-modal-note">
        {t("avatarDraw.describe", {
          count: drawing?.options.length || DRAWING_OPTIONS,
          whose: name ? t("avatarDraw.ofName", { name }) : t("avatarDraw.itsOwn"),
        })}
      </p>
      <form
        className="kin-draw-prompt"
        style={botTokens(color)}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <input
          aria-label={t("words.describeObject")}
          autoFocus
          value={text}
          maxLength={200}
          disabled={disabled}
          placeholder={t("words.describeExample")}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="kin-draw-go" disabled={disabled || busy || !text.trim()}>
          {drawing ? t("avatarDraw.again") : t("words.drawIt")}
        </button>
      </form>
      {(failure || error) && (
        <p role="alert" className="kin-draw-error">
          {error ||
            t("avatarDraw.failedWhy", {
              name: drawing?.description ? `“${drawing.description}”` : t("words.yourObject"),
              why: failure,
            })}
        </p>
      )}
      {cards.length > 0 && (
        <div className="kin-draw-options" style={botTokens(color)} role="group" aria-label={t("avatarDraw.options")}>
          {cards.map((card, index) => (
            <Card
              key={index}
              card={card}
              index={index}
              count={cards.length}
              chosen={picked === card.option && card.kind === "ready"}
              color={color}
              disabled={disabled}
              onChoose={() => setChosen(index)}
            />
          ))}
        </div>
      )}
      <ModalFooter className="kin-draw-foot" style={botTokens(color)}>
        <p className={clsx("avatar-draw-model", "kin-draw-model")}>
          {draw.model && (
            <>
              {t("avatarDraw.drawnWith", {
                model: draw.model,
                ready: drawing && options.length > 0 ? t("avatarDraw.readyCount", { done, total: options.length }) : "",
              })}
              {draw.changeModel && (
                <>
                  {" · "}
                  <button type="button" disabled={disabled} onClick={draw.changeModel}>
                    {t("words.change")}
                  </button>
                </>
              )}
            </>
          )}
        </p>
        {drawing && busy && (
          <Pill variant="ghost" disabled={disabled || !options.length} onClick={draw.discard}>
            {t("words.stop")}
          </Pill>
        )}
        {drawing && !busy && (
          <Pill variant="ghost" disabled={disabled} onClick={draw.discard}>
            {t("words.discard")}
          </Pill>
        )}
        <Pill variant="soft" disabled={disabled} onClick={onBack}>
          {t("words.back")}
        </Pill>
        <button type="button" className="kin-draw-use" disabled={disabled || !picked} onClick={() => void use()}>
          {t("avatarDraw.useFace")}
        </button>
      </ModalFooter>
    </>
  );
}
