// fork: the Draw view's cards (delivery 8, frame "07 · Modal · Avatar editor · Draw"): what each option of a drawing
// looks like (still drawing, ready or couldn't), how many are ready and which one "Use this face" would use.
import type { AvatarDefinition } from "open-bot-avatar";
import type { DrawingOption } from "../avatarDrawing";

type Ready = Extract<DrawingOption, { status: "ready" }>;

export type DrawCard =
  | { kind: "ready"; definition: AvatarDefinition; option: Ready }
  | { kind: "failed"; error: string; option: DrawingOption }
  | { kind: "pending"; fixing: boolean; option: DrawingOption | null };

/** One card per option; before any option exists the view shows `slots` placeholders, so it keeps its shape. */
export function optionCards(options: DrawingOption[], slots: number): DrawCard[] {
  if (options.length === 0)
    return Array.from({ length: slots }, () => ({ kind: "pending", fixing: false, option: null }));
  return options.map((option): DrawCard => {
    if (option.status === "ready") return { kind: "ready", definition: option.definition, option };
    if (option.status === "failed") return { kind: "failed", error: option.error, option };
    return { kind: "pending", fixing: option.status === "fixing", option };
  });
}

export const readyCount = (options: DrawingOption[]) => options.filter((option) => option.status === "ready").length;

/** The chosen option when it is ready, else the first that is: the same rule the editor's tiles follow. */
export function pickedOption(options: DrawingOption[], chosen: number): Ready | null {
  const at = options[chosen];
  if (at?.status === "ready") return at;
  return (options.find((option) => option.status === "ready") as Ready | undefined) ?? null;
}
