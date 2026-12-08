// fork: each extra profile's gateway gets its own name under Kinbot's, `<profile>.kinbot.localhost` (issue #88), when Kinbot has a
// name at all (`address.json` exists). The profile keeps its port and its old address; the name is a persistent route to that port in
// the same portless proxy, and the profile's gateway is told its own name (PORTLESS_URL) so it accepts it. Every route added
// here is written into `address.json`, so `kinbot uninstall` removes exactly these and nothing else.
import {
  ADDRESS_NAME,
  hostnameOf,
  profileRouteName,
  readRecord,
  writeRecord,
  type Portless,
} from "./fork-portless.mts";

export function createProfileNames({
  home,
  portless,
  log = () => {},
}: {
  /** The default profile's THREEBOT_HOME: the one that owns `address.json`. */
  home: string;
  portless: () => Portless | null;
  log?: (line: string) => void;
}) {
  /** `https://work.kinbot.localhost` for a profile, once its route is registered; null when Kinbot has no name or the route isn't there. */
  function origin(id: string): string | null {
    const record = readRecord(home);
    if (id === "personal")
      return record?.routes.some((r) => r.name === ADDRESS_NAME) ? originFor(record.url, null) : null; // the default profile's name is Kinbot's own
    const name = profileRouteName(id);
    if (!name || !record || !record.routes.some((r) => r.name === name)) return null;
    return originFor(record.url, id);
  }
  /** What the profile's gateway should be told: the same name, whether or not the route is registered yet (it is a moment later). */
  function planned(id: string): string | null {
    const record = readRecord(home);
    return profileRouteName(id) && record ? originFor(record.url, id) : null;
  }
  return {
    origin,
    planned,
    /** Registers the profile's route. Best effort: a failure is logged, and the profile still opens at its old address. */
    async up(id: string, port: number): Promise<void> {
      const name = profileRouteName(id);
      const record = readRecord(home);
      const tool = portless();
      if (!name || !record || !tool) return;
      try {
        const state = await tool.inspect();
        const taken = state.routes.find((r) => r.hostname === hostnameOf(name));
        if (taken && taken.port !== port && !record.routes.some((r) => r.name === name))
          return log(`profile ${id}: ${hostnameOf(name)} already goes to another program, so it was left alone`);
        if (taken && taken.pid > 0)
          return log(`profile ${id}: ${hostnameOf(name)} is in use by a running program, so it was left alone`);
        if (state.proxy !== "running")
          return log(`profile ${id}: the proxy that serves names isn't running, so ${hostnameOf(name)} waits`);
        if (!taken || taken.port !== port) await tool.alias(name, port);
        writeRecord(home, { ...record, routes: [...record.routes.filter((r) => r.name !== name), { name, port }] });
      } catch (error) {
        log(
          `profile ${id}: couldn't register ${hostnameOf(name)} (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    },
    /** Takes the route away when the profile is archived or deleted; only the one `address.json` lists for it. */
    async down(id: string): Promise<void> {
      const name = profileRouteName(id);
      const record = readRecord(home);
      const mine = record?.routes.find((r) => r.name === name);
      const tool = portless();
      if (!name || !record || !mine || !tool) return;
      try {
        const live = (await tool.inspect()).routes.find((r) => r.hostname === hostnameOf(name));
        if (live && live.port === mine.port && live.pid === 0) await tool.unalias(name);
        if (!live || (live.port === mine.port && live.pid === 0))
          writeRecord(home, { ...record, routes: record.routes.filter((r) => r.name !== name) });
      } catch (error) {
        log(
          `profile ${id}: couldn't remove ${hostnameOf(name)} (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    },
  };
}

/** `https://kinbot.localhost` -> `https://work.kinbot.localhost` (scheme and port are the proxy's own, kept). */
function originFor(base: string, id: string | null): string | null {
  try {
    const url = new URL(base);
    if (url.hostname !== hostnameOf(ADDRESS_NAME)) return null;
    if (id) url.hostname = `${id}.${url.hostname}`;
    return url.origin;
  } catch {
    return null;
  }
}
export type ProfileNames = ReturnType<typeof createProfileNames>;
