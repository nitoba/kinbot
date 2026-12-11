import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Plugin } from "vite";
import { holdTwin } from "../../server/loopback-twin.mts";

/** (#245) The dev server holds both addresses `localhost` means, as the gateway does, so nobody else's page gets its origin. */
export function bothLoopbacks(): Plugin {
  return {
    name: "kinbot-both-loopbacks",
    apply: "serve",
    configureServer({ httpServer, config }) {
      httpServer?.once("listening", () => {
        const { port, address } = httpServer.address() as AddressInfo;
        const twin = holdTwin(httpServer as Server, {
          host: address,
          port,
          onChange: (state, other) => {
            if (state === "taken")
              config.logger.warn(
                `Another program has port ${port} of ${other}: open this app by address, not by localhost.`,
              );
          },
        });
        // Its own server on the other address: left open, it keeps the process alive, and a restarted dev server finds its port taken.
        httpServer.once("close", () => void twin.then((held) => held.close()));
      });
    },
  };
}
