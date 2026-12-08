// fork: each extra profile's gateway gets its own name under Kinbot's, `<profile>.kinbot.localhost` (issue #88), when Kinbot has a
// name at all (`address.json` exists). The profile keeps its port and its old address; the name is a persistent route to that port in
// the same portless proxy, and the profile's gateway is told its own name (PORTLESS_URL) so it accepts it. Every route added
// here is written into `address.json`, so `kinbot uninstall` removes exactly these and nothing else. The address is always built
// from the fixed name and the proxy's port (`recordUrl`), never read from the record.
import { homedir } from "node:os";
import {
  ADDRESS_NAME,
  hostnameOf,
  profileRouteName,
  readRecord,
  recordUrl,
  writeRecord,
  type Portless,
} from "./fork-portless.mts";

export function createProfileNames({
  home,
  userHome = homedir(),
  portless,
  log = () => {},
}: {
  /** The default profile's THREEBOT_HOME: the one that owns `address.json`. */
  home: string;
  userHome?: string;
  portless: () => Portless | null;
  log?: (line: string) => void;
}) {
  /** `https://work.kinbot.localhost` for a profile, once its route is registered; null when Kinbot has no name or the route isn't there. */
  function origin(id: string): string | null {
    const record = readRecord(home, userHome);
    if (!record || !record.routes.length) return null;
    if (id === "personal") return record.routes.some((r) => r.name === ADDRESS_NAME) ? recordUrl(record) : null; // the default profile's name is Kinbot's own
    const name = profileRouteName(id);
    if (!name || !record.routes.some((r) => r.name === name)) return null;
    return recordUrl(record, name);
  }
  /** What the profile's gateway should be told: the same name, whether or not the route is registered yet (it is a moment later). */
  function planned(id: string): string | null {
    const record = readRecord(home, userHome);
    const name = profileRouteName(id);
    return name && record && record.routes.length ? recordUrl(record, name) : null;
  }
  return {
    origin,
    planned,
    /** Registers the profile's route. Best effort: a failure is logged, and the profile still opens at its old address. */
    async up(id: string, port: number): Promise<void> {
      const name = profileRouteName(id);
      const record = readRecord(home, userHome);
      const tool = portless();
      if (!name || !record || !record.routes.length || !tool || !Number.isInteger(port) || port < 1024) return;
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
        writeRecord(
          home,
          { ...record, routes: [...record.routes.filter((r) => r.name !== name), { name, port }] },
          userHome,
        );
      } catch (error) {
        log(
          `profile ${id}: couldn't register ${hostnameOf(name)} (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    },
    /**
     * Takes the route away when the profile is archived or deleted: only the one `address.json` lists for it, and only while it
     * still goes to this profile's port.
     */
    async down(id: string, port: number): Promise<void> {
      const name = profileRouteName(id);
      const record = readRecord(home, userHome);
      const mine = record?.routes.find((r) => r.name === name);
      const tool = portless();
      if (!name || !record || !mine || mine.port !== port || !tool) return;
      try {
        const live = (await tool.inspect()).routes.find((r) => r.hostname === hostnameOf(name));
        if (live && live.port === mine.port && live.pid === 0) await tool.unalias(name);
        if (!live || (live.port === mine.port && live.pid === 0))
          writeRecord(home, { ...record, routes: record.routes.filter((r) => r.name !== name) }, userHome);
      } catch (error) {
        log(
          `profile ${id}: couldn't remove ${hostnameOf(name)} (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    },
  };
}
export type ProfileNames = ReturnType<typeof createProfileNames>;
