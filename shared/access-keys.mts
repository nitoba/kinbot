// Access keys: how the owner's own programs call Kinbot's API (server/access-keys.mts; docs/self-hosting.md, "Your own
// programs"). What the gateway answers about them, for the server, the CLI and the app.

/** `all`: every room. Else the id of the one room the key reads and writes in. Nothing else is in reach of any key. */
export type AccessKeyScope = { rooms: "all" } | { room: string };

export type AccessKey = {
  id: string;
  name: string;
  /** Null for a scope a newer Kinbot wrote: this one lets it do nothing. */
  scope: AccessKeyScope | null;
  createdAt: string;
  lastUsedAt: string | null;
};

/** A key as the question about keeping it shows it, also where no room is loaded yet. */
export type FoundKey = AccessKey & { roomName: string | null };

export const MAX_KEY_NAME = 40;
