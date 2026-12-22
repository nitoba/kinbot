// The link between the profiles parent and the gateway it spawns, without Node's `"ipc"` stdio (which Bun
// can't give a Node child, and which Bun-spawned children don't get from Node). The parent spawns the child with an
// extra pipe on fd 3; both ends speak JSON lines over it, one message per line, in order.
//
// What the gateway uses it for is its lifeline: the channel closing, because the parent called `disconnect()` or
// died (a closed fd needs no cooperation), is the child's cue to stop. Messages both ways are there for what
// comes next; nothing sends one yet.
import type { ChildProcess, StdioOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { closeSync, createReadStream, createWriteStream, fstatSync } from "node:fs";
import { Socket } from "node:net";
import type { Readable, Writable } from "node:stream";

/** The descriptor the child finds the channel on. */
export const CHANNEL_FD = 3;
/**
 * `spawn`'s `stdio` for a child that gets a channel: stdin closed, output shared, the pipe on fd 3. "overlapped" is "pipe" everywhere but
 * Windows, where a plain pipe does one thing at a time: the child's waiting read held back everything it wrote.
 */
export const CHANNEL_STDIO: StdioOptions = ["ignore", "inherit", "inherit", "overlapped"];
/**
 * The launch marker: a child opens fd 3 only when its parent set this to the descriptor. Any socket or FIFO a process
 * happens to inherit on fd 3 is someone else's, and its closing must not stop a gateway.
 */
export const CHANNEL_ENV = "KINBOT_CHANNEL_FD";
/** The environment for a child spawned with CHANNEL_STDIO: `env` plus the marker. */
export const withChannelEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...env,
  [CHANNEL_ENV]: String(CHANNEL_FD),
});
/** A longer line without a newline is dropped, so a peer that never ends one can't grow our buffer forever. */
export const MAX_LINE_CHARS = 1024 * 1024;

type Ends = { input: Readable; output: Writable; close: () => void };
type ChannelEvents = {
  /** One parsed line, in the order it was sent. */
  message: [message: unknown];
  /** Once, when either side closed the channel or the peer's process is gone. */
  disconnect: [];
  /** A line that isn't JSON, or was too long. It is skipped; the channel stays open. */
  malformed: [line: string];
};

export class Channel extends EventEmitter<ChannelEvents> {
  #open = true;
  #buffered = "";
  #skipping = false;
  readonly #ends: Ends;

  constructor(ends: Ends) {
    super();
    this.#ends = ends;
    ends.input.setEncoding("utf8");
    ends.input.on("data", (chunk: string) => this.#read(chunk));
    // A peer that exits or crashes closes its end; a reset or a broken pipe is the same news.
    for (const event of ["end", "close", "error"]) ends.input.on(event, () => this.#shutdown(false));
    ends.output.on("error", () => this.#shutdown(false));
  }

  get connected(): boolean {
    return this.#open;
  }

  /** Queue a JSON-serializable message. False when the channel is already closed. */
  send(message: unknown): boolean {
    if (!this.#open) return false;
    const line = JSON.stringify(message);
    if (line === undefined) throw new TypeError("A channel message must be JSON");
    this.#ends.output.write(line + "\n");
    return true;
  }

  /** Close this side after what was already sent has gone out. The peer sees `disconnect` too. */
  disconnect(): void {
    this.#shutdown(true);
  }

  #read(chunk: string) {
    if (!this.#open) return;
    let start = 0;
    for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
      const line = this.#buffered + chunk.slice(start, end);
      this.#buffered = "";
      start = end + 1;
      if (this.#skipping)
        this.#skipping = false; // the tail of a line that was too long
      else this.#line(line);
    }
    if (this.#skipping) return;
    this.#buffered += chunk.slice(start);
    if (this.#buffered.length > MAX_LINE_CHARS) {
      this.emit("malformed", this.#buffered.slice(0, 200));
      this.#buffered = "";
      this.#skipping = true;
    }
  }

  #line(line: string) {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.emit("malformed", line.slice(0, 200));
      return;
    }
    this.emit("message", message);
  }

  #shutdown(graceful: boolean) {
    if (!this.#open) return;
    this.#open = false;
    const { output, close } = this.#ends;
    if (graceful && output.writable) output.end(close);
    else close();
    process.nextTick(() => this.emit("disconnect"));
  }
}

/** The parent's end of a child spawned with CHANNEL_STDIO. Undefined when the spawn failed and left no pipe. */
export function openParentChannel(child: ChildProcess): Channel | undefined {
  const socket = child.stdio[CHANNEL_FD];
  if (!(socket instanceof Socket)) return undefined;
  return new Channel({ input: socket, output: socket, close: () => socket.destroy() });
}

/**
 * The child's end, or undefined when it wasn't started with a channel (run by hand, for one): the parent's marker must
 * name this descriptor. The marker is taken out of the environment, so the processes this one spawns don't claim it.
 */
export function openChannelToParent(
  fd: number = CHANNEL_FD,
  env: NodeJS.ProcessEnv = process.env,
): Channel | undefined {
  if (env[CHANNEL_ENV] !== String(fd)) return undefined;
  delete env[CHANNEL_ENV];
  try {
    const stat = fstatSync(fd);
    // Windows doesn't report an inherited pipe as a socket or FIFO the way POSIX does; there the marker is the proof,
    // and an open descriptor that isn't a file is enough.
    if (process.platform === "win32" ? stat.isFile() : !stat.isSocket() && !stat.isFIFO()) return undefined;
  } catch {
    return undefined;
  }
  if (!process.versions.bun) {
    const socket = new Socket({ fd });
    return new Channel({ input: socket, output: socket, close: () => socket.destroy() });
  }
  // Bun's net.Socket can't adopt an inherited descriptor (it fails as "closed"); its file streams read and write one.
  // Node's file streams would hold a thread-pool thread blocked in read(), so Node keeps the socket above.
  const input = createReadStream("", { fd, autoClose: false });
  const output = createWriteStream("", { fd, autoClose: false });
  return new Channel({
    input,
    output,
    close: () => {
      input.destroy();
      output.destroy();
      try {
        closeSync(fd);
      } catch {
        // already closed
      }
    },
  });
}
