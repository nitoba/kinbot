// The project folder a room's bots work in together (server/room-folder.mts), as the room's view shows it.

/** Why a folder can't be used now, or can't be given to the room. */
export type RoomFolderReason =
  | "off" // the beta switch
  | "people" // somebody besides the server's owner reads the room
  | "isolated" // "Isolate bots" is on
  | "missing"
  | "not-folder"
  | "unreadable"
  | "bot" // a bot was made from it: its own instructions are there, and every member would take them for theirs
  | "refused"; // the home folder, the bots' folder: `message` says which

/** Why a member works in the room without the project's CLAUDE.md and skills. */
export type RoomFolderMemberReason =
  | "provider" // it doesn't run on Claude
  | "account" // its Claude account can't be copied (it has secret values, or its id is too long), or is off for the bot
  | "computer"; // it lives on another computer

export type RoomFolderView = {
  path: string;
  usable: boolean;
  reason?: RoomFolderReason;
  /** The reason in the owner's language. */
  message?: string;
  members: { slug: string; loads: boolean; reason?: RoomFolderMemberReason }[];
};
