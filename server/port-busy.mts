// Port 3780 is Kinbot's default, and another program may hold it: a second Kinbot, or any app that picked the same number.
// Say so plainly, with the way out, instead of a stack trace or a "Kinbot is running" that is really somebody else's answer.
import { CLI_NAME, PRODUCT_NAME } from "../shared/brand.mts";

/** What to tell the person when `port` can't be used by this gateway. */
export function portBusyMessage(port: number, home: string): string {
  const next = port === 3780 ? 3790 : port + 1;
  return [
    `${PRODUCT_NAME} can't listen on port ${port}: another program is using it.`,
    `Pick another port: run \`${CLI_NAME} up --port ${next}\`, or put PORT=${next} in ${home}/.env and restart ${PRODUCT_NAME}.`,
    `If you open ${PRODUCT_NAME} at https://kinbot.localhost, run \`${CLI_NAME} address setup\` again afterwards so the name follows the new port.`,
  ].join("\n");
}

/** Whether a listen error is "something else holds the port". */
export const isPortBusy = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.code === "EADDRINUSE";

/**
 * Whether a program that isn't this Kinbot holds the port, before `kinbot up` installs or enables anything. Ours is a gateway
 * that says `product: kinbot`, or anything on the port while our installed service runs: an earlier Kinbot answers with no
 * `product`. Any other listener is a stranger, an HTTP server that 404s or a raw TCP one included.
 */
export async function strangerOnPort({
  health,
  listening,
  serviceRunning,
}: {
  /** The answer to GET /api/health, or null when there is no JSON 200. */
  health: () => Promise<{ product?: string } | null>;
  /** Whether something accepts a TCP connection on the port. */
  listening: () => Promise<boolean>;
  serviceRunning: () => Promise<boolean>;
}): Promise<boolean> {
  const answer = await health();
  if (answer?.product === "kinbot") return false;
  if (!answer && !(await listening())) return false;
  return !(await serviceRunning());
}
