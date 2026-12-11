// The names of a face's shapes, colours and objects, and of a bot's role mark, in the reader's language. The ids stay as
// they are stored; an id with no word of its own (a drawing a bot made) keeps the name it came with.
import { EN, type MessageKey } from "../../../../shared/i18n/catalog.mts";
import type { BotRole } from "../botRoles.ts";
import { t } from "../i18n.ts";

const named = (key: string, fallback: string) => (key in EN ? t(key as MessageKey) : fallback);

export const shapeName = (id: string) => named(`avatarShape.${id}`, id);
export const colorName = (id: string) => named(`avatarColor.${id}`, id);
export const objectName = (object: { id: string; name: string }) => named(`avatarObject.${object.id}`, object.name);
export const roleName = (role: BotRole) => t(role === "Main Bot" ? "avatar.mainBot" : "avatar.botCreator");
