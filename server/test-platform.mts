// Tests of what Windows doesn't have. The product refuses or leaves each of these out there, so there is nothing to run; anything
// Kinbot does on Windows is tested on Windows.
const windows = process.platform === "win32";

/** The options of such a test: skipped on Windows, with why. */
export const notOnWindows = (why: string) => ({ skip: windows && why });

/** `isolation.mts` turns bot isolation on only on Linux (bubblewrap) and macOS (`sandbox-exec`); its plan is made of POSIX paths. */
export const needsSandboxHost = notOnWindows("bots can't be isolated on Windows");
/** launchd and systemd write POSIX paths and name the user by a uid. */
export const needsPosixService = notOnWindows("a launchd or systemd service, with a POSIX user id and paths");
/** `setupAddress` (portless.mts) refuses any other platform. */
export const needsPortlessHost = notOnWindows("https://kinbot.localhost is set up only on Linux and macOS");
