// The gateway's link to the organizations (#306): opens the registry, places what has no organization, and answers the
// gateway's questions about rooms and new bots. Until the first placing goes through there is no store here, and nothing
// is checked: an install keeps working as before organizations while the file can't be opened or written (busy, a full
// disk, keys that moved), and the link tries again a minute later. With one organization nothing is checked either. The Vault
// and the shared memory don't wait for it: with two organizations they fail closed meanwhile (organizations-guard.mts).
import { roomMembersProblem } from "./organizations.mts";
import type { OrganizationsStore, Unplaced } from "./organizations-store.mts";

export const ORGANIZATIONS_RETRY_MS = 60_000;
const SOON_MS = 3_000;
/** How long a page's first question waits for the first placing before it is told no. */
const OPENING_MS = 10_000;

type RoomRef = { id: string; parentId?: string | null };

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** With two organizations or more, the one a room is in: its row, else its channel's, else the current one. */
function roomHome(organizations: OrganizationsStore, room: RoomRef) {
  if (organizations.roomPlaced(room.id)) return organizations.roomOrganization(room.id);
  return (room.parentId && organizations.roomOrganization(room.parentId)) || (organizations.current()?.id ?? null);
}

export function linkOrganizations({
  open,
  unplaced,
  retryMs = ORGANIZATIONS_RETRY_MS,
  onOpen = () => {},
  log = (message) => console.warn("[organizations]", message),
}: {
  /** Opens the store; throws when it can't. */
  open: () => OrganizationsStore;
  /** Today's bots and rooms. */
  unplaced: () => Promise<Unplaced>;
  retryMs?: number;
  /** The first placing went through, so there is a store from now on. */
  onOpen?: () => void;
  log?: (message: string) => void;
}) {
  let store: OrganizationsStore | null = null;
  let opened: OrganizationsStore | null = null;
  let running: Promise<boolean> | null = null;
  let again = false;
  let retry: ReturnType<typeof setTimeout> | null = null;

  async function placeOnce(): Promise<boolean> {
    try {
      opened ??= open();
      opened.placeUnowned(await unplaced());
      const first = !store;
      store = opened;
      if (first) onOpen();
      return true;
    } catch (error) {
      log(`Couldn't place the bots and rooms: ${reason(error)}`);
      if (!store) {
        // Opened but never placed: close it, so the next try starts clean.
        try {
          opened?.close();
        } catch {}
        opened = null;
      }
      retry ??= setTimeout(() => {
        retry = null;
        void place();
      }, retryMs);
      retry.unref?.();
      return false;
    }
  }

  /**
   * Places what has no organization: at the start, when bots change, before a second organization is made, and a minute
   * after a try that failed. Calls that come while one runs make one more run after it. Never throws: says whether the
   * last run placed everything.
   */
  function place(): Promise<boolean> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      let placed = false;
      do {
        again = false;
        placed = await placeOnce();
      } while (again);
      return placed;
    })().finally(() => {
      running = null;
    });
    return running;
  }

  /** Waits for the placing under way, if it is the first one: at the start there is no store for a moment. Never throws. */
  async function opening(waitMs = OPENING_MS): Promise<void> {
    if (store || !running) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([running, new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
    clearTimeout(timer);
  }

  let soon: ReturnType<typeof setTimeout> | null = null;
  /** `place`, a few seconds from now: bots change in bursts. */
  function placeSoon() {
    soon ??= setTimeout(() => {
      soon = null;
      void place();
    }, SOON_MS);
    soon.unref?.();
  }

  return {
    /** The store, once the first placing went through; null until then. */
    store: () => store,
    opening,
    place,
    placeSoon,
    /** The organization a room is in, or would be made in; null while there is only one (or none yet). */
    roomHome(room: RoomRef): string | null {
      return store && store.count() >= 2 ? roomHome(store, room) : null;
    },
    /**
     * Why a room's members can't be together, or null. With one organization (or none yet), never. A room without a row is
     * given one here, in the same step as the check, where the check put it: a room is never checked against one
     * organization and saved in another.
     */
    roomProblem(room: RoomRef, members: ReadonlyArray<{ slug: string }>): string | null {
      const organizations = store;
      if (!organizations || organizations.count() < 2) return null;
      const home = roomHome(organizations, room);
      const problem = roomMembersProblem(home, members, (slug) => organizations.botOrganization(slug));
      if (problem || !home || organizations.roomPlaced(room.id)) return problem;
      try {
        organizations.placeRoom(room.id, home);
      } catch (error) {
        log(`Couldn't place a room: ${reason(error)}`);
        return "The room's organization couldn't be saved. Try again.";
      }
      return null;
    },
    /**
     * Every room without a row gets one, where `roomHome` says: a room another machine or an older version wrote. Only
     * with two organizations or more; with one, `place` puts them in it.
     */
    async placeRooms(find: (match: (room: RoomRef) => boolean) => Promise<RoomRef | null | undefined>) {
      const organizations = store;
      if (!organizations || organizations.count() < 2) return;
      const unplacedRoom = (room: RoomRef) => !organizations.roomPlaced(room.id);
      for (let room = await find(unplacedRoom); room; room = await find(unplacedRoom)) {
        const home = roomHome(organizations, room);
        if (!home) return;
        organizations.placeRoom(room.id, home);
      }
    },
    /**
     * A new bot (its slug came from `freeSlug`: no folder had it, so a row with it is a removed bot's) goes where it was
     * made: a helper in its maker's organization, else the current one. A helper whose maker has no row stays without one
     * (only the server's owner reaches either). Without a store yet, `place` puts it in the first organization later.
     */
    placeNewBot(slug: unknown, createdBy?: string) {
      const organizations = store;
      if (!organizations || typeof slug !== "string") return;
      try {
        const home = createdBy ? organizations.placedBotOrganization(createdBy) : organizations.current()?.id;
        if (home) organizations.placeBot(slug, home, { fresh: true });
      } catch (error) {
        log(`Couldn't place a new bot: ${reason(error)}`);
      }
    },
    /** A removed bot leaves its organization, so a bot made later with its name doesn't inherit it. */
    forgetBot(slug: string) {
      try {
        (store ?? opened)?.forgetBot(slug);
      } catch (error) {
        log(`Couldn't forget a removed bot: ${reason(error)}`);
      }
    },
    close() {
      if (retry) clearTimeout(retry);
      if (soon) clearTimeout(soon);
      retry = soon = null;
      opened?.close();
    },
  };
}
