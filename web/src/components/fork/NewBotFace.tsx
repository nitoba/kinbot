// fork: "New bot" step 1, the face and the name ("07 · Modal · New bot · 1 Face and name"): the big live preview with
// its three moods, the name, the shape, the colour and the way into the avatar editor. The colour is the bot's
// own through botTokens, so the preview, the chosen swatch and the dots all follow the pick.
import { useState, type ReactNode, type Ref } from "react";
import { clsx } from "clsx";
import { ChevronRight, PenLine } from "lucide-react";
import { Avatar } from "../Avatar";
import { botColor } from "../../lib/character";
import {
  MOODS,
  NAME_MAX,
  SHAPES_MORE,
  SHAPES_SHOWN,
  SWATCHES,
  isPlainShape,
  type AvatarDraft,
  type NewBotDraft,
} from "../../lib/fork/newBot";

const avatarProps = (avatar: AvatarDraft) => ({
  shape: avatar.shape,
  color: avatar.color,
  material: avatar.material,
  picture: avatar.avatarImage,
  definition: avatar.avatarDefinition,
});

/** The big face, its name and what goes under it: the three moods (step 1) or the role (step 2). */
export function PreviewCard({ draft, children }: { draft: NewBotDraft; children?: ReactNode }) {
  const name = draft.name.trim();
  return (
    <div
      aria-label="Preview"
      role="group"
      className="flex w-60 shrink-0 flex-col items-center gap-2.5 self-start rounded-2xl bg-bot-bg px-4 py-5 ring-1 ring-bot-ring max-md:w-full"
    >
      <Avatar {...avatarProps(draft.avatar)} size={104} state="idle" />
      <div className={clsx("max-w-full truncate text-[20px] font-semibold", name ? "text-fg" : "text-faint")}>
        {name || "Your bot"}
      </div>
      {children}
    </div>
  );
}

export function Moods({ draft }: { draft: NewBotDraft }) {
  return (
    <div className="flex gap-2.5 pt-1" aria-label="How it looks">
      {MOODS.map((mood) => (
        <div key={mood.label} className="flex flex-col items-center gap-1" data-mood={mood.label}>
          <Avatar {...avatarProps(draft.avatar)} size={30} state={mood.state} />
          <span className="text-[10.5px] text-muted">{mood.label}</span>
        </div>
      ))}
    </div>
  );
}

const tile = "grid size-[46px] place-items-center rounded-xl border border-line bg-card hover:bg-hover";
const tileOn = "border-transparent bg-bot-bg ring-2 ring-bot";

function Label({ children }: { children: ReactNode }) {
  return <div className="text-[12.5px] text-muted">{children}</div>;
}

export function FaceStep({
  draft,
  setDraft,
  error,
  nameRef,
  onDraw,
  disabled,
  compact = false,
}: {
  draft: NewBotDraft;
  setDraft: (patch: Partial<NewBotDraft>) => void;
  error: string;
  nameRef: Ref<HTMLInputElement>;
  /** Opens the avatar editor; left out (the onboarding's first bot), the face is picked from the shapes and colours alone. */
  onDraw?: () => void;
  disabled: boolean;
  /** The onboarding's form: the five shapes the face row shows first, with no "+12", and a tighter colour row. */
  compact?: boolean;
}) {
  const { avatar } = draft;
  const [more, setMore] = useState(false);
  const setAvatar = (patch: Partial<AvatarDraft>) => setDraft({ avatar: { ...avatar, ...patch } });
  // A picked shape drops a picture or an object the person chose in the editor, as Threebot's picker does.
  const pickShape = (shape: string) =>
    setDraft({ avatar: { ...avatar, shape, avatarImage: null, avatarDefinition: null } });
  const plain = isPlainShape(avatar);
  const shapeTile = (shape: string) => (
    <button
      key={shape}
      type="button"
      data-shape={shape}
      disabled={disabled}
      aria-label={`${shape} shape`}
      aria-pressed={plain && avatar.shape === shape}
      onClick={() => pickShape(shape)}
      className={clsx(tile, plain && avatar.shape === shape && tileOn)}
    >
      <Avatar shape={shape} color={avatar.color} size={28} still />
    </button>
  );
  const custom = !plain;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="kin-new-bot-name" className="text-[12.5px] text-muted">
          Name
        </label>
        <input
          id="kin-new-bot-name"
          ref={nameRef}
          data-first
          value={draft.name}
          disabled={disabled}
          maxLength={NAME_MAX + 20}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby="kin-new-bot-name-help"
          onChange={(event) => setDraft({ name: event.target.value })}
          className="h-10 w-full rounded-xl border border-line bg-card px-3 text-[14px] outline-none placeholder:text-faint focus:border-bot aria-invalid:border-danger"
        />
        <p
          id="kin-new-bot-name-help"
          role={error ? "alert" : undefined}
          className={clsx("text-[12px]", error ? "text-danger" : "text-muted")}
        >
          {error || "Short and friendly. It's how you'll @mention it."}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Label>Shape</Label>
        <div role="group" aria-label="Shape" className="flex flex-wrap gap-2">
          {SHAPES_SHOWN.map(shapeTile)}
          {!compact && (
            <button
              type="button"
              data-action
              aria-expanded={more}
              aria-label={more ? "Fewer shapes" : `${SHAPES_MORE.length} more shapes`}
              onClick={() => setMore(!more)}
              className={clsx(tile, "text-[12px] text-muted")}
            >
              {more ? "Less" : `+${SHAPES_MORE.length}`}
            </button>
          )}
          {more && SHAPES_MORE.map(shapeTile)}
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Label>Colour</Label>
        <div role="group" aria-label="Colour" className="flex flex-wrap gap-2">
          {SWATCHES.map((swatch) => (
            <button
              key={swatch.id}
              type="button"
              disabled={disabled}
              aria-label={swatch.name}
              aria-pressed={avatar.color === swatch.id}
              onClick={() => setAvatar({ color: swatch.id })}
              className={clsx(
                "grid size-7 place-items-center rounded-full",
                avatar.color === swatch.id && "ring-2 ring-fg",
              )}
            >
              <span
                className={clsx("rounded-full", avatar.color === swatch.id ? "size-[22px]" : "size-7")}
                style={{ background: botColor(swatch.id) }}
              />
            </button>
          ))}
        </div>
      </div>
      {onDraw && (
        <button
          type="button"
          data-action
          disabled={disabled}
          onClick={onDraw}
          className="flex items-center gap-2.5 rounded-xl border border-line bg-card p-3 text-left hover:bg-hover"
        >
          <PenLine size={18} aria-hidden="true" className="shrink-0 text-bot-text" />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px]">Draw a custom face</span>
            <span className="block truncate text-[12px] text-muted">
              {custom ? "A custom face is picked. Change it" : "An object, a picture, a colour of your own"}
            </span>
          </span>
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
        </button>
      )}
    </div>
  );
}
