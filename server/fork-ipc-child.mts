// fork: the process fork-ipc.test.mts spawns on the other end of a channel. It answers what it is told and stays
// up until the channel closes, so a test can see every way the channel ends.
import { openChannelToParent } from "./fork-ipc.mts";

const channel = openChannelToParent();
if (!channel) process.exit(7);

channel.on("message", (message: any) => {
  switch (message?.type) {
    case "echo":
      channel.send({ type: "echoed", value: message.value });
      break;
    case "count":
      for (let n = 0; n < message.n; n++) channel.send({ type: "count", n, pad: "x".repeat(message.pad ?? 0) });
      break;
    case "exit":
      process.exit(message.code);
      break;
    case "crash":
      process.kill(process.pid, "SIGKILL");
      break;
    case "disconnect":
      channel.disconnect();
      break;
  }
});
channel.on("malformed", (line) => channel.send({ type: "malformed", line }));
channel.on("disconnect", () => process.exit(0));
channel.send({ type: "ready", runtime: process.versions.bun ? "bun" : "node" });
