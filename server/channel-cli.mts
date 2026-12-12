// (#74) `kinbot channels telegram connect|pair|status|needs-you|disconnect`: the chat channels from the terminal until the
// Settings screen comes. The CLI never seals the token itself (it has no business holding the vault key): it leaves the
// request in the keys' folder for the running gateway, which checks the token with Telegram, seals it and answers
// (channel-config.mts). The token is read from the terminal or stdin, never from the command line, where `ps` and the
// shell's history would keep it.
import { askGateway, type ChannelAnswer, type TelegramView } from "./channel-config.mts";

export const CHANNELS_HELP = `  channels telegram <connect|pair|status|needs-you on|off|disconnect>
                     Chat with your bots from Telegram. connect asks for the token BotFather gave (it is checked with
                     Telegram and kept sealed, never in a log) and prints a one-time link: open it on your phone and
                     press Start, and that Telegram account becomes the only one Kinbot answers. pair makes a new link.
                     needs-you on also sends what waits for you there. Kinbot must be running.`;

type Io = {
  keysDir: string;
  ask: (question: string, options?: { secret?: boolean }) => Promise<string>;
  say: (line: string) => void;
  explain: (line: string) => void;
  fail: (message: string) => never;
  json: boolean;
  /** For tests: how long to wait for the gateway. */
  timeoutMs?: number;
};

function describe(view: TelegramView | undefined, say: (line: string) => void) {
  if (!view) return;
  if (view.unreadable)
    return say("Telegram: a bot is saved but its token can't be opened (the vault key changed). Connect it again.");
  if (!view.connected || !view.bot) return say("Telegram: not connected.");
  say(
    `Telegram: @${view.bot.username}${view.owner ? `, paired with ${view.owner.name || "your account"}` : ", not paired yet"}.`,
  );
  const link = (view as TelegramView & { link?: { state: string; error: string | null } }).link;
  if (link?.error) say(`  ${link.error}`);
  else if (link) say(`  Link to Telegram: ${link.state}.`);
  const counts = view as TelegramView & { waiting?: number; working?: number; toSend?: number };
  if (counts.waiting || counts.working || counts.toSend)
    say(`  Waiting: ${counts.waiting ?? 0}, with a bot: ${counts.working ?? 0}, to send: ${counts.toSend ?? 0}.`);
  say(`  What waits for you goes there too: ${view.needsYou ? "on" : "off"}.`);
}

export async function channelsCommand([channel, action = "status", value]: string[], io: Io) {
  if (channel !== "telegram")
    io.fail("Use `channels telegram <connect|pair|status|needs-you on|off|disconnect>`. WhatsApp comes next.");
  let answer: ChannelAnswer | null;
  const ask = (request: Parameters<typeof askGateway>[1]) =>
    askGateway(io.keysDir, request, io.timeoutMs ? { timeoutMs: io.timeoutMs } : {});
  if (action === "connect") {
    io.explain("In Telegram, talk to @BotFather, send /newbot, choose a name, and copy the token it gives.");
    const token = (await io.ask("Bot token: ", { secret: true })).trim();
    if (!token) io.fail("No token given; nothing was changed.");
    answer = await ask({ action: "connect", token });
  } else if (action === "pair") answer = await ask({ action: "pair" });
  else if (action === "disconnect") answer = await ask({ action: "disconnect" });
  else if (action === "needs-you") {
    if (value !== "on" && value !== "off") io.fail("Use `channels telegram needs-you on` or `off`.");
    answer = await ask({ action: "needs-you", on: value === "on" });
  } else if (action === "status") answer = await ask({ action: "status" });
  else return io.fail(`Unknown action: ${action}. Use connect, pair, status, needs-you or disconnect.`);
  if (!answer) return io.fail("Kinbot didn't answer. Is it running? Start it, then try again.");
  if (!answer.ok) return io.fail(answer.message);
  if (io.json) return io.say(JSON.stringify({ link: answer.link ?? null, telegram: answer.view ?? null }, null, 2));
  if (answer.link) {
    io.explain("Open this link on the phone with your Telegram and press Start. It works once, for 15 minutes:");
    io.say(answer.link);
    return;
  }
  if (action === "disconnect") return io.say("Telegram disconnected. Its token, owner and messages are forgotten.");
  describe(answer.view, io.say);
}
