// The words shared/mcp-import.mts writes about a tool (why one was left out, what makes it risky, where a key was found), in the
// person's language. That file is the gateway's too and speaks English; a sentence that isn't here is shown as it came.
import { getLocale, t } from "../i18n.ts";
import type { MessageKey } from "../../../../shared/i18n/index.mts";

const WORDS: readonly [RegExp, MessageKey][] = [
  [/^That name isn't allowed\.$/, "tools.said.badName"],
  [/^It isn't a server: expected an object with a command or a URL\.$/, "tools.said.notServer"],
  [/^An in-app \(SDK\) server can't run from Kinbot\.$/, "tools.said.sdk"],
  [/^A WebSocket server can't run from Kinbot\.$/, "tools.said.ws"],
  [/^It has both a command and a URL: pick one\.$/, "tools.said.both"],
  [/^Its arguments should be a list of text\.$/, "tools.said.args"],
  [/^Its URL must start with http:\/\/ or https:\/\/\.$/, "tools.said.scheme"],
  [/^It has neither a command nor a URL\.$/, "tools.said.neither"],
  [/^Paste the snippet first\.$/, "tools.said.empty"],
  [
    /^That isn't valid JSON(?: \(around line (\d+)\))?\. Check for a missing comma, quote or bracket\.$/,
    "tools.said.json",
  ],
  [/^Expected a JSON object with an mcpServers list\.$/, "tools.said.object"],
  [/^"([^"]+)" should be an object of servers, one per name\.$/, "tools.said.shape"],
  [/^No servers in it\. .*$/, "tools.said.none"],
  [/^The list is empty\.$/, "tools.said.list"],
  [/^The command had spaces: .*$/, "tools.said.split"],
  [/^It is an SSE server\. .*$/, "tools.said.sse"],
  [/^It runs through a shell, so it can run anything\.$/, "tools.said.shell"],
  [/^It downloads and runs a script\.$/, "tools.said.download"],
  [/^(\S+) changes how the program starts and can run code of its own\.$/, "tools.said.risky"],
  [/^a password in the address( \(in the command\))?$/, "tools.said.secretPassword"],
  [/^a key in the address path( \(in the command\))?$/, "tools.said.secretPath"],
  [/^(.+) in the address fragment( \(in the command\))?$/, "tools.said.secretFragment"],
  [/^(.+) in the address( \(in the command\))?$/, "tools.said.secretUrl"],
  [/^a header in the command.*$/, "tools.said.secretHeader"],
  [/^a key in the command$/, "tools.said.secretArg"],
  [/^(.+) in the command$/, "tools.said.secretFlag"],
];

export function importWords(text: string): string {
  if (getLocale() === "en") return text;
  for (const [pattern, key] of WORDS) {
    const found = pattern.exec(text);
    if (found) return t(key, { what: found[1] ?? "" });
  }
  return text;
}
