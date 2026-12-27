// The `a` a room's markdown draws a mention with: the bot's face and name, on its colour.
import type { ComponentPropsWithoutRef } from "react";
import { BotLink } from "../BotMention";

export function RoomBotLink(props: ComponentPropsWithoutRef<"a"> & { node?: unknown }) {
  return <BotLink {...props} marked />;
}
