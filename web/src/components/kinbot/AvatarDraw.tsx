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
  const label = count > 1 ? `Option ${index + 1} of ${count}` : "Drawing";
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
        aria-label={`${label}: couldn't draw it`}
        title={card.error}
      >
        <TriangleAlertIcon size={22} aria-hidden="true" />
        <span className="kin-draw-note">Couldn't draw it</span>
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
      <ShimmerText className="kin-draw-note">{card.fixing ? "Fixing…" : "Drawing…"}</ShimmerText>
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
      setError(cause instanceof Error ? cause.message : "Couldn't use this avatar");
      setUsing(false);
    }
  };
  return (
    <>
      <p className="kin-modal-note">
        Describe it. A model draws {drawing?.options.length || DRAWING_OPTIONS} options in {name ? `${name}'s` : "its"}{" "}
        colour; eyes and moods are added for you.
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
          aria-label="Describe the new object"
          autoFocus
          value={text}
          maxLength={200}
          disabled={disabled}
          placeholder="Describe it, like a fox with a scarf"
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="kin-draw-go" disabled={disabled || busy || !text.trim()}>
          {drawing ? "Draw again" : "Draw it"}
        </button>
      </form>
      {(failure || error) && (
        <p role="alert" className="kin-draw-error">
          {error || `Couldn't draw ${drawing?.description ? `“${drawing.description}”` : "your object"}: ${failure}`}
        </p>
      )}
      {cards.length > 0 && (
        <div className="kin-draw-options" style={botTokens(color)} role="group" aria-label="Options">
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
              Drawn with {draw.model}
              {drawing && options.length > 0 && ` · ${done} of ${options.length} ready`}
              {draw.changeModel && (
                <>
                  {" · "}
                  <button type="button" disabled={disabled} onClick={draw.changeModel}>
                    Change
                  </button>
                </>
              )}
            </>
          )}
        </p>
        {drawing && busy && (
          <Pill variant="ghost" disabled={disabled || !options.length} onClick={draw.discard}>
            Stop
          </Pill>
        )}
        {drawing && !busy && (
          <Pill variant="ghost" disabled={disabled} onClick={draw.discard}>
            Discard
          </Pill>
        )}
        <Pill variant="soft" disabled={disabled} onClick={onBack}>
          Back
        </Pill>
        <button type="button" className="kin-draw-use" disabled={disabled || !picked} onClick={() => void use()}>
          Use this face
        </button>
      </ModalFooter>
    </>
  );
}
