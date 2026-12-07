// fork: the `a` a room's markdown draws a mention with: "@Atlas" in the text, not a chip with a face (the boards' room).
import type { ComponentPropsWithoutRef } from "react";
import { BotLink } from "../BotMention";

export function RoomBotLink(props: ComponentPropsWithoutRef<"a"> & { node?: unknown }) {
  return <BotLink {...props} plain />;
}
