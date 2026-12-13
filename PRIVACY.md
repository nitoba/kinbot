# Privacy

Kinbot runs on your own computer and keeps your Bots, chats, files and Vault there. The only thing it can send to the Kinbot project is an anonymous usage-stats ping, and only if you turn it on.

## Usage stats

**Off by default.** Kinbot asks once (new installs, and installs updating to the version that added stats). The box is unticked, and closing the question counts as no. Change it any time in **Settings → Usage stats**, which also shows the exact JSON of the next ping (**See what's sent**) and when the last one went out.

**Forced off** when the computer running Kinbot sets `DO_NOT_TRACK=1` or `KINBOT_TELEMETRY=0`, whatever the setting says.

When on, the Kinbot gateway (not your browser) sends at most one ping a day. If it fails, it waits until the next day; it never slows down or blocks Kinbot.

### What a ping contains

| Field | Example | What it is |
|---|---|---|
| `schema` | `1` | Ping format version |
| `installId` | `3f6c2a51-…` | A random ID made on your computer. Not derived from your hostname, user or IP. **Reset** in Settings makes a new one. |
| `kinbot` | `0.1.5` | Kinbot version |
| `t3code` | `0.1.7` | T3 Code version (or `null` if T3 Code didn't answer) |
| `node` | `22.18.0` | Node version |
| `os`, `arch` | `linux`, `arm64` | Operating system and processor type |
| `bots` | `2-5` | How many Bots, as a range: `0`, `1`, `2-5`, `6-10`, `11+` |
| `routines` | `1` | How many routines your Bots have, same ranges |
| `features` | `{ "projects": true, "autoUpdate": false, "freshSessionRoutines": false }` | Whether the Projects board (beta), Update automatically, and fresh-session routines are on |
| `tokens` | `{ "claude-opus-5-5": { "turns": 12, "inputTokens": 480000, "cachedInputTokens": 410000, "cacheCreationTokens": 20000, "outputTokens": 9000 } }` | Tokens your Bots' threads used since the last ping, per model id, as T3 Code counted them. Left out when your T3 Code doesn't report token usage (before 0.1.5). |

A full example:

```json
{
  "schema": 1,
  "installId": "3f6c2a51-8d1e-4b7a-9c0f-2e5d7a1b4c93",
  "kinbot": "0.1.5",
  "t3code": "0.1.7",
  "node": "22.18.0",
  "os": "linux",
  "arch": "arm64",
  "bots": "2-5",
  "routines": "1",
  "features": { "projects": true, "autoUpdate": true, "freshSessionRoutines": false },
  "tokens": {
    "claude-opus-5-5": { "turns": 12, "inputTokens": 480000, "cachedInputTokens": 410000, "cacheCreationTokens": 20000, "outputTokens": 9000 }
  }
}
```

### Never sent

Messages, prompts or replies, thread or routine titles, Bot names, file names or paths, Vault items, connected apps or accounts, project names, hostnames, usernames, emails, IP addresses, or anything typed into Kinbot. Version strings and model ids that don't look like versions or ids are replaced with `other` before sending.

### Where it goes

To `https://stats.swk.tools`, a small collector in this repository ([`telemetry/`](telemetry)): a Cloudflare Worker that checks every ping against the format above, drops any other field, keeps one ping per install ID per day, and stores no IP addresses or request headers. Pings are kept for at most 400 days; a daily job deletes older ones.

## Link previews

When a Bot's reply names a link, the Kinbot gateway (not your browser) opens it to show its title, a line of description and a picture: up to three links per reply, **as soon as the reply is shown, without a click**. The site sees a request from your computer's address with a generic Kinbot user agent, and nothing about you, your Bots or the chat. Addresses on your home network are never opened, and a link whose query or fragment is very long (over 200 characters) or looks like it holds a token, a key, a signature or a password is never opened either: it stays a plain link. A secret in the link's path (`/reset/<token>`) is not recognised. Turn every fetch off in **Settings → Appearance → Link previews**.

## Dollar to real quote

Only when you ask for reais (Settings → Usage and limits: count in Reais, or a plan priced in reais), the Kinbot gateway reads the day's dollar-to-real quote with a plain `GET` of `https://open.er-api.com/v6/latest/USD`, at most twice a day. The request carries nothing about you, your bots or your usage, and the answer is a table of public exchange rates of which Kinbot keeps one number (`fx-rate.json` in its data folder). If it can't be read, the last quote (or a built-in one) is used and the page says amounts in reais are approximate. With neither of those on, Kinbot never makes this request.
